import { afterEach, describe, expect, it, vi } from "vitest";

import type { UserTextTags } from "./protocol.js";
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
const sends = (): UserSends => new UserSends();
const counted = async (
  user: UserSends,
  text: string,
  model: string,
  userText?: UserTextTags
) => user.note(text, userText, model);

const seeded = (messages: unknown[]): UserSends => {
  const user = sends();
  seedChat(messages, new RecentOwnWords(), user);
  return user;
};

describe("UserSends", () => {
  it("counts the chat's first message, then the next, with the model's group", async () => {
    const user = sends();
    expect(await counted(user, "hello", DEEPSEEK)).toEqual([
      { type: "turn_sent", group: "deepseek", first: true },
    ]);
    expect(await counted(user, "and this", OPUS)).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
    ]);
    expect((await counted(user, "on the router", "openllm/auto"))[0]).toEqual(
      expect.objectContaining({ group: "router" })
    );
  });

  it("calls a resumed chat's message next only when the user wrote in it before", async () => {
    expect(
      (await counted(seeded([user("an earlier message")]), "hi", DEEPSEEK))[0]
    ).toEqual(expect.objectContaining({ first: false }));
    expect(
      (
        await counted(
          seeded([
            user("[first run] Introduce yourself."),
            assistant("Hello!"),
          ]),
          "hi",
          DEEPSEEK
        )
      )[0]
    ).toEqual(expect.objectContaining({ first: true }));
  });

  it("does not count the app's own turn, and it leaves the next one first", async () => {
    const user = sends();
    expect(
      await counted(user, "[first run] Introduce yourself.", DEEPSEEK)
    ).toEqual([]);
    expect(
      await counted(user, "Kick off.", DEEPSEEK, {
        operator: { kind: "kickstart" },
      } as never)
    ).toEqual([]);
    expect((await counted(user, "hello", DEEPSEEK))[0]).toEqual(
      expect.objectContaining({ first: true })
    );
  });

  it.each([
    ["ABACUSAI_BOT_SENDER_CHAT"],
    ["ABACUSAI_BOT_ROUTINE_RUN"],
    ["ABACUSAI_BOT_NOBODY_PRESENT"],
  ])("counts nothing in a chat with %s", async (flag) => {
    vi.stubEnv(flag, "1");
    expect(await counted(sends(), "it still doesn't open", DEEPSEEK)).toEqual(
      []
    );
  });

  it("counts each complaint its words show, on any model, and a question about spend once per chat", async () => {
    const user = sends();
    expect(await counted(user, "it still doesn't open", OPUS)).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: true },
      { type: "user_complaint", group: "opus_gpt" },
    ]);
    expect(
      await counted(user, "why is this using so many credits", OPUS)
    ).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
      { type: "credit_question", group: "opus_gpt" },
    ]);
    expect(
      await counted(user, "how many credits do I have left?", OPUS)
    ).toHaveLength(1);
    expect(
      await counted(user, "it ate my credits and it still doesn't work", OPUS)
    ).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
      { type: "user_complaint", group: "opus_gpt" },
    ]);
  });

  it("reads a resumed chat's spend question off its history, without the reply quote, and starts over on a reset", async () => {
    const chat = seeded([
      user("why did this eat so many credits?"),
      assistant("Sorry, let me check."),
    ]);
    expect(
      await counted(chat, "why is this using so many credits", DEEPSEEK)
    ).toEqual([{ type: "turn_sent", group: "deepseek", first: false }]);
    // A quoted reply that names credits is the assistant's words, not theirs.
    const quoted = seeded([
      user("> Assistant:\n> This used 40 credits so far.\n\nok thanks"),
    ]);
    expect(
      await counted(quoted, "why is this using so many credits", DEEPSEEK)
    ).toContainEqual({ type: "credit_question", group: "deepseek" });
    // A reset: a new chat, counted from the start.
    seedChat([], new RecentOwnWords(), chat);
    expect(
      await counted(chat, "why is this using so many credits", DEEPSEEK)
    ).toEqual([
      { type: "turn_sent", group: "deepseek", first: true },
      { type: "credit_question", group: "deepseek" },
    ]);
  });
});
