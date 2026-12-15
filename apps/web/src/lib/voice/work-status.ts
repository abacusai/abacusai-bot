/**
 * What the voice layer knows of the work agent, read off the chat: the run
 * going (how long, its step now, its steps so far), a card waiting on the
 * user, or how the last run ended and what it said. The talker reads this
 * with every call, so "how's it going" names the real step.
 *
 * Tool names and their short inputs are given (the talker needs "writing
 * the styles"); its prompt says never to speak paths or code.
 */
import type { UIMessage } from "@tanstack/ai-client";

import { hiddenUserMessage } from "#renderer/lib/user-message";

/** A card waiting on the user, as the talker reads it. */
export interface WaitingCard {
  id: string;
  /** A question card: its questions and their options. */
  question?: string;
  options: string[];
  /** A permission card: what it is for, in words ("run a command"). */
  permission?: string;
}

export interface WorkView {
  messages: readonly UIMessage[];
  active: { runId: string; startedAt: number } | null;
  outcomes: readonly { runId: string; kind: string; endedAt: number }[];
  card: WaitingCard | null;
}

const seconds = (ms: number): string =>
  `${Math.max(0, Math.round(ms / 1000))} s`;

const short = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

interface Step {
  name: string;
  input: string;
  done: boolean;
}

/** The tool calls and the words since the last thing the user said. */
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
            input: short(part.arguments ?? "", 80),
            done: results.has(part.id),
          },
        ]
      : []
  );
  const words =
    parts
      .flatMap((part) =>
        part.type === "text" ? [(part as { content: string }).content] : []
      )
      .at(-1) ?? "";
  return { steps, words };
};

export const cardLine = (card: WaitingCard): string =>
  card.question != null
    ? `The work agent asks: "${card.question}"${card.options.length > 0 ? ` Options: ${card.options.join(", ")}.` : ""}`
    : `The work agent asks permission to ${card.permission ?? "go on"}. Options: ${card.options.join(", ")}.`;

/** The status the talker reads with every call. */
export const workStatus = (view: WorkView, now: number): string => {
  const lines: string[] = [];
  const { steps, words } = sinceUser(view.messages);
  if (view.active != null) {
    lines.push(
      `A task is running, for ${seconds(now - view.active.startedAt)}.`
    );
    const current = steps.at(-1);
    if (current != null)
      lines.push(
        `Step now: ${current.name} (${current.input})${current.done ? ", done; deciding the next step" : ""}. Steps so far: ${steps.length}.`
      );
    else lines.push("It is thinking; no step taken yet.");
    if (words !== "")
      lines.push(`Its latest words in the chat: "${short(words, 300)}"`);
  } else {
    const last = view.outcomes.at(-1);
    if (last == null) lines.push("No task yet in this chat.");
    else {
      lines.push(
        `No task running. The last one ended ${seconds(now - last.endedAt)} ago: ${last.kind === "success" ? "finished" : last.kind === "cancelled" ? "stopped" : "failed"}, after ${steps.length} steps.`
      );
      if (words !== "")
        lines.push(`Its final words in the chat: "${short(words, 600)}"`);
    }
  }
  lines.push(
    view.card != null
      ? `Waiting on the user: ${cardLine(view.card)}`
      : "No card waiting."
  );
  return lines.join("\n");
};
