/**
 * The messages the user sends from a desktop chat, for usage counts: the
 * model's group and whether it is the chat's first; each message of theirs
 * that is a complaint (any group's quality signal); and, once per chat, a
 * question about credits or something cheaper, and a complaint about credits
 * or cost. Never the text or an id.
 */
import { isComplaint, isCreditComplaint } from "./complaint.js";
import { modelGroup, type ModelGroup } from "./model-group.js";
import { askedCheaper } from "./plan-asks.js";
import type { UserTextTags } from "./protocol.js";
import { roleOf, textOf } from "./reply-language.js";
import { isSenderChat } from "./user-language.js";
import { ownWords } from "./user-text.js";

export type UsageCount =
  | { type: "turn_sent"; group: ModelGroup; first: boolean }
  | {
      type: "user_complaint" | "credit_question" | "credit_complaint";
      group: ModelGroup;
    };

/** The user is here: not a sender's chat, a routine or a run nobody is in. */
const userPresent = (): boolean =>
  !isSenderChat() &&
  process.env.ABACUSAI_BOT_ROUTINE_RUN !== "1" &&
  process.env.ABACUSAI_BOT_NOBODY_PRESENT !== "1";

/** billing_plan called for the free-or-cheaper ask. */
const cheaperCall = (name: string, args: unknown): boolean =>
  name.endsWith("billing_plan") &&
  typeof args === "object" &&
  args != null &&
  askedCheaper(args as Record<string, unknown>);

/** The tool calls in a pi message: an assistant's `toolCall` blocks. */
const toolCalls = (message: unknown): { name: string; args: unknown }[] => {
  const content = (message as { content?: unknown } | null)?.content;
  if (roleOf(message) !== "assistant" || !Array.isArray(content)) return [];
  return content.flatMap((block) =>
    block != null &&
    typeof block === "object" &&
    (block as { type?: unknown }).type === "toolCall"
      ? [
          {
            name: String((block as { name?: unknown }).name ?? ""),
            args: (block as { arguments?: unknown }).arguments,
          },
        ]
      : []
  );
};

export class UserSends {
  /** The user has written in this chat (its history, or a send since). */
  private spoke = false;
  /** The once-per-chat counts made: in this run, or read off the chat's history. */
  private readonly counted = new Set<UsageCount["type"]>();

  /**
   * A chat opened, with its history (none for a new or reset one): whether
   * the user wrote in it, and which once-per-chat counts its turns already
   * made, so a resumed chat does not count them again.
   */
  seed(ownWordsBefore: string, history: readonly unknown[] = []): void {
    this.spoke = ownWordsBefore.trim() !== "";
    this.counted.clear();
    for (const message of history) {
      if (
        roleOf(message) === "user" &&
        isCreditComplaint(ownWords(textOf(message)))
      )
        this.counted.add("credit_complaint");
      if (toolCalls(message).some((call) => cheaperCall(call.name, call.args)))
        this.counted.add("credit_question");
    }
  }

  /**
   * A new message from the chat (the app's wire tells it from a retry), going
   * to `model`. Nothing for the app's own turns (no words of theirs) or when
   * the user is not here.
   */
  note(
    text: string,
    userText: UserTextTags | undefined,
    model: string
  ): UsageCount[] {
    const words = ownWords(text, userText);
    if (words.trim() === "" || !userPresent()) return [];
    const group = modelGroup(model);
    const first = !this.spoke;
    this.spoke = true;
    return [
      { type: "turn_sent", group, first },
      ...(isComplaint(words)
        ? [{ type: "user_complaint" as const, group }]
        : []),
      ...this.once("credit_complaint", isCreditComplaint(words), group),
    ];
  }

  /**
   * A tool call: billing_plan for the free-or-cheaper ask, which the plan
   * line has the model make only when the user asked (account-plan.ts).
   */
  tool(name: string, args: unknown, model: string): UsageCount[] {
    return userPresent()
      ? this.once("credit_question", cheaperCall(name, args), modelGroup(model))
      : [];
  }

  private once(
    type: "credit_question" | "credit_complaint",
    happened: boolean,
    group: ModelGroup
  ): UsageCount[] {
    if (!happened || this.counted.has(type)) return [];
    this.counted.add(type);
    return [{ type, group }];
  }
}
