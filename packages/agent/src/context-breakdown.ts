/**
 * What fills a chat, for the ring by the chat box: the same 100% as the
 * point where the chat is summarised (the spend governor's cap), split into
 * the parts a request carries. The total is the provider's own count of the
 * last request, the one finished runs report, so the parts add up to it.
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
 * The provider's own count of the chat: what the last request sent, the
 * figure each finished run reports, so the ring reads the same closed, open
 * and in /context. A request from before the latest summary measured another
 * history (the turns a summary keeps still carry it), so it is not used;
 * null then, and before any request reported.
 */
const providerCount = (session: MeasuredSession): number | null => {
  const summarisedAt = Math.max(
    0,
    ...session.messages.map((message) => {
      const { role, timestamp } = message as {
        role?: string;
        timestamp?: number;
      };
      return role === "compactionSummary" ? (timestamp ?? 0) : 0;
    })
  );
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const { usage, timestamp } = session.messages[index] as {
      usage?: { input?: number; cacheRead?: number; cacheWrite?: number };
      timestamp?: number;
    };
    if (summarisedAt > 0 && (timestamp ?? 0) <= summarisedAt) return null;
    const real =
      (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
    if (real > 0) return real;
  }
  return null;
};

/**
 * `personal`: the system prompt's blocks that are the user's own (profile,
 * memory, instructions); the rest of it is the app's.
 */
export const contextBreakdown = (
  session: MeasuredSession,
  cap: number,
  personal: readonly (string | null | undefined)[]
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
  // The parts are estimates (about 4 characters a token). The app's own
  // (English instructions, tool schemas) stay as estimated; the chat's, which
  // a script like Hindi or Chinese makes far longer than estimated, share out
  // the rest of the provider's count.
  const fixed = raw.memory + raw.tools + raw.app;
  const chat = raw.conversation + raw.results + raw.summary;
  const count = providerCount(session);
  const scale =
    count != null && chat > 0 && count > fixed ? (count - fixed) / chat : 1;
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
