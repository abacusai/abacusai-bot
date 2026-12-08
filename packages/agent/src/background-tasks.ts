/**
 * What is still running past its turn, as the user sees it above the chat
 * box: each background job with its label, how long it has run, its last
 * output line and how far it says it has got, and each served page.
 */
import {
  type BackgroundExit,
  type BackgroundJob,
  killBackgroundJob,
  listBackgroundJobs,
  notifyBackgroundActivity,
  reportUserStopped,
} from "./background-processes.js";
import type { BackgroundTask } from "./protocol.js";
import { listServed, stopDirectory } from "./static-server.js";
import { lastLine, progressOf } from "./terminal-progress.js";

/** Enough of a job's output for its last line and its progress. */
const TAIL_BYTES = 4_000;

/** One line for a narrow strip. */
const LINE_MAX = 200;

const short = (line: string): string =>
  line.length > LINE_MAX ? `${line.slice(0, LINE_MAX - 1)}…` : line;

/** The id a served page is stopped by, beside a job's own `bg-n`. */
const servedTaskId = (port: number): string => `serve:${port}`;

/** Stop one task by its id. True when it was running and now is not. */
export const stopBackgroundTask = (id: string): boolean => {
  if (killBackgroundJob(id, "user")) return true;
  const served = listServed().find((entry) => servedTaskId(entry.port) === id);
  if (served == null || !stopDirectory(served.directory)) return false;
  notifyBackgroundActivity();
  reportUserStopped(
    `The page served at ${served.url} was stopped by the user.`
  );
  return true;
};

/** Ended jobs kept listed (the chat's activity panel shows them). */
const ENDED_KEPT = 5;

const outcomeOf = (exit: BackgroundExit): BackgroundTask["outcome"] =>
  exit.timedOut
    ? "timedOut"
    : exit.killed
      ? "stopped"
      : exit.code === 0
        ? "finished"
        : "failed";

const jobTask = (job: BackgroundJob): BackgroundTask => {
  const tail = job.output.slice(-TAIL_BYTES);
  return {
    id: job.id,
    kind: "job",
    label: job.label,
    command: job.command,
    startedAt: job.startedAt,
    lastOutputAt: job.lastOutputAt,
    lastLine: short(lastLine(tail)),
    progress: progressOf(tail),
    serves: job.serves,
    ...(job.exit == null
      ? {}
      : {
          outcome: outcomeOf(job.exit),
          ...(job.endedAt != null ? { endedAt: job.endedAt } : {}),
        }),
  };
};

/** Running jobs and served pages, then the last few jobs that ended. */
export const backgroundTasks = (): BackgroundTask[] => [
  ...listBackgroundJobs()
    .filter((job) => job.exit == null)
    .map(jobTask),
  ...listServed().map((served): BackgroundTask => ({
    id: servedTaskId(served.port),
    kind: "serve",
    label: null,
    command: served.url,
    startedAt: null,
    lastOutputAt: null,
    lastLine: "",
    progress: null,
  })),
  ...listBackgroundJobs()
    .filter((job) => job.exit != null)
    .sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    .slice(0, ENDED_KEPT)
    .map(jobTask),
];
