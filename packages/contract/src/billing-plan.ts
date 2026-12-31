import { NOTHING_PRESENTED } from "./deliverables";

/**
 * The account's plan, credits and ways up, as the platform's billing plan
 * call reads them live, and the words every surface builds from it: the
 * credit wall's card in the app and the chat apps' reply. Prices, credits
 * and features come from here, never from a string in the app.
 */

/**
 * Where an upgrade link was opened from, sent with the link so the platform
 * can tell which screen leads to upgrades. `app` is any screen that does not
 * say (and what older builds send).
 */
export const UPGRADE_SRCS = [
  "app",
  "channel",
  "whatsapp",
  "credit_wall",
  "connectors",
  "own_key",
  "chat_credits",
  "chat_notice",
  "free_lane",
  "payment_lapsed",
  "payment_no_plan",
  "feature_limit",
  "model_locked",
  "credits_card",
  "low_credits",
  "success_pitch",
  "turn_credits",
  "paid_feature",
  "onboarding",
  "app_routines",
  "settings",
  "web_tab",
  "big_task",
  "keep_running",
  "retry_top_model",
  "free_model_down",
  // Screens that shared a value before: the free plan's milestone card (was
  // low_credits), the wall's card in a chat (was chat_credits, or credit_wall
  // in a read-only chat), and the picker and retry offer (both model_locked).
  // The platform knows each by name; older builds keep theirs.
  "credits_milestone",
  "wall_card",
  "model_picker",
  "retry_offer",
  // The card under a reply where the user asked about plans (success-pitch.ts plan_ask).
  "plan_ask",
] as const;

export type UpgradeSrc = (typeof UPGRADE_SRCS)[number];

/** The screens that sell the plan's models (model_locked before they split): their pitch leads with the models. */
export const MODEL_UPGRADE_SRCS: readonly UpgradeSrc[] = [
  "model_locked",
  "model_picker",
  "retry_offer",
];

/** A plan the account could be on: its price, monthly credits and what it gives. */
export interface BillingPlanTier {
  plan: string;
  planName: string;
  priceText: string;
  /** The first month's price and the monthly one, and what the first month is off (absent from older servers). */
  firstMonthPriceCents?: number;
  priceCents?: number;
  percentOff?: number;
  /** The credits a promoted first month grants; the monthly credits without a promotion (absent from older servers). */
  firstMonthCredits?: number;
  features: string[];
}

/** The account's plan, credits and ways up. */
export interface BillingPlan {
  current: {
    /** The plan's id ("free", "go", "basic", ...); absent from older servers. */
    plan?: string;
    planName: string;
    creditsRemaining: number | null;
    creditsGranted: number | null;
    freeTierExpiresAt: string | null;
  };
  plans: (BillingPlanTier & { creditsPerMonth: number; current: boolean })[];
  /** Each with the link to it, or null when it is bought in the mobile app. */
  upgrades: (BillingPlanTier & { url: string | null })[];
  topUpUrl: string | null;
  upgradeInMobileApp: boolean;
  /**
   * A Basic account in the treatment arm of the server's bot retention
   * experiment (abacusaibot_retention_pct): the 80% and 95% cards offer
   * `topUpUrl` as well as the next plan. Absent from older servers, and false
   * for everyone else: Basic is otherwise never sold credits.
   */
  basicTopUp?: boolean;
  /**
   * The paid plans' leading models, each by its Abacus catalog id (absent from
   * older servers). Models are picked by these ids, never by parsing the
   * pitch's feature line, which is marketing text.
   */
  topModels?: PlanTopModel[];
  /**
   * A free account's arm of each A/B test the app listed (`experiments`) and
   * the server runs; absent from older servers (main's app-tests.ts).
   */
  arms?: Record<string, string>;
}

/** One of the paid plans' leading models. */
export interface PlanTopModel {
  /** The id the Abacus model list uses ("claude-opus-5-5"). */
  id: string;
  /** What the plan's pitch calls it. */
  name: string;
  /** It can drive an agent loop (the model list's flag of the same name). */
  agentic?: boolean;
}

/** The picker's ids (`abacus/<id>`) of the paid plans' leading models; empty when unread. */
export const planTopModelIds = (
  billing: Pick<BillingPlan, "topModels"> | null | undefined
): string[] => (billing?.topModels ?? []).map((model) => `abacus/${model.id}`);

/** A translation function: i18next's in the app, the locale files' in main. */
export type PlanT = (
  key: string,
  values?: Record<string, string | number>
) => string;

/** Dollars in the reader's locale: "$7", "7 $", "US$ 7,50". */
export const formatUsd = (cents: number, locale: string): string =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);

/**
 * A plan's price as the wall says it: a first-month promotion leads with
 * the promo and then the monthly price, so the promo never reads as the
 * price every month. The server's own text when it sends no amounts.
 */
