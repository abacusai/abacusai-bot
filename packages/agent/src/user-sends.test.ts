import { afterEach, describe, expect, it, vi } from "vitest";

import type { UserTextTags } from "./protocol.js";
import { usageCounts } from "./user-sends.js";

afterEach(() => vi.unstubAllEnvs());

const DEEPSEEK = "abacus/deepseek-ai/DeepSeek-V4.1-Flash-1017";
const OPUS = "abacus/claude-opus-5-5";
const counted = (text: string, model: string, userText?: UserTextTags) =>
  usageCounts(text, userText, model);

describe("usageCounts", () => {
  it("counts each message with the model's group", () => {
    expect(counted("hello", DEEPSEEK)).toEqual([
      { type: "turn_sent", category: "other", group: "deepseek" },
    ]);
    expect(counted("and this", OPUS)).toEqual([
      { type: "turn_sent", category: "other", group: "opus_gpt" },
    ]);
  });

  it("does not count the app's own turn", () => {
    expect(counted("[first run] Introduce yourself.", DEEPSEEK)).toEqual([]);
    expect(
      counted("Kick off.", DEEPSEEK, {
        operator: { kind: "kickstart" },
      } as never)
    ).toEqual([]);
  });

  it.each([
    ["ABACUSAI_BOT_SENDER_CHAT"],
    ["ABACUSAI_BOT_ROUTINE_RUN"],
    ["ABACUSAI_BOT_NOBODY_PRESENT"],
  ])("counts nothing in a chat with %s", (flag) => {
    vi.stubEnv(flag, "1");
    expect(counted("it still doesn't open", DEEPSEEK)).toEqual([]);
  });

  it("counts each complaint and each question about spend, message by message", () => {
    expect(counted("it still doesn't open", OPUS)).toEqual([
      { type: "turn_sent", category: "other", group: "opus_gpt" },
      { type: "user_complaint", group: "opus_gpt" },
    ]);
    // The same question twice counts twice: nothing is remembered, so a
    // stopped, edited or reopened chat cannot count it differently.
    for (let i = 0; i < 2; i++)
      expect(counted("why is this using so many credits", OPUS)).toEqual([
        { type: "turn_sent", category: "other", group: "opus_gpt" },
        { type: "credit_question", group: "opus_gpt" },
      ]);
    expect(
      counted("it ate my credits and it still doesn't work", OPUS)
    ).toEqual([
      { type: "turn_sent", category: "other", group: "opus_gpt" },
      { type: "user_complaint", group: "opus_gpt" },
      { type: "credit_question", group: "opus_gpt" },
    ]);
  });

  it.each([
    "still doesn’t work",
    "same error",
    "it failed again",
    "mesmo erro",
    "çalışmıyor",
    "sigue sin funcionar",
    "funktioniert immer noch nicht",
    "même erreur",
    "ancora non funziona",
    "masih tidak berfungsi",
    "het werkt nog steeds niet",
    "nadal nie działa",
    "また同じエラーです",
    "아직도 안 돼",
    "还是不行",
    "還是不行",
    "फिर वही गलती",
    "it doesn't work",
    "this is broken",
    "não funciona",
    "काम नहीं कर रहा",
  ])("counts a failure in %s", (text) => {
    expect(
      counted(text, OPUS).some((event) => event.type === "user_complaint")
    ).toBe(true);
  });

  it.each([
    "no, make it blue",
    "do not change this",
    "handle an error",
    "again please",
    "still here",
    "error: same error",
    "`same error`",
    "çalışmıyor mu?",
    "is it working?",
  ])("ignores %s", (text) => {
    expect(
      counted(text, OPUS).some((event) => event.type === "user_complaint")
    ).toBe(false);
  });

  it.each([
    ["build a landing page", "site"],
    ["make a pitch deck", "document"],
    ["research tax rules", "research"],
    ["debug my code", "coding"],
    ["automate updates", "automation"],
    ["analyze this CSV", "data"],
    ["draft an email", "writing"],
    ["make a video", "media"],
    ["hello", "other"],
    ["build me a to-do app", "site"],
    ["मेरे लिए एक वेबसाइट बनाओ", "site"],
    ["kafem için bir uygulama yap", "site"],
    ["what is my zip code", "other"],
    ["yaz tatili için plan", "other"],
  ])("classifies %s", (text, category) => {
    expect(counted(text, OPUS)[0]?.category ?? "other").toBe(category);
  });

  it("reads a long run of whitespace at once", () => {
    const spaces = " ".repeat(100_000);
    for (const text of [
      spaces,
      `review this\n${spaces}\`x\`\nthanks`,
      `why so many credits\n${spaces}x`,
      `${"\t".repeat(100_000)}\n`,
    ]) {
      const started = performance.now();
      counted(text, DEEPSEEK);
      expect(performance.now() - started).toBeLessThan(50);
    }
  });
});
