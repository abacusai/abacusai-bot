/**
 * What fills a chat, for the ring by the chat box: the same 100% as the
 * point where the chat is summarised (the spend governor's cap), split into
 * the parts a request carries. The total is the chat's size as the ring
 * shows it (the spend governor's `chatSize`), so the parts add up to it.
 */

import { fixedTokens } from "./extensions/spend-governor.js";
import type { ContextPart } from "./protocol.js";
import { messageTokens, textTokens } from "./text-tokens.js";

interface MeasuredSession {
  systemPrompt: string;
  messages: readonly unknown[];
  agent: { state: { tools?: readonly unknown[] } };
}

const kindOf = (message: unknown): ContextPart["kind"] => {
  const role = (message as { role?: string }).role;
  if (role === "toolResult" || role === "bashExecution") return "results";
  if (role === "compactionSummary" || role === "branchSummary")
    return "summary";
  return "conversation";
};

/**
 * `personal`: the system prompt's blocks that are the user's own (profile,
 * memory, instructions); the rest of it is the app's.
 */
export const contextBreakdown = (
  session: MeasuredSession,
  cap: number,
  personal: readonly (string | null | undefined)[],
  total: number
): { percent: number; tokens: number; cap: number; parts: ContextPart[] } => {
  const memory = personal.reduce<number>(
    (sum, block) =>
      block != null && session.systemPrompt.includes(block)
        ? sum + textTokens(block)
        : sum,
    0
  );
  const raw: Record<ContextPart["kind"], number> = {
    conversation: 0,
    results: 0,
    summary: 0,
    memory,
    tools: fixedTokens(session) - textTokens(session.systemPrompt),
    app: Math.max(0, textTokens(session.systemPrompt) - memory),
  };
  for (const message of session.messages)
    raw[kindOf(message)] += messageTokens(message as never);
  // The parts are estimates. The app's own (instructions, tool schemas) stay
  // as estimated; the chat's share out the rest of the total.
  const fixed = raw.memory + raw.tools + raw.app;
  const chat = raw.conversation + raw.results + raw.summary;
  const scale = chat > 0 && total > fixed ? (total - fixed) / chat : 1;
  const ofChat = new Set<ContextPart["kind"]>([
    "conversation",
    "results",
    "summary",
  ]);
  const parts = (Object.keys(raw) as ContextPart["kind"][])
    .map((kind) => ({
      kind,
      tokens: Math.round(ofChat.has(kind) ? raw[kind] * scale : raw[kind]),
    }))
    .filter((part) => part.tokens > 0);
  const tokens = parts.reduce((sum, part) => sum + part.tokens, 0);
  return { percent: (tokens / cap) * 100, tokens, cap, parts };
};
