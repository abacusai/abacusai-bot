/**
 * Looking at images and video through a provider the user already has a key
 * for; no separate vision vendor. A separate call rather than the main
 * conversation: the answer is usually a sentence, and a megabyte of image in
 * the transcript would cost context on every later turn.
 */
import fs from "fs";

import { credentialFor } from "../config/settings";
import { abacusRoutellmV1 } from "../providers/abacus-host";
import {
  MEDIA_HEAD_BYTES,
  type MediaFamily,
  mediaFamily,
  mediaTypeForPath,
  readAsBase64,
} from "./generated-files";

interface Media {
  base64: string;
  mediaType: string;
}

interface AnalysisProvider {
  id: string;
  envVar: string;
  /** Video needs a model that accepts it; not every vision model does. */
  supportsVideo: boolean;
  analyze: (media: Media, prompt: string) => Promise<string>;
}

// Environment first, then Settings → API keys: a Finder launch has an empty
// environment (see credentialFor).
const env = (name: string): string => credentialFor(name);

const asText = (
  body: unknown,
  extract: (value: never) => string | undefined
): string => {
  const text = extract(body as never);

  return text != null && text.trim().length > 0
    ? text
    : "The model returned nothing.";
};

const post = async (
  url: string,
  headers: Record<string, string>,
  payload: unknown
): Promise<unknown> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      // The provider's message names the actual problem; the status line does
      // not.
      throw new Error(
        `${response.status} ${response.statusText}: ${(await response.text()).slice(0, 400)}`
      );
    }

    return await response.json();
  } finally {
    clearTimeout(timer);
  }
};

const anthropic: AnalysisProvider = {
  id: "anthropic",
  envVar: "ANTHROPIC_API_KEY",
  supportsVideo: false,
  analyze: async ({ base64, mediaType }, prompt) => {
    const body = await post(
      "https://api.anthropic.com/v1/messages",
      {
        "x-api-key": env("ANTHROPIC_API_KEY"),
        "anthropic-version": "2023-06-01",
      },
      {
        model: env("ABACUSAI_BOT_VISION_MODEL") || "claude-sonnet-5",
        max_tokens: 2048,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "image",
                source: { type: "base64", media_type: mediaType, data: base64 },
              },
              { type: "text", text: prompt },
            ],
          },
        ],
      }
    );

    return asText(body, (value: { content?: Array<{ text?: string }> }) =>
      (value.content ?? []).map((block) => block.text ?? "").join("\n")
    );
  },
};

const openaiCompatible = (
  id: string,
  envVar: string,
  url: string,
  defaultModel: string
): AnalysisProvider => ({
  id,
  envVar,
  supportsVideo: false,
  analyze: async ({ base64, mediaType }, prompt) => {
    const body = await post(
      url,
      { Authorization: `Bearer ${env(envVar)}` },
      {
        model: env("ABACUSAI_BOT_VISION_MODEL") || defaultModel,
        max_tokens: 2048,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              {
                type: "image_url",
                image_url: { url: `data:${mediaType};base64,${base64}` },
              },
            ],
          },
        ],
      }
    );

    return asText(
      body,
      (value: { choices?: Array<{ message?: { content?: string } }> }) =>
        value.choices?.[0]?.message?.content
    );
  },
});

