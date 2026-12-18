import type {
  CompactionEntry,
  SessionEntry,
  SessionMessageEntry,
} from "@earendil-works/pi-coding-agent";

import { closesReply, isReaction } from "./forever/reply-end.js";

/**
 * Compaction must never lose the request being worked on, and a summarizer
 * that returns nothing usable must not wipe the history. When the summary
 * takes the open request's own words out of view (a long task summarized
 * mid-run), it opens with them verbatim; a degenerate summary is replaced by
 * a mechanical digest of the compacted entries with tool results truncated.
 */

export const ANCHOR_START = "<!-- original-request -->";
export const ANCHOR_END = "<!-- /original-request -->";

/** The request is kept whole up to this; beyond it, head and tail. */
const ANCHOR_MAX_CHARS = 4_000;
const ANCHOR_HEAD_CHARS = 3_000;
const ANCHOR_TAIL_CHARS = 800;

/** A summary with fewer real characters than this said nothing. */
const MIN_SUMMARY_CHARS = 120;

/** Per-entry and total budget of the mechanical digest. */
const DIGEST_USER_CHARS = 600;
const DIGEST_ASSISTANT_CHARS = 400;
const DIGEST_TOOL_CALL_CHARS = 200;
const DIGEST_TOOL_RESULT_CHARS = 300;
const DIGEST_MAX_CHARS = 24_000;

