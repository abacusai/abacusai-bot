import { afterEach, expect, it, vi } from "vitest";

import { clearAbacusCache, fetchAbacusAccount } from "./abacus";
import { abacusApiCall } from "./abacus-connector-service";
import { confirmFreeLimit, fetchBillingPlan } from "./abacus-upgrade";
import { appTestArm } from "./app-tests";

vi.mock("../debug-sync/funnel-beacon", () => ({ reportFunnelStep: vi.fn() }));
vi.mock("../config/settings", () => ({ credentialFor: () => "key" }));
vi.mock("./abacus-connector-service", () => ({ abacusApiCall: vi.fn() }));
vi.mock("./abacus-host", () => ({
  abacusRoutellmV1: () => "https://example.test",
  abacusUserAgent: () => "test",
}));

const billing = vi.mocked(abacusApiCall);
const free = {
  ok: true,
  result: { current: { plan: "free" }, arms: { sites: "b", routines: "b" } },
};
const account = async (user: string) => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ user_id: user, subscription_tier: "free" })
  );
  await fetchAbacusAccount(true);
};
afterEach(() => {
  clearAbacusCache();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("drops arms on account change, sign-out and payment hold, including late replies", async () => {
  await account("one");
  billing.mockResolvedValue(free);
  await fetchBillingPlan(false);
  expect(appTestArm("sites")).toBe("b");
  let finish!: (response: typeof free) => void;
  billing.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const older = confirmFreeLimit("sites");
  await account("two");
  finish(free);
  expect(await older).toBe(false);
  expect(appTestArm("sites")).toBe("a");
  await fetchBillingPlan(false);
  expect(appTestArm("sites")).toBe("b");
  await fetchBillingPlan(false, "held");
  expect(appTestArm("sites")).toBe("a");
  await account("two");
  await fetchBillingPlan(false);
  clearAbacusCache();
  expect(appTestArm("sites")).toBe("a");
});

it("requires a fresh matching free arm and allows paid, unavailable or uncertain reads", async () => {
  await account("one");
  billing.mockResolvedValueOnce(free);
  expect(await confirmFreeLimit("routines")).toBe(true);
  billing.mockRejectedValueOnce(Error("offline"));
  expect(await confirmFreeLimit("routines")).toBe(false);
  expect(appTestArm("routines")).toBe("b");
  billing.mockResolvedValueOnce({ ok: true, result: { arms: { sites: "b" } } });
  expect(await confirmFreeLimit("sites")).toBe(false);
  billing.mockResolvedValueOnce({
    ok: true,
    result: { current: { plan: "basic" }, arms: { sites: "b" } },
  });
  expect(await confirmFreeLimit("sites")).toBe(false);
  expect(appTestArm("sites")).toBe("a");
});

it.each([{ sites: "a" }, {}, undefined])(
  "uses the fresh off switch (%j) at refusal time",
  async (arms) => {
    await account("one");
    billing.mockResolvedValueOnce(free);
    await fetchBillingPlan(false);
    expect(appTestArm("sites")).toBe("b");
    billing.mockResolvedValueOnce({
      ok: true,
      result: { current: { plan: "free" }, arms },
    });
    expect(await confirmFreeLimit("sites")).toBe(false);
    expect(appTestArm("sites")).toBe("a");
    expect(appTestArm("routines")).toBe("a");
  }
);
