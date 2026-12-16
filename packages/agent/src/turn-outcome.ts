/**
 * How a turn ended, decided once from every model call it made, and what the
 * user is shown for it. Both loops record each call's result in a TurnChain;
 * at the end of the turn the chain names one cause, and presentFailure turns
 * that cause into the error the app draws (the credits card, the connection
 * card, a model switch) and the desktop words for a chat app. Nothing else
 * reads a provider's error text to decide what the user sees.
 */
import { isDiskFull } from "./atomic-file.js";
import {
  failedCallStreamed,
  NETWORK_UNREACHABLE_CODE,
  NETWORK_UNREACHABLE_MESSAGE,
} from "./network-wait.js";
import { asksForRetry, networkShaped } from "./openllm-failures.js";
import {
  abacusRefusal,
  accountWideFailure,
  failureStatus,
  isOwnKeyOutOfCredit,
  isPlanRejection,
  namesEmptyBalance,
  paymentRefusalReason,
  phoneVerification,
} from "./openllm.js";
import type { NotificationAction } from "./protocol.js";
import { isStreamCut } from "./stream-cut.js";

/**
 * Why a turn did not finish. One per turn, read from the whole chain of
 * calls, so a turn that met a rate limit and then a dropped connection is
 * the connection's, never "busy".
 */
export type FailureCause =
  /** The Abacus credit gate refused: the balance is spent. */
  | "credits_exhausted"
  /** The Abacus credit gate refused: a free tier past its window. */
  | "credits_expired"
  /** Abacus's billing gate refused: a payment not confirmed, or lapsed. */
  | "payment_required"
  /**
   * Abacus holds the account's free credits until it verifies a phone. Only
   * the user can lift it, so it ends the turn: no retry, no other model.
   */
  | "phone_verification"
  /** The request never reached a server, or its connection died. */
  | "connection"
  /** The transcript does not fit the model's window or size cap. */
  | "context_too_long"
  /** The provider refused the key itself. */
  | "key_invalid"
  /** Abacus refused a model the account's plan does not include. */
  | "not_in_plan"
  /** The user's own key (not Abacus) spent its quota or balance. */
  | "own_key_quota"
  /** The model is gone, cannot take tools, or rejects the request's format. */
  | "model_unavailable"
  /**
   * The model or its provider declined the request under its content rules.
   * The same request is declined again, so the way on is to reword it or to
   * pick another model, never to send it as it is.
   */
  | "content_refused"
  /** Every free source refused the account for now. */
  | "free_pool_spent"
  /** A real rate limit or an overloaded provider: worth waiting for. */
  | "rate_limited"
  /** Google closed the reply's stream partway, even after asking again. */
  | "stream_cut"
  /** The model answered with nothing after an earlier call failed. */
  | "empty"
  /** The model went silent past the stall window, even after asking again. */
  | "stalled"
  /**
   * A write on this machine failed for lack of space (the agent's session
   * file, a tool's output): no model or plan helps until space is freed.
   */
  | "disk_full"
  | "unknown";

/** Providers whose keys are the platform's, not the user's own. */
const PLATFORM_PROVIDERS: ReadonlySet<string> = new Set([
  "abacus",
  "openllm",
  "local",
]);

const ownKey = (provider: string | undefined): provider is string =>
  provider != null && !PLATFORM_PROVIDERS.has(provider);

/**
 * A model Abacus does not serve: the user's own key, another provider's free
 * model, or a local server. Abacus and the router are the platform's own.
 */
const offAbacus = (provider: string | undefined): provider is string =>
  provider != null && provider !== "abacus" && provider !== "openllm";

const KEY_REFUSED =
  /invalid[_ ]api[_ ]key|incorrect api key|api key (?:not valid|is invalid)|no api key|unauthori[sz]ed|authentication|invalid (?:token|credentials)|not allowed for this api/i;
const MODEL_REFUSED =
  /model[_ ]not[_ ]found|model .*(?:does not exist|not found|decommissioned|deprecated)|no endpoints found|is not a valid model|\binvalid model\b|failed to template|chat template|wrote its tool call as text/i;
/**
 * A refusal on content grounds, in the words the providers use: Abacus's
 * relay of a model's refusal, an OpenAI-style `content_filter` finish or
 * error code, a safety screen on the input.
 */
const CONTENT_REFUSED =
  /refused to respond because of a content violation|finish_reason: content_filter|content[_ ](?:policy|management)[_ ]violation|content[_ ]filter(?:ed|ing)? (?:triggered|blocked)|content policy error|flagged for possible|rejected by content safety|blocked by (?:the )?(?:content|safety) (?:filter|policy|system)/i;
const DAILY_LIMIT =
  /per day|daily|\brpd\b|\btpd\b|requests? per day|tokens? per day/i;
const BUSY =
  /overloaded|rate.?limit|too many requests|at capacity|server is busy|temporarily unavailable/i;

/** The empty reply's failure text, as both loops record it. */
export const EMPTY_REPLY_FAILURE = "model returned an empty reply";

/** A stalled call's failure text, as both loops record it. */
export const stallFailure = (seconds: number): string =>
  `no reply in ${seconds}s`;

const STALL_FAILURE = /^no reply in [\d.]+s$/;

/** The turn's last call answered with no text and no tool call. */
export function endedEmpty(messages: readonly unknown[]): boolean {
  const last = [...messages]
    .reverse()
    .find(
      (message) => (message as { role?: unknown })?.role === "assistant"
    ) as { stopReason?: unknown } | undefined;
  return (
    last != null &&
    last.stopReason !== "error" &&
    last.stopReason !== "aborted" &&
    !failedCallStreamed(messages)
  );
}

