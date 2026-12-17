/**
 * What a document's numbers are checked against: the user's own words, the
 * plain-text files they attached, and what the bot read for them (tool
 * results: a file, a search, a page). Never the bot's own words or its brief
 * to the document tool: live (chat u05), the bot worked out "+5.6%" itself
 * (it is +8.4%), wrote it into the brief, and the check let it through.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import {
  getLatestCompactionEntry,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";

import { textOf } from "./compaction-anchor.js";
import { SOURCE_FILE_HEAD } from "./source-file.js";
import { userTurnText } from "./user-text.js";

const contentText = (message: unknown): string =>
  textOf((message as { content?: unknown } | null)?.content);

/**
 * The brief the app checks against: for a change, the original request and
 * the change together. A change alone ("slide 3's title …") holds none of the
 * document's figures, so they would read as made up.
 */
export const briefForChecks = (
  original: string | null,
  brief: string
): string =>
  original == null ? brief : `${original}\n\nChange asked later: ${brief}`;

export interface RequestSources {
  /** The user's own messages, newest last, as they sent them. */
  user: string[];
  /** What tools returned to the bot over the same turns. */
  read: string[];
  /** Reads tied to an attachment, including its saved continuations. */
  attachedRead?: string[];
  /** Some of what was read did not fit, so a number from it reads as not given. */
  clipped?: boolean;
}

/** User turns looked back over: the request and a few follow-ups. */
const TURNS = 6;
/** Other reads, newest first: enough for long notes or a few search results. */
const MAX_CHARS = 400_000;
/**
 * Reads of the files the user attached, and this turn's file reads, kept
 * ahead of the rest: newest-first alone let a long multi-file turn push the
 * user's own files out, and their figures were then dropped as made up.
 */
const OWN_FILES_MAX_CHARS = 1_200_000;

/** Tools that read one file's text; this turn's calls of them are kept first. */
const FILE_READS = new Set(["read", "pdf", "batch_file_read", "read_output"]);

/**
 * Tools whose results are the bot's own making, not something it read: a
 * deck's figures came back in ppt's result and then vouched for themselves.
 */
const OWN_MAKING = new Set([
  "ppt",
  "document",
  "deck_export_pdf",
  "present_deliverable",
  "suggest_tasks",
  "write",
  "edit",
]);

/**
 * Where the facts turn from the user's words to what the bot read. A number
 * from what it read must appear there as written: near is not enough, since a
 * long file holds a number near almost any other (hard asks: after one large
 * read, six of seven invented figures passed). faithful.ts reads the mark.
 */
export const READ_MARK = "\n\n\u2063read\u2063\n\n";

/** The spill notice of a long result (extensions/spill.ts): its file and id. */
const SAVED_FILE = /Full output saved to (.+?) \(\d+ lines\)/g;
const SAVED_ID = /read_output id "(out-\d+)"/g;

/** A path as compared: one slash, one case (Windows paths come either way). */
const samePath = (p: string): string =>
  p.trim().replace(/\\/g, "/").toLowerCase();

/** Every string in a tool call's arguments, a path list included. */
const argStrings = (value: unknown, depth = 0): string[] => {
  if (typeof value === "string") return [value];
  if (depth > 3 || value == null || typeof value !== "object") return [];
  return Object.values(value).flatMap((v) => argStrings(v, depth + 1));
};

const roleOf = (message: unknown): unknown =>
  (message as { role?: unknown } | null)?.role;

/**
 * The last few user turns of a session, and the tool results among them. The
 * user's words are all kept; then the reads of their attached files (and the
 * saved rest of a long one) and this turn's file reads, oldest first; then the
 * other results, newest first, while they fit.
 */
