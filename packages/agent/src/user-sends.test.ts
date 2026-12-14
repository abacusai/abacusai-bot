import { afterEach, describe, expect, it, vi } from "vitest";

import { UserSends } from "./user-sends.js";

afterEach(() => vi.unstubAllEnvs());

describe("UserSends", () => {
  const DEEPSEEK = "abacus/deepseek-ai/DeepSeek-V4.1-Flash-1017";

  it("counts the chat's first message, then the next, with the model's group", () => {
    const sends = new UserSends();
    expect(sends.note("hello", undefined, DEEPSEEK)).toEqual({
      type: "turn_sent",
      group: "deepseek",
      first: true,
    });
    expect(sends.note("and this", undefined, "abacus/claude-opus-5-5")).toEqual(
      { type: "turn_sent", group: "opus_gpt", first: false }
    );
    expect(sends.note("on the router", undefined, "openllm/auto")?.group).toBe(
      "router"
    );
  });

  it("calls a resumed chat's message next when the user wrote in it before", () => {
    const resumed = new UserSends();
    resumed.seed("an earlier message");
    expect(resumed.note("hi", undefined, DEEPSEEK)?.first).toBe(false);
    const appOnly = new UserSends();
    appOnly.seed("  ");
    expect(appOnly.note("hi", undefined, DEEPSEEK)?.first).toBe(true);
  });

  it("does not count the app's own turn, and it leaves the next one first", () => {
    const sends = new UserSends();
    expect(
      sends.note("[first run] Introduce yourself.", undefined, DEEPSEEK)
    ).toBeNull();
    expect(
      sends.note(
        "Kick off.",
        { operator: { kind: "kickstart" } } as never,
        DEEPSEEK
      )
    ).toBeNull();
    expect(sends.note("hello", undefined, DEEPSEEK)?.first).toBe(true);
  });

  it.each([
    ["ABACUSAI_BOT_SENDER_CHAT"],
    ["ABACUSAI_BOT_ROUTINE_RUN"],
    ["ABACUSAI_BOT_NOBODY_PRESENT"],
  ])("does not count a chat with %s", (flag) => {
    vi.stubEnv(flag, "1");
    expect(new UserSends().note("hello", undefined, DEEPSEEK)).toBeNull();
  });
});