/** What one failed call means, from its error text and its provider. */
export function classifyAttempt(
  raw: string,
  provider: string | undefined
): FailureCause {
  const status = Number(failureStatus(raw) ?? Number.NaN);
  const text = raw.toLowerCase();

  // This machine's own write, never a provider's reply: those carry a status.
  if (Number.isNaN(status) && isDiskFull(raw)) return "disk_full";

  // The credit and billing gates are Abacus's, decided by who refused:
  // another provider's balance sentence is the user's own key.
  const refusal = abacusRefusal(raw, provider);
  if (refusal === "unverified") return "phone_verification";
  if (refusal === "payment") return "payment_required";
  if (refusal === "expired") return "credits_expired";
  if (refusal === "exhausted") return "credits_exhausted";

  if (networkShaped(raw)) return "connection";

  // The key is fine; the plan does not include the model. Before the key
  // and 403 branches, which would send the user to the keys page.
  if (provider === "abacus" && isPlanRejection(raw)) return "not_in_plan";

  if (raw === EMPTY_REPLY_FAILURE) return "empty";
  if (STALL_FAILURE.test(raw)) return "stalled";

  if (isStreamCut(raw, provider)) return "stream_cut";

  if (CONTENT_REFUSED.test(raw)) return "content_refused";

  if (
    ownKey(provider) &&
    (isOwnKeyOutOfCredit(raw, provider) ||
      accountWideFailure(raw, provider) != null ||
      (status === 429 && DAILY_LIMIT.test(raw)))
  )
    return "own_key_quota";

  if (status === 401 || KEY_REFUSED.test(raw)) return "key_invalid";

  if (
    status === 413 ||
    REQUEST_TOO_LARGE_PATTERN.test(text) ||
    CONTEXT_LENGTH_PATTERN.test(text)
  )
    return "context_too_long";

  if (
    status === 403 ||
    status === 404 ||
    status === 410 ||
    MODEL_REFUSED.test(raw) ||
    TOOLS_UNSUPPORTED_PATTERN.test(text)
  )
    return "model_unavailable";

  if (status === 429 || status >= 500 || BUSY.test(raw) || asksForRetry(raw))
    return "rate_limited";

  return "unknown";
}

/**
 * Which cause a turn is reported under when its calls failed in several
 * ways: the first in this list that any call met. What the user can act on
 * comes first; "busy" only when nothing more specific happened.
 */
const CAUSE_PRIORITY: readonly FailureCause[] = [
  // The machine itself: nothing else on the list can be done about it first.
  "disk_full",
  "phone_verification",
  "credits_exhausted",
  "credits_expired",
  "payment_required",
  "connection",
  "context_too_long",
  "key_invalid",
  "not_in_plan",
  // Every free source refused: connecting another says more than any one
  // source's quota line.
  "free_pool_spent",
  "own_key_quota",
  // The request itself: another model, or the same words changed, answers it.
  "content_refused",
  "model_unavailable",
  "rate_limited",
  "stream_cut",
  "empty",
  "stalled",
  "unknown",
];

interface Attempt {
  provider: string | undefined;
  cause: FailureCause | null;
  raw: string;
}

/** The cause a turn ends on, with the call that showed it. */
export interface TurnFailure {
  cause: FailureCause;
  /** The provider of the call that showed the cause. */
  provider: string | undefined;
  /** That call's error text, for the log and the card's details. */
  raw: string;
}

/**
 * Every model call one turn made, in order: what failed, and whether the
 * last one answered. The router feeds it on the free pool; a pinned model's
 * one call goes in the same way.
 */
export class TurnChain {
  private attempts: Attempt[] = [];

  /** A new turn. */
  begin(): void {
    this.attempts = [];
  }

  /** A failed call; `known` when the caller already knows why (a tool's full disk). */
  failed(
    raw: string,
    provider: string | undefined,
    known?: FailureCause
  ): FailureCause {
    const cause = known ?? classifyAttempt(raw, provider);
    this.attempts.push({ provider, cause, raw });
    return cause;
  }

  /**
   * A call's reply, recorded at every message end. One that got text or a
   * tool call out answered, whichever call it was (a same-model retry, a
   * replay after a dropped connection), so a failure the turn recovered
   * from is never what it ends on.
   */
  replied(message: unknown): void {
    const reply = message as {
      role?: unknown;
      provider?: unknown;
      stopReason?: unknown;
      errorMessage?: unknown;
    };
    const provider =
      typeof reply?.provider === "string" ? reply.provider : undefined;
    // The chat's own save failing ends the turn now, in both loops, before any recovery runs.
    if (
      reply?.stopReason === "error" &&
      typeof reply.errorMessage === "string" &&
      classifyAttempt(reply.errorMessage, provider) === "disk_full"
    ) {
      this.failed(reply.errorMessage, provider, "disk_full");
      return;
    }
    if (
      reply?.role !== "assistant" ||
      reply.stopReason === "error" ||
      reply.stopReason === "aborted" ||
      !failedCallStreamed([message])
    )
      return;
    this.attempts.push({ provider, cause: null, raw: "" });
  }

  /** Whether any call this turn failed. */
  get hadFailure(): boolean {
    return this.attempts.some((attempt) => attempt.cause != null);
  }

  /**
   * Whether a call on Abacus this turn failed busy (a rate limit, an
   * overloaded or unreachable upstream: `503 no healthy upstream`) or went
   * silent: the free model's own outage, whatever the turn went on to.
   */
  get abacusBusy(): boolean {
    return this.attempts.some(
      (attempt) =>
        attempt.provider === "abacus" &&
        (attempt.cause === "rate_limited" || attempt.cause === "stalled")
    );
  }

  /** Whether this turn met a full disk: its own write, or a tool's (extensions/disk-full.ts). */
  get diskFull(): boolean {
    return this.attempts.some((attempt) => attempt.cause === "disk_full");
  }

  /**
   * Why the turn did not finish, or null when its last call answered. With
   * `poolShut`, every free source refused the account, which says more than
   * any one source's busy or quota line. A full disk ends the turn even after
   * a later answer: nothing the turn did could be saved.
   */
  failure(poolShut = false): TurnFailure | null {
    const last = this.attempts.at(-1);
    if (last == null || (last.cause == null && !this.diskFull)) return null;
    const failed = this.attempts.filter((attempt) => attempt.cause != null);
    const seen = new Set(failed.map((attempt) => attempt.cause));
    if (poolShut) seen.add("free_pool_spent");
    const cause =
      CAUSE_PRIORITY.find((candidate) => seen.has(candidate)) ?? "unknown";
    const shown = failed.findLast((attempt) => attempt.cause === cause) ?? last;
    return { cause, provider: shown.provider, raw: shown.raw };
  }
}

