import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createJob, listJobs, retireOnceJob } from "../agent-tools/cron-store";
import { reportFunnelStep } from "../debug-sync/funnel-beacon";
import { setAppTestArmsForTests } from "./app-tests";
import {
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

it("seeds each site once at its earliest date and leaves undated folders editable", () => {
  setAppTestArmsForTests({ sites: "b" });
  const file = path.join(home, "limits");
  const history = new FreeLimitHistory(file);
  const now = Date.now();
  const week = 7 * 86400000;
  history.seedPresented(
    {
      "old/new.html": { kind: "site", at: now },
      "old/index.html": { kind: "site", at: now - week },
      "undated/index.html": {},
      "game/index.html": { kind: "game", at: now },
      "report/index.html": { kind: "document", at: now },
      "recent/index.html": { at: now - week + 1000 },
      "recent/more.html": { kind: "site", at: now },
    },
    now
  );
  const reopened = new FreeLimitHistory(file);
  const reserve = (dir: string, at = now) =>
    reopened.reserve([dir], "free", null, at);
  const finish = reserve("second");
  if (typeof finish !== "function") throw Error("expected one slot left");
  finish(true);
  expect(reserve("third")).toBe(false);
  expect(reserve("undated")).toBe(true);
  expect(reserve("old")).toBe(true);
  expect(reserve("recent")).toBe(true);
  expect(reserve("third", now + 1000)).toBeTypeOf("function");
});
