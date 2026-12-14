import { modelGroup, type ModelGroup } from "./model-group.js";
/**
 * The messages the user sends from a desktop chat, for usage counts: the
 * model's group and whether it is the chat's first. Never the text or an id.
 */
import type { UserTextTags } from "./protocol.js";
import { isSenderChat } from "./user-language.js";
import { ownWords } from "./user-text.js";

export interface TurnSent {
  type: "turn_sent";
  group: ModelGroup;
  first: boolean;
}

export class UserSends {
  /** The user has written in this chat (its history, or a send since). */
  private spoke = false;

  /** A chat opened with history: whether the user wrote in it. */
  seed(ownWordsBefore: string): void {
    this.spoke = ownWordsBefore.trim() !== "";
  }

  /**
   * A new message from the chat (the app's wire tells it from a retry), going
   * to `model`. Null for the app's own turns (no words of theirs), a sender's
   * chat, a routine or a run nobody is in.
   */
  note(
    text: string,
    userText: UserTextTags | undefined,
    model: string
  ): TurnSent | null {
    if (
      ownWords(text, userText).trim() === "" ||
      isSenderChat() ||
      process.env.ABACUSAI_BOT_ROUTINE_RUN === "1" ||
      process.env.ABACUSAI_BOT_NOBODY_PRESENT === "1"
    )
      return null;
    const first = !this.spoke;
    this.spoke = true;
    return { type: "turn_sent", group: modelGroup(model), first };
  }
}
