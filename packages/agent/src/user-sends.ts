/**
 * The messages the user sends from a desktop chat, for usage counts: the
 * model's group and whether it is the chat's first; each message of theirs
 * that is a complaint (any group's quality signal); and, once per chat, one
 * that names credits or cost, and a complaint that does. Read off their own
 * words on any plan, whatever the model does next. Never the text or an id.
 */
import { isComplaint, isCreditComplaint, namesCredits } from "./complaint.js";
import { modelGroup, type ModelGroup } from "./model-group.js";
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

type OncePerChat = "credit_question" | "credit_complaint";

/** The once-per-chat counts a message of theirs makes. */
const oncePerChat = (words: string): OncePerChat[] => [
  ...(namesCredits(words) ? (["credit_question"] as const) : []),
  ...(isCreditComplaint(words) ? (["credit_complaint"] as const) : []),
];

/** The user is here: not a sender's chat, a routine or a run nobody is in. */
const userPresent = (): boolean =>
  !isSenderChat() &&
  process.env.ABACUSAI_BOT_ROUTINE_RUN !== "1" &&
  process.env.ABACUSAI_BOT_NOBODY_PRESENT !== "1";

export class UserSends {
  /** The user has written in this chat (its history, or a send since). */
  private spoke = false;
  /** The once-per-chat counts made: in this run, or read off the chat's history. */
  private readonly counted = new Set<OncePerChat>();

  /**
   * A chat opened, with its history (none for a new or reset one): whether
   * the user wrote in it, and which once-per-chat counts their messages in it
   * already made, so a resumed chat does not count them again.
   */
  seed(ownWordsBefore: string, history: readonly unknown[] = []): void {
    this.spoke = ownWordsBefore.trim() !== "";
    this.counted.clear();
    for (const message of history)
      if (roleOf(message) === "user")
        for (const type of oncePerChat(ownWords(textOf(message))))
          this.counted.add(type);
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
    const once = oncePerChat(words).filter((type) => !this.counted.has(type));
    for (const type of once) this.counted.add(type);
    return [
      { type: "turn_sent", group, first },
      ...(isComplaint(words)
        ? [{ type: "user_complaint" as const, group }]
        : []),
      ...once.map((type) => ({ type, group })),
    ];
  }
}
