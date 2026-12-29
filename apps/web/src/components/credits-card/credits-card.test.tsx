import type { BillingPlan } from "@abacus-ai/contract/billing-plan";
import { contract } from "@abacus-ai/contract/contract";
import type { PrefsRow, SessionRow } from "@abacus-ai/contract/contract/rows";
import type {
  CreditThreshold,
  CreditThresholdMark,
} from "@abacus-ai/contract/credit-thresholds";
import type { ModelAvailability } from "@abacus-ai/contract/models";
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
import { fixturePrefs, fixtureSessions } from "#renderer/data/fixture-db/rows";
import {
  closeUpgradeDialog,
  requestUpgradeDialog,
  type UpgradeDialogRequest,
} from "#renderer/lib/upgrade-dialog";
import { createHarness, defaultSeed } from "#renderer/test-support/app-harness";

import { renderWithDb } from "../../features/chat/testing";
import { UpgradeDialogHost } from "../../features/upgrade-dialog";
import { DeliverablesCard } from "../file-preview";
import { CreditsCard, missingFreeSources } from "./index";
import { CutOffCard } from "./model-unavailable";
import { CreditThresholdCard, CreditThresholdHost } from "./threshold";

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
});

it("offers the next two missing sources in the pool's spending order", () => {
  expect(missingFreeSources({})).toEqual(["gemini", "openrouter"]);
  expect(missingFreeSources({ gemini: true, openrouter: true })).toEqual([
    "mistral",
    "nvidia",
  ]);
  expect(
    missingFreeSources({
      gemini: true,
      openrouter: true,
      mistral: true,
      nvidia: true,
    })
  ).toEqual(["cerebras", "groq"]);
});

it("connects OpenRouter and replays a dead turn once after the refreshed catalog", async () => {
  const onResume = vi.fn(async () => {});
  const configured = { gemini: true };
  const connectFreeSource = vi.fn(async () => {
    Object.assign(configured, { openrouter: true });
    return true;
  });
  const rendered = await renderWithDb(
    <CreditsCard
      tier="free"
      host={{
        openExternal: async () => {},
        openUpgrade: async () => {},
        configuredFreeSources: async () => configured,
        connectFreeSource,
      }}
      onResume={onResume}
    />
  );
  cleanup = rendered.cleanup;
  await waitFor(() =>
    expect(document.querySelector('[data-source="openrouter"]')).toBeTruthy()
  );
  fireEvent.click(
    document.querySelector<HTMLButtonElement>(
      '[data-source="openrouter"] button'
    )!
  );
  await waitFor(() => expect(onResume).toHaveBeenCalledOnce());
  expect(connectFreeSource).toHaveBeenCalledExactlyOnceWith("openrouter");
});

it("waits for OpenRouter on its row with Cancel; the card's other actions stay usable", async () => {
  let answer: (connected: boolean) => void = () => {};
  const connectFreeSource = vi.fn(
    () =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
      })
  );
  const cancelFreeSource = vi.fn();
  const onResume = vi.fn(async () => {});
  const rendered = await renderWithDb(
    <CreditsCard
      tier="free"
      host={{
        openExternal: async () => {},
        openUpgrade: async () => {},
        configuredFreeSources: async () => ({}),
        connectFreeSource,
        cancelFreeSource,
      }}
      onResume={onResume}
    />
  );
  cleanup = rendered.cleanup;
  const row = () =>
    document.querySelector<HTMLElement>('[data-source="openrouter"]')!;
  await waitFor(() => expect(row()).toBeTruthy());
  fireEvent.click(row().querySelector("button")!);
  await waitFor(() =>
    expect(row().querySelector('[role="status"]')?.textContent).toBe(
      "Waiting for sign-in…"
    )
  );
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    '[data-slot="credits-card"] [data-source]:not([data-source="openrouter"]) button'
  ))
    expect(button.disabled).toBe(false);

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(cancelFreeSource).toHaveBeenCalledWith("openrouter");
  expect(row().querySelector('[role="status"]')).toBeNull();
  answer(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onResume).not.toHaveBeenCalled();
});

it("a paid plan the server does not name (an older server) keeps its Top up, on the top-up link", async () => {
  const openExternal = vi.fn(async () => {});
  const openUpgrade = vi.fn(async () => {});
  const openTopUp = vi.fn(async () => {});
  const rendered = await renderWithDb(
    <CreditsCard
      tier="basic"
      host={{
        openExternal,
        openUpgrade,
        openTopUp,
        canTopUpCredits: async () => true,
      }}
    />
  );
  cleanup = rendered.cleanup;
  expect(document.querySelector("[data-source]")).toBeNull();
  fireEvent.click(await screen.findByRole("button"));
  expect(openTopUp).toHaveBeenCalledOnce();
  expect(openUpgrade).not.toHaveBeenCalled();
  expect(openExternal).not.toHaveBeenCalled();
});

it.each([false, undefined])(
  "does not infer a paid top-up offer without billing eligibility (%s)",
  async (eligible) => {
    const rendered = await renderWithDb(
      <CreditsCard
        tier="paid"
        host={{
          openExternal: async () => {},
          openUpgrade: async () => {},
          ...(eligible === undefined
            ? {}
            : { canTopUpCredits: async () => eligible }),
        }}
      />
    );
    cleanup = rendered.cleanup;
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Top up" })).toBeNull()
    );
  }
);

it("offers upgrade for an exhausted free account while retaining free sources", async () => {
  const openUpgrade = vi.fn(async () => {});
  const rendered = await renderWithDb(
    <CreditsCard
      tier="free"
      host={{
        openExternal: async () => {},
        openUpgrade,
        configuredFreeSources: async () => ({}),
      }}
    />
  );
  cleanup = rendered.cleanup;
  fireEvent.click(screen.getByRole("button", { name: "Upgrade" }));
  expect(openUpgrade).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(document.querySelector('[data-source="gemini"]')).toBeTruthy()
  );
});

