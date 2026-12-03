import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  INTRO_DUE_MS,
  readIntroDueSince,
  readUpdatedFrom,
} from "./launch-version";

const home = () => mkdtempSync(join(tmpdir(), "launch-version-"));
const migrated = (dir: string, ...versions: string[]) =>
  writeFileSync(
    join(dir, "migrations.json"),
    JSON.stringify({
      version: 1,
      applied: versions.map((appVersion, id) => ({ id, appVersion })),
    })
  );

describe("readUpdatedFrom", () => {
  it("is null on a fresh install, and on the next launch of the same version", () => {
    const dir = home();
    expect(readUpdatedFrom(dir, "1.2.0")).toBeNull();
    expect(readFileSync(join(dir, "last-version"), "utf8")).toBe("1.2.0");
    expect(readUpdatedFrom(dir, "1.2.0")).toBeNull();
  });

  it("names the version a launch updated from, once", () => {
    const dir = home();
    writeFileSync(join(dir, "last-version"), "1.1.9\n");
    expect(readUpdatedFrom(dir, "1.2.0")).toBe("1.1.9");
    expect(readUpdatedFrom(dir, "1.2.0")).toBeNull();
  });

  it("knows an install from before the record by its migrations", () => {
    const dir = home();
    migrated(dir, "1.1.0", "1.1.5", "restore");
    expect(readUpdatedFrom(dir, "1.2.0")).toBe("1.1.5");
  });

  it("takes migrations stamped with this version for a fresh install", () => {
    const dir = home();
    migrated(dir, "1.2.0");
    expect(readUpdatedFrom(dir, "1.2.0")).toBeNull();
  });
});

describe("readIntroDueSince", () => {
  const DAY = 24 * 60 * 60 * 1000;

  it("is due from an update for 14 days, across launches", () => {
    const dir = home();
    expect(readIntroDueSince(dir, "1.1.9", 1_000)).toBe(1_000);
    expect(readIntroDueSince(dir, null, 1_000 + DAY)).toBe(1_000);
    expect(readIntroDueSince(dir, null, 1_000 + 13 * DAY)).toBe(1_000);
    expect(readIntroDueSince(dir, null, 1_000 + INTRO_DUE_MS)).toBeNull();
    expect(readIntroDueSince(dir, null, 1_000 + 15 * DAY)).toBeNull();
  });

  it("is never due on a fresh install", () => {
    expect(readIntroDueSince(home(), null, 5_000)).toBeNull();
  });

  it("starts again from the next update", () => {
    const dir = home();
    readIntroDueSince(dir, "1.1.9", 1_000);
    expect(readIntroDueSince(dir, "1.2.0", 20 * DAY)).toBe(20 * DAY);
  });
});