const clip = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}…`;

/** A message's plain text: its text blocks, without tool calls or images. */
export const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";

  return content
    .filter(
      (block): block is { type: "text"; text: string } =>
        typeof block === "object" &&
        block !== null &&
        (block as { type?: unknown }).type === "text" &&
        typeof (block as { text?: unknown }).text === "string"
    )
    .map((block) => block.text)
    .join("\n");
};

const isMessageEntry = (entry: SessionEntry): entry is SessionMessageEntry =>
  entry.type === "message";

/**
 * A reply the user got: the model stopped on its own with no tool call, or
 * ended its words on a call that closes the reply (a bot's suggestions, a
 * reaction). A reaction made ahead of the words leaves the reply to come.
 */
const isFinishedReply = (message: unknown): boolean => {
  const reply = message as {
    role?: unknown;
    stopReason?: unknown;
    content?: unknown;
  } | null;
  if (reply?.role !== "assistant") return false;
  const calls = (Array.isArray(reply.content) ? reply.content : []).filter(
    (block) => (block as { type?: unknown })?.type === "toolCall"
  ) as { name?: unknown }[];
  if (calls.length === 0) return reply.stopReason === "stop";
  if (
    !calls.every(
      (call) => typeof call.name === "string" && closesReply(call.name)
    )
  )
    return false;
  // A reaction made before the words: the reply is still to come.
  return (
    !calls.some((call) => isReaction(call.name)) ||
    (reply.content as { type?: unknown; text?: unknown }[]).some(
      (block) =>
        block?.type === "text" &&
        typeof block.text === "string" &&
        block.text.trim().length > 0
    )
  );
};

const endsReply = (entry: SessionEntry): boolean =>
  isMessageEntry(entry) && isFinishedReply(entry.message);

/**
 * Where the turn being worked on starts: the first entry after the branch's
 * last finished reply (0 when there is none). Everything from here on is the
 * open request and the work done for it so far.
 */
export function openTurnStart(entries: SessionEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index--)
    if (endsReply(entries[index]!)) return index + 1;
  return 0;
}

/** Files named in at most this many characters; the rest are counted. */
const DROPPED_LIST_CHARS = 1_500;

/**
 * What the running turn read that a summary cut inside it takes out of view:
 * the files of its read calls, and how many other tool results went. Null
 * when the cut keeps the whole turn.
 */
export function droppedReads(
  entries: SessionEntry[],
  firstKeptEntryId: string
): { files: string[]; others: number } | null {
  const kept = entries.findIndex((entry) => entry.id === firstKeptEntryId);
  const start = openTurnStart(entries);
  if (kept === -1 || kept <= start) return null;

  const files: string[] = [];
  let others = 0;
  for (const entry of entries.slice(start, kept)) {
    if (!isMessageEntry(entry) || entry.message.role !== "assistant") continue;
    const content = (entry.message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const block of content as {
      type?: unknown;
      name?: unknown;
      arguments?: { path?: unknown; paths?: unknown };
    }[]) {
      if (block?.type !== "toolCall") continue;
      // Only what was read is gone from view; a file written is on disk.
      const reads =
        typeof block.name === "string" && /(^|_)read$/.test(block.name);
      const named = (
        reads ? [block.arguments?.path, block.arguments?.paths] : []
      )
        .flat()
        .filter((path): path is string => typeof path === "string");
      if (named.length === 0) others++;
      for (const path of named) if (!files.includes(path)) files.push(path);
    }
  }
  return files.length + others === 0 ? null : { files, others };
}

/**
 * Said under a summary that cut the running turn: what it no longer holds,
 * so the model reads it again instead of answering from half the data.
 */
export function droppedReadsNote(dropped: {
  files: string[];
  others: number;
}): string {
  const listed: string[] = [];
  let length = 0;
  for (const file of dropped.files) {
    if (length + file.length > DROPPED_LIST_CHARS) break;
    listed.push(file);
    length += file.length + 2;
  }
  const more = dropped.files.length - listed.length + dropped.others;
  const what = [
    ...listed,
    ...(more > 0 ? [`${more} other tool result${more === 1 ? "" : "s"}`] : []),
  ].join(", ");
  return (
    "## No longer in view\n" +
    `Earlier in this turn you read these, and their full contents were dropped to make room: ${what}. ` +
    "The summary above holds only what it says about them."
  );
}

/**
 * The open request's words that the summary is about to take out of view:
 * the user messages after the branch's last finished reply (a stopped or
 * failed run's ask is still open) and before the first kept entry. Null when there are
 * none: earlier requests were answered, and a kept one is still read as is.
 * A chat's first message is not its task: it may be the app's own first-run
 * note, or a job the user since finished or dropped.
 */
export function openRequest(
  entries: SessionEntry[],
  firstKeptEntryId: string
): string | null {
  const kept = entries.findIndex((entry) => entry.id === firstKeptEntryId);
  const end = kept === -1 ? entries.length : kept;
  let asks: string[] = [];
  for (const [index, entry] of entries.entries()) {
    if (endsReply(entry)) {
      asks = [];
      continue;
    }
    if (index >= end) continue;
    if (!isMessageEntry(entry) || entry.message.role !== "user") continue;
    const text = textOf(entry.message.content).trim();
    if (text.length > 0) asks.push(text);
  }
  if (asks.length === 0) return null;
  const text = asks.join("\n\n");
  if (text.length <= ANCHOR_MAX_CHARS) return text;

  return (
    `${text.slice(0, ANCHOR_HEAD_CHARS)}\n\n` +
    `[… ${text.length - ANCHOR_HEAD_CHARS - ANCHOR_TAIL_CHARS} chars omitted …]\n\n` +
    text.slice(-ANCHOR_TAIL_CHARS)
  );
}

const ANCHOR_BLOCK_RE = new RegExp(
  `${ANCHOR_START}[\\s\\S]*?${ANCHOR_END}\\s*`,
  "g"
);

/** The summary without any anchor block a previous compaction put there. */
export const stripAnchor = (summary: string): string =>
  summary.replace(ANCHOR_BLOCK_RE, "").trim();

/** Headings with nothing under them, rules and blank lines do not count. */
export function isDegenerateSummary(summary: string): boolean {
  const real = stripAnchor(summary)
    .split("\n")
    .map((line) => line.replace(/^[\s#*\-_>=|`~]+|[\s#*\-_>=|`~]+$/g, ""))
    .filter((line) => line.length > 0)
    .join(" ");

  return real.length < MIN_SUMMARY_CHARS;
}

/**
 * The compacted stretch of history, entry by entry, with everything cut
 * short. No model in the loop, so nothing can come back empty.
 */
