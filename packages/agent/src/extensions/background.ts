import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
/**
 * Shell commands that outlive the tool call, and the telling when they land.
 * The agent should not have to poll, so a job that lands while a turn is
 * running goes into that turn. One that lands with no turn running starts
 * nothing: a run nobody asked for bills them, and pi runs it outside any open
 * chat run, so nothing it does reaches the chat. The person is told directly
 * and the output waits in the conversation for their next message. This
 * extension holds pi's `sendMessage`, which the tool cannot reach.
 */
import { Type } from "typebox";

import {
  getBackgroundJob,
  jobPrinted,
  killAllBackgroundJobs,
  killBackgroundJob,
  listBackgroundJobs,
  onBackgroundChunk,
  onBackgroundJobSettled,
  onUserStopped,
  onBackgroundOutput,
  onConversationQueueCleared,
  onUserMessageWaiting,
  outputText,
  reportBackgroundJob,
  type BackgroundJob,
  type BackgroundReport,
} from "../background-processes.js";

/** Trimmed before it goes into the conversation: the tail is where the verdict is. */
const NOTIFY_OUTPUT_BYTES = 4_000;

/** The longest one wait may ask for: inside the tool's call budget (tool-timeouts). */
export const MAX_WAIT_SECONDS = 120;
/** How often the user's view of the output is redrawn while a wait runs. */
const WAIT_UPDATE_MS = 1_000;

/** Why a wait ended. */
type WaitEnd = "finished" | "already" | "matched" | "user" | "stopped" | "time";

/**
 * Waits on background jobs until one of them finishes, `until` appears, the
 * user writes, the call is stopped, or `ms` pass. With `since: "start"` a
 * job that already printed `until` ends the wait at once ("already"); with
 * "now" only output printed from here on counts. `until` is compared as
 * outputText (case and runs of whitespace ignored). Each redraw hands the
 * jobs' output to `show`, which the user watches.
 */
const waitOn = (
  ids: readonly string[],
  ms: number,
  until: string | null,
  since: "start" | "now",
  signal: AbortSignal | undefined,
  show: () => void
): Promise<WaitEnd> =>
  new Promise((resolve) => {
    const needle = until != null ? outputText(until) : "";
    // What each job printed since the wait began, as printed (pieces joined
    // as they came, so a word split across two still matches); only a tail
    // long enough for a match split across pieces is kept.
    const fresh = new Map<string, string>(ids.map((id) => [id, ""]));
    let redraw: NodeJS.Timeout | null = null;
    const cleanups: Array<() => void> = [];
    const end = (why: WaitEnd): void => {
      for (const cleanup of cleanups.splice(0)) cleanup();
      if (redraw != null) clearTimeout(redraw);
      show();
      resolve(why);
    };
    if (
      needle.length > 0 &&
      since === "start" &&
      ids.some((id) => jobPrinted(id, needle))
    ) {
      end("already");
      return;
    }
    cleanups.push(
      onBackgroundJobSettled((job) => {
        if (ids.includes(job.id)) end("finished");
      }),
      onBackgroundChunk((id, text) => {
        if (needle.length === 0 || !fresh.has(id)) return;
        const seen = `${fresh.get(id)}${text}`;
        if (outputText(seen).includes(needle)) {
          end("matched");
          return;
        }
        fresh.set(id, seen.slice(-Math.max(needle.length * 4, 1_024)));
      }),
      onBackgroundOutput(() => {
        redraw ??= setTimeout(() => {
          redraw = null;
          show();
        }, WAIT_UPDATE_MS);
      }),
      onUserMessageWaiting(() => end("user"))
    );
    const timer = setTimeout(() => end("time"), ms);
    cleanups.push(() => clearTimeout(timer));
    if (signal != null) {
      const stop = (): void => end("stopped");
      if (signal.aborted) {
        stop();
        return;
      }
      signal.addEventListener("abort", stop, { once: true });
      cleanups.push(() => signal.removeEventListener("abort", stop));
    }
  });

