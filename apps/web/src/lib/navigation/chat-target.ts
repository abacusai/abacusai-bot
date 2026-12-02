import type { SessionRow } from "@abacus-ai/contract/contract/rows";

export interface ChatTarget {
  to: string;
  params: Record<string, string>;
  search?: Record<string, string>;
}

/** Where a chat opens: a routine's run, a bot's chat (or the bot), or a session. */
export const chatTarget = (
  s: SessionRow | undefined,
  sessionId: string
): ChatTarget | null => {
  if (!s) return null;
  if (s.routineId)
    return {
      to: "/routines/$routineId",
      params: { routineId: s.routineId },
      search: { run: sessionId },
    };
  if (s.owner)
    return s.owner.role === "forever"
      ? { to: "/bots/$botId", params: { botId: s.owner.botId } }
      : {
          to: "/bots/$botId/chats/$sessionId",
          params: { botId: s.owner.botId, sessionId },
        };
  return { to: "/sessions/$sessionId", params: { sessionId } };
};
