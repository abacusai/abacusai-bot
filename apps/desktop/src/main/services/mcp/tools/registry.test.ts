/**
 * The three places a served tool has to agree: its definition here, the
 * `TOOLSETS` registry the Capabilities pane and the exclude list are built
 * from, and the description strings the pane shows. They used to be kept in
 * step by hand, and `design` and `deck_export_pdf` once shipped with a
 * definition and no registry entry: advertised nowhere, callable by nothing,
 * and no test noticed. So the agreement is asserted, not trusted.
 */
import fs from "fs";
import path from "path";

import { TOOLSETS } from "@abacus-ai/contract/toolsets";
import { describe, expect, it } from "vitest";

import { AGENT_TOOL_NAMES, AGENT_TOOLS, agentTool } from "./index";

/**
 * Served, switchable, and deliberately absent from the registry. Each needs
 * a reason, because the registry is where a user looks for an off switch.
 *
 * `my_activity` answers only a bot's own chat about that bot's other
 * conversations; it grants nothing and there is nothing for a user to switch.
 * `billing_plan` reads the user's own plan and prices; it grants nothing
 * either, and nor does `paid_feature`, which says where a plan has a capability. `offer_session` draws a card that opens a session; it does nothing
 * until the user clicks it. `bot_help` reads the app's own state to answer
 * questions about the app; switching it off would leave those to memory.
 * `suggest_tasks` draws buttons that send their own text as the user's
 * message; nothing runs until the user taps one.
 * `hand_off_session` moves a task into a new chat on the same folder, model
 * and mode, which the user sees and can stop: no reach the chat lacks.
 * `my_chats`, `read_my_chat`, `message_my_chat` and `stop_my_chat` reach only
 * the user's own chats, which run with their own approvals.
 * `ask_bot`, `give_task_to_bot`, `check_bot_answers` and `cancel_bot_ask`
 * reach
 * only the user's own bots, the way
 * `delegate_task` reaches a sub-agent; whether asking deserves its own off
 * switch is an open question for this first version.
 */
const NOT_IN_REGISTRY = new Set([
  "my_activity",
  "ask_bot",
  "give_task_to_bot",
  "check_bot_answers",
  "cancel_bot_ask",
  "billing_plan",
  "paid_feature",
  "offer_session",
  "bot_help",
  "suggest_tasks",
  // Its switch is the GitHub watcher's own "fixes from my phone".
  "github_fix",
  "hand_off_session",
  "my_chats",
  "read_my_chat",
  "message_my_chat",
  "stop_my_chat",
]);

const registryTools = new Map<string, { toolset: string; agent: boolean }>();
for (const set of TOOLSETS) {
  for (const entry of set.tools) {
    registryTools.set(entry.name, {
      toolset: set.id,
      agent: entry.agentDelivered === true,
    });
  }
}

const readyToolsetIds = new Set(
  TOOLSETS.filter((set) => set.status === "ready").map((set) => set.id)
);

const descriptions = (
  JSON.parse(
    fs.readFileSync(
      path.join(
        import.meta.dirname,
        "../../../../../../web/src/locales/en-US.json"
      ),
      "utf8"
    )
  ) as { capabilities: { toolDescriptions: Record<string, string> } }
).capabilities.toolDescriptions;

