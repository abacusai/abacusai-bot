/**
 * Every tool a caller's prompt tells it to call is in that caller's tool list.
 * The routine editor's prompt sent it to bot_help and billing_plan while it was
 * listed only cronjob; the model saw the tool missing and answered a flat no.
 * vision_analyze turning away a video names video_analyze only when listed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { WHATSAPP_CHANNEL } from "@abacus-ai/agent/channel";
import type { Bot } from "@abacus-ai/contract/bots";
import { BOT_TEMPLATES } from "@abacus-ai/contract/bots/templates";
import { TOOLSETS_FOR_DISPLAY } from "@abacus-ai/contract/toolsets";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { CronJob } from "../agent-tools/cron-store";
import {
  buildRoutineEditorPrompt,
  buildRoutineFirePrompt,
} from "../agent-tools/routine-prompt";
import { renderPersona, senderChatIntro } from "../bots/bot-service";
import { McpAgentToolsServer } from "./mcp-agent-tools-server";
import { AGENT_TOOL_NAMES } from "./tools";
import { PHONE_AGENT_TOOLS } from "./tools/phone";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../../../..");

const agentSource = async <T>(file: string): Promise<T> =>
  (await import(
    pathToFileURL(path.join(REPO_ROOT, "packages/agent/src", file)).href
  )) as T;

/** Every tool the app serves, by name. */
const MCP_TOOLS = [
  ...new Set([
    ...AGENT_TOOL_NAMES,
    ...PHONE_AGENT_TOOLS.map((tool) => tool.name),
  ]),
];

/** Names a prompt can only mean as a tool; "memory" or "serve" read as words too. */
const TOOL_SHAPED = MCP_TOOLS.filter(
  (name) => name.includes("_") || name === "cronjob"
);

/**
 * The served tools a prompt orders. A line that names a tool only "while you
 * have" it is the prompt's own guard, so it orders nothing.
 */
const namedTools = (prompt: string): string[] => {
  const unguarded = prompt.replace(/while you have \w+/g, "");
  return TOOL_SHAPED.filter((name) =>
    new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(unguarded)
  );
};

const JOB: CronJob = {
  id: "job-1",
  name: "Morning brief",
  schedule: "0 8 * * 1-5",
  webhookToken: null,
  runAt: null,
  prompt: "Summarize what needs my attention.",
  workspaceId: null,
  botId: null,
  enabled: true,
  createdAt: 0,
  lastRunAt: null,
  lastResult: null,
  runs: [],
};

const agentTemplate = BOT_TEMPLATES.find((row) => row.id === "whatsapp-agent")!;
const BOT = {
  id: "bot-1",
  name: agentTemplate.name,
  title: agentTemplate.title,
  description: agentTemplate.mission,
  persona: agentTemplate.persona,
  avatarColor: agentTemplate.avatarColor,
  avatarShape: agentTemplate.avatarShape,
  workspaceId: null,
  sessionId: null,
  homeChannel: "whatsapp",
  templateId: agentTemplate.id,
  model: null,
} as unknown as Bot;

/** Sessions by kind; everything switched on, so a list is as full as it gets. */
const server = new McpAgentToolsServer({
  skillsService: {} as never,
  enabledToolsets: () => new Set(TOOLSETS_FOR_DISPLAY.map((set) => set.id)),
  workspacePath: () => null,
  workspaceId: () => null,
  botIdForSession: (session: string) =>
    session === "bot" || session === "sender" ? "bot-1" : null,
  routineEditorFor: (session: string) =>
    session === "editor" ? "job-1" : null,
  isUnattended: (session: string) =>
    session === "routine" || session === "sender",
  channelForSession: (session: string) =>
    session === "phone" ? WHATSAPP_CHANNEL : undefined,
  isAppBotChat: (session: string) => session === "bot",
  messaging: {
    runningPlatforms: () => ["whatsapp", "telegram", "discord"],
    listChats: () => [],
  },
  planTier: () => "basic",
} as never);

const listed = (session: string): string[] =>
  (
    server as unknown as {
      listTools: (callerSession?: string) => Array<{ name: string }>;
    }
  )
    .listTools(session)
    .map((tool) => tool.name);

