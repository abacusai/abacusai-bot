/**
 * A bot's first run greets once: after a tool result the model's fresh
 * "Hi, I'm <name>" is not shown again, and any other turn is untouched.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  FakeMcpServer,
  mcpConfig,
} from "@abacus-ai/test-support/fake-mcp-server";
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

import type { ForeverEngine } from "../forever/engine.js";
import type { AgentEvent, DesktopEvent } from "../protocol.js";
import { BotSession } from "./bot-session.js";

const NAME = "Chief of Staff";
const KICKSTART =
  "[first run] Introduce yourself once, then get started on your mission.";
const check = { name: "todo", args: {} };
const FIRST_RUN: Reply[] = [
  { say: `Hi, I'm ${NAME}. Let me look at your inbox.`, call: check },
  {
    say: `Hi — I'm ${NAME}, your inbox bot. I found two threads that need you.`,
    call: check,
  },
  { say: `Hey! I'm ${NAME}. Here is your digest:\n\n- Landlord\n- Dentist` },
];

let provider: FakeProvider;
let server: FakeMcpServer;
let home: string;
let bot: ForeverEngine | null = null;
let events: AgentEvent[] = [];

const said = (): string =>
  events
    .flatMap((event) => (event.type === "text_delta" ? event.content : []))
    .join("");

const introductions = (text: string): number =>
  text.split(`I'm ${NAME}`).length - 1;

const turn = async (replies: Reply[], text: string): Promise<void> => {
  provider.scriptSequence(replies);
  await bot!.send(text, { messageId: "m1" });
};

beforeAll(async () => {
  provider = await FakeProvider.start();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "abacusai-bot-greeting-"));
  const botDir = path.join(home, "bots", "bot-1");
  fs.mkdirSync(path.join(home, "agent"), { recursive: true });
  fs.mkdirSync(botDir, { recursive: true });
  fs.writeFileSync(
    path.join(home, "agent", "settings.json"),
    JSON.stringify({ retry: { enabled: false, provider: { maxRetries: 0 } } }),
    "utf8"
  );
  fs.writeFileSync(
    path.join(home, "config.json"),
    fakeProviderConfig(provider),
    "utf8"
  );
  const persona = path.join(botDir, "persona.md");
  fs.writeFileSync(
    persona,
    `# ${NAME}\n\n**Your mission, yours alone:** keep the inbox moving.\n`,
    "utf8"
  );
  process.env.ABACUSAI_BOT_HOME = home;
  process.env.ABACUSAI_BOT_BOT_DIR = botDir;
  process.env.ABACUSAI_BOT_PERSONA = persona;
  process.env.ABACUSAI_BOT_MCP_CONFIG = path.join(home, "mcp.json");
  process.env.ABACUSAI_BOT_PHONE_DIR = path.join(home, "phone");
  process.env.PI_OFFLINE = "1";
}, 60_000);

afterAll(async () => {
  await provider?.close();
  fs.rmSync(home, { recursive: true, force: true });
  delete process.env.ABACUSAI_BOT_HOME;
  delete process.env.ABACUSAI_BOT_BOT_DIR;
  delete process.env.ABACUSAI_BOT_PERSONA;
  delete process.env.ABACUSAI_BOT_MCP_CONFIG;
  delete process.env.ABACUSAI_BOT_PHONE_DIR;
});

beforeEach(async () => {
  server = await FakeMcpServer.start([{ name: "todo", reply: () => "saved" }]);
  fs.writeFileSync(
    process.env.ABACUSAI_BOT_MCP_CONFIG!,
    mcpConfig({ "agent-tools": { url: server.url, isBuiltin: true } }),
    "utf8"
  );
  events = [];
  bot = new BotSession({
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), "abacusai-bot-greeting-cwd-")),
    mode: "yolo",
    emit: (message: DesktopEvent) => {
      if (message.type === "event") events.push(message.event);
    },
  });
  await bot.start();
});

afterEach(async () => {
  bot?.dispose();
  bot = null;
  await server.close();
  provider.calls.length = 0;
});

describe("a bot's first run", () => {
  it("introduces the bot once, though the model greets after each tool result", async () => {
    await turn(FIRST_RUN, KICKSTART);

    expect(provider.calls).toHaveLength(3);
    const text = said();
    expect(introductions(text)).toBe(1);
    expect(text).toContain("Let me look at your inbox.");
    expect(text).toContain("I found two threads that need you.");
    expect(text).toContain("Here is your digest:\n\n- Landlord\n- Dentist");
    // The turn's reply (its last message) carries no second greeting either.
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn_reply",
        text: "Here is your digest:\n\n- Landlord\n- Dentist",
      })
    );
    // The model still has every word it wrote.
    const sent = JSON.stringify(provider.calls[2]?.messages ?? []);
    expect(sent.split(`I'm ${NAME}`).length - 1).toBe(2);
  }, 60_000);

  it("leaves an ordinary turn as the model wrote it", async () => {
    await turn(FIRST_RUN, "hi, what can you do?");

    expect(introductions(said())).toBe(3);
  }, 60_000);
});