describe("every served tool", () => {
  it("has one definition", () => {
    expect(new Set(AGENT_TOOL_NAMES).size).toBe(AGENT_TOOL_NAMES.length);
    for (const name of AGENT_TOOL_NAMES) {
      expect(agentTool(name)?.name).toBe(name);
    }
  });

  it("names only toolsets that exist and are ready", () => {
    for (const definition of AGENT_TOOLS) {
      if (definition.toolsets === "always") continue;
      expect(definition.toolsets.length, definition.name).toBeGreaterThan(0);
      for (const toolset of definition.toolsets) {
        expect(
          readyToolsetIds.has(toolset),
          `${definition.name}: ${toolset}`
        ).toBe(true);
      }
    }
  });

  it("is in the Capabilities registry unless it is hidden from the model", () => {
    // A hidden tool is one the model is never told about, so a registry row
    // would advertise something the pane cannot deliver. Everything else the
    // model can see needs its off switch.
    const missing = AGENT_TOOLS.filter(
      (definition) =>
        definition.hidden !== true &&
        !NOT_IN_REGISTRY.has(definition.name) &&
        !registryTools.has(definition.name)
    ).map((definition) => definition.name);

    expect(missing).toEqual([]);
  });

  it("is listed in the registry under a toolset that can actually turn it on", () => {
    // The registry says which switch a tool sits behind; the definition says
    // which switch the server checks. A tool filed under the wrong group in
    // either place is a switch that does nothing.
    for (const definition of AGENT_TOOLS) {
      const row = registryTools.get(definition.name);
      if (row == null || definition.toolsets === "always") continue;
      expect(definition.toolsets, definition.name).toContain(row.toolset);
    }
  });

  it("is not both hidden and in the registry", () => {
    for (const definition of AGENT_TOOLS) {
      if (definition.hidden === true)
        expect(registryTools.has(definition.name), definition.name).toBe(false);
    }
  });
});

describe("the Capabilities registry", () => {
  it("names no MCP agent tool the server does not serve", () => {
    // The reverse direction: a registry row with nothing behind it is a
    // switch that lies, and a description of a tool nobody can call.
    const phantom = [...registryTools.entries()]
      .filter(
        ([name, row]) =>
          !row.agent &&
          TOOLSETS.find((set) => set.id === row.toolset)?.delivery ===
            "mcp-agent-tools" &&
          agentTool(name) == null
      )
      .map(([name]) => name);

    expect(phantom).toEqual([]);
  });

  it("has a description for every tool it lists, and no orphans", () => {
    const listed = new Set(
      TOOLSETS.flatMap((set) => set.tools.map((t) => t.descriptionKey))
    );
    const undescribed = [...listed].filter((key) => descriptions[key] == null);
    const orphaned = Object.keys(descriptions).filter(
      (key) => !listed.has(key)
    );

    expect(undescribed).toEqual([]);
    expect(orphaned).toEqual([]);
  });
});

describe("billing_plan grounds every answer about plans and credits", () => {
  it("is served in every chat, bot and chat app, on every plan, and owns those questions", () => {
    const billing = agentTool("billing_plan");
    expect(billing).toMatchObject({ toolsets: "always", botAlways: true });
    // No plan gate: a paid account, and one at zero credits, gets it too.
    expect(billing?.ready).toBeUndefined();
    expect(billing?.description).toMatch(
      /what models or\nplans cost, prices, discounts or deals, credits or balance, limits, resets or renewals/
    );
    expect(billing?.description).toMatch(
      /Never quote a price, discount, credit amount, limit or reset from memory/
    );
  });
});

