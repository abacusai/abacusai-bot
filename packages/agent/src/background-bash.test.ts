import {
  fakePi,
  type FakePi,
  type FakeTool,
} from "@abacus-ai/test-support/fake-pi";
import { createLocalBashOperations } from "@earendil-works/pi-coding-agent";
/**
 * The argument, and the promise it makes.
 *
 * `background: true` is worth having only if two things hold: the call comes
 * back before the command does, and the agent is told when the command lands.
 * The first is easy to get right and easy to break by awaiting the wrong
 * promise; the second is the one that fails silently, because a notification
 * that never arrives looks exactly like a job that is still running.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BLIND_SLEEP_MAX_SECONDS,
  jobsTheCheckNames,
  leadingSleepSeconds,
  splitLeadingSleep,
  withBackgroundOption,
} from "./background-bash.js";
import {
  listBackgroundJobs,
  notifyConversationQueueCleared,
  notifyUserMessageWaiting,
  resetBackgroundJobs,
  onBackgroundReport,
  type BackgroundReport,
  reportUserStopped,
} from "./background-processes.js";
import { stopBackgroundTask } from "./background-tasks.js";
import { default as backgroundExtension } from "./extensions/background.js";

const operations = createLocalBashOperations();

/** A stand-in for pi's bash: records what the foreground path forwarded to it. */
function fakeBash(text = "foreground ran"): {
  definition: Record<string, unknown>;
  calls: Array<Record<string, unknown>>;
} {
  const calls: Array<Record<string, unknown>> = [];

  return {
    calls,
    definition: {
      name: "bash",
      label: "bash",
      description: "Execute a bash command.",
      parameters: {
        properties: {
          command: { type: "string" },
          timeout: { type: "number" },
        },
      },
      execute: async (_id: string, params: Record<string, unknown>) => {
        calls.push(params);

        return {
          content: [{ type: "text", text }],
          details: {},
        };
      },
    },
  };
}

const bashTool = (text?: string) => {
  const base = fakeBash(text);
  const tool = withBackgroundOption(
    base.definition as never,
    process.cwd(),
    operations
  ) as unknown as {
    description: string;
    parameters: { properties: Record<string, unknown> };
    execute: (
      id: string,
      params: Record<string, unknown>
    ) => Promise<{
      content: Array<{ text: string }>;
      isError?: boolean;
    }>;
  };

  return { tool, base };
};

const run = async (
  tool: ReturnType<typeof bashTool>["tool"],
  params: Record<string, unknown>
): Promise<string> =>
  (await tool.execute("call-1", params)).content
    .map((block) => block.text)
    .join("\n");

afterEach(() => {
  resetBackgroundJobs();
});

describe("the foreground path", () => {
  it("is handed straight to pi, unchanged", async () => {
    const { tool, base } = bashTool();

    expect(await run(tool, { command: "echo hi", timeout: 120 })).toBe(
      "foreground ran"
    );
    expect(base.calls).toEqual([{ command: "echo hi", timeout: 120 }]);
  });

  it("does not forward an argument pi has never heard of", async () => {
    // pi validates against its own schema, so `background: false` reaching it
    // is a rejected tool call rather than a command that runs.
    const { tool, base } = bashTool();
    await run(tool, { command: "echo hi", background: false });

    expect(base.calls[0]).not.toHaveProperty("background");
  });

  it("does not forward the label, which is for the user", async () => {
    const { tool, base } = bashTool();
    await run(tool, { command: "echo hi", label: "Saying hi" });

    expect(base.calls).toEqual([{ command: "echo hi" }]);
  });

  it("gives the model each redrawn progress line at its last state", async () => {
    const { tool } = bashTool(
      "Downloading\n 10%\r 55%\r100%\ndone\r\nsaved to f.zip\r"
    );

    expect(await run(tool, { command: "curl -o f.zip https://x" })).toBe(
      "Downloading\n100%\ndone\nsaved to f.zip"
    );
  });

  it("keeps pi's own schema alongside the new argument", () => {
    const { tool } = bashTool();

    expect(Object.keys(tool.parameters.properties).sort()).toEqual([
      "background",
      "command",
      "label",
      "timeout",
    ]);
  });
});