it("does not infer an upgrade offer for an unknown account", async () => {
  const rendered = await renderWithDb(
    <CreditsCard
      tier="unknown"
      host={{ openExternal: async () => {}, openUpgrade: async () => {} }}
    />
  );
  cleanup = rendered.cleanup;
  expect(screen.queryByRole("button", { name: "Upgrade" })).toBeNull();
});

it("lists what the cut-off turn already handed over, each one openable", async () => {
  const onOpen = vi.fn();
  const rendered = await renderWithDb(
    <CreditsCard
      tier="free"
      host={{ openExternal: async () => {}, openUpgrade: async () => {} }}
      ready={
        <DeliverablesCard
          items={[
            { path: "/w/site/index.html", label: "Landing page", isUrl: false },
            { path: "http://localhost:5173", isUrl: true },
          ]}
          onOpen={onOpen}
          onOpenUrl={() => {}}
        />
      }
    />
  );
  cleanup = rendered.cleanup;
  const ready = document.querySelector('[data-slot="credits-ready"]')!;
  expect(ready.textContent).toContain("What's ready");
  fireEvent.click(screen.getByText("Landing page"));
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({ path: "/w/site/index.html" })
  );
  expect(screen.getByText("http://localhost:5173")).toBeTruthy();
});

it("has no ready section when nothing was handed over", async () => {
  const rendered = await renderWithDb(
    <CreditsCard
      tier="free"
      host={{ openExternal: async () => {}, openUpgrade: async () => {} }}
    />
  );
  cleanup = rendered.cleanup;
  expect(document.querySelector('[data-slot="credits-ready"]')).toBeNull();
  expect(screen.queryByText("What's ready")).toBeNull();
});

