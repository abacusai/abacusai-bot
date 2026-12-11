/**
 * Commands that outlive the tool call that started them. One registry, because
 * the thing to get right is that nothing this agent spawned survives it (a
 * detached `npm run dev` holds its port until reboot). Jobs run through
 * `BashOperations`, the foreground `bash` seam, so they stay confined and every
 * backend's `options.signal` teardown is the one stop button.
 */
import type { BashOperations } from "@earendil-works/pi-coding-agent";

import { servingAddress } from "./serving-address.js";
import { ESCAPE, collapseProgress } from "./terminal-progress.js";

/** Kept small: this is "did it work", not a log aggregator. */
const MAX_OUTPUT_BYTES = 64_000;

/**
 * Lines a job printed are also kept, normalized, so a ready line stays
 * findable after more than the kept output scrolled past it: the most recent
 * this many distinct lines, of up to this length (a ready line is short).
 */
const MAX_INDEXED_LINES = 5_000;
const MAX_INDEXED_LINE_CHARS = 400;

/** Text as `until` compares it: lower case, every run of whitespace one space. */
export const outputText = (text: string): string =>
  text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Whether the job printed `needle` (already outputText) at any point: in the
 * output kept now, or on a line kept from before it was trimmed.
 */
export function jobPrinted(id: string, needle: string): boolean {
  const job = jobs.get(id);
  if (job == null || needle.length === 0) return false;
  if (outputText(job.output).includes(needle)) return true;
  for (const line of job.lines) if (line.includes(needle)) return true;
  return false;
}

type ChunkListener = (id: string, text: string) => void;
const chunkListeners = new Set<ChunkListener>();

/** Be handed each piece of output a job prints, as it arrives. */
export function onBackgroundChunk(listener: ChunkListener): () => void {
  chunkListeners.add(listener);

  return () => chunkListeners.delete(listener);
}

export interface BackgroundExit {
  code: number | null;
  /** Set when the job was stopped by us rather than finishing on its own. */
  killed: boolean;
  /** Set when the person stopped it (the chat's panel), not the agent. */
  byUser?: boolean;
  /** Set when the deadline its caller asked for ran out. */
  timedOut?: boolean;
}

export interface BackgroundJob {
  id: string;
  command: string;
  /** What it does, in the user's words; null when the model gave none. */
  label: string | null;
  cwd: string;
  startedAt: number;
  /** When it last printed anything; null until it does. */
  lastOutputAt: number | null;
  output: string;
  /** Where it said it listens (serving-address.ts); null until it does. */
  serves: string | null;
  exit: BackgroundExit | null;
  /** When it ended; null while it runs. */
  endedAt: number | null;
  /** Whether finishing is reported at all: a job may be started to be left alone. */
  notifyOnExit: boolean;
}

/** A finished job, as the person in the chat hears of it. */
export interface BackgroundReport {
  id: string;
  command: string;
  outcome: "finished" | "failed" | "timed-out";
}

interface Tracked extends BackgroundJob {
  controller: AbortController;
  /** Its distinct short lines, normalized (outputText), kept past the output's trim. */
  lines: Set<string>;
  /** The unfinished last line of what it printed so far. */
  partial: string;
}

type SettledListener = (job: BackgroundJob) => void;

const jobs = new Map<string, Tracked>();
const listeners = new Set<SettledListener>();
let counter = 0;

const snapshot = (job: Tracked): BackgroundJob => ({
  id: job.id,
  command: job.command,
  label: job.label,
  cwd: job.cwd,
  startedAt: job.startedAt,
  lastOutputAt: job.lastOutputAt,
  output: job.output,
  serves: job.serves,
  exit: job.exit,
  endedAt: job.endedAt,
  notifyOnExit: job.notifyOnExit,
});

/**
 * Be told when a job finishes. Reaching the agent needs pi's `sendMessage`,
 * which only an extension holds, so the registry owns processes and this is
 * the seam.
 */
