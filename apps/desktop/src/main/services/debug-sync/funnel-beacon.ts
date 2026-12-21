import fs from "fs";
/**
 * Reports first-run milestones (shared/funnel.ts) so setup drop-off can be
 * counted per install, including before sign-in, when no other upload runs.
 *
 * One GET per milestone carrying the step, a short detail code, the install id
 * the log sync files logs under (so a later sign-in ties them to the account),
 * and the app version and platform. No content, account or key. The path is
 * not an API method: the server answers 404 and only the request is recorded.
 * Off when the diagnostics toggle is.
 */
import { createHash } from "node:crypto";
import path from "path";

import {
  funnelDetail,
  isFunnelStep,
  type FunnelStep,
} from "@abacus-ai/contract/funnel";
import { app } from "electron";

import { profileBaseDir } from "../../profile-home";
import { readSettingsOrNull } from "../config/settings";
import { abacusAppHost, abacusUserAgent } from "../providers/abacus-host";
import { deviceId } from "./device-id";

const BEACON_PATH = "/api/v1/_abacusaibotFunnelStep";
const TIMEOUT_MS = 10_000;

/** Steps that count once per install, recorded beside the device id. */
// Per install, like the device id: "once" meant once per profile before.
const onceFile = (): string => path.join(profileBaseDir(), "funnel-once.json");

/**
 * The diagnostics toggle, as the beacon reads it: on unless turned off, and
 * off when the settings cannot be read, so a failed read never overrides an
 * opt-out.
 */
export const funnelSyncEnabled = (): boolean => {
  if (
    import.meta.env.ABACUS_WEB_HOST === true &&
    !process.env.ABACUSAI_BOT_FUNNEL_SYNC_URL
  )
    return false;
  try {
    const settings = readSettingsOrNull();
    return settings != null && (settings.serverDebugSync ?? true);
  } catch {
    return false;
  }
};

const appFacts = (): { version: string; build: string } => {
  try {
    return {
      version: app.getVersion(),
      build: app.isPackaged ? "packaged" : "source",
    };
  } catch {
    // No `app` outside electron (tests).
    return { version: "unknown", build: "source" };
  }
};

/**
 * Steps about what the user wrote or thought of a reply (their messages'
 * counts, a thumbs, the cost note's answer): only ever the beacon, never the
 * main log, which keeps lines from while diagnostics was off and syncs them
 * with the account once it is turned on.
 */
const UNLOGGED_STEPS: ReadonlySet<FunnelStep> = new Set([
  "ab_arm",
  "ab_limit",
  "routine_count",
  "turn_sent",
  "user_complaint",
  "user_complaint_repeat",
  "chat_category",
  "credit_closing",
  "paid_feature_ask",
  "turn_provider",
  "site_type",
  "credit_question",
  "reply_thumbs",
  "cost_note_shown",
  "cost_note_switched",
  "cost_note_stayed",
]);

export function reportFunnelStep(step: FunnelStep, detail?: string): void {
  const code = funnelDetail(detail);
  // Also in the main log, which syncs with the account after sign-in.
  if (!UNLOGGED_STEPS.has(step))
    console.log(`[funnel] ${step}${code ? ` ${code}` : ""}`);
  if (!funnelSyncEnabled()) return;

  const { version, build } = appFacts();
  const url = new URL(
    import.meta.env.ABACUS_WEB_HOST === true
      ? process.env.ABACUSAI_BOT_FUNNEL_SYNC_URL!
      : BEACON_PATH,
    abacusAppHost()
  );
  url.searchParams.set("step", step);
  if (code) url.searchParams.set("detail", code);
  url.searchParams.set("install", deviceId());
  url.searchParams.set("v", version);
  url.searchParams.set(
    "os",
    import.meta.env.ABACUS_WEB_HOST === true ? "web_host" : process.platform
  );
  url.searchParams.set("arch", process.arch);
  url.searchParams.set("build", build);

  void fetch(url, {
    headers: { "user-agent": abacusUserAgent() },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }).catch(() => {
    // Offline or blocked: a lost milestone is not worth a retry queue.
  });
}

/** Read once per run; after that a repeat costs a lookup, not a file read. */
let seenOnce: Record<string, true> | null = null;

