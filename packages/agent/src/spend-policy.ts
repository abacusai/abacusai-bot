/**
 * How much one turn or run may spend, by who pays and who is waiting: the one
 * table the agent's spend governor (extensions/spend-governor.ts) enforces and
 * the desktop's routine runner reads. Numbers only; no state.
 */

/** Who is waiting on the work, read from what the host passes at spawn. */
export type SpendKind =
  /** A desktop chat with the user in it. */
  | "attended"
  /** A chat whose user waits in a messaging app. */
  | "phone"
  /** A routine's or a hosted run: nobody is watching. */
  | "routine"
  /** A follow-up nobody asked for (the verify loop's repair). */
  | "unasked"
  /** Hidden memory upkeep after a turn. */
  | "memory";

/** Who pays for a request, from its model. */
export type SpendLane =
  | "abacus-billed"
  | "abacus-free"
  | "pool"
  | "own-key"
  | "local";

export interface SpendLimit {
  /** Model calls one run may make; null inherits the caller's. */
  calls: number | null;
  /** Time from the user's message; null inherits. */
  timeMs: number | null;
}

const MINUTE = 60_000;

export const SPEND_LIMITS: Readonly<Record<SpendKind, SpendLimit>> = {
  attended: { calls: 250, timeMs: 60 * MINUTE },
  phone: { calls: 250, timeMs: 30 * MINUTE },
  routine: { calls: 150, timeMs: 30 * MINUTE },
  unasked: { calls: null, timeMs: null },
  memory: { calls: 20, timeMs: 5 * MINUTE },
};

/** What a follow-up nobody asked for may spend: a tenth of its turn, at least 10. */
export const unaskedCredits = (turnCredits: number): number =>
  Math.max(10, turnCredits * 0.1);

/** Hidden memory upkeep's credits; skipped altogether in reserve. */
export const MEMORY_CREDITS = 10;

/**
 * The platform's Basic turn guard toss, as the account names it. Its
 * treatment arm gives a Basic chat a credit budget per turn and keeps it on
 * the usual context ceiling; the control arm and every other plan run as
 * before.
 */
export const BASIC_TURN_GUARD_TOSS = "basic_turn_guard";

/** Whether the account is in that treatment arm. */
export const turnGuarded = (
  experiments: Readonly<Record<string, string>> | null | undefined
): boolean => experiments?.[BASIC_TURN_GUARD_TOSS] === "treatment";

/**
 * A guarded turn's credit budget: a tenth of what the balance held when the
 * turn began, never under TURN_BUDGET_FLOOR. Met, the turn closes out as
 * any limit does (hands over, says what is left); the next message goes on.
 */
export const TURN_BUDGET_FLOOR = 1_000;
export const TURN_BUDGET_SHARE = 0.1;
export const turnBudget = (leftAtStart: number): number =>
  Math.max(TURN_BUDGET_FLOOR, Math.floor(leftAtStart * TURN_BUDGET_SHARE));

/**
 * Near the end of the credits: under a tenth of the plan, or under three of
 * this session's typical turns, whichever is more.
 */
export const reserveStarts = (
  remaining: number,
  planCredits: number,
  medianTurn: number
): boolean => remaining < Math.max(planCredits * 0.1, medianTurn * 3);

/**
 * Model calls a run closing on its last credits needs: the one already on
 * its way, two to finish or undo the change in progress, the hand-over and
 * the closing message.
 */
export const LAST_CREDITS_CALLS = 5;

/**
 * Whether what is left covers no more than a close-out: LAST_CREDITS_CALLS
 * at the median of the recent calls' cost, or three of the costliest recent
 * one (the history grows, so the next call costs more). False before any
 * call's cost is known.
 */
export const lastCredits = (
  remaining: number,
  recentCalls: readonly number[]
): boolean => {
  if (recentCalls.length === 0) return false;
  const sorted = [...recentCalls].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[mid]!
      : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const latest = Math.max(...recentCalls.slice(-3));
  return remaining <= Math.max(LAST_CREDITS_CALLS * median, 3 * latest);
};

/** Whole turns the balance covers at the session's typical cost; null before any is known. */
export const turnsLeft = (
  remaining: number,
  medianTurn: number
): number | null =>
  medianTurn > 0 ? Math.max(0, Math.floor(remaining / medianTurn)) : null;

/** The model hears the estimate again only when it crosses one of these. */
const TURN_BUCKETS = [1, 2, 3, 5, 10, 20] as const;

export const turnsBucket = (turns: number | null): number =>
  turns == null ? -1 : TURN_BUCKETS.filter((edge) => turns >= edge).length;

