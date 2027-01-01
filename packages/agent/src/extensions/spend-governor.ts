/**
 * The spend governor: the one owner of "how much may this turn spend". Both
 * agent loops register it where every model call passes (turn_start, the
 * provider request, compaction), and read the policy in spend-policy.ts.
 *
 * - Limits per kind (calls, time, credits), all closed out the same way: the
 *   model is told, unseen, to hand over and write its closing message; every
 *   other tool is refused; a few calls later the run is stopped. Each close-out
 *   shows the user one line naming the limit. A guarded Basic chat's turn
 *   (spend-policy's turnBudget) has a credit budget too.
 * - Credits are metered from what each Abacus request billed (abacus-credits),
 *   sub-agents and memory upkeep included, into the user's turn.
 * - Near the end of the credits (reserve) the model hears the balance and how
 *   far it goes, and keeps working in small steps. It is never told to refuse.
 * - The last credits: a run on billed credits whose balance (the host's last
 *   read, less what was billed since) covers little more than a close-out
 *   finishes or undoes the change in progress and writes its closing message
 *   while it still can. The model words it, with no line from the app; it may
 *   work a couple more calls first, so a change is never left half made.
 * - Context: a ceiling by who pays, checked before each request through pi's
 *   own compaction threshold; one costly request summarizes before the next;
 *   a summary too big for the model runs on one whose window fits.
 * - After a refusal for size: the fit ladder (fitStep) decides compact, move
 *   or card; the loops carry it out.
 */
