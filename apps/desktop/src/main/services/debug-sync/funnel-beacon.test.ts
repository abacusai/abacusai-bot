import fs from "fs";
import os from "os";
import path from "path";

import {
  AgentStatus,
  type DesktopEvent,
  type UserTextTags,
} from "@abacus-ai/contract/agent-types";
import { isFunnelStep } from "@abacus-ai/contract/funnel";
import { PROVIDER_ENV_VARS } from "@abacus-ai/contract/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const home = vi.hoisted(() => ({ current: "" }));
const settings = vi.hoisted(() => ({
  /** null: the settings could not be read; "throw": the read throws. */
  current: {} as
    | {
        serverDebugSync?: boolean;
        apiKeys?: Record<string, string>;
      }
    | null
    | "throw",
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "9.9.9", isPackaged: true },
}));
vi.mock("../../paths", () => ({ abacusBotHome: () => home.current }));
vi.mock("../../profile-home", () => ({ profileBaseDir: () => home.current }));
vi.mock("../config/settings", () => ({
  readSettings: () =>
    settings.current === null || settings.current === "throw"
      ? {}
      : settings.current,
  readSettingsOrNull: () => {
    if (settings.current === "throw") throw new Error("EACCES");
    return settings.current;
  },
}));
vi.mock("../providers/abacus-host", () => ({
  abacusAppHost: () => "https://apps.example.test",
  abacusUserAgent: () => "test-agent",
  abacusRoutellmV1: () => "https://routellm.example.test/v1",
}));

import {
  type TurnChannel,
  TurnLedger,
  turnOpenerOf,
} from "../session/turn-ledger";
import {
  reportFunnelStep,
  reportChatMilestone,
  firstSshReady,
  reportFunnelStepOnce,
  reportFunnelStepAtNextLaunch,
  reportPendingFunnelSteps,
  resetFunnelOnceForTests,
} from "./funnel-beacon";
import {
  createUsageReporter,
  reportSignal,
  successfulWebRead,
} from "./usage-report";

const fetchMock = vi.fn(async () => new Response(null, { status: 404 }));

const STREAK = {
  day: 2,
  streak: 2,
  best: 2,
  today_done: true,
  week: ["done", "done", "later", "later", "later", "later", "later"],
  daily_credits: 100,
  today_credits_left: 64,
  bonus_credits: 500,
  bonus_state: "pending",
  bonus_in_days: 5,
  day_ends_at: "2026-11-20T00:00:00+00:00",
} as const;

beforeEach(() => {
  home.current = fs.mkdtempSync(path.join(os.tmpdir(), "funnel-"));
  settings.current = {};
  fetchMock.mockClear();
  resetFunnelOnceForTests();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fs.rmSync(home.current, { recursive: true, force: true });
});

const requested = (): URL => {
  const [url] = fetchMock.mock.calls[0] as unknown as [URL];
  return url;
};