export function planPrice(
  t: PlanT,
  tier: BillingPlanTier,
  locale: string
): string {
  const { firstMonthPriceCents: first, priceCents: monthly } = tier;
  if (first != null && monthly != null && first < monthly)
    return t("outcome.plan.introPrice", {
      first: formatUsd(first, locale),
      monthly: formatUsd(monthly, locale),
    });
  if (monthly != null)
    return t("outcome.plan.monthlyPrice", {
      monthly: formatUsd(monthly, locale),
    });
  return tier.priceText;
}

/**
 * The credits a plan's promoted first month grants, when they are fewer than
 * its monthly credits; null otherwise: no promotion, an older server, or the
 * account's own plan, whose first month is behind it. Every line that states
 * a plan's credits reads this, so none promises the monthly figure for a first
 * month that grants less.
 */
export const firstMonthCredits = (
  tier: { firstMonthCredits?: number; current?: boolean } | null | undefined,
  monthly: number
): number | null => {
  const first = tier?.firstMonthCredits;
  return tier?.current !== true && first != null && first < monthly
    ? first
    : null;
};

/** The plan the wall offers: the first upgrade the account has. */
export const wallOffer = (
  billing: BillingPlan | null
): (BillingPlanTier & { url: string | null }) | null =>
  billing?.upgrades[0] ?? null;

/** A link the app may open: the server's, and only over https. */
export const httpsUrl = (url: string | null | undefined): string | null =>
  url != null && url.startsWith("https://") ? url : null;

/**
 * A paid plan's way on once its credits are used up, keyed off the plan the
 * server names: Basic moves up to the next plan only (it is never sold
 * credits, unless the server's `basicTopUp` says this account is offered
 * them); every other paid plan gets its top-up and the next plan up with
 * its price and features; a plan billed by Apple or Google gets the mobile
 * app, where both are bought. Null for a free account, a plan an older server
 * does not name, an unread plan, or one the server offers nothing to: the
 * surface then keeps what it did before. Every out-of-credits surface reads
 * this one rule.
 */
export interface PaidCreditsOffer {
  topUpUrl: string | null;
  next: (BillingPlanTier & { url: string | null }) | null;
  inMobileApp: boolean;
}

export const paidCreditsOffer = (
  billing: BillingPlan | null | undefined
): PaidCreditsOffer | null => {
  const plan = billing?.current.plan;
  if (billing == null || plan == null || plan === "free") return null;
  const next = billing.upgrades[0] ?? null;
  if (billing.upgradeInMobileApp)
    return {
      topUpUrl: null,
      next: next != null ? { ...next, url: null } : null,
      inMobileApp: true,
    };
  const topUpUrl =
    plan === "basic" && billing.basicTopUp !== true
      ? null
      : httpsUrl(billing.topUpUrl);
  const nextUrl = httpsUrl(next?.url);
  if (topUpUrl == null && nextUrl == null) return null;
  return {
    topUpUrl,
    next: next != null && nextUrl != null ? { ...next, url: nextUrl } : null,
    inMobileApp: false,
  };
};

/**
 * The offer is the next plan alone (Basic's): every surface shows it the way
 * it shows the free plan's upgrade, with the same dialog and cards.
 */
export const paidUpgradeOnly = (
  offer: PaidCreditsOffer | null | undefined
): offer is PaidCreditsOffer & {
  next: BillingPlanTier & { url: string };
} =>
  offer != null &&
  !offer.inMobileApp &&
  offer.topUpUrl == null &&
  offer.next?.url != null;

/**
 * Whether the account's current plan renews its credits every month, as
 * the server says. The free plan never does: its credits are a one-time
 * grant, whatever its plan row lists.
 */
export const creditsRenewMonthly = (billing: BillingPlan | null): boolean =>
  billing?.plans.some(
    (plan) => plan.current && plan.plan !== "free" && plan.creditsPerMonth > 0
  ) === true;

/** How many of the plan's leading models a pitch names. */
const TOP_MODEL_COUNT = 4;
const TOP_MODELS_FEATURE = "top models including ";

/**
 * The plan's leading models as its pitch names them, read from its feature
 * line; empty without one. For the words of the pitch only: picking a model
 * goes by `planTopModelIds`.
 * Plain string splits: the line is the server's, and a backtracking pattern
 * over it could be made slow.
 */
export const planTopModelNames = (features: readonly string[]): string[] => {
  for (const feature of features) {
    const line = feature.trim();
    if (!line.toLowerCase().startsWith(TOP_MODELS_FEATURE)) continue;
    return line
      .slice(TOP_MODELS_FEATURE.length)
      .split(",")
      .flatMap((part) => part.split(" and "))
      .map((name) => name.trim())
      .filter((name) => name.length > 0)
      .slice(0, TOP_MODEL_COUNT);
  }
  return [];
};

const planTopModels = (
  features: readonly string[],
  locale: string,
  lead?: string
): string | null => {
  const listed = planTopModelNames(features);
  // A moment that names one top model shows it first, never cut off by the count.
  const names =
    lead != null && lead.length > 0
      ? [lead, ...listed.filter((name) => name !== lead)].slice(
          0,
          TOP_MODEL_COUNT
        )
      : listed;
  if (names.length === 0) return null;
  // A list with "and": the unit list has no separator in Turkish, Japanese,
  // Korean and Chinese, so the names ran together there.
  return new Intl.ListFormat(locale, {
    style: "long",
    type: "conjunction",
  }).format(names);
};

