import { appNoteTag } from "@abacus-ai/agent/user-text";

import type { UserTextTags } from "./agent-types";

/**
 * The website's prompt: what someone typed in the prompt box on the bot's
 * website before signing up. The platform keeps it on the account and
 * /v1/account returns it (`website_prompt`) until the app says it was taken.
 * A fresh install runs it as the person's first task, labelled as theirs from
 * the website. It is still untrusted text: only ever shown, and sent as the
 * person's own message.
 */

/** Longer text is cut; the website's box takes no more. */
export const WEBSITE_PROMPT_MAX = 2000;

/**
 * The website keeps the prompt in a cookie until sign-up (loggedout-web
 * teams_landing_pages.py ABACUSBOT_FIRST_PROMPT_*): its box stops at
 * WEBSITE_PROMPT_MAX characters, a longer paste is silently cut there, and
 * the page then keeps the longest start whose encoded
 * `{"prompt", "expires"}` fits in this many characters. A prompt that ends
 * at either limit most likely went on, and the rest never left the website.
 */
const WEBSITE_COOKIE_MAX = 3000;
/**
 * How far under a limit a cut prompt can still end: the page trims the
 * whitespace a cut lands on, and the next character could have encoded to
 * twelve (four UTF-8 bytes).
 */
const BOX_SLACK = 20;
const COOKIE_SLACK = 40;
/** A 13-digit "expires" in ms, as the page writes it. */
const EXPIRES = 1_800_000_000_000;

/** Whether the website most likely cut this prompt before it reached the app. */
export const websitePromptCut = (prompt: string): boolean =>
  prompt.length >= WEBSITE_PROMPT_MAX - BOX_SLACK ||
  Array.from(prompt).length >= WEBSITE_PROMPT_MAX - BOX_SLACK ||
  encodeURIComponent(JSON.stringify({ prompt, expires: EXPIRES })).length >=
    WEBSITE_COOKIE_MAX - COOKIE_SLACK;

/**
 * The first message the website's prompt is sent as. A prompt the website
 * cut carries a note ahead of it, hidden from the chat (`visibleFrom`), so
 * the model knows its end is missing and asks for the rest instead of
 * answering a brief that stops mid-word. The person sees their words as
 * they typed them.
 */
export const websitePromptTurn = (
  prompt: string
): { text: string; userText?: UserTextTags } => {
  if (!websitePromptCut(prompt)) return { text: prompt };
  const note = `${appNoteTag("website prompt cut")} The message below is the task the user typed on the bot's website before installing the app. The website keeps only its first part, so it reaches you cut off at the end and the rest is lost; the user may not know. Start your reply by telling them, in one short sentence in their language, that their message from the website arrived cut, and ask them to paste the rest here or attach it as a file. If the missing end could change what you build or answer, stop there and wait for it; if the task is already clear without it, go ahead with it after that sentence.`;
  return {
    text: `${note}\n\n${prompt}`,
    userText: { visibleFrom: note.length + 2 },
  };
};

// Control characters but the newline and tab, and the bidi and zero-width
// marks that make text read differently from what it is.
const HIDDEN =
  // oxlint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g;

/** The prompt as the app may use it, or null when there is none. */
export const websitePromptText = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const text = value.replace(HIDDEN, " ").trim();
  if (text.length === 0) return null;
  // By code point, so a cut never leaves half an emoji.
  return Array.from(text).slice(0, WEBSITE_PROMPT_MAX).join("").trimEnd();
};

/** Why a website prompt was not run: the install already has chats, or the person had typed their own words. */
export type WebsitePromptSkip = "has_sessions" | "typed";

/**
 * Whether this install runs the website prompt now. Only a fresh install
 * (no chats yet) whose box is still empty runs it; one that has already
 * taken a prompt never runs another.
 */
export const websitePromptDecision = (input: {
  prompt: unknown;
  taken: boolean;
  sessions: number;
  draft: string;
}):
  | { kind: "run"; prompt: string }
  | { kind: "skip"; reason: WebsitePromptSkip }
  | null => {
  const prompt = websitePromptText(input.prompt);
  if (prompt == null || input.taken) return null;
  if (input.sessions > 0) return { kind: "skip", reason: "has_sessions" };
  if (input.draft.trim().length > 0) return { kind: "skip", reason: "typed" };
  return { kind: "run", prompt };
};

/** A length bucket for the funnel: the text itself never leaves the machine that way. */
export const websitePromptSize = (
  prompt: string
): "short" | "medium" | "long" =>
  prompt.length > 200 ? "long" : prompt.length > 60 ? "medium" : "short";
