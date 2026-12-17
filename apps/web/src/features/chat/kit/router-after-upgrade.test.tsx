import type { BillingPlan } from "@abacus-ai/contract/billing-plan";
import { contract } from "@abacus-ai/contract/contract";
import type { ModelAvailability } from "@abacus-ai/contract/models";
import { implement } from "@orpc/server";
import type { StreamChunk } from "@tanstack/ai";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import * as b from "../fixtures/builders";
import { FakeRelay } from "../fixtures/relay";
import { renderRelay } from "../testing";
import { noteTopModelResume } from "./router-after-upgrade";

const ROUTER = "abacus/route-llm-code-low";
const OPUS = "abacus/claude-opus-5-5";

const BASIC = {
  user_id: "u1",
  organization_id: "o1",
  name: null,
  email: null,
  picture: null,
  organization: null,
  org_user_count: null,
  plan: null,
  subscription_tier: "basic",
  credits_granted: 20000,
  credits_used: 300,
};

const BILLING: BillingPlan = {
  current: {
    plan: "basic",
    planName: "Basic",
    creditsRemaining: 19700,
    creditsGranted: 20000,
    freeTierExpiresAt: null,
  },
  plans: [],
  upgrades: [],
  topUpUrl: null,
  upgradeInMobileApp: false,
};

const CATALOG: ModelAvailability[] = [
  {
    id: ROUTER,
    label: "RouteLLM",
    provider: "abacus",
    tier: "default",
    configured: true,
    recommended: true,
  },
  {
    id: OPUS,
    label: "Claude Opus 5.5",
    provider: "abacus",
    tier: "strong",
    configured: true,
  },
];

const turn = (reply: string, credits?: number): StreamChunk[] => [
  b.runStarted("r1"),
  ...b.text("r1-u", "user", "still cut off, fix the last row"),
  b.textStart("r1-a"),
  b.textDelta("r1-a", reply),
  b.textEnd("r1-a"),
  b.runFinished(
    "r1",
    "success",
    credits === undefined
      ? {}
      : { metadata: { abacus: { turnUsage: { credits } } } }
  ),
];

let chats = 0;
let current: Awaited<ReturnType<typeof renderRelay>> | undefined;
afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const mount = async (
  reply: string,
  {
    resumed = false,
    pinned = OPUS as string | null,
    defaultModel = ROUTER,
    catalog = CATALOG,
    credits,
  }: {
    credits?: number;
    resumed?: boolean;
    pinned?: string | null;
    defaultModel?: string;
    catalog?: ModelAvailability[];
  } = {}
) => {
  const continued: Array<[string, string | undefined]> = [];
  const steps: string[] = [];
  // A chat of its own: the offer's answers are kept per chat.
  const relay = new FakeRelay({ threadId: `t-${(chats += 1)}` });
  relay.emitAll(b.sessionReady());
  const os = implement(contract);
  current = await renderRelay(
    relay,
    "session",
    {
      model: {
        value: pinned,
        ...(pinned == null && { resolved: defaultModel }),
        label: "Claude Opus 5.5",
        onChange: () => {},
        groups: [],
      },
      onContinueInNewChat: async (model: string, prompt?: string) => {
        continued.push([model, prompt]);
      },
    },
    {},
    undefined,
    {
      account: {
        abacus: os.account.abacus.handler(() => BASIC),
        billingPlan: os.account.billingPlan.handler(() => BILLING),
      },
      models: { list: os.models.list.handler(() => catalog) },
      system: {
        funnelStep: os.system.funnelStep.handler(({ input }) => {
          if (input.step.startsWith("cost_note_"))
            steps.push(`${input.step} ${input.detail ?? ""}`.trim());
        }),
      },
      settings: {
        get: os.settings.get.handler(
          () => ({ defaultModel, apiKeys: {} }) as never
        ),
      },
    }
  );
  if (resumed) noteTopModelResume(relay.threadId);
  await act(async () => relay.emitAll(turn(reply, credits)));
  return { continued, steps };
};

const LINE = "Make your credits last: continue on RouteLLM in a new chat";
const CLEAN = "Fixed: the last row now fits on the page.";

const noLine = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(screen.queryByRole("button", { name: LINE })).toBeNull();
};