const APP_PROJECTS_FEATURE = " projects a month";

/**
 * How many app projects a month the plan's apps feature line names ("...: 3
 * projects a month"); null without one. Plain string reads, as above.
 */
const planAppProjects = (features: readonly string[]): number | null => {
  for (const feature of features) {
    const line = feature.trim().toLowerCase();
    if (!line.endsWith(APP_PROJECTS_FEATURE)) continue;
    const words = line.slice(0, -APP_PROJECTS_FEATURE.length).split(/[\s:]+/);
    const count = Number(words.at(-1));
    return Number.isInteger(count) && count > 0 ? count : null;
  }
  return null;
};

/** The lines of a plan's pitch (locale keys `outcome.pitch.<line>`). */
export type PitchLine =
  | "credits"
  | "models"
  | "media"
  | "agents"
  | "connectors"
  | "apps";

export const PITCH_LINES: readonly PitchLine[] = [
  "credits",
  "models",
  "media",
  "agents",
  "connectors",
  "apps",
];

/**
 * Every line of the offered plan's pitch, in the reader's language and in
 * `order`: its monthly credits against the current plan's (after a promoted
 * first month's, when it grants fewer), the leading models
 * its feature line names, the app projects a month its apps line names, and
 * what it gives. Credits, models and projects come from billing_plan, so the
 * app names no figure or model of its own; a line it cannot read is left out
 * rather than guessed, and the apps line drops only its count.
 */
/**
 * A plan's monthly credits against another's, to one decimal ("1.5", never a
 * rounded "2"); null when it is not at least half as many again.
 */
export const creditsTimes = (
  credits: number | null | undefined,
  against: number | null | undefined,
  locale: string
): string | null => {
  if (credits == null || against == null || against <= 0) return null;
  const times = Math.round((credits / against) * 10) / 10;
  return times >= 1.5
    ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(times)
    : null;
};

export function planPitch(
  t: PlanT,
  billing: BillingPlan | null,
  locale: string,
  order: readonly PitchLine[] = PITCH_LINES,
  /** A top model the moment names (a retry on it): first in the models line. */
  leadModel?: string
): string[] {
  const offer = wallOffer(billing);
  const number = (value: number) =>
    new Intl.NumberFormat(locale).format(Math.round(value));
  const monthly = billing?.plans.find(
    (plan) => plan.plan === offer?.plan
  )?.creditsPerMonth;
  const current = billing?.plans.find((plan) => plan.current);
  const free =
    current?.creditsPerMonth ?? billing?.current.creditsGranted ?? null;
  // A paid plan's credits are measured against its own plan, never "free".
  const currentPlan = current?.plan ?? billing?.current.plan;
  const against =
    currentPlan != null && currentPlan !== "free"
      ? (current?.planName ?? billing?.current.planName ?? null)
      : null;
  const times = creditsTimes(monthly, free, locale);
  const first = monthly != null ? firstMonthCredits(offer, monthly) : null;
  const models =
    offer != null ? planTopModels(offer.features, locale, leadModel) : null;
  const projects = offer != null ? planAppProjects(offer.features) : null;
  const line = (name: PitchLine): string | null => {
    switch (name) {
      case "credits":
        if (monthly == null) return null;
        const multiple = times != null;
        return t(
          first != null
            ? multiple
              ? against != null
                ? "outcome.pitch.introCreditsVsPlan"
                : "outcome.pitch.introCredits"
              : "outcome.pitch.introCreditsOnly"
            : multiple
              ? against != null
                ? "outcome.pitch.creditsVsPlan"
                : "outcome.pitch.credits"
              : "outcome.pitch.creditsOnly",
          {
            credits: number(monthly),
            times: times ?? "",
            ...(first != null ? { first: number(first) } : {}),
            ...(against != null ? { plan: against } : {}),
          }
        );
      case "models":
        return models != null ? t("outcome.pitch.models", { models }) : null;
      case "apps":
        return projects != null
          ? t("outcome.pitch.appsProjects", { count: projects })
          : t("outcome.pitch.apps");
      default:
        return t(`outcome.pitch.${name}`);
    }
  };
  return order
    .map(line)
    .filter((text): text is string => text != null && text.length > 0);
}

/** Successful tool replies that show the upgrade card without another model call. */
export const FREE_LIMIT_PREFIX = {
  routines: "[paid_feature:routines]",
  sites: `${NOTHING_PRESENTED} [paid_feature:sites]`,
} as const;
export type FreeLimit = keyof typeof FREE_LIMIT_PREFIX;
export const freeLimitOf = (text: string): FreeLimit | null =>
  text.startsWith(FREE_LIMIT_PREFIX.routines)
    ? "routines"
    : text.startsWith(FREE_LIMIT_PREFIX.sites)
      ? "sites"
      : null;
