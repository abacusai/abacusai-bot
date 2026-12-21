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

let arms: Partial<Record<AppTest, AppTestArm>> = {};

/** The arms in a billing_plan reply, kept for this run; each new one is reported once. */
export const noteAppTestArms = (plan: BillingPlan | null): void => {
  if (plan == null) return;
  const next: Partial<Record<AppTest, AppTestArm>> = {};
  for (const test of APP_TESTS) {
    const arm = plan.arms?.[test];
    if (arm === "a" || arm === "b") next[test] = arm;
  }
  for (const test of APP_TESTS)
    if (next[test] != null && next[test] !== arms[test])
      reportFunnelStep("ab_arm", funnelDetail(`${test}_${next[test]}`));
  arms = next;
};

/** This account's arm of `test`: "a" until the server says otherwise. */
export const appTestArm = (test: AppTest): AppTestArm => arms[test] ?? "a";

/** Tests only. */
export const setAppTestArmsForTests = (
  next: Partial<Record<AppTest, AppTestArm>>
): void => {
  arms = next;
};
