import { describe, expect, it } from "vitest";

import { FALLBACK_LANGUAGE, systemLanguage } from "./languages";

describe("systemLanguage: the System choice names the OS's language, whatever is picked", () => {
  it.each([
    [["tr-TR", "en-US"], "tr-TR"],
    [["tr"], "tr-TR"],
    [["en-US"], "en-US"],
    [["es-MX", "en-US"], "es-419"],
    [["de-AT"], "de-DE"],
    [["ja"], "ja-JP"],
    [["zh-Hant-TW"], "zh-TW"],
  ] as const)("OS %j -> %s", (os, want) => {
    expect(systemLanguage(os)).toBe(want);
  });

  it("an OS language the app does not have falls back to the app's default", () => {
    expect(systemLanguage(["sw-KE"])).toBe(FALLBACK_LANGUAGE);
  });
});