let base = "";
let botRules = "";
let phoneRules = "";

beforeAll(async () => {
  base = (
    await agentSource<{ basePrompt: (edit: string) => string }>(
      "base-prompt.ts"
    )
  ).basePrompt("ours");
  botRules = (
    await agentSource<{ botOperatingPrompt: () => string }>(
      "bot/bot-prompts.ts"
    )
  ).botOperatingPrompt();
  phoneRules = (
    await agentSource<{ phoneOperatingPrompt: (model: null) => string }>(
      "phone/phone-prompts.ts"
    )
  ).phoneOperatingPrompt(null);
});

/**
 * Runs nobody is in (a routine, a contact's auto-reply line) are held to the
 * unattended allowlist: the base prompt's lines for what the user asks are not
 * theirs, so only their own prompt is checked.
 */
const CALLERS: Array<[string, string, () => string]> = [
  ["a main chat", "main", () => base],
  [
    "a bot's chat",
    "bot",
    () => [base, botRules, renderPersona(BOT, {})].join("\n"),
  ],
  ["the phone lane", "phone", () => [base, phoneRules].join("\n")],
  [
    "the routine editor",
    "editor",
    () =>
      [base, buildRoutineEditorPrompt(JOB, "make it hourly", null)].join("\n"),
  ],
  [
    "a routine's run",
    "routine",
    () => buildRoutineFirePrompt(JOB, "schedule", null),
  ],
  [
    "a contact's auto-reply line",
    "sender",
    () => senderChatIntro("Sam", "WhatsApp"),
  ],
];

describe("a caller's prompt names only tools it is listed", () => {
  it.each(CALLERS)("%s", (_kind, session, prompt) => {
    const missing = namedTools(prompt()).filter(
      (name) => !listed(session).includes(name)
    );
    expect(missing).toEqual([]);
  });

  it("finds what it checks for", () => {
    expect(namedTools(base)).toEqual(
      expect.arrayContaining(["bot_help", "billing_plan"])
    );
    expect(namedTools("call cronjob, while you have paid_feature")).toEqual([
      "cronjob",
    ]);
  });
});

describe("bot_help's answer names only tools its caller is listed", () => {
  it.each([
    ["the routine editor", "editor"],
    ["a main chat", "main"],
  ])("%s", async (_kind, session) => {
    const previous = process.env.ABACUSAI_BOT_HOME;
    process.env.ABACUSAI_BOT_HOME = fs.mkdtempSync(
      path.join(os.tmpdir(), "prompt-roster-")
    );
    try {
      const result = await (
        server as unknown as {
          executeTool: (
            name: string,
            args: Record<string, unknown>,
            session?: string
          ) => Promise<{ content: { text?: string }[] }>;
        }
      ).executeTool("bot_help", {}, session);
      const text = result.content.map((part) => part.text ?? "").join("\n");
      expect(text).toContain("What the user can do here:");
      // "On:" and "Off:" list toolset ids (switches the user flips), not tools to call.
      const orders = text.replace(/^(On|Off): .*$/gm, "");
      expect(
        namedTools(orders).filter((name) => !listed(session).includes(name))
      ).toEqual([]);
    } finally {
      if (previous == null) delete process.env.ABACUSAI_BOT_HOME;
      else process.env.ABACUSAI_BOT_HOME = previous;
    }
  });
});

