/**
 * Reports each finished turn to the platform's usage counts
 * (`/v1/abacusaibot_usage`), so the daily report knows how many people use
 * the web app and the desktop app and how much.
 *
 * One POST per turn, carrying the provider, optional routine digest, a random turn id, the surface (web or
 * desktop), the device's offset from UTC (the platform counts the daily
 * streak's days in it) and the kind of turn, decided by what opened the turn rather than
 * by the session it ran in:
 *
 * - `routine`: a routine's run, in its own session or fired into a chat;
 * - `channel`: a message from a chat app (the user's own WhatsApp, Telegram
 *   or Discord, or someone writing to their bot) that the turn answered;
 * - `user`: the user's own words typed in the app, in any chat, their bots'
 *   included.
 *
 * Not reported: a turn the app opened with no words of the user's (a bot's
 * first run, a note, a task one bot passed to another), a turn that never
 * started or was cut off by the app closing, and the phone lane's turns,
 * which the server counts itself. No content. Never awaited, never retried,
 * and nothing here can throw into the caller. The answer carries the daily
 * streak once the turn made today a streak day; it goes to `onStreak`.
 */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { realpathSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import type { AbacusStreak } from "@abacus-ai/contract/contracts";
import { OPENLLM_ID } from "@abacus-ai/contract/models";
import { PROVIDER_ENV_VARS } from "@abacus-ai/contract/settings";
import { parseStreak, utcOffsetMinutes } from "@abacus-ai/contract/streak";

import { profileBaseDir } from "../../profile-home";
import { readSettings } from "../config/settings";
import { abacusRoutellmV1 } from "../providers/abacus-host";
import type { TurnRecord } from "../session/turn-ledger";

const TIMEOUT_MS = 10_000;

export type UsageSurface = "web" | "desktop";
export type UsageTurnKind = "user" | "channel" | "routine";

export interface UsageSessionFacts {
  onProvider?(provider: "abacus" | "own"): void;
  model?(sessionId: string): string | null;
  routineId?(sessionId: string): string | null;
  /** The host lane keeping this session (the phone loop), if any. */
  laneOf(sessionId: string): string | null;
  isRoutineSession(sessionId: string): boolean;
}

export const SITE_CATEGORIES = [
  "business",
  "portfolio",
  "shop",
  "event",
  "blog",
  "education",
  "dashboard",
  "game",
  "other",
] as const;

// The device id is public to the server. This independent key stays outside
// log, diagnostics and transcript directories. Never fall back to a public salt.
function digest(kind: "site" | "routine", id: string): string | undefined {
  try {
    const home = profileBaseDir();
    const file = join(home, "usage-salt");
    let salt: Buffer;
    try {
      salt = readFileSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
      mkdirSync(home, { recursive: true });
      salt = randomBytes(32);
      writeFileSync(file, salt, { flag: "wx", mode: 0o600 });
    }
    if (salt.length !== 32) return;
    return createHmac("sha256", salt)
      .update(JSON.stringify([kind, id]))
      .digest("hex");
  } catch {
    return;
  }
}

// The wire retains web/tools.ts's header, but drops structured details.
// Even a 404 can be a non-rejected tool result. Require positive evidence.
export function successfulWebRead(
  tool: string,
  result: { rejected?: boolean; content: string }
): boolean {
  if (result.rejected || typeof result.content !== "string") return false;
  const text = result.content;
  if (tool === "web_search") return /^[1-9]\d* results? for "/.test(text);
  if (tool === "x_search") return /^[1-9]\d* posts? on X for "/.test(text);
  if (tool !== "web_fetch" || !/^2(?!04|05)\d\d https?:\/\//i.test(text))
    return false;
  const envelope = text.indexOf("<untrusted-web-content");
  if (envelope < 0) return false;
  const start = text.indexOf("\n\n", envelope);
  const end = text.lastIndexOf("</untrusted-web-content");
  return (
    start >= 0 && end > start && text.slice(start + 2, end).trim().length > 0
  );
}

type Feature = "research" | "media" | "deck" | "ssh" | "dictation";

export function reportSignal(feature: Feature): void;
export function reportSignal(
  feature: "site",
  directory: string,
  category: unknown
): void;
export function reportSignal(
  feature: Feature | "site",
  directory?: string,
  category?: unknown
): void {
  try {
    const settings = readSettings();
    const key = settings.apiKeys?.[PROVIDER_ENV_VARS.abacus]?.trim();
    if (!key || settings.serverDebugSync === false) return;
    const site =
      feature === "site"
        ? {
            site_hash: digest("site", realpathSync(directory!)),
            category:
              SITE_CATEGORIES.find((code) => code === category) ?? "other",
          }
        : {};
    if (feature === "site" && !site.site_hash) return;
    void fetch(`${abacusRoutellmV1()}/abacusaibot_usage`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        turn_id: randomUUID(),
        surface: import.meta.env.ABACUS_WEB_HOST === true ? "web" : "desktop",
        kind: "signal",
        feature,
        ...site,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    }).catch(() => undefined);
  } catch {
    // A missing folder or settings file must not interrupt delivery.
  }
}

/** The kind of a closed turn, or null for one not reported here. */
export function usageTurnKind(
  facts: UsageSessionFacts,
  record: Pick<TurnRecord, "sessionId" | "kind" | "channel" | "opener">
): UsageTurnKind | null {
  // Nothing ran, or the close is replayed from the last run's journal.
  if (record.kind === "not_started" || record.kind === "app_closed")
    return null;
  if (facts.laneOf(record.sessionId) != null) return null;
  if (record.opener === "routine" || facts.isRoutineSession(record.sessionId))
    return "routine";
  if (record.opener !== "user") return null;
  return record.channel != null ? "channel" : "user";
}

/**
 * A listener for TurnLedger.onClose: one report per closed turn. Swallows
 * every error, so it can never disturb the listeners after it.
 */
export function createUsageReporter(
  surface: UsageSurface,
  facts: UsageSessionFacts,
  onStreak: (streak: AbacusStreak) => void,
  fetchImpl: typeof fetch = fetch
): (record: TurnRecord) => void {
  return (record) => {
    try {
      const kind = usageTurnKind(facts, record);
      if (kind == null) return;
      const settings = readSettings();
      const key = settings.apiKeys?.[PROVIDER_ENV_VARS.abacus]?.trim();
      if (!key) return;
      const model =
        settings.serverDebugSync === false
          ? null
          : facts.model?.(record.sessionId);
      const provider =
        model == null || model === ""
          ? undefined
          : model === OPENLLM_ID || model.startsWith("abacus/")
            ? "abacus"
            : "own";
      if (kind === "user" && provider) facts.onProvider?.(provider);
      const routine =
        kind === "routine" && settings.serverDebugSync !== false
          ? facts.routineId?.(record.sessionId)
          : null;
      void fetchImpl(`${abacusRoutellmV1()}/abacusaibot_usage`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "Content-Type": "application/json",
        },
        // The device's offset: the platform counts the daily streak in the user's own days.
        body: JSON.stringify({
          turn_id: randomUUID(),
          surface,
          kind,
          provider,
          routine_hash: routine ? digest("routine", routine) : undefined,
          utc_offset_minutes: utcOffsetMinutes(),
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
        .then(async (response) => {
          if (!response.ok) return;
          const streak = parseStreak(
            ((await response.json()) as { streak?: unknown } | null)?.streak
          );
          if (streak != null) onStreak(streak);
        })
        .catch(() => {
          // Offline or refused: a lost count is not worth a retry queue.
        });
    } catch {
      // Never into the caller: counting must not touch the turn.
    }
  };
}
