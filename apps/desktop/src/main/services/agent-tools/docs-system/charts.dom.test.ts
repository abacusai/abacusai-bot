// @vitest-environment jsdom
/**
 * The chart the user names is the chart drawn, in the document's own number
 * style (live es/tr, 8 Dec: a pie asked for came out a stacked bar, its
 * labels "34%" beside Turkish text that wrote "%34", one bar red for no
 * reason, a legend label cut short).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { drawCharts } from "./charts";

beforeAll(() => {
  // jsdom lays nothing out: a label measures 7 px a letter.
  Object.defineProperty(window.SVGElement.prototype, "getComputedTextLength", {
    configurable: true,
    value(this: SVGElement) {
      return (this.textContent ?? "").length * 7;
    },
  });
});

const PARTS = JSON.stringify([
  ["Ekmek", 34],
  ["Kurabiyeler", 25],
  ["Pastalar", 20],
  ["Çeşitli hamur işleri ve milföyler", 15],
  ["İçecekler", 6],
]);

const draw = (lang: string, figure: string): Element => {
  document.documentElement.setAttribute("lang", lang);
  document.body.innerHTML = figure;
  const out = drawCharts(document);
  expect(out.failed).toEqual([]);
  return document.querySelector("figure")!;
};

describe("a pie chart", () => {
  it("is drawn as a pie, one slice per part, each label whole", () => {
    const fig = draw(
      "tr",
      `<figure class="chart" data-chart="pie" data-parts='${PARTS}'><figcaption>Satış payları</figcaption></figure>`
    );
    expect(fig.querySelectorAll("svg path")).toHaveLength(5);
    expect(fig.querySelectorAll("svg rect[height]").length).toBe(5); // legend swatches
    const text = fig.querySelector("svg")!.textContent!.replace(/\s+/g, " ");
    expect(text).toContain("Çeşitli hamur işleri ve milföyler");
    // Turkish puts the sign first.
    expect(text).toContain("%34");
    for (const t of fig.querySelectorAll("svg text"))
      expect(t.textContent).not.toMatch(/\d%/);
    expect(fig.querySelector("figcaption")?.textContent).toBe("Satış payları");
  });

  it("writes each share the document language's way", () => {
    const fig = draw(
      "es",
      `<figure class="chart" data-chart="pie" data-parts='${PARTS}'></figure>`
    );
    expect(fig.querySelector("svg")!.textContent).toMatch(/34\s%/);
  });
});

describe("a bar chart", () => {
  it("draws every bar alike unless the figure names one", () => {
    const values = JSON.stringify([
      ["Ekmek", 34],
      ["Pastalar", 20],
      ["İçecekler", 6],
    ]);
    const plain = draw(
      "tr",
      `<figure class="chart" data-chart="bar" data-values='${values}' data-suffix="%"></figure>`
    );
    const fills = [...plain.querySelectorAll("svg rect")].map((r) =>
      r.getAttribute("fill")
    );
    expect(new Set(fills).size).toBe(1);
    expect(plain.querySelector("svg")!.textContent).toContain("%6");

    const marked = draw(
      "en-GB",
      `<figure class="chart" data-chart="bar" data-values='${values}' data-highlight="Pastalar"></figure>`
    );
    const marks = [...marked.querySelectorAll("svg rect")].map((r) =>
      r.getAttribute("fill")
    );
    expect(marks[1]).not.toBe(marks[0]);
    expect(marks[0]).toBe(marks[2]);
  });
});
