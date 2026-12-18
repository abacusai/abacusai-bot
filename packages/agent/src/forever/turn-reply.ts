/**
 * What one `send` answers, reported once as `turn_reply`: the ids of the
 * messages it answers, its final assistant message, and whether it failed
 * (with the failure's cause, so a chat app can say the right thing).
 * The final message is the last one the main session wrote words in; a
 * sub-agent's words never reach it. Only a send or steer with an id asks.
 * An answer the turn had already finished when a steer reopened it goes out
 * at once as `turn_answer`, since the next message would replace it.
 */
import type { AgentEvent } from "../protocol.js";
import { isReaction } from "./reply-end.js";

type TurnAnswer = Extract<AgentEvent, { type: "turn_answer" }>;

/**
 * Whether an assistant message calls a tool: its words were narration. A
 * reaction is no work, so the words beside it are the reply.
 */
export function callsTool(message: unknown): boolean {
  const content = (message as { content?: unknown } | undefined)?.content;
  return (
    Array.isArray(content) &&
    content.some(
      (part) =>
        (part as { type?: unknown }).type === "toolCall" &&
        !isReaction((part as { name?: unknown }).name)
    )
  );
}

export class TurnReply {
  private ids: string[] = [];
  private final = "";
  private draft = "";
  /** `final` ended its step with no tool call: the turn's answer, not narration. */
  private finished = false;
  private failed = false;
  private cause: string | undefined;
  private open = false;

  /** A send starts; `messageId` is the sender's id for it. */
  begin(messageId?: string): void {
    this.ids = [];
    this.final = "";
    this.draft = "";
    this.finished = false;
    this.failed = false;
    this.cause = undefined;
    this.open = true;
    this.answers(messageId);
  }

  /**
   * A message steered into this turn: its answer is this turn's. Returns the
   * finished answer it reopened the turn behind, for the messages before it.
   */
  answers(messageId?: string): TurnAnswer | null {
    const answered =
      this.open && this.finished && this.ids.length > 0
        ? {
            type: "turn_answer" as const,
            messageIds: [...this.ids],
            text: this.final,
          }
        : null;
    if (answered != null) {
      this.final = "";
      this.finished = false;
    }
    if (this.open && messageId != null) this.ids.push(messageId);
    return answered;
  }

  messageStarted(): void {
    this.draft = "";
  }

  textStreamed(text: string): void {
    this.draft += text;
  }

  /** `calledTool`: the turn works on, so words before it are narration. */
  messageEnded(calledTool: boolean): void {
    if (this.draft.trim().length > 0) {
      this.final = this.draft;
      this.finished = !calledTool;
    } else if (calledTool) this.finished = false;
    this.draft = "";
  }

  /**
   * `text` is the turn's whole answer, said without the model: a turn that
   * never reached it has no message end to take its words from.
   */
  replaceWith(text: string): void {
    this.draft = "";
    this.final = text;
    this.finished = true;
  }

  /** A stopped turn answers nothing: no `turn_reply`. */
  abandon(): void {
    this.open = false;
  }

  /** The turn reported an error; `cause` is its FailureCause (turn-outcome.ts), when it named one. */
  fail(cause?: string): void {
    if (!this.open) return;
    this.failed = true;
    this.cause = cause ?? this.cause;
  }

  /**
   * The turn's `turn_reply`, once; null when already taken, or when no
   * sender gave an id, so a sender that never asks hears nothing new.
   */
  take(): Extract<AgentEvent, { type: "turn_reply" }> | null {
    if (!this.open) return null;
    this.open = false;
    if (this.ids.length === 0) return null;
    return {
      type: "turn_reply",
      messageIds: this.ids,
      text: this.final,
      failed: this.failed,
      ...(this.failed && this.cause != null ? { cause: this.cause } : {}),
    };
  }
}
