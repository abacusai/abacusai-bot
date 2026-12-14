import { afterEach, describe, expect, it, vi } from "vitest";

import { RecentOwnWords } from "./reply-language.js";
import { seedChat, UserSends } from "./user-sends.js";

afterEach(() => vi.unstubAllEnvs());

const DEEPSEEK = "abacus/deepseek-ai/DeepSeek-V4.1-Flash-1017";
const OPUS = "abacus/claude-opus-5-5";
const user = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
});
const assistant = (text: string) => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
const seeded = (messages: unknown[]): UserSends => {
  const sends = new UserSends();
  seedChat(messages, new RecentOwnWords(), sends);
  return sends;
};

describe("UserSends", () => {
  it("counts the chat's first message, then the next, with the model's group", () => {
    const sends = new UserSends();
    expect(sends.note("hello", undefined, DEEPSEEK)).toEqual([
      { type: "turn_sent", group: "deepseek", first: true },
    ]);
    expect(sends.note("and this", undefined, OPUS)).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
    ]);
    expect(sends.note("on the router", undefined, "openllm/auto")[0]).toEqual(
      expect.objectContaining({ group: "router" })
    );
  });

  it("calls a resumed chat's message next only when the user wrote in it before", () => {
    expect(
      seeded([user("an earlier message")]).note("hi", undefined, DEEPSEEK)[0]
    ).toEqual(expect.objectContaining({ first: false }));
    expect(
      seeded([
        user("[first run] Introduce yourself."),
        assistant("Hello!"),
      ]).note("hi", undefined, DEEPSEEK)[0]
    ).toEqual(expect.objectContaining({ first: true }));
  });

  it("does not count the app's own turn, and it leaves the next one first", () => {
    const sends = new UserSends();
    expect(
      sends.note("[first run] Introduce yourself.", undefined, DEEPSEEK)
    ).toEqual([]);
    expect(
      sends.note(
        "Kick off.",
        { operator: { kind: "kickstart" } } as never,
        DEEPSEEK
      )
    ).toEqual([]);
    expect(sends.note("hello", undefined, DEEPSEEK)[0]).toEqual(
      expect.objectContaining({ first: true })
    );
  });

  it.each([
    ["ABACUSAI_BOT_SENDER_CHAT"],
    ["ABACUSAI_BOT_ROUTINE_RUN"],
    ["ABACUSAI_BOT_NOBODY_PRESENT"],
  ])("counts nothing in a chat with %s", (flag) => {
    vi.stubEnv(flag, "1");
    expect(
      new UserSends().note(
        "it still doesn't work and it ate my credits",
        undefined,
        DEEPSEEK
      )
    ).toEqual([]);
  });

  it("counts each complaint about the result, on any model, and a question about spend once per chat", () => {
    const sends = new UserSends();
    expect(sends.note("make it not blue", undefined, OPUS)).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: true },
    ]);
    expect(sends.note("it still doesn't open", undefined, OPUS)).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
      { type: "user_complaint", group: "opus_gpt" },
    ]);
    expect(
      sends.note("why is this using so many credits", undefined, OPUS)
    ).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
      { type: "credit_question", group: "opus_gpt" },
    ]);
    expect(
      sends.note("how many credits do I have left?", undefined, OPUS)
    ).toHaveLength(1);
    expect(
      sends.note("it still doesn't work and it ate my credits", undefined, OPUS)
    ).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
      { type: "user_complaint", group: "opus_gpt" },
      { type: "credit_complaint", group: "opus_gpt" },
    ]);
  });

  it("reads a resumed chat's counts off its history, without the reply quote, and starts over on a reset", () => {
    const sends = seeded([
      user("it ate my credits and still didn't work"),
      assistant("Sorry, let me check."),
    ]);
    expect(
      sends.note("why is this using so many credits", undefined, DEEPSEEK)
    ).toEqual([{ type: "turn_sent", group: "deepseek", first: false }]);
    // A quoted reply that names credits is the assistant's words, not theirs.
    const quoted = seeded([
      user("> Assistant:\n> This used 40 credits so far.\n\nok thanks"),
    ]);
    expect(
      quoted.note("why so many credits?", undefined, DEEPSEEK)
    ).toContainEqual({ type: "credit_question", group: "deepseek" });
    // A reset: a new chat, counted from the start.
    seedChat([], new RecentOwnWords(), sends);
    expect(
      sends.note("why is this using so many credits", undefined, DEEPSEEK)
    ).toEqual([
      { type: "turn_sent", group: "deepseek", first: true },
      { type: "credit_question", group: "deepseek" },
    ]);
  });

  it("counts a voice turn as a message, never as a complaint", () => {
    const sends = new UserSends();
    expect(
      sends.note(
        "no wait, it still doesn't work and it ate my credits",
        { voice: true },
        DEEPSEEK
      )
    ).toEqual([
      { type: "turn_sent", group: "deepseek", first: true },
      { type: "credit_question", group: "deepseek" },
    ]);
  });
});
