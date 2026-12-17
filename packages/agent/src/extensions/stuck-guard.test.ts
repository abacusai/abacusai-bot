import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import { AguiEmitter } from "../agui/emit.js";
import { RunController } from "../agui/runs.js";
import { HostSink } from "../agui/sink.js";
import type { AguiEvent } from "../agui/wire.js";
import { OwnedTurn } from "../owned-turn.js";
import {
  createStuckGuard,
  errorFingerprint,
  expectedExit,
  judgeComplaint,
} from "./stuck-guard.js";

type Handler = (event: unknown, ctx?: unknown) => unknown;

/** The guard on a fake pi: its handlers, driven one turn at a time. */
function guardRig(verdict: boolean | null) {
  const handlers = new Map<string, Handler>();
  const pi = {
    on: (name: string, handler: Handler) => handlers.set(name, handler),
    sendMessage: () => undefined,
  } as unknown as ExtensionAPI;
  const judged: string[] = [];
  let owned = new OwnedTurn();
  createStuckGuard(
    async (ask) => {
      judged.push(ask);
      return verdict;
    },
    (complained) => owned.noteComplaint(complained)
  )(pi);
  const fire = async (name: string, event: unknown = {}) =>
    await handlers.get(name)?.(event, { cwd: "/" });
  /** One turn: the user's message, a shell command, the reply, settled. */
  const turn = async (prompt: string): Promise<OwnedTurn> => {
    owned = new OwnedTurn();
    await fire("before_agent_start", { prompt });
    await fire("tool_result", {
      toolName: "bash",
      isError: false,
      content: [],
      input: {},
    });
    await fire("agent_end", {
      messages: [{ role: "assistant", content: "Done: it works now." }],
    });
    await fire("agent_settled");
    return owned;
  };
  return { judged, turn };
}

/** The agent's AG-UI emitter with one run open, as the host drives it. */
function emitterRig() {
  const out: AguiEvent[] = [];
  const sink = new HostSink({ mode: "fd", write: () => undefined });
  const runs: RunController = new RunController({
    threadId: "t-1",
    write: (event) => sink.writeAgui(event),
    closeOpenParts: () => emitter.closeOpenParts(),
    model: () => emitter.model(),
    onOpen: () => emitter.runOpened(),
  });
  const emitter: AguiEmitter = new AguiEmitter({
    threadId: "t-1",
    incarnation: "inc-1",
    runs,
    approvalTimeoutMs: () => Number.POSITIVE_INFINITY,
    now: () => 0,
    log: () => undefined,
  });
  sink.attach({
    emitter,
    runs,
    write: (line) => out.push(JSON.parse(line) as AguiEvent),
  });
  const token = runs.mint("run-1");
  runs.open(token, "run-1", { serverInitiated: false });
  runs.setCurrent(token);
  return { out, sink, runs, token };
}

/** The verdict the run's RUN_FINISHED carries, once the owned turn closes. */
const finishedVerdict = (owned: OwnedTurn): unknown => {
  const r = emitterRig();
  owned.hold((outcome) =>
    r.sink.emit({ type: "event", event: { type: "turn_complete", outcome } })
  );
  owned.close(false);
  r.runs.settle(r.token);
  const finished = r.out.find((event) => event.type === "RUN_FINISHED") as
    | { metadata?: { abacus?: { complained?: unknown } } }
    | undefined;
  expect(finished).toBeDefined();
  return finished?.metadata?.abacus?.complained;
};

describe("stuck guard verdict on the turn's outcome", () => {
  it.each<[string, boolean | null, boolean | undefined]>([
    ["a complaint", true, true],
    ["no complaint", false, false],
    ["no answer from the judge", null, undefined],
  ])("%s rides RUN_FINISHED", async (_, verdict, carried) => {
    const rig = guardRig(verdict);
    // The first turn ran work: nothing before it to judge.
    const first = await rig.turn("Build the game");
    expect(rig.judged).toEqual([]);
    expect(first.outcome(false)).toEqual({ kind: "reply" });

    const second = await rig.turn("u didnt do all of it. so stop lying");
    expect(rig.judged).toEqual(["u didnt do all of it. so stop lying"]);
    expect(second.outcome(false).complained).toBe(carried);
    expect(finishedVerdict(second)).toBe(carried);
  });

  it("drops a verdict that lands after the turn closed", () => {
    const owned = new OwnedTurn();
    owned.close(false);
    owned.noteComplaint(true);
    expect(owned.outcome(false)).toEqual({ kind: "reply" });
  });
});

