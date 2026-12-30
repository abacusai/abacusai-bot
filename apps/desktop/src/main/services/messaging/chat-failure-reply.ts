import {
  type BillingPlan,
  paidCreditsOffer,
  paidUpgradeOnly,
  planPitch,
  planPrice,
  wallOffer,
} from "@abacus-ai/contract/billing-plan";
import {
  creditThresholdWords,
  type CreditThresholdMark,
  markPlan,
  milestoneOffer,
  tasksLeft,
} from "@abacus-ai/contract/credit-thresholds";
import { providerDisplayName } from "@abacus-ai/contract/settings";
import { SUCCESS_PITCH_MOMENT_COPY } from "@abacus-ai/contract/success-pitch";

import type { TurnRecord } from "../session/turn-ledger";
import type { ChannelWords } from "./channel-words";

/**
 * What a chat is told when a turn failed, on every platform and lane. Never
 * the raw error: provider JSON and credit-wall text reached phones, and other
 * people's chats, as the bot's reply. The pane and the log keep the real text.
 * Every line is the app's own translation (channel-words.ts) and every price,
 * credit and feature comes from the account's billing plan.
 */

/** The user's own chat on the platform, or someone they auto-reply to. */
export type ChatKind = "own" | "other";

/** The signed-in Abacus plan as last read; unknown when never read. */
export type AccountKind = "free" | "paid" | "unknown";

/** What the gateway reads off a failed turn's error event. */
export interface TurnFailure {
  code?: string;
  cause?: string;
  actions?: ReadonlyArray<{
    type: string;
    provider?: string;
    cause?: string;
    model?: string;
    label?: string;
    link?: string;
    credits?: string;
    free?: boolean;
  }>;
}

/**
 * A failure as the chat hears it. The first three are the ones whose line
 * sells a way out, which the throttle holds to once per window.
 */
export type FailureKind =
  | "cut-off"
  | "model-gone"
  | "upgrade-abacus"
  | "own-key"
  | "key-rejected"
  | "payment"
  | "verify-phone"
  | "free-pool-out"
  | "model-unavailable"
  | "connection"
  | "disk-full"
  | "timed-out"
  | "agent-exited"
  | "not-started"
  | "empty"
  | "generic";

/** Where the chat's upgrade and top-up lines point, and what they offer. */
export interface ChannelOffer {
  /** The account's own upgrade link, or the bot's upgrade page. */
  upgradeUrl: string;
  /** Where a paid account adds credits; the upgrade link when unknown. */
  topUpUrl: string;
  /** The billing plan as just read; null when it could not be. */
  billing: BillingPlan | null;
  /** The free credits wait on a phone check: where to verify it. */
  verifyUrl?: string;
}

/** AbacusAI Agent on the web. */
const ABACUS_AGENT_URL = "https://apps.abacus.ai/chatllm";

/** Where a paid account buys credits when the billing plan could not be read. */
export const ABACUS_BUY_CREDITS_URL =
  "https://apps.abacus.ai/chatllm/admin/profile?buyCredits=true";

/** The account's billing page, where a payment is checked or a plan renewed. */
const ABACUS_BILLING_URL = "https://apps.abacus.ai/chatllm/admin/profile";

const NETWORK_UNREACHABLE_CODE = "network_unreachable";

/** The empty-reply failure's cause (the agent's turn-outcome.ts): one, whoever saw it. */
const EMPTY_CAUSE = "empty";

/** A write on the computer failed for lack of space (turn-outcome.ts). */
const DISK_FULL_CAUSE = "disk_full";

/**
 * What the chat is told about a closed turn (TurnLedger), or null when the
 * turn answered. `delivered`: something already reached the chat (the reply,
 * the agent's own send, NO_REPLY), so a turn that merely ended on nothing
 * more to say needs no line. A reply that never reached the chat is told as
 * an empty one: the chat must not be left on silence.
 */
export const chatFailureOf = (
  record: Pick<TurnRecord, "kind" | "cause" | "error">,
  delivered: boolean
): TurnFailure | null => {
  switch (record.kind) {
    case "reply":
      return delivered ? null : { cause: EMPTY_CAUSE };
    case "failed": {
      const error = record.error;
      const cause = error?.cause ?? record.cause;
      if (cause === EMPTY_CAUSE && delivered) return null;
      return {
        ...(error?.code != null ? { code: error.code } : {}),
        ...(cause != null ? { cause } : {}),
        ...(error?.actions != null || error?.segmentData?.actions != null
          ? { actions: error.actions ?? error.segmentData?.actions }
          : {}),
      };
    }
    case "timed_out":
    case "agent_exited":
    case "not_started":
      return { code: record.kind };
    case "stopped":
      return null;
  }
};