/** What the model is told about a wait that ended with the job(s) still running. */
const STILL_RUNNING: Record<Exclude<WaitEnd, "finished">, string> = {
  already:
    "The text you waited for was already in its output when the wait began; it is still running. " +
    'If that line may be from before an edit or a restart (a rebuild), wait again with since: "now" ' +
    "for a fresh one.",
  matched:
    "The text you waited for was printed while you waited; it is still running.",
  user:
    "The user wrote while you waited: answer them now. It is still running; wait again " +
    "afterwards if the work still needs it.",
  stopped: "The wait was stopped; it is still running.",
  time:
    "Still running when the wait ran out. Tell the user in one line where it stands, then wait " +
    "again if the next step needs it, or carry on with something that does not.",
};

const describe = (job: BackgroundJob): string => {
  const state =
    job.exit == null
      ? "running"
      : job.exit.killed
        ? "stopped"
        : `exited (code ${String(job.exit.code)})`;

  return `${job.id}  ${state}  ${job.command}`;
};

const tail = (output: string): string => {
  const trimmed = output.trim();

  if (trimmed.length <= NOTIFY_OUTPUT_BYTES) return trimmed;

  return `…(earlier output dropped)\n${trimmed.slice(-NOTIFY_OUTPUT_BYTES)}`;
};

