import { describe, expect, it } from "vitest";

import { NEXT_STEP_PROMPT, nextStepNote } from "./next-step-ask.js";

const said = (
  content: unknown[],
  stopReason = "stop"
): Record<string, unknown> => ({ role: "assistant", stopReason, content });
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string) => ({ type: "toolCall", name });
const made = said([call("write")], "toolUse");

describe("nextStepNote", () => {
  it("asks for the next step after finished work", () => {
    expect(nextStepNote([made, said([text("Saved your plan.")])])).toBe(
      NEXT_STEP_PROMPT
    );
  });

  it("asks it too when the reply ended on a reaction, which ends the run", () => {
    expect(
      nextStepNote([
        made,
        said([text("Saved your plan."), call("react_to_message")], "toolUse"),
      ])
    ).toBe(NEXT_STEP_PROMPT);
  });

  it.each([
    [
      "work beside the reaction",
      [
        made,
        said(
          [text("Saving."), call("react_to_message"), call("write")],
          "toolUse"
        ),
      ],
    ],
    [
      "work in the last message",
      [made, said([text("Saving."), call("write")], "toolUse")],
    ],
    [
      "a stopped reply",
      [made, said([text("Saved"), call("react_to_message")], "aborted")],
    ],
  ])("asks nothing for %s", (_kind, messages) => {
    expect(nextStepNote(messages)).toBeNull();
  });
});
