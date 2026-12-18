/**
 * Two things a command written for bash expects that busybox ash on Windows
 * does not do, done to the command before ash sees it.
 *
 * Brace expansion: ash has none, so `mkdir -p app/{src,test}` made one folder
 * literally named `{src,test}`. Each unquoted `{a,b}` or `{1..3}` word is
 * expanded here as bash would, before the command runs.
 *
 * /tmp: there is none on Windows (ash reads it as a folder at the current
 * drive's root), so `cat > /tmp/x.py` failed with "can't create ...:
 * nonexistent directory". While that folder does not exist, a /tmp path is
 * written as the shell's own temp dir ($TMPDIR), wherever the command names it
 * as a path: a redirect, an argument, `NAME=/tmp/...` or `--opt=/tmp/...`, and
 * a path string in Python or Node code the command runs inline or saves as a
 * scratch script under /tmp.
 *
 * Both work on the shell's own words: nothing quoted is expanded, a heredoc
 * body is data, text being printed or searched for keeps its /tmp, and so
 * does every command that hands work to WSL, ssh or a container. A command
 * the scanner cannot read whole (an unclosed quote) runs as written. Only the
 * bundled Windows shell gets this (withWindowsShellWords); macOS and Linux run
 * their commands under a real bash, untouched.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { BashOperations } from "@earendil-works/pi-coding-agent";

import { shellTempDir } from "./posix-shell-install.js";
import { posixShell } from "./posix-shell.js";

/**
 * How each character of a word reads: u unquoted, s inside '...', d inside
 * "...", e escaped with a backslash, q a quote or backslash itself, v part of
 * an expansion ($NAME, ${...}, $(...), `...`).
 */
type CharKind = "u" | "s" | "d" | "e" | "q" | "v";

interface Word {
  start: number;
  end: number;
  kinds: CharKind[];
  /** Holds a command substitution, whose own words are scanned on their own. */
  substitution: boolean;
}

interface Heredoc {
  delimiter: string;
  /** A quoted delimiter: the body is taken literally. */
  quoted: boolean;
  /** `<<-`: leading tabs are stripped. */
  strip: boolean;
  /** The body's [start, end) in the command, once read. */
  body?: [number, number];
}

interface Redirect {
  op: string;
  target?: Word;
  heredoc?: Heredoc;
}

interface Simple {
  words: Word[];
  redirects: Redirect[];
  /** A `case` pattern (`x|y)`), not a command. */
  pattern: boolean;
}

class Unreadable extends Error {}

const BLANK = new Set([" ", "\t", "\r"]);
const WORD_END = new Set([
  " ",
  "\t",
  "\r",
  "\n",
  ";",
  "&",
  "|",
  "(",
  ")",
  "<",
  ">",
]);
const REDIRECT = /^\d*(&>>|&>|>>|>\||>&|<<<|<<-|<<|<>|<&|>|<)/;