describe("the background path", () => {
  it("returns while the command is still running", async () => {
    const { tool, base } = bashTool();
    const out = await run(tool, { command: "sleep 30", background: true });

    expect(out).toContain("Started bg-1 in the background");
    // pi's foreground execute must not have been touched: awaiting it is
    // exactly the bug this argument exists to avoid.
    expect(base.calls).toEqual([]);
    expect(listBackgroundJobs()[0]?.exit).toBeNull();
  });

  it("refuses a command that is not text at all", async () => {
    // Schema validation is pi's, and this path runs before it does.
    const { tool } = bashTool();
    const result = await tool.execute("call-1", {
      command: 42,
      background: true,
    });

    expect(result.isError).toBe(true);
    expect(listBackgroundJobs()).toEqual([]);
  });

  it("passes a deadline through when one was asked for", async () => {
    // Backgrounding drops the automatic budget; an explicit one still counts.
    const { tool } = bashTool();

    await run(tool, { command: "sleep 30", timeout: 1, background: true });
    await waitFor(() => listBackgroundJobs()[0]?.exit != null, 15_000);

    expect(listBackgroundJobs()[0]?.exit).not.toBeNull();
  });

  it("refuses an empty command rather than starting a shell for nothing", async () => {
    const { tool } = bashTool();
    const result = await bashTool().tool.execute("call-1", {
      command: "   ",
      background: true,
    });

    expect(result.isError).toBe(true);
    expect(await run(tool, { command: "  ", background: true })).toContain(
      "A command is required"
    );
  });
});

/** The extension is what turns a finished job into something the agent reads. */
function withExtension(): FakePi {
  const pi = fakePi();
  backgroundExtension(pi.api as never);
  loaded.push(pi);

  return pi;
}

/** Each one listens to the shared registry until its session ends. */
const loaded: FakePi[] = [];

afterEach(async () => {
  for (const pi of loaded.splice(0)) {
    await pi.fire("session_shutdown", { type: "session_shutdown" });
  }
});

const getFirstJobOutput = (): string | undefined =>
  listBackgroundJobs()[0]?.output;

const waitFor = async (predicate: () => boolean, ms = 5_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

describe("being told it finished", () => {
  it("starts no turn for a job that lands with nothing running", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const reports: BackgroundReport[] = [];
    const stop = onBackgroundReport((report) => reports.push(report));

    await run(tool, { command: "echo build complete", background: true });
    await waitFor(() => pi.messages.length > 0);
    stop();

    const [message] = pi.messages;

    expect(String(message?.content)).toContain("build complete");
    // A run nobody asked for bills them and reaches no chat: it goes on the
    // record for their next message, and the app tells them.
    expect(message?.options).toBeUndefined();
    expect(reports).toEqual([
      { id: "bg-1", command: "echo build complete", outcome: "finished" },
    ]);
  });

  it("hands a job that lands mid-turn to that turn, and tells nobody else", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const reports: BackgroundReport[] = [];
    const stop = onBackgroundReport((report) => reports.push(report));

    await pi.fire("turn_start", { type: "turn_start" });
    await run(tool, { command: "echo landed", background: true });
    await waitFor(() => pi.messages.length > 0);
    await pi.fire("turn_start", { type: "turn_start" });
    await pi.fire("agent_settled", { type: "agent_settled" });
    stop();

    expect(String(pi.messages[0]?.content)).toContain("landed");
    expect(pi.messages[0]?.options).toEqual({ deliverAs: "steer" });
    expect(pi.messages).toHaveLength(1);
    expect(reports).toEqual([]);
  });

  it("tells the person of one steered too late for the reply to carry it", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const reports: BackgroundReport[] = [];
    const stop = onBackgroundReport((report) => reports.push(report));

    await pi.fire("turn_start", { type: "turn_start" });
    await run(tool, { command: "echo late", background: true });
    await waitFor(() => pi.messages.length > 0);
    await pi.fire("agent_settled", { type: "agent_settled" });
    stop();

    expect(pi.messages).toHaveLength(1);
    expect(reports.map((report) => report.outcome)).toEqual(["finished"]);
  });

  it("names a run its own timeout stopped, rather than a failure", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const reports: BackgroundReport[] = [];
    const stop = onBackgroundReport((report) => reports.push(report));

    await run(tool, { command: "sleep 30", timeout: 1, background: true });
    await waitFor(() => pi.messages.length > 0, 15_000);
    stop();

    expect(String(pi.messages[0]?.content)).toContain("timeout you gave it");
    expect(reports.map((report) => report.outcome)).toEqual(["timed-out"]);
  });

  it("says so when the command failed, with its exit code", async () => {
    const pi = withExtension();
    const { tool } = bashTool();

    await run(tool, { command: "echo nope >&2; exit 2", background: true });
    await waitFor(() => pi.messages.length > 0);

    expect(String(pi.messages[0]?.content)).toContain("failed (exit 2)");
    expect(String(pi.messages[0]?.content)).toContain("nope");
  });

  it("tells the agent of a job the person stopped from the panel", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const reports: BackgroundReport[] = [];
    const stop = onBackgroundReport((report) => reports.push(report));

    await run(tool, { command: "sleep 30", background: true });
    expect(stopBackgroundTask("bg-1")).toBe(true);
    await waitFor(() => pi.messages.length > 0);
    stop();

    expect(String(pi.messages[0]?.content)).toBe(
      "Background command bg-1 was stopped by the user: sleep 30"
    );
    expect(pi.messages[0]?.options).toBeUndefined();
    // They pressed Stop: no notice back to them.
    expect(reports).toEqual([]);
  });

  it("tells the agent of a served page the person stopped from the panel", async () => {
    const pi = withExtension();
    reportUserStopped(
      "The page served at http://127.0.0.1:8771/ was stopped by the user."
    );
    await waitFor(() => pi.messages.length > 0);

    expect(String(pi.messages[0]?.content)).toBe(
      "The page served at http://127.0.0.1:8771/ was stopped by the user."
    );
  });

  it("stays quiet about a job the agent killed on purpose", async () => {
    // It already knows: it asked. Waking a turn to say so is noise the user
    // pays for.
    const pi = withExtension();
    const { tool } = bashTool();
    const killTool = pi.tools.get("kill_process") as FakeTool;

    await run(tool, { command: "sleep 30", background: true });
    await killTool.execute("call-2", { id: "bg-1" });
    await new Promise((resolve) => setTimeout(resolve, 500));

    expect(pi.messages).toEqual([]);
  });
});