/** Whose own key failed: the own-key offer, or the key to fix. */
const ownKeyAction = (error: TurnFailure) =>
  error.actions?.find((action) => action.type === "own-key-unavailable") ??
  error.actions?.find((action) => action.type === "fix-key");

/** Abacus credits are left: the way on is RouteLLM - Open, not the plan. */
const offersSwitch = (error: TurnFailure): boolean =>
  error.actions?.some((action) => action.type === "switch-to-abacus") === true;

export const failureKind = (error: TurnFailure): FailureKind => {
  const types = new Set(error.actions?.map((action) => action.type));
  // The machine's disk is full: nothing about the account or model helps.
  if (error.cause === DISK_FULL_CAUSE) return "disk-full";
  // Google cut the reply off: its own line, whatever the credits.
  if (types.has("cut-off")) return "cut-off";
  // The picked model cannot serve the turn: its own line, credits or not.
  if (types.has("model-unavailable")) return "model-gone";
  if (types.has("upgrade-abacus")) return "upgrade-abacus";
  // Free credits held for a phone check: the verify page, never a plan.
  if (types.has("verify-phone")) return "verify-phone";
  // Abacus's billing gate: never the out-of-credits line, nor a purchase.
  if (types.has("payment-required")) return "payment";
  if (error.cause === "key_invalid" && types.has("fix-key"))
    return "key-rejected";
  // Before the own-key line: a turn that sent nothing keeps its own handling
  // (no neutral line to someone else's chat), whoever's model it was.
  if (error.cause === EMPTY_CAUSE) return "empty";
  if (ownKeyAction(error)?.provider != null) return "own-key";
  // Before the sign-in line: a shut free pool reports model_unavailable too.
  if (types.has("free-pool-out")) return "free-pool-out";
  if (error.code === "model_unavailable") return "model-unavailable";
  if (error.code === NETWORK_UNREACHABLE_CODE) return "connection";
  // Endings main decides: the inactivity watchdog, the agent going away, no
  // agent taking the message.
  if (error.code === "timed_out") return "timed-out";
  if (error.code === "agent_exited") return "agent-exited";
  if (error.code === "not_started") return "not-started";
  return "generic";
};

/** Whether the line for this failure could carry the account's upgrade link. */
export const wantsUpgradeUrl = (
  error: TurnFailure,
  account: AccountKind
): boolean => {
  const kind = failureKind(error);
  if (kind === "upgrade-abacus" || kind === "model-gone")
    return account === "free";
  if (kind === "cut-off")
    return account === "free" && cutOffCause(error) === "out";
  // A model off Abacus with the Abacus credits used up: the plan is the way on.
  if (kind === "own-key" || (kind === "empty" && ownKeyAction(error) != null))
    return account === "free" && !offersSwitch(error);
  return kind === "free-pool-out" && account !== "paid";
};

/**
 * The plan on offer, its price and its whole pitch, then the link: all from
 * billing_plan (planPitch), the same lines the app's dialog lists.
 */
const offerLines = (words: ChannelWords, offer: ChannelOffer): string[] => {
  const { t, locale } = words;
  const plan = wallOffer(offer.billing);
  return [
    ...(plan != null
      ? [
          t("outcome.channel.offer", {
            plan: plan.planName,
            price: planPrice(t, plan, locale),
          }),
          ...planPitch(t, offer.billing, locale).map((line) => `- ${line}`),
        ]
      : []),
    t("outcome.channel.link", { link: plan?.url ?? offer.upgradeUrl }),
  ];
};

/**
 * A paid plan out of credits, by the one offer rule (paidCreditsOffer):
 * `topUp` (the line that sends the user to buy credits), then the next plan
 * up with its price and link when the server offers one. Basic's way on is
 * the next plan alone, so its reply is that plan's line (`upgradeOnlyKey`)
 * and no top-up. A plan billed by Apple or Google is bought in the mobile
 * app, so the line says so in place of both links.
 */