describe("judgeComplaint", () => {
  const answering = (content: unknown, ok = true) =>
    (async () =>
      ({
        ok,
        json: async () => ({ choices: [{ message: { content } }] }),
      }) as Response) as unknown as typeof fetch;

  it.each<[string, typeof fetch, string, boolean | null]>([
    ["A", answering("A"), "key", true],
    ["B", answering("B."), "key", false],
    ["neither letter", answering("maybe"), "key", null],
    ["a failed call", answering("A", false), "key", null],
    ["no key", answering("A"), "", null],
  ])("%s", async (_, fetchImpl, key, expected) => {
    expect(await judgeComplaint("still broken", "Done.", key, fetchImpl)).toBe(
      expected
    );
  });
});

/** A bash call's error text, as pi's bash tool throws it. */
const failed = (output: string, code: number) => [
  {
    type: "text",
    text: `${output ? `${output}\n\n` : ""}Command exited with code ${code}`,
  },
];

describe("expectedExit: a non-zero exit that is an answer, not a failure", () => {
  it.each<[string, string, string, number, boolean]>([
    ["grep with no match", "grep -rn foo src", "", 1, true],
    [
      "grep after a separator echo",
      'echo "==="; grep -n bar a.conf',
      "===",
      1,
      true,
    ],
    [
      "rg, alternation in quotes",
      'cd app && rg -n "a|b" src 2>&1',
      "",
      1,
      true,
    ],
    ["grep at the end of a pipe", "cat log.txt | grep -i warn", "", 1, true],
    ["git grep", "git grep -n needle", "", 1, true],
    ["test false", "test -f out/app.js", "", 1, true],
    ["[ ] false before &&", "[ -d dist ] && ls dist", "", 1, true],
    ["[[ ]] false", "[[ -n $X ]]", "", 1, true],
    [
      "diff found a difference",
      "diff a.txt b.txt",
      "1c1\n< a\n---\n> b",
      1,
      true,
    ],
    [
      "diff output quoting an error",
      "diff old.log new.log",
      "> error: boom",
      1,
      true,
    ],
    ["git diff --quiet", "git diff --quiet -- src", "", 1, true],
    ["which found nothing", "which python3", "", 1, true],
    ["sudo grep", "sudo grep -q x /etc/hosts", "", 1, true],
    ["a full path to grep.exe", "C:/tools/grep.exe foo bar", "", 1, true],
    [
      "grep on a missing file is exit 2",
      "grep foo nope.txt",
      "grep: nope.txt: No such file or directory",
      2,
      false,
    ],
    [
      "cd failed before grep",
      "cd nope && grep -rn foo .",
      "bash: cd: nope: No such file or directory",
      1,
      false,
    ],
    [
      "grep then a failing script",
      "grep -q x f; node build.js",
      "Error: boom",
      1,
      false,
    ],
    [
      "a script that exits 1",
      "node build.js",
      "TypeError: x is undefined",
      1,
      false,
    ],
    ["a test run that exits 1", "npm test", "1 failing", 1, false],
    [
      "python exits 1 before a grep",
      "python3 check.py && grep -q ok out.txt",
      "",
      1,
      false,
    ],
    [
      "grep piped into a failing command",
      "grep foo f | node parse.js",
      "",
      1,
      false,
    ],
    ["curl exit 23", "curl -s -o /dev/null http://x", "", 23, false],
    [
      "plain git diff (exit 1 is a real error)",
      "git diff HEAD~1",
      "",
      1,
      false,
    ],
    ["negated grep", "! grep -q foo f", "", 1, false],
    [
      "cat of a missing file after a grep",
      "grep -q x f && cat out.txt",
      "cat: out.txt: No such file or directory",
      1,
      false,
    ],
  ])("%s", (_, command, output, code, expected) => {
    expect(expectedExit(command, failed(output, code))).toBe(expected);
  });
});

