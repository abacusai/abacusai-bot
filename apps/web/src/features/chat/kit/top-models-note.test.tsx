import type { BillingPlan } from "@abacus-ai/contract/billing-plan";
import { contract } from "@abacus-ai/contract/contract";
import type { ModelAvailability } from "@abacus-ai/contract/models";
import { implement } from "@orpc/server";
import type { StreamChunk } from "@tanstack/ai";
import { act, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import {
  noteOwnModelResume,
  ownModelResumeStore,
} from "#renderer/lib/upgrade-dialog";

import * as b from "../fixtures/builders";
import { FakeRelay } from "../fixtures/relay";
import { renderRelay } from "../testing";

const ROUTER = "abacus/route-llm-open";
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
    label: "RouteLLM - Open",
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

const turn = (run: string): StreamChunk[] => [
  b.runStarted(run),
  ...b.text(`${run}-u`, "user", "still cut off, fix the last row"),
  b.textStart(`${run}-a`),
  b.textDelta(`${run}-a`, "Fixed: the last row now fits on the page."),
  b.textEnd(`${run}-a`),
  b.runFinished(run, "success", {}),
];

let chats = 0;
let current: Awaited<ReturnType<typeof renderRelay>> | undefined;
afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

const mount = async (model: string) => {
  // A chat of its own: the line is kept per chat.
  const relay = new FakeRelay({ threadId: `note-${(chats += 1)}` });
  relay.emitAll(b.sessionReady());
  const os = implement(contract);
  current = await renderRelay(
    relay,
    "session",
    {
      model: {
        value: null,
        resolved: model,
        label: "RouteLLM - Open",
        onChange: () => {},
        groups: [],
      },
    },
    {},
    undefined,
    {
      account: {
        abacus: os.account.abacus.handler(() => BASIC),
        billingPlan: os.account.billingPlan.handler(() => BILLING),
      },
      models: { list: os.models.list.handler(() => CATALOG) },
    }
  );
  return relay;
};

const LINE = "Switch to Opus, Astra or Neon by choosing it in the model picker";

const noLine = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  expect(screen.queryByText(LINE)).toBeNull();
};

it("the reply to the message a new plan sent again, on the chat's own model, ends with the line", async () => {
  const relay = await mount(ROUTER);
  noteOwnModelResume(relay.threadId);
  await act(async () => relay.emitAll(turn("r1")));
  const line = await screen.findByText(LINE, undefined, { timeout: 5000 });
  // The last row of the transcript: only the scroller's hidden spacer follows.
  expect(
    line.nextElementSibling?.hasAttribute("data-message-scroller-spacer")
  ).toBe(true);
  // One turn only: the next message sent takes the line away, and the chat
  // forgets it, so nothing brings it back under a later reply.
  await act(async () => relay.emitAll([b.runStarted("r2")]));
  expect(screen.queryByText(LINE)).toBeNull();
  await act(async () => relay.emitAll(turn("r2").slice(1)));
  await noLine();
  expect(ownModelResumeStore.state[relay.threadId]).toBeUndefined();
});

it("a chat the upgrade did not send again gets no line", async () => {
  const relay = await mount(ROUTER);
  await act(async () => relay.emitAll(turn("r1")));
  await noLine();
});

it("a reply that was already there when the plan landed gets no line", async () => {
  const relay = await mount(ROUTER);
  await act(async () => relay.emitAll(turn("r1")));
  noteOwnModelResume(relay.threadId);
  await noLine();
});

it("a chat already on a top model gets no line", async () => {
  const relay = await mount(OPUS);
  noteOwnModelResume(relay.threadId);
  await act(async () => relay.emitAll(turn("r1")));
  await noLine();
});
