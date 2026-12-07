// @vitest-environment jsdom
/** The app's own "sample figures" line: in the page's language, where it costs no extra page. */
import { describe, expect, it } from "vitest";

import { addSampleLabel, SAMPLE_LABELS } from "./sample-label";

const label = (lang: string | null, body: string): HTMLElement => {
  if (lang == null) document.documentElement.removeAttribute("lang");
  else document.documentElement.lang = lang;
  document.body.innerHTML = body;
  addSampleLabel(document, SAMPLE_LABELS);
  return document.querySelector(".sample-figures-note")!;
};

describe("addSampleLabel", () => {
  it.each([
    ["en-GB", SAMPLE_LABELS.en],
    ["es-419", SAMPLE_LABELS.es],
    ["hi", SAMPLE_LABELS.hi],
    ["tr", SAMPLE_LABELS.tr],
    ["zh-TW", SAMPLE_LABELS["zh-tw"]],
    ["ar", SAMPLE_LABELS.ar],
    ["xx", SAMPLE_LABELS.en],
    [null, SAMPLE_LABELS.en],
  ])("speaks the page's language: %s", (lang, text) =>
    expect(label(lang, "<p>Text</p>").textContent).toBe(text)
  );

  it("goes right under the document's heading", () => {
    const note = label(
      "en",
      `<header class="doc-head"><h1>Report</h1></header><section>Body</section>`
    );
    expect(note.previousElementSibling!.className).toBe("doc-head");
  });
  it("goes inside a cover, which is one fixed page", () => {
    const note = label(
      "en",
      `<section class="cover"><h1>Plan</h1></section><section>Body</section>`
    );
    expect(note.parentElement!.className).toBe("cover");
  });
  it("goes in a poster's foot, never above the poster", () => {
    const note = label(
      "en",
      `<div class="poster"><div class="band">Sale</div><div class="foot">Call us</div></div>`
    );
    expect(note.parentElement!.className).toBe("foot");
  });
  it("starts the page when there is no heading", () => {
    expect(label("en", "<p>Text</p>").nextElementSibling!.textContent).toBe(
      "Text"
    );
  });
});