/** A billed chat's context ceiling: past it the history is summarized. */
export const BILLED_CONTEXT_CAP = 160_000;
/** The ceiling on the large-context models. */
export const LARGE_CONTEXT_CAP = 400_000;
/**
 * The models that run long: Opus and GPT, by the id's last segment
 * (`abacus/claude-opus-5-5`, `openai/gpt-5.6-sol`). The one definition the
 * agent and the app read.
 *
 * Not GPT's Astra tier (`gpt-6.3-astra`): at about twice Opus's price
 * ($8/$40 per million against $4/$20) it keeps the usual ceiling. Named,
 * not priced, because the app decides from the model id alone.
 */
export const isLargeContextModel = (modelId: string): boolean => {
  const name = (modelId.split("/").at(-1) ?? "").toLowerCase();
  return (
    ["claude-opus", "gpt"].some(
      (prefix) => name === prefix || name.startsWith(`${prefix}-`)
    ) && !name.split(/[-_.]/).includes("astra")
  );
};

/**
 * A chat that runs long: a paid plan on one of those models. It gets the
 * 400k ceiling, no early summary for a costly request, and the app's "how
 * full"; a small window still bounds the ceiling. A guarded Basic chat
 * (turnGuarded) keeps the usual ceiling: on Basic's credits, a 400k chat
 * spends the month in a sitting.
 */
export const hasLargeContext = (
  modelId: string,
  paid: boolean,
  experiments?: Readonly<Record<string, string>> | null
): boolean => paid && !turnGuarded(experiments) && isLargeContextModel(modelId);

/**
 * Where the agent runs such a chat long: a desktop chat the user is in. A
 * phone, routine or background run keeps the usual ceiling and summary.
 */
export const runsLong = (
  kind: SpendKind,
  modelId: string,
  paid: boolean,
  experiments?: Readonly<Record<string, string>> | null
): boolean =>
  kind === "attended" && hasLargeContext(modelId, paid, experiments);
/** A routine's: its whole chat replays every run. */
export const ROUTINE_CONTEXT_CAP = 80_000;
/** The share of a model's window kept free in every lane. */
export const CONTEXT_WINDOW_SHARE = 0.8;
/** Below this the session would thrash summaries instead of working. */
export const CONTEXT_CAP_FLOOR = 20_000;
/**
 * The most a request may carry: a share of the window, the payer's cap, and
 * any limit a provider stated in a refusal this session. A summary never
 * shrinks the system prompt, the tools or the recent turns pi keeps
 * (`kept`), so the payer's cap always leaves half of itself above them for
 * the conversation: a chat whose tools alone fill the cap would otherwise
 * summarize before every request and never get under it.
 */
export const contextCap = ({
  window,
  lane,
  kind,
  learned,
  kept = 0,
  modelId = "",
  paid = false,
  experiments = null,
}: {
  window: number;
  lane: SpendLane;
  kind: SpendKind;
  learned?: number | null;
  /** Tokens a summary leaves: the system prompt, the tools and the kept turns. */
  kept?: number;
  modelId?: string;
  /** The user pays for their plan. */
  paid?: boolean;
  /** The account's coin-toss arms (turnGuarded). */
  experiments?: Readonly<Record<string, string>> | null;
}): number => {
  const laneCap =
    kind === "routine"
      ? ROUTINE_CONTEXT_CAP
      : lane !== "abacus-billed"
        ? Number.POSITIVE_INFINITY
        : runsLong(kind, modelId, paid, experiments)
          ? LARGE_CONTEXT_CAP
          : BILLED_CONTEXT_CAP;
  const hard = Math.min(
    Math.floor(window * CONTEXT_WINDOW_SHARE),
    learned ?? Number.POSITIVE_INFINITY
  );
  const cap = Math.min(hard, Math.max(laneCap, kept + laneCap / 2));
  return Math.max(Math.min(CONTEXT_CAP_FLOOR, window), cap);
};

/**
 * One request that billed more than this share of the plan summarizes before
 * the next, except in a chat that runs long (runsLong).
 */
export const COSTLY_REQUEST_SHARE = 0.02;

/**
 * The limit a provider named when it refused a request for size: "Limit
 * 6000", "maximum context length is 200000", "exceeds the 131072 token
 * limit". Null when the text names none.
 */
export const statedTokenLimit = (raw: string): number | null => {
  const text = raw.toLowerCase().replace(/,/g, "");
  const match =
    /\blimit:?\s*(\d{3,})/.exec(text) ??
    /maximum (?:context length|input tokens?)(?: is)?:?\s*(\d{3,})/.exec(
      text
    ) ??
    /context (?:window|length) (?:of|is)\s*(\d{3,})/.exec(text) ??
    /(\d{3,}) tokens? (?:limit|maximum)/.exec(text);
  const value = match == null ? NaN : Number(match[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
};
