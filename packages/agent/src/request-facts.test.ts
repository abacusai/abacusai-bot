import { describe, expect, it } from "vitest";

import {
  factsForChecks,
  requestSources,
  withoutNumbers,
} from "./request-facts.js";

const user = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
});
const said = (text: string) => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
const read = (text: string) => ({
  role: "toolResult",
  toolName: "read",
  content: [{ type: "text", text }],
});

// Live (chat u05): the chat bot worked out "+5.6%" itself (it is +8.4%), wrote
// it into its brief to document, and the number check trusted the brief.
// Numbers are checked against what the user gave and what the bot read, never
// against the bot's own words.
describe("what a document's numbers are checked against", () => {
  it("is the user's words and what the bot read, not what the bot wrote", () => {
    const facts = factsForChecks({
      sources: requestSources([
        user("Q3 revenue £186,400, Q2 £171,900. Make it Word and PDF."),
        said("Revenue rose +5.6% on Q2, I will put that in the table."),
        read("Footfall report: 6% down in July."),
      ]),
      files: [],
      brief: "Rows: Total revenue £186,400 / £171,900 / +5.6%",
      original: null,
    });
    expect(facts).toContain("186,400");
    expect(facts).toContain("171,900");
    expect(facts).toContain("6% down in July");
    expect(facts).not.toContain("5.6");
  });
});

describe("what a brief cannot vouch for (review round 2)", () => {
  it("never takes the brief as evidence for an attachment the app cannot read", () => {
    const facts = factsForChecks({
      sources: {
        user: ["A café poster with our logo\n@/tmp/logo.png"],
        read: [],
      },
      files: [],
      brief: "Café poster: coffee ₹120, tea ₹80",
      original: null,
    });
    expect(facts).not.toContain("120");
  });
  it("tells the same words sent again as a new turn", () => {
    const first = requestSources([user("poster"), said("done")]).turn;
    const again = requestSources([
      user("poster"),
      said("done"),
      user("poster"),
    ]).turn;
    expect(first).toBeDefined();
    expect(again).not.toBe(first);
  });
  it("hands dropped lines back without their numbers", () => {
    expect(withoutNumbers('₹120 (from "Coffee ₹120")')).toBe(
      '(from "Coffee …")'
    );
  });
});
