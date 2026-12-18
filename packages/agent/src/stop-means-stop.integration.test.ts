/**
 * Stop means stop (KB-266, KB-254), through the real loops, a scripted model
 * and the host's own queue. Once a Stop lands, the stopped turn makes no
 * further model request and starts no tool, whichever path tries: pi's retry
 * of a call that failed as the Stop landed, pi going on for a message queued
 * as the run ended, or one of the loop's own asks. A mid-run message that
 * only says "stop" is the Stop button; one that says more stays a steer.
 * Both loops: the coding session and the chat-app (forever) engine.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  FakeProvider,
  fakeProviderConfig,
  type Reply,
} from "@abacus-ai/test-support/fake-provider";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { abacusV1BaseUrl } from "./abacus-endpoint.js";
import { HostCore, type HostSession } from "./agui/queue.js";
import { resetBackgroundJobs } from "./background-processes.js";
import { BotSession } from "./bot/bot-session.js";
import { TURN_END_JUDGE_MODEL } from "./promised-work.js";
import type { DesktopEvent } from "./protocol.js";
import { AbacusBotSession } from "./session.js";

const PROMISE = "Three files changed so far. Reading the rest now.";
const READ_CALL = { name: "ls", args: { path: "." } };

let provider: FakeProvider;
let home: string;
const realFetch = globalThis.fetch;

beforeAll(async () => {
  provider = await FakeProvider.start();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "stop-means-stop-home-"));
  process.env.ABACUSAI_BOT_HOME = home;
  process.env.ABACUSAI_BOT_BOT_DIR = path.join(home, "bot");
  fs.mkdirSync(path.join(home, "bot"));
  fs.writeFileSync(
    path.join(home, "config.json"),
    fakeProviderConfig(provider)
  );
});

afterAll(async () => {
  await provider.close();
  fs.rmSync(home, { recursive: true, force: true });
});

beforeEach(() => {
  process.env.ABACUSAI_BOT_AUDIENCE = "owner";
  process.env.ABACUS_API_KEY = ["judge", "test", "key"].join("-");
  provider.calls.length = 0;
  // The turn-end judge (promised-work.ts): the promise reads as going on now.
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const body =
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as {
            model?: string;
            messages?: Array<{ content: string }>;
          })
        : {};
    if (
      !url.startsWith(abacusV1BaseUrl()) ||
      body.model !== TURN_END_JUDGE_MODEL
    )
      return realFetch(input, init);
    const shown = body.messages?.[0]?.content ?? "";
    return Promise.resolve(
      Response.json({
        choices: [
          { message: { content: shown.includes(PROMISE) ? "A" : "B" } },
        ],
      })
    );
  });
});

afterEach(async () => {
  delete process.env.ABACUSAI_BOT_AUDIENCE;
  delete process.env.ABACUS_API_KEY;
  vi.restoreAllMocks();
  resetBackgroundJobs();
  // Nothing of this test may land in the next one's call log.
  await quiet();
});

type Loop = HostSession & {
  start(): Promise<void>;
  send(text: string, turn?: { messageId?: string }): Promise<void>;
  steer(text: string, messageId?: string): Promise<void>;
  stop(): Promise<void>;
  dispose(): void;
};

const LOOPS: Array<[string, new (options: never) => Loop]> = [
  ["the session loop", AbacusBotSession as never],
  ["the bot loop", BotSession as never],
];

const loops: Loop[] = [];
afterEach(() => {
  for (const loop of loops.splice(0)) loop.dispose();
});

/** A loop whose events also go to `onEvent`, synchronously, as it emits them. */
const start = async (
  Loop: new (options: never) => Loop,
  onEvent?: (event: DesktopEvent) => void
): Promise<{ loop: Loop; events: DesktopEvent[] }> => {
  const events: DesktopEvent[] = [];
  const loop = new Loop({
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), "stop-means-stop-cwd-")),
    mode: "yolo",
    hostServices: false,
    emit: (event: DesktopEvent) => {
      events.push(event);
      onEvent?.(event);
    },
  } as never);
  loops.push(loop);
  await loop.start();
  return { loop, events };
};

const agentEvents = (events: DesktopEvent[], type: string): unknown[] =>
  events.flatMap((event) =>
    event.type === "event" && event.event.type === type ? [event.event] : []
  );

const isAgentEvent = (event: DesktopEvent, type: string): boolean =>
  event.type === "event" && event.event.type === type;

const outcomes = (events: DesktopEvent[]): unknown[] =>
  agentEvents(events, "turn_complete").flatMap((event) => {
    const outcome = (event as { outcome?: { kind: string } }).outcome;
    return outcome != null ? [outcome.kind] : [];
  });

const until = async (check: () => boolean, timeoutMs = 10_000) => {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

/** Until the provider has had no new request for a while: a leak shows up by then. */
const quiet = async (quietMs = 300): Promise<void> => {
  let seen = provider.calls.length;
  let since = Date.now();
  while (Date.now() - since < quietMs) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (provider.calls.length !== seen) {
      seen = provider.calls.length;
      since = Date.now();
    }
  }
};

/** The model's replies in order, the last repeated. */
const scripted = (replies: Reply[]): void => {
  provider.script(
    (_call, index) => replies[Math.min(index, replies.length - 1)]!
  );
};

