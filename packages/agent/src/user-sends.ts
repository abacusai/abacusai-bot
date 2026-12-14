/**
 * The messages the user sends from a desktop chat, for usage counts: the
 * model's group and whether it is the chat's first; each message of theirs
 * that complains about the result (any group's quality signal); and, once
 * per chat, one that asks what this app spends, and a complaint naming
 * credits or cost. Read off their own words on any plan, whatever the model
 * does next (usage-words.ts). Never the text or an id.
 */
import { modelGroup, type ModelGroup } from "./model-group.js";
import type { UserTextTags } from "./protocol.js";
import { type RecentOwnWords, roleOf, textOf } from "./reply-language.js";
import {
  asksAboutSpend,
  isCreditComplaint,
  isResultComplaint,
} from "./usage-words.js";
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
  ...(asksAboutSpend(words) ? (["credit_question"] as const) : []),
  ...(isCreditComplaint(words) ? (["credit_complaint"] as const) : []),
];

/** The user is here: not a sender's chat, a routine or a run nobody is in. */
const userPresent = (): boolean =>
  !isSenderChat() &&
  process.env.ABACUSAI_BOT_ROUTINE_RUN !== "1" &&
  process.env.ABACUSAI_BOT_NOBODY_PRESENT !== "1";

/**
 * The reply card's quote ahead of a message ("> You:" lines, composeReply):
 * live it is cut by the message's tags, which a resumed chat's history no
 * longer has, so it is cut here.
 */
const REPLY_QUOTE = /^(?:>(?: .*)?\n)+\n/;

/** A history message's own words: the reply quote, the app's notes and tags taken out. */
const earlierOwnWords = (text: string): string =>
  ownWords(text.replace(REPLY_QUOTE, ""));

export class UserSends {
  /** The user has written in this chat (its history, or a send since). */
  private spoke = false;
  /** The once-per-chat counts made: in this run, or read off the chat's history. */
  private readonly counted = new Set<OncePerChat>();

  /**
   * A chat opened with the user's own words in its earlier messages (none
   * for a new or reset one): whether they wrote in it, and which
   * once-per-chat counts those messages already made.
   */
  seed(earlierWords: readonly string[]): void {
    this.spoke = earlierWords.some((words) => words.trim() !== "");
    this.counted.clear();
    for (const words of earlierWords)
      for (const type of oncePerChat(words)) this.counted.add(type);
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
    // Spoken words ("no", "wait", "stop") are how a voice turn takes the
    // floor, not a verdict on the result: a voice turn counts as a message only.
    const spoken = userText?.voice === true;
    const once = oncePerChat(words).filter(
      (type) =>
        !this.counted.has(type) && !(spoken && type === "credit_complaint")
    );
    for (const type of once) this.counted.add(type);
    return [
      { type: "turn_sent", group, first },
      ...(!spoken && isResultComplaint(words)
        ? [{ type: "user_complaint" as const, group }]
        : []),
      ...once.map((type) => ({ type, group })),
    ];
  }
}

/**
 * A chat (re)opened with `messages` (none after a reset): the words of
 * whoever writes there and the usage counts, both from its history. The one
 * place a chat's history seeds them, for app chats and bot chats alike.
 */
export const seedChat = (
  messages: readonly unknown[],
  words: RecentOwnWords,
  sends: UserSends
): void => {
  words.clear();
  words.seed(messages, earlierOwnWords);
  sends.seed(
    messages
      .filter((message) => roleOf(message) === "user")
      .map((message) => earlierOwnWords(textOf(message)))
  );
};