/** What a failed turn needs beyond its cause to say what to do next. */
export interface FailureContext {
  /** The turn ran on the free pool rather than a model the user picked. */
  routed: boolean;
  /**
   * The hosted free sources the free lane would run on, in the order it
   * would try them; empty when there is none to keep going on.
   */
  freeLaneProviders: readonly string[];
  /** The turn ran on the free lane the user chose at the credit wall. */
  onFreeLane: boolean;
  /** Abacus's own $0 models, offered by name on a pinned Abacus model. */
  abacusFreeModels: ReadonlyArray<{ model: string; label: string }>;
  /**
   * Where the account's Abacus credits stand, for a turn whose own key
   * failed: some left (the turn can move to Abacus), used up (the plan is
   * the way on), or no Abacus account here at all.
   */
  abacus: "credits" | "out" | null;
  /** The account is on a paying plan: its catalog lists the plan's router. */
  paying?: boolean;
  /**
   * A call on Abacus this turn failed busy or went silent (TurnChain
   * abacusBusy, or the stall the turn ends on): with the free model, the
   * turn is the free model's outage (freeModelOverloaded).
   */
  abacusBusy?: boolean;
  /**
   * The model the user picked, for a card about it (one outside the plan, or
   * off Abacus); `free` when it costs nothing on its provider.
   */
  model?: { model: string; label: string; free?: boolean };
  /** The failed call got text or a tool call out before it ended. */
  streamed?: boolean;
  /** Cut-off cards this session already showed: from the second, no Continue. */
  cutoffsBefore?: number;
  /** For a full disk: the bytes left where the agent writes, when measured. */
  freeBytes?: number;
  /** Models on the user's own key: the credit wall's "continue on your key". */
  ownKeyModels?: ReadonlyArray<{ model: string; label: string }>;
  /**
   * After a refusal for size, from the fit ladder: whether one turn fits the
   * model's limit at all (else a new chat is no way out), and a model that
   * holds the chat, by name.
   */
  fit?: { oneTurnFits: boolean; model?: { model: string; label: string } };
}

/** The error a failed turn ends with, as the desktop receives it. */
export interface FailurePayload {
  message: string;
  code: string;
  cause: FailureCause;
  detail?: string;
  actions?: NotificationAction[];
}

const PROVIDER_NAMES: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
  deepseek: "DeepSeek",
  xai: "xAI",
  nvidia: "NVIDIA",
};

const providerName = (provider: string | undefined): string =>
  provider == null || provider.length === 0
    ? "The provider"
    : (PROVIDER_NAMES[provider] ??
      provider.charAt(0).toUpperCase() + provider.slice(1));

/**
 * The English words for a cause on the free pool. The app and the chat apps
 * show their own translation, keyed by the cause; these are for the log and
 * for a client that does not know the cause.
 */
const routedMessage = (failure: TurnFailure): string => {
  switch (failure.cause) {
    case "credits_exhausted":
      return "You're out of Abacus.AI credits.";
    case "credits_expired":
      return "Your free credits have expired.";
    case "payment_required": {
      const { summary, remedy } = paymentWords(failure.raw);
      return `${summary}. ${remedy}`;
    }
    case "phone_verification": {
      const { summary, remedy } = phoneWords(failure.raw);
      return `${summary}. ${remedy}`;
    }
    case "connection":
      return NETWORK_UNREACHABLE_MESSAGE;
    case "context_too_long":
      return "This conversation is too long for the model. Pick a model with a larger context.";
    case "key_invalid":
      return `Your ${providerName(failure.provider)} key was rejected — it's invalid or expired.`;
    case "own_key_quota":
      return `Your ${providerName(failure.provider)} key hit its quota. Switch to a different model, or check the key's plan.`;
    case "not_in_plan":
    case "model_unavailable":
      return "The free model couldn't take this request. Pick a different model.";
    case "free_pool_spent":
      return OPENLLM_POOL_SHUT_MESSAGE;
    case "content_refused":
      return CONTENT_REFUSED_MESSAGE;
    case "rate_limited":
      return OPENLLM_POOL_BUSY_MESSAGE;
    case "empty":
      return EMPTY_REPLY_MESSAGE;
    case "stalled": {
      const seconds = /([\d.]+)s$/.exec(failure.raw)?.[1];
      return `The model stopped answering${seconds != null ? ` (no output for ${seconds}s)` : ""}. Try again, or switch to a different model.`;
    }
    case "disk_full":
      return "The disk is full, so this chat can't be saved and the agent can't write files. Free some space, then try again.";
    case "unknown":
      return "The free models couldn't finish this. Try again, or switch to a different model.";
    case "stream_cut":
      return `${providerName(failure.provider)} cut the reply off partway, even after asking again.`;
  }
};

/** The phone-verification refusal in the app's words; the card shows its own. */
const phoneWords = (raw: string): { summary: string; remedy: string } => {
  const { link, credits } = phoneVerification(raw);
  return {
    summary: `Verify your phone to unlock ${credits ?? "your"} free credits`,
    remedy: `Verify it once at ${link}, then send your message again.`,
  };
};

/**
 * Abacus's billing refusal in the app's words: what happened and the way on,
 * support for a payment it could not confirm (never a second purchase), a
 * renewal for a subscription that ended, a plan for an account that has none.
 * The card shows its own translation.
 */
const paymentWords = (raw: string): { summary: string; remedy: string } => {
  const reason = paymentRefusalReason(raw);
  if (reason === "lapsed")
    return {
      summary: "Your Abacus.AI subscription has ended",
      remedy: "Renew it to keep going, or switch to a model with its own key.",
    };
  if (reason === "unconfirmed")
    return {
      summary: "We couldn't confirm your last payment",
      remedy:
        "If your subscription is active, contact support@abacus.ai. Please don't purchase again.",
    };
  return {
    summary: "Your Abacus.AI account doesn't have a plan yet",
    remedy:
      "Choose a plan to keep going, or switch to a model with its own key.",
  };
};

/** The English line for the model-unavailable card; the app shows its own. */
const unavailableMessage = (action: NotificationAction): string => {
  const model = action.label ?? action.model ?? "This model";
  switch (action.cause) {
    case "plan":
      return `${model} isn't included in your plan. Your message is kept.`;
    case "down":
      return `${model} isn't available right now: its provider keeps failing. Your message is kept.`;
    default:
      return `${model} isn't available anymore. Your message is kept.`;
  }
};

/** A paying plan out of credits: it paid, so never the free plan's "upgrade your plan". */
const PAID_CREDITS_OUT_MESSAGE =
  "You've used this month's credits. Your plan's way to keep going is on the card.";

/** The one line that says "busy": every failed call was a real rate limit. */
export const OPENLLM_POOL_BUSY_MESSAGE =
  "All free models are busy right now. Try again in a few minutes, or switch to a different model.";

export const CONTENT_REFUSED_MESSAGE =
  "The model declined this request under its content rules, and it would decline it again. Reword the request, or switch to a different model.";

export const EMPTY_REPLY_MESSAGE =
  "The model returned an empty reply. Try again, or switch to a different model.";

