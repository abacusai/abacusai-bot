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

import { identifyLanguage } from "./language-id.js";
import {
  dominantScript,
  languageCodeOfName,
  languageNameOfCode,
  languageScript,
  languagesNamedInAny,
  type ReplyLanguage,
  sameLanguage,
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
 * The language this turn is answered in, as the reply-language block says,
 * or null when a cue would add nothing or could be wrong: English; words
 * typed in another script than the saved language's (Hindi typed in Latin
 * letters is answered in Latin letters, not Devanagari); or another language
 * named in `words` or `context` (their earlier words, their standing
 * instructions, the bot's persona).
 *
 * `words` are the user's own words this turn ("" for a turn the app
 * started); `identify` reads their language on the device, null when unsure.
 */
export const turnLanguageName = (
  words: string,
  account: ReplyLanguage,
  context: readonly string[] = [],
  identify: (text: string) => string | null = identifyLanguage
): string | null => {
  const read = account.chosen ? null : identify(words);
  const name = read != null ? languageNameOfCode(read) : account.name;
  const code = read ?? languageCodeOfName(name);
  if (code == null || sameLanguage(code, "en")) return null;
  if (read == null) {
    const typed = dominantScript(words);
    if (typed != null && typed !== languageScript(name)) return null;
  }
  const named = languagesNamedInAny([...context, words].join("\n"), [code]);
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
