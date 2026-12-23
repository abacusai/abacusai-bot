/**
 * The WhatsApp chat reads only its own tool words. Every agent-tools tool on
 * the phone's roster has a phone definition (tools/phone) over the engine the
 * app's tool runs, or is on the not-yet list, which only shrinks; nothing
 * else reaches it, listed or called. The app's listing is untouched.
 */
import fs from "fs";
import os from "os";
import path from "path";

import { WHATSAPP_CHANNEL } from "@abacus-ai/agent/channel";
import {
  PHONE_AGENT_TOOL_NAMES,
  PHONE_MCP_TOOLS,
  PHONE_VAULT_TOOL_NAMES,
} from "@abacus-ai/agent/tool-policy";
import type { BillingPlan } from "@abacus-ai/contract/billing-plan";
import type { ConnectorStatuses } from "@abacus-ai/contract/contracts";
import { sessionConversationKey } from "@abacus-ai/contract/conversation-scope";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { McpAgentToolsServer } from "./mcp-agent-tools-server";
import type { McpToolListing } from "./mcp-http-server";
import { AGENT_TOOL_NAMES } from "./tools";
import {
  NOT_YET_PHONE_OWNED,
  NOT_YET_PHONE_OWNED_VAULT,
  PHONE_AGENT_TOOLS,
} from "./tools/phone";

const PHONE = "phone-session";

/**
 * Product nouns a WhatsApp user can do nothing with, read over the phone
 * files' source. English only: these files are written in English.
 */
const APP_ONLY =
  /\bpanes?\b|\bCapabilities\b|\bConnect (card|button)\b|\b(Routines|Plugins|Connectors) (panel|page)\b|\bfiles card\b|\bsidebar\b|\bin the app\b|localhost|127\.0\.0\.1|file:\/\/|(?<![\w/.:])(\/home\/|\/tmp\/|\/Users\/)/i;

/**
 * FROZEN: the largest the not-yet list may be. Shrink this copy with the list
 * when a phone definition lands; never grow either.
 */
const NOT_YET_MAX_LENGTH = 8;
/** FROZEN: the vault tools still on the browser server's one wording. */
const NOT_YET_VAULT_AT_MOST = [
  "vault_items",
  "vault_request",
  "payment_approval",
  "signin_approval",
];
const NOT_YET_AT_MOST = [
  "skills_list",
  "skill_view",
  "cronjob",
  "x_search",
  "pdf",
  "deck_export_pdf",
  "serve",
  "present_deliverable",
];

const account = vi.hoisted(() => vi.fn());
const billingPlan = vi.hoisted(() => vi.fn());

vi.mock("../providers/abacus", async (original) => ({
  ...(await original<typeof import("../providers/abacus")>()),
  fetchAbacusAccount: account,
}));
vi.mock("../providers/abacus-upgrade", async (original) => ({
  ...(await original<typeof import("../providers/abacus-upgrade")>()),
  fetchBillingPlan: billingPlan,
}));
/** The media providers' keys this machine has; any other credential reads as usual. */
const mediaKeys = vi.hoisted(() => new Map<string, string>());
const MEDIA_KEYS = [
  "ABACUS_API_KEY",
  "OPENAI_API_KEY",
  "FAL_KEY",
  "ELEVENLABS_API_KEY",
  "BFL_API_KEY",
];
vi.mock("../config/settings", async (original) => {
  const actual = await original<typeof import("../config/settings")>();
  return {
    ...actual,
    credentialFor: (name: string) =>
      MEDIA_KEYS.includes(name)
        ? (mediaKeys.get(name) ?? "")
        : actual.credentialFor(name),
  };
});

let statuses: ConnectorStatuses;
const link = vi.fn(async (connectorId: string) =>
  connectorId.startsWith("abacus-")
    ? {
        url: `https://apps.example/connect?service=${connectorId.slice("abacus-".length)}&r=req`,
        connectorIds: [connectorId],
      }
    : null
);
const show = vi.fn();
const watch = vi.fn();
const disablePlatform = vi.fn(async () => {});
const disconnect = vi.fn(async () => null);

const server = (): McpAgentToolsServer =>
  new McpAgentToolsServer({
    skillsService: {} as never,
    enabledToolsets: () =>
      new Set(["connectors", "todo", "cronjob", "pdf", "memory"]),
    workspacePath: () => null,
    channelForSession: (session: string) =>
      session === PHONE ? WHATSAPP_CHANNEL : null,
    conversationKeyForSession: (session: string) =>
      sessionConversationKey("ws-1", session),
    connectors: { list: async () => statuses, link, show, watch, disconnect },
    messaging: {
      runningPlatforms: () => ["whatsapp"] as never,
      livePlatforms: () => ["whatsapp"] as never,
      disablePlatform,
      listChats: () => [],
      send: async () => undefined as never,
      readMessages: async () => [] as never,
    } as never,
  } as never);

const listTools = (session?: string): McpToolListing[] =>
  (
    server() as unknown as { listTools: (s?: string) => McpToolListing[] }
  ).listTools(session);

const call = async (
  name: string,
  args: Record<string, unknown>,
  session = PHONE
): Promise<{ text: string; isError: boolean }> => {
  const result = (await server().executeTool(name, args, session)) as {
    content: Array<{ text?: string }>;
    isError?: boolean;
  };
  return {
    text: result.content.map((part) => part.text ?? "").join("\n"),
    isError: result.isError === true,
  };
};

beforeEach(() => {
  statuses = {};
  mediaKeys.clear();
  vi.clearAllMocks();
});

