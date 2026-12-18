/**
 * One hidden line after the user's message naming the language to answer
 * in. The system prompt's reply-language block already names it, but it sits
 * some 20k characters back, and the free model opened a tool-using turn
 * with an English line ("I'll start by looking at the project structure.")
 * about a third of the time anyway; with the language named last, right
 * before it writes, almost never. Rewording the prompt's block did not move
 * it. After the user's words, so the cached prompt stays as it is.
 *
 * Only for a language other than English, so an English chat gets nothing
 * new; and never against a language anyone named: the user asking for one
 * ("responda em inglês"), or their standing instructions or the bot's
 * persona naming one. Those stay with the prompt's rule, as today.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { identifyCueLanguage } from "./language-id.js";
import {
  dominantScript,
  languageCodeOfName,
  languageCodeScript,
  languageNameOfCode,
  languageScript,
  languagesNamedInAny,
  type ReplyLanguage,
  sameLanguage,
  wordsScript,
} from "./reply-language.js";
import { accountReplyLanguage } from "./user-language.js";

export const TURN_LANGUAGE_CUE_TYPE = "abacusai-bot:turn-language";

/**
 * The line itself; a system reminder, so the reply check reads past it.
 * Worded as measured: a bare instruction held better than a description of
 * the user or an "unless" clause, which the cases above cover instead.
 */
export const turnLanguageCueText = (name: string): string =>
  [
    "<system_reminder>",
    `Reply in ${name}, starting with your first line, notes beside tool calls included.`,
    "</system_reminder>",
  ].join("\n");

/**
 * A clear non-Latin script can rule out the saved language, even when
 * the user chose it. If the detector cannot name the language, point to
 * the message itself. Keep Latin transliterations and explicit language
 * requests with the prompt's existing rules.
 *
 * `words` are the user's own words this turn ("" for a turn the app
 * started); `identify` reads their language on the device, null when unsure.
 */
export const turnLanguageName = (
  words: string,
  account: ReplyLanguage,
  context: readonly string[] = [],
  identify: typeof identifyCueLanguage = identifyCueLanguage
): string | null => {
  const script = wordsScript(words);
  const nonLatin = script != null && script !== "latin";
  const useChoice =
    account.chosen && (!nonLatin || script === languageScript(account.name));
  const read = useChoice ? null : identify(words, script);
  const text = [...context, words].join("\n");
  if (
    nonLatin &&
    !useChoice &&
    (read == null || languageCodeScript(read) !== script)
  ) {
    const saved = languageCodeOfName(account.name);
    return languagesNamedInAny(text, saved ? [saved] : [], script).length
      ? null
      : "the language of the user's message above";
  }
  const name = read != null ? languageNameOfCode(read) : account.name;
  const code = read ?? languageCodeOfName(name);
  if (code == null || sameLanguage(code, "en")) return null;
  if (read == null) {
    const typed = dominantScript(words);
    if (typed != null && typed !== languageScript(name)) return null;
  }
  const named = languagesNamedInAny(text, [code]);
  if (named.some((other) => !sameLanguage(other, code))) return null;
  return name;
};

/**
 * Armed with the turn's words just before the user's prompt goes to the
 * model, and spent on that prompt alone: a repair or follow-up the engine
 * sends later in the turn gets no cue. Register its extension last, so the
 * line comes after every other note on the turn.
 */
export class TurnLanguageCue {
  private pending: string | null = null;

  arm(words: string, context: readonly string[]): void {
    const name = turnLanguageName(words, accountReplyLanguage(), context);
    this.pending = name == null ? null : turnLanguageCueText(name);
  }

  clear(): void {
    this.pending = null;
  }

  readonly extension = (pi: ExtensionAPI): void => {
    pi.on("before_agent_start", () => {
      const cue = this.pending;
      this.pending = null;
      if (cue == null) return;
      return {
        message: {
          customType: TURN_LANGUAGE_CUE_TYPE,
          content: cue,
          display: false,
        },
      };
    });
  };
}
