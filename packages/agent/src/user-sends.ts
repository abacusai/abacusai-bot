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

export class UserSends {
  /** The user has written in this chat (its history, or a send since). */
  private spoke = false;
  /** The once-per-chat counts made (by this agent process). */
  private readonly counted = new Set<UsageCount["type"]>();

  /** A chat opened with history: whether the user wrote in it. */
  seed(ownWordsBefore: string): void {
    this.spoke = ownWordsBefore.trim() !== "";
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
    const cheaper =
      name.endsWith("billing_plan") &&
      typeof args === "object" &&
      args != null &&
      askedCheaper(args as Record<string, unknown>);
    return userPresent()
      ? this.once("credit_question", cheaper, modelGroup(model))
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
