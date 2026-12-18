/**
 * The next-step note's run, through both real loops and a scripted model: the
 * reply is already on screen, so the user sees only the one question the note
 * may add, never the model's talk about its reply or the buttons, and a run
 * that rightly writes nothing ends the turn as the reply it follows.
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
} from "vitest";

import { resetBackgroundJobs } from "./background-processes.js";
import { BotSession } from "./bot/bot-session.js";
import { AgentStatus, type DesktopEvent } from "./protocol.js";
import { AbacusBotSession } from "./session.js";

const FULL_ASK = "The work above is done";
const BUTTONS_ONLY = "Your reply ends on a question";
const EMPTY_ASK = "Your last response was empty";
const REPLY_ASKING = "The page is ready. Want me to put your real name in?";
const REPLY_DONE =
  "The page is ready: site.html has your heading and a footer.";
const META_EN =
  "My reply already ends by asking about your name, so the buttons answer that.";
const META_PT =
  "A resposta já termina oferecendo o ajuste — os botões respondem isso.";
const QUESTION = "Want me to add a contact form next?";

let provider: FakeProvider;
let home: string;
const savedKey = process.env.ABACUS_API_KEY;

beforeAll(async () => {
  provider = await FakeProvider.start();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "next-step-home-"));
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
  if (savedKey != null) process.env.ABACUS_API_KEY = savedKey;
});

beforeEach(() => {
  delete process.env.ABACUS_API_KEY;
  process.env.ABACUSAI_BOT_AUDIENCE = "owner";
  process.env.ABACUSAI_BOT_NEXT_STEP_ASK = "1";
  provider.calls.length = 0;
});

afterEach(() => {
  delete process.env.ABACUSAI_BOT_AUDIENCE;
  delete process.env.ABACUSAI_BOT_NEXT_STEP_ASK;
  resetBackgroundJobs();
});

type Loop = { start(): Promise<void>; send(text: string): Promise<void> };

const LOOPS: Array<[string, new (options: never) => Loop]> = [
  ["the session loop", AbacusBotSession as never],
  ["the bot loop", BotSession as never],
];

const start = async (
  Loop: new (options: never) => Loop
): Promise<{ loop: Loop; events: DesktopEvent[] }> => {
  const events: DesktopEvent[] = [];
  const loop = new Loop({
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), "next-step-cwd-")),
    mode: "yolo",
    hostServices: false,
    emit: (event: DesktopEvent) => events.push(event),
  } as never);
  await loop.start();
  return { loop, events };
};

const agentEvents = (events: DesktopEvent[], type: string): unknown[] =>
  events.flatMap((event) =>
    event.type === "event" && event.event.type === type ? [event.event] : []
  );

/** Everything the chat showed as the model's words. */
const shown = (events: DesktopEvent[]): string =>
  agentEvents(events, "text_delta")
    .map((event) => (event as { content: string }).content)
    .join("");

const outcomes = (events: DesktopEvent[]): unknown[] =>
  agentEvents(events, "turn_complete").flatMap((event) => {
    const outcome = (event as { outcome?: { kind?: unknown } }).outcome;
    return outcome != null ? [outcome.kind] : [];
  });

const idle = (events: DesktopEvent[]): boolean =>
  agentEvents(events, "status_changed").some(
    (event) => (event as { status: string }).status === AgentStatus.Idle
  );

const asked = (text: string): number =>
  provider.calls.filter((call) => (call.userText.at(-1) ?? "").includes(text))
    .length;

/** A run that writes a file, replies `reply`, then answers the note with `answer`. */
const scripted = (reply: string, answer: (note: string) => Reply): void => {
  provider.script((call, index) => {
    const last = call.userText.at(-1) ?? "";
    if (last.includes(FULL_ASK) || last.includes(BUTTONS_ONLY))
      return answer(last);
    if (last.includes(EMPTY_ASK)) return { say: META_EN };
    return index === 0
      ? {
          say: "",
          call: {
            name: "write",
            args: { path: "site.html", content: "<h1>Your Name</h1>" },
          },
        }
      : { say: reply };
  });
};

describe.each(LOOPS)("%s", (_name, Loop) => {
  it("never shows talk about the reply after a reply that ended on its own question", async () => {
    scripted(REPLY_ASKING, () => ({ say: META_EN }));
    const { loop, events } = await start(Loop);
    await loop.send("Build me a one-page site");

    expect(asked(BUTTONS_ONLY)).toBe(1);
    expect(shown(events)).toContain(REPLY_ASKING);
    expect(shown(events)).not.toContain("already ends");
    expect(outcomes(events)).toEqual(["reply"]);
    expect(idle(events)).toBe(true);
  });

  it("ends on the reply when the note's run rightly writes nothing: no empty-reply ask, no failure", async () => {
    scripted(REPLY_ASKING, () => ({ say: "" }));
    const { loop, events } = await start(Loop);
    await loop.send("Build me a one-page site");

    expect(asked(BUTTONS_ONLY)).toBe(1);
    expect(asked(EMPTY_ASK)).toBe(0);
    expect(shown(events)).not.toContain("already ends");
    expect(outcomes(events)).toEqual(["reply"]);
  });

  it("hides the same talk in any language after the full ask", async () => {
    scripted(REPLY_DONE, () => ({ say: META_PT }));
    const { loop, events } = await start(Loop);
    await loop.send("Build me a one-page site");

    expect(asked(FULL_ASK)).toBe(1);
    expect(shown(events)).toContain(REPLY_DONE);
    expect(shown(events)).not.toContain("botões");
    expect(outcomes(events)).toEqual(["reply"]);
  });

  it("still shows the one question the full ask adds", async () => {
    scripted(REPLY_DONE, () => ({ say: QUESTION }));
    const { loop, events } = await start(Loop);
    await loop.send("Build me a one-page site");

    expect(asked(FULL_ASK)).toBe(1);
    expect(shown(events)).toContain(REPLY_DONE);
    expect(shown(events)).toContain(QUESTION);
    expect(outcomes(events)).toEqual(["reply"]);
  });

  it("streams the next turn's words as they come", async () => {
    scripted(REPLY_ASKING, () => ({ say: "" }));
    const { loop, events } = await start(Loop);
    await loop.send("Build me a one-page site");
    provider.script(() => ({ say: "Sure, here it is." }));
    await loop.send("thanks, what did you change?");

    expect(shown(events)).toContain("Sure, here it is.");
  });
});
