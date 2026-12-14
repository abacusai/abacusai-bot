import { describe, expect, it, vi } from "vitest";

import {
  judgeMessage,
  type MessageVerdict,
  parseVerdict,
  SharedJudge,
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

describe("SharedJudge", () => {
  const verdict = { complaint: true, spend: false };

  it("gives the stuck guard the call the message's count started, once", async () => {
    const judge = vi.fn(async () => verdict);
    const shared = new SharedJudge(judge);
    const started = shared.start("still broken", "Done.");
    // The run's prompt may carry the app's wrapping around their words.
    expect(
      await shared.take("still broken\n[attachment: a.png]", "Done.")
    ).toBe(await started);
    expect(judge).toHaveBeenCalledTimes(1);
    // Taken once: a resend of it asks again.
    await shared.take("still broken", "Done.");
    expect(judge).toHaveBeenCalledTimes(2);
  });

  it("asks on its own for words no count started (a steer, an app turn)", async () => {
    const judge = vi.fn(async () => verdict);
    const shared = new SharedJudge(judge);
    void shared.start("make it green", "Done.");
    await shared.take("it still does not open", "Done.");
    expect(judge).toHaveBeenCalledTimes(2);
  });
});
