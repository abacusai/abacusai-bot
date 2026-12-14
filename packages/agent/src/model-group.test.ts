import { describe, expect, it } from "vitest";

import { modelGroup } from "./model-group.js";

describe("modelGroup", () => {
  it.each([
    ["openllm/auto", "router"],
    ["abacus/route-llm-code", "router"],
    ["abacus/route-llm-code-low", "router"],
    ["abacus/claude-opus-5-5", "opus_gpt"],
    ["anthropic/claude-opus-5", "opus_gpt"],
    ["abacus/gpt-5.6-terra", "opus_gpt"],
    ["openai/gpt-oss-120b", "opus_gpt"],
    ["abacus/deepseek-ai/DeepSeek-V4.1-Flash-1017", "deepseek"],
    ["abacus/gpt-6.3-astra", "other"],
    ["abacus/claude-sonnet-5-5", "other"],
    ["abacus/kimi-k3", "other"],
    ["", "other"],
  ])("%s → %s", (reference, group) => {
    expect(modelGroup(reference)).toBe(group);
  });
});
