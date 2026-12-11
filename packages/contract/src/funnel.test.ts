import { describe, expect, it } from "vitest";

import { FUNNEL_STEPS, modelProviderDetail } from "./funnel";

describe("feature usage steps", () => {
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