const isCredits = (cause: FailureCause): boolean =>
  cause === "credits_exhausted" || cause === "credits_expired";

/** Why the model the user picked cannot serve the turn, as its card says it. */
const UNAVAILABLE_KIND: Partial<Record<FailureCause, string>> = {
  model_unavailable: "retired",
  rate_limited: "down",
  not_in_plan: "plan",
};

/**
 * The one card for an Abacus model the user picked that cannot serve the turn
 * (gone, outside the plan, or still failing after the retries): it names the
 * model and why. With Abacus credits left the way on is RouteLLM - Open,
 * chosen by the user, never switched to; with them used up it is the plan. A
 * model off Abacus moves by itself instead (movesToOpenLlm) or keeps its own
 * card; on the pool the router picked no model.
 */
const modelUnavailableActions = (
  failure: TurnFailure,
  context: FailureContext
): NotificationAction[] | null => {
  const kind = UNAVAILABLE_KIND[failure.cause];
  if (
    kind == null ||
    context.routed ||
    context.model == null ||
    context.abacus == null ||
    failure.provider !== "abacus"
  )
    return null;
  return [
    {
      type: "model-unavailable",
      cause: kind,
      model: context.model.model,
      label: context.model.label,
    },
    context.abacus === "credits"
      ? { type: "switch-to-abacus" }
      : { type: "upgrade-abacus", cause: "exhausted" },
  ];
};

/**
 * The one card for a model the user picked that Abacus does not serve (their
 * own key, another provider's free model, a local server) when its turn did
 * not finish and did not move to RouteLLM - Open (movesToOpenLlm): what
 * happened, by cause. With the Abacus credits used up the card offers the
 * plan; signed out, only a key's own credit, limit or outage has the card, as
 * before. A refused or spent key, an outgrown chat, a dropped connection and
 * a cut-off keep their own cards.
 */
const offAbacusActions = (
  failure: TurnFailure,
  context: FailureContext
): NotificationAction[] | null => {
  const provider = failure.provider;
  if (context.routed || !offAbacus(provider)) return null;
  const busy = failure.cause === "rate_limited" || failure.cause === "unknown";
  if (context.abacus == null) {
    const own =
      busy && ownKey(provider)
        ? ownKeyFailureCause(failure.raw, provider)
        : null;
    return own == null
      ? null
      : [{ type: "own-key-unavailable", provider, cause: own }];
  }
  const cause: OwnKeyFailureCause | null =
    failure.cause === "model_unavailable"
      ? "gone"
      : failure.cause === "empty" || failure.cause === "stalled"
        ? "no_reply"
        : busy
          ? (ownKeyFailureCause(failure.raw, provider) ?? "failed")
          : null;
  if (cause == null) return null;
  return [
    { type: "own-key-unavailable", provider, cause, ...modelOf(context) },
    ...(context.abacus === "credits" ? [{ type: "switch-to-abacus" }] : []),
  ];
};

/** The picked model on an off-Abacus action: its id, name and free-ness. */
const modelOf = (context: FailureContext) =>
  context.model == null
    ? {}
    : {
        model: context.model.model,
        label: context.model.label,
        ...(context.model.free === true && { free: true }),
      };

/** What a model off Abacus can end on that RouteLLM - Open answers. */
const MOVES_TO_OPENLLM: ReadonlySet<FailureCause> = new Set([
  // Only to a model whose window holds it: the loops check before moving.
  "context_too_long",
  "model_unavailable",
  "rate_limited",
  "empty",
  "stalled",
  "unknown",
  // As "unknown" did before it was named: another model may well answer it.
  "content_refused",
  "own_key_quota",
  "key_invalid",
]);

/**
 * Whether a failed turn on a model the user picked that Abacus does not serve
 * goes on on RouteLLM - Open by itself: signed in with Abacus credits left,
 * once per message (after the move the turn is on the router, which this never
 * moves again). The product's call for these models: their failures are the
 * provider's, and the credits are there to answer the message. Out of credits
 * or signed out the turn ends on its card.
 */
export const movesToOpenLlm = (
  failure: TurnFailure,
  context: FailureContext
): boolean =>
  !context.routed &&
  context.abacus === "credits" &&
  offAbacus(failure.provider) &&
  MOVES_TO_OPENLLM.has(failure.cause);

/**
 * The line the chat shows when the message moved: the model and its provider
 * by name, and where it ran. The app and the chat apps show their own
 * translation, keyed by the action.
 */
export const movedToOpenLlmNotice = (
  failure: TurnFailure,
  context: FailureContext,
  /** Where it ran: RouteLLM - Open, or a paying plan's router by name. */
  target: string,
  /** The model it moved to spends the user's Abacus credits. */
  billed = false
): { message: string; actions: NotificationAction[] } => {
  // Its own key's quota or rate limit: the user's to know, in those words.
  // A local server has no key to run out.
  const limit =
    failure.provider !== "local" &&
    (failure.cause === "own_key_quota" || failure.cause === "rate_limited");
  const moved = limit
    ? `Your ${providerName(failure.provider)} key hit its limit, so I switched this chat to ${target}.`
    : `${context.model?.label ?? "The model"} on ${providerName(failure.provider)} isn't available, so I switched this chat to ${target}.`;
  return {
    message: billed ? `${moved} ${target} uses your Abacus credits.` : moved,
    actions: [
      {
        type: "moved-to-abacus",
        ...(failure.provider != null && { provider: failure.provider }),
        ...modelOf(context),
        target,
        ...(limit && { cause: "own-key-limit" }),
        ...(billed && { billed: true }),
      },
    ],
  };
};

/** RouteLLM - Open by the name the picker gives it. */
export const OPENLLM_NAME = "RouteLLM - Open";

/** A paying plan's code routers by the one name the picker gives both. */
export const PLAN_ROUTER_NAME = "RouteLLM";

/**
 * Google cut the reply off on a model the user picked, even after asking
 * again: the card names it and offers the ways on, chosen by the user and
 * never switched to. `cause` is where the Abacus credits stand (the card
 * leads with RouteLLM - Open while some are left, with the plan once they
 * are used up); Continue goes on the same model, and is left out from the
 * session's second cut-off. On the pool the router already moved on.
 */
const cutOffActions = (
  failure: TurnFailure,
  context: FailureContext
): NotificationAction[] => {
  if (context.routed) return [{ type: "switch-model" }];
  return [
    {
      type: "cut-off",
      ...(failure.provider != null ? { provider: failure.provider } : {}),
      ...(context.model != null
        ? { model: context.model.model, label: context.model.label }
        : {}),
      cause:
        context.abacus === "credits"
          ? "credits"
          : context.abacus === "out"
            ? "out"
            : "signed-out",
      streamed: context.streamed === true,
    },
    ...((context.cutoffsBefore ?? 0) > 0 ? [] : [{ type: "continue-same" }]),
  ];
};

