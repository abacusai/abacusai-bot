import { describe, expect, it } from "vitest";

import {
  chatSummarizedDetail,
  funnelDetail,
  turnSentDetail,
  FUNNEL_STEPS,
  modelProviderDetail,
  withModelGroup,
} from "./funnel";
import { RATING_TASK_TYPES } from "./rating-prompt";

describe("feature usage steps", () => {
  it("says who summarized a chat and its model's group, short enough to send whole", () => {
    expect(chatSummarizedDetail({ by: "auto", group: "router" })).toBe(
      "auto_router"
    );
    expect(chatSummarizedDetail({ by: "user", group: "opus_gpt" })).toBe(
      "user_opus_gpt"
    );
    // An older agent sends no group: who only, as before.
    expect(chatSummarizedDetail({ by: "auto" })).toBe("auto");
    for (const by of ["auto", "user"])
      for (const group of ["router", "opus_gpt", "deepseek", "other"])
        expect(chatSummarizedDetail({ by, group })).toBe(`${by}_${group}`);
  });

  it("names a model by its provider only, as a short code", () => {
    expect(modelProviderDetail("abacus/route-llm")).toBe("abacus");
    expect(modelProviderDetail("openrouter/meta-llama/llama-4:free")).toBe(
      "openrouter"
    );
    expect(modelProviderDetail("openllm/auto")).toBe("openllm");
    expect(modelProviderDetail("openai-codex/gpt-5")).toBe("openai_codex");
    // A custom provider's id is the user's own words: never sent.
    expect(modelProviderDetail("acme-internal-vllm/llama")).toBe("custom");
    expect(modelProviderDetail("")).toBe("");
  });

  it("lists every step the new features report", () => {
    for (const step of [
      "new_line_shown",
      "new_line_jump",
      "quit_question_shown",
      "quit_question_answer",
      "chat_summarized",
      "chat_model_picked",
      "default_model_changed",
    ])
      expect(FUNNEL_STEPS).toContain(step);
  });
});

describe("withModelGroup", () => {
  it("ends a step's detail on the group of the chat's model, and leaves it when none runs", () => {
    expect(withModelGroup("complaint_paid", "abacus/claude-opus-5-5")).toBe(
      "complaint_paid_opus_gpt"
    );
    expect(withModelGroup("site_rough", "openllm/auto")).toBe(
      "site_rough_router"
    );
    expect(
      withModelGroup("good", "abacus/deepseek-ai/DeepSeek-V4.1-Flash-1017")
    ).toBe("good_deepseek");
    expect(withModelGroup("up", null)).toBe("up");
    // The group is last everywhere, turn_sent's too.
    expect(turnSentDetail({ group: "opus_gpt", first: true })).toBe(
      "first_opus_gpt"
    );
    // The longest detail it ends still keeps its group whole within funnelDetail's cut.
    for (const task of RATING_TASK_TYPES)
      expect(
        funnelDetail(withModelGroup(task, "abacus/claude-opus-5-5"))
      ).toMatch(/_opus_gpt$/);
  });
});