/** The only provider here that accepts video. */
const gemini: AnalysisProvider = {
  id: "gemini",
  envVar: "GEMINI_API_KEY",
  supportsVideo: true,
  analyze: async ({ base64, mediaType }, prompt) => {
    const model = env("ABACUSAI_BOT_VISION_MODEL") || "gemini-3.5-flash-lite";
    const body = await post(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${env("GEMINI_API_KEY")}`,
      {},
      {
        contents: [
          {
            parts: [
              { inline_data: { mime_type: mediaType, data: base64 } },
              { text: prompt },
            ],
          },
        ],
      }
    );

    return asText(
      body,
      (value: {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      }) =>
        (value.candidates?.[0]?.content?.parts ?? [])
          .map((part) => part.text ?? "")
          .join("\n")
    );
  },
};

const PROVIDERS: AnalysisProvider[] = [
  anthropic,
  openaiCompatible(
    "openai",
    "OPENAI_API_KEY",
    "https://api.openai.com/v1/chat/completions",
    "gpt-5.6-luna"
  ),
  openaiCompatible(
    "openrouter",
    "OPENROUTER_API_KEY",
    "https://openrouter.ai/api/v1/chat/completions",
    "google/gemini-3.5-flash-lite"
  ),
  gemini,
  // Last on purpose: a dedicated vision key above wins, but an Abacus-only
  // account still gets working eyes through RouteLLM.
  openaiCompatible(
    "abacus",
    "ABACUS_API_KEY",
    `${abacusRoutellmV1()}/chat/completions`,
    "route-llm"
  ),
];

const configured = (provider: AnalysisProvider): boolean =>
  env(provider.envVar).length > 0;

/** What the caller is offered, so a refusal names only tools it can call. */
export interface CallerTools {
  /** Names of the tools listed for this caller. */
  listed: ReadonlySet<string>;
  /** Video analysis is withheld from this plan and `paid_feature` is listed. */
  videoOnPaidPlan: boolean;
}

const FAMILY_NAMES: Record<Exclude<MediaFamily, "image">, string> = {
  video: "a video",
  audio: "an audio file",
  pdf: "a PDF",
};

const FRAMES_HINT =
  "If a still is enough and you can run commands, extract a few frames (for example " +
  "`ffmpeg -i <video> -vf fps=1 frame_%03d.png`) and pass those images to vision_analyze.";

/** Why vision_analyze will not take this source, and what to do instead. */
const notAnImage = (
  family: Exclude<MediaFamily, "image">,
  mediaType: string,
  tools: CallerTools
): string => {
  const shown =
    mediaType === "application/octet-stream" ? "" : ` (${mediaType})`;
  const lead = `This is ${FAMILY_NAMES[family]}${shown}, not an image, so vision_analyze cannot look at it.`;

  if (family === "pdf")
    return tools.listed.has("pdf")
      ? `${lead} Read its text with the pdf tool (action "read") instead.`
      : `${lead} Read it as a document instead, or turn the page you need into a PNG and pass that.`;

  if (family === "audio")
    return `${lead} No tool here can listen to audio: tell the user so plainly, and work from lyrics or a transcript if they can give one.`;

  if (tools.listed.has("video_analyze")) {
    const videoProviders = PROVIDERS.filter((entry) => entry.supportsVideo);
    if (videoProviders.some(configured))
      return `${lead} Call video_analyze with the same source.`;
    return (
      `${lead} video_analyze is on but needs a video-capable provider, and none is set up: the user can add ` +
      `${videoProviders.map((entry) => entry.envVar).join(", ")} in Settings → API keys. Tell them so plainly. ${FRAMES_HINT}`
    );
  }

  if (tools.videoOnPaidPlan)
    return `${lead} Watching video is on a paid plan: call paid_feature with feature "video". ${FRAMES_HINT}`;

  return (
    `${lead} Video analysis is off in this chat (the user can turn on Video Analysis in Settings → Capabilities). ` +
    `Tell the user so plainly rather than guessing what the video shows. ${FRAMES_HINT}`
  );
};

/** The leading bytes of a local file, or null when it cannot be read. */
const localHead = (source: string): Buffer | null => {
  try {
    const fd = fs.openSync(source, "r");
    try {
      const head = Buffer.alloc(MEDIA_HEAD_BYTES);
      return head.subarray(0, fs.readSync(fd, head, 0, MEDIA_HEAD_BYTES, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
};

export interface AnalysisOutcome {
  /** The provider that actually answered, or null when none is configured. */
  provider: string | null;
  /** The answer, or guidance (setup, or another tool to use) when `provider` is null. */
  answer: string;
}

export const analyze = async (
  source: string,
  prompt: string,
  kind: "image" | "video",
  /** Asked only when a source is turned away. */
  callerTools: () => CallerTools
): Promise<AnalysisOutcome> => {
  const usable = PROVIDERS.filter(
    (provider) =>
      configured(provider) && (kind === "image" || provider.supportsVideo)
  );

  if (usable.length === 0) {
    const wanted = PROVIDERS.filter(
      (entry) => kind === "image" || entry.supportsVideo
    )
      .map((entry) => entry.envVar)
      .join(", ");

    // Video failing when images work is worth spelling out.
    const note =
      kind === "video" && PROVIDERS.some(configured)
        ? " Your configured provider can analyse images but not video."
        : "";

    return {
      provider: null,
      answer:
        `No provider is configured for ${kind} analysis.${note} The user can add one of these keys in ` +
        `Settings → API keys (or the environment): ${wanted}. Verify another way, or tell the user ` +
        "visual checking is unavailable.",
    };
  }

  // An image model handed a video or a PDF can spend minutes before failing,
  // so vision turns them away first. A local file's head is read before the
  // whole file; a URL is fetched once either way.
  const turnedAway = (
    mediaType: string,
    head: Buffer
  ): AnalysisOutcome | null => {
    const family = mediaFamily(mediaType, head);
    if (family == null || family === "image") return null;
    return {
      provider: null,
      answer: notAnImage(family, mediaType, callerTools()),
    };
  };

  const isUrl = /^https?:\/\//i.test(source);
  const vision = kind === "image";
  const head = vision && !isUrl ? localHead(source) : null;
  const early =
    head == null ? null : turnedAway(mediaTypeForPath(source), head);
  if (early != null) return early;

  const media = await readAsBase64(source);
  const late =
    vision && isUrl
      ? turnedAway(
          media.mediaType,
          Buffer.from(
            media.base64.slice(0, Math.ceil(MEDIA_HEAD_BYTES / 3) * 4),
            "base64"
          )
        )
      : null;
  if (late != null) return late;

  // A failing provider falls through to the next configured one; the error
  // surfaces only when every one has failed, naming each attempt.
  const failures: string[] = [];

  for (const provider of usable) {
    try {
      return {
        provider: provider.id,
        answer: await provider.analyze(media, prompt),
      };
    } catch (error) {
      failures.push(
        `${provider.id}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  throw new Error(
    `Every configured ${kind} analysis provider failed. ${failures.join("; ")}`
  );
};

/** Which provider a call would use, so the tool can say so in its result. */