const paidOutLines = (
  words: ChannelWords,
  offer: ChannelOffer,
  topUp: string,
  upgradeOnlyKey: string
): string => {
  const { t, locale } = words;
  const paid = paidCreditsOffer(offer.billing);
  if (paid?.inMobileApp === true) return t("outcome.channel.paidMobile");
  const next = paid?.next;
  if (next?.url == null) return topUp;
  const values = {
    plan: next.planName,
    price: planPrice(t, next, locale),
    link: next.url,
  };
  return paidUpgradeOnly(paid)
    ? t(upgradeOnlyKey, values)
    : `${topUp}\n${t("outcome.channel.paidUpgrade", values)}`;
};

/** Where the Abacus credits stood when Google cut the reply off. */
const cutOffCause = (error: TurnFailure): string | undefined =>
  error.actions?.find((action) => action.type === "cut-off")?.cause;

/** What happened on a model off Abacus, by cause. */
const OWN_KEY_LEADS: Record<string, string> = {
  credit: "outcome.channel.ownKeyCredit",
  rate_limit: "outcome.channel.ownKeyRateLimit",
  gone: "outcome.channel.ownKeyGone",
  no_reply: "outcome.channel.ownKeyNoReply",
  failed: "outcome.channel.ownKeyFailed",
};

/** The local server provider: it has no key and no company. */
const LOCAL_PROVIDER = "local";

/** The model and who serves it, as the lines name them. */
const ownKeyValues = (
  words: ChannelWords,
  action: { provider?: string; label?: string } | undefined
): { provider: string; model: string } => {
  const provider =
    action?.provider === LOCAL_PROVIDER
      ? words.t("outcome.channel.localServer")
      : providerDisplayName(action?.provider ?? "");
  return { provider, model: action?.label ?? provider };
};

/** A line that starts with `lead` ("your local model server") is capitalised; a model id never is. */
const sentence = (text: string, lead: string | null): string =>
  lead != null && text.startsWith(lead)
    ? text.charAt(0).toLocaleUpperCase() + text.slice(1)
    : text;

const ownKeyLead = (words: ChannelWords, error: TurnFailure): string => {
  const action = ownKeyAction(error);
  const local = action?.provider === LOCAL_PROVIDER;
  const values = ownKeyValues(words, action);
  const credit = error.cause === "own_key_quota";
  const lead = sentence(
    words.t(
      credit
        ? "outcome.channel.ownKeyCredit"
        : (OWN_KEY_LEADS[action?.cause ?? ""] ?? "outcome.channel.ownKeyDown"),
      values
    ),
    local ? values.provider : null
  );
  // "Your X key ..." already says whose it was.
  if (
    !local &&
    action?.free !== true &&
    (credit || action?.cause === "credit" || action?.cause === "rate_limit")
  )
    return lead;
  const why = words.t(
    local
      ? "outcome.channel.ownKeyWhyLocal"
      : action?.free === true
        ? "outcome.channel.ownKeyWhyFree"
        : "outcome.channel.ownKeyWhyKey",
    values
  );
  return `${lead} ${why}`;
};

/**
 * The agent moved a message off a failed model to RouteLLM - Open: the line
 * the user's own chat hears before the answer.
 */
export const chatLineForMove = (
  words: ChannelWords,
  action: {
    provider?: string;
    label?: string;
    target?: string;
    cause?: string;
    billed?: boolean;
  }
): string => {
  const values = {
    ...ownKeyValues(words, action),
    target: action.target ?? "RouteLLM - Open",
  };
  const moved = words.t(
    action.cause === "own-key-limit"
      ? "outcome.channel.ownKeyMovedLimit"
      : "outcome.channel.ownKeyMoved",
    values
  );
  return action.billed === true
    ? `${moved} ${words.t("outcome.channel.ownKeyMovedUsesCredits", values)}`
    : moved;
};

/**
 * A job finished with no turn running: the line the user's own chat hears.
 * No command: a path or a localhost address means nothing on a phone.
 */
export const chatLineForBackgroundJob = (
  words: ChannelWords,
  cause: string | undefined
): string => {
  if (cause === "timed-out")
    return words.t("outcome.channel.backgroundTimedOut");
  return cause === "failed"
    ? words.t("outcome.channel.backgroundFailed")
    : words.t("outcome.channel.backgroundFinished");
};

/** The spend governor's lines, in the chat app: reserve began, or a limit closed the run out. */
const SPEND_LINE_KEYS = {
  budget: "chat.notice.spendBudget",
  calls: "chat.notice.spendCalls",
  time: "chat.notice.spendTime",
} as const;

