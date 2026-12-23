import {
  FREE_LIMIT_PREFIX,
  type BillingPlan,
} from "@abacus-ai/contract/billing-plan";
import { contract } from "@abacus-ai/contract/contract";
import type { PrefsRow } from "@abacus-ai/contract/contract/rows";
import type {
  SuccessPitchCard,
  SuccessPitchOffer,
} from "@abacus-ai/contract/success-pitch";
import { ORPCError } from "@orpc/client";
import { implement } from "@orpc/server";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterContextProvider } from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DbProvider } from "#renderer/data/db";
import { fixturePrefs } from "#renderer/data/fixture-db/rows";
import {
  closeUpgradeDialog,
  requestPlanDialog,
  upgradeDialogStore,
} from "#renderer/lib/upgrade-dialog";
import {
  createHarness,
  defaultSeed,
  renderApp,
} from "#renderer/test-support/app-harness";

import { deliverablesAfter } from "../../sessions/chat/deliverables";
import * as b from "../fixtures/builders";
import { FakeRelay } from "../fixtures/relay";
import { renderRelay } from "../testing";
import { ChatViewProvider, type ChatViewContextValue } from "./context";
import { shareOfferTarget } from "./share-offer";
import { NextStepPlanRow, SuccessPitchRow } from "./success-pitch";

const BILLING: BillingPlan = {
  current: {
    planName: "Free",
    creditsRemaining: 1800,
    creditsGranted: 2000,
    freeTierExpiresAt: null,
  },
  plans: [
    {
      plan: "basic",
      planName: "Basic",
      priceText: "$10/mo",
      firstMonthPriceCents: 700,
      priceCents: 1000,
      features: [],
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
      features: [
        "Top models including Model A, Model B, Model C, Model D and Model E",
      ],
      url: null,
    },
  ],
  topUpUrl: null,
  upgradeInMobileApp: false,
};

const ACCOUNT = {
  user_id: "u1",
  organization_id: "o1",
  name: null,
  email: null,
  picture: null,
  organization: null,
  org_user_count: null,
  plan: null,
  subscription_tier: "free",
  credits_granted: 2000,
  credits_used: 200,
};

const OFFER: SuccessPitchOffer = {
  id: "turn-1",
  sessionId: "thread-1",
  trigger: "deliverable",
  moment: "site",
  lead: "apps",
  at: 1,
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  closeUpgradeDialog();
});

const mount = async ({
  account = ACCOUNT as typeof ACCOUNT | null,
  billing = BILLING as BillingPlan | null,
  offer = OFFER as SuccessPitchOffer | null,
  card = undefined as SuccessPitchCard | undefined,
  keepCard = undefined as SuccessPitchCard | undefined,
  prefs = {} as Partial<PrefsRow>,
  threadId = "thread-1",
  active = false,
  readOnly = false,
  view = "card" as "card" | "next_step",
} = {}) => {
  const os = implement(contract);
  const seed = defaultSeed();
  const base = fixturePrefs();
  const opened: string[] = [];
  const harness = await createHarness("/", {
    seed: {
      ...seed,
      prefs: fixturePrefs({
        successPitch: {
          "o1:u1": { offer, appTurns: 1, chatTurns: 0, chatToldAt: null },
        },
        dismissals: {
          ...base.dismissals,
          ...(card != null ? { successPitchCards: { "o1:u1": card } } : {}),
          ...(keepCard != null
            ? { keepRunningCards: { "o1:u1": keepCard } }
            : {}),
        },
        ...prefs,
      }),
    },
    openExternal: (url) => opened.push(url),
    procedures: {
      account: {
        abacus: os.account.abacus.handler(() => account),
        billingPlan: os.account.billingPlan.handler(() => billing),
        payment: os.account.payment.handler(() => null),
      },
      models: {
        list: os.models.list.handler(() => [
          {
            id: "abacus/claude-opus-5-5",
            label: "Claude Opus 5.5",
            provider: "abacus",
            tier: "strong",
            configured: false,
            access: "locked",
          },
        ]),
      },
    },
  });
  const chat = {
    threadId,
    session: { threadId },
    composer: readOnly ? { readOnly: { reason: "routine" } } : {},
    slots: {},
  } as unknown as ChatViewContextValue;
  const queryClient = harness.router.options.context.queryClient;
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      <QueryClientProvider client={queryClient}>
        <RouterContextProvider router={harness.router}>
          <DbProvider value={harness.appDb}>
            <ChatViewProvider value={chat}>
              {view === "card" ? (
                <SuccessPitchRow messages={[]} active={active} />
              ) : (
                <NextStepPlanRow active={active} />
              )}
            </ChatViewProvider>
          </DbProvider>
        </RouterContextProvider>
      </QueryClientProvider>
    );
  });
  cleanup = async () => {
    rendered.unmount();
    await harness.cleanup();
  };
  const steps = () =>
    harness.calls
      .filter(([name]) => name === "system.funnelStep")
      .map(([, input]) => input as { step: string; detail?: string });
  const cards = () =>
    harness.appDb.collections.prefs.get("app")?.dismissals.successPitchCards;
  const keepCards = () =>
    harness.appDb.collections.prefs.get("app")?.dismissals.keepRunningCards;
  return { harness, steps, cards, keepCards, opened };
};