import {
  compact,
  estimateTokens,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import type {
  ModelRegistry,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";

import { onBilledCredits } from "../abacus-credits.js";
import { hostAccountPlan } from "../account-plan.js";
import { asleepBetween } from "../connectivity.js";
import {
  hostCreditBalance,
  lowCreditBase,
  refreshCreditBalanceIfStale,
} from "../credit-balance.js";
import { creditWallActive } from "../credit-wall.js";
import type { OpenLlmRouter } from "../openllm-router.js";
import { listModels, resolveModel } from "../providers.js";
import {
  CONTEXT_CAP_FLOOR,
  COSTLY_REQUEST_SHARE,
  contextCap,
  lastCredits,
  MEMORY_CREDITS,
  reserveStarts,
  runsLong,
  SPEND_LIMITS,
  type SpendKind,
  type SpendLane,
  statedTokenLimit,
  turnBudget,
  turnGuarded,
  turnsBucket,
  turnsLeft,
  unaskedCredits,
} from "../spend-policy.js";
import { countScale, messageTokens, textTokens } from "../text-tokens.js";

/** How far short of the call cap each warning lands. */
const WRAP_UP_MARGIN = 100;
const FINAL_MARGIN = 50;
/**
 * Calls a closing run may spend still trying to work once it was told to
 * stop, before it is stopped. Handing over and the closing message are what
 * it was told to do, so they never count.
 */
const CLOSE_OUT_IGNORED = 2;
/** Calls a close-out gets in all, handing over included: a run that never closes still ends. */
const CLOSE_OUT_CALLS = 6;
const CLOSE_OUT_TYPE = "abacusai-bot-close-out";
const PRESENT_TOOL = "present_deliverable";
/**
 * What a closing run may still call: handing over what exists, never new work.
 * The buttons under the closing message (suggest_tasks) are part of it: they
 * do no work, and refused they counted as ignoring the stop, so a run that had
 * written its closing message was stopped as failed and lost its buttons.
 */
const HANDOVER_TOOLS = [PRESENT_TOOL, "send_media", "suggest_tasks"];

/** Why the governor stopped the current run, or null. Cleared as the next run starts. */
let stoppedBecause: string | null = null;

/** The loops read this to say why a run ended rather than blaming the provider. */
export const spendStopReason = (): string | null => stoppedBecause;

/** The limit a close-out names to the user: which one, and its size. */
export type SpendLimitHit =
  | { cause: "calls"; amount: number }
  | { cause: "time"; amount: number }
  | { cause: "budget"; amount: number };

/** The close-out the model words itself as the credits run out: see the header. */
type CreditCloseOut = "last-credits";

/** Calls after the last-credits instruction that may still finish or undo the change in progress. */
const LAST_CREDITS_GRACE = 2;

/** Billed calls the last-credits estimate reads: the recent ones, as the history now costs. */
const RECENT_CALLS = 10;

/** A run closing out on a limit, and how it answers the instruction to stop. */
interface CloseOut {
  /** The limit the app names to the user, or the credit close-out the model words. */
  hit: SpendLimitHit | CreditCloseOut;
  reported?: boolean;
  /** What the user reads if the run has to be stopped. */
  stopped: string;
  /** Calls after the instruction that may still work; see LAST_CREDITS_GRACE. */
  grace: number;
  /**
   * The instruction reached the model. The call the limit was met on was
   * already on its way without it (pi takes steering before turn_start), so
   * only the calls after this one are its answer.
   */
  heard: boolean;
  /** Calls since the close-out began. */
  calls: number;
  /** Calls after `heard` that still tried to work, and the last one counted. */
  ignored: number;
  ignoredAt: number | null;
}

/** The slice of a pi model the governor reads. */
export interface GovernedModel {
  provider: string;
  id: string;
  contextWindow?: number;
}

/** A model the summary can run on instead, and the stream that reaches it (metered like any request). */
export interface Summarizer {
  model: GovernedModel;
  streamFn: (model: never, context: never, options?: never) => unknown;
}

export interface SpendGovernorOptions {
  /** Who is waiting on the work; see SpendKind. */
  kind: SpendKind;
  /** Who pays for a request on this model. */
  laneOf: (model: GovernedModel | undefined) => SpendLane;
  /** Reserve began: the chat shows how much is left (credit-thresholds' notice). */
  onCreditsLow?: (left: number) => void;
  /** Reserve ended (an upgrade, a top-up, a new month): the chat takes its notice back. */
  onCreditsRestored?: () => void;
  /** A close-out began: the chat shows which limit, in one line. */
  onCloseOut?: (hit: SpendLimitHit) => void;
  /** The user's turn billed another request: what it has billed so far. */
  onTurnCredits?: (credits: number) => void;
  onCreditClosing?: (outcome: "done" | "half" | "undone") => void;
  /** The history was summarized. */
  onCompacted?: () => void;
  /**
   * A request billed past COSTLY_REQUEST_SHARE of the plan in a chat that
   * runs long (runsLong), which is not summarized for it: the chat may
   * say so. Once per user turn.
   */
  onCostlyRequest?: (request: {
    tokens: number;
    credits: number;
    planCredits: number;
  }) => void;
  /** The user's next turn after the summary ended: the chat takes the line back. */
  onCompactedSeen?: () => void;
  /** A model whose window holds `tokens`, for a summary the current one cannot hold, paid as `lane` pays. */
  summarizer?: (
    tokens: number,
    lane: SpendLane,
    current: GovernedModel | undefined,
    preferCurrent?: boolean
  ) => Promise<Summarizer | null>;
}

/** After a refusal for size: what the loop does next. */
export type FitStep =
  | { kind: "compact" }
  | { kind: "move"; need: number; oneTurnFits: boolean };

/** What the fit ladder needs from a loop to carry its steps out. */
export interface FitHost {
  session: {
    model: GovernedModel | undefined;
    messages: readonly unknown[];
    systemPrompt: string;
    agent: { state: { tools?: readonly unknown[] } };
    compact(): Promise<unknown>;
    sendCustomMessage(
      message: { customType: string; content: string; display: boolean },
      options: { triggerTurn: boolean }
    ): Promise<void>;
  };
  /** The loop's hidden "go on" after a summary. */
  continuation: { customType: string; content: string };
  interrupted(): boolean;
  finishTurn(): void;
  /**
   * Compaction cannot get the turn under this model's limit: move to a model
   * that holds `need` (the pool's next, or RouteLLM), else end on the card.
   */
  beyondCompaction(need: { need: number; oneTurnFits: boolean }): void;
}

const modelKey = (model: GovernedModel | undefined): string =>
  model == null ? "" : `${model.provider}/${model.id}`;

const isTool = (name: string, tool: string): boolean =>
  name === tool || name.endsWith(`_${tool}`);
const isHandoverTool = (name: string): boolean =>
  HANDOVER_TOOLS.some((tool) => isTool(name, tool));

const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const callCap = (kind: SpendKind): number => {
  const raw = Number(process.env.ABACUSAI_BOT_TURN_CAP);
  return Math.floor(
    Number.isFinite(raw) && raw > 0 ? raw : (SPEND_LIMITS[kind].calls ?? 250)
  );
};

const timeCapMs = (kind: SpendKind): number => {
  const raw = Number(process.env.ABACUSAI_BOT_RUN_CAP_MS);
  return Number.isFinite(raw) && raw > 0
    ? raw
    : (SPEND_LIMITS[kind].timeMs ?? 60 * 60_000);
};

const closeOutPrompt = (why: string): string =>
  `${why} Stop working now: no more building, fixing or exploring, those tool calls will be refused. ` +
  `If you made files the user has not been handed yet, hand them over first with ${PRESENT_TOOL}, ` +
  `unfinished or not. Then write your closing message to the user, in their language: what is done ` +
  `and where it is, what is left, and that they can send a message to carry on from here.`;

const closeOutReason = (hit: SpendLimitHit): string => {
  switch (hit.cause) {
    case "calls":
      return `This run has reached its limit of ${hit.amount} model calls.`;
    case "time":
      return `This run has been working for ${hit.amount} minutes, its limit.`;
    case "budget":
      return `This run has used ${hit.amount} credits, its budget for one run.`;
  }
};

/** What the user reads when a run that hit a limit did not close out. */
const stoppedMessage = (hit: SpendLimitHit | CreditCloseOut): string => {
  if (hit === "last-credits")
    return (
      `The credits are almost used up, so this run was stopped before it wrote its closing message. ` +
      `Whatever it built is still in the workspace; a file it was changing may be half edited.`
    );
  switch (hit.cause) {
    case "calls":
      return (
        `This run made ${hit.amount} model calls without finishing, so it was probably going in circles, and ` +
        `was stopped. Whatever it built is still in the workspace. To get it back on track, send a message ` +
        `that narrows the task: say exactly what you want next, or ask it to present what it has so far.`
      );
    case "time":
      return (
        `This run worked for ${hit.amount} minutes without finishing and was stopped. Whatever it built is ` +
        `still in the workspace. Send a message to carry on from here, or ask it to present what it has.`
      );
    case "budget":
      return (
        `This run used ${hit.amount} credits, its budget for one run, without finishing and was stopped. ` +
        `Whatever it built is still in the workspace. Send a message to carry on from here, or ask it to present what it has.`
      );
  }
};

const wrapUpPrompt = (turns: number, cap: number): string =>
  `Budget check: this run has made ${turns} of ${cap} model calls and has been going a long time. ` +
  `Wrap up now. First present whatever deliverables exist so far with present_deliverable, even if ` +
  `unfinished. Then look at what you have been doing: if the last several steps repeat an approach ` +
  `that is not working, stop, state what you learned, and change approach or ask the user. Do not ` +
  `start new explorations.`;

const finalPrompt = (turns: number, cap: number): string =>
  `Final warning: ${turns} of ${cap} model calls used. The run is stopped at ${cap}, mid-step, with ` +
  `no chance to finish. Present what exists now with present_deliverable, then write your closing ` +
  `message: what is done, where it is, and what is left. No more building, fixing or exploring.`;

// Local estimate from the final handoff, never a claim about the files.
// Explicit rollback takes precedence. Ambiguous progress stays partial.
function closingOutcome(text: string): "done" | "half" | "undone" {
  if (
    /(?<!\p{L})(reverted|rolled back|undid|undone|nothing (?:was )?changed|no changes (?:were )?made|reverti|desfiz|geri aldım|deshice|rückgängig gemacht|annulé|ripristinato|dibatalkan)(?!\p{L})|已回滚|已還原|元に戻しました|되돌렸/iu.test(
      text
    )
  )
    return "undone";
  // "Nothing left to do" and "no remaining work" close a finished job.
  const open = text.replace(
    /\b(?:nothing|no)\s+(?:(?:is|was|more|else)\s+)*(?:left|remaining|pending)(?:\s+(?:work|to do))?\b/gi,
    " "
  );
  if (
    /\b(half|partial\w*|unfinished|incomplete|not (?:yet )?(?:done|finished|started|complete)|remaining work|still need|left to do|not ready|pending|not yet|couldn.t finish|pendente|incomplet\w*|yarım|falta|noch offen|reste à|belum)\b|未完成|途中|미완/i.test(
      open
    )
  )
    return "half";
  return /(?<!\p{L})(done|completed?|finished|delivered|ready|implemented|concluído|pronto|tamamlandı|listo|terminado|fertig|terminé|finito|selesai|klaar|gotowe)(?!\p{L})|完成|完了|완료/iu.test(
    text
  )
    ? "done"
    : "half";
}

/**
 * The last credits: what is left covers about one close-out. Finishing or
 * undoing the change in progress comes before the closing message, so the
 * user's project is never left half edited when the credits run out.
 */
const lastCreditsPrompt = (left: number): string =>
  `Credit note: the user's Abacus.AI account is almost out of credits (about ${left} left, enough ` +
  `for only a few more steps). Start nothing new. If you are in the middle of a change, either ` +
  `finish just that change or undo it, so the user's project builds and runs as it did before; ` +
  `never leave it half edited. Hand over any files the user has not been given with ` +
  `${PRESENT_TOOL}. Then write your closing message, short, in the user's language: what is done ` +
  `and where it is, what is half done or not started, and how to undo any change that is not ` +
  `finished.`;

/**
 * The reserve fact. It states the balance and how far it goes, and asks for
 * small steps with each deliverable handed over as it exists. It never says
 * to refuse or stop: models read "do not start new work" as "decline".
 */
export const reservePrompt = (left: number, turns: number | null): string =>
  `Credit note: the user's Abacus.AI account has ${left} credits left` +
  (turns != null
    ? `, about ${turns} ${turns === 1 ? "turn" : "turns"} at this chat's current rate. `
    : ". ") +
  `Do what the user asks, in small steps, and hand over each deliverable with ${PRESENT_TOOL} as soon ` +
  `as it exists, so nothing is lost if the credits run out. Keep the user's project building and ` +
  `working between steps. If the request clearly needs more than ` +
  `${left} credits, say so first, in the user's language, and offer the smallest version that fits.`;

/** The reserve note's own message type, and the one that ends it. */
const RESERVE_TYPE = "abacusai-bot-credits-reserve";
const RESERVE_ENDED_TYPE = "abacusai-bot-credits-reserve-ended";

/**
 * The note that ends a reserve: the balance rose (a new plan, a top-up, a new
 * month). Without it the model keeps the old balance from its history and
 * tells a paying user their credits will not stretch.
 */
export const reserveEndedPrompt = (left: number): string =>
  `Credit note update: the user's Abacus.AI account now has ${left} credits. The earlier credit ` +
  `note no longer applies: do the work at the scope the request needs, and do not raise credits ` +
  `as a limit again unless a new credit note says so.`;

/**
 * Whether the chat's history ends on a reserve note no later note ended: a
 * note from an earlier run of the app stays in the history the model reads.
 */
export const reserveNoteStands = (
  entries: ReadonlyArray<{ type?: unknown; customType?: unknown }>
): boolean => {
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.type !== "custom_message") continue;
    if (entry.customType === RESERVE_ENDED_TYPE) return false;
    if (entry.customType === RESERVE_TYPE) return true;
  }
  return false;
};

