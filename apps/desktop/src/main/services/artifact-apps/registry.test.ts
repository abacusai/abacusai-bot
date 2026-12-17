import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir(), getVersion: () => "test", on: vi.fn() },
  dialog: {
    showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
  },
}));

const probes = vi.hoisted(() => ({ realpath: vi.fn(), access: vi.fn() }));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  ...probes,
}));

let home: string;
beforeEach(() => {
  vi.resetModules();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "registry-"));
  vi.stubEnv("ABACUSAI_BOT_BASE", home);
  vi.stubEnv("ABACUSAI_BOT_HOME", home);
  fs.mkdirSync(path.join(home, "installed-apps"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  fs.rmSync(home, { recursive: true, force: true });
});

it("bounds unfinished lookups across lists and status, then reuses released capacity", async () => {
  const { appsList, appStatus } = await import("./artifact-apps");
  const apps = Array.from({ length: 12 }, (_, i) => ({
    id: String(i),
    dir: home,
    entry: i + ".html",
    installedAt: new Date().toISOString(),
    current: 1,
  }));
  fs.writeFileSync(
    path.join(home, "installed-apps", "registry.json"),
    JSON.stringify(apps)
  );
  vi.useFakeTimers();
  const releases: Array<() => void> = [];
  probes.realpath.mockImplementation(
    (page: string) =>
      new Promise<string>((done) => releases.push(() => done(page)))
  );
  const lists = Promise.all([appsList(), appsList()]);
  await vi.advanceTimersByTimeAsync(10_000);
  for (const list of await lists) {
    expect(list).toHaveLength(12);
    expect(list.every((app) => !app.gone && app.realPage == null)).toBe(true);
  }
  expect(releases).toHaveLength(4);
  expect((await appStatus(path.join(home, "busy.html"))).installable).toBe(
    false
  );
  expect(probes.access).not.toHaveBeenCalled();
  releases.shift()!();
  await vi.advanceTimersByTimeAsync(0);
  probes.realpath
    .mockResolvedValue("/real/page.html")
    .mockRejectedValueOnce({ code: "ENOENT" })
    .mockRejectedValueOnce({ code: "EACCES" });
  const resumed = await appsList();
  expect(resumed[0]?.gone).toBe(true);
  expect(resumed[1]?.gone).toBe(false);
  expect(resumed[2]?.realPage).toBe("/real/page.html");
  for (const release of releases) release();
});

it("keeps a presented tool even when its file takes longer than the status timeout", async () => {
  const { startInstalledApps, presentPage, appsList, deleteApp } =
    await import("./artifact-apps");
  const changed = vi.fn();
  startInstalledApps({
    workspaceOf: () => home,
    changed,
    funnel: vi.fn(),
    openChat: vi.fn(),
    newChat: vi.fn(),
    appMenu: vi.fn(),
    onAllClosed: vi.fn(),
  });
  const page = path.join(home, "tool.html");
  fs.writeFileSync(page, "<title>Tool</title>");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  probes.access.mockImplementation(
    () => new Promise<void>((done) => setTimeout(done, 2000))
  );
  const kept = presentPage(page, "tool", "chat", true);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await kept).toEqual({ created: true });
  expect(changed).toHaveBeenCalled();
  probes.realpath.mockResolvedValue(page);
  const [app] = await appsList();
  expect(fs.readFileSync(app!.copy, "utf8")).toContain("Tool");
  await deleteApp(app!.id);
});
