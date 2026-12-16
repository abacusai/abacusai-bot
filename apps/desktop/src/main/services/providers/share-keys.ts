/**
 * Keys in what a share link or an installed app's copy carries. A page's
 * code is never rewritten (a rewrite broke working pages: a field read, a
 * spinner's state, an inline handler); it is read, and a key found keeps the
 * page private, with the file and line it is on. The rules are the logs'
 * (scrub.ts), with two differences for code: a placeholder must be the whole
 * value ("test" inside "ContestWinner23" is no placeholder), and a quoted
 * value with spaces is prose ("Please enter your password"), not a password.
 */
import { KEY_SHAPES, scrubKeys } from "../diagnostics/scrub";

/** A value that only stands for one, as a whole. */
const PLACEHOLDER =
  /^(?:<.*>|\$\{.*\}|\{\{.*\}\}|x{4,}|\*{4,}|•{4,}|\.{3,}|_{3,}|-{3,}|true|false|null|none|undefined|redacted|placeholder|example|dummy|sample|test|change[-_]?me|your[-_ ]?(?:api[-_ ]?)?(?:key|token|secret|password|passwd|pass)(?:[-_ ]?here)?|(?:api[-_]?)?key|token|secret|password|passwd)$/i;

/** Names that make any written value a secret (the logs' own list). */
const STRONG =
  "api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|secret|password|passwd|authorization";

/** Names that make a value a secret only when it looks like one (a digit, a key's length). */
const WEAK = "(?:private|signing|encryption)[_-]?key|token";

const QUOTED = (names: string): RegExp =>
  new RegExp(
    `\\b(?:${names})["'\`]?\\s*(?:=>|:=|[:=])\\s*(["'\`])((?:\\\\.|(?!\\1)[^\\n])*)\\1`,
    "gi"
  );
const STRONG_QUOTED = QUOTED(STRONG);
const WEAK_QUOTED = QUOTED(WEAK);
/** A name, then a value without quotes. */
const BARE = new RegExp(
  `\\b(?:${STRONG})["']?[ \\t]*(?:=>|:=|[:=])[ \\t]*([^\\s"'\`,;}<>)]+)`,
  "gi"
);
/** A secret in a link's query: ?access_token=…, &api_key=…, &sig=… */
const URL_PARAM = new RegExp(
  `[?&](?:${STRONG}|${WEAK}|apikey|sig|signature)=([^&#\\s"'<>\`]+)`,
  "gi"
);
/** Env and YAML lines: X_SECRET_KEY=…, `password: …` alone on a line. */
const LINE = new RegExp(
  `^[ \\t]*(?:(?:export|ENV|ARG|-)[ \\t]+)?["']?[\\w-]*(?:${STRONG}|${WEAK}|PWD)["']?[ \\t]*[:=][ \\t]*["']?([^\\s"'#]{4,})["']?[ \\t]*$`,
  "gim"
);
const BEARER = /\bbearer\s+(?!\$\{)[A-Za-z0-9._~+/-]{12,}/gi;
const SHORT_KEY = /\b(?:sk|rk)-(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{8,}/g;

const written = (value: string): boolean =>
  value.length >= 4 &&
  !PLACEHOLDER.test(value) &&
  !/\s/.test(value) &&
  !value.includes("${");

/** Where in a page its code is: script contents and inline handlers. */
const codeRanges = (html: string): Array<[number, number]> => {
  const out: Array<[number, number]> = [];
  for (const m of html.matchAll(
    /(<script\b[^>]*>)([\s\S]*?)(?:<\/script\b[^>]*>|$)/gi
  ))
    out.push([m.index! + m[1]!.length, m.index! + m[1]!.length + m[2]!.length]);
  for (const m of html.matchAll(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*')/gi))
    out.push([m.index!, m.index! + m[0].length]);
  return out;
};

/**
 * The first key in a text as it will leave, as "line N" (null for none).
 * `kind` tells code (a script) from a page (markup with scripts in it).
 */
export const keyIn = (text: string, kind: "code" | "markup"): number | null => {
  const code = kind === "code" ? null : codeRanges(text);
  const inCode = (at: number): boolean =>
    code == null || code.some(([a, b]) => at >= a && at < b);
  const hits: number[] = [];
  const add = (at: number): void => {
    hits.push(at);
  };
  for (const shape of [...KEY_SHAPES, BEARER, SHORT_KEY])
    for (const m of text.matchAll(
      new RegExp(shape.source, "g" + shape.flags.replace("g", ""))
    ))
      add(m.index!);
  for (const m of text.matchAll(STRONG_QUOTED))
    if (written(m[2]!)) add(m.index!);
  for (const m of text.matchAll(WEAK_QUOTED))
    if (written(m[2]!) && (/\d/.test(m[2]!) || m[2]!.length >= 20))
      add(m.index!);
  for (const m of text.matchAll(URL_PARAM))
    if (written(decodeURIComponentSafe(m[1]!))) add(m.index!);
  for (const m of text.matchAll(LINE))
    if (written(m[1]!) && !inCode(m.index!)) add(m.index!);
  // A bare value: in code a name or an expression, unless it is a number;
  // in text a value.
  for (const m of text.matchAll(BARE)) {
    const value = m[1]!;
    if (
      inCode(m.index!)
        ? /^\d{4,}/.test(value)
        : written(value) && value.length >= 6
    )
      add(m.index!);
  }
  if (hits.length === 0) return null;
  const at = Math.min(...hits);
  return text.slice(0, at).split("\n").length;
};

const decodeURIComponentSafe = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * A page's text as it goes out: the logs' rule over its words between tags
 * (as before scripts were kept), never inside a tag, a script or a style.
 */
export const scrubPageText = (html: string): string =>
  html.replace(
    /(<script\b[^>]*>[\s\S]*?(?:<\/script\b[^>]*>|$)|<style\b[^>]*>[\s\S]*?(?:<\/style\b[^>]*>|$)|<!--[\s\S]*?-->|<[^>]*>)|([^<]+)/gi,
    (all, kept: string | undefined, words: string | undefined) =>
      kept != null ? kept : scrubKeys(words ?? all)
  );
