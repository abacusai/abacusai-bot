/**
 * What a summary takes, decided before the summarizer runs.
 *
 * The running turn is kept whole when it fits: pi keeps only the newest ~20k
 * tokens and would cut inside a turn that read many files, so the answer came
 * from the last few reads. When the turn alone is too big, pi's cut stands and
 * the summary names what was dropped (compaction-anchor.ts).
 *
 * Earlier turns' oversized tool results become a one-line placeholder naming
 * the tool and size; the running turn's are never replaced, so its summary
 * is not told a result was missing. Short results, truncated errors, spill ids
 * and images stay. `preparation.fileOps` is computed before this runs, so the
 * record of what changed on disk does not depend on the text dropped here.
 */
import {
  sessionEntryToContextMessages,
  type ExtensionAPI,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";

import { openTurnStart } from "../compaction-anchor.js";
import { messageTokens } from "../text-tokens.js";

/** Tool results longer than this are replaced. Shorter ones ride along free. */
const PRUNE_OVER_CHARS = 2_000;

/** How much of a failing result to keep. Errors are worth their tokens. */
const ERROR_KEEP_CHARS = 1_200;

/** Matches the saved-output id the spill extension puts in its notice. */
const SPILL_ID_RE = /\b(out-\d+)\b/;

interface TextBlock {
  type: "text";
  text: string;
}

/**
 * The running turn is kept whole while it takes at most this share of the
 * room: half leaves the other half for the summary and the reply.
 */
const KEEP_TURN_SHARE = 0.5;
/** After the provider refused a request as too long, keep less: our count was already too low once. */
const KEEP_TURN_SHARE_OVERFLOW = 0.35;

interface Preparation {
  firstKeptEntryId: string;
  messagesToSummarize: unknown[];
  turnPrefixMessages: unknown[];
  isSplitTurn: boolean;
  settings: { reserveTokens: number };
}

const contextMessages = (entries: SessionEntry[]): unknown[] =>
  entries.flatMap((entry) =>
    entry.type === "compaction"
      ? []
      : sessionEntryToContextMessages(entry).slice(0, 1)
  );

const estimate = (messages: unknown[]): number =>
  messages.reduce<number>(
    (sum, message) => sum + messageTokens(message as never),
    0
  );

/**
 * How far the provider's count of the last request ran over our estimate of
 * the history it carried. The system prompt and tools are in the provider's
 * count and not in ours, so this errs on the big side. 1 to 3.
 */
function realScale(entries: SessionEntry[]): number {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.type !== "message" || entry.message.role !== "assistant")
      continue;
    const usage = (
      entry.message as {
        usage?: { input?: number; cacheRead?: number; cacheWrite?: number };
      }
    ).usage;
    const sent =
      (usage?.input ?? 0) + (usage?.cacheRead ?? 0) + (usage?.cacheWrite ?? 0);
    if (sent <= 0) continue;
    // What that request carried: the latest summary and everything after it.
    let from = 0;
    for (let i = index - 1; i >= 0; i--)
      if (entries[i]!.type === "compaction") {
        from = i;
        break;
      }
    const estimated = estimate(contextMessages(entries.slice(from, index)));
    return estimated <= 0 ? 1 : Math.min(3, Math.max(1, sent / estimated));
  }
  return 1;
}

/**
 * Move a cut that falls inside the running turn to the turn's start, when the
 * turn fits in half the room the summary leaves and there is older history to
 * summarize instead. Returns whether it moved.
 */
export function keepOpenTurn(
  preparation: Preparation,
  entries: SessionEntry[],
  contextWindow: number | undefined,
  overflow = false
): boolean {
  if (contextWindow == null || contextWindow <= 0) return false;
  const kept = entries.findIndex(
    (entry) => entry.id === preparation.firstKeptEntryId
  );
  let start = openTurnStart(entries);
  while (
    start < entries.length &&
    contextMessages([entries[start]!]).length === 0
  )
    start++;
  if (kept === -1 || kept <= start) return false;

  // Already summarized entries are not summarized again.
  let boundary = 0;
  for (const [index, entry] of entries.entries())
    if (entry.type === "compaction") {
      const firstKept = entries.findIndex(
        (other) => other.id === entry.firstKeptEntryId
      );
      boundary = firstKept === -1 ? index + 1 : firstKept;
    }
  if (start <= boundary) return false;

  const room = contextWindow - preparation.settings.reserveTokens;
  const turn =
    estimate(contextMessages(entries.slice(start))) * realScale(entries);
  if (turn > room * (overflow ? KEEP_TURN_SHARE_OVERFLOW : KEEP_TURN_SHARE))
    return false;
  const history = contextMessages(entries.slice(boundary, start));
  if (history.length === 0) return false;

  preparation.firstKeptEntryId = entries[start]!.id;
  preparation.messagesToSummarize = history;
  preparation.turnPrefixMessages = [];
  preparation.isSplitTurn = false;
  return true;
}