describe("billing_plan's answer", () => {
  it("states the plan, the credits left, that free credits do not renew, the next plan's price and features, and the link", async () => {
    const { appBillingResult } = await import("./billing");
    const result = appBillingResult(
      {
        ok: (text: string) => ({ content: [{ type: "text", text }] }),
      } as never,
      {
        current: {
          planName: "Free",
          creditsRemaining: 0,
          creditsGranted: 2000,
          freeTierExpiresAt: null,
        },
        plans: [
          {
            plan: "free",
            planName: "Free",
            priceText: "Free",
            features: [],
            creditsPerMonth: 2000,
            current: true,
          },
          {
            plan: "basic",
            planName: "Basic",
            priceText: "$10/mo",
            firstMonthPriceCents: 700,
            priceCents: 1000,
            features: ["Image and video generation"],
            creditsPerMonth: 20000,
            current: false,
          },
        ],
        upgrades: [
          {
            plan: "basic",
            planName: "Basic",
            priceText: "$10/mo",
            firstMonthPriceCents: 700,
            priceCents: 1000,
            features: ["Image and video generation"],
            url: "https://example.test/upgrade",
          },
        ],
        topUpUrl: null,
        upgradeInMobileApp: false,
      }
    ) as unknown as { content: Array<{ text: string }> };
    const text = result.content[0]!.text;
    expect(text).toContain("The user's plan: Free.");
    expect(text).toContain("Credits left: 0 of 2,000 this month.");
    // The free plan's credits are a one-time grant: never said to renew.
    expect(text).not.toContain("Their plan's credits renew every month");
    expect(text).toContain(
      "Asked whether the free credits refill: they are a one-time grant and do not renew; Basic gives a fresh 20,000 every month."
    );
    expect(text).toContain(
      "Basic: $7 for the first month (30% off the usual $10/mo), then $10/mo, link: https://example.test/upgrade"
    );
    expect(text).toContain("  - Image and video generation");
    expect(text).toContain(
      "Basic: $7 for the first month (30% off the usual $10/mo), then $10/mo, 20,000 credits a month\n"
    );
  });

  it("states a promoted first month's credits before the monthly ones, and never on the account's own plan", async () => {
    const { appBillingResult } = await import("./billing");
    const tier = {
      plan: "basic",
      planName: "Basic",
      priceText: "$10/mo",
      firstMonthPriceCents: 700,
      priceCents: 1000,
      firstMonthCredits: 14000,
      features: [],
    };
    const result = appBillingResult(
      {
        ok: (text: string) => ({ content: [{ type: "text", text }] }),
      } as never,
      {
        current: {
          planName: "Free",
          creditsRemaining: 0,
          creditsGranted: 2000,
          freeTierExpiresAt: null,
        },
        plans: [
          {
            plan: "free",
            planName: "Free",
            priceText: "Free",
            features: [],
            firstMonthCredits: 1000,
            creditsPerMonth: 2000,
            current: true,
          },
          { ...tier, creditsPerMonth: 20000, current: false },
        ],
        upgrades: [{ ...tier, url: "https://example.test/upgrade" }],
        topUpUrl: null,
        upgradeInMobileApp: false,
      }
    ) as unknown as { content: Array<{ text: string }> };
    const text = result.content[0]!.text;
    expect(text).toContain(
      "Basic gives 14,000 credits in the first month, then a fresh 20,000 every month."
    );
    expect(text).toContain(
      ", 14,000 credits in the first month, then 20,000 credits a month\n"
    );
    expect(text).toContain("Free: Free, 2,000 credits a month (their plan)");
  });
});

describe("billing_plan on a paid plan's credits", () => {
  const tier = (plan: string, planName: string, creditsPerMonth: number) => ({
    plan,
    planName,
    priceText: "$",
    features: [],
    creditsPerMonth,
  });
  const billing = {
    current: {
      plan: "basic",
      planName: "Basic",
      creditsRemaining: 100,
      creditsGranted: 14_000,
      freeTierExpiresAt: null,
    },
    plans: [
      { ...tier("basic", "Basic", 20_000), current: true },
      { ...tier("pro", "Pro", 30_000), current: false },
    ],
    upgrades: [
      { ...tier("pro", "Pro", 30_000), url: "https://example.test/p" },
    ],
    topUpUrl: null,
    upgradeInMobileApp: false,
  };

  it("keeps the renewal's figure apart from what a move up adds now", async () => {
    const { appBillingResult } = await import("./billing");
    const result = appBillingResult(
      {
        ok: (text: string) => ({ content: [{ type: "text", text }] }),
      } as never,
      billing
    ) as unknown as { content: Array<{ text: string }> };
    const text = result.content[0]!.text;
    expect(text).toContain("20,000 at each renewal");
    expect(text).toContain("Never say this period gave the monthly figure");
    expect(text).toContain("Moving up to Pro now adds");
    expect(text).toContain("10,000 credits at most");
    expect(text).toContain("its full 30,000 starts at the next renewal");
  });
});

