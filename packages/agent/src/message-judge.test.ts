import { describe, expect, it, vi } from "vitest";

import {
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