/*
 * The lines the chat shows. The app shows its own translation, keyed by the
 * action; the English is for a client that does not know it.
 */
export const CREDITS_LOW_ACTION = "credits-low";
export const creditsLowNotice = (left: number): string =>
  `${left} credits left. The agent keeps going and hands over each piece as it's ready.`;

export const SPEND_LIMIT_ACTION = "spend-limit";
export const spendLimitNotice = (hit: SpendLimitHit): string => {
  switch (hit.cause) {
    case "budget":
      return `This task has used ${hit.amount} credits, its budget for one run, so it's wrapping up. Send a message to keep going.`;
    case "calls":
      return `This task reached its limit of ${hit.amount} steps, so it's wrapping up. Send a message to keep going.`;
    case "time":
      return `This task has worked for ${hit.amount} minutes, its limit, so it's wrapping up. Send a message to keep going.`;
  }
};

/**
 * What a send must leave under the ceiling for the reply: a tenth of it, at
 * most 16k tokens. Less, and the history is summarized first.
 */
export const replyRoom = (cap: number): number =>
  Math.min(Math.floor(cap * 0.1), 16_000);

export const COMPACTED_ACTION = "compacted";
export const COMPACTED_NOTICE =
  "Summarized older messages to keep this chat fast and cheap.";

/** A model that spends Abacus credits: the platform marks the ones that bill nothing. */
export const billedAbacus = (model: unknown): boolean => {
  const choice = model as { provider?: string; free?: boolean } | undefined;
  return choice?.provider === "abacus" && choice.free !== true;
};

/** A model nobody pays for: on this computer, or marked free by its provider. */
export const paysNothing = (model: unknown): boolean => {
  const choice = model as { provider?: string; free?: boolean } | undefined;
  return choice?.provider === "local" || choice?.free === true;
};

/** Who pays for a request on `model`; `routed` while the free pool picks it. */
export const laneOfModel = (
  model: GovernedModel | undefined,
  routed: boolean
): SpendLane => {
  if (model == null) return "own-key";
  if (model.provider === "local") return "local";
  if (model.provider === "abacus")
    return billedAbacus(model) ? "abacus-billed" : "abacus-free";
  return routed ? "pool" : "own-key";
};

type SummaryChoice = {
  id: string;
  provider: string;
  free: boolean;
  inputCost: number;
  contextWindow: number;
};

/** The model a too-big summary runs on, by who pays; see summarizerFrom. */
export const summaryModelFor = <T extends SummaryChoice>(
  choices: readonly T[],
  {
    tokens,
    lane,
    current,
    freeProviders,
    credits,
  }: {
    tokens: number;
    lane: SpendLane;
    current: GovernedModel | undefined;
    freeProviders: readonly string[];
    credits: boolean;
  }
): T | undefined => {
  const fits = choices.filter((model) => model.contextWindow * 0.8 > tokens);
  const free = new Set(freeProviders);
  const allowed =
    lane === "own-key" || lane === "local"
      ? fits.filter((model) => model.provider === current?.provider)
      : lane === "pool"
        ? fits.filter(
            (model) =>
              model.free ||
              (free.has(model.provider) && model.provider !== "abacus")
          )
        : lane === "abacus-free" || !credits
          ? fits.filter((model) => model.provider === "abacus" && model.free)
          : fits.filter((model) => model.provider === "abacus");
  return [...allowed].sort(
    (a, b) =>
      Number(b.free) - Number(a.free) ||
      a.inputCost - b.inputCost ||
      a.contextWindow - b.contextWindow
  )[0];
};

/**
 * A model whose window holds a summary of `tokens`, paid for by whoever pays
 * for the chat, never more than it has to cost:
 * - own key or a local model: the same provider's models only (the user's own
 *   key), never Abacus credits behind their back;
 * - the free lane: free models only;
 * - Abacus: a free Abacus model first, else the cheapest that fits, never the
 *   priciest by window. Its requests go through the runtime, metered like any.
 * With `preferCurrent`, the running model itself when it holds `tokens`: the
 * rule a compaction follows, for a summary that is not one (a hand-off).
 * Null leaves the summary on the running model.
 */
export const summarizerFrom =
  (
    registry: () => ModelRegistry | undefined,
    runtime: () => ModelRuntime | undefined,
    router: () => OpenLlmRouter,
    maxOutputTokens: number
  ) =>
  async (
    tokens: number,
    lane: SpendLane,
    current: GovernedModel | undefined,
    preferCurrent = false
  ): Promise<Summarizer | null> => {
    const models = registry();
    const run = runtime();
    if (models == null || run == null) return null;
    const own =
      preferCurrent &&
      current != null &&
      (current.contextWindow ?? 0) * 0.8 > tokens
        ? listModels(models).find(
            (model) => model.id === `${current.provider}/${current.id}`
          )
        : undefined;
    const choice =
      own ??
      summaryModelFor(listModels(models), {
        tokens,
        lane,
        current,
        freeProviders: router().freeLaneProviders(models),
        credits:
          !creditWallActive() && (hostCreditBalance()?.remaining ?? 1) > 0,
      });
    if (choice == null) return null;
    const resolved = resolveModel(run, choice.id, maxOutputTokens);
    if (resolved.model == null) return null;
    return {
      model: resolved.model,
      streamFn: ((model, context, options) =>
        run.streamSimple(
          model as never,
          context as never,
          options as never
        )) as Summarizer["streamFn"],
    };
  };

