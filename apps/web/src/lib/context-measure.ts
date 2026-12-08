/**
 * How full a chat is now, measured since its last run reported: the context
 * ring's figure after a shorten, kept per chat (and across restarts, since a
 * shorten writes no run) until the chat's next run ends. `after` is the end
 * time of the run it was measured after. `stale` asks the ring to measure
 * again: anything that moves the cap a figure is a share of, or shrinks the
 * chat, without a run (a `/compact` from the box, a switch to another model).
 */
import { useSyncExternalStore } from "react";

export type ContextMeasure =
  | { percent: number; after: number; model?: string | null }
  | "stale";

const KEY = "context-ring-measures";
const load = (): Map<string, ContextMeasure> => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Map(Array.isArray(raw) ? raw : []);
  } catch {
    return new Map();
  }
};
const measures = load();
const listeners = new Set<() => void>();

export const setContextMeasure = (
  sessionId: string,
  measure: ContextMeasure
): void => {
  measures.delete(sessionId);
  measures.set(sessionId, measure);
  try {
    const kept = [...measures].filter(([, m]) => m !== "stale").slice(-200);
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // No storage: kept for this run of the app only.
  }
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useContextMeasure = (
  sessionId: string
): ContextMeasure | undefined =>
  useSyncExternalStore(subscribe, () => measures.get(sessionId));

/**
 * What the ring shows and whether it must measure first. A figure is a share
 * of one model's cap: the last run's (its `contextModel`) or a measure since.
 * Once the agent runs another model (`live`, from its own state, so every way
 * of switching counts and a measure can't beat the switch), or the run left
 * no cap (a chat from before the ring), that figure says nothing about now:
 * show none until a measure against the cap in force. Only a running agent
 * is measured by itself: a measure of a stopped one would start it (an
 * agent per old chat opened), so that waits for its next run, or for the
 * popover or Shorten now.
 */
export const ringReading = (
  input: Parameters<typeof readRing>[0]
): { percent: number | null; measure: boolean } => {
  const reading = readRing(input);
  return { ...reading, measure: reading.measure && input.live != null };
};

const readRing = ({
  run,
  after,
  fresh,
  live,
}: {
  /** The last run that reported a size. */
  run:
    | { contextTokens: number; contextCap?: number; contextModel?: string }
    | undefined;
  /** The end time of the chat's last run (0 with none). */
  after: number;
  fresh: ContextMeasure | undefined;
  /** The model the agent runs now; null when it is not running. */
  live: string | null;
}): { percent: number | null; measure: boolean } => {
  const fromRun =
    run?.contextCap != null && run.contextCap > 0
      ? (run.contextTokens / run.contextCap) * 100
      : null;
  if (fresh === "stale") return { percent: fromRun, measure: true };
  const taken = fresh != null && fresh.after === after ? fresh : null;
  const takenOn = taken != null ? taken.model : run?.contextModel;
  // An unknown model on either side (no agent running, a figure from an older
  // build) cannot tell a switch: the figure stands.
  if (live != null && takenOn != null && takenOn !== live)
    return { percent: null, measure: run != null };
  if (taken != null) return { percent: taken.percent, measure: false };
  return { percent: fromRun, measure: run != null && fromRun == null };
};