export const requestSources = (
  messages: readonly unknown[]
): RequestSources => {
  // The window starts at the oldest of the last TURNS user messages with words.
  let start = 0;
  let lastUser = -1;
  let turns = 0;
  for (let i = messages.length - 1; i >= 0 && turns < TURNS; i--) {
    if (roleOf(messages[i]) !== "user") continue;
    if (userTurnText(contentText(messages[i])).trim().length === 0) continue;
    if (lastUser < 0) lastUser = i;
    start = i;
    turns++;
  }
  const window = messages.slice(start);
  const user = window
    .filter((m) => roleOf(m) === "user")
    .map((m) => userTurnText(contentText(m)))
    .filter((t) => t.trim().length > 0);
  const own = new Set(attachedPaths(user).map(samePath));
  const calls = new Map<string, string[]>();
  // A read of an earlier render is still model output. Track its spill
  // references as well, so a subsequent read_output cannot launder it.
  const generated = new Set<string>();
  const outputPath =
    /(?:\.(?:brief|facts)\.txt\b|\.print\.html?\b|\.html?\.printed\b|-source[\\/])/i;
  const results: Array<{ text: string; first: boolean; attached: boolean }> =
    [];
  window.forEach((message, k) => {
    const role = roleOf(message);
    if (role === "assistant") {
      const content = (message as { content?: unknown }).content;
      for (const block of Array.isArray(content) ? content : []) {
        const call = block as {
          type?: unknown;
          id?: unknown;
          name?: string;
          arguments?: unknown;
        };
        if (call?.type !== "toolCall" || typeof call.id !== "string") continue;
        calls.set(call.id, argStrings(call.arguments).map(samePath));
        if (call.name === "write" || call.name === "edit") {
          const args = call.arguments as
            | { path?: unknown; file_path?: unknown }
            | undefined;
          const file = args?.path ?? args?.file_path;
          if (typeof file === "string") generated.add(samePath(file));
        }
      }
      return;
    }
    if (role !== "toolResult") return;
    const { toolName, toolCallId } = message as {
      toolName?: unknown;
      toolCallId?: unknown;
    };
    if (OWN_MAKING.has(String(toolName))) return;
    const text = contentText(message);
    if (text.trim().length === 0) return;
    const args = calls.get(String(toolCallId)) ?? [];
    const ofOwnFile =
      FILE_READS.has(String(toolName)) &&
      args.some((arg) => own.has(arg)) &&
      args.every((arg) => own.has(arg) || !/[\\/]|\.\w+$/.test(arg));
    if (
      // Shell output can echo a script or read an edited file under any
      // name. Neither the command text nor the output proves its origin.
      toolName === "bash" ||
      args.some(
        (arg) => !own.has(arg) && (generated.has(arg) || outputPath.test(arg))
      ) ||
      (!ofOwnFile && outputPath.test(text))
    ) {
      for (const m of text.matchAll(SAVED_FILE)) generated.add(samePath(m[1]!));
      for (const m of text.matchAll(SAVED_ID)) generated.add(samePath(m[1]!));
      return;
    }
    // A long read of the user's file is cut short; its saved rest is theirs too.
    if (ofOwnFile) {
      for (const m of text.matchAll(SAVED_FILE)) own.add(samePath(m[1]!));
      for (const m of text.matchAll(SAVED_ID)) own.add(samePath(m[1]!));
    }
    const thisTurn = start + k > lastUser && FILE_READS.has(String(toolName));
    results.push({ text, first: ofOwnFile || thisTurn, attached: ofOwnFile });
  });
  const keep = results.map(() => false);
  let ownSize = 0;
  results.forEach((r, k) => {
    if (!r.first || ownSize + r.text.length > OWN_FILES_MAX_CHARS) return;
    keep[k] = true;
    ownSize += r.text.length;
  });
  let size = 0;
  let clipped = false;
  for (let k = results.length - 1; k >= 0; k--) {
    if (keep[k]) continue;
    const length = results[k]!.text.length;
    if (size + length > MAX_CHARS) {
      clipped = true;
      continue;
    }
    keep[k] = true;
    size += length;
  }
  const read = results.filter((_, k) => keep[k]).map((r) => r.text);
  const attachedRead = results
    .filter((r, k) => keep[k] && r.attached)
    .map((r) => r.text);
  return {
    user,
    read,
    ...(attachedRead.length ? { attachedRead } : {}),
    ...(clipped ? { clipped } : {}),
  };
};

/**
 * The session's messages, with what a summary took out of view put back in
 * front: the files a user attached before a compaction are still theirs, and
 * the check would otherwise drop every figure that came from them.
 */
export const factsHistory = (
  session:
    | {
        readonly messages: readonly unknown[];
        readonly sessionManager?: { getBranch(): SessionEntry[] };
      }
    | null
    | undefined
): readonly unknown[] => {
  if (session == null) return [];
  const branch = session.sessionManager?.getBranch() ?? [];
  const compaction = getLatestCompactionEntry(branch);
  if (compaction == null) return session.messages;
  const kept = branch.findIndex((e) => e.id === compaction.firstKeptEntryId);
  const end = kept >= 0 ? kept : branch.indexOf(compaction);
  const before = branch
    .slice(0, end)
    .flatMap((e) => (e.type === "message" ? [e.message as unknown] : []));
  return [...before, ...session.messages];
};

/** Files the user attached: "@/path" lines (desktop) and "[attachment: path]" (channels). */
export const attachedPaths = (userTexts: readonly string[]): string[] => {
  const out: string[] = [];
  for (const text of userTexts)
    for (const line of text.split("\n")) {
      const m =
        /^\s*@(\S.*?)\s*$/.exec(line) ??
        /^\s*\[attachment:\s*([^\]\n]+?)\s*\]\s*$/.exec(line);
      const p = m?.[1];
      if (p != null && path.isAbsolute(p) && !out.includes(p)) out.push(p);
    }
  return out;
};

