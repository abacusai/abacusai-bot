import type { BillingPlan, UpgradeSrc } from "@abacus-ai/contract/billing-plan";
import type {
  FeatureIntroAccountStep,
  OnboardingOfferAccountStep,
} from "@abacus-ai/contract/funnel";

import { credentialFor } from "../config/settings";
import { abacusApiCall } from "./abacus-connector-service";
import { abacusAppHost } from "./abacus-host";
import {
  APP_TESTS,
  appTestArm,
  beginAppTestRead,
  noteAppTestArms,
  setAppTestAccount,
} from "./app-tests";
import { reportRoutineCount } from "./free-limits";

/**
 * The account's own upgrade page: a one-time link the platform binds to the
 * signed-in user, live for 30 minutes (asking again while it is live returns
 * the same one). Null when the account has no upgrade offer, such as a paid
 * plan, or when signed out; the bot's own upgrade page when the call fails.
 */

/**
 * The bot's own upgrade page on the app host: it signs the user in and makes
 * their checkout itself. What every surface falls back to when no one-time
 * link could be minted (offline, a slow proxy), never the chat product's
 * plans page.
 */
export const botUpgradePage = (src: UpgradeSrc): string => {
  const url = new URL("/bot/link/upgrade", abacusAppHost());
  url.searchParams.set("src", src);
  return url.toString();
};

/** The surface AbacusAI Bot's WhatsApp number tags its upgrade links with. */
export const WHATSAPP_UPGRADE_SRC = "whatsapp";

/** Well inside the link's life, so a cached link is never a dead one. */
const UPGRADE_URL_TTL_MS = 60_000;

let cached: {
  key: string;
  src: UpgradeSrc;
  url: string | null;
  at: number;
} | null = null;

export const fetchUpgradeUrl = async (
  /** The screen the link is opened from; the platform counts upgrades by it. */
  src: UpgradeSrc = "app",
  /** A held sign-in's key, in place of the stored one. */
  heldKey?: string
): Promise<string | null> => {
  const key = heldKey ?? credentialFor("ABACUS_API_KEY");
  if (key.length === 0) return null;
  if (
    cached != null &&
    cached.key === key &&
    cached.src === src &&
    Date.now() - cached.at < UPGRADE_URL_TTL_MS
  )
    return cached.url;
  const { ok, result } = await abacusApiCall(
    "_createAbacusbotUpgradeLink",
    "GET",
    { src },
    undefined,
    heldKey
  );
  // Offline or refused: the bot's own page, never no link at all. Not
  // cached, so the next ask mints again once the network is back.
  if (!ok) return botUpgradePage(src);
  const url =
    result != null && typeof result === "object"
      ? (result as Record<string, unknown>).url
      : null;
  const link =
    typeof url === "string" && url.startsWith("https://") ? url : null;
  cached = { key, src, url: link, at: Date.now() };
  return link;
};

/**
 * The signed-in account's plan, credits and upgrade paths: with `upgrade`, a
 * free account's upgrades carry its own one-time Basic and Pro links (minted
 * only then). Null when signed out, when the platform offers none, or when
 * the call fails.
 */
export const fetchBillingPlan = async (
  upgrade: boolean,
  /** A held sign-in's key, in place of the stored one. */
  heldKey?: string,
  /** The surface the upgrade links are for ("whatsapp"); the server's default otherwise. */
  src?: string,
  verifyingLimit = false
): Promise<BillingPlan | null> => {
  if (heldKey != null) setAppTestAccount(null);
  const key = heldKey ?? credentialFor("ABACUS_API_KEY");
  const request = beginAppTestRead();
  const query = {
    ...(upgrade ? { includeUpgradeLinks: true } : {}),
    ...(src != null ? { src } : {}),
    experiments: APP_TESTS.join(","),
  };
  const { ok, result } = await abacusApiCall(
    "_getAbacusbotBillingPlan",
    "GET",
    query,
    verifyingLimit ? 5000 : undefined,
    key
  );
  if (!ok || result == null || typeof result !== "object") return null;
  const plan = result as BillingPlan;
  if (heldKey != null) return plan;
  if (key !== credentialFor("ABACUS_API_KEY")) return null;
  const accepted = noteAppTestArms(plan, request);
  if (accepted && plan.current?.plan === "free" && plan.arms?.routines != null)
    reportRoutineCount();
  // A limit check must never use a superseded reply.
  return verifyingLimit && !accepted ? null : plan;
};

/** Require a fresh, explicit free-plan verdict before refusing work. */
export const confirmFreeLimit = async (
  test: "routines" | "sites"
): Promise<boolean> => {
  const plan = await fetchBillingPlan(false, undefined, undefined, true).catch(
    () => null
  );
  return (
    plan?.current?.plan === "free" &&
    plan.arms?.[test] === "b" &&
    appTestArm(test) === "b"
  );
};

/**
 * Records a step of the onboarding offer on the signed-in account, which the
 * platform counts. Fire and forget: onboarding never waits
 * on it, and a lost step is not retried.
 */
export const reportOnboardingOffer = (
  step: OnboardingOfferAccountStep
): void => {
  void abacusApiCall(
    "_logAbacusbotOnboardingOffer",
    "POST",
    { step },
    10_000
  ).catch(() => {});
};

/**
 * A feature intro's step on the account: the platform stops offering the
 * feature once it was shown. Fire and forget, like the offer's.
 */
export const reportFeatureIntro = (
  feature: string,
  step: FeatureIntroAccountStep
): void => {
  if (feature.length === 0) return;
  void abacusApiCall(
    "_logAbacusbotFeatureIntro",
    "POST",
    { feature, step },
    10_000
  ).catch(() => {});
};

/**
 * A launched feature's use on the account, counted per user: the step, and
 * its detail only when it is a short code. Fire and forget.
 */
export const reportFeatureStep = (
  feature: string,
  step: string,
  detail: string
): void => {
  const code = detail.toLowerCase();
  void abacusApiCall(
    "_logAbacusbotFeatureStep",
    "POST",
    {
      feature,
      step,
      ...(/^[a-z][a-z0-9_]{0,23}$/.test(code) && { detail: code }),
    },
    10_000
  ).catch(() => {});
};