export const chatLineForSpend = (
  words: ChannelWords,
  action: { type: string; cause?: string; amount?: number }
): string =>
  action.type === "credits-low"
    ? words.t("chat.notice.creditsLow", { count: action.amount ?? 0 })
    : words.t(
        SPEND_LINE_KEYS[action.cause as keyof typeof SPEND_LINE_KEYS] ??
          SPEND_LINE_KEYS.calls,
        { count: action.amount ?? 0 }
      );

/**
 * A model off Abacus did not finish: what happened and why such a model
 * fails, then the way on. Free: RouteLLM - Open while Abacus credits are left, the
 * plan once they are used up. Paid: AbacusAI Agent on the web.
 */
const ownKeyReply = (
  words: ChannelWords,
  error: TurnFailure,
  account: AccountKind,
  offer: ChannelOffer,
  repeat: boolean
): string => {
  const lead = ownKeyLead(words, error);
  if (repeat) return lead;
  if (account !== "free")
    return `${lead} ${words.t("outcome.channel.ownKeyWeb", { link: ABACUS_AGENT_URL })}`;
  return offersSwitch(error)
    ? `${lead} ${words.t("outcome.channel.ownKeySwitch")}`
    : [lead, ...offerLines(words, offer)].join("\n");
};

/**
 * The single place a failed turn becomes chat words. Someone else's chat gets
 * none of these: no error, no offer, only the gateway's neutral line. With
 * `repeat`, the offer already went to this chat inside the throttle window, so
 * the line shrinks to a reminder.
 */