describe("surviving a stop", () => {
  /**
   * The queue a follow-up sits in is cleared when a turn is stopped (on
   * purpose), because one that survives Stop is a Stop button that halts the
   * reply and lets the agent carry straight on. A build that finished at that
   * moment must not be swept up with it, so the news is held here until
   * something actually picks it up.
   */
  it("says it again after a stop swallowed the first attempt", async () => {
    const pi = withExtension();
    const { tool } = bashTool();

    await pi.fire("turn_start", { type: "turn_start" });
    await run(tool, { command: "echo survived", background: true });
    await waitFor(() => pi.messages.length > 0);

    // What `stop()` does: empty the queue, and say so. The handover no longer
    // counts, so it goes on the record when the turn has settled.
    notifyConversationQueueCleared();
    await pi.fire("agent_settled", { type: "agent_settled" });

    expect(pi.messages).toHaveLength(2);
    expect(String(pi.messages[1]?.content)).toContain("survived");
    // Never a turn of its own: that would be a Stop that starts the agent.
    expect(pi.messages[1]?.options).toBeUndefined();
  });

  it("does not say it twice once a turn has taken it", async () => {
    const pi = withExtension();
    const { tool } = bashTool();

    await pi.fire("turn_start", { type: "turn_start" });
    await run(tool, { command: "echo once", background: true });
    await waitFor(() => pi.messages.length > 0);

    // A step starting is the proof it was taken.
    await pi.fire("turn_start", { type: "turn_start" });
    await pi.fire("agent_settled", { type: "agent_settled" });
    await pi.fire("input", { type: "input" });

    expect(pi.messages).toHaveLength(1);
  });

  it("keeps a job that landed after the handover", async () => {
    // Only what was actually sent is dropped on consumption. A second job
    // finishing in the gap is still owed an announcement.
    const pi = withExtension();
    const { tool } = bashTool();

    await pi.fire("turn_start", { type: "turn_start" });
    await run(tool, { command: "echo first", background: true });
    await waitFor(() => pi.messages.length > 0);
    await run(tool, { command: "echo second", background: true });
    await waitFor(() => pi.messages.length > 1);

    expect(String(pi.messages.at(-1)?.content)).toContain("second");
    expect(String(pi.messages.at(-1)?.content)).not.toContain("first");
  });
});