describe("on the web version, bot_help's answer names only tools its caller is listed", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** The hosted computer: WhatsApp is linked to AbacusAI Bot's own number, no chat apps run. */
  const web = new McpAgentToolsServer({
    skillsService: {} as never,
    enabledToolsets: () => new Set(TOOLSETS_FOR_DISPLAY.map((set) => set.id)),
    workspacePath: () => null,
    workspaceId: () => null,
    botIdForSession: (session: string) => (session === "bot" ? "bot-1" : null),
    routineEditorFor: (session: string) =>
      session === "editor" ? "job-1" : null,
    connectors: {
      list: async () => ({
        "messaging-whatsapp": { state: "connected", botNumber: true },
      }),
    },
    botNumber: () => ({ linked: () => true }),
    planTier: () => "free",
  } as never);

  it.each([
    ["the routine editor", "editor"],
    ["a main chat", "main"],
    ["a bot's chat", "bot"],
  ])("%s", async (_kind, session) => {
    vi.stubEnv("ABACUS_WEB_HOST", "true");
    const previous = process.env.ABACUSAI_BOT_HOME;
    process.env.ABACUSAI_BOT_HOME = fs.mkdtempSync(
      path.join(os.tmpdir(), "prompt-roster-web-")
    );
    try {
      const asWeb = web as unknown as {
        executeTool: (
          name: string,
          args: Record<string, unknown>,
          session?: string
        ) => Promise<{ content: { text?: string }[] }>;
        listTools: (callerSession?: string) => Array<{ name: string }>;
      };
      const text = (await asWeb.executeTool("bot_help", {}, session)).content
        .map((part) => part.text ?? "")
        .join("\n");
      // The web wording, not the desktop's.
      expect(text).toContain("AbacusAI Bot's own number");
      expect(text).not.toContain("Message yourself");
      const has = asWeb.listTools(session).map((tool) => tool.name);
      const orders = text.replace(/^(On|Off): .*$/gm, "");
      expect(namedTools(orders).filter((name) => !has.includes(name))).toEqual(
        []
      );
    } finally {
      if (previous == null) delete process.env.ABACUSAI_BOT_HOME;
      else process.env.ABACUSAI_BOT_HOME = previous;
    }
  });
});