/**
 * What a turn can end on after the free model's outage that is still that
 * outage: busy, silent, empty or unexplained, or the pool's fallback after
 * it (the user's own key at its quota, a model that refused) failing too.
 * A dropped connection, a refused key, a full disk or an Abacus refusal keep
 * their own cards.
 */
const OVERLOAD_ENDINGS: ReadonlySet<FailureCause> = new Set([
  "rate_limited",
  "stalled",
  "empty",
  "unknown",
  "own_key_quota",
  "model_unavailable",
]);

/**
 * A free account's turn that ended because the free model on Abacus is
 * overloaded: on the pool, or on the free model picked by hand, with Abacus
 * credits left. One outcome however it reached the turn's end (all busy, the
 * picked model "down", or the pool's fallback onto the user's own key failing
 * after it), so the user hears what happened, not the last call's error. The
 * card offers the plan's top model to finish it, or the free model again. A
 * paying plan, an account at the credit wall and a model the user chose off
 * Abacus keep their own cards.
 */
export const freeModelOverloaded = (
  failure: TurnFailure,
  context: FailureContext
): boolean =>
  context.abacusBusy === true &&
  context.paying !== true &&
  context.abacus === "credits" &&
  !context.onFreeLane &&
  (context.routed || context.model?.free === true) &&
  OVERLOAD_ENDINGS.has(failure.cause);

/** The free model is overloaded, in the app's words; the card shows its own. */
export const FREE_MODEL_OVERLOADED_MESSAGE =
  "The free model is overloaded right now. Try it again in a minute, or upgrade to finish this on a top model.";

/** The actions a cause offers; see NotificationAction for how each renders. */
const failureActions = (
  failure: TurnFailure,
  context: FailureContext
): NotificationAction[] => {
  const provider = failure.provider;
  const unavailable =
    modelUnavailableActions(failure, context) ??
    offAbacusActions(failure, context);
  if (unavailable != null) return unavailable;
  switch (failure.cause) {
    case "credits_exhausted":
    case "credits_expired":
      return [
        {
          type: "upgrade-abacus",
          cause: failure.cause === "credits_expired" ? "expired" : "exhausted",
        },
        // On the pool the choice is the whole free lane; on a pinned Abacus
        // model it is Abacus's own $0 models, by name.
        ...(context.routed
          ? context.freeLaneProviders.length > 0
            ? [
                {
                  type: "continue-free",
                  providers: [...context.freeLaneProviders],
                },
              ]
            : []
          : context.abacusFreeModels.map((choice) => ({
              type: "switch-model",
              model: choice.model,
              label: choice.label,
            }))),
        // The user's own key is a choice at the wall, never a silent fallback.
        ...(context.routed
          ? (context.ownKeyModels ?? []).map((choice) => ({
              type: "switch-model",
              model: choice.model,
              label: choice.label,
              ownKey: true,
            }))
          : []),
      ];
    case "payment_required":
      // The account must settle its billing; another model is the way on now.
      return [
        { type: "payment-required", cause: paymentRefusalReason(failure.raw) },
        { type: "switch-model" },
      ];
    case "phone_verification": {
      // The one way on is the verify page: no plan, no other model.
      const { link, credits } = phoneVerification(failure.raw);
      return [
        { type: "verify-phone", link, ...(credits != null ? { credits } : {}) },
      ];
    }
    case "connection":
      return [{ type: "retry" }];
    case "disk_full":
      return [
        {
          type: "retry",
          ...(context.freeBytes != null && { bytesFree: context.freeBytes }),
        },
      ];
    case "context_too_long": {
      // A new chat only when one message fits the limit at all.
      const roomy = context.fit?.model;
      return [
        ...(context.fit?.oneTurnFits === false ? [] : [{ type: "new-chat" }]),
        roomy != null
          ? { type: "switch-model", model: roomy.model, label: roomy.label }
          : { type: "switch-model" },
      ];
    }
    case "key_invalid":
    case "own_key_quota":
      if (!ownKey(provider)) return [{ type: "switch-model" }];
      // The user's own key, picked by hand: fix it, or go on with Abacus
      // (credits left; the message itself already moved, movesToOpenLlm), or
      // the plan (credits used up).
      if (!context.routed && context.abacus != null)
        return [
          { type: "fix-key", provider },
          context.abacus === "credits"
            ? { type: "switch-to-abacus" }
            : { type: "upgrade-abacus", cause: "exhausted" },
        ];
      return failure.cause === "key_invalid"
        ? [{ type: "fix-key", provider }, { type: "switch-model" }]
        : [{ type: "switch-model" }, { type: "fix-key", provider }];
    case "free_pool_spent":
      return [{ type: "free-pool-out" }];
    case "rate_limited":
      return context.routed
        ? [{ type: "free-pool-out", cause: "busy" }, { type: "switch-model" }]
        : [{ type: "switch-model" }];
    case "not_in_plan":
    case "model_unavailable":
    case "content_refused":
      return [{ type: "switch-model" }];
    case "empty":
      return [{ type: "retry" }, { type: "switch-model" }];
    case "stalled":
      return [{ type: "switch-model" }];
    case "stream_cut":
      return cutOffActions(failure, context);
    case "unknown":
      return context.routed ||
        (isProviderFailure(failure.raw) &&
          classifyProviderFailure(failure.raw, provider).remedy.includes(
            "switch"
          ))
        ? [{ type: "switch-model" }]
        : [];
  }
};

/** Abacus itself refused: RouteLLM - Open runs on Abacus, so it is no way on. */
const ABACUS_REFUSALS: ReadonlySet<FailureCause> = new Set([
  "credits_exhausted",
  "credits_expired",
  "payment_required",
  "phone_verification",
]);

const bareSwitch = (action: NotificationAction): boolean =>
  action.type === "switch-model" && action.model == null;

/** Causes whose card has a way on of its own that the plan does not give. */
const NO_PLAN_OFFER: ReadonlySet<FailureCause> = new Set([
  ...ABACUS_REFUSALS,
  "connection",
  "disk_full",
]);

/** An action that already puts the plan in front of the user. */
const offersPlan = (action: NotificationAction): boolean =>
  action.type === "upgrade-abacus" ||
  action.type === "plan-offer" ||
  (action.type === "free-pool-out" && action.cause !== "busy");