it("after the upgrade's clean result on Opus: continue on the plan's router in a new chat, or stay", async () => {
  const h = await mount(CLEAN, { resumed: true });
  const line = await screen.findByRole(
    "button",
    { name: LINE },
    { timeout: 5000 }
  );
  expect(
    screen.getByRole("button", { name: "Stay on Claude Opus 5.5" })
  ).toBeTruthy();
  fireEvent.click(line);
  await waitFor(() => expect(h.continued).toEqual([[ROUTER, undefined]]));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: LINE })).toBeNull()
  );
});

it("Stay keeps the chat on Opus and the line goes", async () => {
  const h = await mount(CLEAN, { resumed: true });
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Stay on Claude Opus 5.5" },
      { timeout: 5000 }
    )
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: LINE })).toBeNull()
  );
  expect(h.continued).toEqual([]);
});

it("a chat pinned to Opus on its first turn, with the router as the app's default, gets the line", async () => {
  await mount(CLEAN);
  expect(
    await screen.findByRole("button", { name: LINE }, { timeout: 5000 })
  ).toBeTruthy();
});

it("on Basic, whose plan model is RouteLLM - Open: the way back is a new chat on it", async () => {
  // Basic's catalog: RouteLLM - Open is the plan's model; no code router.
  const basic: ModelAvailability[] = [
    {
      id: "openllm/auto",
      label: "RouteLLM - Open",
      provider: "openllm",
      tier: "default",
      configured: true,
      recommended: true,
    },
    CATALOG[1]!,
  ];
  const h = await mount(CLEAN, {
    resumed: true,
    defaultModel: "openllm/auto",
    catalog: basic,
  });
  fireEvent.click(
    await screen.findByRole(
      "button",
      {
        name: "Make your credits last: continue on RouteLLM - Open in a new chat",
      },
      { timeout: 5000 }
    )
  );
  await waitFor(() =>
    expect(h.continued).toEqual([["openllm/auto", undefined]])
  );
});

it("someone whose default is Opus chose it: no line", async () => {
  await mount(CLEAN, { defaultModel: OPUS });
  await noLine();
});

it("a chat on the app's default, not pinned and not resumed: no line", async () => {
  await mount(CLEAN, { pinned: null, defaultModel: OPUS });
  await noLine();
});

it("a reply that declines: no line", async () => {
  await mount("I can't do that.", { resumed: true });
  await noLine();
});

// Basic grants 20,000 a month: 2% is 400 credits a reply.
const COST =
  "This chat on Claude Opus 5.5 uses about 650 credits per message. RouteLLM costs much less.";

it("a reply past the plan's costly share on Opus says what a message costs, even when Opus is the default", async () => {
  const h = await mount(CLEAN, {
    pinned: null,
    defaultModel: OPUS,
    credits: 650,
  });
  expect(
    await screen.findByText(COST, undefined, { timeout: 5000 })
  ).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: LINE }));
  await waitFor(() => expect(h.continued).toEqual([[ROUTER, undefined]]));
  // Counted once, with the model's group, then the switch.
  await waitFor(() =>
    expect(h.steps).toEqual(["cost_note_shown opus_gpt", "cost_note_switched"])
  );
});

it("Stay under the cost line is counted; the line without it counts nothing", async () => {
  const costly = await mount(CLEAN, {
    pinned: null,
    defaultModel: OPUS,
    credits: 650,
  });
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Stay on Claude Opus 5.5" },
      { timeout: 5000 }
    )
  );
  await waitFor(() =>
    expect(costly.steps).toEqual([
      "cost_note_shown opus_gpt",
      "cost_note_stayed",
    ])
  );
  await current?.cleanup();
  current = undefined;
  const plain = await mount(CLEAN, { resumed: true });
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Stay on Claude Opus 5.5" },
      { timeout: 5000 }
    )
  );
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: LINE })).toBeNull()
  );
  expect(plain.steps).toEqual([]);
});

it("a reply within the costly share: no line", async () => {
  await mount(CLEAN, { pinned: null, defaultModel: OPUS, credits: 120 });
  await noLine();
});

it("a costly reply on the router itself: no line, there is nothing cheaper", async () => {
  await mount(CLEAN, { pinned: ROUTER, credits: 650 });
  await noLine();
  expect(screen.queryByText(/credits per message/)).toBeNull();
});