function isTextBlock(block: unknown): block is TextBlock {
  return (
    typeof block === "object" &&
    block !== null &&
    (block as { type?: unknown }).type === "text" &&
    typeof (block as { text?: unknown }).text === "string"
  );
}

/**
 * Of a result in the turn being summarized, the start the summary reads:
 * about a screen of text, enough to say what the file is without its body.
 */
const HEAD_KEEP_CHARS = 1_500;

/**
 * A tool result as the summarizer reads it: pi clips each result to 2,000
 * characters with "[... truncated]", which reads as the file itself being
 * cut. A big result keeps its start (`head`) or becomes one line saying how
 * long it was.
 */
function shorten(message: unknown, head: boolean): unknown {
  const candidate = message as {
    role?: unknown;
    content?: unknown;
    toolName?: unknown;
    isError?: unknown;
  };
  if (candidate.role !== "toolResult" || !Array.isArray(candidate.content))
    return message;
  const toolName =
    typeof candidate.toolName === "string" ? candidate.toolName : "tool";
  const isError = candidate.isError === true;

  let touched = false;
  const content = candidate.content.map((block) => {
    if (!isTextBlock(block) || block.text.length <= PRUNE_OVER_CHARS)
      return block;
    touched = true;
    const length = block.text.length;
    const spillId = SPILL_ID_RE.exec(block.text)?.[1];
    const pointer = spillId ? ` Full output saved as ${spillId}.` : "";
    const keep = isError ? ERROR_KEEP_CHARS : head ? HEAD_KEEP_CHARS : 0;
    const said = `${toolName} ${isError ? "error" : "output"}, ${length} chars`;
    return {
      ...block,
      text:
        keep === 0
          ? `[${said}; left out of this summary.${pointer}]`
          : `${block.text.slice(0, keep)}\n\n[${said}; the other ${length - keep} chars are left out of this summary.${pointer}]`,
    };
  });
  // A new object: the originals are the session's own entries.
  return touched ? { ...(message as object), content } : message;
}

export default function (pi: ExtensionAPI) {
  pi.on("session_before_compact", async (event, ctx) => {
    if (Array.isArray(event.branchEntries))
      keepOpenTurn(
        event.preparation as unknown as Preparation,
        event.branchEntries,
        ctx?.model?.contextWindow,
        (event as { reason?: unknown }).reason === "overflow"
      );

    const preparation = event.preparation as unknown as Preparation;
    // The running turn's part of what is summarized, if any, keeps each
    // result's start; older turns' big results become a placeholder.
    const entries: SessionEntry[] = Array.isArray(event.branchEntries)
      ? event.branchEntries
      : [];
    const open = new Set(
      entries
        .slice(openTurnStart(entries))
        .map((entry) => (entry.type === "message" ? entry.message : null))
    );
    const shortenAll = (
      messages: unknown[] | undefined,
      head: (message: unknown) => boolean
    ): unknown[] | undefined => {
      if (!Array.isArray(messages)) return messages;
      const out = messages.map((message) => shorten(message, head(message)));
      // Unchanged, the same array: nothing was worth shortening.
      return out.every((message, at) => message === messages[at])
        ? messages
        : out;
    };
    preparation.messagesToSummarize = shortenAll(
      preparation.messagesToSummarize,
      (message) => open.has(message as never)
    ) as unknown[];
    // A split turn's first part: its results keep their start too.
    preparation.turnPrefixMessages = shortenAll(
      preparation.turnPrefixMessages,
      () => true
    ) as unknown[];
    // No compaction result returned: pi still summarizes and picks the cut.
  });
}