describe("reportFunnelStep", () => {
  it("sends the step, a code, the install id and the build facts, nothing else", () => {
    reportFunnelStep("signin_result", "http_403");

    expect(fetchMock).toHaveBeenCalledOnce();
    const url = requested();
    expect(url.origin + url.pathname).toBe(
      "https://apps.example.test/api/v1/_abacusaibotFunnelStep"
    );
    expect(url.searchParams.get("step")).toBe("signin_result");
    expect(url.searchParams.get("detail")).toBe("http_403");
    expect(url.searchParams.get("install")).toBe(
      fs.readFileSync(path.join(home.current, "device-id"), "utf-8")
    );
    expect(url.searchParams.get("v")).toBe("9.9.9");
    expect(url.searchParams.get("build")).toBe("packaged");
    expect([...url.searchParams.keys()].sort()).toEqual([
      "arch",
      "build",
      "detail",
      "install",
      "os",
      "step",
      "v",
    ]);
  });

  it("reduces a detail to a short code", () => {
    reportFunnelStep("app_opened", "signed in: bob@example.com <script>");

    expect(requested().searchParams.get("detail")).toBe(
      "signedinbobexamplecomscript"
    );
  });

  it("stays home when diagnostics are off", () => {
    settings.current = { serverDebugSync: false };

    reportFunnelStep("app_opened");

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never writes a message count, a thumbs or the cost note's answer to the log, off or on", () => {
    const steps = [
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
    ] as const;
    const log = vi.mocked(console.log);
    log.mockClear();
    settings.current = { serverDebugSync: false };
    for (const step of steps) reportFunnelStep(step, "down_deepseek");
    expect(fetchMock).not.toHaveBeenCalled();
    settings.current = { serverDebugSync: true };
    for (const step of steps) reportFunnelStep(step, "down_deepseek");
    expect(fetchMock).toHaveBeenCalledTimes(steps.length);
    expect(log).not.toHaveBeenCalled();
  });

  it("stays home when the settings cannot be read, and reports again once they can", () => {
    for (const unreadable of [null, "throw"] as const) {
      settings.current = unreadable;
      reportFunnelStep("user_complaint", "deepseek");
      reportFunnelStep("app_opened");
    }
    expect(fetchMock).not.toHaveBeenCalled();
    // Read again and never turned off: on, the default.
    settings.current = {};
    reportFunnelStep("user_complaint", "deepseek");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("survives a failed request", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));

    expect(() => reportFunnelStep("app_opened")).not.toThrow();
    await Promise.resolve();
  });
});

describe("the credit milestone card's steps", () => {
  it("are on the fixed list, and each is sent as itself", () => {
    const steps = [50, 80, 95].flatMap((threshold) =>
      ["shown", "upgrade", "continue"].map(
        (choice) => `credit_card_${threshold}_${choice}`
      )
    );
    for (const step of steps) expect(isFunnelStep(step)).toBe(true);
    reportFunnelStep("credit_card_80_continue");
    expect(requested().searchParams.get("step")).toBe(
      "credit_card_80_continue"
    );
  });
});

