import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readUpdatedFrom } from "./launch-version";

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
