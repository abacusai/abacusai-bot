import { describe, expect, it } from "vitest";

import { soundTooLong } from "./voice-clips";

// Gemini TTS through the router, voice Kore, measured 16 Dec: each text
// plain, then with "Say warmly and conversationally: " before it, which the
// voice said aloud.
const MEASURED: [string, number, number][] = [
  ["On it.", 1.04, 3.48],
  ["Sure, one moment.", 1.76, 4.0],
  ["Four.", 1.04, 3.24],
  ["The capital of Austria is Vienna.", 2.6, 5.36],
];

describe("a cloud voice's sound against its text", () => {
  it.each(MEASURED)(
    "%s: fits plain, too long with words added",
    (text, plain, added) => {
      expect(soundTooLong(text, plain)).toBe(false);
      expect(soundTooLong(text, added)).toBe(true);
    }
  );

  it("gives letters said as a word (Japanese) their time", () => {
    // 14 letters, about 2 s said.
    expect(soundTooLong("東京は日本の首都で、人口が多いです。", 3)).toBe(false);
  });
});