export function mechanicalDigest(
  entries: SessionEntry[],
  firstKeptEntryId: string
): string {
  let lastCompaction: CompactionEntry | null = null;
  let start = 0;
  for (const [index, entry] of entries.entries()) {
    if (entry.type === "compaction") {
      lastCompaction = entry;
      start = index + 1;
    }
  }
  const end = entries.findIndex((entry) => entry.id === firstKeptEntryId);
  const compacted = entries.slice(start, end === -1 ? undefined : end);

  const lines: string[] = [];
  for (const entry of compacted) {
    if (!isMessageEntry(entry)) continue;
    const message = entry.message as {
      role: string;
      content: unknown;
      toolName?: string;
      isError?: boolean;
    };
    if (message.role === "user") {
      lines.push(`User: ${clip(textOf(message.content), DIGEST_USER_CHARS)}`);
    } else if (message.role === "assistant") {
      const text = textOf(message.content);
      if (text.trim().length > 0)
        lines.push(`Assistant: ${clip(text, DIGEST_ASSISTANT_CHARS)}`);
      if (Array.isArray(message.content))
        for (const block of message.content as {
          type?: string;
          name?: string;
          arguments?: unknown;
        }[])
          if (block.type === "toolCall")
            lines.push(
              `→ ${block.name ?? "tool"}(${clip(JSON.stringify(block.arguments ?? {}), DIGEST_TOOL_CALL_CHARS)})`
            );
    } else if (message.role === "toolResult") {
      const label = message.isError === true ? "error" : "result";
      lines.push(
        `← ${message.toolName ?? "tool"} ${label}: ${clip(textOf(message.content).replace(/\s+/g, " "), DIGEST_TOOL_RESULT_CHARS)}`
      );
    }
  }

  // Newest entries matter most, so the budget is spent from the end.
  let digest = "";
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const next = `${lines[i]}\n${digest}`;
    if (next.length > DIGEST_MAX_CHARS) {
      digest = `[… ${i + 1} earlier entries omitted …]\n${digest}`;
      break;
    }
    digest = next;
  }

  const previous =
    lastCompaction == null ? "" : stripAnchor(lastCompaction.summary);

  return (
    "The summarizer returned nothing usable, so this is a mechanical record " +
    "of the compacted history. Tool results are truncated; re-run a tool " +
    "only if its result is needed again.\n\n" +
    (previous.length > 0 ? `## Earlier summary\n${previous}\n\n` : "") +
    `## Compacted history\n${digest.trim()}`
  );
}

/**
 * A chat that never ends (the phone's) has no original request: its
 * first message is weeks old, or a greeting. Its summaries keep the degenerate
 * guard but carry no anchor, and an anchor an earlier build left is dropped.
 */
export interface AnchorOptions {
  anchorRequest: boolean;
}

/** A note an earlier summary carried: the current one says its own, or none. */
const DROPPED_NOTE_RE = /\n*## No longer in view\n[^\n]*(?=\n|$)/g;

/** The summary as it is stored: anchored, and never empty. */
export function anchoredSummary(
  entries: SessionEntry[],
  summary: string,
  firstKeptEntryId: string,
  options: AnchorOptions = { anchorRequest: true }
): string {
  const dropped = droppedReads(entries, firstKeptEntryId);
  const body =
    (isDegenerateSummary(summary)
      ? mechanicalDigest(entries, firstKeptEntryId)
      : stripAnchor(summary)
    ).replace(DROPPED_NOTE_RE, "") +
    (dropped == null ? "" : `\n\n${droppedReadsNote(dropped)}`);
  if (!options.anchorRequest) return body;
  const request = openRequest(entries, firstKeptEntryId);
  if (request == null) return body;

  return (
    `${ANCHOR_START}\n## The user's open request (verbatim, keep working on this)\n` +
    `${request}\n${ANCHOR_END}\n\n${body}`
  );
}

/** The slice of a session manager the anchor wraps. */
export interface CompactionSink {
  getBranch: () => SessionEntry[];
  appendCompaction: (
    summary: string,
    firstKeptEntryId: string,
    ...rest: never[]
  ) => string;
}

/** Route every stored summary through anchoredSummary. */
export function anchorCompactions<T extends CompactionSink>(
  manager: T,
  options: AnchorOptions = { anchorRequest: true }
): T {
  const append = manager.appendCompaction.bind(manager) as (
    ...args: unknown[]
  ) => string;
  (manager as CompactionSink).appendCompaction = ((
    summary: string,
    firstKeptEntryId: string,
    ...rest: unknown[]
  ) =>
    append(
      anchoredSummary(manager.getBranch(), summary, firstKeptEntryId, options),
      firstKeptEntryId,
      ...rest
    )) as T["appendCompaction"];

  return manager;
}
