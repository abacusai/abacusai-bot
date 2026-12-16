import { readFileSync, writeFileSync } from "node:fs";

import type { MessageVerdict } from "./message-judge.js";
/**
 * The messages the user sends from a desktop chat, for usage counts: the
 * model's group and whether it is the chat's first, at once; then, from the
 * message judge's verdict (message-judge.ts), each one that complains about
 * the result (any group's quality signal) and, once per chat, one that asks
 * what this app spends. No verdict counts nothing. Never the text or an id.
 */
import { modelGroup, type ModelGroup } from "./model-group.js";
import type { UserTextTags } from "./protocol.js";
import { type RecentOwnWords, roleOf, textOf } from "./reply-language.js";
import { asksAboutSpend } from "./usage-words.js";
import { isSenderChat } from "./user-language.js";
import { ownWords } from "./user-text.js";

export type UsageCount =
  | { type: "turn_sent"; group: ModelGroup; first: boolean }
  | {
      type: "user_complaint" | "credit_question";
      group: ModelGroup;
    };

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
  /** They asked what this app spends (credit_question): in this run, or in the chat's history. */
  private asked = false;
  /** Bumped by each seed (open, reset): a verdict for an earlier chat counts nothing. */
  private generation = 0;

  /**
   * A chat opened with the user's own words in its earlier messages (none
   * for a new or reset one): whether they wrote in it, and whether they
   * already asked what it spends: `asked` as stored with the chat when it
   * was counted, else by the word rules (old messages get no call).
   */
  seed(earlierWords: readonly string[], asked?: boolean): void {
    this.generation += 1;
    this.spoke = earlierWords.some((words) => words.trim() !== "");
    // As counted and stored with the chat; a chat from before that, by the words.
    this.asked = asked ?? earlierWords.some(asksAboutSpend);
  }

  /**
   * A new message from the chat (the app's wire tells it from a retry), going
   * to `model`. Nothing for the app's own turns (no words of theirs) or when
   * the user is not here.
   */
  /**
   * `judge` gives a message's verdict (message-judge.ts, the counts' own
   * call); none, no complaint or spend counts.
   */
  /** Whether this chat's spend question was counted (to keep with the chat). */
  get counted(): boolean {
    return this.asked;
  }

  constructor(
    private readonly judge: (
      words: string
    ) => Promise<MessageVerdict | null> = async () => null
  ) {}

  /**
   * A new message from the chat (the app's wire tells it from a retry), going
   * to `model`: turn_sent `now`, the verdict's counts `later`. Nothing for the
   * app's own turns (no words of theirs) or when the user is not here.
   */
  note(
    text: string,
    userText: UserTextTags | undefined,
    model: string
  ): { now: UsageCount[]; later: Promise<UsageCount[]> } {
    const words = ownWords(text, userText);
    if (words.trim() === "" || !userPresent())
      return { now: [], later: Promise.resolve([]) };
    const group = modelGroup(model);
    const first = !this.spoke;
    this.spoke = true;
    const generation = this.generation;
    const later = this.judge(words).then((verdict): UsageCount[] => {
      if (verdict == null || generation !== this.generation) return [];
      const asks = verdict.spend && !this.asked;
      if (asks) this.asked = true;
      return [
        ...(verdict.complaint
          ? [{ type: "user_complaint" as const, group }]
          : []),
        ...(asks ? [{ type: "credit_question" as const, group }] : []),
      ];
    });
    return { now: [{ type: "turn_sent", group, first }], later };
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
  sends: UserSends,
  asked?: boolean
): void => {
  words.clear();
  words.seed(messages, earlierOwnWords);
  sends.seed(
    messages
      .filter((message) => roleOf(message) === "user")
      .map((message) => earlierOwnWords(textOf(message))),
    asked
  );
};

/** Where a chat's counted credit_question is kept: beside its session file. */
export const askedFile = (sessionFile: string): string =>
  `${sessionFile}.usage.json`;

/** The stored flag, or undefined for a chat counted before it was stored. */
export const readAsked = (
  sessionFile: string | undefined
): boolean | undefined => {
  if (sessionFile == null) return undefined;
  try {
    return (
      (
        JSON.parse(readFileSync(askedFile(sessionFile), "utf8")) as {
          asked?: unknown;
        }
      ).asked === true
    );
  } catch {
    return undefined;
  }
};

/** Kept with the chat after each verdict, so a restart neither counts it again nor guesses. */
export const storeAsked = (
  sessionFile: string | undefined,
  asked: boolean
): void => {
  if (sessionFile == null) return;
  try {
    writeFileSync(askedFile(sessionFile), JSON.stringify({ asked }));
  } catch {
    // Not kept: a reopened chat reads its words instead.
  }
};