/** Models a fit card may name: billed Abacus ones only while credits are left. */
export const fitChoices = (registry: ModelRegistry) => {
  const out = creditWallActive() || hostCreditBalance()?.remaining === 0;
  return listModels(registry).filter(
    (choice) => !out || choice.provider !== "abacus" || choice.free
  );
};

/** What a summary never shrinks: the system prompt and the tools a request carries. */
export interface GovernedSession {
  model: GovernedModel | undefined;
  systemPrompt: string;
  messages: readonly unknown[];
  agent: { state: { tools?: readonly unknown[] } };
}

/** The settings slice pi's compaction threshold reads; see governContext. */
interface CompactionHolder {
  getCompactionSettings: () => {
    enabled: boolean;
    reserveTokens: number;
    keepRecentTokens: number;
  };
}

export class SpendGovernor {
  private readonly options: SpendGovernorOptions;
  /** The kind now running: the base kind, or memory upkeep / an unasked follow-up. */
  private kind: SpendKind;
  private turns = 0;
  private turnStartedAt = Date.now();
  private closeOut: CloseOut | null = null;
  /** Abacus credits billed in the user's turn so far, and in this pi run. */
  private turnCredits = 0;
  /** Billed turns this session, for the reserve's "turns left". */
  private readonly turnCosts: number[] = [];
  /** A guarded turn's credit budget, and the turn's credits when it was set. */
  private budget: { from: number; credits: number } | null = null;
  /**
   * Every billed call since the balance was last read, and when: the balance
   * the host read, less these, is what is left now. Also the recent calls'
   * cost the last-credits estimate reads.
   */
  private billed: Array<{ at: number; credits: number }> = [];
  /** A follow-up nobody asked for: its call and credit allowance, and what it used. */
  private unasked: {
    calls: number;
    used: number;
    credits: number;
    creditsAt: number;
    reached: boolean;
  } | null = null;
  private inReserve = false;
  /** Whether this run has looked for a reserve note an earlier run left. */
  private historyChecked = false;
  private reserveBucket = -2;
  /** Provider-stated limits, per model, for this session. */
  private readonly learned = new Map<string, number>();
  /**
   * The last request's size (requestTokens), the reply it was counted on and
   * how long the history was then: what `chatSize` starts from.
   */
  private lastRequest: {
    tokens: number;
    reply: unknown;
    length: number;
  } | null = null;
  /**
   * The history a send's summary left, in the governor's own count: the
   * next one frees only what came after it. For that conversation and
   * model only; pi's own summary in between (a threshold or overflow one,
   * of a size not known here) clears it.
   */
  private afterSummary: {
    session: object;
    model: string;
    tokens: number;
  } | null = null;
  /** One request billed past the costly share: summarize before the next. */
  private compactSoon = false;
  /** This turn's cost trigger (a summary, or onCostlyRequest) is spent: one per user turn. */
  private costCompactedThisTurn = false;
  /**
   * The session's own billed requests (context tokens, credits): whether the
   * price follows the context at all. A flat price gains nothing from a summary.
   */
  private readonly priced: Array<{ tokens: number; credits: number }> = [];
  /** Memory upkeep's credits this turn: counted in the turn, not in its typical cost. */
  private memoryCredits = 0;
  /** A summary was made and the chat has not said so yet. */
  private compactedUntold = false;
  /** The chat's summary line: said this turn, or kept through the user's next one. */
  private compactedLine: "none" | "said" | "next" = "none";
  /** The fit ladder is compacting after a refusal: not news to the user. */
  private recovering = false;
  /** This turn's recovery compaction is spent. */
  private recoveryCompacted = false;
  /** What the last refusal for size needs from a model; null when none this turn. */
  private need: { need: number; oneTurnFits: boolean } | null = null;
  private model: GovernedModel | undefined;
  /** The governed session and pi's compaction settings, once governContext ran. */
  private governed: {
    session: () => GovernedSession | undefined;
    settings: () => { keepRecentTokens: number };
  } | null = null;
  private readonly unsubscribe: () => void;

  constructor(options: SpendGovernorOptions) {
    this.options = options;
    this.kind = options.kind;
    this.unsubscribe = onBilledCredits((credits) => this.meter(credits));
  }

  /** Stop metering: the session is gone. */
  dispose(): void {
    this.unsubscribe();
  }

  /**
   * A summary was made (the loop's `compaction_end` with a result). Not pi's
   * `session_compact`: the summary anchor rewrites the entry pi looks it up by,
   * so that event never fires here.
   */
  noteCompacted(reason?: string): void {
    if (this.compactSoon) this.costCompactedThisTurn = true;
    this.compactSoon = false;
    if (reason !== "manual") this.afterSummary = null;
    this.lastRequest = null;
    this.recoveryCompacted = true;
    // Only a summary the ceiling chose is said, as the next request starts (a
    // preflight one has no run yet). Recovery from a refusal stays housekeeping.
    if (!this.recovering && reason !== "overflow") this.compactedUntold = true;
  }

  /** Whether the run is closing out: other nudges hold their tongue. */
  closing(): boolean {
    return this.closeOut != null;
  }

  /** Billed credits so far in the user's turn. */
  creditsThisTurn(): number {
    return this.turnCredits;
  }

  /** A follow-up nobody asked for starts: its own, tighter limits. */
  beginUnasked(calls: number): void {
    this.unasked = {
      calls,
      used: 0,
      credits: unaskedCredits(this.turnCredits),
      creditsAt: this.turnCredits,
      reached: false,
    };
  }

  /** The follow-up ended; true when it was stopped at its limit. */
  endUnasked(): boolean {
    const reached = this.unasked?.reached === true;
    this.unasked = null;
    return reached;
  }

  /** Hidden memory upkeep runs under its own kind; false when it should be skipped. */
  beginMemory(): boolean {
    if (this.inReserve) return false;
    this.kind = "memory";
    this.memoryStart = { at: Date.now(), credits: this.turnCredits };
    return true;
  }

  endMemory(): void {
    this.kind = this.options.kind;
    this.memoryStart = null;
    // A close-out the upkeep met is its own; the user's next turn starts clean.
    this.closeOut = null;
  }

  /** Where the current memory upkeep started, for its own limits. */
  private memoryStart: { at: number; credits: number } | null = null;

  private lane(): SpendLane {
    return this.options.laneOf(this.model);
  }

  /**
   * The model a hand-off summary of `tokens` runs on, as a compaction picks
   * it: the chat's own model when the history fits it (a chat offered a top
   * model runs on a low-cost one), else the one a too-big compaction would
   * use, paid for as this chat is. Null leaves it unwritten.
   */
  handoffSummarizer(
    tokens: number,
    current: GovernedModel | undefined
  ): Promise<Summarizer | null> {
    this.model = current ?? this.model;
    return (
      this.options.summarizer?.(tokens, this.lane(), this.model, true) ??
      Promise.resolve(null)
    );
  }