describe("fetch_background_output", () => {
  it("reads a job that is still running", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    await run(tool, { command: "echo working; sleep 30", background: true });
    await waitFor(() => (getFirstJobOutput() ?? "").includes("working"));

    const out =
      (await fetchTool.execute("call-2", { id: "bg-1" })).content[0]?.text ??
      "";

    expect(out).toContain("running");
    expect(out).toContain("working");
  });

  it("reads a job that has finished", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    await run(tool, { command: "echo all done; exit 0", background: true });
    await waitFor(() => listBackgroundJobs()[0]?.exit != null);

    const out =
      (await fetchTool.execute("call-2", { id: "bg-1" })).content[0]?.text ??
      "";

    expect(out).toContain("exited (code 0)");
    expect(out).toContain("all done");
  });

  it("lists everything when given no id", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    await run(tool, { command: "sleep 30", background: true });
    await run(tool, { command: "sleep 30", background: true });

    const out = (await fetchTool.execute("call-2", {})).content[0]?.text ?? "";

    expect(out).toContain("bg-1");
    expect(out).toContain("bg-2");
  });

  it("says so plainly when nothing has been started", async () => {
    const pi = withExtension();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    expect((await fetchTool.execute("call-2", {})).content[0]?.text).toContain(
      "Nothing has been started"
    );
  });

  it("reports an id it does not know as an error", async () => {
    const pi = withExtension();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;
    const result = await fetchTool.execute("call-2", { id: "bg-99" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "No background process with id bg-99"
    );
  });

  it("drops the pending announcement once the agent has read it", async () => {
    // Reading it yourself is being told. Announcing it afterwards would report
    // a result the agent has already acted on.
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    await pi.fire("turn_start", { type: "turn_start" });
    await run(tool, { command: "echo read by hand", background: true });
    await waitFor(() => pi.messages.length > 0);

    // A Stop handed it back, so it is waiting again.
    notifyConversationQueueCleared();
    await fetchTool.execute("call-2", { id: "bg-1" });
    await pi.fire("agent_settled", { type: "agent_settled" });

    expect(pi.messages).toHaveLength(1);
  });

  it("does not swallow an unsent notice when an earlier one is read", async () => {
    // The regression: notices used to be dropped by position ("the first n
    // went out"), and reading one removes it from the middle, so the count
    // then discarded a notice that had never been sent. That job finished and
    // was never mentioned again.
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    await pi.fire("turn_start", { type: "turn_start" });
    await run(tool, { command: "echo alpha", background: true });
    await waitFor(() => pi.messages.length > 0);
    await run(tool, { command: "echo beta", background: true });
    await waitFor(() => pi.messages.length > 1);

    // A Stop hands both back; reading the first takes it from the list.
    notifyConversationQueueCleared();
    await fetchTool.execute("call-2", { id: "bg-1" });
    await pi.fire("agent_settled", { type: "agent_settled" });

    expect(String(pi.messages.at(-1)?.content)).toContain("beta");
    expect(String(pi.messages.at(-1)?.content)).not.toContain("alpha");
  });
});

describe("output too big to hand over whole", () => {
  it("keeps the tail, and says the rest was dropped", async () => {
    // The verdict is at the end: a failing build's error is its last lines,
    // not its first, so the front is what goes.
    const pi = withExtension();
    const { tool } = bashTool();

    await run(tool, {
      command:
        'for i in $(seq 1 400); do echo "line $i padding padding padding padding"; done; echo THE_LAST_LINE',
      background: true,
    });
    await waitFor(() => pi.messages.length > 0, 15_000);

    const content = String(pi.messages[0]?.content);

    expect(content).toContain("earlier output dropped");
    expect(content).toContain("THE_LAST_LINE");
    expect(content).not.toContain("line 1 padding");
  });
});

describe("the session going away", () => {
  it("stops everything and stops listening", async () => {
    const pi = withExtension();
    const { tool } = bashTool();

    await run(tool, { command: "sleep 30", background: true });
    await pi.fire("session_shutdown", { type: "session_shutdown" });

    expect(listBackgroundJobs()[0]?.exit?.killed).toBe(true);
    // Unsubscribed, so a later job cannot announce itself into a dead session.
    expect(pi.messages).toEqual([]);
  });
});

describe("kill_process", () => {
  it("stops one by id", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const killTool = pi.tools.get("kill_process") as FakeTool;

    await run(tool, { command: "sleep 30", background: true });
    const result = await killTool.execute("call-2", { id: "bg-1" });

    expect(result.content[0]?.text).toContain("Stopped bg-1");
    await waitFor(() => listBackgroundJobs()[0]?.exit != null);
  });

  it("stops everything when given no id", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const killTool = pi.tools.get("kill_process") as FakeTool;

    await run(tool, { command: "sleep 30", background: true });
    await run(tool, { command: "sleep 30", background: true });

    expect((await killTool.execute("call-3", {})).content[0]?.text).toContain(
      "2 processes"
    );
  });

  it("says there was nothing to stop rather than pretending", async () => {
    const pi = withExtension();
    const killTool = pi.tools.get("kill_process") as FakeTool;

    expect((await killTool.execute("call-4", {})).content[0]?.text).toContain(
      "Nothing was running"
    );
  });

  it("reports an id it does not know as an error", async () => {
    const pi = withExtension();
    const killTool = pi.tools.get("kill_process") as FakeTool;
    const result = await killTool.execute("call-5", { id: "bg-99" });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "No background process with id bg-99"
    );
  });

  it("says a job already finished rather than claiming to have stopped it", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const killTool = pi.tools.get("kill_process") as FakeTool;

    await run(tool, { command: "true", background: true });
    await waitFor(() => listBackgroundJobs()[0]?.exit != null);

    expect(
      (await killTool.execute("call-6", { id: "bg-1" })).content[0]?.text
    ).toContain("had already finished");
  });
});

