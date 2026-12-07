/**
 * A weekday the app corrected: the user's own day and date disagreeing is
 * theirs to settle (the agent asks); one the model got wrong is just fixed.
 */
import { describe, expect, it } from "vitest";

import {
  docsSystemResultText,
  type DocsSystemResult,
} from "./docs-system-task.js";

const made = (weekdaysFixed: string[]): DocsSystemResult => ({
  text: "",
  turns: 1,
  stoppedBy: "completed" as never,
  edited: false,
  prints: 1,
  made: {
    pdfPath: "/w/invite.pdf",
    pptxPath: null,
    docxPath: null,
    pages: 1,
    sums: { total: null, marks: null },
    sendBack: [],
    dropped: [],
    weekdaysFixed,
  },
});

describe("weekdays in the result", () => {
  it("asks the user when their own day and date disagree", () => {
    const text = docsSystemResultText(
      made(["Saturday 20 December → Sunday"]),
      "doc",
      "An invitation for my daughter's party: saturday  20 December at 4 pm."
    );
    expect(text).toContain("Ask the user in one short question");
    expect(text).toContain("Saturday 20 December → Sunday");
    expect(text).not.toContain("Weekdays corrected by the app");
  });

  it("only reports a weekday the model got wrong", () => {
    const text = docsSystemResultText(
      made(["Thursday 1 January → Friday"]),
      "doc",
      "A holiday rota for the team from 28 December to 2 January."
    );
    expect(text).toContain("Weekdays corrected by the app");
    expect(text).not.toContain("Ask the user");
  });

  it("splits the two when both happen", () => {
    const text = docsSystemResultText(
      made(["Saturday 20 December → Sunday", "Thursday 1 January → Friday"]),
      "doc",
      "Party on Saturday 20 December."
    );
    expect(text).toMatch(/do not match: Saturday 20 December → Sunday \(/);
    expect(text).toContain("from their dates: Thursday 1 January → Friday.");
  });
});