const card = (patch: Partial<SuccessPitchCard> = {}): SuccessPitchCard => ({
  shown: 0,
  lastShownAt: null,
  notNow: 0,
  shownOffer: null,
  answered: null,
  ...patch,
});

/** Lets every query settle, so a card that is coming has come. */
const settled = async () => {
  for (let index = 0; index < 5; index += 1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
};

describe("Free limit pitches", () => {
  const os = implement(contract);
  const procedures = {
    account: { billingPlan: os.account.billingPlan.handler(() => BILLING) },
  };
  const expectPitch = async (limit: string) => {
    await screen.findAllByText("Basic removes the limit.");
    const box = (await screen.findByText(limit)).closest(
      '[data-slot="free-limit"]'
    )!;
    expect(box.textContent).toContain("Basic removes the limit.");
    expect(box.textContent).toContain("$7 your first month, then $10/month");
    expect(box.querySelector('[data-slot="upgrade-pitch"] li')).toBeTruthy();
    expect(
      box.querySelector('button[data-action="upgrade"]')?.getAttribute("type")
    ).toBe("button");
  };

  it("shows the compact limit before the first Create press", async () => {
    const app = await renderApp("/routines/new", {
      procedures: {
        ...procedures,
        routines: {
          createLimited: os.routines.createLimited.handler(() => true),
        },
      },
    });
    cleanup = async () => {
      app.view.unmount();
      await app.cleanup();
    };
    const upgrade = await screen.findByRole(
      "button",
      { name: "Upgrade to Basic" },
      { timeout: 5000 }
    );
    expect(upgrade.closest('[data-slot="free-limit"]')).not.toBeNull();
    expect(upgrade.closest(".overflow-y-auto")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Create" }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it("leaves Create enabled when the opening check fails", async () => {
    const check = vi.fn(() => {
      throw new Error("offline");
    });
    const app = await renderApp("/routines/new", {
      procedures: {
        ...procedures,
        routines: { createLimited: os.routines.createLimited.handler(check) },
      },
    });
    cleanup = async () => {
      app.view.unmount();
      await app.cleanup();
    };
    const create = await screen.findByRole("button", { name: "Create" });
    await waitFor(() => expect(check).toHaveBeenCalled());
    expect((create as HTMLButtonElement).disabled).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Upgrade to Basic" })
    ).toBeNull();
  });

  it("skips the creation limit when editing an existing routine", async () => {
    const check = vi.fn(() => true);
    const app = await renderApp("/routines/morning-digest/edit", {
      procedures: {
        ...procedures,
        routines: { createLimited: os.routines.createLimited.handler(check) },
      },
    });
    cleanup = async () => {
      app.view.unmount();
      await app.cleanup();
    };
    const save = await screen.findByRole("button", { name: "Save" });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    expect(check).not.toHaveBeenCalled();
  });

  it("disables Create and keeps the compact upgrade action outside the scrolling fields", async () => {
    const app = await renderApp("/routines/new", { procedures });
    cleanup = async () => {
      app.view.unmount();
      await app.cleanup();
    };
    const insert = vi
      .spyOn(app.appDb.collections.routines, "insert")
      .mockImplementation(() => {
        throw new ORPCError("PRECONDITION_FAILED", {
          defined: true,
          status: 412,
          data: { reason: "plan-one-routine" },
        });
      });
    fireEvent.change(await screen.findByRole("textbox", { name: /^Name/ }), {
      target: { value: "Brief" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Instruction" }), {
      target: { value: "Summarize today" },
    });
    const create = screen.getByRole("button", {
      name: "Create",
    }) as HTMLButtonElement;
    fireEvent.click(create);
    const upgrade = await screen.findByRole("button", {
      name: "Upgrade to Basic",
    });
    const box = upgrade.closest('[data-slot="free-limit"]')!;
    expect(box.textContent).toContain(
      "You've reached the free plan's routine limit."
    );
    expect(box.textContent).toContain("Basic removes the limit.");
    expect(box.textContent).toContain("$7 your first month, then $10/month");
    expect(box.querySelector('[data-slot="upgrade-pitch"]')).toBeNull();
    expect(box.closest(".overflow-y-auto")).toBeNull();
    expect(upgrade.getAttribute("type")).toBe("button");
    expect(create.disabled).toBe(true);
    fireEvent.submit(create.form!);
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it.each(["session", "bot"] as const)(
    "shows both pitches in %s chat",
    async (skin) => {
      const relay = new FakeRelay();
      relay.emitAll([
        ...b.sessionReady(),
        b.runStarted("card"),
        b.textStart("calls"),
        ...b.toolCall("c1", "agent-tools_cronjob", "calls", {
          action: "create",
        }),
        b.toolResult("c1", { text: FREE_LIMIT_PREFIX.routines }),
        ...b.toolCall("write-site", "write", "calls", {
          file_path: "/repo/site.html",
        }),
        b.toolResult("write-site", { text: "Saved." }),
        ...b.toolCall("c2", "agent-tools_present_deliverable", "calls", {
          items: [{ path: "site.html" }],
        }),
        b.toolResult("c2", { text: FREE_LIMIT_PREFIX.sites }),
        b.textEnd("calls"),
        b.textStart("reply"),
        b.textDelta("reply", "Limit reached."),
        b.textEnd("reply"),
        b.runFinished("card"),
      ]);
      const rendered = await renderRelay(
        relay,
        skin,
        {},
        {},
        undefined,
        procedures
      );
      cleanup = rendered.cleanup;
      await expectPitch("You've reached the free plan's routine limit.");
      await expectPitch(
        "You've reached the free plan's limit for new sites this week."
      );
      const { messages } = rendered.runtime.session(relay.threadId).hostStore
        .state;
      expect(shareOfferTarget(messages)).toBeNull();
      expect(
        deliverablesAfter(messages, messages.length - 1, false)
      ).toBeNull();
    }
  );
});

describe("SuccessPitchRow", () => {
  it("shows the result, the price and the plan's whole pitch led by apps after a site", async () => {
    const h = await mount();
    const pitch = await screen.findByText("Your site is up and running.");
    const box = pitch.closest('[data-slot="success-pitch"]')!;
    expect(box.textContent).toContain(
      "Keep projects like this going with Basic."
    );
    expect(box.textContent).toContain("$7 your first month, then $10/month");
    expect(
      [...box.querySelectorAll('[data-slot="upgrade-pitch"] li')].map(
        (item) => item.textContent
      )
    ).toEqual([
      "Build and deploy powerful apps on the web, including mobile apps",
      "Top models: Model A, Model B, Model C, and Model D",
      "Image and video generation",
      "20,000 credits a month (10x the free plan)",
      "Personal agents in Abacus AI Agent on the web that run 24/7, even with your computer off: WhatsApp, Discord and Telegram auto-replies, all your routines, and everything your bot does",
      "100+ connectors: Gmail, Google Calendar, Slack, Drive, Notion and more",
    ]);
    expect(
      screen.getByRole("button", { name: "Upgrade to Basic" })
    ).toBeTruthy();
    await waitFor(() =>
      expect(h.steps()).toEqual([
        { step: "success_pitch_shown", detail: "deliverable" },
        { step: "upgrade_shown", detail: "success_pitch" },
      ])
    );
    await waitFor(() =>
      expect(h.cards()?.["o1:u1"]).toMatchObject({
        shown: 1,
        shownOffer: "turn-1",
        answered: null,
      })
    );
  });

  it("words each moment and leads the list with it", async () => {
    await mount({
      offer: {
        ...OFFER,
        trigger: "positive_reaction",
        moment: "reaction",
        lead: "agents",
      },
    });
    const pitch = await screen.findByText("Glad that worked for you.");
    expect(
      pitch
        .closest('[data-slot="success-pitch"]')!
        .querySelector('[data-slot="upgrade-pitch"] li')?.textContent
    ).toMatch(/^Personal agents/);
  });

  it("Upgrade opens checkout through the upgrade dialog, waiting for the plan", async () => {
    const h = await mount();
    fireEvent.click(
      await screen.findByRole("button", { name: "Upgrade to Basic" })
    );
    expect(upgradeDialogStore.state.request).toMatchObject({
      kind: "plan",
      checkout: true,
    });
    // Checkout opened in the browser, as the dialog's own Upgrade does.
    await waitFor(() => expect(h.opened).toHaveLength(1));
    await waitFor(() =>
      expect(h.cards()?.["o1:u1"]).toMatchObject({
        answered: "turn-1",
        notNow: 0,
      })
    );
    expect(h.steps().map((step) => step.step)).toContain(
      "success_pitch_upgrade"
    );
  });

  it("Not now hides it and counts toward the two that end it", async () => {
    const h = await mount();
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(h.cards()?.["o1:u1"]).toMatchObject({
        notNow: 1,
        answered: "turn-1",
      })
    );
    await waitFor(() =>
      expect(document.querySelector('[data-slot="success-pitch"]')).toBeNull()
    );
    expect(h.steps().map((step) => step.step)).toEqual([
      "success_pitch_shown",
      "upgrade_shown",
      "success_pitch_not_now",
    ]);
  });

  it("never in another chat, mid-turn, read-only, or once answered", async () => {
    for (const options of [
      { threadId: "thread-2" },
      { active: true },
      { readOnly: true },
      { card: card({ answered: "turn-1", shown: 1, lastShownAt: 0 }) },
    ]) {
      const h = await mount(options);
      await settled();
      expect(document.querySelector('[data-slot="success-pitch"]')).toBeNull();
      expect(h.steps()).toEqual([]);
      await cleanup?.();
      cleanup = undefined;
    }
  });

  it("never past the caps, but a card already shown stays until answered", async () => {
    for (const capped of [
      card({ shown: 3, lastShownAt: 0 }),
      card({ shown: 1, lastShownAt: Date.now() - 60_000 }),
      card({ shown: 2, notNow: 2, lastShownAt: 0 }),
    ]) {
      await mount({ card: capped });
      await settled();
      expect(document.querySelector('[data-slot="success-pitch"]')).toBeNull();
      await cleanup?.();
      cleanup = undefined;
    }
    await mount({
      card: card({
        shown: 1,
        lastShownAt: Date.now() - 60_000,
        shownOffer: "turn-1",
      }),
    });
    expect(
      await screen.findByText("Your site is up and running.")
    ).toBeTruthy();
  });

  it("never for a paid plan, past half the free credits, without the plan, or over another card", async () => {
    for (const options of [
      { account: { ...ACCOUNT, subscription_tier: "basic" } },
      { account: { ...ACCOUNT, credits_used: 1000 } },
      { billing: null },
      {
        prefs: {
          creditThresholds: {
            "o1:u1": {
              reached: 50 as const,
              at: 1,
              used: 1000,
              granted: 2000,
              perTask: null,
              kind: null,
              told: null,
            },
          },
        },
      },
    ]) {
      await mount(options);
      await settled();
      expect(document.querySelector('[data-slot="success-pitch"]')).toBeNull();
      await cleanup?.();
      cleanup = undefined;
    }
    requestPlanDialog("model_locked");
    await mount();
    await settled();
    expect(document.querySelector('[data-slot="success-pitch"]')).toBeNull();
  });
});

const BIG: SuccessPitchOffer = {
  id: "turn-4",
  sessionId: "review-prs",
  trigger: "big_task",
  moment: "big_task",
  lead: "apps",
  at: 1,
  detail: "15",
};

const KEEP: SuccessPitchOffer = {
  id: "turn-2",
  sessionId: "thread-1",
  trigger: "keep_running",
  moment: "server",
  lead: "agents",
  at: 1,
  name: "btc-bot",
};

describe("SuccessPitchRow: a big build", () => {
  it("names the chat's task and the plan's top model, with the whole pitch led by apps", async () => {
    const h = await mount({ offer: BIG, threadId: "review-prs" });
    const title = await screen.findByText(
      "“Review my pull requests” is a big build"
    );
    const box = title.closest('[data-slot="big-task"]')!;
    await waitFor(() =>
      expect(box.textContent).toContain(
        "Finish it on Basic: Claude Opus 5.5 for the hard parts, credits for a build this size, and a live link when it's done."
      )
    );
    expect(box.textContent).toContain("$7 your first month, then $10/month");
    expect(
      box.querySelector('[data-slot="upgrade-pitch"] li')?.textContent
    ).toMatch(/^Build and deploy/);
    await waitFor(() =>
      expect(h.steps()).toEqual([
        { step: "big_task_shown", detail: "15" },
        { step: "upgrade_shown", detail: "big_task" },
      ])
    );
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Basic" }));
    expect(upgradeDialogStore.state.request).toMatchObject({
      kind: "plan",
      src: "big_task",
    });
    await waitFor(() =>
      expect(h.steps().map((step) => step.step)).toContain("big_task_upgrade")
    );
  });

  it("shares the success pitch's caps", async () => {
    const h = await mount({
      offer: BIG,
      threadId: "review-prs",
      card: card({ shown: 3, lastShownAt: 0 }),
    });
    await settled();
    expect(document.querySelector('[data-slot="big-task"]')).toBeNull();
    expect(h.steps()).toEqual([]);
  });
});

describe("SuccessPitchRow: keep it running", () => {
  it("says where it runs now and the personal agent that keeps it on, on its own budget", async () => {
    // The success pitch's caps are spent; this card's are not.
    const h = await mount({
      offer: KEEP,
      card: card({ shown: 3, lastShownAt: 0, notNow: 2 }),
    });
    const title = await screen.findByText("Keep “btc-bot” running 24/7");
    const box = title.closest('[data-slot="keep-running"]')!;
    expect(box.textContent).toContain(
      "Right now it runs only while this computer is on and the app is open. On Basic, a personal agent in Abacus AI Agent on the web runs it with your computer off."
    );
    expect(
      box.querySelector('[data-slot="upgrade-pitch"] li')?.textContent
    ).toMatch(/^Personal agents/);
    await waitFor(() =>
      expect(h.keepCards()?.["o1:u1"]).toMatchObject({
        shown: 1,
        shownOffer: "turn-2",
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(h.keepCards()?.["o1:u1"]).toMatchObject({
        notNow: 1,
        answered: "turn-2",
      })
    );
    expect(h.steps()).toEqual([
      { step: "keep_running_shown", detail: "server" },
      { step: "upgrade_shown", detail: "keep_running" },
      { step: "keep_running_not_now", detail: "server" },
    ]);
    // The success pitch's record is untouched.
    expect(h.cards()?.["o1:u1"]).toMatchObject({ shown: 3, notNow: 2 });
  });

  it("names a routine, and upgrades from its own source", async () => {
    await mount({ offer: { ...KEEP, moment: "routine", name: "BTC news" } });
    expect(
      await screen.findByText("Keep “BTC news” running 24/7")
    ).toBeTruthy();
    fireEvent.click(
      await screen.findByRole("button", { name: "Upgrade to Basic" })
    );
    expect(upgradeDialogStore.state.request).toMatchObject({
      src: "keep_running",
    });
  });

  it("one a day, three ever, none after two Not nows", async () => {
    for (const spent of [
      card({ shown: 1, lastShownAt: Date.now() - 60_000 }),
      card({ shown: 3, lastShownAt: 0 }),
      card({ shown: 2, lastShownAt: 0, notNow: 2 }),
    ]) {
      const h = await mount({ offer: KEEP, keepCard: spent });
      await settled();
      expect(document.querySelector('[data-slot="keep-running"]')).toBeNull();
      expect(h.steps()).toEqual([]);
      await cleanup?.();
      cleanup = undefined;
    }
  });
});

const PLAN_ASK: SuccessPitchOffer = {
  id: "turn-3",
  sessionId: "thread-1",
  trigger: "plan_ask",
  moment: "plan_ask",
  lead: null,
  at: 1,
};

/** The incident's account: 36 of its 2,000 free credits left. */
const NEARLY_OUT = { ...ACCOUNT, credits_used: 1964 };

describe("SuccessPitchRow: a plan ask", () => {
  it("near the end of the free grant, shows the plan's card: title, price, the whole list and Upgrade from its own source", async () => {
    const h = await mount({ offer: PLAN_ASK, account: NEARLY_OUT });
    const title = await screen.findByText("Keep going with Basic");
    const box = title.closest('[data-slot="plan-ask"]')!;
    expect(box.textContent).toContain(
      "Fresh credits every month, plus everything below."
    );
    expect(box.textContent).toContain("$7 your first month, then $10/month");
    expect(box.querySelector('[data-slot="upgrade-pitch"]')).not.toBeNull();
    expect(box.textContent).not.toMatch(/renew|reset/i);
    await waitFor(() =>
      expect(h.steps()).toEqual([
        { step: "success_pitch_shown", detail: "plan_ask" },
        { step: "upgrade_shown", detail: "plan_ask" },
      ])
    );
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Basic" }));
    expect(upgradeDialogStore.state.request).toMatchObject({
      kind: "plan",
      checkout: true,
      src: "plan_ask",
    });
    await waitFor(() =>
      expect(h.steps().map((step) => step.step)).toContain(
        "success_pitch_upgrade"
      )
    );
  });

  it("never for a paid plan, over a credit milestone card owed, or past the pitch's caps", async () => {
    for (const options of [
      { account: { ...NEARLY_OUT, subscription_tier: "basic" } },
      {
        prefs: {
          creditThresholds: {
            "o1:u1": {
              reached: 95 as const,
              at: 1,
              used: 1964,
              granted: 2000,
              perTask: null,
              kind: null,
              told: null,
            },
          },
        },
      },
      { card: card({ shown: 3, lastShownAt: 0 }) },
    ]) {
      await mount({ offer: PLAN_ASK, account: NEARLY_OUT, ...options });
      await settled();
      expect(document.querySelector('[data-slot="plan-ask"]')).toBeNull();
      await cleanup?.();
      cleanup = undefined;
    }
  });
});

describe("NextStepPlanRow: the plan in the next step's card", () => {
  const NEXT: SuccessPitchOffer = { ...OFFER, place: "next_step" };

  it("names the plan and its price, and is counted shown as the next step's row", async () => {
    const h = await mount({ offer: NEXT, view: "next_step" });
    const row = await screen.findByRole("button", {
      name: /Do more with Basic/,
    });
    expect(row.getAttribute("data-task")).toBe("plan");
    expect(row.textContent).toContain("$7 your first month, then $10/month");
    await waitFor(() =>
      expect(h.steps()).toEqual([
        { step: "success_pitch_shown", detail: "next_step" },
        { step: "upgrade_shown", detail: "success_pitch" },
      ])
    );
    await waitFor(() =>
      expect(h.cards()?.["o1:u1"]).toMatchObject({
        shown: 1,
        shownOffer: "turn-1",
      })
    );
  });

  it("a tap opens the upgrade dialog with the plan's whole pitch, not checkout", async () => {
    const h = await mount({ offer: NEXT, view: "next_step" });
    fireEvent.click(
      await screen.findByRole("button", { name: /Do more with Basic/ })
    );
    expect(upgradeDialogStore.state.request).toMatchObject({
      kind: "plan",
      src: "success_pitch",
    });
    expect(upgradeDialogStore.state.request?.checkout).toBeUndefined();
    await waitFor(() =>
      expect(h.cards()?.["o1:u1"]).toMatchObject({ answered: "turn-1" })
    );
    expect(h.opened).toHaveLength(0);
    expect(h.steps()).toContainEqual({
      step: "success_pitch_upgrade",
      detail: "next_step",
    });
  });

  it("the card under the reply leaves it to the next step, and the row leaves a card's offer alone", async () => {
    const card1 = await mount({ offer: NEXT });
    await settled();
    expect(document.querySelector('[data-slot="success-pitch"]')).toBeNull();
    expect(card1.steps()).toEqual([]);
    await cleanup?.();
    cleanup = undefined;
    const row = await mount({ view: "next_step" });
    await settled();
    expect(document.querySelector('[data-task="plan"]')).toBeNull();
    expect(row.steps()).toEqual([]);
  });

  it("shares the success pitch's caps and gates", async () => {
    for (const options of [
      { card: card({ shown: 3, lastShownAt: 1 }) },
      { card: card({ answered: "turn-1" }) },
      { account: { ...ACCOUNT, subscription_tier: "basic" } },
      { account: { ...ACCOUNT, credits_used: 1500 } },
      { active: true },
      { readOnly: true },
    ]) {
      const h = await mount({ offer: NEXT, view: "next_step", ...options });
      await settled();
      expect(document.querySelector('[data-task="plan"]')).toBeNull();
      expect(h.steps()).toEqual([]);
      await cleanup?.();
      cleanup = undefined;
    }
  });
});
