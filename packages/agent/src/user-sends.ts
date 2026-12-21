import { modelGroup, type ModelGroup } from "./model-group.js";
import type { UserTextTags } from "./protocol.js";
/**
 * The messages the user sends from a desktop chat, for usage counts: the
 * model's group, whether it complains about the result (any group's quality
 * signal) and whether it asks what this app spends. Each message on its own,
 * when it is sent: nothing is remembered between messages or read back from a
 * chat's history, so a stopped, edited or reopened chat cannot count
 * differently. Read by word rules on this computer only: no model call,
 * nothing sent, nothing paid. Never the text or an id.
 */
import { chatIntent, reportsFailure } from "./usage-intent.js";
import { asksAboutSpend } from "./usage-words.js";
import { isSenderChat } from "./user-language.js";
import { ownWords } from "./user-text.js";

export type UsageCount = {
  type: "turn_sent" | "user_complaint" | "credit_question";
  group: ModelGroup;
  category?: ReturnType<typeof chatIntent>;
};

/** The user is here: not a sender's chat, a routine or a run nobody is in. */
const userPresent = (): boolean =>
  !isSenderChat() &&
  process.env.ABACUSAI_BOT_ROUTINE_RUN !== "1" &&
  process.env.ABACUSAI_BOT_NOBODY_PRESENT !== "1";

/**
 * A new message from the chat (the app's wire tells it from a retry), going
 * to `model`. Nothing for the app's own turns (no words of theirs) or when
 * the user is not here.
 */
export const usageCounts = (
  text: string,
  userText: UserTextTags | undefined,
  model: string
): UsageCount[] => {
  const words = ownWords(text, userText);
  if (words.trim() === "" || !userPresent()) return [];
  const group = modelGroup(model);
  return [
    { type: "turn_sent", group, category: chatIntent(words) },
    ...(reportsFailure(words)
      ? [{ type: "user_complaint" as const, group }]
      : []),
    ...(asksAboutSpend(words)
      ? [{ type: "credit_question" as const, group }]
      : []),
  ];
};