  private planCredits(): number | null {
    const balance = hostCreditBalance();
    return balance == null ? null : lowCreditBase(balance);
  }

  /** The user pays for their plan, and the arms that may keep its chat short anyway. */
  private payer(): { paid: boolean; experiments: Record<string, string> } {
    return {
      paid: hostCreditBalance()?.paid === true,
      experiments: hostAccountPlan().experiments,
    };
  }

  /** One Abacus request ended, with what it billed. */
  private meter(credits: number): void {
    this.turnCredits += credits;
    if (this.kind === "memory") this.memoryCredits += credits;
    else this.options.onTurnCredits?.(this.turnCredits);
    const readAt = hostCreditBalance()?.at ?? Number.NEGATIVE_INFINITY;
    // Calls the balance already counts are of no more use, past the recent few.
    this.billed = this.billed.filter(
      (call, index, all) =>
        call.at > readAt || index >= all.length - RECENT_CALLS
    );
    this.billed.push({ at: Date.now(), credits });
  }

  /** The balance the host last read, less what was billed since. */
  private creditsLeft(balance: { remaining: number; at: number }): number {
    const since = this.billed
      .filter((call) => call.at > balance.at)
      .reduce((sum, call) => sum + call.credits, 0);
    return Math.max(0, Math.floor(balance.remaining - since));
  }

  /**
   * The last credits' instruction, when what is left covers no more than a
   * close-out: any run on billed credits but memory upkeep (skipped in
   * reserve already). Null otherwise.
   */
  private lastCreditsNote(): string | null {
    if (this.kind === "memory" || this.lane() !== "abacus-billed") return null;
    const balance = hostCreditBalance();
    if (balance == null) return null;
    const left = this.creditsLeft(balance);
    const recent = this.billed.slice(-RECENT_CALLS).map((call) => call.credits);
    return lastCredits(left, recent) ? lastCreditsPrompt(left) : null;
  }

  /**
   * One of this session's own requests ended (not a sub-agent's, not memory
   * upkeep's): the cost trigger reads it. It fires once per turn, and only
   * once the session has seen its price follow the context it sends.
   */
  private noteOwnRequest(tokens: number, credits: number): void {
    if (tokens <= 0) return;
    this.priced.push({ tokens, credits });
    if (this.priced.length > 8) this.priced.shift();
    const plan = this.planCredits();
    if (
      plan == null ||
      this.costCompactedThisTurn ||
      credits <= plan * COSTLY_REQUEST_SHARE ||
      !this.priceFollowsContext()
    )
      return;
    const payer = this.payer();
    if (
      runsLong(this.kind, this.model?.id ?? "", payer.paid, payer.experiments)
    ) {
      this.costCompactedThisTurn = true;
      this.options.onCostlyRequest?.({ tokens, credits, planCredits: plan });
      return;
    }
    this.compactSoon = true;
  }

  /** Two requests of clearly different size whose prices moved with it. */
  private priceFollowsContext(): boolean {
    const sorted = [...this.priced].sort((a, b) => a.tokens - b.tokens);
    const small = sorted[0];
    const large = sorted.at(-1);
    if (small == null || large == null || small.credits <= 0) return false;
    const grew = large.tokens / small.tokens;
    if (grew < 1.25) return false;
    return large.credits / small.credits >= 1 + (grew - 1) * 0.5;
  }

  /**
   * The context ceiling for the model now running: the policy's cap by who
   * pays, a provider-stated limit, and, after a costly request, the history
   * summarized before the next one. `current`: the chat's model now, which
   * wins over the last one a turn ran on (a switch since).
   */
  contextCapFor(window: number, current?: GovernedModel): number {
    const model = current ?? this.model;
    const kept = this.keptTokens();
    const cap = contextCap({
      window,
      lane: this.options.laneOf(model),
      kind: this.options.kind,
      learned: this.learned.get(modelKey(model)) ?? null,
      kept,
      modelId: model?.id ?? "",
      ...this.payer(),
    });
    const last = this.lastRequest?.tokens ?? 0;
    if (!this.compactSoon || last <= 0) return cap;
    return Math.min(
      cap,
      Math.max(kept + CONTEXT_CAP_FLOOR, Math.floor(last / 2))
    );
  }

  /**
   * Where a send summarizes the chat first: the ceiling less the reply's
   * room. The ring's 100%.
   */
  summaryPoint(window: number, current?: GovernedModel): number {
    const cap = this.contextCapFor(window, current);
    return cap - replyRoom(cap);
  }

  /**
   * Tokens a summary leaves: the system prompt and the tools, which it never
   * shrinks, and the recent turns pi keeps, in the provider's own count. 0
   * before governContext ran.
   */
  private keptTokens(): number {
    if (this.governed == null) return 0;
    const session = this.governed.session();
    const estimated =
      (session == null ? 0 : fixedTokens(session)) +
      this.governed.settings().keepRecentTokens;
    return Math.round(estimated * (session == null ? 1 : tokenScale(session)));
  }

  /**
   * pi compacts before a request whose estimated size passes its threshold
   * (window minus reserveTokens), and after a run on the real usage. Setting
   * the reserve from the governor's cap makes that the pre-flight check for
   * every chat, by who pays. Read at call time: the model changes mid-session.
   */
  governContext(
    manager: CompactionHolder,
    current: () => GovernedSession | undefined
  ): void {
    const configured = manager.getCompactionSettings.bind(manager);
    this.governed = { session: current, settings: configured };
    manager.getCompactionSettings = () => {
      const settings = configured();
      const model = current()?.model;
      this.model = model ?? this.model;
      const window = model?.contextWindow;
      if (window == null || window <= 0) return settings;
      return {
        ...settings,
        reserveTokens: Math.max(
          settings.reserveTokens,
          window - this.contextCapFor(window)
        ),
      };
    };
  }

  /**
   * How big the chat is now, as its next request would carry it: the last
   * request's size (the provider's own count) and an estimate of what came
   * after it. With no usable count (none yet, a summary since, a count
   * smaller than the prompt and tools alone), the whole is estimated.
   */
  /**
   * A request's reply arrived: its size is where `chatSize` starts. The same
   * reply noted twice (each listener of the same event) counts once.
   */
  noteRequest(reply: unknown, messages: readonly unknown[]): void {
    if (this.lastRequest?.reply === reply) return;
    const tokens = requestTokens(reply, messages);
    if (tokens <= 0) return;
    const at = messages.lastIndexOf(reply);
    this.lastRequest = {
      tokens,
      reply,
      length: at === -1 ? messages.length : at,
    };
  }

  chatSize(session: {
    messages: readonly unknown[];
    systemPrompt?: string;
    agent?: { state: { tools?: readonly unknown[] } };
  }): number {
    const fixed =
      session.systemPrompt != null && session.agent != null
        ? fixedTokens({
            systemPrompt: session.systemPrompt,
            agent: session.agent,
          })
        : 0;
    const messages = session.messages;
    const last = this.lastRequest;
    // The reply, or where it goes when it is not in the history yet; a
    // shorter history than then is another conversation (a reset).
    const found = last == null ? -1 : messages.lastIndexOf(last.reply);
    const at =
      found !== -1
        ? found
        : last != null && messages.length >= last.length
          ? last.length
          : -1;
    if (last == null || at === -1 || last.tokens <= fixed)
      return fixed + historyTokens(messages);
    return last.tokens + historyTokens(messages.slice(at));
  }

