import { describe, expect, it, vi } from "vitest";

import {
  NEXT_MESSAGE_MODEL,
  nextMessageModel,
  suggestNextMessage,
} from "./next-message";

const answering = (content: unknown, ok = true) =>
  vi.fn(async () =>
    Response.json(
      { choices: [{ message: { content } }] },
      { status: ok ? 200 : 500 }
    )
  ) as unknown as typeof fetch;

const turn = {
  ask: "Make me a site for my bakery",
  reply: "Done. Want your real menu on it?",
};

describe("suggestNextMessage", () => {
  it("returns one clean line in the user's words", async () => {
    expect(
      await suggestNextMessage(
        turn,
        "key",
        answering('"Yes, add my real menu"\nmore')
      )
    ).toBe("Yes, add my real menu");
  });

  it("is null when there is nothing to show, and says why: NONE, a dropped line, a failed call", async () => {
    const why = vi.fn();
    const ask = (impl: typeof fetch, key = "key") =>
      suggestNextMessage(turn, key, impl, NEXT_MESSAGE_MODEL, why);
    expect(await ask(answering("NONE"))).toBeNull();
    expect(await ask(answering("make me a site for my bakery"))).toBeNull();
    expect(await ask(answering("x".repeat(81)))).toBeNull();
    expect(await ask(answering("Yes", false))).toBeNull();
    expect(why.mock.calls.map(([reason]) => reason)).toEqual([
      "none",
      "filtered",
      "filtered",
      "failed",
    ]);
    // No key: no call, nothing counted.
    const fetchImpl = answering("Yes");
    expect(await ask(fetchImpl, "")).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(why).toHaveBeenCalledTimes(4);
  });

  it("only repeats facts the turn already has: a made-up name or number is dropped", async () => {
    const shop = {
      ask: "Write an Instagram post for my bakery's sale. Prices start at 40.",
      reply:
        "Here it is. Want me to add your shop name, or a picture of the Diwali sweets?",
    };
    const guess = (line: string) =>
      suggestNextMessage(shop, "key", answering(line));
    // Made up: a name, a number, a place the turn never mentions.
    for (const line of [
      "Add my shop name: Sunny Bakes",
      "Yes, add 20% off",
      "Say we're open till 9",
      "Mention we're in Pune",
      "Use Priya's photo",
    ])
      expect(await guess(line)).toBeNull();
    // Known: words and numbers from the ask or the reply, any case.
    for (const line of [
      "Yes, add the Diwali sweets picture",
      "Make it start at 40",
      "I'll send the shop name later",
      "Make it shorter",
      "Yes, add the Diwali picture",
      "OK, make it shorter",
      "No, keep it short",
      "Use the Diwali sweets' colours",
      "Match Diwali’s colours",
    ])
      expect(await guess(line)).toBe(line);
  });
});

describe("nextMessageModel", () => {
  it("a paid plan's guess runs on the usual Flash model", () => {
    expect(nextMessageModel("paid", [])).toBe(NEXT_MESSAGE_MODEL);
    expect(nextMessageModel("basic", ["x-free"])).toBe(NEXT_MESSAGE_MODEL);
  });

  it("a free plan's (or an unknown one's) on a model the catalog marks free, a Flash first; none, no guess", () => {
    const free = ["zai-org/GLM-5.3", "deepseek-ai/DeepSeek-V4.1-Flash-1017"];
    expect(nextMessageModel("free", free)).toBe(
      "deepseek-ai/DeepSeek-V4.1-Flash-1017"
    );
    expect(nextMessageModel("unknown", free)).toBe(
      "deepseek-ai/DeepSeek-V4.1-Flash-1017"
    );
    expect(nextMessageModel("free", ["zai-org/GLM-5.3"])).toBe(
      "zai-org/GLM-5.3"
    );
    expect(nextMessageModel("free", [])).toBeNull();
    expect(nextMessageModel("unknown", [])).toBeNull();
  });
});