describe("errorFingerprint", () => {
  it("tells apart unrelated commands that print nothing but a separator", () => {
    expect(errorFingerprint(failed("===", 1), "node a.js")).not.toBe(
      errorFingerprint(failed("===", 1), "node b.js")
    );
  });

  it("matches the same error from different commands, line numbers aside", () => {
    expect(
      errorFingerprint(
        failed("at x.js:12\nTypeError: a is undefined", 1),
        "node x.js"
      )
    ).toBe(
      errorFingerprint(
        failed("at x.js:40\nTypeError: a is undefined", 1),
        "node x.js --v"
      )
    );
  });
});

describe("stuck guard within a turn", () => {
  function turnRig() {
    const handlers = new Map<string, Handler>();
    const pi = {
      on: (name: string, handler: Handler) => handlers.set(name, handler),
      sendMessage: () => undefined,
    } as unknown as ExtensionAPI;
    createStuckGuard(async () => null)(pi);
    const fire = async (name: string, event: unknown = {}) =>
      await handlers.get(name)?.(event, { cwd: "/" });
    return { fire };
  }
  const notesFrom = async (
    calls: Array<{
      toolName: string;
      input: unknown;
      content: unknown;
      isError: boolean;
    }>
  ): Promise<string[]> => {
    const { fire } = turnRig();
    await fire("before_agent_start", { prompt: "Find where the port is set" });
    const notes: string[] = [];
    for (const call of calls) {
      const out = (await fire("tool_result", call)) as
        | { content: Array<{ text?: string }> }
        | undefined;
      if (out) notes.push(String(out.content.at(-1)?.text));
    }
    return notes;
  };
  const bash = (command: string, output: string, code: number) => ({
    toolName: "bash",
    input: { command },
    content: failed(output, code),
    isError: true,
  });

  it.each<[string, ReturnType<typeof bash>[], string | null]>([
    [
      "three greps with no match: no note",
      [
        bash('echo "==="; grep -n port a.conf', "===", 1),
        bash('echo "==="; grep -n PORT b.conf', "===", 1),
        bash('echo "==="; rg -n listen src', "===", 1),
      ],
      null,
    ],
    [
      "three different scripts that print only a separator: no note",
      [
        bash("node a.js", "===", 1),
        bash("node b.js", "===", 1),
        bash("node c.js", "===", 1),
      ],
      null,
    ],
    [
      "the same command failing three times: a note",
      [
        bash("node build.js", "TypeError: x is undefined", 1),
        bash("node build.js", "TypeError: x is undefined", 1),
        bash("node build.js", "TypeError: x is undefined", 1),
      ],
      "3 commands you ran this turn failed with the same error.",
    ],
    [
      "the same error from different commands: a note",
      [
        bash(
          "python3 parse.py a",
          "struct.error: unpack requires a buffer of 4 bytes",
          1
        ),
        bash(
          "python3 parse.py b",
          "struct.error: unpack requires a buffer of 4 bytes",
          1
        ),
        bash(
          "python3 parse2.py",
          "struct.error: unpack requires a buffer of 4 bytes",
          1
        ),
      ],
      "3 commands you ran this turn failed with the same error.",
    ],
  ])("%s", async (_, calls, said) => {
    const notes = await notesFrom(calls);
    if (said == null) {
      expect(notes).toEqual([]);
      return;
    }
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^\n\n/);
    expect(notes[0]).toContain(said);
    expect(notes[0]).not.toMatch(/user says/i);
  });

  it("six edits to one file: a note that does not put words in the user's mouth", async () => {
    const edit = {
      toolName: "edit",
      input: { path: "styles.css" },
      content: [{ type: "text", text: "ok" }],
      isError: false,
    };
    const notes = await notesFrom(Array.from({ length: 6 }, () => edit));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain(
      "You have changed styles.css 6 times this turn."
    );
    expect(notes[0]).not.toMatch(/user says|still is not working/i);
  });
});