describe("billing_plan for what only a plan does", () => {
  const plan = (current: "free" | "basic") => ({
    current: {
      planName: current === "free" ? "Free" : "Basic",
      creditsRemaining: 100,
      creditsGranted: 2000,
      freeTierExpiresAt: null,
    },
    plans: [
      {
        plan: "free",
        planName: "Free",
        priceText: "Free",
        features: [],
        creditsPerMonth: 2000,
        current: current === "free",
      },
      {
        plan: "basic",
        planName: "Basic",
        priceText: "$10/mo",
        firstMonthPriceCents: 700,
        priceCents: 1000,
        features: [
          "Routines that run 24/7 in Abacus AI Agent on the web, even with your computer off",
        ],
        creditsPerMonth: 20000,
        current: current === "basic",
      },
    ],
    upgrades:
      current === "free"
        ? [
            {
              plan: "basic",
              planName: "Basic",
              priceText: "$10/mo",
              firstMonthPriceCents: 700,
              priceCents: 1000,
              features: [
                "Routines that run 24/7 in Abacus AI Agent on the web, even with your computer off",
              ],
              url: "https://example.test/upgrade",
            },
          ]
        : [],
    topUpUrl: null,
    upgradeInMobileApp: false,
  });
  const answer = async (current: "free" | "basic") => {
    const { appBillingResult } = await import("./billing");
    const result = appBillingResult(
      {
        ok: (text: string) => ({ content: [{ type: "text", text }] }),
      } as never,
      plan(current)
    ) as unknown as { content: Array<{ text: string }> };
    return result.content[0]!.text;
  };

  it("owns 'keep working with the computer off' (WhatsApp, Telegram, Discord) and video analysis in its description", () => {
    const description = agentTool("billing_plan")?.description;
    expect(typeof description).toBe("string");
    expect(String(description).replace(/\n/g, " ")).toContain(
      "whenever they ask for anything to keep working while the app or computer is off or asleep (WhatsApp, Telegram or Discord auto-replies, routines, reminders, monitoring), or to stay online 24/7, or a live link that stays up for a site of several pages or an app that runs a server, built here (hosting, deploying or publishing it), which a plan answers and is never impossible"
    );
    expect(String(description).replace(/\n/g, " ")).toContain(
      "when they ask to analyse a video (a reel, a Short, a YouTube or TikTok link, a video file)"
    );
  });

  it("a free account asking whether its WhatsApp auto-reply or routines can keep working with the PC off is offered personal agents on the web, priced and linked, never a no", async () => {
    const text = await answer("free");
    expect(text).toContain(
      "Asked for anything to keep working while the app or computer is off or asleep (WhatsApp, Telegram or Discord auto-replies, routines, reminders, monitoring), or to stay online 24/7: say first that this app does it while the computer is on and the app is open, and do that part. Never answer no or impossible"
    );
    expect(text).toContain(
      "  - Routines that run 24/7 in Abacus AI Agent on the web, even with your computer off"
    );
    expect(text).toContain("$7 for the first month");
    expect(text).toContain("link: https://example.test/upgrade");
  });

  it("a Basic account asking whether its Telegram or Discord auto-replies keep going with the PC off is pointed at its own 24/7 agents in Abacus AI Agent, with no upsell", async () => {
    const text = await answer("basic");
    expect(text).toContain(
      "their plan already includes personal agents in Abacus AI Agent on the web that run 24/7 with the computer off"
    );
    expect(text).toContain("Do not offer an upgrade for it.");
    expect(text).not.toContain("Never answer no or impossible");
  });

  it("a free account asking for a live link to what it built hears the free part, then Basic's deploys, never a free host", async () => {
    const text = await answer("free");
    expect(text).toContain(
      "Asked for a live link that stays up for a site of several pages or an app that runs a server, built here (hosting, deploying or publishing it): say first that this app builds it and runs it on this computer, and do that part. Never answer no or impossible, and never send them to another company's service for it (a host, a tunnel, a server to rent) unless they named it. Offer Basic for it (building apps and websites and deploying them to a live link in Abacus AI Agent on the web): its price, then every feature line it has above as a short list (translated, never shortened or dropped), then their upgrade link, in their language."
    );
  });

  it("a Basic account asking for a live link is pointed at its own deploys in Abacus AI Agent, with no upsell", async () => {
    const text = await answer("basic");
    expect(text).toContain(
      "Asked for a live link that stays up for a site of several pages or an app that runs a server, built here (hosting, deploying or publishing it): their plan already includes building apps and websites and deploying them to a live link in Abacus AI Agent on the web. Set it up there: https://apps.abacus.ai/chatllm/agent"
    );
  });

  /**
   * Asked for free alternatives with the free credits nearly gone, the model
   * named other AI products and packaged the project to move there. Only the
   * free plan's line sends that ask here (account-plan.ts).
   */
  it("does not name the free-or-cheaper ask in its description: the plan line routes it, free accounts only", () => {
    expect(String(agentTool("billing_plan")?.description)).not.toContain(
      "free or cheaper"
    );
  });

  const answerWith = async (
    current: "free" | "basic",
    cheaper: { card: boolean } | null
  ) => {
    const { appBillingResult } = await import("./billing");
    const result = appBillingResult(
      {
        ok: (text: string) => ({ content: [{ type: "text", text }] }),
      } as never,
      plan(current),
      cheaper
    ) as unknown as { content: Array<{ text: string }> };
    return result.content[0]!.text;
  };

  it("lists ask: cheaper on the free plan only, so a paid account's schema is unchanged", () => {
    const schema = agentTool("billing_plan")!.inputSchema as (
      channel: unknown,
      host: { freePlan?: boolean }
    ) => { properties: Record<string, unknown> };
    expect(schema({}, { freePlan: true }).properties.ask).toMatchObject({
      enum: ["cheaper"],
    });
    expect(Object.keys(schema({}, { freePlan: false }).properties)).toEqual([
      "upgrade",
    ]);
  });

  it("a free account asking for something free or cheaper hears the real free ways first, then Basic, priced, listed and linked, never other AI products", async () => {
    const text = await answerWith("free", { card: false });
    expect(text).toContain(
      "Answer in their language, in this order: the free ways this app really has (a model the model menu lists as free runs without credits, and so does a model on a provider key of their own); where their free credits stand (a one-time grant that never renews or resets); then Basic: its price, every feature line it has above as a short list, then their upgrade link. Never hide or deny a free way."
    );
    expect(text).toContain(
      "Never recommend other AI products or apps in place of this one, compare them, or help move their work to one (packaging, exporting or migration steps for it), and say nothing against them either; if they still want to leave, say in one line that their files are theirs, in their folder."
    );
    expect(text).toContain("link: https://example.test/upgrade");
  });

  it("with the plan's card to come, the reply still has Basic's whole list, in one line with its link, and never names the card", async () => {
    const text = await answerWith("free", { card: true });
    expect(text).toContain(
      "then Basic: its first-month price and their upgrade link, then every feature line it has above in one line, comma-separated (translated, never shortened or dropped), and no other plans."
    );
    expect(text).toContain("the free ways this app really has");
    // The lines and link it gives come from the answer itself.
    expect(text).toContain("link: https://example.test/upgrade");
    expect(text).not.toContain("card");
  });

  it("only the free-or-cheaper ask's answer carries its line, and never a paid account's", async () => {
    expect(await answerWith("free", null)).not.toContain("free or cheaper");
    for (const cheaper of [null, { card: false }, { card: true }])
      expect(await answerWith("basic", cheaper)).not.toContain(
        "free or cheaper"
      );
  });
});