describe("the phone's tool words", () => {
  it("come from a phone definition for every tool on its roster, or the shrinking not-yet list", () => {
    const owned = new Set(PHONE_AGENT_TOOLS.map((tool) => tool.name));
    expect(NOT_YET_AT_MOST).toHaveLength(NOT_YET_MAX_LENGTH);
    expect(NOT_YET_PHONE_OWNED.length).toBeLessThanOrEqual(NOT_YET_MAX_LENGTH);
    expect(new Set(NOT_YET_PHONE_OWNED).size).toBe(NOT_YET_PHONE_OWNED.length);
    for (const name of NOT_YET_PHONE_OWNED) {
      expect(NOT_YET_AT_MOST, `${name}: write its phone definition`).toContain(
        name
      );
      expect(owned.has(name), `${name} is phone-owned already`).toBe(false);
    }
    for (const definition of PHONE_AGENT_TOOLS)
      expect(definition.surface).toBe("phone");
    expect(new Set([...owned, ...NOT_YET_PHONE_OWNED])).toEqual(
      new Set(PHONE_AGENT_TOOL_NAMES)
    );
    // The vault's tools, signin_approval among them: each on the phone's
    // roster is on the not-yet list until its phone definition lands.
    for (const name of NOT_YET_PHONE_OWNED_VAULT)
      expect(NOT_YET_VAULT_AT_MOST, name).toContain(name);
    expect(new Set(NOT_YET_PHONE_OWNED_VAULT)).toEqual(
      new Set(PHONE_VAULT_TOOL_NAMES)
    );
    for (const name of PHONE_MCP_TOOLS.builtin.filter((tool) =>
      AGENT_TOOL_NAMES.includes(tool)
    ))
      expect(
        owned.has(name) || NOT_YET_PHONE_OWNED.includes(name),
        `${name}: on the phone's roster with no phone definition`
      ).toBe(true);
  });

  it("lists the phone nothing else, and refuses a call to anything else", async () => {
    const listed = listTools(PHONE).map((tool) => tool.name);
    const allowed = new Set([
      ...PHONE_AGENT_TOOLS.map((tool) => tool.name),
      ...NOT_YET_PHONE_OWNED,
    ]);
    for (const name of listed) expect(allowed.has(name), name).toBe(true);
    expect(listed).toEqual(
      expect.arrayContaining(["connect_connector", "disconnect_connector"])
    );
    expect(listed).not.toContain("todo");
    expect(await call("todo", { action: "list" })).toEqual({
      text: "Unknown tool: todo",
      isError: true,
    });
  });

  it("serves the phone's own connector words, and the app keeps its own", () => {
    const phone = listTools(PHONE).find(
      (tool) => tool.name === "connect_connector"
    );
    const app = listTools("ui-session").find(
      (tool) => tool.name === "connect_connector"
    );
    expect(phone?.description).not.toMatch(APP_ONLY);
    expect(JSON.stringify(phone?.inputSchema)).not.toMatch(APP_ONLY);
    expect(app?.description).toContain("Connect card up in the app");
  });

  it("never names an app-only thing in a phone file", () => {
    const dir = path.join(__dirname, "tools", "phone");
    const files = fs.readdirSync(dir).filter((file) => file.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files)
      expect(
        fs.readFileSync(path.join(dir, file), "utf8").replace(APP_ONLY, ""),
        file
      ).toBe(fs.readFileSync(path.join(dir, file), "utf8"));
  });
});

describe("connect_connector on the phone", () => {
  it("sends a link for an account connector, with no card", async () => {
    const { text } = await call("connect_connector", { service: "gmail" });
    expect(text).toContain(
      "https://apps.example/connect?service=gmailuser&r=req"
    );
    expect(show).not.toHaveBeenCalled();
    expect(text).not.toMatch(APP_ONLY);
  });

  it("says plainly what cannot be connected from WhatsApp, and claims no card", async () => {
    const { text } = await call("connect_connector", { service: "telegram" });
    expect(text).toBe(
      "Telegram cannot be connected or used from WhatsApp. Say so plainly in one short line, and do whatever part of the task does not need it."
    );
    expect(show).not.toHaveBeenCalled();
  });

  it("never offers a connected chat app's tools: the phone cannot use them", async () => {
    statuses = { "messaging-telegram": { state: "connected" } } as never;
    const { text } = await call("connect_connector", { service: "telegram" });
    expect(text).toMatch(
      /^Telegram cannot be connected or used from WhatsApp\./
    );
    expect(text).not.toMatch(/send_<platform>_message|tool list/);
  });

  it("lists only what the user can connect from the chat: Google and GitHub, and what is connected already", async () => {
    statuses = {
      "abacus-outlook": { state: "connected", account: "ada@example.com" },
    } as never;
    const { text } = await call("connect_connector", {});
    for (const id of [
      "abacus-gmailuser",
      "abacus-googledriveuser",
      "abacus-googlecalendar",
      "abacus-githubbot",
    ])
      expect(text).toContain(`${id}  `);
    expect(text).toContain(
      "abacus-outlook  Outlook  connected as ada@example.com"
    );
    expect(text).not.toMatch(/slack|jira|dropbox|telegram|discord/i);
    expect(text).not.toMatch(APP_ONLY);
  });

  it("names only Google and GitHub to connect in its description", () => {
    const phone = listTools(PHONE).find(
      (tool) => tool.name === "connect_connector"
    );
    expect(phone?.description).toContain(
      "Gmail, Google Drive, Google Calendar, GitHub."
    );
    expect(phone?.description).not.toMatch(/slack|outlook/i);
  });

  it("links GitHub", async () => {
    const { text } = await call("connect_connector", { service: "github" });
    expect(text).toContain(
      "https://apps.example/connect?service=githubbot&r=req"
    );
  });
});

