/**
 * One hidden line after the user's message when it may ask for a video, an
 * image or a voice on the free plan: call paid_feature first. Its
 * description already says so, but asked "can you make a video from my
 * photo?", the free model answered "this chat has no video tool" (and
 * offered a still video made with ffmpeg) without calling it, so the person
 * got no plan, no Generate button and no upgrade. Named right before it
 * writes, the call came first every time in the live check.
 *
 * Only on the free plan's creative path (paid_feature takes a `step`), and
 * only when the words name a video, an image or a voice in some language:
 * every other turn gets nothing new. The line leaves the call to the model,
 * so a site that shows photos or a cut of their own video goes on as usual.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const MEDIA_ASK_CUE_TYPE = "abacusai-bot:media-ask";

/** The free plan's tool for a creative ask, as paid-features.ts names it. */
export const PAID_FEATURE_TOOL_NAME = "paid_feature";

/**
 * A video, an image or a voice, named in the languages users write in. A
 * wide net on purpose: a match only adds the line, and the line asks the
 * model to judge.
 */
const MEDIA_WORDS = new RegExp(
  [
    // Video.
    "v[ií]d[eé]o",
    "wideo",
    "видео",
    "відео",
    "ویدیو",
    "ویدئو",
    "فيديو",
    "فیلم",
    "视频",
    "視頻",
    "影片",
    "動画",
    "ビデオ",
    "동영상",
    "영상",
    "\\bfilm",
    "\\bclips?\\b",
    "\\bklip",
    "\\breels?\\b",
    "\\bshorts\\b",
    "anima",
    "анима",
    // Image.
    "imag",
    "immagin",
    "\\bbild",
    "obraz",
    "resim",
    "g[öo]rsel",
    "изображ",
    "зображ",
    "картин",
    "صورة",
    "تصویر",
    "عکس",
    "图片",
    "图像",
    "圖片",
    "画像",
    "이미지",
    "사진",
    "pictur",
    "\\bpics?\\b",
    "phot",
    "\\bfoto",
    "фото",
    "zdj[eę]ci",
    "illustra",
    "desenh",
    "dibuj",
    "disegn",
    "zeichn",
    "рисун",
    // Voice.
    "voice",
    "\\bvo[zix]\\b",
    "\\bvoce\\b",
    "stimme",
    "\\bses\\b",
    "seslendir",
    "голос",
    "озвуч",
    "صوت",
    "narra",
    "locu[cç]",
    "dubb",
    "dubla",
    "\\btts\\b",
    "aloud",
    "[aá]udio",
    "аудио",
  ].join("|"),
  "iu"
);

/** Whether the words name a video, an image or a voice. */
export const namesMedia = (words: string): boolean => MEDIA_WORDS.test(words);

/** The line itself; a system reminder, so the reply check reads past it. */
export const MEDIA_ASK_CUE_TEXT = [
  "<system_reminder>",
  `If this message asks you to make, generate or edit a video, image, speech or audio (turning a photo into a video included), or asks whether you can: call ${PAID_FEATURE_TOOL_NAME} now, before you write anything, with the step its description gives; that is how this chat makes them on this plan. Otherwise carry on as usual: a site, app or document that shows media, a slideshow of their own photos, other work on their own files, or a script to read are not that.`,
  "</system_reminder>",
].join("\n");

/** A listed tool as the session reports it: its name and JSON-schema parameters. */
export interface ListedTool {
  name: string;
  parameters?: unknown;
}

/** The tools the model has this turn, with their parameters. */
export const listedTools = (session: {
  getActiveToolNames(): string[];
  getAllTools(): ListedTool[];
}): ListedTool[] => {
  const active = new Set(session.getActiveToolNames());
  return session.getAllTools().filter((tool) => active.has(tool.name));
};

/** paid_feature is listed and takes a `step`: the free plan's plan-first path. */
export const paidFeaturePlansFirst = (tools: readonly ListedTool[]): boolean =>
  tools.some((tool) => {
    if (tool.name !== PAID_FEATURE_TOOL_NAME) return false;
    const properties = (tool.parameters as { properties?: unknown } | undefined)
      ?.properties;
    return (
      properties != null &&
      typeof properties === "object" &&
      Object.hasOwn(properties, "step")
    );
  });

/** The cue for this turn, or null when it would add nothing. */
export const mediaAskCue = (
  words: string,
  tools: readonly ListedTool[]
): string | null =>
  words.trim().length > 0 && namesMedia(words) && paidFeaturePlansFirst(tools)
    ? MEDIA_ASK_CUE_TEXT
    : null;

/**
 * Armed with the turn's words just before the user's prompt goes to the
 * model, and spent on that prompt alone, like the language cue (whose line
 * stays last).
 */
export class MediaAskCue {
  private pending: string | null = null;

  arm(words: string, tools: readonly ListedTool[]): void {
    this.pending = mediaAskCue(words, tools);
  }

  clear(): void {
    this.pending = null;
  }

  readonly extension = (pi: ExtensionAPI): void => {
    pi.on("before_agent_start", () => {
      const cue = this.pending;
      this.pending = null;
      if (cue == null) return;
      return {
        message: {
          customType: MEDIA_ASK_CUE_TYPE,
          content: cue,
          display: false,
        },
      };
    });
  };
}
