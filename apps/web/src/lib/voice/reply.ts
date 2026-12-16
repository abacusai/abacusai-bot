/**
 * What voice mode reads out of the chat: a turn's reply as one text, and a
 * question card as a line to say.
 */
import type { UIMessage } from "@tanstack/ai-client";

import { hiddenUserMessage } from "#renderer/lib/user-message";

/**
 * The assistant's words after the user message at `from`, in pieces: the
 * words before a tool call and those after it are two things said.
 */
export const replyAfter = (
  messages: readonly UIMessage[],
  from: number
): string[] => {
  const pieces: string[] = [];
  for (const message of messages.slice(from + 1)) {
    // Up to the next thing the user said: a later turn's reply is not this one's.
    if (message.role === "user" && !hiddenUserMessage(message)) break;
    if (message.role !== "assistant") continue;
    for (const part of message.parts)
      if (
        part.type === "text" &&
        (part as { metadata?: { abacus?: { kind?: string } } }).metadata?.abacus
          ?.kind == null
      )
        pieces.push((part as { content: string }).content);
  }
  return pieces;
};

/** A question card, as the voice reads it. */
export const questionLine = (
  questions: readonly { question: string; options: { label: string }[] }[]
): string =>
  questions
    .map((q) => {
      const labels = q.options.map((option) => option.label);
      return labels.length > 0
        ? `${q.question} You can say: ${labels.join(", ")}.`
        : q.question;
    })
    .join(" ");