export default function (pi: ExtensionAPI) {
  /**
   * Finished jobs the agent has not been told about yet. Held here rather than
   * in pi's queue because Stop clears that queue, and a build that finished as
   * the user pressed Stop would never be mentioned. A notice handed to a
   * running turn leaves only once the next step starting proves it was taken.
   */
  const pending: Array<{
    id: string;
    text: string;
    sent: boolean;
    /** Null for one the person stopped: they know. */
    report: BackgroundReport | null;
  }> = [];
  let busy = false;
  /** Jobs a fetch_background_output call is waiting on: its answer carries their end. */
  const waitedOn = new Set<string>();

  /** Nothing running will mention these, so the person hears from the app. */
  const tellThePerson = (): void => {
    for (const notice of pending.splice(0))
      if (notice.report != null) reportBackgroundJob(notice.report);
  };

  /** Hands over what has not gone yet: into the running turn, or onto the record. */
  const flush = (): void => {
    // Marked rather than counted: `fetch_background_output` can drop a notice
    // from the middle of this list, so "the first n" would be wrong.
    const unsent = pending.filter((notice) => !notice.sent);
    if (unsent.length === 0) return;

    for (const notice of unsent) notice.sent = true;
    const message = {
      customType: "abacusai-bot-background-finished",
      content: unsent.map((notice) => notice.text).join("\n\n"),
      display: true,
    };

    if (busy) {
      pi.sendMessage(message, { deliverAs: "steer" });
      return;
    }

    // No turn to take it: written into the conversation, so the next prompt
    // carries it and it outlives this process, and no model is called.
    pi.sendMessage(message);
    tellThePerson();
  };

  pi.on("turn_start", async () => {
    busy = true;

    // pi polls its queue just before a step starts, so what was sent is taken.
    // One that landed in between still waits.
    for (let index = pending.length - 1; index >= 0; index--) {
      if (pending[index]?.sent === true) pending.splice(index, 1);
    }
  });

  pi.on("agent_settled", async () => {
    busy = false;
    flush();
    // Steered after pi last looked: its next run takes it, but this one's
    // reply was written without it.
    tellThePerson();
  });

  // A Stop empties the queue: the handover is gone, the notices are not.
  const stopWatching = onConversationQueueCleared(() => {
    for (const notice of pending) notice.sent = false;
  });

  // A notice a Stop handed back after the turn had already settled.
  pi.on("input", async () => {
    flush();
  });

  // A served page the person stopped from the panel: the agent cannot know.
  const stopHeard = onUserStopped((what) => {
    pending.push({ id: what, sent: false, report: null, text: what });
    flush();
  });

  const unsubscribe = onBackgroundJobSettled((job) => {
    // The person stopped it from the chat's panel: the agent cannot know.
    if (job.exit?.byUser === true) {
      pending.push({
        id: job.id,
        sent: false,
        report: null,
        text: `Background command ${job.id} was stopped by the user: ${job.command}`,
      });
      flush();
      return;
    }
    // Only jobs whose caller asked to be told, and not ones the agent killed
    // on purpose: it knows, it asked.
    if (!job.notifyOnExit) return;
    if (job.exit?.killed === true) return;
    // A wait on it answers with its end; a notice would only say it again.
    if (waitedOn.has(job.id)) return;

    const seconds = Math.max(
      1,
      Math.round((Date.now() - job.startedAt) / 1_000)
    );
    const code = job.exit?.code;
    const timedOut = job.exit?.timedOut === true;
    const outcome = timedOut
      ? "was stopped by the timeout you gave it"
      : code === 0
        ? "finished"
        : `failed (exit ${String(code)})`;
    const output = tail(job.output);

    pending.push({
      id: job.id,
      sent: false,
      report: {
        id: job.id,
        command: job.command,
        outcome: timedOut ? "timed-out" : code === 0 ? "finished" : "failed",
      },
      text: [
        `Background command ${job.id} ${outcome} after ${seconds}s: ${job.command}`,
        "",
        output.length > 0 ? output : "(no output)",
        "",
        "You started this and carried on. If the work you are doing needs it, use it; if it failed",
        "and that matters to what was asked, deal with that. It is not a request: do not start",
        "anything new because of it. Do not re-run it just to see the output: this is the output.",
      ].join("\n"),
    });

    flush();
  });

  // Nothing this process started should outlive it: a stray server keeps its
  // port bound with nobody left to stop it.
  pi.on("session_shutdown", async () => {
    unsubscribe();
    stopHeard();
    stopWatching();
    killAllBackgroundJobs();
  });

  const text = (body: string, isError = false) => ({
    content: [{ type: "text" as const, text: body }],
    details: {},
    ...(isError ? { isError: true } : {}),
  });

  pi.registerTool({
    name: "fetch_background_output",
    label: "Fetch Background Output",
    description:
      "Read what a background process has printed: anything started with a bash call made with " +
      "background: true. Works while it is still running and after it has finished, so it answers " +
      'both "how far has it got" and "what did it say".\n\n' +
      "Pass an id, or leave it off to see everything that is running and what became of it.\n\n" +
      "To wait for a background job, pass wait_seconds: the call returns as soon as the job " +
      "finishes (or as soon as the text you pass as until appears in its output, case and spacing " +
      "ignored), and the user watches its output meanwhile. It also returns early when the user " +
      "writes, so you can answer them. Never wait with sleep: a sleep shows the user nothing and " +
      "holds their messages until it ends.\n\n" +
      'With until, since says which output counts. "start" (the default) also accepts the text if ' +
      'the job printed it before this call: right for a server that is starting up. "now" counts ' +
      "only what it prints from this call on: use it after you edit files or restart something a " +
      'watch-mode server or build is running on, whose earlier "compiled" or "ready" line is ' +
      "still in its output.\n\n" +
      "You do not need this to find out that a backgrounded command finished while you are " +
      "working: you are told, with its output. Reach for it to wait for one, to look before " +
      "then, or to read something again.",
    parameters: Type.Object({
      id: Type.Optional(
        Type.String({
          description:
            'The id to read, e.g. "bg-1". Omit to list everything, or with wait_seconds to wait ' +
            "on every job still running.",
        })
      ),
      wait_seconds: Type.Optional(
        Type.Number({
          description: `Wait up to this many seconds (at most ${MAX_WAIT_SECONDS}) for it to finish before answering.`,
        })
      ),
      until: Type.Optional(
        Type.String({
          description:
            'With wait_seconds: stop waiting once this text appears in its output (e.g. "Listening on"); ' +
            "case and spacing are ignored.",
        })
      ),
      since: Type.Optional(
        Type.Union([Type.Literal("start"), Type.Literal("now")], {
          description:
            'Which output until may match: "start" (default) everything the job printed, for a server ' +
            'starting up; "now" only what it prints from this call on, for a rebuild after an edit.',
        })
      ),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const waitSeconds = Math.min(
        MAX_WAIT_SECONDS,
        Math.max(0, Math.round(params.wait_seconds ?? 0))
      );
      const waitFor = (
        params.id != null
          ? [getBackgroundJob(params.id)].filter((job) => job != null)
          : listBackgroundJobs()
      ).filter((job) => job.exit == null);
      if (waitSeconds > 0 && waitFor.length > 0) {
        const ids = waitFor.map((job) => job.id);
        for (const id of ids) waitedOn.add(id);
        const startedWaiting = Date.now();
        // Each job once: its state line, then the tail of its output.
        const output = (): string =>
          ids
            .map((id) => {
              const job = getBackgroundJob(id);
              if (job == null) return "";
              const printed = tail(job.output);
              return `${describe(job)}\n${printed.length > 0 ? printed : "(nothing printed yet)"}`;
            })
            .join("\n\n");
        let why: WaitEnd;
        try {
          why = await waitOn(
            ids,
            waitSeconds * 1_000,
            params.until?.trim() || null,
            params.since === "now" ? "now" : "start",
            signal,
            () =>
              onUpdate?.({
                content: [{ type: "text", text: output() }],
                details: {},
              })
          );
        } finally {
          for (const id of ids) waitedOn.delete(id);
        }
        const waited = Math.max(
          1,
          Math.round((Date.now() - startedWaiting) / 1_000)
        );
        const done = ids.filter((id) => getBackgroundJob(id)?.exit != null);
        const running = ids.filter((id) => !done.includes(id));
        const outcome =
          why !== "finished"
            ? STILL_RUNNING[why]
            : running.length === 0
              ? ids.length === 1
                ? "It finished."
                : "They all finished."
              : `${done.join(", ")} finished; ${running.join(", ")} ${running.length === 1 ? "is" : "are"} still running.`;
        return text([`Waited ${waited}s. ${outcome}`, "", output()].join("\n"));
      }

      if (params.id == null) {
        const jobs = listBackgroundJobs();

        return text(
          jobs.length === 0
            ? "Nothing has been started in the background."
            : [
                ...jobs.map(describe),
                "",
                'Read one with fetch_background_output id:"bg-1".',
              ].join("\n")
        );
      }

      const job = getBackgroundJob(params.id);
      if (job == null)
        return text(`No background process with id ${params.id}.`, true);

      // Reading it yourself is being told; drop the pending notice.
      const waiting = pending.findIndex((notice) => notice.id === job.id);
      if (waiting !== -1) pending.splice(waiting, 1);

      const seconds = Math.max(
        1,
        Math.round((Date.now() - job.startedAt) / 1_000)
      );
      const output = job.output.trim();

      return text(
        [
          `${describe(job)}  (started ${seconds}s ago)`,
          "",
          output.length > 0
            ? output
            : job.exit == null
              ? "(nothing printed yet)"
              : "(it printed nothing)",
        ].join("\n")
      );
    },
  });

  pi.registerTool({
    name: "kill_process",
    label: "Kill Process",
    description:
      "Stop something started in the background with a bash call made with background: true. " +
      "Kills the whole process tree, so a wrapper script does not leave the real process " +
      "behind.\n\n" +
      "Pass an id to stop one, or leave it off to stop everything. Stopping a job you started " +
      "means you will not be told when it would have finished, because it will not.",
    parameters: Type.Object({
      id: Type.Optional(
        Type.String({
          description: 'The id to stop, e.g. "bg-1". Omit to stop everything.',
        })
      ),
    }),
    async execute(_toolCallId, params) {
      if (params.id == null) {
        const stopped = killAllBackgroundJobs();

        return text(
          stopped.length === 0
            ? "Nothing was running in the background."
            : `Stopped ${stopped.length === 1 ? "1 process" : `${stopped.length} processes`}: ${stopped.join(", ")}.`
        );
      }

      const job = getBackgroundJob(params.id);
      if (job == null)
        return text(`No background process with id ${params.id}.`, true);

      if (!killBackgroundJob(params.id)) {
        return text(`${params.id} had already finished; nothing to stop.`);
      }

      return text(`Stopped ${params.id}: ${job.command}`);
    },
  });
}