describe("billing_plan on what Basic gives this app", () => {
  it("a free user asking what Basic gives hears the credits, the models and image and video, with no task cap on the bot", async () => {
    const { appBillingResult } = await import("./billing");
    const features = [
      "20,000 credits a month (10x the free tier)",
      "Top models: GPT, Claude and Gemini",
      "Image and video generation",
      "Build and publish apps on the web (3 projects a month)",
      "Routines that run 24/7 in Abacus AI Agent on the web, even with your computer off",
    ];
    const result = appBillingResult(
      {
        ok: (text: string) => ({ content: [{ type: "text", text }] }),
      } as never,
      {
        current: {
          planName: "Free",
          creditsRemaining: 300,
          creditsGranted: 2000,
          freeTierExpiresAt: null,
        },
        plans: [
          {
            plan: "free",
            planName: "Free",
            priceText: "Free",
            features: [],
            creditsPerMonth: 2000,
            current: true,
          },
        ],
        upgrades: [
          {
            plan: "basic",
            planName: "Basic",
            priceText: "$10/mo",
            firstMonthPriceCents: 700,
            priceCents: 1000,
            features,
            url: "https://example.test/upgrade",
          },
        ],
        topUpUrl: null,
        upgradeInMobileApp: false,
      }
    ) as unknown as { content: Array<{ text: string }> };
    const text = result.content[0]!.text;
    expect(text).toContain("  - 20,000 credits a month (10x the free tier)\n");
    expect(text).toContain("  - Top models: GPT, Claude and Gemini\n");
    expect(text).toContain("  - Image and video generation\n");
    expect(text).toContain(
      "  - Build and publish apps on the web (3 projects a month) [in Abacus AI Agent on the web; not a limit on this app]"
    );
    expect(text).toContain(
      "In this app, bots, chats and routines have no task or project cap"
    );
    expect(text).not.toContain("Their plan's credits renew every month");
    expect(text).not.toMatch(/tasks? per month/i);
  });
});