/**
 * On RouteLLM - Open with the Abacus credits used up, every card carries the
 * plan's offer beside its own way on (an outgrown chat keeps New chat and a
 * roomier model first), so no failure leaves a free account without it.
 */
const poolPlanOffer = (
  actions: NotificationAction[],
  failure: TurnFailure,
  context: FailureContext
): NotificationAction[] =>
  context.abacus !== "out" ||
  NO_PLAN_OFFER.has(failure.cause) ||
  actions.some(offersPlan)
    ? actions
    : [...actions, { type: "plan-offer" }];

/**
 * Every card's model switch, by where the Abacus credits stand, for a turn on
 * a model other than RouteLLM - Open: with credits left the switch is to
 * RouteLLM - Open (the picker stays beside it); with them used up there is
 * no switch, and the card carries the plan's offer (`plan-offer`). On
 * RouteLLM - Open see poolPlanOffer; signed out, or when Abacus itself
 * refused, as it was.
 */
const abacusWayOn = (
  actions: NotificationAction[],
  failure: TurnFailure,
  context: FailureContext
): NotificationAction[] => {
  if (context.routed) return poolPlanOffer(actions, failure, context);
  if (
    context.abacus == null ||
    ABACUS_REFUSALS.has(failure.cause) ||
    !actions.some(bareSwitch)
  )
    return actions;
  if (context.abacus === "out") {
    const rest = actions.filter((action) => !bareSwitch(action));
    return rest.some((action) => action.type === "upgrade-abacus")
      ? rest
      : [...rest, { type: "plan-offer" }];
  }
  if (actions.some((action) => action.type === "switch-to-abacus"))
    return actions;
  const at = actions.findIndex(bareSwitch);
  return [
    ...actions.slice(0, at),
    { type: "switch-to-abacus" },
    ...actions.slice(at),
  ];
};

/**
 * The error a failed turn ends with: the cause, the English line, and the
 * actions the app draws for it. On a pinned model the line is the
 * provider's failure in the app's words with its status, as before; on the
 * pool the user picked no model, so the line names the cause instead.
 */
export function presentFailure(
  failure: TurnFailure,
  context: FailureContext
): FailurePayload {
  // The free model's outage, however the turn ended on it: one card.
  if (freeModelOverloaded(failure, context))
    return {
      message: FREE_MODEL_OVERLOADED_MESSAGE,
      code: "turn_failed",
      cause: failure.cause,
      actions: [{ type: "free-pool-out", cause: "busy" }, { type: "retry" }],
    };
  // On the free lane a failed turn comes back to the credit wall's card:
  // the way past a free model that cannot do it is the plan, not a wait.
  // A dropped connection or an outgrown chat keep their own way out.
  const wallAgain =
    context.onFreeLane &&
    failure.cause !== "connection" &&
    failure.cause !== "disk_full" &&
    failure.cause !== "context_too_long" &&
    failure.cause !== "payment_required" &&
    failure.cause !== "phone_verification" &&
    !isCredits(failure.cause);
  const actions = abacusWayOn(
    wallAgain
      ? failureActions({ ...failure, cause: "credits_exhausted" }, context)
      : failureActions(failure, context),
    failure,
    context
  );
  const connection = failure.cause === "connection";
  // A pinned key that was refused or ran dry says whose key, not the status.
  const ownKeyLine =
    (failure.cause === "key_invalid" || failure.cause === "own_key_quota") &&
    ownKey(failure.provider);
  const pooledLine =
    context.routed ||
    connection ||
    ownKeyLine ||
    failure.cause === "disk_full" ||
    failure.cause === "empty" ||
    failure.cause === "stalled" ||
    failure.cause === "stream_cut" ||
    failure.cause === "content_refused" ||
    failure.cause === "payment_required" ||
    failure.cause === "phone_verification";
  const unavailable = actions.find(
    (action) => action.type === "model-unavailable"
  );
  const message =
    unavailable != null
      ? unavailableMessage(unavailable)
      : failure.cause === "credits_exhausted" && context.paying === true
        ? PAID_CREDITS_OUT_MESSAGE
        : pooledLine
          ? routedMessage(failure)
          : isProviderFailure(failure.raw)
            ? terminalProviderMessage(failure.raw, undefined, failure.provider)
            : readableFailure(failure.raw, failure.provider);
  // The connection card's details say what failed; on the pool the user
  // picked no model, so no provider's sentence is shown.
  const detail = connection
    ? readableProviderError(failure.raw).trim()
    : !context.routed && isProviderFailure(failure.raw)
      ? (providerDetail(failure.raw, failure.provider).detail ?? "")
      : "";
  return {
    message,
    code: connection ? NETWORK_UNREACHABLE_CODE : "turn_failed",
    cause: failure.cause,
    ...(detail.length > 0 && detail !== message ? { detail } : {}),
    ...(actions.length > 0 ? { actions } : {}),
  };
}

/** Whether a failure is worth waiting for: a rate limit, not a fault. */
export const isBusyCause = (raw: string, provider: string | undefined) =>
  classifyAttempt(raw, provider) === "rate_limited";

/**
 * Whether the transcript no longer fits; what compaction answers. A request
 * refused for its size counts: compaction sends different, smaller bytes, so
 * it is not the same refusal again, and without it every later turn re-sends
 * the same transcript and is refused the same way.
 */
export const isContextTooLong = (raw: string, routed = false): boolean => {
  const text = raw.toLowerCase();
  // On the pool a per-minute cap is one source's allowance: the next source
  // takes the chat as it is, so rotating answers it, not compacting.
  if (routed && isRateWindowCap(raw)) return false;
  return (
    CONTEXT_LENGTH_PATTERN.test(text) ||
    failureStatus(raw) === "413" ||
    REQUEST_TOO_LARGE_PATTERN.test(text)
  );
};

/**
 * A size refusal against a per-minute or per-day token allowance (Groq's
 * free tier: "on tokens per minute (TPM): Limit 8000"), not the model's
 * window. On a model the user picked it reads as too large; on the pool it is
 * that source's allowance, and the chat's length is not what failed.
 */
export const isRateWindowCap = (raw: string): boolean => {
  const text = raw.toLowerCase();
  return (
    (failureStatus(raw) === "413" || REQUEST_TOO_LARGE_PATTERN.test(text)) &&
    RATE_WINDOW_PATTERN.test(text)
  );
};