describe("the plan's credit milestone card", () => {
  const BILLING: BillingPlan = {
    current: {
      planName: "Free",
      creditsRemaining: 1000,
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
          "Unlimited chatting with the bot (20,000 credits a month)",
          "Top models including Model A, Model B, Model C, Model D and Model E",
          "Build and deploy powerful apps on the web, including mobile apps: 3 projects a month",
        ],
        url: null,
      },
    ],
    topUpUrl: null,
    upgradeInMobileApp: false,
  };
  const card = (
    threshold: CreditThreshold,
    used: number,
    extra: Partial<Parameters<typeof CreditThresholdCard>[0]> = {}
  ) => (
    <CreditThresholdCard
      threshold={threshold}
      used={used}
      total={2000}
      estimate={null}
      billing={BILLING}
      onUpgrade={() => {}}
      onContinue={() => {}}
      {...extra}
    />
  );

  it("at half: the balance, today's estimate, the meter, the plan's gains and its first-month price", async () => {
    const rendered = await renderWithDb(
      card(50, 1000, { estimate: { count: 12, kind: "builds" } })
    );
    cleanup = rendered.cleanup;
    const dialog = await screen.findByRole("dialog");
    expect(
      screen.getByRole("heading", {
        name: "You've used half your free credits",
      })
    ).toBeTruthy();
    expect(dialog.textContent).toContain(
      "You have 1,000 of 2,000 left. That's about 12 more builds like today's."
    );
    const meter = screen.getByRole("meter");
    expect(meter.getAttribute("aria-valuenow")).toBe("1000");
    expect(meter.getAttribute("aria-label")).toBe(
      "1,000 of 2,000 free credits used"
    );
    expect(
      [
        ...document.querySelectorAll(
          '[data-slot="credit-threshold-benefits"] li'
        ),
      ].map((item) => item.textContent)
    ).toEqual([
      "20,000 credits a month (10x the free plan)",
      "Top models: Model A, Model B, Model C, and Model D",
      "Image and video generation",
      "Personal agents in Abacus AI Agent on the web that run 24/7, even with your computer off: WhatsApp, Discord and Telegram auto-replies, all your routines, and everything your bot does",
      "100+ connectors: Gmail, Google Calendar, Slack, Drive, Notion and more",
      "Build and deploy powerful apps on the web, including mobile apps: 3 projects a month",
    ]);
    expect(
      screen.getByRole("button", { name: "Upgrade · $7 first month" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue free" })).toBeTruthy();
  });

  it("at four fifths: what is left and the urge, with no estimate it cannot make", async () => {
    const rendered = await renderWithDb(card(80, 1640));
    cleanup = rendered.cleanup;
    const dialog = await screen.findByRole("dialog");
    expect(
      screen.getByRole("heading", { name: "Only 360 free credits left" })
    ).toBeTruthy();
    expect(dialog.textContent).toContain(
      "Upgrade now so your work doesn't stop halfway."
    );
    expect(dialog.textContent).not.toContain("Enough for about");
  });

  it("stays until a button is picked; Esc is Continue free", async () => {
    const onContinue = vi.fn();
    const rendered = await renderWithDb(card(50, 1000, { onContinue }));
    cleanup = rendered.cleanup;
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(onContinue).toHaveBeenCalledOnce());
  });

  const ACCOUNT = {
    user_id: "u1",
    organization_id: "o1",
    name: null,
    email: null,
    picture: null,
    organization: null,
    org_user_count: null,
    plan: null,
    subscription_tier: "free" as string | null,
    credits_granted: 2000,
    credits_used: 1000,
  };
  const MARK: CreditThresholdMark = {
    reached: 50,
    at: 1,
    used: 1000,
    granted: 2000,
    perTask: 100,
    kind: "messages",
    told: null,
  };
  const host = async ({
    account = ACCOUNT as typeof ACCOUNT | null,
    prefs = {} as Partial<PrefsRow>,
    busy = false,
    mark = MARK,
    sessions = [] as Array<Partial<SessionRow>>,
    billing = BILLING as BillingPlan,
    models = [] as ModelAvailability[],
    continueInNewChat = vi.fn(async () => undefined) as (
      row: SessionRow,
      model: string
    ) => Promise<void>,
  } = {}) => {
    const os = implement(contract);
    const seed = defaultSeed();
    const defaults: string[] = [];
    const harness = await createHarness("/", {
      models,
      seed: {
        ...seed,
        sessions: busy
          ? seed.sessions
          : sessions.map((extra): SessionRow => ({
              ...fixtureSessions()[0]!,
              turn: null,
              routineId: null,
              editorFor: null,
              botOwned: false,
              ...extra,
            })),
        prefs: fixturePrefs({
          creditThresholds: { "o1:u1": mark },
          ...prefs,
        }),
      },
      procedures: {
        account: {
          abacus: os.account.abacus.handler(() => account),
          billingPlan: os.account.billingPlan.handler(() => billing),
        },
        settings: {
          setDefaultModel: os.settings.setDefaultModel.handler(({ input }) => {
            defaults.push(input.modelId);
            return { defaultModel: input.modelId, apiKeys: {} } as never;
          }),
        },
      },
    });
    const queryClient = harness.router.options.context.queryClient;
    const view = (
      <QueryClientProvider client={queryClient}>
        <RouterContextProvider router={harness.router}>
          <DbProvider value={harness.appDb}>
            <CreditThresholdHost continueInNewChat={continueInNewChat} />
          </DbProvider>
        </RouterContextProvider>
      </QueryClientProvider>
    );
    let rendered!: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(view);
    });
    cleanup = async () => {
      rendered.unmount();
      await harness.cleanup();
    };
    const steps = () =>
      harness.calls
        .filter(([name]) => name === "system.funnelStep")
        .map(([, input]) => (input as { step: string }).step);
    const cards = () =>
      harness.appDb.collections.prefs.get("app")?.dismissals
        .creditThresholdCards;
    return { harness, steps, cards, defaults };
  };

  it("shows once for a free account between turns, and Continue free keeps it away", async () => {
    const h = await host();
    await screen.findByRole("heading", {
      name: "You've used half your free credits",
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "That's about 10 more bot messages like today's."
    );
    await waitFor(() =>
      expect(h.steps()).toEqual(["credit_card_50_shown", "upgrade_shown"])
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue free" }));
    await waitFor(() =>
      expect(h.cards()).toEqual({ "o1:u1": { shown: 50, answered: 50 } })
    );
    expect(h.steps()).toEqual([
      "credit_card_50_shown",
      "upgrade_shown",
      "credit_card_50_continue",
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("at four fifths, names the chat the user worked in last, never a routine run", async () => {
    await host({
      account: { ...ACCOUNT, credits_used: 1640 },
      mark: { ...MARK, reached: 80, used: 1640 },
      sessions: [
        {
          id: "s1",
          label: "Bakery website",
          updatedAt: "2026-11-01T10:00:00Z",
        },
        { id: "s2", label: "Old notes", updatedAt: "2026-10-20T10:00:00Z" },
        {
          id: "s3",
          label: "Daily digest",
          routineId: "r1",
          updatedAt: "2026-11-02T10:00:00Z",
        },
      ],
    });
    await screen.findByRole("heading", { name: "Only 360 free credits left" });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Enough for about 3 more bot messages. Upgrade now so “Bakery website” doesn't stop halfway."
    );
  });

  // A free account's catalog: the plan's top model locked behind the upgrade.
  const LOCKED_CATALOG: ModelAvailability[] = [
    {
      id: "abacus/claude-opus-5-5",
      label: "Claude Opus 5.5",
      provider: "abacus",
      tier: "strong",
      configured: false,
      access: "locked",
    },
  ];

  it("free at four fifths, with a top model known: the chat by name and the model the upgrade finishes it on", async () => {
    await host({
      account: { ...ACCOUNT, credits_used: 1640 },
      mark: { ...MARK, reached: 80, used: 1640 },
      models: LOCKED_CATALOG,
      sessions: [
        {
          id: "s1",
          label: "Bakery website",
          updatedAt: "2026-11-01T10:00:00Z",
        },
      ],
    });
    await screen.findByRole("heading", { name: "Only 360 free credits left" });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Upgrade now so “Bakery website” doesn't stop halfway, and finish it on Claude Opus 5.5."
    );
  });

  it("at 95, the last card before the wall: the 80% card answered, with what is left, the tasks it pays for and the chat by name", async () => {
    const h = await host({
      account: { ...ACCOUNT, credits_used: 1920 },
      mark: { ...MARK, reached: 95, used: 1920, perTask: 40 },
      models: LOCKED_CATALOG,
      prefs: {
        dismissals: {
          ...fixturePrefs().dismissals,
          creditThresholdCards: { "o1:u1": { shown: 80, answered: 80 } },
        },
      },
      sessions: [
        {
          id: "s1",
          label: "Bakery website",
          updatedAt: "2026-11-01T10:00:00Z",
        },
      ],
    });
    await screen.findByRole("heading", {
      name: "Almost out: 80 free credits left",
    });
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("data-threshold")).toBe("95");
    expect(dialog.textContent).toContain(
      "Enough for about 2 more bot messages. When they run out, “Bakery website” stops mid-task. Upgrade now to keep going, and finish it on Claude Opus 5.5."
    );
    expect(dialog.textContent).toContain("Image and video generation");
    await waitFor(() =>
      expect(h.steps()).toEqual(["credit_card_95_shown", "upgrade_shown"])
    );
    expect(
      screen.getByRole("button", { name: "Upgrade · $7 first month" })
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue free" }));
    await waitFor(() =>
      expect(h.cards()).toEqual({ "o1:u1": { shown: 95, answered: 95 } })
    );
    expect(h.steps()).toEqual([
      "credit_card_95_shown",
      "upgrade_shown",
      "credit_card_95_continue",
    ]);
  });

  it("a dismissed threshold stays dismissed; the next one still shows", async () => {
    const answered = {
      dismissals: {
        ...fixturePrefs().dismissals,
        creditThresholdCards: { "o1:u1": { shown: 50, answered: 50 } },
      },
    } as Partial<PrefsRow>;
    await host({ prefs: answered });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    await cleanup?.();
    cleanup = undefined;
    await host({
      account: { ...ACCOUNT, credits_used: 1640 },
      prefs: {
        ...answered,
        creditThresholds: { "o1:u1": { ...MARK, reached: 80, used: 1640 } },
      },
    });
    expect(
      await screen.findByRole("heading", { name: "Only 360 free credits left" })
    ).toBeTruthy();
  });

  // A paid plan: this month's credits, its own way on, and Keep going.
  const PAID_ACCOUNT = {
    ...ACCOUNT,
    subscription_tier: "pro",
    credits_granted: 20_000,
    credits_used: 16_400,
    plan_credits: 20_000,
  };
  const PAID_MARK = {
    ...MARK,
    plan: "paid" as const,
    reached: 80 as const,
    used: 16_400,
    granted: 20_000,
    perTask: null,
  };
  const MAX = {
    plan: "max",
    planName: "Max",
    priceText: "$40/mo",
    priceCents: 4000,
    features: ["Top models including Model A, Model B, Model C, Model D"],
  };
  const PAID_BILLING: BillingPlan = {
    current: {
      plan: "pro",
      planName: "Pro",
      creditsRemaining: 3600,
      creditsGranted: 20_000,
      freeTierExpiresAt: null,
    },
    plans: [
      { ...MAX, creditsPerMonth: 100_000, current: false },
      {
        plan: "pro",
        planName: "Pro",
        priceText: "$20/mo",
        priceCents: 2000,
        features: [],
        creditsPerMonth: 20_000,
        current: true,
      },
    ],
    upgrades: [{ ...MAX, url: "https://example.com/max" }],
    topUpUrl: "https://example.com/top-up",
    upgradeInMobileApp: false,
  };

  it("a paid plan at four fifths: this month's credits, Top up, the next plan and Keep going", async () => {
    const h = await host({
      account: PAID_ACCOUNT,
      mark: PAID_MARK,
      billing: PAID_BILLING,
    });
    await screen.findByRole("heading", {
      name: "Only 3,600 credits left this month",
    });
    const text = screen.getByRole("dialog").textContent;
    expect(text).toContain(
      "Top up or move to Max so your work doesn't stop halfway."
    );
    expect(text).not.toContain("free");
    expect(screen.getByRole("button", { name: "Top up" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upgrade to Max" })).toBeTruthy();
    expect(screen.getByRole("meter").getAttribute("aria-label")).toBe(
      "16,400 of 20,000 credits used this month"
    );
    await waitFor(() =>
      expect(h.steps()).toEqual(["credit_card_paid_80_shown"])
    );
    fireEvent.click(screen.getByRole("button", { name: "Keep going" }));
    await waitFor(() =>
      expect(h.steps()).toContain("credit_card_paid_80_continue")
    );
  });

  it("Basic: the next plan alone, pitched in full as the free plan's upgrade is, and no top-up", async () => {
    await host({
      account: { ...PAID_ACCOUNT, subscription_tier: "basic" },
      mark: PAID_MARK,
      billing: {
        ...PAID_BILLING,
        current: { ...PAID_BILLING.current, plan: "basic", planName: "Basic" },
      },
    });
    await screen.findByRole("heading", {
      name: "Only 3,600 credits left this month",
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Move to Max so your work doesn't stop halfway."
    );
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Upgrade · $40/month" })
    ).toBeTruthy();
    expect(
      document.querySelectorAll('[data-slot="credit-threshold-benefits"] li')
        .length
    ).toBeGreaterThan(0);
  });

  // A Basic payer who codes: Pro by what it changes for code, the chat named.
  const CODER_PRO = {
    plan: "pro",
    planName: "Pro",
    priceText: "$20/mo",
    priceCents: 2000,
    features: ["Everything in Basic", "30,000 credits a month"],
  };
  const CODER_BILLING: BillingPlan = {
    current: {
      plan: "basic",
      planName: "Basic",
      creditsRemaining: 3600,
      creditsGranted: 20_000,
      freeTierExpiresAt: null,
    },
    plans: [
      {
        plan: "basic",
        planName: "Basic",
        priceText: "$10/mo",
        priceCents: 1000,
        features: [],
        creditsPerMonth: 20_000,
        current: true,
      },
      { ...CODER_PRO, creditsPerMonth: 30_000, current: false },
    ],
    upgrades: [{ ...CODER_PRO, url: "https://example.com/pro" }],
    topUpUrl: null,
    upgradeInMobileApp: false,
  };
  const CODER_ACCOUNT = { ...PAID_ACCOUNT, subscription_tier: "basic" };

  it.each([
    ["Sessions is where the account mostly works", "sessions", "messages"],
    ["today's turns were builds", null, "builds"],
  ] as const)(
    "Basic, coding (%s): Pro by its coding router and credits, the chat named, Keep going on Basic",
    async (_, focus, kind) => {
      const h = await host({
        account: { ...CODER_ACCOUNT, focus } as typeof ACCOUNT,
        mark: { ...PAID_MARK, kind },
        billing: CODER_BILLING,
        sessions: [{ id: "s1", label: "Invoice app" }],
      });
      await screen.findByRole("heading", {
        name: "Only 3,600 credits left this month",
      });
      expect(screen.getByRole("dialog").textContent).toContain(
        "Move to Pro so “Invoice app” is built on our coding router, with more credits every month."
      );
      expect(
        [...document.querySelectorAll('[data-slot="coder-pitch"] li')].map(
          (item) => item.textContent
        )
      ).toEqual([
        "RouteLLM Code: our router built for code, picking the best coding model for each step",
        "30,000 credits a month (1.5x your Basic plan)",
        "The coding agent and CLI",
        "Unrestricted Abacus AI Agent: no limit on tasks while you have credits",
        "SuperComputer: an always-on computer",
        "Everything in Basic: top models, image and video, personal agents, 100+ connectors and apps",
      ]);
      expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Move to Pro · $20/month" })
      );
      await waitFor(() =>
        expect(h.steps()).toContain("credit_card_paid_80_next_plan")
      );
    }
  );

  it("Basic, not coding: the card stays the general one", async () => {
    await host({
      account: { ...CODER_ACCOUNT, focus: "bots" } as typeof ACCOUNT,
      mark: PAID_MARK,
      billing: CODER_BILLING,
    });
    await screen.findByRole("heading", {
      name: "Only 3,600 credits left this month",
    });
    expect(document.querySelector('[data-slot="coder-pitch"]')).toBeNull();
    expect(
      screen.getByRole("button", { name: "Upgrade · $20/month" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep going" })).toBeTruthy();
  });

  it("Basic, coding, at 95%: running out stops the named chat mid-task", async () => {
    await host({
      account: {
        ...CODER_ACCOUNT,
        focus: "sessions",
        credits_used: 19_200,
      } as typeof ACCOUNT,
      mark: { ...PAID_MARK, reached: 95, used: 19_200 },
      billing: CODER_BILLING,
      sessions: [{ id: "s1", label: "Invoice app" }],
    });
    await screen.findByRole("heading", {
      name: "Almost out: 800 credits left this month",
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "When they run out, “Invoice app” stops mid-task. Move to Pro to finish it on our coding router."
    );
    expect(
      screen.getByRole("button", { name: "Keep going on Basic" })
    ).toBeTruthy();
  });

  // A paid chat on a top model: one more button moves it to the plan's router.
  const CATALOG: ModelAvailability[] = [
    {
      id: "abacus/route-llm-code",
      label: "RouteLLM",
      provider: "abacus",
      tier: "default",
      configured: true,
      recommended: true,
    },
    {
      id: "abacus/claude-opus-5-5",
      label: "Claude Opus 5.5",
      provider: "abacus",
      tier: "strong",
      configured: true,
    },
  ];
  const CHEAPER = "Make your credits last: continue on RouteLLM in a new chat";

  it("a paid chat on a top model: the cheaper button continues that chat in a new one on the plan's router", async () => {
    const continueInNewChat = vi.fn(async () => undefined);
    const h = await host({
      account: PAID_ACCOUNT,
      mark: PAID_MARK,
      billing: PAID_BILLING,
      models: CATALOG,
      continueInNewChat,
      sessions: [{ id: "s1", label: "Shop", model: "abacus/claude-opus-5-5" }],
    });
    const button = await screen.findByRole("button", { name: CHEAPER });
    expect(screen.getByRole("button", { name: "Top up" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Upgrade to Max" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Keep going" })).toBeTruthy();
    fireEvent.click(button);
    await waitFor(() =>
      expect(h.steps()).toContain("credit_card_paid_80_switch_cheaper")
    );
    expect(continueInNewChat).toHaveBeenCalledOnce();
    expect(continueInNewChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: "s1" }),
      "abacus/route-llm-code"
    );
    // The old chat keeps its model; new chats start on the router again.
    expect(h.harness.appDb.collections.sessions.get("s1")?.model).toBe(
      "abacus/claude-opus-5-5"
    );
    await waitFor(() => expect(h.defaults).toEqual(["abacus/route-llm-code"]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a hand-off that fails leaves the card up for another try", async () => {
    const h = await host({
      account: PAID_ACCOUNT,
      mark: PAID_MARK,
      billing: PAID_BILLING,
      models: CATALOG,
      continueInNewChat: vi.fn(async () => {
        throw new Error("no summary");
      }),
      sessions: [{ id: "s1", label: "Shop", model: "abacus/claude-opus-5-5" }],
    });
    fireEvent.click(await screen.findByRole("button", { name: CHEAPER }));
    const again = await screen.findByRole("button", { name: CHEAPER });
    expect(again.hasAttribute("disabled")).toBe(false);
    expect(h.steps()).not.toContain("credit_card_paid_80_switch_cheaper");
    expect(h.defaults).toEqual([]);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it.each([
    ["already on the router", { model: "abacus/route-llm-code" }],
    ["a bot's chat", { model: "abacus/claude-opus-5-5", botOwned: true }],
  ])("no cheaper button for %s", async (_name, extra) => {
    await host({
      account: PAID_ACCOUNT,
      mark: PAID_MARK,
      billing: PAID_BILLING,
      models: CATALOG,
      sessions: [{ id: "s1", label: "Shop", ...extra }],
    });
    await screen.findByRole("button", { name: "Top up" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("button", { name: CHEAPER })).toBeNull();
  });

  it("Max, with no plan above it: Top up and Keep going", async () => {
    await host({
      account: { ...PAID_ACCOUNT, subscription_tier: "max" },
      mark: PAID_MARK,
      billing: { ...PAID_BILLING, upgrades: [] },
    });
    await screen.findByRole("heading", {
      name: "Only 3,600 credits left this month",
    });
    expect(screen.getByRole("dialog").textContent).toContain(
      "Add credits so your work doesn't stop halfway."
    );
    expect(screen.getByRole("button", { name: "Top up" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Upgrade/ })).toBeNull();
    expect(
      document.querySelector('[data-slot="credit-threshold-benefits"]')
    ).toBeNull();
  });

  it("a plan billed by Apple or Google points to the mobile app, with no links", async () => {
    await host({
      account: PAID_ACCOUNT,
      mark: PAID_MARK,
      billing: { ...PAID_BILLING, upgradeInMobileApp: true },
    });
    await screen.findByRole("heading", {
      name: "Only 3,600 credits left this month",
    });
    expect(
      document.querySelector('[data-slot="credit-threshold-mobile"]')
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Upgrade/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Keep going" })).toBeTruthy();
  });

  it("a paid plan with nothing to offer gets no card", async () => {
    const h = await host({
      account: PAID_ACCOUNT,
      mark: PAID_MARK,
      billing: { ...PAID_BILLING, upgrades: [], topUpUrl: null },
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 80));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(h.steps()).toEqual([]);
  });

  it("never for an unread plan, a spent grant (the out-of-credits card's) or over a running turn", async () => {
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    for (const options of [
      { account: { ...ACCOUNT, subscription_tier: null } },
      { account: { ...ACCOUNT, credits_used: 2000 } },
      { busy: true },
    ]) {
      const h = await host(options);
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(h.steps()).toEqual([]);
      await cleanup?.();
      cleanup = undefined;
    }
  });

  it("never from a mark the account has moved past: a free 80% mark after upgrading to Basic, a paid mark after a new month", async () => {
    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    for (const options of [
      // Back in the app right after paying: Basic, nothing used yet.
      {
        account: {
          ...ACCOUNT,
          subscription_tier: "basic",
          credits_granted: 20_000,
          credits_used: 0,
        },
        mark: {
          ...MARK,
          reached: 80 as const,
          used: 1640,
          plan: "free" as const,
        },
      },
      // A paid plan's new month, before the watch's next read lowers the mark.
      {
        account: {
          ...ACCOUNT,
          subscription_tier: "pro",
          credits_granted: 20_000,
          credits_used: 1000,
        },
        mark: {
          ...MARK,
          reached: 80 as const,
          used: 16_400,
          granted: 20_000,
          plan: "paid" as const,
        },
      },
    ]) {
      const h = await host(options);
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(h.steps()).toEqual([]);
      await cleanup?.();
      cleanup = undefined;
    }
  });

  it("Upgrade opens the upgrade flow and answers the card", async () => {
    const h = await host();
    const upgrade = await screen.findByRole("button", {
      name: "Upgrade · $7 first month",
    });
    fireEvent.click(upgrade);
    await waitFor(() => expect(h.steps()).toContain("credit_card_50_upgrade"));
    await waitFor(() =>
      expect(h.cards()).toEqual({ "o1:u1": { shown: 50, answered: 50 } })
    );
  });

  const dialog = async (
    request: UpgradeDialogRequest,
    {
      account = { ...ACCOUNT, credits_used: 2000 } as typeof ACCOUNT,
      billing = BILLING as BillingPlan | null,
      openExternal = vi.fn(),
      models = [] as ModelAvailability[],
    } = {}
  ) => {
    const os = implement(contract);
    const harness = await createHarness("/", {
      models,
      seed: { ...defaultSeed(), sessions: [] },
      procedures: {
        account: {
          abacus: os.account.abacus.handler(() => account),
          billingPlan: os.account.billingPlan.handler(() => billing),
        },
        system: { openExternal: os.system.openExternal.handler(openExternal) },
      },
    });
    let rendered!: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(
        <QueryClientProvider
          client={harness.router.options.context.queryClient}
        >
          <RouterContextProvider router={harness.router}>
            <DbProvider value={harness.appDb}>
              <UpgradeDialogHost />
            </DbProvider>
          </RouterContextProvider>
        </QueryClientProvider>
      );
    });
    cleanup = async () => {
      closeUpgradeDialog();
      rendered.unmount();
      await harness.cleanup();
    };
    act(() => requestUpgradeDialog(request, true));
    return screen.findByRole("dialog");
  };

  it("the out-of-credits dialog carries the plan's whole pitch and its price, never a renewal", async () => {
    const open = await dialog({ kind: "credits", key: "k1", threadId: "t1" });
    await waitFor(() =>
      expect(
        [...document.querySelectorAll('[data-slot="upgrade-pitch"] li')]
          .map((item) => item.textContent)
          .toSorted()
      ).toEqual(
        [
          "20,000 credits a month (10x the free plan)",
          "Top models: Model A, Model B, Model C, and Model D",
          "Image and video generation",
          "Personal agents in Abacus AI Agent on the web that run 24/7, even with your computer off: WhatsApp, Discord and Telegram auto-replies, all your routines, and everything your bot does",
          "100+ connectors: Gmail, Google Calendar, Slack, Drive, Notion and more",
          "Build and deploy powerful apps on the web, including mobile apps: 3 projects a month",
        ].toSorted()
      )
    );
    expect(open.textContent).toContain("Your free credits are used up");
    expect(open.textContent).toContain("$7 your first month, then $10/month");
    expect(open.textContent).not.toMatch(/renew/i);
    expect(
      screen.getByRole("button", { name: "Upgrade to Basic" })
    ).toBeTruthy();
  });

  it("a plan ask made at checkout (a card's Upgrade) opens on the dialog's wait for the plan", async () => {
    const open = await dialog({
      kind: "plan",
      key: "k3",
      threadId: "success-pitch",
      checkout: true,
    });
    await waitFor(() =>
      expect(open.textContent).toContain("Finish checkout in your browser")
    );
    expect(screen.getByRole("button", { name: "I've upgraded" })).toBeTruthy();
  });

  const PRO_TIER = {
    plan: "pro",
    planName: "Pro",
    priceText: "$20/mo",
    firstMonthPriceCents: 2000,
    priceCents: 2000,
    features: ["Everything in Basic", "30,000 credits a month"],
    url: "https://example.com/upgrade/pro",
  };
  const BASIC_OUT: BillingPlan = {
    current: {
      plan: "basic",
      planName: "Basic",
      creditsRemaining: 0,
      creditsGranted: 20000,
      freeTierExpiresAt: null,
    },
    plans: [
      {
        plan: "basic",
        planName: "Basic",
        priceText: "$10/mo",
        features: [],
        creditsPerMonth: 20000,
        current: true,
      },
      { ...PRO_TIER, creditsPerMonth: 40000, current: false },
    ],
    upgrades: [PRO_TIER],
    topUpUrl: "https://example.com/plans?buyCredits=true",
    upgradeInMobileApp: false,
  };
  const BASIC_ACCOUNT = {
    ...ACCOUNT,
    subscription_tier: "basic",
    credits_granted: 20000,
    credits_used: 20000,
  };
  const PRO_OUT: BillingPlan = {
    ...BASIC_OUT,
    current: { ...BASIC_OUT.current, plan: "pro", planName: "Pro" },
    plans: [],
    upgrades: [
      {
        plan: "max",
        planName: "Max",
        priceText: "$200/mo",
        priceCents: 20000,
        features: ["Everything in Pro", "300,000 credits a month"],
        url: "https://example.com/upgrade/max",
      },
    ],
  };
  const PRO_ACCOUNT = { ...BASIC_ACCOUNT, subscription_tier: "pro" };

  it("Basic out of credits gets the free plan's dialog for Pro: price, whole pitch, Upgrade, no Top up", async () => {
    const openExternal = vi.fn();
    const open = await dialog(
      { kind: "credits", key: "basic1", threadId: "t1", pendingText: "go on" },
      { account: BASIC_ACCOUNT, billing: BASIC_OUT, openExternal }
    );
    await waitFor(() =>
      expect(document.querySelector('[data-slot="upgrade-pitch"]')).toBeTruthy()
    );
    expect(open.textContent).toContain("You've used this month's credits");
    expect(open.textContent).toContain("Keep going with AbacusAI Bot");
    expect(open.textContent).toContain("Upgrade and it sends right away.");
    expect(open.textContent).toContain("$20/month");
    expect(open.textContent).toContain("Pro plan · cancel anytime");
    expect(
      document.querySelector('[data-slot="upgrade-pitch"]')?.textContent
    ).toContain("40,000 credits a month (2x your Basic plan)");
    // Never the free plan's wording, never a top-up.
    expect(open.textContent).not.toContain("free");
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
    expect(
      document.querySelector('[data-slot="upgrade-paid-offer"]')
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Not now" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    await waitFor(() =>
      expect(openExternal).toHaveBeenCalledWith(
        expect.objectContaining({
          input: { url: "https://example.com/upgrade/pro" },
        })
      )
    );
    await waitFor(() =>
      expect(open.textContent).toContain("Finish checkout in your browser")
    );
    expect(screen.getByRole("button", { name: "I've upgraded" })).toBeTruthy();
  });

  it("Basic out of credits, coding: finish the named task on Pro, on its coding router", async () => {
    const openExternal = vi.fn();
    const open = await dialog(
      {
        kind: "credits",
        key: "coder1",
        threadId: "t1",
        task: "Invoice app",
        pendingText: "add checkout to the invoice page",
      },
      {
        account: { ...BASIC_ACCOUNT, focus: "sessions" } as typeof ACCOUNT,
        billing: BASIC_OUT,
        openExternal,
      }
    );
    await waitFor(() =>
      expect(document.querySelector('[data-slot="coder-pitch"]')).toBeTruthy()
    );
    expect(
      screen.getByRole("heading", { name: "Finish “Invoice app” on Pro" })
    ).toBeTruthy();
    expect(open.textContent).toContain(
      "Your message is saved. Move to Pro and it picks up right where it stopped, on our coding router."
    );
    expect(open.textContent).toContain("add checkout to the invoice page");
    expect(open.textContent).toContain("$20/month");
    expect(document.querySelector('[data-slot="upgrade-pitch"]')).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Move to Pro and finish it" })
    );
    await waitFor(() =>
      expect(openExternal).toHaveBeenCalledWith(
        expect.objectContaining({
          input: { url: "https://example.com/upgrade/pro" },
        })
      )
    );
  });

  it("Pro out of credits is offered a top-up and Max, priced by the server", async () => {
    const openExternal = vi.fn();
    const open = await dialog(
      { kind: "credits", key: "pro1", threadId: "t1", pendingText: "go on" },
      { account: PRO_ACCOUNT, billing: PRO_OUT, openExternal }
    );
    // The title shows before the plan read lands; the offer follows it.
    await waitFor(() =>
      expect(open.textContent).toContain("Or move up to Max — $200/month")
    );
    expect(open.textContent).toContain("You've used this month's credits");
    expect(open.textContent).toContain("300,000 credits a month");
    expect(document.querySelector('[data-slot="upgrade-pitch"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Upgrade to Max" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Top up" }));
    await waitFor(() =>
      expect(openExternal).toHaveBeenCalledWith(
        expect.objectContaining({
          input: { url: "https://example.com/plans?buyCredits=true" },
        })
      )
    );
    await waitFor(() =>
      expect(open.textContent).toContain("Finish in your browser")
    );
    expect(screen.getByRole("button", { name: "I've paid" })).toBeTruthy();
  });

  it("a store-billed paid plan is sent to the mobile app, with no link to buy here", async () => {
    const open = await dialog(
      { kind: "credits", key: "paid2", threadId: "t1" },
      {
        account: BASIC_ACCOUNT,
        billing: {
          ...BASIC_OUT,
          upgrades: BASIC_OUT.upgrades.map((tier) => ({ ...tier, url: null })),
          topUpUrl: null,
          upgradeInMobileApp: true,
        },
      }
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="paid-offer-mobile"]')
      ).toBeTruthy()
    );
    expect(open.textContent).toContain("Abacus.AI mobile app");
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Upgrade to/ })).toBeNull();
  });

  it("a paid plan the server offers nothing to gets no dialog", async () => {
    const os = implement(contract);
    const harness = await createHarness("/", {
      seed: { ...defaultSeed(), sessions: [] },
      procedures: {
        account: {
          abacus: os.account.abacus.handler(() => BASIC_ACCOUNT),
          billingPlan: os.account.billingPlan.handler(() => null),
        },
      },
    });
    let rendered!: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(
        <QueryClientProvider
          client={harness.router.options.context.queryClient}
        >
          <RouterContextProvider router={harness.router}>
            <DbProvider value={harness.appDb}>
              <UpgradeDialogHost />
            </DbProvider>
          </RouterContextProvider>
        </QueryClientProvider>
      );
    });
    cleanup = async () => {
      closeUpgradeDialog();
      rendered.unmount();
      await harness.cleanup();
    };
    act(() =>
      requestUpgradeDialog({ kind: "credits", key: "paid3", threadId: "t1" })
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a wall with a task and a top model: the title names both, the pitch and price stay whole", async () => {
    const open = await dialog(
      {
        kind: "credits",
        key: "k4",
        threadId: "t1",
        pendingText: "still cut off, fix the last row",
        task: "Invoice app",
        resume: async () => {},
      },
      { models: LOCKED_CATALOG }
    );
    await screen.findByRole("heading", {
      name: "Finish “Invoice app” on Claude Opus 5.5",
    });
    expect(open.textContent).toContain("Your free credits are used up");
    expect(open.textContent).toContain(
      "Your message is saved. Upgrade and it picks up right where it stopped, on our strongest model."
    );
    expect(open.textContent).toContain("still cut off, fix the last row");
    expect(open.textContent).toContain("$7 your first month, then $10/month");
    expect(
      document.querySelectorAll('[data-slot="upgrade-pitch"] li')
    ).toHaveLength(6);
    expect(
      screen.getByRole("button", { name: "Upgrade and finish it" })
    ).toBeTruthy();
  });

  it.each([
    ["no task", { models: LOCKED_CATALOG }, {}],
    ["no top model in the catalog", { models: [] }, { task: "Invoice app" }],
  ])("a wall with %s keeps today's words", async (_name, options, extra) => {
    const open = await dialog(
      {
        kind: "credits",
        key: `k5-${_name}`,
        threadId: "t1",
        pendingText: "still cut off",
        resume: async () => {},
        ...extra,
      },
      options
    );
    await screen.findByRole("heading", {
      name: "Keep going with AbacusAI Bot",
    });
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Upgrade to Basic" })
      ).toBeTruthy()
    );
    expect(open.textContent).toContain(
      "Your message is saved. Upgrade and it sends right away."
    );
  });

  it("an expired free tier's dialog says it expired", async () => {
    const open = await dialog({
      kind: "credits",
      key: "k2",
      threadId: "t1",
      expired: true,
    });
    await waitFor(() =>
      expect(open.textContent).toContain("Your free credits have expired")
    );
  });
});

describe("the cut-off card once the credits are used up", () => {
  const offerFor = (plan: string, next: string, nextName: string) =>
    ({
      current: {
        plan,
        planName: plan,
        creditsRemaining: 0,
        creditsGranted: 20000,
        freeTierExpiresAt: null,
      },
      plans: [],
      upgrades: [
        {
          plan: next,
          planName: nextName,
          priceText: "$20/mo",
          priceCents: 2000,
          features: [`Everything in ${plan}`],
          url: `https://example.com/upgrade/${next}`,
        },
      ],
      topUpUrl: "https://example.com/plans?buyCredits=true",
      upgradeInMobileApp: false,
    }) as BillingPlan;
  const card = async (paid: boolean, billing: BillingPlan) => {
    const onUpgrade = vi.fn();
    const onTopUp = vi.fn();
    const onNextPlan = vi.fn();
    const rendered = await renderWithDb(
      <CutOffCard
        host={{
          openExternal: async () => {},
          openUpgrade: async () => {},
          billingPlan: async () => billing,
        }}
        state="out"
        paid={paid}
        streamed={false}
        label="Gemini"
        resolved={null}
        onUpgrade={onUpgrade}
        onTopUp={onTopUp}
        onNextPlan={onNextPlan}
      />
    );
    cleanup = rendered.cleanup;
    return { onUpgrade, onTopUp, onNextPlan };
  };

  it("free: the plan's whole offer, priced, with See plans", async () => {
    const { onUpgrade } = await card(false, offerFor("free", "basic", "Basic"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Upgrade · $20/month" })
    );
    expect(screen.getByRole("button", { name: "See plans" })).toBeTruthy();
    expect(screen.getByText("Basic gets you:")).toBeTruthy();
    expect(onUpgrade).toHaveBeenCalledOnce();
    expect(
      screen.getByText("You've also used your free Abacus credits.")
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
  });

  it("Basic: the same pitch and Upgrade, for Pro, and no Top up", async () => {
    const { onUpgrade, onNextPlan } = await card(
      true,
      offerFor("basic", "pro", "Pro")
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Upgrade · $20/month" })
    );
    expect(onUpgrade).toHaveBeenCalledOnce();
    expect(onNextPlan).not.toHaveBeenCalled();
    expect(screen.getByText("You've used this month's credits")).toBeTruthy();
    expect(screen.getByText("Pro gets you:")).toBeTruthy();
    expect(screen.queryByText(/free Abacus credits/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Top up" })).toBeNull();
  });

  it("Pro: Top up and Upgrade to Max", async () => {
    const { onTopUp, onNextPlan, onUpgrade } = await card(
      true,
      offerFor("pro", "max", "Max")
    );
    fireEvent.click(await screen.findByRole("button", { name: "Top up" }));
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Max" }));
    expect(onTopUp).toHaveBeenCalledOnce();
    expect(onNextPlan).toHaveBeenCalledOnce();
    expect(onUpgrade).not.toHaveBeenCalled();
  });
});
