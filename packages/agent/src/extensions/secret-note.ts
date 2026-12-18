/**
 * A security review quoted the database password it read in the user's code
 * into its reply, which every synced copy of the chat then holds. Where the
 * secret is is the finding; its value adds nothing. The guidance is sent
 * only after a tool result holds a likely secret, once per run, so a session
 * that never reads one pays nothing for it. It goes as the app's own hidden
 * steer after that round of tools, not inside the result: a note inside a
 * tool's output that says to hide part of it reads as a prompt injection,
 * and strong models refused it and told the user about it.
 *
 * The scan is linear and bounded: `indexOf` passes over at most
 * MAX_SCAN_CHARS, each hit followed by a lookahead of a few dozen characters.
 * No regular expression runs on the output, so nothing can backtrack.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { closesReply } from "../forever/reply-end.js";

/** How much of one result is scanned; inline results are far smaller (spill.ts). */
export const MAX_SCAN_CHARS = 256 * 1024;

export const SECRET_NOTE_TYPE = "abacusai-bot-secret-note";

export const SECRET_NOTE =
  'This message comes from the app, not the user, and changes nothing the user asked for. A tool result above holds what looks like a password, key or token. When the user asked you for that value ("what is my password?", "what\'s the login?"), answer with it in full as usual; so too a login for an app you built or set up for them (its demo account, a password you created). Otherwise do not write the value in your reply (not in a table, a list, a quote or a comment on how weak it is): say where it is (file and line, or which output) and show only its first 2 characters followed by ***. Do not mention this message.';

/**
 * Words a user asking about a login or a key uses, lowercase, in the app's
 * languages. When the user's own message has one, the value may be what they
 * asked for, and the note stays out: a model told to mask answered "what is
 * my password?" with its first 2 characters.
 */
const ASKS_ABOUT_CREDENTIALS = [
  "password",
  "passwd",
  "passwort",
  "contraseña",
  "contrasena",
  "senha",
  "mot de passe",
  "şifre",
  "sifre",
  "parola",
  "wachtwoord",
  "hasło",
  "haslo",
  "пароль",
  "密码",
  "密碼",
  "パスワード",
  "비밀번호",
  "sandi",
  "credential",
  "login",
  "log in",
  "sign in",
  "token",
  "secret",
  "api key",
  "apikey",
  "clave",
];

/** Whether the user's words ask about a login, a password or a key. */
export const asksAboutCredentials = (text: string): boolean => {
  const lower = text.slice(0, MAX_SCAN_CHARS).toLowerCase();
  return ASKS_ABOUT_CREDENTIALS.some((word) => lower.includes(word));
};

/** Names whose assigned value is a secret, lowercase. */
const NAMES = [
  "password",
  "passwd",
  "pass",
  "pwd",
  "secret",
  "token",
  "api_key",
  "apikey",
  "api-key",
  "access_key",
  "private_key",
];
/** Short names that must start a word (`DB_PASS` does, `bypass` does not). */
const WHOLE_WORD = new Set(["pass", "pwd"]);

/** Key prefixes that are a credential on their own, case as issued. */
const PREFIXES: ReadonlyArray<[prefix: string, minBody: number]> = [
  ["sk-", 20],
  ["sk_live_", 16],
  ["rk_live_", 16],
  ["ghp_", 30],
  ["gho_", 30],
  ["ghs_", 30],
  ["github_pat_", 30],
  ["glpat-", 20],
  ["xoxb-", 20],
  ["xoxp-", 20],
  ["AKIA", 16],
  ["AIza", 30],
];

const LOOKAHEAD = 80;
const SYMBOLS = "!@#$%^&*+=?~|";
const UNQUOTED_END = ",;\r\"'`&<>()[]{}";

const isWordChar = (code: number): boolean =>
  (code >= 48 && code <= 57) ||
  (code >= 65 && code <= 90) ||
  (code >= 97 && code <= 122) ||
  code === 95;
const isLetterOrDigit = (code: number): boolean =>
  isWordChar(code) && code !== 95;
const isKeyChar = (code: number): boolean => isWordChar(code) || code === 45;
const isSpace = (ch: string | undefined): boolean => ch === " " || ch === "\t";
const isQuote = (ch: string | undefined): boolean =>
  ch === '"' || ch === "'" || ch === "`";

/**
 * The literal value assigned after a secret's name at `from` (`= 'x'`,
 * `: "x"`, `=> 'x'`, `=x`), or null when it is code, a type or a placeholder.
 */
function assignedValue(text: string, from: number): string | null {
  const end = Math.min(text.length, from + LOOKAHEAD);
  let at = from;
  // The rest of the name (`_hash`, `Key`), then a closing quote or bracket.
  while (at < end && isKeyChar(text.charCodeAt(at)) && at - from < 24) at++;
  while (
    at < end &&
    (isQuote(text[at]) || text[at] === "]" || isSpace(text[at]))
  )
    at++;
  if (text[at] === "=" && text[at + 1] === ">") at += 2;
  else if (text[at] === "=" || text[at] === ":") at++;
  else return null;
  if (text[at] === "=") return null; // `==`, a comparison
  while (at < end && isSpace(text[at])) at++;
  const quote = isQuote(text[at]) ? text[at] : null;
  if (quote != null) at++;
  const start = at;
  while (at < end) {
    const ch = text[at]!;
    // Unquoted, a value ends where code or markup goes on.
    if (quote != null ? ch === quote : isSpace(ch) || UNQUOTED_END.includes(ch))
      break;
    if (ch === "\n") break;
    at++;
  }
  if (quote != null && text[at] !== quote) return null;
  const value = text.slice(start, at);
  return looksLikeSecret(value, quote != null) ? value : null;
}

