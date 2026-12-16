/**
 * What the voice layer knows of the work agent, read off the chat: the run
 * going (how long, its step now, its steps so far), a card waiting on the
 * user, or how the last run ended. The talker reads this
 * with every call, so "how's it going" names the real step.
 *
 * Tool arguments, card contents and chat text stay out of status.
 */
import type { UIMessage } from "@tanstack/ai-client";

import { hiddenUserMessage } from "#renderer/lib/user-message";

export interface WorkView {
  messages: readonly UIMessage[];
  active: { runId: string; startedAt: number } | null;
  outcomes: readonly { runId: string; kind: string; endedAt: number }[];
  cardWaiting: boolean;
}

const seconds = (ms: number): string =>
  `${Math.max(0, Math.round(ms / 1000))} s`;

interface Step {
  name: string;
  done: boolean;
}

/** The tool calls since the last thing the user said. */
const sinceUser = (messages: readonly UIMessage[]) => {
  let from = messages.length;
  while (from > 0) {
    const message = messages[from - 1]!;
    if (message.role === "user" && !hiddenUserMessage(message)) break;
    from--;
  }
  const parts = messages
    .slice(from)
    .filter((message) => message.role === "assistant")
    .flatMap((message) => message.parts);
  const results = new Set(
    parts.flatMap((part) =>
      part.type === "tool-result" ? [part.toolCallId] : []
    )
  );
  const steps: Step[] = parts.flatMap((part) =>
    part.type === "tool-call"
      ? [
          {
            name: part.name,
            done: results.has(part.id),
          },
        ]
      : []
  );
  return steps;
};

/** The status the talker reads with every call. */
export const workStatus = (view: WorkView, now: number): string => {
  const lines: string[] = [];
  const steps = sinceUser(view.messages);
  if (view.active != null) {
    lines.push(
      `A task is running, for ${seconds(now - view.active.startedAt)}.`
    );
    const current = steps.at(-1);
    if (current != null)
      lines.push(
        `Step now: ${current.name}${current.done ? ", done; deciding the next step" : ""}. Steps so far: ${steps.length}.`
      );
    else lines.push("It is thinking; no step taken yet.");
  } else {
    const last = view.outcomes.at(-1);
    if (last == null) lines.push("No task yet in this chat.");
    else {
      lines.push(
        `No task running. The last one ended ${seconds(now - last.endedAt)} ago: ${last.kind === "success" ? "finished" : last.kind === "cancelled" ? "stopped" : "failed"}, after ${steps.length} steps.`
      );
    }
  }
  lines.push(
    view.cardWaiting ? "A card is waiting on screen." : "No card waiting."
  );
  return lines.join("\n");
};
