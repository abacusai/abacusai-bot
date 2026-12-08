import { describe, expect, it } from "vitest";

import { describeIssues, judgePages } from "./fit";

const full = "word ".repeat(300);

describe("pages asked for", () => {
  it("a 2-page ask printed on 3 says how much must go", () => {
    const issues = judgePages([full, full, full], {
      onePage: false,
      pagesAsked: 2,
      usedHeight: [1, 1, 0.5],
    });
    expect(issues).toContainEqual({
      kind: "over-pages",
      pages: 3,
      asked: 2,
      over: 0.25,
    });
    expect(describeIssues(issues).join(" ")).toContain(
      "It printed on 3 pages; 2 were asked for, and about 20% of the content must go"
    );
  });

  it("a one-page ask on 2 pages, and nothing over when it fits", () => {
    const over = judgePages([full, full], {
      onePage: true,
      usedHeight: [1, 0.9],
    });
    expect(describeIssues(over).join(" ")).toContain(
      "It printed on 2 pages; one was asked for"
    );
    expect(
      judgePages([full, full], {
        onePage: false,
        pagesAsked: 2,
        usedHeight: [1, 0.9],
      }).some((i) => i.kind === "over-pages")
    ).toBe(false);
  });

  it("a spill of a few lines asks to shorten, not to drop sections", () => {
    const text = describeIssues(
      judgePages([full, "a b"], { onePage: true, usedHeight: [1, 0.1] })
    ).join(" ");
    expect(text).toContain("by a few lines: shorten to fit");
    expect(text).not.toContain("whole sections");
  });

  it("the pages asked, the last mostly empty: spread over them, not shrunk", () => {
    const issues = judgePages([full, full], {
      onePage: false,
      pagesAsked: 2,
      usedHeight: [0.95, 0.32],
    });
    expect(issues).toEqual([
      { kind: "short-last", page: 2, used: 0.32, asked: 2 },
    ]);
    expect(describeIssues(issues).join(" ")).toContain(
      "The last of the 2 pages asked for is only 32% full: spread the content"
    );
    // No page count asked: a short last page is just where the text ends.
    expect(
      judgePages([full, full], { onePage: false, usedHeight: [0.95, 0.32] })
    ).toEqual([]);
  });
});