export const chatReplyForFailure = (
  error: TurnFailure,
  chatKind: ChatKind,
  account: AccountKind,
  words: ChannelWords,
  offer: ChannelOffer,
  repeat = false
): string | null => {
  if (chatKind === "other") return null;
  const { t } = words;
  const reminder = t("outcome.channel.repeat", { link: offer.upgradeUrl });
  switch (failureKind(error)) {
    case "cut-off": {
      // The way on is the app's: RouteLLM - Open while Abacus credits are
      // left (a phone check first while they are held), the plan once they
      // are used up. Chat apps have no switch, so the line says where it is.
      const lead = t("outcome.channel.cutoff");
      const cause = cutOffCause(error);
      if (offer.verifyUrl != null)
        return `${lead} ${t("outcome.channel.cutoffVerify", { link: offer.verifyUrl })}`;
      if (cause === "credits")
        return `${lead} ${t("outcome.channel.cutoffSwitch")}`;
      if (cause !== "out") return lead;
      if (account !== "free")
        return `${lead} ${paidOutLines(words, offer, t("outcome.channel.cutoffTopUp", { link: offer.topUpUrl }), "outcome.channel.paidUpgrade")}`;
      return repeat ? lead : [lead, ...offerLines(words, offer)].join("\n");
    }
    case "model-gone": {
      // The picked model cannot serve the turn. With credits left the way on
      // is RouteLLM - Open, picked in the app (chat apps have no switch);
      // with them used up, the plan.
      const gone = error.actions?.find(
        (action) => action.type === "model-unavailable"
      );
      const model = gone?.label ?? gone?.model ?? "";
      const creditsOut =
        error.actions?.some((action) => action.type === "upgrade-abacus") ===
        true;
      // A paying account is never sent the free plan's upgrade reminder, as
      // in the cut-off branch above.
      if (creditsOut)
        return account !== "free"
          ? `${t("outcome.channel.unavailableOut", { model })} ${paidOutLines(words, offer, t("outcome.channel.paidOut", { link: offer.topUpUrl }), "outcome.channel.paidUpgradeOnly")}`
          : repeat
            ? reminder
            : [
                t("outcome.channel.unavailableOut", { model }),
                ...offerLines(words, offer),
              ].join("\n");
      if (gone?.cause !== "plan")
        return t(
          gone?.cause === "down"
            ? "outcome.channel.unavailableDown"
            : "outcome.channel.unavailable",
          { model }
        );
      // Said again inside the throttle window: the line without the offer.
      if (repeat) return t("outcome.channel.unavailablePlan", { model });
      return account === "free"
        ? [
            t("outcome.channel.unavailablePlan", { model }),
            ...offerLines(words, offer),
          ].join("\n")
        : `${t("outcome.channel.unavailablePlan", { model })} ${t("outcome.channel.link", { link: offer.upgradeUrl })}`;
    }
    case "upgrade-abacus": {
      // Why the credit gate refused, when the agent could tell.
      const expired =
        error.actions?.find((action) => action.type === "upgrade-abacus")
          ?.cause === "expired";
      // An account never read is worded like a paid one: no plan to sell.
      if (account !== "free") {
        const paid = paidCreditsOffer(offer.billing);
        return repeat
          ? paid?.inMobileApp === true
            ? t("outcome.channel.paidMobile")
            : t("outcome.channel.repeat", {
                // Basic's reminder links its next plan, never a top-up.
                link: paidUpgradeOnly(paid) ? paid.next.url : offer.topUpUrl,
              })
          : paidOutLines(
              words,
              offer,
              t("outcome.channel.paidOut", { link: offer.topUpUrl }),
              "outcome.channel.paidOutUpgrade"
            );
      }
      if (repeat) return reminder;
      return [
        t(expired ? "outcome.channel.expired" : "outcome.channel.wall"),
        ...offerLines(words, offer),
      ].join("\n");
    }
    case "own-key":
      return ownKeyReply(words, error, account, offer, repeat);
    case "payment":
      return t(
        error.actions?.find((action) => action.type === "payment-required")
          ?.cause === "lapsed"
          ? "outcome.channel.paymentLapsed"
          : "outcome.channel.payment",
        { link: ABACUS_BILLING_URL }
      );
    case "verify-phone": {
      const verify = error.actions?.find(
        (action) => action.type === "verify-phone"
      );
      // The agent always names the page (the server's, else its default).
      const link = verify?.link;
      if (link == null) return t("outcome.channel.generic");
      return verify?.credits != null
        ? t("outcome.channel.verifyPhone", { credits: verify.credits, link })
        : t("outcome.channel.verifyPhoneNoCount", { link });
    }
    case "key-rejected":
      return t("outcome.channel.ownKeyRejected", {
        provider: providerDisplayName(ownKeyAction(error)?.provider ?? ""),
      });
    case "free-pool-out":
      if (account === "paid") return t("outcome.channel.generic");
      if (repeat) return reminder;
      return [t("outcome.channel.busy"), ...offerLines(words, offer)].join(
        "\n"
      );
    case "model-unavailable":
      return t("outcome.channel.notSignedIn");
    case "connection":
      return t("outcome.channel.connection");
    case "disk-full":
      return t("outcome.channel.diskFull");
    case "timed-out":
      return t("outcome.channel.timedOut");
    case "agent-exited":
      return t("outcome.channel.agentExited");
    case "not-started":
      return t("outcome.channel.notStarted");
    case "empty":
      // A model off Abacus that sent nothing: whose it was and the way on.
      return ownKeyAction(error) != null
        ? ownKeyReply(words, error, account, offer, false)
        : t("outcome.channel.empty");
    case "generic":
      return t("outcome.channel.generic");
  }
};

/**
 * A milestone crossed (credit-thresholds.ts), in the user's own chat: the
 * card's words for the plan the watch stamped on the mark, as of the read that
 * crossed it, then the plan's way on. The free plan hears its whole upgrade
 * pitch and link; a paid plan its offer (paidCreditsOffer): Basic's next plan
 * with the whole pitch, the top-up and next plan (paidOutLines), or the mobile
 * app. Null when a paid plan's offer is not known: nothing is said rather
 * than a link labelled as something it is not.
 */