const PLAIN = /\.(txt|md|markdown|csv|tsv|json|html?|xml|ya?ml)$/i;

/** The text of the attached files that are plain text; others are read by the bot, and its reads count. */
export const readAttached = async (
  paths: readonly string[]
): Promise<string[]> => {
  const out: string[] = [];
  for (const p of paths) {
    if (!PLAIN.test(p)) continue;
    try {
      const stat = await fs.stat(p);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
      out.push(await fs.readFile(p, "utf8"));
    } catch {
      // Gone or unreadable: nothing of it counts.
    }
  }
  return out;
};

/**
 * The text a document's numbers must come from. A turn the app started (a
 * routine) has no user words: the brief is all there is. A change keeps what
 * the document was first checked against.
 */
export const factsForChecks = (o: {
  sources: RequestSources | undefined;
  files: readonly string[];
  brief: string;
  original: string | null;
}): string => {
  const own = o.sources?.user.filter((t) => t.trim().length > 0) ?? [];
  if (own.length === 0) return briefForChecks(o.original, o.brief);
  // A deck, PDF or picture the user attached is read only by the bot, so its
  // figures reach the page through the brief (final round: a chart picture's
  // bike counts in the user's own .pptx were left out).
  const opaque = attachedPaths(own).some((p) => !PLAIN.test(p));
  // The user's own .pptx or .docx, read by the app into the brief: its figures
  // are the user's ("make it look better, keep my content" dropped them all).
  const at = o.brief.indexOf(SOURCE_FILE_HEAD);
  // A change's kept facts: their read part stays read.
  const [kept = "", keptRead = ""] = (o.original ?? "").split(READ_MARK);
  const given = [
    kept,
    ...own,
    ...o.files,
    at >= 0 ? o.brief.slice(at) : "",
    ...(opaque ? [o.brief] : []),
  ]
    .filter((t) => t.trim().length > 0)
    .join("\n\n");
  const read = [keptRead, ...(o.sources?.read ?? [])]
    .filter((t) => t.trim().length > 0)
    .join("\n\n");
  return read.length > 0 ? `${given}${READ_MARK}${read}` : given;
};

const PICTURE = /[\w.~/@%+-]*?([\w.%+-]+\.(?:jpe?g|png|webp|gif))\b/gi;

/**
 * Pictures the request gives (named in the brief, or attached by the user)
 * that the page does not show, by file name. Live (chat photo deck): the
 * photo was asked for and attached, the deck had none, and the chat said it
 * was on the cover.
 */
export const missingPictures = (
  html: string,
  brief: string,
  userTexts: readonly string[]
): string[] => {
  const wanted = new Set<string>();
  for (const m of brief.matchAll(PICTURE)) wanted.add(m[1]!);
  for (const p of attachedPaths(userTexts)) {
    const name = path.basename(p);
    if (/\.(jpe?g|png|webp|gif)$/i.test(name)) wanted.add(name);
  }
  const shown = new Set(
    [...html.matchAll(/<img\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/gi)].map((m) =>
      path.basename(decodeURI(m[1]!))
    )
  );
  return [...wanted].filter((name) => !shown.has(name));
};

/**
 * The user's own words, for the chart rule: not tool output (a file listing's
 * sizes) and not the bot's brief (it called a photo "a 1200x800 JPEG"). The
 * brief when the app started the turn.
 */
export const requestWords = (
  sources: RequestSources | undefined,
  brief: string
): string => {
  const own = sources?.user.filter((t) => t.trim().length > 0) ?? [];
  // Without the attached files' paths: their digits are not figures.
  const words = own.map((t) =>
    t
      .split("\n")
      .filter(
        (line) =>
          !/^\s*@\S/.test(line) && !/^\s*\[attachment(?: not read)?:/.test(line)
      )
      .join("\n")
      .trim()
  );
  return own.length > 0 ? words.join("\n\n") : brief;
};

const digest = async (file: string): Promise<string | null> =>
  fs
    .readFile(file)
    .then((b) => crypto.createHash("sha256").update(b).digest("hex"))
    .catch(() => null);

/**
 * Which of the user's pictures the page shows under another name: the bot
 * may copy northside-logo.png to logo.png (live chat certificate, where the
 * name check called the logo missing). Compared by content.
 */
export const picturesShown = async (
  pictures: readonly string[],
  html: string,
  sourceDir: string
): Promise<string[]> => {
  const onPage = new Set<string>();
  for (const m of html.matchAll(
    /<img\b[^>]*?\ssrc\s*=\s*["']([^"':]+)["']/gi
  )) {
    const d = await digest(path.resolve(sourceDir, m[1]!));
    if (d != null) onPage.add(d);
  }
  const shown: string[] = [];
  for (const p of pictures) {
    const d = await digest(p);
    if (d != null && onPage.has(d)) shown.push(path.basename(p));
  }
  return shown;
};