describe("billing_plan on the phone", () => {
  it("is called for 'keeps working with the computer off' and relays every feature line as written", async () => {
    const { PHONE_BILLING_TOOLS, phoneBillingResult } =
      await import("./phone/billing");
    const description = String(PHONE_BILLING_TOOLS[0]?.description).replace(
      /\n/g,
      " "
    );
    expect(description).toContain(
      "whenever they ask whether something keeps working while their app or computer is off (WhatsApp, Telegram or Discord auto-replies, routines, reminders)"
    );
    expect(description).toContain("with every feature line as written");
    expect(description).toContain("Never answer these from memory.");
    expect(description).not.toContain("free or cheaper");

    const line =
      "Personal agents in Abacus AI Agent on the web that run 24/7, even with your computer off: WhatsApp, Discord and Telegram auto-replies, all your routines, and everything your bot does";
    const result = phoneBillingResult(
      {
        ok: (text: string) => ({ content: [{ type: "text", text }] }),
      } as never,
      {
        current: {
          planName: "Free",
          creditsRemaining: 0,
          creditsGranted: 2000,
          freeTierExpiresAt: null,
        },
        plans: [
          {
            plan: "free",
            planName: "Free",
            priceText: "Free",
            features: [],
            creditsPerMonth: 2000,
            current: true,
          },
        ],
        upgrades: [
          {
            plan: "basic",
            planName: "Basic",
            priceText: "$10/mo",
            firstMonthPriceCents: 700,
            priceCents: 1000,
            features: [line],
            url: "https://example.test/upgrade",
          },
        ],
        topUpUrl: null,
        upgradeInMobileApp: false,
      },
      true
    ) as unknown as { content: Array<{ text: string }> };
    const text = result.content[0]!.text;
    // The server's line, whole, marked as the web's.
    expect(text).toContain(`  - ${line} [in Abacus AI Agent on the web`);
    expect(text).toContain("every feature line as written");
    expect(text).toContain("Never answer no or impossible");
    // The phone shows no card: its free-or-cheaper answer lists the plan in full.
    expect(text).toContain(
      "then Basic: its price, every feature line it has above as a short list, then their upgrade link"
    );
    expect(text).toContain("Never recommend other AI products or apps");
    expect(text).not.toContain("Their plan's credits renew every month");
  });
});