describe("vision_analyze turning away what is not an image names only tools its caller is listed", () => {
  const MP4 = Buffer.concat([
    Buffer.from([0, 0, 0, 0x18]),
    Buffer.from("ftypisom\0\0\x02\0isomiso2", "latin1"),
    Buffer.alloc(256),
  ]);
  const PNG = Buffer.concat([
    Buffer.from([0x89]),
    Buffer.from("PNG\r\n\x1a\n", "latin1"),
    Buffer.alloc(64),
  ]);

  let dir = "";
  let fetches: Array<{ url: string; body: string }> = [];

  const withVideo = (on: boolean, planTier: string): McpAgentToolsServer =>
    new McpAgentToolsServer({
      skillsService: {} as never,
      enabledToolsets: () =>
        new Set(
          TOOLSETS_FOR_DISPLAY.map((set) => set.id).filter(
            (id) => on || id !== "video"
          )
        ),
      workspacePath: () => null,
      workspaceId: () => null,
      botIdForSession: () => null,
      planTier: () => planTier,
    } as never);

  const call = async (
    target: McpAgentToolsServer,
    name: string,
    source: string
  ): Promise<{ text: string; isError: boolean; has: string[] }> => {
    const asServer = target as unknown as {
      executeTool: (
        name: string,
        args: Record<string, unknown>,
        session?: string
      ) => Promise<{ content: { text?: string }[]; isError?: boolean }>;
      listTools: (callerSession?: string) => Array<{ name: string }>;
    };
    const result = await asServer.executeTool(name, { source }, "main");
    return {
      text: result.content.map((part) => part.text ?? "").join("\n"),
      isError: result.isError === true,
      has: asServer.listTools("main").map((tool) => tool.name),
    };
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "prompt-roster-vision-"));
    vi.stubEnv("ABACUSAI_BOT_HOME", dir);
    for (const key of [
      "ANTHROPIC_API_KEY",
      "OPENAI_API_KEY",
      "OPENROUTER_API_KEY",
      "GEMINI_API_KEY",
      "ABACUSAI_BOT_VISION_MODEL",
    ])
      vi.stubEnv(key, "");
    vi.stubEnv("ABACUS_API_KEY", "abacus-key");
    fs.writeFileSync(path.join(dir, "teaser.mp4"), MP4);
    fs.writeFileSync(path.join(dir, "shot.png"), PNG);
    fetches = [];
    vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
      fetches.push({ url: String(url), body: init?.body ?? "" });
      if (String(url).startsWith("https://cdn.example.com/"))
        return new Response(MP4, {
          headers: { "content-type": "application/octet-stream" },
        });
      return Response.json({
        choices: [{ message: { content: "A test card." } }],
      });
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const refuses = (result: {
    text: string;
    isError: boolean;
    has: string[];
  }) => {
    expect(result.isError).toBe(true);
    expect(result.text).toContain("is a video");
    expect(
      fetches.filter((call) => !call.url.startsWith("https://cdn."))
    ).toEqual([]);
    expect(
      namedTools(result.text).filter((name) => !result.has.includes(name))
    ).toEqual([]);
  };

  it("sends a video to video_analyze when it is on and can run", async () => {
    vi.stubEnv("GEMINI_API_KEY", "gemini-key");
    const result = await call(
      withVideo(true, "basic"),
      "vision_analyze",
      path.join(dir, "teaser.mp4")
    );
    refuses(result);
    expect(result.text).toContain("Call video_analyze with the same source.");
  });

  it("says video_analyze needs a video-capable key when only Abacus is set up", async () => {
    const result = await call(
      withVideo(true, "basic"),
      "vision_analyze",
      path.join(dir, "teaser.mp4")
    );
    refuses(result);
    expect(result.text).toContain("GEMINI_API_KEY");
    expect(result.text).not.toContain("Call video_analyze");
  });

  it("says plainly that video analysis is off, never naming video_analyze", async () => {
    const result = await call(
      withVideo(false, "basic"),
      "vision_analyze",
      path.join(dir, "teaser.mp4")
    );
    refuses(result);
    expect(result.has).not.toContain("video_analyze");
    expect(result.text).toContain("Settings → Capabilities");
    expect(result.text).toContain("extract a few frames");
  });

  it("points a free plan without video analysis at paid_feature", async () => {
    const result = await call(
      withVideo(false, "free"),
      "vision_analyze",
      path.join(dir, "teaser.mp4")
    );
    refuses(result);
    expect(result.has).toContain("paid_feature");
    expect(result.text).toContain('call paid_feature with feature "video"');
  });

  it("knows a video by its bytes behind a URL with no telling name or type", async () => {
    const result = await call(
      withVideo(true, "basic"),
      "vision_analyze",
      "https://cdn.example.com/teaser"
    );
    refuses(result);
    expect(fetches).toHaveLength(1);
  });

  it("turns away a video named .png before any provider is asked", async () => {
    const disguised = path.join(dir, "frame.png");
    fs.writeFileSync(disguised, MP4);
    refuses(await call(withVideo(true, "basic"), "vision_analyze", disguised));
  });

  it("turns away a PDF and audio, pointing a PDF at the pdf tool", async () => {
    const pdf = path.join(dir, "brief.pdf");
    fs.writeFileSync(pdf, "%PDF-1.7\n");
    const mp3 = path.join(dir, "song.mp3");
    fs.writeFileSync(mp3, Buffer.from("ID3\x04\0\0", "latin1"));
    const server = withVideo(true, "basic");
    const asPdf = await call(server, "vision_analyze", pdf);
    expect(asPdf.isError).toBe(true);
    expect(asPdf.text).toContain('pdf tool (action "read")');
    const asAudio = await call(server, "vision_analyze", mp3);
    expect(asAudio.isError).toBe(true);
    expect(asAudio.text).toContain("an audio file");
    expect(fetches).toEqual([]);
  });

  it("sends a real image exactly as before, read once", async () => {
    const result = await call(
      withVideo(true, "basic"),
      "vision_analyze",
      path.join(dir, "shot.png")
    );
    expect(result).toMatchObject({ isError: false });
    expect(result.text).toContain("A test card.");
    expect(result.text).toContain("(via abacus)");
    expect(fetches).toHaveLength(1);
    expect(fetches[0]!.body).toContain(
      `data:image/png;base64,${PNG.toString("base64")}`
    );
  });

  it("leaves video_analyze as it was: an image is passed on to the provider", async () => {
    vi.stubEnv("GEMINI_API_KEY", "gemini-key");
    await call(
      withVideo(true, "basic"),
      "video_analyze",
      path.join(dir, "shot.png")
    );
    expect(fetches).toHaveLength(1);
    expect(fetches[0]!.url).toContain("generativelanguage.googleapis.com");
  });
});