const RATE_WINDOW_PATTERN = /\btokens? per (?:minute|day)\b|\btp[md]\b/;

/**
 * A provider saying the request did not fit. These all arrive as a plain 400,
 * so the sentence is the only identifier. Matched against lowercased text by
 * both the user-facing message and the compact-and-retry decision.
 */
const CONTEXT_LENGTH_PATTERN =
  /context length|context window|maximum input token limit|input is longer than|maximum context length|too many tokens|reduce the length of the messages|prompt is too long/;

/**
 * A provider refusing the request for its size against a tier limit rather
 * than the model's window: a 413, or the sentence Groq puts on one. Retrying
 * sends the same bytes again, so it is not narrated as a retry.
 */
export const REQUEST_TOO_LARGE_PATTERN =
  /request too large|request entity too large|payload too large|reduce your message size|request body size .*exceeded|body size .*exceeded/;

/** A model refusing tools: a 400 with the reason only in the prose. */
const TOOLS_UNSUPPORTED_PATTERN =
  /does not support tool|support tool calling|tool use is not supported|does not support function calling/;

/**
 * A provider failure in the words a user can act on: the category and nothing
 * else, since the provider's text is written for whoever holds the key. The
 * unrecognized case stays vague rather than falling back to the raw text.
 */
export function providerFailureSummary(raw: string, provider?: string): string {
  return classifyProviderFailure(raw, provider).summary;
}

/** The free pool with every source refused account-wide. */
export const OPENLLM_POOL_SHUT_MESSAGE =
  "Every free source is used up for now. Connect another free source, or pick a different model to keep going.";
export const OPENLLM_POOL_EMPTY_MESSAGE =
  "RouteLLM - Open has no model to run on yet. Pick a model, or connect Abacus.AI, Google AI Studio or OpenRouter from the model list.";

/** The provider rejected the credential, rather than the account's balance. */
export function isAuthFailure(raw: string): boolean {
  const status = failureStatus(raw);

  return (
    status === "401" ||
    status === "403" ||
    /no api key|invalid api key|unauthorized|authentication/i.test(raw)
  );
}

/**
 * Why a turn on a model Abacus does not serve failed: the key's balance is
 * spent, its rate limit is hit, or its provider is down, overloaded or not
 * answering (ownKeyFailureCause reads these off the error); the model is gone
 * or refuses the request, it sent no reply, or it failed some other way.
 */
export type OwnKeyFailureCause =
  | "credit"
  | "rate_limit"
  | "down"
  | "network"
  | "gone"
  | "no_reply"
  | "failed";

/**
 * Of those, the ones read off a terminal error, after the app's own retries.
 * Null for what the error does not say (a model without tools, a conversation
 * or request too big, a rejected key) and for Abacus-served turns.
 */
export function ownKeyFailureCause(
  raw: string,
  provider: string | undefined
): OwnKeyFailureCause | null {
  if (provider == null || provider === "abacus" || provider === "openllm") {
    return null;
  }

  if (isOwnKeyOutOfCredit(raw, provider)) return "credit";

  const status = Number(failureStatus(raw) ?? Number.NaN);
  const text = raw.toLowerCase();

  if (
    TOOLS_UNSUPPORTED_PATTERN.test(text) ||
    CONTEXT_LENGTH_PATTERN.test(text) ||
    status === 413 ||
    REQUEST_TOO_LARGE_PATTERN.test(text) ||
    isAuthFailure(raw)
  ) {
    return null;
  }

  // Gemini's RESOURCE_EXHAUSTED and OpenRouter's free daily allowance are
  // limits on the key, whatever else their sentence says about billing.
  if (
    status === 429 ||
    /rate.?limit|too many requests|resource_exhausted|free-models-per-day|quota exceeded/.test(
      text
    )
  ) {
    return "rate_limit";
  }

  // Anthropic answers an overloaded fleet with a 529.
  if (
    (status >= 500 && status <= 504) ||
    status === 529 ||
    /overloaded/.test(text)
  ) {
    return "down";
  }

  if (
    /timed out|timeout|econnreset|econnrefused|socket hang up|fetch failed|network/.test(
      text
    )
  ) {
    return "network";
  }

  return null;
}

/** A provider error, by its shape: an HTTP status code, up front or in its body. */
export function isProviderFailure(raw: string): boolean {
  return failureStatus(raw) != null;
}

/**
 * The same failure when the turn is actually over: the whole answer the user
 * gets, so it carries the status code (what makes a support conversation
 * possible) and the one thing they can do about it.
 */
/**
 * The provider's own sentence, when the app's reading of it does not already
 * carry it. "The model provider had a problem (400)" is the message a support
 * report arrives with, and on its own there is nothing to diagnose: whether
 * the request was too long, malformed, or refused for a reason nobody has
 * seen yet is in the text the provider sent, which is otherwise discarded.
 */
export function providerDetail(
  raw: string,
  provider?: string
): { detail?: string } {
  const readable = readableProviderError(raw).trim();
  const message = terminalProviderMessage(raw, undefined, provider);

  return readable.length === 0 || message.includes(readable)
    ? {}
    : { detail: readable };
}

export function terminalProviderMessage(
  raw: string,
  context?: string,
  provider?: string
): string {
  const { summary, remedy } = classifyProviderFailure(raw, provider);
  const status = failureStatus(raw);

  return [`${summary}${status == null ? "" : ` (${status})`}.`, context, remedy]
    .filter((part) => part != null)
    .join(" ");
}

/**
 * A provider failure as a summary and a remedy. `provider` is who answered:
 * only Abacus's refusals read as the Abacus credit or billing wall; absent,
 * the answer is read as Abacus's would be, as before it was passed.
 */