describe("how a job reads at each stage", () => {
  it("shows a running job that has not printed yet", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    await run(tool, { command: "sleep 30", background: true });

    expect(
      (await fetchTool.execute("call-2", { id: "bg-1" })).content[0]?.text
    ).toContain("nothing printed yet");
  });

  it("distinguishes a finished job that printed nothing", async () => {
    // "nothing yet" and "nothing at all" are different answers, and a build
    // that produced no output is a result rather than a wait.
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;

    await run(tool, { command: "true", background: true });
    await waitFor(() => listBackgroundJobs()[0]?.exit != null);

    expect(
      (await fetchTool.execute("call-2", { id: "bg-1" })).content[0]?.text
    ).toContain("it printed nothing");
  });

  it("shows a killed job as stopped, not as an exit code", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;
    const killTool = pi.tools.get("kill_process") as FakeTool;

    await run(tool, { command: "sleep 30", background: true });
    await killTool.execute("call-2", { id: "bg-1" });

    expect(
      (await fetchTool.execute("call-3", { id: "bg-1" })).content[0]?.text
    ).toContain("stopped");
  });

  it("counts one stopped process as one, not as 1 processes", async () => {
    const pi = withExtension();
    const { tool } = bashTool();
    const killTool = pi.tools.get("kill_process") as FakeTool;

    await run(tool, { command: "sleep 30", background: true });

    expect((await killTool.execute("call-2", {})).content[0]?.text).toContain(
      "1 process:"
    );
  });
});