describe.each(LOOPS)("%s", (_name, Loop) => {
  it("does not retry a call that failed as the Stop landed, nor run the retry's tool call", async () => {
    scripted([
      { fail: { status: 503, message: "The model is overloaded." } },
      { say: "", call: READ_CALL },
      { say: "Done." },
    ]);
    let stopping: Promise<void> | undefined;
    // The Stop lands as pi arms its backoff: the window the field log showed.
    const { loop, events } = await start(Loop, (event) => {
      if (stopping == null && isAgentEvent(event, "retry"))
        stopping = loops.at(-1)!.stop();
    });
    const turn = loop.send("read the files");
    await until(() => stopping != null);
    const stoppedAt = Date.now();
    await stopping;
    await turn;
    await quiet();

    expect(provider.calls).toHaveLength(1);
    expect(agentEvents(events, "tool_execution_start")).toHaveLength(0);
    // The backoff ended with the Stop, not after it.
    expect(Date.now() - stoppedAt).toBeLessThan(1_500);
    expect(outcomes(events)).toEqual(["stopped"]);
  });

  it("does not go on for a message queued as the stopped run ended", async () => {
    let calls = 0;
    provider.script(() =>
      ++calls === 1
        ? { stall: { say: "Working on it." } }
        : { say: "", call: READ_CALL }
    );
    const { loop, events } = await start(Loop);
    const turn = loop.send("read the files");
    await until(() => provider.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // The Stop clears pi's queue, then aborts; a notice or steer an
    // extension queues meanwhile (a finished job, a budget note) is the
    // same as this one.
    const stopping = loop.stop();
    void loop.steer("and check the tests too").catch(() => undefined);
    await stopping;
    await turn;
    await quiet();

    expect(provider.calls).toHaveLength(1);
    expect(agentEvents(events, "tool_execution_start")).toHaveLength(0);
  });

  it("does not ask for promised work once the Stop landed", async () => {
    scripted([
      { say: PROMISE },
      { say: "", call: READ_CALL },
      { say: "Done." },
    ]);
    let stopping: Promise<void> | undefined;
    // The Stop lands as the ask goes out.
    const { loop, events } = await start(Loop, (event) => {
      if (stopping == null && isAgentEvent(event, "promised_work_recovery"))
        stopping = loops.at(-1)!.stop();
    });
    await loop.send("read the files");
    await stopping;
    await quiet();

    expect(stopping).toBeDefined();
    expect(provider.calls).toHaveLength(1);
    expect(agentEvents(events, "tool_execution_start")).toHaveLength(0);
  });

  describe("a mid-run message", () => {
    /** The loop behind the host's queue, as both front ends drive it. */
    const hosted = async () => {
      const events: DesktopEvent[] = [];
      let core: HostCore | undefined;
      const { loop } = await start(Loop, (event) =>
        core?.onSessionEvent(event)
      );
      core = new HostCore(loop, (event) => events.push(event));
      return { core, events };
    };

    it("that only says stop stops the turn as the Stop button does", async () => {
      let calls = 0;
      provider.script(() =>
        ++calls === 1
          ? { stall: { say: "Building the project now." } }
          : { say: "Stopped, but next I'll build the rest.", call: READ_CALL }
      );
      const { core, events } = await hosted();
      const turn = core.handle({
        type: "send",
        message: "build it",
        messageId: "m1",
      });
      await until(() => provider.calls.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 100));
      await core.handle({ type: "send", message: "STOP!", messageId: "m2" });
      await turn;
      await quiet();

      expect(provider.calls).toHaveLength(1);
      expect(agentEvents(events, "tool_execution_start")).toHaveLength(0);
      expect(outcomes(events)).toEqual(["stopped"]);
      expect(core.queue).toEqual([]);
      expect(agentEvents(events, "user_message_steered")).toEqual([
        { type: "user_message_steered", content: "STOP!", messageId: "m2" },
      ]);
      // A chat app or the phone hears one line, and both messages close.
      expect(agentEvents(events, "turn_answer")).toEqual([
        {
          type: "turn_answer",
          messageIds: ["m1", "m2"],
          text: "Stopped.",
          settled: true,
        },
      ]);
      expect(agentEvents(events, "turn_reply")).toEqual([
        {
          type: "turn_reply",
          messageIds: ["m1", "m2"],
          text: "",
          failed: false,
        },
      ]);
    });

    it("that says more stays a steer, and the turn goes on", async () => {
      let release: (() => void) | undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const steer = "stop using ls and use find instead";
      provider.script(async (_call, index) => {
        if (index === 0) {
          await held;
          return { say: "", call: READ_CALL };
        }
        return { say: "Done with find." };
      });
      const { core, events } = await hosted();
      const turn = core.handle({ type: "send", message: "list the files" });
      await until(() => provider.calls.length === 1);
      await core.handle({ type: "send", message: steer });
      release?.();
      await turn;

      expect(
        provider.calls.some((call) =>
          call.userText.some((text) => text.includes(steer))
        )
      ).toBe(true);
      expect(outcomes(events)).toEqual(["reply"]);
      expect(agentEvents(events, "turn_answer")).toEqual([]);
    });
  });
});

it("runs a 'stop' sent with no turn running as a message like any other", async () => {
  scripted([{ say: "Nothing is running." }]);
  const events: DesktopEvent[] = [];
  let core: HostCore | undefined;
  const { loop } = await start(AbacusBotSession as never, (event) =>
    core?.onSessionEvent(event)
  );
  core = new HostCore(loop, (event) => events.push(event));
  await core.handle({ type: "send", message: "stop" });

  expect(provider.calls).toHaveLength(1);
  expect(outcomes(events)).toEqual(["reply"]);
});
