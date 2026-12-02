/**
 * Which version this install ran before, read once at startup: what makes a
 * launch the first after an update (a feature's intro shows only then).
 * `last-version` in the app's home holds the version of the last launch. An
 * install from before that file was written is known by its migrations
 * record, whose applied steps carry the version that applied them; a fresh
 * install has neither, or only this version's.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomicSync } from "@abacus-ai/agent/atomic-file";

const migratedFrom = (home: string, version: string): string | null => {
  try {
    const record: unknown = JSON.parse(
      readFileSync(join(home, "migrations.json"), "utf8")
    );
    const applied =
      typeof record === "object" && record != null && "applied" in record
        ? record.applied
        : null;
    if (!Array.isArray(applied)) return null;
    const earlier = applied
      .map((step: unknown) =>
        typeof step === "object" && step != null && "appVersion" in step
          ? step.appVersion
          : null
      )
      // "restore" marks a support restoration, not a version.
      .filter(
        (seen): seen is string =>
          typeof seen === "string" && seen !== version && seen !== "restore"
      );
    return earlier.at(-1) ?? null;
  } catch {
    return null;
  }
};

/**
 * The version this launch updated from, or null: a fresh install, the same
 * version again, or a home that cannot be read. Records this launch's
 * version for the next one. Call before the migrations run.
 */
export const readUpdatedFrom = (
  home: string,
  version: string
): string | null => {
  const file = join(home, "last-version");
  let before: string | null;
  try {
    before = readFileSync(file, "utf8").trim() || null;
  } catch {
    before = migratedFrom(home, version);
  }
  if (before !== version) {
    try {
      writeFileAtomicSync(file, version);
    } catch {
      // Unwritable: the next launch reads the same as this one.
    }
  }
  return before != null && before !== version ? before : null;
};