describe("waiting on a background job", () => {
  /** The wait's answer, its redraws, and how long it took. */
  const wait = async (params: Record<string, unknown>) => {
    const pi = withExtension();
    const fetchTool = pi.tools.get("fetch_background_output") as FakeTool;
    const shown: string[] = [];
    const started = Date.now();
    const result = await fetchTool.execute(
      "call-wait",
      params,
      undefined,
      (partial: { content: Array<{ text: string }> }) =>
        shown.push(partial.content[0]?.text ?? "")
    );
    return {
      pi,
      text: result.content[0]?.text ?? "",
      shown,
      ms: Date.now() - started,
    };
  };

  it("returns as soon as the job finishes, not when the wait runs out", async () => {
    const { tool } = bashTool();
    await run(tool, { command: "sleep 1; echo built", background: true });
    const { text, ms, pi } = await wait({ id: "bg-1", wait_seconds: 60 });

    expect(ms).toBeLessThan(10_000);
    expect(text).toContain("It finished.");
    expect(text).toContain("built");
    // Seen in the wait: no finished notice says it again.
    await pi.fire("agent_settled", {});
    expect(
      pi.messages.filter(
        (m) => m.customType === "abacusai-bot-background-finished"
      )
    ).toHaveLength(0);
  }, 20_000);

  it("shows the user the job's output while it waits", async () => {
    const { tool } = bashTool();
    await run(tool, {
      command: "echo step one; sleep 2; echo step two; sleep 1",
      background: true,
    });
    const { shown, text } = await wait({ id: "bg-1", wait_seconds: 60 });

    expect(shown.some((view) => view.includes("step one"))).toBe(true);
    expect(text).toContain("step two");
  }, 20_000);

  it("ends early when the user writes, so they are answered now", async () => {
    const { tool } = bashTool();
    await run(tool, { command: "sleep 30", background: true });
    setTimeout(() => notifyUserMessageWaiting(), 300);
    const { text, ms } = await wait({ id: "bg-1", wait_seconds: 60 });

    expect(ms).toBeLessThan(5_000);
    expect(text).toContain("The user wrote while you waited");
    expect(text).toContain("running");
  }, 20_000);

  it("stops at the text it was told to wait for", async () => {
    const { tool } = bashTool();
    await run(tool, {
      command: "sleep 1; echo Listening on port 3000; sleep 30",
      background: true,
    });
    const { text, ms } = await wait({
      id: "bg-1",
      wait_seconds: 60,
      until: "listening on",
    });

    expect(ms).toBeLessThan(10_000);
    expect(text).toContain("was printed while you waited");
    expect(text).toContain("Listening on port 3000");
  }, 20_000);

  it("returns at once when the line it waits for was printed before the wait began", async () => {
    const { tool } = bashTool();
    await run(tool, {
      command: "echo Listening on port 3000; sleep 30",
      background: true,
    });
    await waitFor(() => (getFirstJobOutput() ?? "").includes("Listening"));
    const { text, ms } = await wait({
      id: "bg-1",
      wait_seconds: 60,
      until: "listening on",
    });

    expect(ms).toBeLessThan(2_000);
    expect(text).toContain("was already in its output when the wait began");
    expect(text).toContain('since: "now"');
  }, 20_000);

  it("waits for a fresh line after a rebuild when asked for new output only", async () => {
    const { tool } = bashTool();
    // A watch-mode build: compiled once, then (after an edit) compiling again.
    await run(tool, {
      command:
        "echo compiled successfully; sleep 1; echo compiling...; sleep 2; echo compiled  successfully; sleep 30",
      background: true,
    });
    await waitFor(() => (getFirstJobOutput() ?? "").includes("compiling"));
    const fresh = await wait({
      id: "bg-1",
      wait_seconds: 60,
      until: "compiled successfully",
      since: "now",
    });

    // Not the old line from before the edit: the new one, two seconds on.
    expect(fresh.ms).toBeGreaterThan(1_000);
    expect(fresh.text).toContain("was printed while you waited");
  }, 20_000);

  it("ignores case and runs of spaces in the line it waits for", async () => {
    const { tool } = bashTool();
    await run(tool, {
      command: "sleep 1; echo Listening  ON   port 3000; sleep 30",
      background: true,
    });
    const { text, ms } = await wait({
      id: "bg-1",
      wait_seconds: 60,
      until: "listening on port",
    });

    expect(ms).toBeLessThan(10_000);
    expect(text).toContain("was printed while you waited");
  }, 20_000);

  it("still finds a ready line after more than the kept output scrolled past it", async () => {
    const { tool } = bashTool();
    await run(tool, {
      command:
        "echo Ready on port 3000; i=0; while [ $i -lt 2000 ]; do echo log line $i padded with words to fill the buffer quickly; i=$((i+1)); done; sleep 30",
      background: true,
    });
    await waitFor(() => (getFirstJobOutput() ?? "").includes("log line 1999"));
    expect(getFirstJobOutput()).not.toContain("Ready on port 3000");
    const { text, ms } = await wait({
      id: "bg-1",
      wait_seconds: 60,
      until: "ready on port",
    });

    expect(ms).toBeLessThan(2_000);
    expect(text).toContain("was already in its output when the wait began");
  }, 20_000);

  it("matches a line split mid-word across two pieces of output", async () => {
    const { tool } = bashTool();
    await run(tool, {
      command:
        "sleep 1; printf Listen; sleep 1; printf 'ing on port 3000\\n'; sleep 30",
      background: true,
    });
    const { text, ms } = await wait({
      id: "bg-1",
      wait_seconds: 60,
      until: "listening on",
      since: "now",
    });

    expect(ms).toBeLessThan(10_000);
    expect(text).toContain("was printed while you waited");
  }, 20_000);

  it("keeps a ready line findable when thousands of other lines came before it", async () => {
    const { tool } = bashTool();
    await run(tool, {
      command:
        "i=0; while [ $i -lt 6000 ]; do echo installing package $i; i=$((i+1)); done; echo Ready on port 3000; i=0; while [ $i -lt 1500 ]; do echo log line $i padded with words to fill the kept output; i=$((i+1)); done; sleep 30",
      background: true,
    });
    await waitFor(
      () => (getFirstJobOutput() ?? "").includes("log line 1499"),
      15_000
    );
    expect(getFirstJobOutput()).not.toContain("Ready on port 3000");
    const { text } = await wait({
      id: "bg-1",
      wait_seconds: 60,
      until: "ready on port",
    });

    expect(text).toContain("was already in its output when the wait began");
  }, 30_000);

  it("stays cheap when a job prints one endless line", async () => {
    const { tool } = bashTool();
    const heapBefore = process.memoryUsage().heapUsed;
    const started = Date.now();
    // 40 MB with no line break, as a binary or a minified file sends it.
    await run(tool, {
      command: "head -c 40000000 /dev/zero | tr '\\0' 'a'; echo; echo done",
      background: true,
    });
    await waitFor(() => listBackgroundJobs()[0]?.exit != null, 30_000);
    const elapsed = Date.now() - started;
    const grown = process.memoryUsage().heapUsed - heapBefore;

    expect(getFirstJobOutput()?.length ?? 0).toBeLessThanOrEqual(64_000);
    expect(elapsed).toBeLessThan(8_000);
    expect(grown).toBeLessThan(150_000_000);
  }, 40_000);

  it("says it is still running when the wait runs out", async () => {
    const { tool } = bashTool();
    await run(tool, { command: "sleep 30", background: true });
    const { text } = await wait({ id: "bg-1", wait_seconds: 1 });

    expect(text).toContain("Still running when the wait ran out");
  }, 20_000);

  it("waits on every running job when given no id", async () => {
    const { tool } = bashTool();
    await run(tool, { command: "sleep 30", background: true });
    await run(tool, { command: "sleep 1; echo second done", background: true });
    const { text, ms } = await wait({ wait_seconds: 60 });

    expect(ms).toBeLessThan(10_000);
    expect(text).toContain("bg-2 finished; bg-1 is still running.");
    expect(text).not.toContain("It finished.");
    expect(text).toContain("second done");
    // Each job's state line once.
    expect(text.split("bg-1  running").length - 1).toBe(1);
    expect(text.split("bg-2  exited").length - 1).toBe(1);
  }, 20_000);
});

