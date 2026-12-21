import type { BillingPlan } from "@abacus-ai/contract/billing-plan";
import { funnelDetail } from "@abacus-ai/contract/funnel";

import { reportFunnelStep } from "../debug-sync/funnel-beacon";

/**
 * The A/B tests this build can show, listed on every billing_plan read
 * (`experiments`). The server answers each one's arm for a free account
 * (`arms`), from a config row: a test it does not run, an older server, or a
 * plan not yet read is arm "a", today's behaviour. One word per test: the
 * server's reply keys are camel-cased.
 */
export const APP_TESTS = ["resultcard", "routines", "sites"] as const;
export type AppTest = (typeof APP_TESTS)[number];
export type AppTestArm = "a" | "b";

type Arms = Partial<Record<AppTest, AppTestArm>>;

let account: string | null = null;
let latestRead = 0;
let arms: Arms = {};
let startSites: ((key: string) => void) | undefined;

export const setSitesTestStarter = (start?: (key: string) => void): void => {
  startSites = start;
};

/** A credential change, payment hold or upgrade invalidates even in-flight reads. */
export const setAppTestAccount = (key: string | null): void => {
  if (key != null && account === key) return;
  account = key;
  latestRead++;
  arms = {};
};

/** Only a read started on this free account may replace its assignments. */
export const beginAppTestRead = () => ++latestRead;

export const noteAppTestArms = (
  plan: BillingPlan,
  request: number
): boolean => {
  if (request !== latestRead || account == null) return false;
  const next: Arms = {};
  if (plan.current?.plan === "free") {
    for (const test of APP_TESTS) {
      const arm = plan.arms?.[test];
      if (arm === "a" || arm === "b") next[test] = arm;
    }
  }
  for (const test of APP_TESTS)
    if (next[test] != null && next[test] !== arms[test])
      reportFunnelStep("ab_arm", funnelDetail(`${test}_${next[test]}`));
  if (next.sites === "b" && arms.sites !== "b") startSites?.(account);
  arms = next;
  return true;
};

export const appTestArm = (test: AppTest): AppTestArm => arms[test] ?? "a";

/** Tests only. */
export const setAppTestArmsForTests = (next: Arms): void => {
  setAppTestAccount(null);
  arms = next;
};