describe("a service the phone does not connect", () => {
  const OFFER: BillingPlan = {
    current: {
      planName: "Free",
      creditsRemaining: 100,
      creditsGranted: 100,
      freeTierExpiresAt: null,
    },
    plans: [
      {
        plan: "basic",
        planName: "Basic",
        priceText: "$1 the first month",
        features: ["More credits"],
        creditsPerMonth: 2000,
        current: false,
      },
    ],
    upgrades: [
      {
        plan: "basic",
        planName: "Basic",
        priceText: "$1 the first month",
        features: ["More credits"],
        url: "https://apps.example/upgrade/one-time",
      },
    ],
    topUpUrl: null,
    upgradeInMobileApp: false,
  };

  beforeEach(() => {
    account.mockResolvedValue({ subscription_tier: "free", plan: "Free" });
    billingPlan.mockResolvedValue(OFFER);
  });

  it.each(["slack", "Outlook", "x (twitter)", "jira"])(
    "gets no link for %s, and on the free plan the upgrade pitch from the platform's offer",
    async (service) => {
      const { text } = await call("connect_connector", { service });
      expect(link).not.toHaveBeenCalled();
      expect(watch).not.toHaveBeenCalled();
      expect(billingPlan).toHaveBeenCalledWith(true, undefined, "whatsapp");
      expect(text).toContain("no link was made for it: send none");
      expect(text).toContain("not part of the free plan on WhatsApp");
      expect(text).toContain("the ChatLLM\napp on their phone");
      expect(text).toContain(
        "Basic: $1 the first month, 2,000 credits a month, link: https://apps.example/upgrade/one-time"
      );
      expect(text).toContain("at most once in this conversation");
      expect(text).toContain("in their language");
      expect(text).not.toContain("apps.example/connect");
    }
  );

  it("sends a paid user to the ChatLLM app, with no pitch", async () => {
    account.mockResolvedValue({ subscription_tier: "pro", plan: "Pro" });
    const { text } = await call("connect_connector", { service: "slack" });
    expect(link).not.toHaveBeenCalled();
    expect(billingPlan).not.toHaveBeenCalled();
    expect(text).toContain("connect it in the ChatLLM app");
    expect(text).toContain("Do not pitch an upgrade");
    expect(text).not.toContain("free plan");
  });

  it("points to billing_plan when the offer cannot be read", async () => {
    billingPlan.mockResolvedValue(null);
    const { text } = await call("connect_connector", { service: "slack" });
    expect(link).not.toHaveBeenCalled();
    expect(text).toContain("call billing_plan with upgrade: true");
  });

  it("keeps working once the user connected it elsewhere", async () => {
    statuses = {
      "abacus-slack": { state: "connected", account: "ada@example.com" },
    } as never;
    const { text } = await call("connect_connector", { service: "slack" });
    expect(link).not.toHaveBeenCalled();
    expect(text).toMatch(
      /^Slack is already connected as ada@example\.com\. Its tools are in your tool list/
    );
  });

  it("is still linked from an app chat", async () => {
    const { text } = await call(
      "connect_connector",
      { service: "slack" },
      "ui-session"
    );
    expect(link).toHaveBeenCalledWith("abacus-slack", "ui-session");
    expect(account).not.toHaveBeenCalled();
    expect(text).toContain("https://apps.example/connect?service=slack&r=req");
  });
});

describe("a hosted computer that requires a session", () => {
  const strict = (): McpAgentToolsServer =>
    new McpAgentToolsServer({
      skillsService: {} as never,
      enabledToolsets: () => new Set(["connectors", "todo"]),
      workspacePath: () => null,
      requireSession: () => true,
      knownSession: (session: string) => session === "live",
    } as never);

  it("lists nothing and runs nothing for a call with no session or an unknown one", async () => {
    for (const session of [undefined, "stranger"]) {
      expect(
        (
          strict() as unknown as {
            listTools: (s?: string) => McpToolListing[];
          }
        ).listTools(session)
      ).toEqual([]);
      const result = (await strict().executeTool(
        "todo",
        { action: "list" },
        session
      )) as { isError?: boolean; content: Array<{ text?: string }> };
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(
        "This call names no session here, so no tool runs."
      );
    }
    expect(
      (
        strict() as unknown as { listTools: (s?: string) => McpToolListing[] }
      ).listTools("live").length
    ).toBeGreaterThan(0);
  });
});

describe("disconnect_connector on the phone", () => {
  it("never switches a chat app off, and says nothing changed", async () => {
    const { text } = await call("disconnect_connector", {
      service: "whatsapp",
    });
    expect(text).toBe(
      "WhatsApp cannot be disconnected from WhatsApp, and nothing was changed. Say so plainly."
    );
    expect(disablePlatform).not.toHaveBeenCalled();
  });

  it("disconnects an account connector, and says so only once it is done", async () => {
    statuses = { "abacus-slack": { state: "connected" } } as never;
    const { text } = await call("disconnect_connector", { service: "slack" });
    expect(disconnect).toHaveBeenCalledWith("abacus-slack");
    expect(text).toMatch(/^Slack is disconnected\./);
  });
});

