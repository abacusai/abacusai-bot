/**
 * KB-004: the experience channel is switched off by letting its TUF timestamp
 * expire (openwork-package#37). A check against it must say so once, not log
 * an error every poll; real failures still log as errors, and a channel that
 * comes back and lapses again is reported again.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const tuf = vi.hoisted(() => ({
  refresh: vi.fn<() => Promise<void>>(),
}));

vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.0", isPackaged: false },
}));
vi.mock("#main/resources", () => ({ resourcePath: () => "" }));
vi.mock("tuf-js", () => ({
  Updater: class {
    refresh = tuf.refresh;
    getTargetInfo = async () => undefined;
  },
}));

const { ExperienceUpdater, isChannelOff } =
  await import("./experience-updater");

const expired = () => new Error("Final timestamp.json is expired");

let directory = "";
let updater: InstanceType<typeof ExperienceUpdater> | undefined;
let error: ReturnType<typeof vi.spyOn>;
let log: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "experience-updater-"));
  const root = path.join(directory, "root.json");
  fs.writeFileSync(root, "{}");
  vi.stubEnv("ABACUSAI_BOT_UPDATE_URL", "https://updates.invalid/experience/");
  vi.stubEnv("ABACUSAI_BOT_UPDATE_ROOT", root);
  vi.stubEnv("ABACUSAI_BOT_UPDATE_INTERVAL_MS", String(60 * 60_000));
  tuf.refresh.mockReset();
  error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  log = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
  updater?.dispose();
  updater = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(directory, { force: true, recursive: true });
});

const create = () =>
  new ExperienceUpdater({
    onRendererChanged: () => undefined,
    store: { experiencesDirectory: directory } as never,
  });

/** Runs one check (start checks at once) and waits for it to settle. */
const checkOnce = async (
  target: InstanceType<typeof ExperienceUpdater>,
  calls: number
): Promise<void> => {
  target.dispose();
  target.start();
  await vi.waitFor(() => expect(tuf.refresh).toHaveBeenCalledTimes(calls));
  // Let the rejection handler run.
  await new Promise((resolve) => setTimeout(resolve, 10));
};

it("recognises tuf-js expired-metadata errors only", () => {
  expect(isChannelOff(expired())).toBe(true);
  expect(isChannelOff(new Error("Final root.json is expired"))).toBe(true);
  expect(isChannelOff(new Error("snapshot.json is expired"))).toBe(true);
  expect(isChannelOff(new Error("fetch failed"))).toBe(false);
  expect(isChannelOff("Final timestamp.json is expired")).toBe(false);
});

it("reports an expired channel once, not as an error on every poll", async () => {
  tuf.refresh.mockRejectedValue(expired());
  updater = create();

  for (let n = 1; n <= 3; n += 1) await checkOnce(updater, n);

  expect(error).not.toHaveBeenCalled();
  const off = log.mock.calls.filter(([line]) =>
    String(line).includes("channel is off")
  );
  expect(off).toHaveLength(1);
});

it("still logs other check failures as errors", async () => {
  tuf.refresh.mockRejectedValue(new Error("fetch failed"));
  updater = create();

  await checkOnce(updater, 1);
  await checkOnce(updater, 2);

  expect(error).toHaveBeenCalledTimes(2);
  expect(error.mock.calls[0]?.[0]).toBe("[experience] update check failed");
});

it("reports the channel again when it lapses after coming back", async () => {
  updater = create();
  const offLines = () =>
    log.mock.calls.filter(([line]) => String(line).includes("channel is off"));

  tuf.refresh.mockRejectedValueOnce(expired());
  await checkOnce(updater, 1);
  tuf.refresh.mockResolvedValueOnce(undefined);
  await checkOnce(updater, 2);
  tuf.refresh.mockRejectedValueOnce(expired());
  await checkOnce(updater, 3);

  expect(offLines()).toHaveLength(2);
  expect(error).not.toHaveBeenCalled();
});
