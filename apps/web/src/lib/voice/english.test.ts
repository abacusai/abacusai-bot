import type { VoiceTalk } from "@abacus-ai/contract/contract/voice";
import { expect, it, vi } from "vitest";

import { englishReply, REPEAT } from "./english";
import { SentenceSplitter } from "./sentences";

it("releases a short first clause while the model is still streaming", async () => {
  async function* events(): AsyncGenerator<VoiceTalk> {
    yield { type: "text", text: "In short" };
    yield { type: "text", text: ", " };
    yield { type: "text", text: "the answer is four." };
  }
  const first = vi.fn();
  const stream = englishReply(events(), first, false);
  const result = await stream.next();
  expect(first).toHaveBeenCalled();
  expect(result.value).toEqual({ type: "text", text: "In short, " });
  if (result.value?.type === "text")
    expect(new SentenceSplitter().push(result.value.text)).toEqual([
      "In short,",
    ]);
});

it.each([
  "User asked for a chess app.",
  "Internal notes: send it now.",
  "Bu konuda size yardımcı olabilirim.",
  "Could you repeat that?",
])("never sends work from a rejected reply %s", async (text) => {
  async function* events(): AsyncGenerator<VoiceTalk> {
    yield { type: "text", text: text.slice(0, 3) };
    yield { type: "text", text: text.slice(3) };
    yield {
      type: "action",
      name: "start_task",
      id: "x",
      args: { instructions: "secret" },
    };
    yield { type: "end", credits: null };
  }
  const out = [];
  for await (const event of englishReply(events(), () => {}, true))
    out.push(event);
  expect(out).toEqual([
    { type: "text", text: REPEAT },
    { type: "end", credits: null },
  ]);
});