describe("a blind sleep while a job runs in the background", () => {
  it("is answered with the way to wait for the job it checks, and not run", async () => {
    const { tool, base } = bashTool();
    await run(tool, {
      command: "echo installing > install.log; sleep 30",
      background: true,
    });
    const result = await tool.execute("call-2", {
      command: "sleep 90; tail -5 install.log",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Not run: bg-1 is still running");
    expect(result.content[0]?.text).toContain('id:"bg-1" and wait_seconds:90');
    expect(result.content[0]?.text).toContain("it waits the same time");
    expect(result.content[0]?.text).not.toContain("up to 120");
    expect(base.calls).toHaveLength(0);
  });

  it("names no job when the check is about none of them, and offers the plain interruptible wait", async () => {
    const { tool, base } = bashTool();
    await run(tool, { command: "sleep 30; echo dev server", background: true });
    const result = await tool.execute("call-2", {
      command: "sleep 30; ls screenshots",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "fetch_background_output with wait_seconds:30 and no id"
    );
    expect(result.content[0]?.text).not.toContain("bg-1");
    expect(base.calls).toHaveLength(0);
  });

  it("runs a short sleep as written when something does", async () => {
    const { tool, base } = bashTool();
    await run(tool, { command: "sleep 30", background: true });
    await run(tool, { command: "sleep 3; curl -s localhost:3000" });

    expect(base.calls).toEqual([
      { command: "sleep 3; curl -s localhost:3000" },
    ]);
  });

  const sleeps: [command: string, seconds: number | null][] = [
    ["sleep 90; tail -5 install.log", 90],
    ["cd 'C:/Users/x y/app' && sleep 2m && ls", 120],
    ['cd "$TMPDIR" ; sleep 45', 45],
    ["sleep 0.5", 0.5],
    ["echo sleep 90", null],
    ["sleepy 90", null],
    ["npm run build && sleep 90", null],
  ];
  it.each(sleeps)("reads the leading sleep of %s", (command, seconds) => {
    expect(leadingSleepSeconds(command)).toBe(seconds);
  });
});

describe("a long sleep with nothing in the background", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  /** The call, started; the fake clock moves it on. */
  const start = (
    tool: ReturnType<typeof bashTool>["tool"],
    params: Record<string, unknown>,
    signal?: AbortSignal
  ) =>
    (
      tool.execute as unknown as (
        id: string,
        params: Record<string, unknown>,
        signal?: AbortSignal
      ) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>
    )("call-2", params, signal);
  const textOf = (result: { content: Array<{ text: string }> }) =>
    result.content.map((block) => block.text).join("\n");

  it("is waited out by the agent, then what comes after it runs", async () => {
    vi.useFakeTimers();
    const { tool, base } = bashTool();
    const call = start(tool, {
      command: "cd app && sleep 90; echo ok",
      timeout: 120,
    });
    await vi.advanceTimersByTimeAsync(89_000);
    expect(base.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    const result = await call;

    expect(base.calls).toEqual([
      { command: "cd app && echo ok", timeout: 120 },
    ]);
    expect(textOf(result)).toBe("foreground ran");
  });

  it("ends when the user writes, and says what after it was not run", async () => {
    vi.useFakeTimers();
    const { tool, base } = bashTool();
    const call = start(tool, {
      command: "sleep 600; echo ready",
      timeout: 600,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    notifyUserMessageWaiting();
    const result = await call;

    expect(result.isError).toBeUndefined();
    expect(textOf(result)).toContain("Waited 10s of the 600s sleep");
    expect(textOf(result)).toContain("the user wrote while you waited");
    expect(textOf(result)).toContain("(echo ready)");
    expect(base.calls).toHaveLength(0);
  });

  it("is cut at two minutes, and the model is told to say where things stand", async () => {
    vi.useFakeTimers();
    const { tool, base } = bashTool();
    const call = start(tool, {
      command: "sleep 600; echo ready",
      timeout: 600,
    });
    await vi.advanceTimersByTimeAsync(BLIND_SLEEP_MAX_SECONDS * 1_000);
    const text = textOf(await call);

    expect(base.calls).toEqual([{ command: "echo ready", timeout: 600 }]);
    expect(text).toContain("foreground ran");
    expect(text).toContain("The 600s sleep was cut to 120s");
    expect(text).toContain("tell the user in one line where it stands");
  });

  it("runs nothing more when the sleep is all there is", async () => {
    vi.useFakeTimers();
    const { tool, base } = bashTool();
    const short = start(tool, { command: "sleep 20" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(textOf(await short)).toBe("Waited 20s.");
    const long = start(tool, { command: "sleep 10m" });
    await vi.advanceTimersByTimeAsync(BLIND_SLEEP_MAX_SECONDS * 1_000);
    expect(textOf(await long)).toContain("The 600s sleep was cut to 120s");

    expect(base.calls).toHaveLength(0);
  });

  it("stops at Stop, as pi's own bash does", async () => {
    vi.useFakeTimers();
    const { tool, base } = bashTool();
    const stop = new AbortController();
    const call = start(tool, { command: "sleep 300; ls" }, stop.signal);
    await vi.advanceTimersByTimeAsync(5_000);
    stop.abort();

    await expect(call).rejects.toThrow("Command aborted");
    expect(base.calls).toHaveLength(0);
  });

  it("goes to pi as written when it is short, or joined so the rest would change", async () => {
    const { tool, base } = bashTool();
    for (const command of [
      "sleep 3; curl -s localhost:3000",
      "sleep 30 & echo started",
      "sleep 30 || echo failed",
      "sleep 30 | cat",
      "npm run build && sleep 90",
    ])
      await run(tool, { command });

    expect(base.calls).toHaveLength(5);
  });

  it("goes to pi as written when its own timeout would stop it first", async () => {
    // pi kills it at the deadline and says so; that report stays as it was.
    const { tool, base } = bashTool();
    await run(tool, { command: "sleep 30", timeout: 1 });
    await run(tool, { command: "sleep 600; echo ready", timeout: 60 });

    expect(base.calls).toEqual([
      { command: "sleep 30", timeout: 1 },
      { command: "sleep 600; echo ready", timeout: 60 },
    ]);
  });

  const splits: [
    command: string,
    split: { before: string; seconds: number; rest: string } | null,
  ][] = [
    ["sleep 600", { before: "", seconds: 600, rest: "" }],
    [
      "sleep 240; echo pronto",
      { before: "", seconds: 240, rest: "echo pronto" },
    ],
    [
      "cd 'C:/Users/x y/app' && sleep 2m && ls",
      { before: "cd 'C:/Users/x y/app' && ", seconds: 120, rest: "ls" },
    ],
    [
      "sleep 30\ncurl -s localhost:3000",
      { before: "", seconds: 30, rest: "curl -s localhost:3000" },
    ],
    ["sleep 30 & echo started", null],
    ["sleep 30 || true", null],
    ["echo sleep 90", null],
  ];
  it.each(splits)("splits %j", (command, split) => {
    expect(splitLeadingSleep(command)).toEqual(split);
  });
});

describe("which running job a check after a sleep is about", () => {
  const job = (id: string, command: string, output = "") =>
    ({
      id,
      command,
      label: null,
      cwd: ".",
      startedAt: 0,
      lastOutputAt: null,
      output,
      exit: null,
      notifyOnExit: true,
    }) as never;
  const jobs = [
    job("bg-1", "npm run dev", "Local: http://localhost:5173"),
    job("bg-2", "./install.sh > install.log 2>&1"),
  ];
  const rows: [command: string, ids: string[]][] = [
    ["sleep 60; tail -5 install.log", ["bg-2"]],
    ["sleep 20; curl -s http://localhost:5173/health", ["bg-1"]],
    ["sleep 30; ls screenshots", []],
    ["sleep 45; echo ok", []],
  ];
  it.each(rows)("%s", (command, ids) => {
    expect(
      jobsTheCheckNames(command, jobs).map((j) => (j as { id: string }).id)
    ).toEqual(ids);
  });
});
