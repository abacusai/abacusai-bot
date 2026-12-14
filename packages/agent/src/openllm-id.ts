/** OpenLLM's picker id, apart from openllm.ts so model-group.ts imports nothing heavy. */

/** Must match the `openllm/auto` entry in the desktop catalog. */
export const OPENLLM_ID = "openllm/auto";

export const isOpenLlmReference = (
  reference: string | null | undefined
): boolean => reference?.trim() === OPENLLM_ID;
