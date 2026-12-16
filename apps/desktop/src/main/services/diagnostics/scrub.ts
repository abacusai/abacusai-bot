/**
 * Take the secrets and the user's name out of anything on its way to disk.
 * Omission cannot cover a key that reached a console.error or a home
 * directory in every path; this runs over whole texts so a new stream is
 * covered by default. Shared by log-dump.ts and log-store.ts.
 */
import os from "node:os";
import path from "node:path";

/** Keys by their issuer's own shape: a match is a key wherever it sits. */
const KEY_SHAPES: readonly RegExp[] = [
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|$)/g,
  // sk-…, rk-…, xai-…: a digit tells a key from a hyphenated name (sk-folding-cube).
  /\b(?:sk|rk|xai|pplx)-(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{20,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}/g,
  /\b(?:glpat|nvapi|GOCSPX)-[A-Za-z0-9_-]{20,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  /\bya29\.[A-Za-z0-9_-]{20,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g,
  /\bwhsec_[A-Za-z0-9]{20,}/g,
  /\b(?:hf|gsk|npm|r8|dop_v1|s2|shp(?:at|ss|ca|pa))_[A-Za-z0-9]{20,}/g,
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g,
  /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  // A bearer spelled out; `Bearer ${token}` has none of these characters.
  /\b[Bb]earer\s+(?=[A-Za-z0-9._~+/-]{0,200}\d)[A-Za-z0-9._~+/-]{20,}=*/g,
];

const KEY_WORDS =
  "(?:api|secret|access|private|signing|encryption)[_-]?key|(?:auth|access|refresh)[_-]?token|client[_-]?secret|secret|token|password|passwd";

/** A value that stands in for a key: a template, a reference, a placeholder. */
const NOT_A_VALUE =
  /^(?:<.*>|true|false|null|none|undefined|[/~.].*|x{4,}|\*{4,})$|\$\{|\{\{|your|example|placeholder|change[-_]?me|replace|dummy|sample|redacted|test/i;

const isValue = (value: string): boolean => !NOT_A_VALUE.test(value);

/** In source a word may be a label: a value there has a digit or a key's length. */
const isSourceValue = (value: string): boolean =>
  isValue(value) && (/\d/.test(value) || value.length >= 20);

interface KeyAssignment {
  pattern: RegExp;
  literal: (value: string) => boolean;
}

/** Code and JSON: a quoted string after the name. */
const QUOTED_ASSIGNMENT: KeyAssignment = {
  pattern: new RegExp(
    `(?:${KEY_WORDS})["'\`]?\\s*(?:=>|:=|[:=])\\s*(?<quote>["'\`])(?<value>[^"'\`\\s]{8,})\\k<quote>`,
    "gi"
  ),
  literal: isSourceValue,
};

/** A key named and given a literal value; a read of one (`form.get(…)`) never matches. */
const KEY_ASSIGNMENTS: readonly KeyAssignment[] = [
  // Env lines: X_SECRET_KEY=…, export, compose and Dockerfile forms.
  {
    pattern:
      /^[ \t]*(?:(?:export|ENV|ARG|-)[ \t]+)?(?![A-Z0-9_]*PUBLI)[A-Z0-9_]*(?:(?:API|SECRET|ACCESS|PRIVATE|AUTH|SIGNING|ENCRYPTION)_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD)=(?<quote>["']?)(?<value>[^\s"'#$(){}[\];,<>]{4,})\k<quote>[ \t]*(?:#.*)?$/gm,
    literal: isValue,
  },
  QUOTED_ASSIGNMENT,
  // YAML: a bare value alone on its line.
  {
    pattern: new RegExp(
      `^[ \\t-]*["']?[\\w-]*(?:${KEY_WORDS})["']?[ \\t]*:[ \\t]*(?<value>[A-Za-z0-9+/=_~@%!-]{8,})[ \\t]*$`,
      "gim"
    ),
    literal: (value) => isValue(value) && /\d/.test(value),
  },
];

/** A real key in `text`: a key shape or a literal value, never code that only names one. */
export function hasKey(text: string): boolean {
  return (
    KEY_SHAPES.some((shape) => text.search(shape) >= 0) ||
    KEY_ASSIGNMENTS.some(({ pattern, literal }) =>
      [...text.matchAll(pattern)].some((found) =>
        literal(found.groups?.value ?? "")
      )
    )
  );
}

/** Key shapes and named secrets, redacted. */
export function scrubKeys(text: string): string {
  let out = text
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]{12,}=*/gi, "$1<redacted>")
    .replace(/\b(sk|rk)-[A-Za-z0-9_-]{8,}/g, "<redacted-key>");

  for (const shape of KEY_SHAPES) out = out.replace(shape, "<redacted-key>");

  // Anything that names itself: api_key=…, "token": "…".
  out = out.replace(
    /((?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|authorization)["'\s]*[:=]["'\s]*)([^\s"',}]{6,})/gi,
    "$1<redacted>"
  );

  for (const assignment of KEY_ASSIGNMENTS) out = redactValues(out, assignment);

  return out;
}

const redactValues = (text: string, { pattern, literal }: KeyAssignment) =>
  text.replace(pattern, (match: string, ...rest: unknown[]) => {
    const { value } = rest.at(-1) as { value: string };
    return literal(value) ? match.replace(value, "<redacted>") : match;
  });

/**
 * A value that spells a secret's name is a label or a token's name
 * ("Password", "current-password"), not a secret.
 */
const names = (value: string): boolean =>
  new RegExp(KEY_WORDS, "i").test(value);

/** In text, any word for a secret, then a value up to the next tag. */
const TEXT_NAMED = new RegExp(
  `((?:${KEY_WORDS}|authorization)["'\\s]*[:=]["'\\s]*)([^\\s"',}<]{6,})`,
  "gi"
);

/** The logs' rule for a named secret: whatever follows the name. */
const NAMED =
  /((?:api[_-]?key|secret[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|authorization)["'\s]*[:=]["'\s]*)([^\s"',}]{6,})/gi;

/** A secret named in a link's query: ?access_token=…, &api_key=…, &sig=… */
const URL_PARAM = new RegExp(
  `([?&](?:${KEY_WORDS}|key|apikey|sig|signature)=)([^&#\\s"'<>\`]{4,})`,
  "gi"
);

/** A quoted value after a secret's name, short or all letters too: in code a quote holds a literal. */
const QUOTED_IN_CODE: KeyAssignment = {
  pattern: new RegExp(
    `(?:${KEY_WORDS})["'\`]?\\s*(?:=>|:=|[:=])\\s*(?<quote>["'\`])(?<value>[^"'\`\\s]{6,})\\k<quote>`,
    "gi"
  ),
  literal: (value) => isValue(value) && !names(value),
};

const SHORT_KEY = /\b(?:sk|rk)-(?=[A-Za-z0-9_-]{0,200}\d)[A-Za-z0-9_-]{8,}/g;
const BEARER = /(\bbearer\s+)(?!<redacted>)[A-Za-z0-9._~+/-]{12,}=*/gi;

/** Comments in code: text, so the logs' rule applies there. */
const COMMENT = /\/\*[\s\S]*?\*\/|(?<![:\\"'`\w])\/\/[^\n]*/g;

/** Code, its comments read by the logs' rule. */
const codeParts = (
  code: string,
  onCode: (part: string) => string,
  onText: (part: string) => string
): string => {
  let out = "";
  let at = 0;
  for (const found of code.matchAll(COMMENT)) {
    out += onCode(code.slice(at, found.index)) + onText(found[0]);
    at = found.index! + found[0].length;
  }
  return out + onCode(code.slice(at));
};

/** A page's scripts are code, the rest (markup, text, styles) is text. */
const SCRIPT = /(<script\b[^>]*>)([\s\S]*?)(<\/script\b[^>]*>|$)/gi;
const pageParts = (
  html: string,
  onCode: (part: string) => string,
  onText: (part: string) => string
): string => {
  let out = "";
  let at = 0;
  for (const found of html.matchAll(SCRIPT)) {
    out +=
      onText(html.slice(at, found.index) + found[1]) +
      codeParts(found[2]!, onCode, onText) +
      onText(found[3]!);
    at = found.index! + found[0].length;
  }
  return out + onText(html.slice(at));
};

/** Code redacted where that keeps it as it was: shapes, bearers, quoted values, link queries. */
const scrubCodeOnly = (code: string): string => {
  let out = code
    .replace(BEARER, "$1<redacted>")
    .replace(SHORT_KEY, "<redacted-key>");
  for (const shape of KEY_SHAPES) out = out.replace(shape, "<redacted-key>");
  out = out.replace(URL_PARAM, (match: string, head: string, value: string) =>
    isValue(value) ? `${head}redacted` : match
  );
  return redactValues(out, QUOTED_IN_CODE);
};

/**
 * Keys out of what a shared page carries, by kind: a page (`markup`), a
 * script file (`code`) or anything else (text). Text and comments go by the
 * logs' rule; code only where redacting keeps it as it was (a bare value
 * after a name is code, `token = result2 + suffix`, and stays). What could
 * not be taken out is found by `keyLeftIn`, which keeps the page private.
 */
export function scrubCode(
  text: string,
  kind: "markup" | "code" = "markup"
): string {
  const asText = (part: string): string =>
    scrubKeys(part)
      .replace(TEXT_NAMED, (match: string, head: string, value: string) =>
        isValue(value) && !names(value) ? `${head}<redacted>` : match
      )
      .replace(URL_PARAM, (match: string, head: string, value: string) =>
        isValue(value) ? `${head}redacted` : match
      );
  return kind === "code"
    ? codeParts(text, scrubCodeOnly, asText)
    : pageParts(text, scrubCodeOnly, asText);
}

/** A value the logs' rule takes, read in code: a literal (quoted, a number), never a name. */
const valueInCode = (head: string, value: string): boolean =>
  isValue(value) &&
  !names(value) &&
  (/["']\s*$/.test(head)
    ? !/^(?:bearer|basic|token)$/i.test(value)
    : /^\d/.test(value));

const namedIn = (
  part: string,
  read: (head: string, value: string) => boolean
): boolean =>
  [...part.matchAll(NAMED)].some((found) => read(found[1]!, found[2]!));

/**
 * Whether a page going out still holds a key: one `hasKey` sees, or a value
 * the logs' rule takes (in text, any; in code, a literal). Together with the
 * scrub: nothing the logs' rule catches goes out unredacted.
 */
export function keyLeftIn(
  text: string,
  kind: "markup" | "code" = "markup"
): boolean {
  if (hasKey(text)) return true;
  let found = false;
  const common = (part: string): boolean =>
    new RegExp(SHORT_KEY.source).test(part) ||
    new RegExp(BEARER.source, "i").test(part) ||
    [...part.matchAll(URL_PARAM)].some((m) => isValue(m[2]!));
  const onCode = (part: string): string => {
    if (common(part) || namedIn(part, valueInCode)) found = true;
    return part;
  };
  const onText = (part: string): string => {
    const inText = (_head: string, value: string): boolean =>
      isValue(value) && !names(value);
    if (
      common(part) ||
      namedIn(part, inText) ||
      [...part.matchAll(TEXT_NAMED)].some((m) => inText(m[1]!, m[2]!))
    )
      found = true;
    return part;
  };
  if (kind === "code") codeParts(text, onCode, onText);
  else pageParts(text, onCode, onText);
  return found;
}

/** Scrub one text: key shapes, named secrets, and the user's own name. */
export function scrub(text: string, homeDir?: string): string {
  let out = scrubKeys(text);

  // The user's name is the parent of `~/.abacusai-bot`; the OS's answer is
  // read too, because either can be the one that appears in the paths.
  const candidates = new Set<string>();

  for (const name of [
    homeDir != null ? path.basename(path.dirname(homeDir)) : "",
    safely(() => path.basename(os.homedir())),
    safely(() => os.userInfo().username),
  ]) {
    if (name.length > 2 && name !== "unknown") candidates.add(name);
  }

  for (const name of candidates) out = out.split(name).join("<user>");

  return out;
}

function safely(read: () => string): string {
  try {
    return read();
  } catch {
    return "unknown";
  }
}