export function classifyProviderFailure(
  raw: string,
  provider?: string
): {
  summary: string;
  remedy: string;
} {
  const status = Number(failureStatus(raw) ?? Number.NaN);
  const text = raw.toLowerCase();

  // Before the rate-limit branch: an out-of-credits account answers 429 too,
  // and "try again in a moment" is exactly the wrong advice for it.
  const wall = abacusRefusal(raw, provider);
  if (wall === "unverified") return phoneWords(raw);
  if (wall === "payment") return paymentWords(raw);
  if (wall === "expired") {
    return {
      summary: "Your free credits have expired",
      remedy: "Upgrade your plan to keep going.",
    };
  }
  if (wall === "exhausted") {
    return {
      summary: "You're out of credits",
      remedy:
        "Upgrade your plan to keep going, or switch to a model with its own key.",
    };
  }

  // Before the status branches: the refusal is the request's, and "try again"
  // gets the same answer.
  if (CONTENT_REFUSED.test(raw)) {
    return {
      summary: "The model declined this request under its content rules",
      remedy: "Reword the request, or switch to a different model.",
    };
  }

  // Before the rate-limit branch too: OpenAI's empty balance answers 429
  // `insufficient_quota`, and waiting a moment never refills it.
  if (namesEmptyBalance(raw)) {
    return {
      summary: "The model provider is out of quota",
      remedy: "Add credits with the provider, or switch to a different model.",
    };
  }

  // Before the rate-limit branch too: Groq's free tier answers a request over
  // its per-minute token cap with a 413 whose sentence mentions "tokens per
  // minute", and no amount of waiting makes the same request smaller.
  if (status === 413 || REQUEST_TOO_LARGE_PATTERN.test(text)) {
    return {
      summary: "This request is too large for the model's limit",
      remedy:
        "Switch to a model with a higher limit, or raise the limit with the provider.",
    };
  }

  if (status === 429 || /rate.?limit|too many requests/.test(text)) {
    return {
      summary: "The model provider is rate-limited",
      remedy: "Try again in a moment, or switch to a different model.",
    };
  }

  // These arrive as a 400 with the reason only in the prose. Behind the rate
  // limit, since a 429 means the rate limit whatever else the sentence says.
  if (TOOLS_UNSUPPORTED_PATTERN.test(text)) {
    return {
      summary: "This model can't use tools",
      remedy: "Switch to a model that supports tool calling.",
    };
  }

  if (CONTEXT_LENGTH_PATTERN.test(text)) {
    return {
      summary: "This conversation is too long for the model",
      remedy: "Switch to a model with a larger context.",
    };
  }

  // Retired, unknown, or unable to take this request (no endpoint for its
  // images): sending it to the same model again changes nothing.
  if (status === 404 || status === 410 || MODEL_REFUSED.test(raw)) {
    return {
      summary: "This model isn't available for this request",
      remedy: "Switch to a different model.",
    };
  }

  if (status === 402 || /credit|quota|billing|insufficient/.test(text)) {
    return {
      summary: "The model provider is out of quota",
      remedy: "Add credits with the provider, or switch to a different model.",
    };
  }

  // Before the 403 branches: the key is fine, the plan does not include the
  // model, and "check your model access" would send the user to the keys page.
  if (isPlanRejection(raw)) {
    return {
      summary: "This model isn't included in your plan",
      remedy: "Upgrade your plan to use it, or choose another model.",
    };
  }

  // The platform's answer to a key of the wrong kind (a terminal/CodeLLM key
  // on a bot endpoint); the key itself is fine, and Settings → Models is the
  // wrong place to look.
  if (status === 403 && /not allowed for this api/i.test(text)) {
    return {
      summary: "This key isn't an AbacusAI Bot key",
      remedy:
        "Sign out in Settings → Account and sign in again to get a bot key.",
    };
  }

  if (status === 403) {
    return {
      summary: "The model provider denied access",
      remedy:
        "Check your model access in Settings → Models, or choose another model.",
    };
  }
  if (status === 401 || /api key|unauthorized/.test(text)) {
    return {
      summary: "The model provider rejected the key",
      remedy: "Check the key in Settings → Models.",
    };
  }

  if (/timed out|timeout|econnreset|network/.test(text)) {
    return {
      summary: "The model provider did not respond",
      remedy: "Try again in a moment, or switch to a different model.",
    };
  }

  if (status >= 500 || /overloaded|unavailable/.test(text)) {
    return {
      summary: "The model provider is temporarily unavailable",
      remedy: "Try again in a moment, or switch to a different model.",
    };
  }

  return {
    summary: "The model provider had a problem",
    remedy: "Try again, or switch to a different model.",
  };
}

/**
 * The sentence a provider error is actually trying to say, pulled out of the
 * JSON envelope that buries it: `429: {json}`, bare `{json}`, or JSON after
 * any prefix, with the sentence at `message`, `error.message` or `error`.
 * Prose with no envelope is returned as-is (capped), so errors nobody has
 * seen yet still say something; the JSON itself never comes back.
 */
export function readableProviderError(raw: string): string {
  const cap = (text: string): string =>
    text.length > 300 ? `${text.slice(0, 300)}…` : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}") + 1;
  // No closing brace: cut short in transit, the rest is all there is.
  const json =
    start === -1 ? "" : raw.slice(start, end > start ? end : undefined);

  if (!/"\w+"\s*:/.test(json)) return cap(raw);

  const head = raw.slice(0, start).replace(/[\s:]+$/, "");
  const sentence = envelopeSentence(json);

  return cap(
    [head.length > 0 ? `${head}:` : "", sentence]
      .filter((part) => part.length > 0)
      .join(" ")
      .replace(/:$/, "")
  );
}

/** The human words in a JSON error envelope, or "" when it carries none. */
function envelopeSentence(json: string, nested = false): string {
  let body: unknown;
  try {
    body = JSON.parse(json);
  } catch {
    // Cut short in transit: the message is still there to read.
    const message = json.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*)"/)?.[1];
    try {
      return message == null ? "" : (JSON.parse(`"${message}"`) as string);
    } catch {
      return message ?? "";
    }
  }

  const read = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (Array.isArray(value)) return read(value[0]);
    if (value == null || typeof value !== "object") return "";
    const record = value as {
      error?: unknown;
      message?: unknown;
      metadata?: { raw?: unknown; remedy_hint?: unknown };
    };
    const inner = read(record.error);
    if (inner.length > 0) return inner;
    const message = typeof record.message === "string" ? record.message : "";
    let detail =
      typeof record.metadata?.raw === "string"
        ? record.metadata.raw
        : typeof record.metadata?.remedy_hint === "string"
          ? record.metadata.remedy_hint
          : "";
    // OpenRouter relays the upstream's own envelope as a string.
    const relayed = detail.slice(
      detail.indexOf("{"),
      detail.lastIndexOf("}") + 1
    );
    if (!nested && /"\w+"\s*:/.test(relayed)) {
      detail = envelopeSentence(relayed, true);
    }
    return [message, detail].filter((part) => part.length > 0).join(" ");
  };

  return read(body);
}

/** A thrown failure that is not a provider's, in words rather than JSON. */
export function readableFailure(raw: string, provider?: string): string {
  const readable = readableProviderError(raw).trim();

  return readable.length > 0
    ? readable
    : terminalProviderMessage(raw, undefined, provider);
}
