import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import {
  listedTools,
  MEDIA_ASK_CUE_TEXT,
  MEDIA_ASK_CUE_TYPE,
  MediaAskCue,
  mediaAskCue,
  namesMedia,
  paidFeaturePlansFirst,
} from "./media-ask-cue.js";

/** paid_feature as the free plan lists it: with a step. */
const FREE = [
  { name: "bash", parameters: { type: "object", properties: {} } },
  {
    name: "paid_feature",
    parameters: {
      type: "object",
      properties: { step: { type: "string" }, feature: { type: "string" } },
    },
  },
];
/** A paid plan's: no step, its media is made on the web. */
const PAID = [
  {
    name: "paid_feature",
    parameters: { type: "object", properties: { feature: {} } },
  },
];

describe("namesMedia", () => {
  it.each([
    "can you make a video from my photo?",
    "você cria vídeo com uma foto que eu mandar",
    "zrobisz wideo z mojego zdjęcia?",
    "bu fotoğraftan video yapabilir misin",
    "bu metni seslendir",
    "¿puedes generar una imagen de mi logo?",
    "сделай видео из этой фотографии",
    "هل يمكنك عمل فيديو",
    "把这张图片做成视频",
    "この写真から動画を作って",
    "이 사진으로 영상 만들어줘",
    "do the voiceover for this script",
    "faz a locução desse texto",
    "read this aloud",
    "Can u generate videos?",
  ])("%s", (words) => {
    expect(namesMedia(words)).toBe(true);
  });

  it.each([
    "fix the error when I click save on the sign-up page",
    "build a booking site for my pottery studio",
    "corrija o bug no meu script lua",
    "how many credits do I have left?",
    "the session logs me out after the login",
    "logo depois de salvar, o app fecha",
  ])("not: %s", (words) => {
    expect(namesMedia(words)).toBe(false);
  });
});

describe("paidFeaturePlansFirst", () => {
  it("is the free plan's paid_feature, which takes a step", () => {
    expect(paidFeaturePlansFirst(FREE)).toBe(true);
  });

  it("is not a paid plan's, nor a chat without paid_feature", () => {
    expect(paidFeaturePlansFirst(PAID)).toBe(false);
    expect(paidFeaturePlansFirst([FREE[0]!])).toBe(false);
    expect(
      paidFeaturePlansFirst([{ name: "paid_feature", parameters: undefined }])
    ).toBe(false);
  });
});

describe("listedTools", () => {
  it("keeps only the tools the model has this turn", () => {
    expect(
      listedTools({
        getActiveToolNames: () => ["bash"],
        getAllTools: () => FREE,
      }).map((tool) => tool.name)
    ).toEqual(["bash"]);
  });
});

describe("mediaAskCue", () => {
  const ASK = "can you make a video from my photo?";

  it("names paid_feature first for a free plan's media ask", () => {
    const cue = mediaAskCue(ASK, FREE);
    expect(cue).toBe(MEDIA_ASK_CUE_TEXT);
    expect(cue).toMatch(/^<system_reminder>\n/);
    expect(cue).toContain("call paid_feature now, before you write anything");
    expect(cue).toContain("turning a photo into a video");
  });

  it("adds nothing on a paid plan, without media words, or to a turn the app started", () => {
    expect(mediaAskCue(ASK, PAID)).toBeNull();
    expect(mediaAskCue("build a booking site", FREE)).toBeNull();
    expect(mediaAskCue("", FREE)).toBeNull();
  });
});

describe("MediaAskCue", () => {
  const start = (cue: MediaAskCue) => {
    let handler: (() => unknown) | undefined;
    cue.extension({
      on: (event: string, fn: () => unknown) => {
        if (event === "before_agent_start") handler = fn;
      },
    } as unknown as ExtensionAPI);
    return () => handler!();
  };

  it("puts the line after the user's message once, hidden from the chat", () => {
    const cue = new MediaAskCue();
    const fire = start(cue);
    cue.arm("make me an image of a cat in a spacesuit", FREE);
    expect(fire()).toEqual({
      message: {
        customType: MEDIA_ASK_CUE_TYPE,
        content: MEDIA_ASK_CUE_TEXT,
        display: false,
      },
    });
    // A repair later in the turn gets nothing.
    expect(fire()).toBeUndefined();
  });

  it("is spent by clear when the prompt never started", () => {
    const cue = new MediaAskCue();
    const fire = start(cue);
    cue.arm("make me an image", FREE);
    cue.clear();
    expect(fire()).toBeUndefined();
  });
});