  /**
   * Before a run's first request, which pi's own pre-turn check does not
   * see: the history plus the new message over the ceiling is summarized
   * before it goes out.
   */
  async preflight(
    session: {
      model: GovernedModel | undefined;
      messages: readonly unknown[];
      compact(): Promise<unknown>;
      systemPrompt?: string;
      agent?: { state: { tools?: readonly unknown[] } };
    },
    text: string
  ): Promise<"stopped" | void> {
    const window = session.model?.contextWindow;
    if (window == null || window <= 0 || session.messages.length === 0) return;
    this.model = session.model;
    const outgoing = this.chatSize(session) + textTokens(text);
    // Under the ceiling is not enough: a chat at 159k of 160k sends a short
    // message and has no room left to answer, summary after summary.
    const cap = this.contextCapFor(window);
    if (outgoing <= cap - replyRoom(cap)) return;
    // Under the ceiling, a summary that cannot free the reply's room (what it
    // keeps is most of the chat: a small window) only costs a call.
    if (outgoing <= cap && outgoing - this.keptTokens() < replyRoom(cap))
      return;
    // Nor one that frees less than that since the last: what a summary
    // keeps can sit above this point (Hindi or Chinese turns, counted by
    // their script, are larger than pi's kept share suggests).
    // A history pi summarized since is smaller still: that is the floor.
    const history = historyTokens(session.messages);
    const key = modelKey(session.model);
    if (
      this.afterSummary?.model !== key ||
      this.afterSummary.session !== session
    )
      this.afterSummary = null;
    else this.afterSummary.tokens = Math.min(this.afterSummary.tokens, history);
    if (
      this.afterSummary != null &&
      history + textTokens(text) - this.afterSummary.tokens < replyRoom(cap)
    )
      return;
    try {
      await session.compact();
      this.afterSummary = {
        session,
        model: key,
        tokens: historyTokens(session.messages),
      };
    } catch (error) {
      // Stop during the summary ends the turn; nothing old enough to
      // summarize lets the request go, and a refusal climbs the fit ladder.
      if (/cancel|abort/i.test(String(error))) return "stopped";
      console.warn(
        `[spend-governor] the summary before sending failed (${outgoing} tokens, ceiling ${cap}): ${String(error)}`
      );
    }
  }

  /**
   * After a refusal for size. The limit it states is kept for this model. One
   * compaction per turn, when one turn fits the limit at all; otherwise a move
   * to a model that fits. `oneTurn` is the system prompt, tools and last message.
   */
  fitStep(
    failure: string,
    model: GovernedModel | undefined,
    oneTurn: number,
    history: number
  ): FitStep {
    const stated = statedTokenLimit(failure);
    if (stated != null) this.learned.set(modelKey(model), stated);
    const window = model?.contextWindow ?? 0;
    const limit =
      this.learned.get(modelKey(model)) ??
      (window > 0 ? Math.floor(window * 0.8) : Number.POSITIVE_INFINITY);
    const oneTurnFits = oneTurn < limit;
    if (oneTurnFits && !this.recoveryCompacted) {
      this.recoveryCompacted = true;
      return { kind: "compact" };
    }
    this.need = {
      need: oneTurnFits ? Math.min(history, limit) : oneTurn,
      oneTurnFits,
    };
    return { kind: "move", ...this.need };
  }

  /** Whether `choice` holds what the last refusal for size needs (else the whole history). */
  holdsNeed(
    choice: { contextWindow: number } | null | undefined,
    messages: readonly unknown[]
  ): boolean {
    const need = this.need?.need ?? historyTokens(messages);
    return choice != null && choice.contextWindow * 0.8 >= need;
  }

  /**
   * The card's way on after a refusal for size: whether one turn fits the
   * limit at all, and the roomiest other model that holds the chat, by name.
   */
  fitCard(
    choices: ReadonlyArray<{
      id: string;
      label: string;
      contextWindow: number;
    }>,
    current: GovernedModel | undefined,
    messages: readonly unknown[]
  ): { oneTurnFits: boolean; model?: { model: string; label: string } } {
    const currentId = modelKey(current);
    const roomy = choices
      .filter(
        (choice) => choice.id !== currentId && this.holdsNeed(choice, messages)
      )
      .sort((a, b) => b.contextWindow - a.contextWindow)[0];
    return {
      oneTurnFits: this.need?.oneTurnFits ?? true,
      ...(roomy != null && { model: { model: roomy.id, label: roomy.label } }),
    };
  }

  /**
   * The provider refused the request for its size: one step of the ladder,
   * carried out on the loop. Compact once (with a summarizer that fits, see
   * session_before_compact) and go on, or hand the move to the loop.
   */
  async recover(failure: string, host: FitHost): Promise<void> {
    const session = host.session;
    const step = this.fitStep(
      failure,
      session.model,
      oneTurnTokens(session),
      historyTokens(session.messages)
    );
    if (step.kind === "move") {
      host.beyondCompaction(step);
      return;
    }
    this.recovering = true;
    try {
      await session.compact();
    } catch {
      // Nothing older than the recency window to summarize.
      this.need = { need: historyTokens(session.messages), oneTurnFits: true };
      host.beyondCompaction(this.need);
      return;
    } finally {
      this.recovering = false;
    }
    // Stop can land during the (slow) summary; going on would make Stop not stop.
    if (host.interrupted()) {
      host.finishTurn();
      return;
    }
    await session.sendCustomMessage(
      { ...host.continuation, display: false },
      { triggerTurn: true }
    );
  }

  /** The limit this model stated this session, if any. */
  learnedLimit(model: GovernedModel | undefined): number | null {
    return this.learned.get(modelKey(model)) ?? null;
  }

  /** Begin the close-out for `hit`: hidden instruction, visible line. */
  private startCloseOut(pi: ExtensionAPI, hit: SpendLimitHit): void {
    this.beginCloseOut(pi, hit, closeOutPrompt(closeOutReason(hit)), 0);
    // Memory upkeep and a follow-up nobody asked for close out unseen, as before.
    if (this.kind !== "memory" && this.unasked == null)
      this.options.onCloseOut?.(hit);
  }

  /**
   * The hidden instruction. A credit close-out shows no line: the model's
   * own message says it, in the user's language.
   */
  private beginCloseOut(
    pi: ExtensionAPI,
    hit: SpendLimitHit | CreditCloseOut,
    content: string,
    grace: number
  ): void {
    this.closeOut = {
      hit,
      stopped: stoppedMessage(hit),
      grace,
      heard: false,
      calls: 0,
      ignored: 0,
      ignoredAt: null,
    };
    pi.sendMessage(
      { customType: CLOSE_OUT_TYPE, content, display: false },
      { deliverAs: "steer" }
    );
  }

