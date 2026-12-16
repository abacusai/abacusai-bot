import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { MessageVerdict } from "./message-judge.js";
import type { UserTextTags } from "./protocol.js";
import { RecentOwnWords } from "./reply-language.js";
import { readAsked, seedChat, storeAsked, UserSends } from "./user-sends.js";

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
/** A judge that knows a few messages; any other, or a failed call, is no verdict. */
const VERDICTS: Record<string, MessageVerdict> = {
  "it still doesn't open": { complaint: true, spend: false },
  "why is this using so many credits": { complaint: false, spend: true },
  "how many credits do I have left?": { complaint: false, spend: true },
  "it ate my credits and it still doesn't work": {
    complaint: true,
    spend: true,
  },
};
const judge = vi.fn(async (words: string) => VERDICTS[words] ?? null);
const sends = (): UserSends => new UserSends(judge);
const counted = async (
  user: UserSends,
  text: string,
  model: string,
  userText?: UserTextTags
) => {
  const { now, later } = user.note(text, userText, model);
  return [...now, ...(await later)];
};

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

  it("does not count or judge the app's own turn, and it leaves the next one first", async () => {
    const user = sends();
    judge.mockClear();
    expect(
      await counted(user, "[first run] Introduce yourself.", DEEPSEEK)
    ).toEqual([]);
    expect(
      await counted(user, "Kick off.", DEEPSEEK, {
        operator: { kind: "kickstart" },
      } as never)
    ).toEqual([]);
    expect(judge).not.toHaveBeenCalled();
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

  it("counts each complaint the judge finds, on any model, and a question about spend once per chat", async () => {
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

  it("counts only turn_sent when the judge has no verdict", async () => {
    expect(
      await counted(sends(), "something the judge cannot read", OPUS)
    ).toEqual([{ type: "turn_sent", group: "opus_gpt", first: true }]);
    expect(
      await counted(new UserSends(), "it still doesn't open", OPUS)
    ).toEqual([{ type: "turn_sent", group: "opus_gpt", first: true }]);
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

  it("drops a verdict that lands after the chat was reset", async () => {
    let answer: (verdict: MessageVerdict) => void = () => {};
    const chat = new UserSends(
      () => new Promise((resolve) => (answer = resolve))
    );
    const { later } = chat.note("why so many credits", undefined, DEEPSEEK);
    seedChat([], new RecentOwnWords(), chat);
    answer({ complaint: true, spend: true });
    expect(await later).toEqual([]);
    // The new chat's own spend question still counts.
    const next = chat.note("why so many credits", undefined, DEEPSEEK);
    answer({ complaint: false, spend: true });
    expect(await next.later).toEqual([
      { type: "credit_question", group: "deepseek" },
    ]);
  });

  it("keeps the counted spend question with the chat, so a reopened one neither counts it again nor guesses", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "usage-"));
    const file = path.join(dir, "chat.jsonl");
    try {
      expect(readAsked(file)).toBeUndefined();
      storeAsked(file, true);
      const reopened = sends();
      seedChat([], new RecentOwnWords(), reopened, readAsked(file));
      expect(reopened.counted).toBe(true);
      storeAsked(file, false);
      const cleared = sends();
      // Its words read as a spend question, but the judge said no.
      seedChat(
        [{ role: "user", content: "why so many credits" }],
        new RecentOwnWords(),
        cleared,
        readAsked(file)
      );
      expect(cleared.counted).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
