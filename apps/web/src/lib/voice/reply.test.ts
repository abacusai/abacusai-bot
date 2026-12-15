import type { UIMessage } from "@tanstack/ai-client";
import { describe, expect, it } from "vitest";

import { questionLine, replyAfter } from "./reply";

const user = (id: string, content: string, routineFire = false): UIMessage =>
  ({
    id,
    role: "user",
    parts: [{ type: "text", content }],
    ...(routineFire
      ? { metadata: { abacus: { userText: { routineFire } } } }
      : {}),
  }) as unknown as UIMessage;

const assistant = (id: string, ...parts: unknown[]): UIMessage =>
  ({ id, role: "assistant", parts }) as unknown as UIMessage;

const text = (content: string, kind?: string) => ({
  type: "text",
  content,
  ...(kind != null ? { metadata: { abacus: { kind } } } : {}),
});

describe("replyAfter", () => {
  it("is the assistant's words after the turn, up to the user's next message", () => {
    const messages = [
      user("u1", "What's the time?"),
      assistant("a1", text("It is noon."), text("thinking", "reasoning")),
      user("u2", "Thanks."),
      assistant("a2", text("You're welcome.")),
    ];
    expect(replyAfter(messages, 0)).toEqual(["It is noon."]);
    expect(replyAfter(messages, 2)).toEqual(["You're welcome."]);
  });

  it("reads past a hidden message, and keeps words around a tool call apart, as two pieces", () => {
    const messages = [
      user("u1", "Check the folder."),
      assistant("a1", text("Looking"), { type: "tool-call", name: "ls" }),
      user("u2", "[routine] tick", true),
      assistant("a2", text("Found two files.")),
    ];
    expect(replyAfter(messages, 0)).toEqual(["Looking", "Found two files."]);
  });
});

describe("questionLine", () => {
  it("reads each question with its choices", () => {
    expect(
      questionLine([
        {
          question: "Which size?",
          options: [{ label: "Small" }, { label: "Large" }],
        },
      ])
    ).toBe("Which size? You can say: Small, Large.");
  });
});