export function onBackgroundJobSettled(listener: SettledListener): () => void {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

/** Something the person stopped from the chat's panel that is not a job (a served page). */
const userStopListeners = new Set<(what: string) => void>();

export function onUserStopped(listener: (what: string) => void): () => void {
  userStopListeners.add(listener);

  return () => userStopListeners.delete(listener);
}

/** `what` is one line for the agent ("the page served at …"). */
export function reportUserStopped(what: string): void {
  for (const listener of userStopListeners) listener(what);
}

/**
 * A job finished with no turn running, so no reply will mention it. The
 * extension knows that and the host owns the chat, so this is how the one
 * reaches the other.
 */
const reportListeners = new Set<(report: BackgroundReport) => void>();

export function onBackgroundReport(
  listener: (report: BackgroundReport) => void
): () => void {
  reportListeners.add(listener);

  return () => reportListeners.delete(listener);
}

export function reportBackgroundJob(report: BackgroundReport): void {
  for (const listener of reportListeners) {
    try {
      listener(report);
    } catch {
      /* one bad listener must not stop the rest being told */
    }
  }
}

/**
 * The conversation queue was emptied, so anything handed to it is gone. Stop
 * clears pi's queue on purpose, but a finished job's news may be in it, and pi
 * has no event or inspection for that, so the code doing the clearing says so.
 */
const queueClearedListeners = new Set<() => void>();

export function onConversationQueueCleared(listener: () => void): () => void {
  queueClearedListeners.add(listener);

  return () => queueClearedListeners.delete(listener);
}

export function notifyConversationQueueCleared(): void {
  for (const listener of queueClearedListeners) {
    try {
      listener();
    } catch {
      /* one bad listener must not stop the rest being told */
    }
  }
}

/**
 * Something this process keeps running between turns started or stopped: a
 * background job or a served page. The desktop must not stop an idle agent
 * that still holds one, since they die with it.
 */
const activityListeners = new Set<() => void>();

export function onBackgroundActivity(listener: () => void): () => void {
  activityListeners.add(listener);

  return () => activityListeners.delete(listener);
}

export function notifyBackgroundActivity(): void {
  for (const listener of activityListeners) {
    try {
      listener();
    } catch {
      /* one bad listener must not stop the rest being told */
    }
  }
}

/**
 * A running job printed something. Kept apart from activity: output comes
 * many times a second, and activity's listeners only count what is running.
 */
const outputListeners = new Set<() => void>();

export function onBackgroundOutput(listener: () => void): () => void {
  outputListeners.add(listener);

  return () => outputListeners.delete(listener);
}

const notifyBackgroundOutput = (): void => {
  for (const listener of outputListeners) {
    try {
      listener();
    } catch {
      /* one bad listener must not stop the rest being told */
    }
  }
};

/**
 * The user sent a message while a run is working. A wait on a background job
 * (fetch_background_output's wait_seconds) ends on it, so the message is
 * answered now rather than after the wait.
 */
const userMessageListeners = new Set<() => void>();

export function onUserMessageWaiting(listener: () => void): () => void {
  userMessageListeners.add(listener);

  return () => userMessageListeners.delete(listener);
}

export function notifyUserMessageWaiting(): void {
  for (const listener of userMessageListeners) {
    try {
      listener();
    } catch {
      /* one bad listener must not stop the rest being told */
    }
  }
}

/** Jobs still running. */
export function liveBackgroundJobCount(): number {
  let live = 0;
  for (const job of jobs.values()) if (job.exit == null) live++;

  return live;
}

export function listBackgroundJobs(): BackgroundJob[] {
  return [...jobs.values()].map(snapshot);
}

export function getBackgroundJob(id: string): BackgroundJob | undefined {
  const job = jobs.get(id);

  return job == null ? undefined : snapshot(job);
}

/** True when the job existed and was still running. */
export function killBackgroundJob(
  id: string,
  by: "agent" | "user" = "agent"
): boolean {
  const job = jobs.get(id);

  if (job == null || job.exit != null) return false;

  job.exit = {
    code: null,
    killed: true,
    ...(by === "user" ? { byUser: true } : {}),
  };
  job.endedAt = Date.now();
  job.controller.abort();
  notifyBackgroundActivity();

  return true;
}

/** Stop everything. Returns the ids that were actually still running. */
export function killAllBackgroundJobs(): string[] {
  const stopped: string[] = [];

  // The spread is the point: the body deletes from the collection being
  // iterated, so this snapshots the keys first.
  // oxlint-disable-next-line unicorn/no-useless-spread
  for (const id of [...jobs.keys()]) {
    if (killBackgroundJob(id)) stopped.push(id);
  }

  return stopped;
}

/** Kill a job and forget it, so its id stops being a thing that can be read. */
export function removeBackgroundJob(id: string): boolean {
  if (!jobs.has(id)) return false;

  killBackgroundJob(id);
  jobs.delete(id);
  notifyBackgroundActivity();

  return true;
}

/** Only for tests: forget finished jobs so ids and state do not leak between them. */
export function resetBackgroundJobs(): void {
  killAllBackgroundJobs();
  jobs.clear();
  counter = 0;
}

/**
 * A foreground child that must not outlive the agent: SIGTERM mid tool call
 * would otherwise strand a process group or a docker container.
 */
export interface ForegroundProcess {
  /** Synchronous kill: must be safe inside a process 'exit' handler. */
  kill: () => void;
  /** Teardown that spawns (e.g. `docker kill`); skipped on 'exit', where the
   *  event loop is gone and nothing can spawn. */
  spawnCleanup?: () => void;
}

const foreground = new Set<ForegroundProcess>();

/** Track a foreground child until it exits. Returns the deregistration. */
export function registerForegroundProcess(
  entry: ForegroundProcess
): () => void {
  installExitCleanup();
  foreground.add(entry);

  return () => foreground.delete(entry);
}

/** Kill every registered foreground child. */
export function killAllForegroundProcesses(options: {
  spawnCleanup: boolean;
}): void {
  for (const entry of foreground) {
    try {
      if (options.spawnCleanup) entry.spawnCleanup?.();
      entry.kill();
    } catch {
      /* already gone */
    }
  }

  foreground.clear();
}

export function startBackgroundJob(options: {
  command: string;
  label?: string | null;
  cwd: string;
  operations: BashOperations;
  /** Seconds. Omitted means no deadline, which is the point of backgrounding. */
  timeout?: number;
  notifyOnExit: boolean;
}): BackgroundJob {
  installExitCleanup();

  const id = `bg-${++counter}`;
  const controller = new AbortController();
  const job: Tracked = {
    id,
    command: options.command,
    label: options.label ?? null,
    cwd: options.cwd,
    startedAt: Date.now(),
    lastOutputAt: null,
    output: "",
    serves: null,
    exit: null,
    endedAt: null,
    notifyOnExit: options.notifyOnExit,
    controller,
    lines: new Set(),
    partial: "",
  };

  jobs.set(id, job);
  notifyBackgroundActivity();

  const settle = (exit: BackgroundExit): void => {
    // A kill already recorded "stopped"; its own exit code must not overwrite
    // it.
    const wasLive = job.exit == null;
    job.exit ??= exit;
    job.endedAt ??= Date.now();
    if (wasLive) notifyBackgroundActivity();

    // A job forgotten while running must not report in afterwards. By identity,
    // not id: a dropped job dies asynchronously and its last gasp can arrive
    // after something else has taken the id.
    if (jobs.get(job.id) !== job) return;

    for (const listener of listeners) {
      try {
        listener(snapshot(job));
      } catch {
        /* a listener that throws must not take down the others, or the job */
      }
    }
  };

  void options.operations
    // Python holds a piped stdout back in a buffer, so a server's "Serving on
    // …" line (and any progress) would show only when it quits.
    .exec(`export PYTHONUNBUFFERED=1; ${options.command}`, options.cwd, {
      onData: (data: Buffer) => {
        const text = data.toString();
        // Every finished line is indexed before the kept output trims it.
        const parts = (job.partial + text).split(/\r?\n|\r/);
        // An unfinished line keeps only what could still be indexed (one
        // character past the limit marks it too long): a job printing one
        // endless line (a binary, a minified file) costs no more than any other.
        job.partial = (parts.pop() ?? "").slice(0, MAX_INDEXED_LINE_CHARS + 1);
        for (const part of parts) {
          if (part.length > MAX_INDEXED_LINE_CHARS * 4) continue;
          const line = outputText(part);
          if (line.length === 0 || line.length > MAX_INDEXED_LINE_CHARS)
            continue;
          // Colours split an address ("localhost:\x1b[1m5173"): read it plain.
          job.serves = servingAddress([part.replace(ESCAPE, "")]) ?? job.serves;
          // Most recent first out last: a line seen again moves to the end,
          // and past the cap the oldest goes.
          job.lines.delete(line);
          job.lines.add(line);
          if (job.lines.size > MAX_INDEXED_LINES) {
            const oldest = job.lines.values().next().value;
            if (oldest != null) job.lines.delete(oldest);
          }
        }
        for (const listener of chunkListeners) {
          try {
            listener(job.id, text);
          } catch {
            /* one bad listener must not stop the rest being told */
          }
        }
        // Collapsed as it arrives: a progress bar would otherwise fill the
        // buffer with redraws and push out what the job actually said.
        job.output = collapseProgress(job.output + text).slice(
          -MAX_OUTPUT_BYTES
        );
        job.lastOutputAt = Date.now();
        notifyBackgroundOutput();
      },
      signal: controller.signal,
      ...(options.timeout != null ? { timeout: options.timeout } : {}),
    })
    .then(({ exitCode }) => settle({ code: exitCode, killed: false }))
    .catch((error: unknown) => {
      // pi's local backend throws `aborted` on the signal: our own stop, not a
      // failure.
      const aborted = controller.signal.aborted;

      if (!aborted) {
        job.output = `${job.output}\n${error instanceof Error ? error.message : String(error)}`;
      }

      settle({
        code: null,
        killed: aborted,
        // pi's backends reject with this exact shape when the deadline runs out.
        ...(!aborted &&
        error instanceof Error &&
        error.message.startsWith("timeout:")
          ? { timedOut: true }
          : {}),
      });
    });

  return snapshot(job);
}

/**
 * Kill everything this process started, on every way out that allows it. `exit`
 * alone misses signals, and the desktop stops a session with SIGTERM. SIGINT is
 * deliberately not handled: the terminal client binds it to "stop this turn"
 * and a second press exits through `process.exit`, which fires `exit`.
 */
let cleanupInstalled = false;

function installExitCleanup(): void {
  if (cleanupInstalled) return;
  cleanupInstalled = true;

  process.on("exit", () => {
    killAllBackgroundJobs();
    killAllForegroundProcesses({ spawnCleanup: false });
  });

  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    const onSignal = (): void => {
      killAllBackgroundJobs();
      killAllForegroundProcesses({ spawnCleanup: true });

      // Any listener suppresses Node's default (terminate); re-raising with
      // only
      // this handler removed restores it without taking anyone else's listener.
      process.removeListener(signal, onSignal);
      process.kill(process.pid, signal);
    };

    process.on(signal, onSignal);
  }
}
