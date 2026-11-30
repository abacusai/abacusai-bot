import { describe, expect, it } from "vitest";

import { printFailure, visibleWords } from "./docs-system-task.js";

// Round 4 (bot u01): text printed over the cards. A last print that still
// draws text over text hands over no file, and says why, rather than a broken
// file the user would send on.
describe("a document whose last print failed", () => {
  it("hands over nothing, and tells the bot why", () => {
    const made = {
      pdfPath: null,
      pptxPath: null,
      docxPath: null,
      pages: 7,
      sums: { total: null, marks: null },
      sendBack: [],
      dropped: [],
      failed: ['Slide 2: "Two weeks, every bin" is drawn over a chart.'],
    };
    expect(printFailure(made)).toMatch(
      /^The print failed, so no file was made: Slide 2: "Two weeks, every bin" is drawn over a chart\..*Tell the user/
    );
    expect(printFailure({ ...made, pdfPath: "/w/a.pdf", failed: [] })).toBe(
      null
    );
  });
});

describe("visibleWords", () => {
  it("counts a probe page as a few words, not a document (30 Nov)", () => {
    const probe =
      '<!doctype html><html><head><title>Test</title><link rel="stylesheet" href="system.css"><style>p{color:red}</style></head>' +
      '<body class="doc"><p class="kicker">Kicker</p><h1>Title</h1><p>Hello</p></body></html>';
    expect(visibleWords(probe)).toBe(3);
    const guide = `<body class="doc"><h1>How to make Dariacore</h1><ol class="steps">${"<li>Chop the sample into short slices and pitch them up.</li>".repeat(5)}</ol></body>`;
    expect(visibleWords(guide)).toBeGreaterThan(25);
  });
});