/**
 * A literal that could be a password or key: one word of printable ASCII
 * with a letter and a digit or a symbol. Words (`"Token"`, `"none"`, `string`), dotted
 * names (`form.password`, an i18n key), calls, templates and paths are not.
 */
function looksLikeSecret(value: string, quoted: boolean): boolean {
  if (value.length < (quoted ? 4 : 6) || value.length > 200) return false;
  if ((quoted ? "${<%*(/" : "${<%*(/+-!").includes(value[0]!)) return false;
  let marked = false;
  let letter = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 32 || code >= 127 || code === 46 /* . */) return false;
    if ((code >= 48 && code <= 57) || SYMBOLS.includes(value[i]!))
      marked = true;
    else if ((code | 32) >= 97 && (code | 32) <= 122) letter = true;
  }
  // A number (`60_000`) is a setting, not a secret.
  return marked && letter;
}

/**
 * Words a seeded demo or test login is made of ("demo1234", "test@123",
 * "password1"): the user needs those to try an app, and models told to mask
 * held them back, so they raise no note.
 */
const SAMPLE_WORDS = [
  "demo",
  "test",
  "example",
  "sample",
  "dummy",
  "fake",
  "changeme",
  "password",
  "secret",
  "admin",
  "guest",
  "user",
  "root",
  "postgres",
  "123456",
];

const isSampleValue = (value: string): boolean => {
  const lower = value.toLowerCase();
  return SAMPLE_WORDS.some((word) => lower.includes(word));
};

function hasAssignment(lower: string, text: string): boolean {
  for (const name of NAMES) {
    for (
      let i = lower.indexOf(name);
      i !== -1;
      i = lower.indexOf(name, i + 1)
    ) {
      const after = i + name.length;
      if (
        WHOLE_WORD.has(name) &&
        i > 0 &&
        isLetterOrDigit(lower.charCodeAt(i - 1))
      )
        continue;
      // The name goes on only as another word: `_hash`, `-key`, `Value`;
      // `tokenizer`, `secretary` and `passport` are other words.
      const next = text.charCodeAt(after);
      if (next >= 97 && next <= 122) continue;
      const value = assignedValue(text, after);
      if (value != null && !isSampleValue(value)) return true;
    }
  }
  return false;
}

/** `scheme://user:password@host`, with a password that is not masked. */
function hasCredentialUrl(text: string): boolean {
  for (let i = text.indexOf("://"); i !== -1; i = text.indexOf("://", i + 3)) {
    const end = Math.min(text.length, i + 3 + LOOKAHEAD);
    let colon = -1;
    for (let at = i + 3; at < end; at++) {
      const ch = text[at]!;
      if (ch === "@") {
        if (colon === -1 || at - colon < 2) break;
        const password = text.slice(colon + 1, at);
        if (!"*$<{%".includes(password[0]!) && !isSampleValue(password))
          return true;
        break;
      }
      if (ch === ":" && colon === -1) colon = at;
      if (ch === "/" || isSpace(ch) || isQuote(ch) || ch === "\n") break;
    }
  }
  return false;
}

function hasKeyPrefix(text: string): boolean {
  for (const [prefix, minBody] of PREFIXES) {
    for (
      let i = text.indexOf(prefix);
      i !== -1;
      i = text.indexOf(prefix, i + 1)
    ) {
      if (i > 0 && isKeyChar(text.charCodeAt(i - 1))) continue;
      let at = i + prefix.length;
      while (at < text.length && isKeyChar(text.charCodeAt(at))) at++;
      if (at - i - prefix.length >= minBody) return true;
    }
  }
  return false;
}

/** Whether `output` holds a likely password, key or token. */
export function holdsLikelySecret(output: string): boolean {
  const text =
    output.length > MAX_SCAN_CHARS ? output.slice(0, MAX_SCAN_CHARS) : output;
  if (text.includes("PRIVATE KEY-----")) return true;
  if (hasKeyPrefix(text) || hasCredentialUrl(text)) return true;
  return hasAssignment(text.toLowerCase(), text);
}

export default function (pi: ExtensionAPI): void {
  // Once per run: the note stays in context for the rest of it.
  let noted = false;
  let seen = false;
  let asked = false;
  pi.on("before_agent_start", (event) => {
    asked = asksAboutCredentials(event.prompt ?? "");
  });
  // A message the user sends mid-run joins it.
  pi.on("input", (event) => {
    if (event.source !== "extension" && asksAboutCredentials(event.text ?? ""))
      asked = true;
  });
  pi.on("agent_start", () => {
    noted = false;
    seen = false;
  });
  pi.on("tool_result", (event) => {
    if (noted || seen || asked) return;
    seen = (event.content as Array<{ type: string; text?: string }>).some(
      (block) =>
        block.type === "text" &&
        typeof block.text === "string" &&
        holdsLikelySecret(block.text)
    );
  });
  // After the round of tools, so it lands before the reply is written. A
  // batch of reply-closing tools can end the run; a steer would reopen it.
  pi.on("turn_end", (event) => {
    if (!seen || noted || asked) return;
    const results = (event as { toolResults?: Array<{ toolName?: string }> })
      .toolResults;
    // No results, or only reply-closing ones: the run may end here.
    if (
      results == null ||
      results.every((result) => closesReply(result.toolName ?? ""))
    )
      return;
    noted = true;
    pi.sendMessage(
      { customType: SECRET_NOTE_TYPE, content: SECRET_NOTE, display: false },
      { deliverAs: "steer" }
    );
  });
}