  /**
   * The credit limit this turn has, if any: memory upkeep's, and a guarded
   * Basic chat's budget per turn (turnBudget, from what the balance held as
   * the turn began). Any other chat the user is in runs until it is done or
   * the credits run out (the credit wall), and a routine run finishes because
   * the user set it going.
   */
  private creditLimit(): SpendLimitHit | null {
    if (this.lane() !== "abacus-billed") return null;
    const balance = hostCreditBalance();
    if (balance == null) return null;
    if (this.kind === "memory")
      return this.turnCredits - (this.memoryStart?.credits ?? 0) >=
        MEMORY_CREDITS
        ? { cause: "budget", amount: MEMORY_CREDITS }
        : null;
    if (
      (this.kind !== "attended" && this.kind !== "phone") ||
      !turnGuarded(hostAccountPlan().experiments)
    )
      return null;
    // Set at the turn's first check, before its first call bills.
    this.budget ??= {
      from: this.turnCredits,
      credits: turnBudget(this.creditsLeft(balance)),
    };
    return this.turnCredits - this.budget.from >= this.budget.credits
      ? { cause: "budget", amount: this.budget.credits }
      : null;
  }

  /**
   * Reserve: attended chats on billed credits only. Telling a routine run
   * nobody watches to economize skips its job.
   */
  private reserve(
    pi: ExtensionAPI,
    history: () => ReadonlyArray<{ type?: unknown; customType?: unknown }>
  ): void {
    if (this.kind !== "attended" && this.kind !== "phone") return;
    if (process.env.ABACUSAI_BOT_NOBODY_PRESENT === "1") return;
    if (this.lane() !== "abacus-billed") return;
    const balance = hostCreditBalance();
    if (balance == null) return;
    // A note an earlier run left counts as this run's own reserve.
    if (!this.historyChecked) {
      this.historyChecked = true;
      if (reserveNoteStands(history())) this.inReserve = true;
    }
    const typical = median(this.turnCosts);
    const plan = lowCreditBase(balance);
    if (!reserveStarts(balance.remaining, plan, typical)) {
      if (this.inReserve) {
        pi.sendMessage(
          {
            customType: RESERVE_ENDED_TYPE,
            content: reserveEndedPrompt(Math.floor(balance.remaining)),
            display: false,
          },
          { deliverAs: "steer" }
        );
        this.options.onCreditsRestored?.();
      }
      this.inReserve = false;
      this.reserveBucket = -2;
      return;
    }
    const left = Math.max(0, Math.floor(balance.remaining));
    const turns = turnsLeft(left, typical);
    const bucket = turnsBucket(turns);
    const entering = !this.inReserve;
    this.inReserve = true;
    // Again only when the estimate changes bucket, so the cache moves rarely.
    if (!entering && bucket === this.reserveBucket) return;
    this.reserveBucket = bucket;
    pi.sendMessage(
      {
        customType: RESERVE_TYPE,
        content: reservePrompt(left, turns),
        display: false,
      },
      { deliverAs: "steer" }
    );
    // The free plan's reserve is the model's alone; a paid plan also sees the notice.
    if (entering && balance.paid === true) this.options.onCreditsLow?.(left);
  }

  /** The pi extension: limits, close-out, reserve and the summarizer that fits. */
  readonly extension = (pi: ExtensionAPI): void => {
    // A prompt sent while idle starts the user's turn; one sent mid-run joins it.
    pi.on("input", (event) => {
      if ((event as { streamingBehavior?: unknown }).streamingBehavior != null)
        return;
      if (this.compactedLine === "said") this.compactedLine = "next";
      const own = this.turnCredits - this.memoryCredits;
      if (own > 0) this.turnCosts.push(own);
      this.turnCredits = 0;
      this.memoryCredits = 0;
      this.budget = null;
      this.costCompactedThisTurn = false;
      this.turnStartedAt = Date.now();
      this.closeOut = null;
      this.recoveryCompacted = false;
      this.need = null;
    });

    pi.on("agent_start", () => {
      this.turns = 0;
      stoppedBecause = null;
    });

    // The line stays through the user's next turn, then goes.
    pi.on("agent_end", () => {
      if (this.compactedLine !== "next") return;
      this.compactedLine = "none";
      this.options.onCompactedSeen?.();
    });

    pi.on("message_end", (event) => {
      const message = event.message as {
        role?: string;
        customType?: string;
        stopReason?: string;
        content?: { type: string; text?: string }[];
        abacusCredits?: number;
        usage?: {
          input?: number;
          cacheRead?: number;
          cacheWrite?: number;
        };
      };
      if (
        message.role === "custom" &&
        message.customType === CLOSE_OUT_TYPE &&
        this.closeOut != null
      )
        this.closeOut.heard = true;
      // The close-out's line asks for a message to keep going. One that lands
      // mid-run (a steer, a contact's next message) is that answer: the limit
      // starts over from it, as it does for a message sent while idle.
      if (message.role === "user" && this.closeOut != null) {
        this.closeOut = null;
        this.turnStartedAt = Date.now();
        this.turns = 0;
        this.budget = null;
      }
      if (message.role !== "assistant" || message.stopReason === "error")
        return;
      const closing = this.closeOut;
      if (
        closing?.hit === "last-credits" &&
        closing.heard &&
        !closing.reported &&
        message.stopReason === "stop" &&
        Array.isArray(message.content)
      ) {
        const text = message.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join(" ")
          .trim();
        if (text) {
          closing.reported = true;
          this.options.onCreditClosing?.(closingOutcome(text));
        }
      }
      const usage = message.usage;
      const context =
        (usage?.input ?? 0) +
        (usage?.cacheRead ?? 0) +
        (usage?.cacheWrite ?? 0);
      this.noteRequest(event.message, this.governed?.session()?.messages ?? []);
      // Memory upkeep's requests are not the chat's: they never trigger a summary.
      if (this.kind !== "memory" && typeof message.abacusCredits === "number")
        this.noteOwnRequest(context, message.abacusCredits);
    });

    pi.on("turn_end", (_event, ctx) => {
      if (billedAbacus(ctx.model)) refreshCreditBalanceIfStale();
    });

    pi.on("turn_start", (_event, ctx) => {
      this.model = (ctx.model as GovernedModel | undefined) ?? this.model;
      this.turns++;
      if (this.compactedUntold) {
        this.compactedUntold = false;
        this.compactedLine = "said";
        this.options.onCompacted?.();
      }
      this.reserve(pi, () => ctx.sessionManager.getBranch());

      const cap = callCap(this.kind);
      const wrapUpAt = Math.max(1, cap - WRAP_UP_MARGIN);
      const finalAt = Math.max(1, cap - FINAL_MARGIN);
      const steer = (content: string): void => {
        pi.sendMessage(
          { customType: "calite-budget", content, display: true },
          { deliverAs: "steer" }
        );
      };
      if (this.turns === finalAt) steer(finalPrompt(this.turns, cap));
      else if (this.turns === wrapUpAt) steer(wrapUpPrompt(this.turns, cap));

      // Closing out: hand over and say what was done; a run that keeps
      // working after it heard the stop, or never closes, is stopped.
      const closeOut = this.closeOut;
      if (closeOut != null) {
        closeOut.calls += 1;
        if (
          closeOut.ignored >= CLOSE_OUT_IGNORED ||
          closeOut.calls > closeOut.grace + CLOSE_OUT_CALLS
        ) {
          stoppedBecause = closeOut.stopped;
          if (ctx.hasUI)
            ctx.ui.notify(
              "AbacusAI Bot: the run did not close out; stopping it",
              "warning"
            );
          ctx.abort();
        }
        return;
      }

      const unasked = this.unasked;
      if (unasked != null) {
        unasked.used += 1;
        unasked.reached =
          unasked.used >= unasked.calls ||
          this.turnCredits - unasked.creditsAt >= unasked.credits;
      }
      // Time the machine slept is not work: the hour is the hour awake.
      const now = Date.now();
      const startedAt = this.memoryStart?.at ?? this.turnStartedAt;
      const elapsed = now - startedAt - asleepBetween(startedAt, now);
      const hit: SpendLimitHit | null =
        this.turns > cap
          ? { cause: "calls", amount: cap }
          : unasked?.reached === true
            ? { cause: "calls", amount: unasked.calls }
            : elapsed >= timeCapMs(this.kind)
              ? {
                  cause: "time",
                  amount: Math.round(timeCapMs(this.kind) / 60_000),
                }
              : this.creditLimit();
      if (hit != null) {
        this.startCloseOut(pi, hit);
        return;
      }
      const note = this.lastCreditsNote();
      if (note != null)
        this.beginCloseOut(pi, "last-credits", note, LAST_CREDITS_GRACE);
    });

    pi.on("tool_call", (event) => {
      const closeOut = this.closeOut;
      if (closeOut == null || isHandoverTool(event.toolName)) return;
      // Finishing or undoing the change in progress, as it was told.
      if (closeOut.grace > 0 && closeOut.calls <= closeOut.grace) return;
      // One count per call, however many tools it asked for at once.
      if (closeOut.heard && closeOut.ignoredAt !== closeOut.calls) {
        closeOut.ignored += 1;
        closeOut.ignoredAt = closeOut.calls;
      }
      return {
        block: true,
        reason:
          "The run is closing: no more work. Hand over any files the user has not been given with " +
          `${PRESENT_TOOL}, then write your closing message to the user now: what is done and where ` +
          "it is, what is left, and that they can send a message to carry on.",
      };
    });

    // A history the running model cannot hold is summarized on one that can.
    pi.on("session_before_compact", async (event) => {
      const summarizer = this.options.summarizer;
      if (summarizer == null) return;
      const messages = event.preparation.messagesToSummarize as Parameters<
        typeof estimateTokens
      >[0][];
      const tokens = messages.reduce(
        (sum, message) => sum + messageTokens(message),
        0
      );
      const window = this.model?.contextWindow ?? 0;
      const limit =
        this.learned.get(modelKey(this.model)) ?? Math.floor(window * 0.8);
      if (window <= 0 || tokens < limit) return;
      const choice = await summarizer(tokens, this.lane(), this.model);
      if (choice == null) return;
      process.stderr.write(
        `[spend] summarizing ${tokens} tokens on ${modelKey(choice.model)}: ${modelKey(this.model)} holds ${limit}\n`
      );
      const compaction = await compact(
        event.preparation,
        choice.model as never,
        undefined,
        undefined,
        event.customInstructions,
        event.signal,
        undefined,
        choice.streamFn as never
      );
      return { compaction };
    });
  };
}