describe("reportFunnelStepAtNextLaunch", () => {
  it("keeps a step taken as the app quits and sends it on the next launch, once", () => {
    reportFunnelStepAtNextLaunch("quit_question_answer", "quit");
    reportFunnelStepAtNextLaunch("quit_question_answer", "done");
    expect(fetchMock).not.toHaveBeenCalled();
    reportPendingFunnelSteps();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(requested().searchParams.get("detail")).toBe("quit");
    // Sent once: the next launch has nothing left.
    reportPendingFunnelSteps();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("reportFunnelStepOnce", () => {
  it("reports a milestone once per install", () => {
    reportFunnelStepOnce("first_message");
    reportFunnelStepOnce("first_message");
    reportFunnelStepOnce("tour_done");

    expect(fetchMock).toHaveBeenCalledTimes(2);

    // A new run reads the file back rather than reporting again.
    resetFunnelOnceForTests();
    reportFunnelStepOnce("first_message");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(
        fs.readFileSync(path.join(home.current, "funnel-once.json"), "utf-8")
      )
    ).toEqual({ first_message: true, tour_done: true });
  });
});

describe("usage report: the turn's opening message decides its kind", () => {
  const SESSION = "s-1";
  const idle = {
    type: "event",
    event: { type: "status_changed", status: AgentStatus.Idle },
  } as DesktopEvent;
  const relay = (owner: boolean): TurnChannel => ({
    platform: "whatsapp",
    chatId: "chat-1",
    owner,
    userName: owner ? null : "Ana",
  });
  const intro = "[auto-reply] You answer for the owner.\n\n";

  /** One turn through a real ledger; the kind POSTed, or null for none. */
  const reported = (turn: {
    message: string;
    tags?: UserTextTags;
    channel?: TurnChannel;
    lane?: string;
    routineSession?: boolean;
    /** The AG-UI relay hears the message once its run has started. */
    notedAfterSend?: boolean;
  }): string | null => {
    settings.current = { apiKeys: { [PROVIDER_ENV_VARS.abacus]: "test-key" } };
    fetchMock.mockClear();
    const ledger = new TurnLedger();
    ledger.onClose(
      createUsageReporter(
        "desktop",
        {
          laneOf: () => turn.lane ?? null,
          isRoutineSession: () => turn.routineSession === true,
        },
        () => undefined,
        fetchMock as unknown as typeof fetch
      )
    );
    const opener = turnOpenerOf(turn.message, turn.tags);
    if (turn.channel != null) ledger.annotate(SESSION, turn.channel);
    if (turn.notedAfterSend !== true) ledger.noteOpener(SESSION, opener);
    ledger.begin(SESSION);
    if (turn.notedAfterSend === true) ledger.noteOpener(SESSION, opener);
    ledger.observe(SESSION, idle);
    if (fetchMock.mock.calls.length === 0) return null;
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://routellm.example.test/v1/abacusaibot_usage");
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual([
      "kind",
      "surface",
      "turn_id",
      "utc_offset_minutes",
    ]);
    return body.kind;
  };

  it.each([
    ["typed in a plain chat", { message: "Build me a site" }, "user"],
    [
      "typed in the in-app bot chat (its relay hears it after the run starts)",
      { message: "Find me flights", notedAfterSend: true },
      "user",
    ],
    [
      "the bot's first-run kickstart",
      {
        message: "[first run] Introduce yourself.",
        tags: { operator: { kind: "kickstart" } },
      },
      null,
    ],
    [
      "a routine fired into the bot chat",
      {
        message: '[routine] "Morning news" Summarize the news.',
        tags: { routineFire: true },
      },
      "routine",
    ],
    [
      "a routine's own run session",
      { message: "Summarize the news.", routineSession: true },
      "routine",
    ],
    [
      "the owner's own chat-app message, relayed",
      { message: "What is on today?", channel: relay(true) },
      "channel",
    ],
    [
      "someone else writing to the user's bot",
      {
        message: `${intro}Is the shop open?`,
        tags: {
          operator: { kind: "auto-reply-intro", visibleFrom: intro.length },
        },
        channel: relay(false),
      },
      "channel",
    ],
    [
      "a hidden note the app relays to a chat",
      {
        message: "The connector is ready.",
        tags: {
          systemReminder: true,
          operator: { kind: "environment-notice" },
        },
        channel: relay(true),
      },
      null,
    ],
    [
      "a task one bot passed to another",
      {
        message: "[task from the user, passed on by Scout] Do it.",
        tags: {
          operator: {
            kind: "bot-task",
            task: {
              askId: "a1",
              passerId: "b1",
              passer: "Scout",
              task: "Do it.",
              userWords: "Do it.",
            },
          },
        },
      },
      null,
    ],
    ["the phone lane", { message: "Hello", lane: "phone" }, null],
  ] as const)("%s", (_name, turn, kind) => {
    expect(reported(turn)).toBe(kind);
  });

  it("a message joining a turn the app opened does not make it the user's", () => {
    settings.current = { apiKeys: { [PROVIDER_ENV_VARS.abacus]: "test-key" } };
    const ledger = new TurnLedger();
    ledger.onClose(
      createUsageReporter(
        "desktop",
        { laneOf: () => null, isRoutineSession: () => false },
        () => undefined,
        fetchMock as unknown as typeof fetch
      )
    );
    ledger.noteOpener(
      SESSION,
      turnOpenerOf("[first run] Introduce yourself.", {
        operator: { kind: "kickstart" },
      })
    );
    ledger.begin(SESSION);
    ledger.noteOpener(SESSION, turnOpenerOf("hi there"));
    ledger.begin(SESSION);
    ledger.observe(SESSION, idle);
    // A turn that never started is not a turn either.
    ledger.noteOpener(SESSION, turnOpenerOf("Build me a site"));
    ledger.begin(SESSION);
    ledger.end(SESSION, "not_started");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["the day's streak", { ok: true, counted: true, streak: STREAK }, STREAK],
    ["no streak", { ok: true, counted: true }, null],
    ["an unreadable streak", { ok: true, streak: { day: "two" } }, null],
  ] as const)("an answer with %s", async (_name, answer, expected) => {
    settings.current = { apiKeys: { [PROVIDER_ENV_VARS.abacus]: "test-key" } };
    fetchMock.mockResolvedValueOnce(Response.json(answer));
    const onStreak = vi.fn();
    const ledger = new TurnLedger();
    ledger.onClose(
      createUsageReporter(
        "desktop",
        { laneOf: () => null, isRoutineSession: () => false },
        onStreak,
        fetchMock as unknown as typeof fetch
      )
    );
    ledger.noteOpener(SESSION, turnOpenerOf("Build me a site"));
    ledger.begin(SESSION);
    ledger.observe(SESSION, idle);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (expected == null) expect(onStreak).not.toHaveBeenCalled();
    else expect(onStreak).toHaveBeenCalledExactlyOnceWith(expected);
  });
});

it("keeps experiment steps out of logs and sends nothing after opt-out", () => {
  settings.current = { serverDebugSync: false };
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    reportFunnelStep("ab_arm", "sites_b");
    reportFunnelStep("ab_limit", "sites");
    reportFunnelStep("routine_count", "routines_b_1");
    expect(log).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

it("sends only scoped digests and fixed codes for presentations and routine turns", () => {
  settings.current = { apiKeys: { [PROVIDER_ENV_VARS.abacus]: "test-key" } };
  reportSignal("site", home.current, "shop");
  reportSignal("site", path.join(home.current, "."), "invalid-private-label");
  const report = createUsageReporter(
    "desktop",
    {
      laneOf: () => null,
      isRoutineSession: () => true,
      model: () => "openrouter/private-model",
      routineId: () => "private-job",
    },
    () => undefined
  );
  report({
    sessionId: "private-session",
    turnId: "internal",
    kind: "reply",
    startedAt: 0,
    endedAt: 1,
  });
  const bodies = (
    fetchMock.mock.calls as unknown as [string, RequestInit][]
  ).map(([, init]) => JSON.parse(String(init.body)));
  expect(bodies[0]).toMatchObject({
    feature: "site",
    category: "shop",
    site_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(bodies[1]).toMatchObject({
    category: "other",
    site_hash: bodies[0].site_hash,
  });
  expect(bodies[2]).toMatchObject({
    kind: "routine",
    provider: "own",
    routine_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(JSON.stringify(bodies)).not.toContain(home.current);
  expect(JSON.stringify(bodies)).not.toContain("private");
  settings.current.serverDebugSync = false;
  reportSignal("site", home.current, "shop");
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("counts one category and the second complaint per chat across restarts", () => {
  settings.current = { serverDebugSync: false };
  reportChatMilestone("private", "user_complaint");
  settings.current = {};
  reportChatMilestone("private", "turn_sent", "site");
  reportChatMilestone("private", "user_complaint");
  reportChatMilestone("private-two", "user_complaint");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  resetFunnelOnceForTests();
  reportChatMilestone("private", "turn_sent", "writing");
  reportChatMilestone("private", "user_complaint");
  reportChatMilestone("private", "user_complaint");
  reportChatMilestone("private-two", "turn_sent", "private");
  expect(
    (fetchMock.mock.calls as unknown as [URL][]).map(([url]) => [
      url.searchParams.get("step"),
      url.searchParams.get("detail"),
    ])
  ).toEqual([
    ["chat_category", "site"],
    ["user_complaint_repeat", null],
    ["chat_category", "other"],
  ]);
  expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("private");
  expect(
    fs.readFileSync(path.join(home.current, "funnel-once.json"), "utf8")
  ).not.toContain("private");
});

it("keeps per-chat marks for the latest chats only, and every install milestone", () => {
  const file = path.join(home.current, "funnel-once.json");
  const seeded: Record<string, true> = { first_message: true };
  for (let i = 0; i < 3_000; i++) seeded[`intent-${i}`] = true;
  fs.writeFileSync(file, JSON.stringify(seeded));
  resetFunnelOnceForTests();
  reportChatMilestone("new chat", "turn_sent", "site");
  const kept = Object.keys(JSON.parse(fs.readFileSync(file, "utf8")));
  expect(kept).toHaveLength(3_001);
  expect(kept).toContain("first_message");
  expect(kept).not.toContain("intent-0");
  expect(kept).toContain("intent-2999");
});

it("reports only a fixed provider code for user turns when opted in", () => {
  settings.current = { apiKeys: { [PROVIDER_ENV_VARS.abacus]: "test-key" } };
  const onProvider = vi.fn();
  let model = "openrouter/private-model";
  const report = createUsageReporter(
    "desktop",
    {
      laneOf: () => null,
      isRoutineSession: () => false,
      model: () => model,
      onProvider,
    },
    () => undefined
  );
  const turn = {
    sessionId: "private",
    turnId: "internal",
    kind: "reply",
    opener: "user",
    startedAt: 0,
    endedAt: 1,
  } as const;
  report(turn);
  model = "abacus/private-model";
  report(turn);
  settings.current.serverDebugSync = false;
  report(turn);
  expect(onProvider.mock.calls).toEqual([["own"], ["abacus"]]);
});

it("keeps a private installation salt out of requests and never falls back to a public digest", () => {
  settings.current = { apiKeys: { [PROVIDER_ENV_VARS.abacus]: "test-key" } };
  const file = path.join(home.current, "usage-salt");
  const send = () => reportSignal("site", home.current, "shop");
  send();
  const salt = fs.readFileSync(file);
  expect(salt.length).toBe(32);
  if (process.platform !== "win32")
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(
    salt.toString("hex")
  );
  expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(
    salt.toString("base64")
  );
  fs.writeFileSync(file, Buffer.alloc(32, 1));
  send();
  const hashes = (
    fetchMock.mock.calls as unknown as [string, RequestInit][]
  ).map(([, init]) => JSON.parse(String(init.body)).site_hash);
  expect(hashes[1]).not.toBe(hashes[0]);
  fs.writeFileSync(file, "invalid");
  send();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

it("counts SSH readiness once per install including previously saved servers", () => {
  settings.current = { serverDebugSync: false };
  expect(firstSshReady("server_add")).toBe(false);
  settings.current = {};
  expect(firstSshReady("server_add_failed")).toBe(false);
  expect(firstSshReady("server_work")).toBe(true);
  resetFunnelOnceForTests();
  expect(firstSshReady("server_work")).toBe(false);
  expect(firstSshReady("server_add")).toBe(false);
});

const page = (status: number, body: string) =>
  `${status} https://example.test\n\n<untrusted-web-content nonce="1">\nnotice\n\n${body}\n</untrusted-web-content nonce="1">`;
it.each([
  ["web_search", '1 result for "ask"', true],
  ["web_search", '0 results for "ask"', false],
  ["web_search", "Search failed", false],
  ["x_search", '2 posts on X for "ask"', true],
  ["x_search", '0 posts on X for "ask"', false],
  ["web_fetch", page(200, "text"), true],
  ["web_fetch", page(200, "   "), false],
  ["web_fetch", page(404, "not found"), false],
  ["web_fetch", page(500, "error"), false],
  ["web_fetch", "timed out", false],
  ["other", page(200, "text"), false],
] as const)("checks successful %s output %#", (tool, content, ok) => {
  expect(successfulWebRead(tool, { content })).toBe(ok);
  expect(successfulWebRead(tool, { content, rejected: true })).toBe(false);
});