export const chatLineForCreditThreshold = (
  words: ChannelWords,
  mark: CreditThresholdMark,
  link: string,
  billing: BillingPlan | null = null,
  /** AbacusAI Bot's WhatsApp number: the plan works fully in the ChatLLM app on their phone. */
  mobileApp = false
): string | null => {
  const { t } = words;
  const left = Math.max(0, mark.granted - mark.used);
  const count = tasksLeft(left, mark.perTask);
  const offer = milestoneOffer(markPlan(mark), billing);
  if (offer.plan === "paid" && offer.offer == null) return null;
  const { title, lines } = creditThresholdWords(
    t,
    words.locale,
    mark.reached,
    { left, total: mark.granted },
    count != null ? { count, kind: mark.kind } : null,
    undefined,
    offer
  );
  const pitch = { upgradeUrl: link, topUpUrl: link, billing };
  if (offer.plan === "paid") {
    const paid = offer.offer!;
    // Basic's way on is the next plan alone, pitched as the free plan's is.
    const nextOnly: boolean = paidUpgradeOnly(paid);
    const way = paid.inMobileApp
      ? [t("outcome.channel.milestoneMobile")]
      : nextOnly
        ? offerLines(words, pitch)
        : [
            // Not Basic's next plan alone, so the offer has its top-up.
            paidOutLines(
              words,
              pitch,
              t("outcome.channel.milestoneTopUp", { link: paid.topUpUrl! }),
              "outcome.channel.paidUpgradeOnly"
            ),
          ];
    return [title, ...lines, ...way].join("\n");
  }
  // The plan's whole pitch, as every upgrade line carries it; the link last.
  return [
    title,
    ...lines,
    ...offerLines(words, pitch).slice(0, -1),
    ...(mobileApp ? [t("outcome.channel.mobileApp")] : []),
    t("outcome.channel.link", { link }),
  ].join("\n");
};

/**
 * Routines stopped for want of credits, said once in the user's own chat:
 * that they wait and cost nothing, then the way on, as the wall's own lines.
 */
export const chatLineForRoutinesOnHold = (
  words: ChannelWords,
  link: string,
  billing: BillingPlan | null
): string => {
  const offer = { upgradeUrl: link, topUpUrl: link, billing };
  const paid = paidCreditsOffer(billing);
  return [
    words.t("outcome.channel.routinesOnHold"),
    ...(paid != null
      ? [
          paidOutLines(
            words,
            offer,
            words.t("outcome.channel.routinesTopUp", {
              link: paid.topUpUrl ?? link,
            }),
            "outcome.channel.paidUpgradeOnly"
          ),
        ]
      : offerLines(words, offer)),
  ].join("\n");
};

/**
 * The success pitch in the user's own chat app, once ever after they praised
 * a result: glad it worked, the plan's whole pitch with its price, the link,
 * and that it will not be said there again.
 */
export const chatLineForSuccessPitch = (
  words: ChannelWords,
  link: string,
  billing: BillingPlan | null
): string =>
  [
    words.t(SUCCESS_PITCH_MOMENT_COPY.reaction),
    ...offerLines(words, { upgradeUrl: link, topUpUrl: link, billing }),
    words.t("successPitch.chat.once"),
  ].join("\n");

/**
 * What the user's own chat hears when a turn in someone else's chat failed:
 * who went unanswered, and the same line their own chat would have had.
 */
export const contactFailureNotice = (
  words: ChannelWords,
  contactName: string | null,
  ownLine: string,
  kind?: FailureKind
): string => {
  const name =
    contactName != null && contactName.trim().length > 0
      ? contactName.trim()
      : words.t("outcome.channel.someone");
  // Nothing went out to them, not even the neutral line: the user decides.
  if (kind === "empty")
    return words.t("outcome.channel.contactEmpty", { name });
  return ownLine === words.t("outcome.channel.generic")
    ? words.t("outcome.channel.contactFailedGeneric", { name })
    : `${words.t("outcome.channel.contactFailed", { name })} ${ownLine}`;
};

/** How long a chat waits before it hears the full offer again. */
export const FAILURE_REPLY_WINDOW_MS = 6 * 60 * 60_000;

/**
 * Gateway-lifetime memory of what each chat was already told, so a run of
 * failures does not turn into a run of sales pitches.
 */
export class FailureReplyThrottle {
  private readonly offered = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * Whether this chat already had the full line for this kind inside the
   * window. Only offers are throttled; the sign-in, connection and generic
   * lines are short already and go every time.
   */
  repeat(chatKey: string, kind: FailureKind): boolean {
    if (
      kind === "model-unavailable" ||
      kind === "generic" ||
      kind === "connection" ||
      kind === "key-rejected" ||
      kind === "verify-phone" ||
      kind === "timed-out" ||
      kind === "agent-exited" ||
      kind === "not-started" ||
      kind === "empty"
    )
      return false;
    return !this.claim(this.offered, `${chatKey}:${kind}`);
  }

  private claim(seen: Map<string, number>, key: string): boolean {
    const at = this.now();
    const last = seen.get(key);
    if (last != null && at - last < FAILURE_REPLY_WINDOW_MS) return false;
    seen.set(key, at);
    return true;
  }
}
