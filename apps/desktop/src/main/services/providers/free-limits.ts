import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { writeFileAtomicSync } from "@abacus-ai/agent/atomic-file";
import { OPENLLM_ID, type AbacusPlanTier } from "@abacus-ai/contract/models";

import type { CronJob } from "../agent-tools/cron-store";
import { reportFunnelStep } from "../debug-sync/funnel-beacon";
import { appTestArm } from "./app-tests";

const WEEK = 7 * 24 * 60 * 60_000;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

// On a free account a null routine pin is the plan router. Other providers
// (including OpenRouter) run on the user's own credentials.
export const onAbacus = (model: string | null): boolean =>
  model == null || model === OPENLLM_ID || model.startsWith("abacus/");

export const limited = (
  test: "routines" | "sites",
  tier: AbacusPlanTier
): boolean => tier === "free" && appTestArm(test) === "b";

export const routineCount = (
  jobs: readonly CronJob[],
  model: (job: CronJob) => string | null
): number =>
  jobs.filter(
    (job) =>
      job.runner !== "hosted" &&
      job.serverId == null &&
      (job.runAt == null || job.enabled || job.pausedBy != null) &&
      onAbacus(model(job))
  ).length;

export const routineOverFreeLimit = (
  tier: AbacusPlanTier,
  model: string | null,
  count: () => number
): boolean => {
  return limited("routines", tier) && onAbacus(model) && count() >= 1;
};

let reportCount: (() => void) | undefined;
export const setRoutineReporter = (report: () => void): void => {
  reportCount = report;
};
export const reportRoutineCount = (): void => reportCount?.();

/** False refuses, true has nothing to record, otherwise settle after delivery. */
export type SiteAdmission = boolean | ((accepted: boolean) => void);

/** One local history per account. Keep old folders so edits never restart the clock. */
export class FreeLimitHistory {
  private sites = new Map<string, number>();
  private reportedDay?: string;
  // Concurrent handoffs of the same folder share one pending slot.
  private pending = new Map<string, number>();

  constructor(private readonly file: string) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, "utf8"));
      for (const [id, at] of Object.entries(saved.sites))
        if (typeof at === "number") this.sites.set(id, at);
      this.reportedDay = saved.reportedDay;
    } catch {
      // No history yet.
    }
  }

  private save(): void {
    try {
      writeFileAtomicSync(
        this.file,
        JSON.stringify({
          sites: Object.fromEntries(this.sites),
          reportedDay: this.reportedDay,
        })
      );
    } catch {
      // Keep counting in memory if the profile cannot be written.
    }
  }

  report(count: () => number): void {
    const day = new Date().toISOString().slice(0, 10);
    if (this.reportedDay === day) return;
    let n: number;
    try {
      n = count();
    } catch {
      // A failed store read must not prevent billing from returning the plan.
      return;
    }
    this.reportedDay = day;
    this.save();
    reportFunnelStep(
      "routine_count",
      `routines_${appTestArm("routines")}_${n >= 3 ? "3plus" : n}`
    );
  }

  /** A batch is all or nothing. A BYO-created folder stays editable for free. */
  reserve(
    dirs: string[],
    tier: AbacusPlanTier,
    model: string | null,
    now = Date.now()
  ): SiteAdmission {
    if (!limited("sites", tier)) return true;
    const fresh = new Set<string>();
    for (const dir of dirs) {
      let root = path.resolve(dir);
      try {
        root = fs.realpathSync.native(root);
      } catch {
        // Use the resolved path if the filesystem cannot canonicalize it.
      }
      const id = hash(process.platform === "win32" ? root.toLowerCase() : root);
      if (!this.sites.has(id)) fresh.add(id);
    }
    if (fresh.size === 0) return true;
    const billable = onAbacus(model);
    const used = [...this.sites.values()].filter(
      (at) => at !== 0 && at > now - WEEK
    ).length;
    if (billable && used + new Set([...this.pending.keys(), ...fresh]).size > 2)
      return false;
    if (billable)
      for (const id of fresh)
        this.pending.set(id, (this.pending.get(id) ?? 0) + 1);
    return (accepted) => {
      for (const id of fresh) {
        if (billable) {
          const remaining = (this.pending.get(id) ?? 1) - 1;
          if (remaining === 0) this.pending.delete(id);
          else this.pending.set(id, remaining);
        }
        if (accepted && !this.sites.has(id))
          this.sites.set(id, billable ? now : 0);
        if (accepted) this.pending.delete(id);
      }
      if (accepted) this.save();
    };
  }
}

let current: { file: string; history: FreeLimitHistory } | undefined;
export const limitHistory = (
  home: string,
  account: string
): FreeLimitHistory => {
  const file = path.join(home, `free-limits-${hash(account)}.json`);
  if (current?.file !== file)
    current = { file, history: new FreeLimitHistory(file) };
  return current.history;
};