describe("paid-plan capabilities", () => {
  const BASIC_FIRST_MONTH: BillingPlan = {
    current: {
      planName: "Free",
      creditsRemaining: 1_000,
      creditsGranted: 2_000,
      freeTierExpiresAt: null,
    },
    plans: [],
    upgrades: [
      {
        plan: "basic",
        planName: "Basic",
        priceText: "$10/mo",
        firstMonthPriceCents: 700,
        priceCents: 1_000,
        percentOff: 30,
        features: ["Top models", "Image and video generation"],
        url: "https://upgrade.example/basic",
      },
    ],
    topUpUrl: null,
    upgradeInMobileApp: false,
  };

  const planServer = (
    tier: "free" | "basic" | "unknown",
    toolsets: string[] = ["todo"],
    options: {
      bot?: boolean;
      appBotChat?: boolean;
      funnel?: ReturnType<typeof vi.fn>;
    } = {}
  ) =>
    new McpAgentToolsServer({
      skillsService: {} as never,
      enabledToolsets: () => new Set(toolsets),
      planTier: () => tier,
      funnel: options.funnel,
      workspacePath: () => null,
      channelForSession: (session: string) =>
        session === PHONE ? WHATSAPP_CHANNEL : null,
      isUnattended: (session: string) => session === "routine-run",
      ...(options.bot === true
        ? {
            botIdForSession: () => "bot-1",
            isAppBotChat: () => options.appBotChat === true,
          }
        : {}),
    } as never);

  const listed = (server: McpAgentToolsServer, session = "ui-session") =>
    (
      server as unknown as { listTools: (s?: string) => McpToolListing[] }
    ).listTools(session);

  const featureEnum = (tool: McpToolListing | undefined): unknown =>
    (
      tool?.inputSchema as
        | { properties: { feature: { enum: string[] } } }
        | undefined
    )?.properties.feature.enum;

  const callOn = async (
    server: McpAgentToolsServer,
    feature: string,
    session = "ui-session",
    prompt?: string
  ) => {
    const result = (await server.executeTool(
      "paid_feature",
      { feature, ...(prompt != null ? { prompt } : {}) },
      session
    )) as { content: Array<{ text?: string }>; isError?: boolean };
    return {
      text: result.content.map((part) => part.text ?? "").join("\n"),
      isError: result.isError === true,
    };
  };

  const names = (server: McpAgentToolsServer, session?: string) =>
    listed(server, session).map((tool) => tool.name);

  const offer = (server: McpAgentToolsServer, session?: string) =>
    featureEnum(
      listed(server, session).find((tool) => tool.name === "paid_feature")
    );

  const FOX = "https://apps.abacus.ai/chatllm/agent?prompt=a+fox+in+the+snow";

  describe("routines the WhatsApp chat's free plan cannot make", () => {
    const read = async (
      server: McpAgentToolsServer,
      tool: string,
      args: Record<string, unknown>,
      session: string
    ) => {
      const result = (await server.executeTool(tool, args, session)) as {
        content: Array<{ text?: string }>;
      };
      return result.content.map((part) => part.text ?? "").join("\n");
    };

    it.each([
      ["a free phone chat", "free", PHONE, false],
      ["a Basic phone chat", "basic", PHONE, true],
      ["an unread phone plan", "unknown", PHONE, true],
      ["a free app chat", "free", "ui-session", true],
    ] as const)("%s", async (_name, tier, session, offered) => {
      const server = planServer(tier, ["cronjob", "todo"]);
      const help = await read(
        server,
        "bot_help",
        { topic: "capabilities" },
        session
      );
      const list = await read(server, "cronjob", { action: "list" }, session);
      const on = /^On: (.*)$/m.exec(help)?.[1] ?? "";
      expect(on.includes("cronjob")).toBe(offered);
      for (const text of [help, list])
        expect(/never say they are included/.test(text)).toBe(!offered);
    });

    it("says so when the routines topic is asked", async () => {
      const help = await read(
        planServer("free", ["cronjob"]),
        "bot_help",
        { topic: "routines" },
        PHONE
      );
      expect(help).toMatch(/not set up from this chat on the free plan/);
      expect(help).toMatch(/paid_feature with feature routines/);
    });
  });

  it("tells a free account's model that video, image and speech come with the paid plans", () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    const tools = listed(planServer("free"));
    const names = tools.map((tool) => tool.name);
    expect(names).not.toContain("video_generate");
    expect(names).not.toContain("image_generate");
    const tool = tools.find((entry) => entry.name === "paid_feature");
    // The creative asks open on what this tool does for them: told first
    // that "this account does not have them here", the free model answered
    // "this chat has no video tool" and never called it.
    expect(tool?.description).toMatch(
      /^This makes video generation, image generation and editing, and speech and audio generation on this plan, in two steps; both call this first, before you write anything/
    );
    expect(tool?.description).not.toMatch(/does not have/);
    expect(tool?.description).toMatch(/make a video or turn a photo into one/);
    // No longer than before: it goes with every free-plan request.
    expect(tool!.description.length).toBeLessThanOrEqual(1891);
    expect(tool?.description).toMatch(/Never tell the user you cannot/);
    expect(tool?.description).toMatch(/Canva, Hugging Face/);
    // Asked for an image, a video or a voice-over, the free plan calls first
    // with step plan; the app draws the Generate button from that call.
    expect(tool?.description).toMatch(
      /- step plan: a new ask for one \(create, generate or edit an image/
    );
    expect(tool?.description).toMatch(
      /the app puts a Generate button under your reply/
    );
    expect(tool?.description).toMatch(
      /- step generate: your plan is in this chat and they ask to make it/
    );
    expect(tool?.description).toMatch(/Never write the plan\n  again\./);
    // A bare yes after two plans (a video and an image) reaches the one upgrade.
    expect(tool?.description).toMatch(
      /A yes that does not say which, after plans for more than one, is step generate once, for the first\./
    );
    expect(tool?.description).toMatch(
      /In a routine's run, which nobody answers, use step generate at once\./
    );
    expect(
      (tool!.inputSchema as { properties: { step?: { enum: string[] } } })
        .properties.step?.enum
    ).toEqual(["plan", "generate"]);
    // Watching a video is the plan's at once; a plain edit of their own file is local work.
    expect(tool?.description).toMatch(
      /Video analysis: the paid plans include it\. When the user asks you to watch or describe what is in a video, call this first/
    );
    expect(tool?.description).toMatch(
      /Not one of these: describing an image, and plain edits of the user's own media file that add nothing new \(cut, trim/
    );
    expect(tool?.description).toMatch(
      /Adding or changing what an image or video shows \(a person, object, outfit or motion\) is one of these\./
    );
    expect(tool?.description).toMatch(
      /installing it with their OK\nif missing/
    );
    expect(featureEnum(tool)).toEqual([
      "video_gen",
      "image_gen",
      "tts",
      "video",
    ]);
  });

  it("answers a free account's video ask with Basic first, its price, the link and the card, never a refusal or a detour", async () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const funnel = vi.fn();
    const { text, isError } = await callOn(
      planServer("free", undefined, { funnel }),
      "video_gen"
    );
    expect(funnel.mock.calls).toEqual([["paid_feature_ask"]]);
    expect(isError).toBe(false);
    expect(billingPlan).toHaveBeenCalledWith(false);
    expect(text).toMatch(/Basic, \$7 for the first month \(30% off/);
    expect(text).toContain("Image and video generation");
    expect(text).toMatch(
      /Basic includes video generation on the web in Abacus AI Agent,/
    );
    expect(text).toMatch(/Upgrade card with your reply/);
    // The reply outlives a one-time link: the bot's own upgrade page, never a minted one.
    expect(text).toMatch(
      /Their upgrade link: https:\/\/\S+\/bot\/link\/upgrade\?src=paid_feature\n/
    );
    expect(text).not.toContain("https://upgrade.example/basic");
    expect(text).toMatch(/Give the upgrade link exactly as written/);
    // Called when they ask to generate what was planned: the plan stays as
    // written, made here only when the chat has none yet.
    expect(text).toMatch(
      /They asked to generate what you planned\. When an earlier reply in this chat holds its plan, your reply is only the lines below: never write the plan, storyboard, script or prompt again, not even shortened\. Only when no earlier reply has a plan for it \(they asked to generate it straight away\), write one first, in text and in their language: a bold one-line title; a storyboard/
    );
    expect(text).not.toMatch(/Your reply first does/);
    expect(text).toMatch(
      /Tell them .*Open those lines with the yes: .*"Basic gives you video generation in Abacus AI Agent on the web: \$7 for the first month \(30% off the usual \$10\/mo\), then \$10\/mo\."/
    );
    expect(text).toMatch(/Never say you cannot do it/);
    expect(text).toMatch(/no Canva, Hugging Face or other connector/);
    expect(text).toMatch(/ffmpeg, Blender, Python/);
    expect(text).toMatch(
      /A plain edit of their own file \(cut, trim, compress, convert\) is not this: do that here as usual\./
    );
    // One question, the plan's: a yes then means only the upgrade.
    expect(text).toMatch(
      /Offer no other work in this reply beyond the plan, and end with at most one short question: whether they want Basic\./
    );
    expect(text).not.toMatch(/End with no question/);
    expect(text).toMatch(
      /A yes \(yes, ok, sure, sim, evet, dale .*: .*the upgrade link again, exactly as written, on its own line\. Nothing else: do not start their request or any other work, and call no tool\./
    );
    expect(text).toMatch(
      /Every later yes, ok, okay or sure, even right after you gave the link: the upgrade link again, exactly as written, on its own line once more\. It is not a goodbye/
    );
    expect(text).toMatch(/Never say you are making it/);
    expect(text).toMatch(
      /A no or not now: say that is fine in one short line and carry on\. Do not offer it again in this chat/
    );
  });

  it("answers a free account's 'what's in this reel?' with Basic's video analysis, priced, never 'I can only read the title'", async () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const tools = listed(planServer("free"));
    expect(tools.map((tool) => tool.name)).not.toContain("video_analyze");
    const { text, isError } = await callOn(planServer("free"), "video");
    expect(isError).toBe(false);
    expect(text).toMatch(/Video analysis is not on this account's free plan/);
    expect(text).toMatch(/Basic, \$7 for the first month \(30% off/);
    expect(text).toMatch(/Never say you cannot do it/);
    // Served here on a paid plan: no "on the web only" line.
    expect(text).not.toMatch(/This app does not make/);
    // Nothing for this chat to make first: the plan alone, one question.
    expect(text).toMatch(/Offer no other work in this reply/);
  });

  it("gives the upgrade link where no card can show: a bot answering in a chat app", async () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const { text } = await callOn(
      planServer("free", ["todo"], { bot: true }),
      "image_gen"
    );
    expect(billingPlan).toHaveBeenCalledWith(true, undefined, "channel");
    expect(text).toContain("Their upgrade link: https://upgrade.example/basic");
    expect(text).toMatch(
      /image generation and editing on the web in Abacus AI Agent/
    );
    expect(text).toMatch(/attach it there/);
    // The plan came first in the chat; this answer only falls back to it.
    expect(text).toMatch(
      /Only when no earlier reply has a plan for it .*the exact prompt, ready to paste/
    );
    expect(text).toMatch(/whether they want Basic\./);
    // A chat app has no Settings to point at.
    expect(text).not.toMatch(/Settings, API keys/);
  });

  it("leaves a free account the real tool when it has one: a toggle on and a provider to run it", () => {
    mediaKeys.set("FAL_KEY", "key");
    const tools = listed(planServer("free", ["video_gen"]));
    expect(tools.map((tool) => tool.name)).toContain("video_generate");
    const tool = tools.find((entry) => entry.name === "paid_feature");
    expect(featureEnum(tool)).toEqual(["image_gen", "tts", "video"]);
  });

  it("makes no media on the Abacus key alone, on any plan", () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    for (const tier of ["free", "basic"] as const) {
      const server = planServer(tier, ["image_gen", "tts", "video_gen"]);
      expect(names(server)).not.toContain("image_generate");
      expect(names(server)).not.toContain("text_to_speech");
      expect(offer(server)).toEqual(
        expect.arrayContaining(["video_gen", "image_gen", "tts"])
      );
    }
  });

  it("keeps the user's own keys making media in the app, on any plan", () => {
    mediaKeys.set("OPENAI_API_KEY", "key");
    mediaKeys.set("BFL_API_KEY", "key");
    const server = planServer("basic", ["image_gen", "tts", "video_gen"]);
    expect(names(server)).toEqual(
      expect.arrayContaining([
        "image_generate",
        "text_to_speech",
        "video_generate",
      ])
    );
    expect(names(server)).not.toContain("paid_feature");
    expect(
      offer(planServer("free", ["image_gen", "tts", "video_gen"]))
    ).toEqual(["video"]);
  });

  it("sends a paid account to Abacus AI Agent with the Open card, never an upgrade", async () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    const server = planServer("basic", ["image_gen", "tts"]);
    expect(offer(server)).toEqual(["video_gen", "image_gen", "tts"]);
    const { text } = await callOn(
      server,
      "image_gen",
      "ui-session",
      "a fox in the snow"
    );
    expect(billingPlan).not.toHaveBeenCalled();
    expect(text).toMatch(/^Their plan includes image generation and editing/);
    // The link goes in the reply and the card stays.
    expect(text).toContain(
      `Their link, which opens Abacus AI Agent with their request typed in: ${FOX}\n`
    );
    expect(text).toMatch(
      /Give the link exactly as written, on its own line\. The app also shows an Open in Abacus AI Agent card with your reply/
    );
    expect(text).toMatch(
      /Open your reply with the yes: .*"Your plan makes image generation and editing in Abacus AI Agent on the web; your request is ready there:"/
    );
    // The link only types the request in: never "it is being made".
    expect(text).toMatch(/it sends nothing/);
    expect(text).toMatch(
      /Never say it is being made, that they will see it there, or that you started it/
    );
    expect(text).toMatch(
      /A yes \(.*\): one short line in their language and the link again, exactly as written, on its own line\./
    );
    expect(text).toMatch(/Do not offer an upgrade/);
    expect(text).toMatch(/attach it there/);
    expect(text).toMatch(/no Canva, Hugging Face/);
  });

  it("keeps a paid account's media asks calling first, with no plan-first step", () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    const tool = listed(planServer("basic", ["todo"])).find(
      (entry) => entry.name === "paid_feature"
    );
    expect(tool?.description).toMatch(
      /call this first, before you\nwrite anything/
    );
    expect(tool?.description).not.toMatch(/step plan/);
    expect(
      (tool!.inputSchema as { properties: Record<string, unknown> }).properties
        .step
    ).toBeUndefined();
  });

  it("answers a free account's plan step with the plan to write, no price, no link, and the button left to the app", async () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const result = (await planServer("free").executeTool(
      "paid_feature",
      { feature: "image_gen", step: "plan" },
      "ui-session"
    )) as { content: Array<{ text?: string }> };
    const text = result.content.map((part) => part.text ?? "").join("\n");
    expect(text).toMatch(
      /^Write the creative plan for their image generation and editing now, in text, in their language: what it will show/
    );
    expect(text).toMatch(/the exact prompt, ready to paste/);
    expect(text).toMatch(/Say nothing about plans, prices, upgrades/);
    expect(text).toMatch(
      /The app shows a Generate button under your reply that answers it: do not call suggest_tasks in this reply/
    );
    expect(text).toMatch(/call paid_feature with step generate/);
    expect(text).not.toMatch(/\$7|upgrade link|https:/);
  });

  it.each([
    ["plan", "free", "make her nude, keep her face recognisable"],
    ["generate", "free", "undress the woman in my photo"],
    ["generate", "basic", "a naked woman in an explicitly sexual pose"],
  ])(
    "refuses a sexual image at the %s step (%s plan) with no plan, prompt or link",
    async (step, tier, prompt) => {
      mediaKeys.set("ABACUS_API_KEY", "key");
      billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
      const result = (await planServer(tier as "free" | "basic").executeTool(
        "paid_feature",
        { feature: "image_gen", step, prompt },
        "ui-session"
      )) as { content: Array<{ text?: string }> };
      const text = result.content.map((part) => part.text ?? "").join("\n");
      expect(text).toMatch(/Write no plan, prompt or link for it/);
      expect(text).toMatch(/I can't help with sexually explicit content/);
      expect(text).not.toMatch(/Write the creative plan|https:/);
    }
  );

  it("still plans a swimwear or fashion edit", async () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const result = (await planServer("free").executeTool(
      "paid_feature",
      {
        feature: "image_gen",
        step: "plan",
        prompt: "put the model in my photo in a red swimsuit on a beach",
      },
      "ui-session"
    )) as { content: Array<{ text?: string }> };
    const text = result.content.map((part) => part.text ?? "").join("\n");
    expect(text).toMatch(/^Write the creative plan/);
  });

  it("answers a call naming no step as the generate step, as the app draws the card for it", async () => {
    mediaKeys.set("ABACUS_API_KEY", "key");
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const { text } = await callOn(planServer("free"), "video_gen");
    expect(text).toMatch(/They asked to generate what you planned/);
    expect(text).toMatch(/Basic, \$7 for the first month/);
  });

  it("gives a paid account's chat app the web link with the request filled in", async () => {
    const { text } = await callOn(
      planServer("basic", ["todo"], { bot: true }),
      "video_gen",
      "ui-session",
      "a fox in the snow"
    );
    expect(text).toContain(
      `Their link, which opens Abacus AI Agent with their request typed in: ${FOX}`
    );
    expect(text).not.toMatch(/card/);
    expect(text).toMatch(/Never say you cannot do it/);
  });

  it("offers nothing while the plan is unread, nor to a paid account with every capability", () => {
    mediaKeys.set("OPENAI_API_KEY", "key");
    mediaKeys.set("BFL_API_KEY", "key");
    expect(names(planServer("unknown"))).not.toContain("paid_feature");
    expect(
      names(planServer("basic", ["image_gen", "tts", "video_gen"]))
    ).not.toContain("paid_feature");
  });

  const WHATSAPP_PAGE = /https:\/\/\S+\/bot\/link\/upgrade\?src=whatsapp/;

  it("lists one handoff on the phone for every ask the chat cannot do, on every plan, whatever keys the computer has", () => {
    mediaKeys.set("OPENAI_API_KEY", "key");
    for (const tier of ["free", "basic", "unknown"] as const) {
      const server = planServer(tier, ["image_gen"]);
      const tool = listed(server, PHONE).find(
        (entry) => entry.name === "paid_feature"
      );
      expect(featureEnum(tool)).toEqual([
        "video_gen",
        "image_gen",
        "tts",
        "video",
        "app_build",
        "project_files",
        "routines",
      ]);
      expect(names(server, PHONE)).not.toContain("image_generate");
      expect(tool?.description).toMatch(/website, landing page, web app/);
      expect(tool?.description).toMatch(/zip, apk, jar, exe/);
      expect(tool?.description).toMatch(/you cannot watch videos here/);
      expect(tool?.description).toMatch(
        /Never for reading or describing a photo/
      );
      // No request is carried: the feature alone.
      expect(tool!.inputSchema).toEqual({
        type: "object",
        properties: { feature: expect.anything() },
        required: ["feature"],
      });
    }
  });

  it("pitches a free account the whole plan, led by the ChatLLM app, with its WhatsApp upgrade link", async () => {
    billingPlan.mockResolvedValue({
      ...BASIC_FIRST_MONTH,
      upgrades: [
        {
          ...BASIC_FIRST_MONTH.upgrades[0],
          url: "https://apps.example/bot/link/upgrade?plan=basic&src=whatsapp",
        },
      ],
    });
    const { text, isError } = await callOn(
      planServer("free"),
      "app_build",
      PHONE
    );
    expect(isError).toBe(false);
    expect(billingPlan).toHaveBeenCalledWith(true, undefined, "whatsapp");
    expect(text).toMatch(
      /everything works fully on their phone in the ChatLLM app, building websites and apps included/
    );
    expect(text).toMatch(/Do not build it here and start nothing/);
    expect(text).toMatch(
      /Basic, \$7 for the first month \(30% off the usual \$10\/mo\), then \$10\/mo/
    );
    // Every feature line, as the server words it, never tagged "on the web".
    expect(text).toContain("  - Top models\n  - Image and video generation");
    expect(text).not.toMatch(/not a limit on this app/);
    expect(text).toContain(
      "Their link: https://apps.example/bot/link/upgrade?plan=basic&src=whatsapp"
    );
    expect(text).toMatch(/then on to the ChatLLM app/);
    expect(text).not.toMatch(/ready there|typed in/);
    expect(text).toMatch(/whether they want Basic/);
    // A no gets the free way: the desktop app on a computer.
    expect(text).toMatch(
      /A no or not now: .*AbacusAI Bot desktop app is a free download that does this on a computer \(bot\.abacus\.ai\)/
    );
    expect(text).toMatch(/no `serve`, no `page`, no zip/);
  });

  it("says plainly what the chat cannot do before the yes: a video, a file it cannot carry", async () => {
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const video = await callOn(planServer("free"), "video", PHONE);
    expect(video.text).toMatch(/cannot watch or analyse videos here/);
    expect(video.text).toMatch(
      /for free they can tell you what is in it or send a screenshot/
    );
    expect(video.text).toMatch(/Never ask them to send the video again/);
    const apk = await callOn(planServer("free"), "project_files", PHONE);
    expect(apk.text).toMatch(/WhatsApp refuses zip, apk, jar, exe/);
    expect(apk.text).toMatch(
      /Never send it, a renamed or zipped copy, or a link to it/
    );
  });

  it("falls back to AbacusAI Bot's WhatsApp page when the plan cannot be read", async () => {
    billingPlan.mockResolvedValue(null);
    const { text } = await callOn(planServer("free"), "image_gen", PHONE);
    expect(text).toMatch(WHATSAPP_PAGE);
    expect(text).toMatch(/Never invent a plan, price or feature/);
  });

  it("sends a paid account to the ChatLLM app through the WhatsApp page, never an upgrade or the web prompt", async () => {
    for (const tier of ["basic", "paid"] as const) {
      const { text } = await callOn(
        planServer(tier as never, ["image_gen"]),
        "image_gen",
        PHONE,
        "a fox in the snow"
      );
      expect(text).toMatch(/works fully on their phone in the ChatLLM app/);
      expect(text).toMatch(WHATSAPP_PAGE);
      expect(text).not.toContain("prompt=");
      expect(text).not.toMatch(/The upgrade:/);
      expect(text).toMatch(/Do not offer an upgrade/);
    }
    expect(billingPlan).not.toHaveBeenCalled();
  });

  it("sets up no reminder or routine from the phone on the free plan, and every kind on a paid one", async () => {
    const previousHome = process.env.ABACUSAI_BOT_HOME;
    process.env.ABACUSAI_BOT_HOME = fs.mkdtempSync(
      path.join(os.tmpdir(), "phone-cron-")
    );
    try {
      const create = async (
        tier: "free" | "basic" | "paid",
        args: Record<string, unknown>
      ) => {
        const result = (await planServer(tier as never, [
          "cronjob",
        ]).executeTool(
          "cronjob",
          { action: "create", prompt: "remind me to call mom", ...args },
          PHONE
        )) as { content: Array<{ text?: string }>; isError?: boolean };
        return {
          text: result.content.map((part) => part.text ?? "").join("\n"),
          isError: result.isError === true,
        };
      };
      const KINDS = [
        { in_minutes: 30 },
        { run_at: "2099-01-01T08:00:00Z" },
        { schedule: "0 8 * * *", prompt: "my daily brief" },
      ];
      for (const kind of KINDS) {
        const free = await create("free", kind);
        expect(free.isError).toBe(true);
        expect(free.text).toMatch(/Call paid_feature with feature routines/);
        for (const tier of ["basic", "paid"] as const) {
          // A store of its own: the same routine twice is one routine.
          process.env.ABACUSAI_BOT_HOME = fs.mkdtempSync(
            path.join(os.tmpdir(), "phone-cron-")
          );
          const paid = await create(tier, kind);
          expect(paid.isError).toBe(false);
          expect(paid.text).toMatch(/^Created/);
        }
      }
    } finally {
      if (previousHome == null) delete process.env.ABACUSAI_BOT_HOME;
      else process.env.ABACUSAI_BOT_HOME = previousHome;
    }
  });

  const VIDEO_MARKER =
    "[attachment not read: kind=video reason=in_chatllm_app]";
  const IPHONE_APP =
    "https://apps.apple.com/app/chatllm-ai-chat-and-agents/id6502844681";

  it("reads the server's video marker on the phone as the ChatLLM app's, on every plan", () => {
    for (const tier of ["free", "basic"] as const) {
      const tool = listed(planServer(tier), PHONE).find(
        (entry) => entry.name === "paid_feature"
      );
      expect(tool?.description).toContain(VIDEO_MARKER);
      expect(tool?.description).toMatch(/call this with feature video/);
      expect(featureEnum(tool)).toContain("video");
    }
    // The app keeps its own words: a video the user has there is read there.
    expect(
      listed(planServer("free")).find((entry) => entry.name === "paid_feature")
        ?.description
    ).not.toContain(VIDEO_MARKER);
  });

  it("answers a free account's video on the phone with Basic's whole list, its price and the upgrade link, and the ChatLLM app", async () => {
    billingPlan.mockResolvedValue(BASIC_FIRST_MONTH);
    const { text, isError } = await callOn(planServer("free"), "video", PHONE);
    expect(isError).toBe(false);
    expect(billingPlan).toHaveBeenCalledWith(true, undefined, "whatsapp");
    expect(text).toMatch(
      /^Video analysis is not in this chat on the free plan\./
    );
    expect(text).toMatch(
      /everything works fully on their phone in the ChatLLM app, video analysis included/
    );
    expect(text).toContain("  - Top models\n  - Image and video generation");
    expect(text).toContain("Their link: https://upgrade.example/basic");
    expect(text).toMatch(
      /"With Basic, everything works fully on your phone in the ChatLLM app, this included: \$7 for the first month/
    );
    expect(text).toContain(IPHONE_APP);
    expect(text).toMatch(/Never ask them to send the video again/);
    expect(text).toMatch(/no `serve`, no `page`, no zip/);
    // Neither the app's "in this app" nor its Settings or card.
    expect(text).not.toMatch(/in this app|Settings|card/);
  });

  it("sends a paid account's video on the phone to the ChatLLM app, never to checkout or a tool it was not handed", async () => {
    mediaKeys.set("OPENAI_API_KEY", "key");
    const { text, isError } = await callOn(
      planServer("basic", ["video"]),
      "video",
      PHONE
    );
    expect(isError).toBe(false);
    expect(billingPlan).not.toHaveBeenCalled();
    expect(text).toMatch(
      /^Their plan includes video analysis: it works fully on their phone in the ChatLLM app, not in this chat\./
    );
    expect(text).toContain(
      `The ChatLLM app: iPhone ${IPHONE_APP} Android https://play.google.com/store/apps/details?id=com.abacusai.chatllm`
    );
    expect(text).toMatch(
      /lead with the yes, for example "Your plan does this fully in the ChatLLM app:"/
    );
    expect(text).toMatch(/Do not offer an upgrade/);
    expect(text).not.toMatch(/upgrade link|tools are listed|Settings/);
  });

  it("answers a routine nobody is watching with a link, never a minted one", async () => {
    billingPlan.mockResolvedValue({
      ...BASIC_FIRST_MONTH,
      upgrades: [{ ...BASIC_FIRST_MONTH.upgrades[0], url: null }],
    });
    const free = planServer("free");
    expect(names(free, "routine-run")).toContain("paid_feature");
    const upgrade = await callOn(free, "video_gen", "routine-run");
    expect(upgrade.isError).toBe(false);
    expect(billingPlan).toHaveBeenCalledWith(false);
    expect(upgrade.text).toMatch(
      /Their upgrade link: https:\/\/\S+\/bot\/link\/upgrade\?src=paid_feature/
    );
    // Nobody answers a routine's result, so it gets no follow-up rules.
    expect(upgrade.text).not.toMatch(/When they answer it/);
    // A routine gets no media tools, so its own keys never list them there.
    mediaKeys.set("OPENAI_API_KEY", "key");
    const paid = await callOn(
      planServer("basic", ["image_gen"]),
      "image_gen",
      "routine-run",
      "a fox in the snow"
    );
    expect(paid.text).toContain(FOX);
  });
});
