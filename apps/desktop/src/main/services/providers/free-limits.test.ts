import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { sessionDefaultWorkspace } from "../../paths";
import { createJob, listJobs, retireOnceJob } from "../agent-tools/cron-store";
import { hasPresentedSite, siteUnit } from "../agent-tools/site-unit";
import { reportFunnelStep } from "../debug-sync/funnel-beacon";
import {
  beginAppTestRead,
  noteAppTestArms,
  setSitesTestStarter,
  setAppTestAccount,
  setAppTestArmsForTests,
} from "./app-tests";
import {
  deliverSite,
  FreeLimitHistory,
  routineCount,
  routineOverFreeLimit,
} from "./free-limits";

vi.mock("../debug-sync/funnel-beacon", () => ({ reportFunnelStep: vi.fn() }));

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "free-limits-"));
  vi.stubEnv("ABACUSAI_BOT_HOME", home);
});
afterEach(() => {
  setSitesTestStarter();
  setAppTestArmsForTests({});
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

it("only a second local Abacus routine in free arm b is refused", () => {
  const count = () => routineCount(listJobs(), (job) => job.model ?? null);
  const own = "openrouter/vendor/model";
  createJob({ prompt: "own", model: own });
  setAppTestArmsForTests({ routines: "b" });
  expect(routineOverFreeLimit("free", null, count)).toBe(false);
  const once = createJob({
    prompt: "once",
    runAt: Date.now(),
    model: "openllm/auto",
  });
  expect(routineOverFreeLimit("free", own, count)).toBe(false);
  expect(routineOverFreeLimit("paid", null, count)).toBe(false);
  expect(routineOverFreeLimit("free", "abacus/model", count)).toBe(true);
  expect(reportFunnelStep).not.toHaveBeenCalled();
  setAppTestArmsForTests({ routines: "a" });
  expect(routineOverFreeLimit("free", null, count)).toBe(false);
  const file = path.join(home, "history");
  new FreeLimitHistory(file).report(count);
  new FreeLimitHistory(file).report(count);
  expect(reportFunnelStep).toHaveBeenCalledWith(
    "routine_count",
    "routines_a_1"
  );
  expect(reportFunnelStep).toHaveBeenCalledTimes(1);
  retireOnceJob(once.id);
  expect(count()).toBe(0);
});

it("counts new Abacus folders over seven days and keeps old sites editable across chats and restarts", () => {
  const file = path.join(home, "history");
  let history = new FreeLimitHistory(file);
  const deliver = (...args: Parameters<FreeLimitHistory["reserve"]>) => {
    const finish = history.reserve(...args);
    if (typeof finish === "function") finish(true);
    return finish !== false;
  };
  const now = Date.now();
  const week = 7 * 86400000;
  const make = (dir: string, at = now) =>
    deliver([dir], "free", "abacus/model", at);
  setAppTestArmsForTests({ sites: "a" });
  expect(deliver(["a", "b", "c"], "free", null)).toBe(true);
  setAppTestArmsForTests({ sites: "b" });
  expect(deliver(["own"], "free", "openrouter/model")).toBe(true);
  const failed = history.reserve(["lost"], "free", null, now);
  if (typeof failed !== "function") throw Error("expected a reservation");
  expect(deliver(["a", "b"], "free", null, now)).toBe(false);
  failed(false);
  expect(deliver(["a", "./a", "b"], "free", null, now)).toBe(true);
  history = new FreeLimitHistory(file);
  expect(make("c")).toBe(false);
  expect(reportFunnelStep).not.toHaveBeenCalled();
  expect(make("a")).toBe(true);
  expect(deliver(["d"], "basic", null)).toBe(true);
  expect(deliver(["e"], "free", "anthropic/model")).toBe(true);
  expect(make("c", now + week)).toBe(true);
  expect(make("d", now + week)).toBe(true);
  expect(make("a", now + week)).toBe(true);
  expect(make("f", now + week)).toBe(false);
});

it("counts loose pages in the shared chat root separately, even across restarts", async () => {
  const root = sessionDefaultWorkspace();
  const pages = await Promise.all(
    ["timer", "watch", "quote"].map((name) =>
      siteUnit(path.join(root, name + ".html"))
    )
  );
  const file = path.join(home, "limits");
  const history = new FreeLimitHistory(file);
  setAppTestArmsForTests({ sites: "b" });
  const units = pages.filter((page) => page != null);
  expect(
    await deliverSite(
      history.reserve(units.slice(0, 2), "free", null),
      async () => true
    )
  ).toBe(true);
  const next = new FreeLimitHistory(file);
  expect(next.reserve([units[2]!], "free", null)).toBe(false);
  expect(next.reserve([units[0]!], "free", null)).toBe(true);
});

it("grandfathers tools and games by their own folder or exact shared page", async () => {
  const root = fs.realpathSync.native(home);
  const tool = path.join(root, "tool.html");
  const game = path.join(root, "game", "index.html");
  const pages = [tool, game];
  expect(hasPresentedSite((await siteUnit(tool, root))!, pages)).toBe(true);
  expect(
    hasPresentedSite(
      (await siteUnit(path.join(root, "other.html"), root))!,
      pages
    )
  ).toBe(false);
  expect(
    hasPresentedSite(
      (await siteUnit(path.join(root, "game", "level.html"), root))!,
      pages
    )
  ).toBe(true);
});

it("does not install refused pages and releases an unsuccessful delivery", async () => {
  const deliver = vi.fn(async () => true);
  expect(await deliverSite(false, deliver)).toBeNull();
  expect(deliver).not.toHaveBeenCalled();
  const finish = vi.fn();
  await expect(
    deliverSite(finish, async () => {
      throw Error("cancelled");
    })
  ).rejects.toThrow("cancelled");
  expect(finish).toHaveBeenCalledWith(false);
});

it("persists the first limited admission and allows older unpresented files and folders after restart", async () => {
  const file = path.join(home, "history");
  const page = path.join(home, "old.html");
  const folder = path.join(home, "old");
  fs.writeFileSync(page, "");
  fs.mkdirSync(folder);
  const start =
    Math.ceil(
      Math.max(fs.statSync(page).birthtimeMs, fs.statSync(folder).birthtimeMs)
    ) + 1;
  const history = new FreeLimitHistory(file);
  setAppTestArmsForTests({ sites: "a" });
  history.reserve([page], "free", null, start - 1000);
  setAppTestArmsForTests({ sites: "b" });
  expect(history.reserve([page, folder], "free", null, start)).toBe(true);
  expect(JSON.parse(fs.readFileSync(file, "utf8")).sitesStartedAt).toBe(start);
  fs.writeFileSync(page, "edited");
  const next = new FreeLimitHistory(file);
  await deliverSite(
    next.reserve(["new-one", "new-two"], "free", null, start + 10),
    async () => true
  );
  expect(next.reserve([page, folder], "free", null, start + 20)).toBe(true);
  expect(next.reserve(["new-three"], "free", null, start + 20)).toBe(false);
});

it("matches old presentation paths through native aliases for loose files and folders", async () => {
  const root = path.join(home, "root");
  const alias = path.join(home, "alias");
  fs.mkdirSync(root);
  fs.symlinkSync(root, alias, "junction");
  fs.writeFileSync(path.join(root, "page.html"), "");
  const pages = [path.join(alias, "page.html")];
  const file = path.join(root, "page.html");
  expect(hasPresentedSite((await siteUnit(file, root))!, pages)).toBe(true);
  expect(hasPresentedSite((await siteUnit(file))!, pages)).toBe(true);
});

it.runIf(process.platform === "win32")(
  "matches Windows presentation paths regardless of case",
  () => {
    // A missing page leaves the spelling intact through the realpath fallback.
    const file = path.join(home, "Page.html");
    expect(hasPresentedSite(file, [file.toUpperCase()])).toBe(true);
  }
);

it("starts on the first confirmed sites-b plan so the first new site counts", async () => {
  const file = path.join(home, "history");
  const history = new FreeLimitHistory(file);
  const start = vi.fn(() => history.startSites(1));
  setSitesTestStarter(start);
  setAppTestAccount("account");
  const reply = (sites: "a" | "b", read = beginAppTestRead()) =>
    noteAppTestArms(
      {
        current: {
          plan: "free",
          planName: "Free",
          creditsRemaining: null,
          creditsGranted: null,
          freeTierExpiresAt: null,
        },
        plans: [],
        upgrades: [],
        topUpUrl: null,
        upgradeInMobileApp: false,
        arms: { sites },
      },
      read
    );
  const stale = beginAppTestRead();
  reply("a");
  reply("b", stale);
  expect(start).not.toHaveBeenCalled();
  reply("b");
  reply("b");
  expect(start).toHaveBeenCalledExactlyOnceWith("account");
  const page = path.join(home, "first.html");
  fs.writeFileSync(page, "");
  const next = new FreeLimitHistory(file);
  await deliverSite(
    next.reserve([page, "second"], "free", null),
    async () => true
  );
  expect(next.reserve(["third"], "free", null)).toBe(false);
});