/** The simple commands of a command line, with every word's character kinds. */
function scan(text: string): Simple[] {
  const simples: Simple[] = [];
  const n = text.length;

  const word = (from: number, stop: string | null): Word => {
    const kinds: CharKind[] = [];
    let substitution = false;
    let i = from;
    const mark = (to: number, kind: CharKind) => {
      while (from + kinds.length < to) kinds.push(kind);
    };
    /** A `$` expansion at `at`, marked v; where it ends. */
    const dollar = (at: number): number => {
      const next = text[at + 1];
      if (next === "(" && text[at + 2] === "(") {
        let depth = 0;
        for (let j = at + 1; j < n; j++) {
          if (text[j] === "(") depth++;
          else if (text[j] === ")" && --depth === 0) {
            mark(j + 1, "v");
            return j + 1;
          }
        }
        throw new Unreadable();
      }
      if (next === "(") {
        const close = list(at + 2, ")");
        substitution = true;
        mark(close + 1, "v");
        return close + 1;
      }
      if (next === "{") {
        let depth = 0;
        for (let j = at + 1; j < n; j++) {
          const char = text[j];
          if (char === "\\") j++;
          else if (char === "'") {
            j = text.indexOf("'", j + 1);
            if (j < 0) throw new Unreadable();
          } else if (char === "{") depth++;
          else if (char === "}" && --depth === 0) {
            mark(j + 1, "v");
            return j + 1;
          }
        }
        throw new Unreadable();
      }
      if (next === "'") {
        for (let j = at + 2; j < n; j++) {
          if (text[j] === "\\") j++;
          else if (text[j] === "'") {
            mark(j + 1, "v");
            return j + 1;
          }
        }
        throw new Unreadable();
      }
      const name = /^(?:[A-Za-z_][A-Za-z0-9_]*|[0-9@*#?$!-])/.exec(
        text.slice(at + 1, at + 64)
      );
      const end = at + 1 + (name?.[0].length ?? 0);
      mark(end, "v");
      return end;
    };
    const backtick = (at: number): number => {
      const close = list(at + 1, "`");
      substitution = true;
      mark(close + 1, "v");
      return close + 1;
    };

    while (i < n) {
      const char = text[i]!;
      if (WORD_END.has(char)) break;
      if (char === "`") {
        if (stop === "`") break;
        i = backtick(i);
      } else if (char === "\\") {
        mark(i + 1, "q");
        if (i + 1 < n) mark(i + 2, "e");
        i += 2;
      } else if (char === "'") {
        const close = text.indexOf("'", i + 1);
        if (close < 0) throw new Unreadable();
        mark(i + 1, "q");
        mark(close, "s");
        mark(close + 1, "q");
        i = close + 1;
      } else if (char === "$") {
        i = dollar(i);
      } else if (char === '"') {
        mark(i + 1, "q");
        i++;
        while (i < n && text[i] !== '"') {
          if (text[i] === "\\" && i + 1 < n) {
            if ('$`"\\\n'.includes(text[i + 1]!)) {
              mark(i + 1, "q");
              mark(i + 2, "e");
            } else mark(i + 2, "d");
            i += 2;
          } else if (text[i] === "$") i = dollar(i);
          else if (text[i] === "`") i = backtick(i);
          else {
            mark(i + 1, "d");
            i++;
          }
        }
        if (i >= n) throw new Unreadable();
        mark(i + 1, "q");
        i++;
      } else {
        mark(i + 1, "u");
        i++;
      }
    }

    return { start: from, end: i, kinds, substitution };
  };

  /** Heredoc bodies from `at`, in order; where the shell's text resumes. */
  const bodies = (at: number, pending: Heredoc[]): number => {
    let i = at;
    for (const heredoc of pending) {
      const start = i;
      for (;;) {
        if (i >= n) {
          heredoc.body = [start, n];
          break;
        }
        let eol = text.indexOf("\n", i);
        if (eol < 0) eol = n;
        let line = text.slice(i, eol).replace(/\r$/, "");
        if (heredoc.strip) line = line.replace(/^\t+/, "");
        if (line === heredoc.delimiter) {
          heredoc.body = [start, i];
          i = Math.min(eol + 1, n);
          break;
        }
        i = eol + 1;
      }
    }

    return i;
  };

  /** Simple commands from `at` up to `stop` (unquoted), or the end. */
  const list = (at: number, stop: ")" | "`" | null): number => {
    let simple: Simple = { words: [], redirects: [], pattern: false };
    let pending: Heredoc[] = [];
    let depth = 0;
    const end = () => {
      if (simple.words.length > 0 || simple.redirects.length > 0)
        simples.push(simple);
      simple = { words: [], redirects: [], pattern: false };
    };
    let i = at;
    while (i < n) {
      const char = text[i]!;
      if (char === "\n") {
        end();
        i++;
        if (pending.length > 0) {
          i = bodies(i, pending);
          pending = [];
        }
        continue;
      }
      if (BLANK.has(char)) {
        i++;
        continue;
      }
      if (char === "\\" && text[i + 1] === "\n") {
        i += 2;
        continue;
      }
      if (char === "`" && stop === "`") {
        end();
        return i;
      }
      if (char === ")") {
        if (depth > 0) depth--;
        else if (stop === ")") {
          end();
          return i;
        } else simple.pattern = true;
        end();
        i++;
        continue;
      }
      if (char === "(") {
        depth++;
        end();
        i++;
        continue;
      }
      if (char === "#") {
        while (i < n && text[i] !== "\n") i++;
        continue;
      }
      const redirect = REDIRECT.exec(text.slice(i, i + 16));
      if (redirect != null) {
        const op = redirect[1]!;
        i += redirect[0].length;
        while (i < n && BLANK.has(text[i]!)) i++;
        const target =
          i < n && !WORD_END.has(text[i]!) ? word(i, stop) : undefined;
        if (target != null) i = target.end;
        if (op === "<<" || op === "<<-") {
          if (target == null) throw new Unreadable();
          const raw = text.slice(target.start, target.end);
          const heredoc: Heredoc = {
            delimiter: raw.replace(/\\(.)/g, "$1").replace(/['"]/g, ""),
            quoted: /['"\\]/.test(raw),
            strip: op === "<<-",
          };
          pending.push(heredoc);
          simple.redirects.push({ op, heredoc });
        } else simple.redirects.push({ op, target });
        continue;
      }
      if (char === ";" || char === "&" || char === "|") {
        end();
        i++;
        continue;
      }
      const next = word(i, stop);
      if (next.end === i) throw new Unreadable();
      simple.words.push(next);
      i = next.end;
    }
    end();
    if (stop != null) throw new Unreadable();
    if (pending.length > 0) bodies(n, pending);

    return i;
  };

  list(0, null);
  return simples;
}

/** A word's text with the shell's quoting removed; null if it expands anything. */
function literal(text: string, word: Word): string | null {
  let value = "";
  for (let k = 0; k < word.kinds.length; k++) {
    const kind = word.kinds[k];
    if (kind === "v") return null;
    if (kind !== "q") value += text[word.start + k];
  }
  return value;
}

/** Words that start a command but are not it. */
const RESERVED = new Set([
  "if",
  "then",
  "else",
  "elif",
  "do",
  "while",
  "until",
  "!",
  "{",
  "time",
]);

/** Commands that run the command after them. */
const WRAPPERS = new Set(["env", "command", "exec", "nice", "builtin"]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** The index of a simple command's program word and its bare name. */
function programOf(
  text: string,
  simple: Simple
): { index: number; name: string } {
  let wrapped = false;
  for (let k = 0; k < simple.words.length; k++) {
    const value = literal(text, simple.words[k]!) ?? "";
    if (ASSIGNMENT.test(value) || RESERVED.has(value)) continue;
    if (wrapped && value.startsWith("-")) continue;
    const name = value
      .slice(Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")) + 1)
      .toLowerCase()
      .replace(/\.exe$/, "");
    if (WRAPPERS.has(name)) {
      wrapped = true;
      continue;
    }
    return { index: k, name };
  }
  return { index: simple.words.length, name: "" };
}

interface Edit {
  start: number;
  end: number;
  text: string;
}

/** `text` with the edits made, or null when there are none. */
function applyEdits(text: string, edits: Edit[]): string | null {
  if (edits.length === 0) return null;
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let out = "";
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at) continue;
    out += text.slice(at, edit.start) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at);
}

// ---------------------------------------------------------------- braces

/** More words than this from one word is a mistake, left as written. */
const MAX_EXPANSION = 10_000;

interface Char {
  char: string;
  /** Unquoted, so a brace or comma here is the shell's. */
  active: boolean;
}

/** One brace sequence's items (`1..5`, `a..e`, `01..10..2`), or null. */
function sequence(body: string): string[] | null {
  const numbers = /^(-?\d+)\.\.(-?\d+)(?:\.\.(-?\d+))?$/.exec(body);
  if (numbers != null) {
    const [, from, to, by] = numbers;
    const start = Number(from);
    const end = Number(to);
    const step = Math.abs(Number(by ?? "1")) || 1;
    if (Math.abs(end - start) / step >= MAX_EXPANSION) return null;
    const padded = /^-?0\d/.test(from!) || /^-?0\d/.test(to!);
    const width = padded ? Math.max(from!.length, to!.length) : 0;
    const items: string[] = [];
    for (
      let value = start;
      start <= end ? value <= end : value >= end;
      value += start <= end ? step : -step
    ) {
      const digits = String(Math.abs(value));
      const sign = value < 0 ? "-" : "";
      items.push(sign + digits.padStart(Math.max(0, width - sign.length), "0"));
    }
    return items;
  }
  const letters =
    /^([a-z])\.\.([a-z])(?:\.\.(-?\d+))?$|^([A-Z])\.\.([A-Z])(?:\.\.(-?\d+))?$/.exec(
      body
    );
  if (letters != null) {
    const from = (letters[1] ?? letters[4])!.charCodeAt(0);
    const to = (letters[2] ?? letters[5])!.charCodeAt(0);
    const step = Math.abs(Number(letters[3] ?? letters[6] ?? "1")) || 1;
    const items: string[] = [];
    for (
      let code = from;
      from <= to ? code <= to : code >= to;
      code += from <= to ? step : -step
    )
      items.push(String.fromCharCode(code));
    return items;
  }
  return null;
}

/** A word's brace expansion as bash does it, or null when it has none. */
function expandChars(chars: Char[], budget: { left: number }): Char[][] | null {
  for (let open = 0; open < chars.length; open++) {
    if (!chars[open]!.active || chars[open]!.char !== "{") continue;
    let depth = 0;
    let close = -1;
    const commas: number[] = [];
    for (let j = open + 1; j < chars.length; j++) {
      const { char, active } = chars[j]!;
      if (!active) continue;
      if (char === "{") depth++;
      else if (char === "}") {
        if (depth === 0) {
          close = j;
          break;
        }
        depth--;
      } else if (char === "," && depth === 0) commas.push(j);
    }
    if (close < 0) continue;
    const prefix = chars.slice(0, open);
    const suffix = chars.slice(close + 1);
    let items: Char[][];
    if (commas.length > 0) {
      items = [];
      let from = open + 1;
      for (const comma of [...commas, close]) {
        items.push(chars.slice(from, comma));
        from = comma + 1;
      }
    } else {
      const inner = chars.slice(open + 1, close);
      const values = inner.every((c) => c.active)
        ? sequence(inner.map((c) => c.char).join(""))
        : null;
      if (values == null) continue;
      items = values.map((value) =>
        [...value].map((char) => ({ char, active: false }))
      );
    }
    const words: Char[][] = [];
    for (const item of items) {
      const joined = [...prefix, ...item, ...suffix];
      const expanded = expandChars(joined, budget) ?? [joined];
      budget.left -= expanded.length;
      if (budget.left < 0) throw new Unreadable();
      words.push(...expanded);
    }
    return words;
  }
  return null;
}

/** Brace expansion of every unquoted word ash would run; null when there is none. */
export function expandBraces(command: string): string | null {
  if (!command.includes("{")) return null;
  let simples: Simple[];
  try {
    simples = scan(command);
  } catch {
    return null;
  }
  const edits: Edit[] = [];
  const budget = { left: MAX_EXPANSION };
  for (const simple of simples) {
    if (simple.pattern) continue;
    const { index, name } = programOf(command, simple);
    const declares = ["export", "local", "readonly", "declare", "typeset"];
    simple.words.forEach((word, k) => {
      if (word.substitution) return;
      const raw = command.slice(word.start, word.end);
      if (!raw.includes("{") || !raw.includes("}")) return;
      const value = literal(command, word) ?? raw;
      // Assignments are not brace-expanded.
      if ((k < index || declares.includes(name)) && ASSIGNMENT.test(value))
        return;
      const chars = raw.split("").map((char, at) => ({
        char,
        active: word.kinds[at] === "u",
      }));
      let expanded: Char[][] | null;
      try {
        expanded = expandChars(chars, budget);
      } catch {
        return;
      }
      if (expanded == null) return;
      edits.push({
        start: word.start,
        end: word.end,
        text: expanded
          .map((chars) => chars.map((c) => c.char).join(""))
          .filter((text) => text.length > 0)
          .join(" "),
      });
    });
  }
  return applyEdits(command, edits);
}

// ---------------------------------------------------------------- /tmp

/**
 * Commands that hand work to another system (WSL, ssh, a container, a
 * device), where /tmp is that system's own: their arguments keep it. `bash`
 * on Windows is WSL's or Git's, never this shell.
 */
const HANDS_OFF = new Set([
  "wsl",
  "ssh",
  "scp",
  "sftp",
  "rsync",
  "docker",
  "podman",
  "kubectl",
  "adb",
  "bash",
  "zsh",
  "powershell",
  "pwsh",
  "cmd",
]);

/** Commands whose arguments are text being printed. */
const PRINTERS = new Set(["echo", "printf"]);

/**
 * Commands whose first operand is a pattern or program, not a file, unless
 * -e or -f names it; and their short options that take a value.
 */
const PATTERN_FIRST: Record<string, string> = {
  grep: "ABCDdm",
  egrep: "ABCDdm",
  fgrep: "ABCDdm",
  rg: "ABCEMTgjmt",
  sed: "l",
  awk: "Fv",
  gawk: "Fv",
};

/** Commands that delete what they are given. */
const DELETERS = new Set(["rm", "rmdir", "unlink", "shred"]);

const INTERPRETERS: Record<string, readonly string[]> = {
  python: ["-c"],
  python3: ["-c"],
  py: ["-c"],
  node: ["-e", "-p", "--eval", "--print"],
};

/** A scratch script under /tmp whose code gets its /tmp paths mapped too. */
const SCRATCH_SCRIPT = /^\/tmp\/.+\.(?:py|js|cjs|mjs|ts)$/;

export interface TmpOptions {
  /** The command's working directory: /tmp is on its drive. */
  cwd: string;
  /** The shell's TMPDIR. */
  tempDir: string;
  exists?: (target: string) => boolean;
}

/** `dir` as it must be written where a character of kind `kind` was. */
function encode(dir: string, kind: CharKind): string | null {
  if (kind === "s") return dir.includes("'") ? null : dir;
  if (kind === "d") return dir.replace(/[\\$`"]/g, "\\$&");
  if (/^[\w.:/~+@%,-]+$/.test(dir)) return dir;
  return dir.includes("'")
    ? `"${dir.replace(/[\\$`"]/g, "\\$&")}"`
    : `'${dir}'`;
}

/**
 * A command whose /tmp paths are the shell's temp dir, as the module comment
 * says; null when nothing changed, including whenever the current drive has a
 * real /tmp folder.
 */
export function mapTmp(command: string, options: TmpOptions): string | null {
  if (!command.includes("/tmp")) return null;
  const exists = options.exists ?? fs.existsSync;
  const root = path.win32.resolve(options.cwd, "/");
  if (exists(path.win32.join(root, "tmp"))) return null;
  const dir = options.tempDir.replace(/\\/g, "/").replace(/\/+$/, "");
  if (dir.length === 0 || dir === "/tmp") return null;
  let simples: Simple[];
  try {
    simples = scan(command);
  } catch {
    return null;
  }
  const edits: Edit[] = [];

  /**
   * The edit that maps the path `word` names from its literal offset `from`
   * (after `NAME=` or `--opt=`); none when it is not a /tmp path.
   */
  const mapPath = (word: Word, from = 0, deleting = false): void => {
    // The literal characters, each with where it sits in the word.
    const chars: Array<{ char: string; at: number; kind: CharKind }> = [];
    for (let k = 0; k < word.kinds.length; k++) {
      const kind = word.kinds[k]!;
      if (kind !== "q")
        chars.push({ char: command[word.start + k]!, at: k, kind });
    }
    const head = chars.slice(from, from + 4);
    if (head.map((c) => c.char).join("") !== "/tmp") return;
    const kind = head[0]!.kind;
    if (
      kind === "v" ||
      kind === "e" ||
      head.some((c, k) => c.kind !== kind || c.at !== head[0]!.at + k)
    )
      return;
    const next = chars[from + 4];
    const start = word.start + head[0]!.at;
    if (next == null || next.char === "/") {
      if (deleting) {
        // Never the whole temp dir, nor a pattern across it.
        const name: string[] = [];
        for (const c of chars.slice(from + 5)) {
          if (c.char === "/") break;
          if (c.kind === "v" || (c.kind === "u" && "*?[".includes(c.char)))
            return;
          name.push(c.char);
        }
        if (name.length === 0) return;
      }
      const text = encode(dir, kind);
      if (text != null) edits.push({ start, end: start + 4, text });
      return;
    }
    // /tmp_x, /tmp.x, /tmp-x: a file at the drive's root, which a user cannot
    // write; it goes in the temp dir under the same name.
    if (!"_.-".includes(next.char)) return;
    let name = "";
    for (const c of chars.slice(from + 1)) {
      if (c.char === "/") break;
      if (c.kind === "v" || (c.kind === "u" && "*?[".includes(c.char))) return;
      name += c.char;
    }
    if (exists(path.win32.join(root, name))) return;
    const text = encode(`${dir}/`, kind);
    if (text != null) edits.push({ start, end: start + 1, text });
  };

  /** The edits that map /tmp path strings in code (Python, Node). */
  const mapCode = (
    start: number,
    end: number,
    kindAt: (at: number) => CharKind | "raw" | "heredoc"
  ): void => {
    const code = command.slice(start, end);
    if (/['"`\\]/.test(dir)) return;
    const quoted =
      /(?<=['"`])\/(tmp)(?=\/|\\?['"`])|(?<=['"`])\/(?=(tmp[._-][\w.-]*)\\?['"`])/g;
    for (const match of code.matchAll(quoted)) {
      const at = start + match.index;
      const variant = match[2];
      if (variant != null && exists(path.win32.join(root, variant))) continue;
      const kind = kindAt(at);
      const value = variant != null ? `${dir}/` : dir;
      const text =
        kind === "raw" || kind === "s"
          ? value
          : kind === "d" || kind === "heredoc"
            ? value.replace(/[\\$`]/g, "\\$&")
            : /^[\w.:/~+@%,-]+$/.test(value)
              ? value
              : null;
      if (text == null) continue;
      edits.push({ start: at, end: at + match[0].length, text });
    }
  };
  const codeWord = (word: Word): void =>
    mapCode(word.start, word.end, (at) => word.kinds[at - word.start] ?? "u");
  const codeBody = (heredoc: Heredoc): void => {
    if (heredoc.body == null) return;
    mapCode(heredoc.body[0], heredoc.body[1], () =>
      heredoc.quoted ? "raw" : "heredoc"
    );
  };

  for (const simple of simples) {
    const { index, name } = programOf(command, simple);
    const words = simple.words;
    const deleting =
      DELETERS.has(name) ||
      (name === "find" &&
        words.some((w) =>
          ["-delete", "-exec", "-execdir", "-ok"].includes(
            literal(command, w) ?? ""
          )
        ));

    for (const redirect of simple.redirects) {
      if (redirect.target != null && /^(?:&?>>?|>\||<>?|&>)$/.test(redirect.op))
        mapPath(redirect.target);
    }

    // A scratch script written to /tmp, or code read from stdin: its paths too.
    const heredocs = simple.redirects.flatMap((r) =>
      r.heredoc != null ? [r.heredoc] : []
    );
    if (heredocs.length > 0) {
      const scratch =
        (name === "cat" || name === "tee") &&
        [
          ...words.slice(index + 1),
          ...simple.redirects.flatMap((r) =>
            r.target != null ? [r.target] : []
          ),
        ].some((w) => SCRATCH_SCRIPT.test(literal(command, w) ?? ""));
      const args = words.slice(index + 1).map((w) => literal(command, w) ?? "");
      const stdinCode =
        INTERPRETERS[name] != null &&
        args.every(
          (a) =>
            a === "-" ||
            (a.startsWith("-") &&
              !["-c", "-m", "-e", "-p", "--eval", "--print"].includes(a))
        );
      if (scratch || stdinCode) heredocs.forEach(codeBody);
    }

    if (simple.pattern || HANDS_OFF.has(name)) continue;
    // `git grep /tmp` searches for the text.
    if (
      name === "git" &&
      literal(command, words[index + 1] ?? words[0]!) === "grep"
    )
      continue;
    // Assignments before the program.
    for (const word of words.slice(0, index)) {
      const value = literal(command, word) ?? "";
      const eq = /^[A-Za-z_][A-Za-z0-9_]*=/.exec(value);
      if (eq != null) mapPath(word, eq[0].length);
    }
    if (index >= words.length) continue;
    mapPath(words[index]!);
    if (PRINTERS.has(name)) continue;

    const valued = PATTERN_FIRST[name];
    const code = INTERPRETERS[name];
    const args = words.slice(index + 1);
    const values = args.map((w) => literal(command, w) ?? "");
    // grep, sed, awk: the first operand is the pattern unless -e or -f gave it.
    let patternDone =
      valued == null ||
      values.some(
        (v) =>
          /^-[A-Za-z]*[ef]/.test(v) ||
          /^--(?:regexp|file|expression)(?:=|$)/.test(v)
      );
    let options = valued != null;
    for (let k = 0; k < args.length; k++) {
      const word = args[k]!;
      const value = values[k]!;
      if (code?.includes(value)) {
        if (k + 1 < args.length) codeWord(args[++k]!);
        continue;
      }
      if (options && value === "--") {
        options = false;
        continue;
      }
      if (options && /^--[A-Za-z]/.test(value)) {
        if (value.startsWith("--file=")) mapPath(word, "--file=".length);
        else if (value === "--file" && k + 1 < args.length) mapPath(args[++k]!);
        else if (value === "--regexp" || value === "--expression") k++;
        continue;
      }
      if (options && /^-[A-Za-z]/.test(value)) {
        // A cluster: the first letter that takes a value takes the rest, or
        // the next word. -f's is a file; -e's and the others' are not.
        for (let at = 1; at < value.length; at++) {
          const letter = value[at]!;
          if (letter !== "e" && letter !== "f" && !valued!.includes(letter))
            continue;
          if (at === value.length - 1 && k + 1 < args.length) {
            k++;
            if (letter === "f") mapPath(args[k]!);
          }
          break;
        }
        continue;
      }
      if (!patternDone) {
        patternDone = true;
        continue;
      }
      const option = /^--?[A-Za-z0-9][\w-]*=/.exec(value);
      if (option != null) mapPath(word, option[0].length);
      else mapPath(word, 0, deleting);
    }
  }

  return applyEdits(command, edits);
}

/** What the bundled Windows shell runs for `command`; null when it is unchanged. */
export function windowsShellCommand(
  command: string,
  options: TmpOptions
): string | null {
  const braced = expandBraces(command);
  const mapped = mapTmp(braced ?? command, options);
  return mapped ?? braced;
}

/**
 * The local shell's operations with each command made ready for the bundled
 * Windows shell (windowsShellCommand). A command that runs under any other
 * shell (no bundled one, or not on Windows) is passed on as written.
 */
export function withWindowsShellWords(
  operations: BashOperations,
  bundled: () => boolean = () =>
    process.platform === "win32" && posixShell() != null
): BashOperations {
  return {
    exec: (command, cwd, options) => {
      if (!bundled()) return operations.exec(command, cwd, options);
      const ready = windowsShellCommand(command, {
        cwd,
        tempDir: shellTempDir(options.env ?? process.env),
      });
      return operations.exec(ready ?? command, cwd, options);
    },
  };
}