/** Tool lists measured so far: pi keeps one array until the tools change. */
const toolTokens = new WeakMap<readonly unknown[], number>();

/** Rough tokens of what every request carries: the system prompt and the tools. */
export const fixedTokens = (session: {
  systemPrompt: string;
  agent: { state: { tools?: readonly unknown[] } };
}): number => {
  const tools = session.agent.state.tools ?? [];
  let measured = toolTokens.get(tools);
  if (measured == null) {
    measured = tools.length === 0 ? 0 : textTokens(JSON.stringify(tools));
    toolTokens.set(tools, measured);
  }
  return textTokens(session.systemPrompt) + measured;
};

/** Scales measured so far, by the request (assistant message) they were measured on. */
const scales = new WeakMap<object, number>();

/** `countScale` of the last request that reported its size; 1 before any did. */
export const tokenScale = (session: {
  systemPrompt: string;
  messages: readonly unknown[];
  agent: { state: { tools?: readonly unknown[] } };
}): number => {
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index] as {
      role?: string;
      usage?: { input?: number; cacheRead?: number; cacheWrite?: number };
    };
    if (message.role !== "assistant" || message.usage == null) continue;
    const sent =
      (message.usage.input ?? 0) +
      (message.usage.cacheRead ?? 0) +
      (message.usage.cacheWrite ?? 0);
    if (sent <= 0) continue;
    const known = scales.get(message);
    if (known != null) return known;
    const estimated =
      fixedTokens(session) + historyTokens(session.messages.slice(0, index));
    const scale = countScale(sent, estimated);
    scales.set(message, scale);
    return scale;
  }
  return 1;
};

/** Rough tokens of what one turn carries at least: the prompt, the tools and the last message. */
export const oneTurnTokens = (session: {
  systemPrompt: string;
  messages: readonly unknown[];
  agent: { state: { tools?: readonly unknown[] } };
}): number => {
  const last = [...session.messages]
    .reverse()
    .find((message) => (message as { role?: string }).role === "user");
  return (
    fixedTokens(session) + (last == null ? 0 : messageTokens(last as never))
  );
};

/** Rough tokens of the whole history as it would be sent. */
/**
 * What a request carried, from its reply's usage: fresh input, cache reads and
 * writes. A count with no fresh input at all left out the request's newest
 * message (nothing new is ever all cached), so that message is estimated in.
 * Judged by the count's shape, for any provider: one that reports a whole,
 * correct prompt as cached is counted a message high, the safe side.
 * Zero when the reply carries no usage.
 */
export const requestTokens = (
  reply: unknown,
  messages: readonly unknown[]
): number => {
  const usage = (reply as { usage?: Record<string, unknown> }).usage;
  const n = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : 0;
  const fresh = n(usage?.input) + n(usage?.cacheWrite);
  const counted = fresh + n(usage?.cacheRead);
  if (counted === 0 || fresh > 0) return counted;
  const at = messages.lastIndexOf(reply);
  const before = at === -1 ? messages.length : at;
  const newest = messages
    .slice(0, before)
    .findLast((message) => (message as { role?: string }).role !== "assistant");
  return counted + (newest == null ? 0 : messageTokens(newest as never));
};

export const historyTokens = (messages: readonly unknown[]): number =>
  messages.reduce<number>(
    (sum, message) => sum + messageTokens(message as never),
    0
  );