/** Tests only: forget what this run has reported. */
export function resetFunnelOnceForTests(): void {
  seenOnce = null;
}

/** Report `step` the first time this install reaches it, and never again. */
export function reportFunnelStepOnce(step: FunnelStep, detail?: string): void {
  if (markOnce(step)) reportFunnelStep(step, detail);
}

// Keep only local digests for chat milestones. No session identifier or digest
// goes into the beacon. The second complaint counts once, even after restart.
export function reportChatMilestone(
  session: string,
  step: "turn_sent" | "user_complaint",
  category?: unknown
): void {
  if (!funnelSyncEnabled()) return;
  const key = createHash("sha256").update(session).digest("hex");
  if (step === "turn_sent") {
    if (markOnce("intent-" + key)) {
      const code = [
        "site",
        "document",
        "research",
        "coding",
        "automation",
        "data",
        "writing",
        "media",
        "other",
      ].find((value) => value === category);
      reportFunnelStep("chat_category", code ?? "other");
    }
  } else if (!markOnce("failure-" + key) && markOnce("repeat-" + key)) {
    reportFunnelStep("user_complaint_repeat");
  }
}

// A successful save, or first use of a previously configured server.
export function firstSshReady(step: FunnelStep): boolean {
  return (
    (step === "server_add" || step === "server_work") &&
    funnelSyncEnabled() &&
    markOnce("ssh-ready")
  );
}

/** About three marks a chat: the last thousand or so chats. */
const MAX_CHAT_MARKS = 3_000;
const CHAT_MARK = /^(?:intent|failure|repeat)-/;

function markOnce(step: string): boolean {
  if (seenOnce == null) {
    try {
      seenOnce = JSON.parse(fs.readFileSync(onceFile(), "utf-8")) as Record<
        string,
        true
      >;
    } catch {
      // First milestone of this install.
      seenOnce = {};
    }
  }
  const seen = seenOnce;
  if (seen[step] === true) return false;
  seen[step] = true;
  // Per-chat marks are kept for the latest chats only, oldest dropped first
  // (keys keep insertion order), so the file stays small.
  const chats = Object.keys(seen).filter((key) => CHAT_MARK.test(key));
  for (const key of chats.slice(0, Math.max(0, chats.length - MAX_CHAT_MARKS)))
    delete seen[key];
  try {
    fs.mkdirSync(path.dirname(onceFile()), { recursive: true });
    fs.writeFileSync(onceFile(), JSON.stringify(seen), "utf-8");
  } catch {
    // Unwritable home: it may report again next time, which is harmless.
  }
  return true;
}

const pendingFile = (): string =>
  path.join(profileBaseDir(), "funnel-pending.json");
/** Steps kept for the next launch, at most this many. */
const PENDING_MAX = 20;

/**
 * Report `step` on the next launch: for a step taken as the app quits, whose
 * request would not get out before the process ends.
 */
export function reportFunnelStepAtNextLaunch(
  step: FunnelStep,
  detail?: string
): void {
  try {
    let pending: { step: FunnelStep; detail: string }[] = [];
    try {
      pending = JSON.parse(fs.readFileSync(pendingFile(), "utf-8")) as never;
    } catch {
      // None kept yet.
    }
    pending = [...pending, { step, detail: funnelDetail(detail) }].slice(
      -PENDING_MAX
    );
    fs.mkdirSync(path.dirname(pendingFile()), { recursive: true });
    fs.writeFileSync(pendingFile(), JSON.stringify(pending), "utf-8");
  } catch {
    // Unwritable home: the step is lost, as it would be anyway.
  }
}

/** Sends the steps kept by the last run, once. */
export function reportPendingFunnelSteps(): void {
  let pending: { step: FunnelStep; detail?: string }[] = [];
  try {
    pending = JSON.parse(fs.readFileSync(pendingFile(), "utf-8")) as never;
    fs.rmSync(pendingFile(), { force: true });
  } catch {
    return;
  }
  if (!Array.isArray(pending)) return;
  for (const each of pending)
    if (isFunnelStep(each?.step)) reportFunnelStep(each.step, each.detail);
}
