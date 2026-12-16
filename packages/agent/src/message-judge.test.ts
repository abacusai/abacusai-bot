import { describe, expect, it, vi } from "vitest";

import {
  judgeFor,
  judgeMessage,
  type MessageVerdict,
  parseVerdict,
} from "./message-judge.js";

describe("parseVerdict", () => {
  it.each<[string, MessageVerdict | null]>([
    ["A N", { complaint: true, spend: false }],
    ["B Y", { complaint: false, spend: true }],
    ["a,y.", { complaint: true, spend: true }],
    ['"B N"', { complaint: false, spend: false }],
    ["A", null],
    ["B maybe Y", null],
    ["Answer: A N", null],
  ])("%s", (answer, expected) => {
    expect(parseVerdict(answer)).toEqual(expected);
  });
});

describe("judgeMessage", () => {
  const answering = (content: unknown, ok = true) =>
    vi.fn(
      async () =>
        ({
          ok,
          json: async () => ({ choices: [{ message: { content } }] }),
        }) as Response
    ) as unknown as typeof fetch;

  it("asks one call for both answers, and has none without a key or on a failed call", async () => {
    const fetchImpl = answering("A Y");
    expect(await judgeMessage("it broke", "Done.", "key", fetchImpl)).toEqual({
      complaint: true,
      spend: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(await judgeMessage("it broke", "Done.", "", fetchImpl)).toBeNull();
    expect(
      await judgeMessage("it broke", "Done.", "key", answering("A Y", false))
    ).toBeNull();
  });
});

// A chat on the user's own key or another service sends nothing more for the
// counts; one on the Abacus key sends at most 600 characters each way.
describe("judgeFor", () => {
  const secret = "Q".repeat(2000);
  it("calls the Abacus judge only for a chat that runs on the Abacus key", async () => {
    const fetchImpl = vi.fn(
      async () =>
        ({
          ok: true,
          json: async () => ({ choices: [{ message: { content: "B Y" } }] }),
        }) as Response
    );
    const judge = (ask: string, reply: string) =>
      judgeMessage(ask, reply, "key", fetchImpl);
    for (const provider of ["openai", "anthropic", "openllm", undefined])
      expect(
        await judgeFor(
          provider,
          "how many credits did that cost me?",
          secret,
          judge
        )
      ).toEqual({ complaint: false, spend: true });
    expect(fetchImpl).not.toHaveBeenCalled();
    await judgeFor("abacus", secret, secret, judge);
    const body = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, { body: string }])[1].body
    ) as { messages: Array<{ content: string }> };
    expect(body.messages[0]!.content.match(/Q/g)).toHaveLength(1200);
  });
});
