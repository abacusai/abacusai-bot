import { afterEach, describe, expect, it, vi } from "vitest";

import { UserSends } from "./user-sends.js";

afterEach(() => vi.unstubAllEnvs());

describe("UserSends", () => {
  const DEEPSEEK = "abacus/deepseek-ai/DeepSeek-V4.1-Flash-1017";
  const OPUS = "abacus/claude-opus-5-5";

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

  it("calls a resumed chat's message next when the user wrote in it before", () => {
    const resumed = new UserSends();
    resumed.seed("an earlier message");
    expect(resumed.note("hi", undefined, DEEPSEEK)[0]).toEqual(
      expect.objectContaining({ first: false })
    );
    const appOnly = new UserSends();
    appOnly.seed("  ");
    expect(appOnly.note("hi", undefined, DEEPSEEK)[0]).toEqual(
      expect.objectContaining({ first: true })
    );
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
        "it ate my credits and didn't work",
        undefined,
        DEEPSEEK
      )
    ).toEqual([]);
  });

  it("counts a message naming credits or cost once per chat, whatever the plan or the model does", () => {
    const sends = new UserSends();
    sends.seed("hello");
    expect(
      sends.note("why is this using so many credits", undefined, OPUS)
    ).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
      { type: "credit_question", group: "opus_gpt" },
    ]);
    expect(sends.note("is there a cheaper price?", undefined, OPUS)).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: false },
    ]);
    expect(
      new UserSends().note(
        "quanto custa? estou gastando muito",
        undefined,
        DEEPSEEK
      )
    ).toContainEqual({ type: "credit_question", group: "deepseek" });
  });

  it("does not count the word in pasted code or in the app's own text", () => {
    const sends = new UserSends();
    expect(
      sends.note(
        "fix this:\n```js\nconst credits = cost * price;\n```",
        undefined,
        DEEPSEEK
      )
    ).toEqual([{ type: "turn_sent", group: "deepseek", first: true }]);
    expect(
      sends.note("rename `creditLimit` please", undefined, DEEPSEEK)
    ).toEqual([{ type: "turn_sent", group: "deepseek", first: false }]);
    expect(
      sends.note(
        "[first run] Tell them about credits and prices.",
        undefined,
        DEEPSEEK
      )
    ).toEqual([]);
  });

  it("counts every complaint, on any model, and one that names credits or cost once per chat", () => {
    const sends = new UserSends();
    expect(sends.note("the chart is wrong again", undefined, OPUS)).toEqual([
      { type: "turn_sent", group: "opus_gpt", first: true },
      { type: "user_complaint", group: "opus_gpt" },
    ]);
    expect(
      sends.note("não funcionou e gastou meus créditos", undefined, DEEPSEEK)
    ).toEqual([
      { type: "turn_sent", group: "deepseek", first: false },
      { type: "user_complaint", group: "deepseek" },
      { type: "credit_question", group: "deepseek" },
      { type: "credit_complaint", group: "deepseek" },
    ]);
    expect(
      sends.note("still broken, too expensive", undefined, DEEPSEEK)
    ).toEqual([
      { type: "turn_sent", group: "deepseek", first: false },
      { type: "user_complaint", group: "deepseek" },
    ]);
  });

  it("does not count again in a resumed chat whose history already made the once-per-chat counts", () => {
    const history = [
      {
        role: "user",
        content: [
          { type: "text", text: "it ate my credits and still didn't work" },
        ],
      },
      {
        role: "assistant",
        content: [{ type: "text", text: "Sorry about the credits." }],
      },
    ];
    const resumed = new UserSends();
    resumed.seed("it ate my credits and still didn't work", history);
    expect(
      resumed.note("still broken and so expensive", undefined, DEEPSEEK)
    ).toEqual([
      { type: "turn_sent", group: "deepseek", first: false },
      { type: "user_complaint", group: "deepseek" },
    ]);
    // Reset to a fresh chat: both count again.
    resumed.seed("");
    expect(
      resumed.note("still broken and so expensive", undefined, DEEPSEEK)
    ).toHaveLength(4);
    // The assistant's words never count as the user's.
    const plain = new UserSends();
    plain.seed("hi", [history[1]]);
    expect(
      plain.note("what does a credit cost?", undefined, DEEPSEEK)
    ).toContainEqual({ type: "credit_question", group: "deepseek" });
  });
});
