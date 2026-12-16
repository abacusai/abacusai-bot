import type { PermissionRequest } from "@abacus-ai/contract/agent-types";
import { expect, it } from "vitest";

import { descriptor } from "../fixtures/builders";
import { spokenCard } from "./voice-card";

const terminal = {
  type: "run_terminal",
  command: "pwd",
  cwd: "/work",
} as PermissionRequest;
it("requires a specific command, matching lineage and allowed decisions", () => {
  const first = descriptor(terminal, { id: "p" });
  const card = spokenCard([first])!;
  expect(card.answer("I approve this command.")).toBe("accept");
  expect(card.answer("Deny.")).toBe("reject");
  for (const words of [
    "",
    "not allowed",
    "maybe",
    "no, allow",
    "I approve this command?",
    "Blue",
  ])
    expect(card.answer(words)).toBeNull();
  expect(
    spokenCard([descriptor(terminal, { id: "p", incarnation: "new" })])?.key
  ).not.toBe(card.key);
  expect(
    spokenCard([descriptor(terminal, { allowed: ["reject"] })])
  ).toBeNull();
  expect(
    spokenCard([descriptor({ type: "run_terminal" } as PermissionRequest)])
  ).toBeNull();
  expect(spokenCard([first, first])).toBeNull();
});
it("encodes a single validated choice and leaves complex questions on screen", () => {
  const q = {
    question: "Color?",
    header: "Color",
    multiSelect: false,
    options: [{ label: "Blue", description: "" }],
  };
  const ask = (questions: (typeof q)[]) =>
    spokenCard([
      descriptor(
        { type: "ask_user_question", questions } as PermissionRequest,
        { allowed: ["question_answers"] }
      ),
    ]);
  expect(ask([q])?.answer("blue.")).toEqual({
    type: "question_answers",
    answers: { question_0: "Blue" },
  });
  expect(ask([q])?.answer("red")).toBeNull();
  expect(ask([q, q])).toBeNull();
  expect(ask([{ ...q, multiSelect: true }])).toBeNull();
});
