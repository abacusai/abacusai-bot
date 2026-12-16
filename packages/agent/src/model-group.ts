/**
 * A model's group for usage counts: which kind of model a chat ran on, never
 * the model itself. Opus and GPT are the same group the context cap uses
 * (spend-policy's large-context rule).
 */
import { isOpenLlmReference } from "./openllm-id.js";
import { isLargeContextModel } from "./spend-policy.js";

export type ModelGroup = "router" | "opus_gpt" | "deepseek" | "other";

/** `provider/id` (or a bare id) → its group. */
export const modelGroup = (reference: string): ModelGroup => {
  const name = (reference.split("/").at(-1) ?? "").toLowerCase();
  if (isOpenLlmReference(reference) || name.startsWith("route-llm"))
    return "router";
  if (isLargeContextModel(reference)) return "opus_gpt";
  if (name.startsWith("deepseek")) return "deepseek";
  return "other";
};
