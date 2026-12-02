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

/** How long an update's intro stays due on this install when it was not shown. */
export const INTRO_DUE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Since when a feature's intro is due on this install, or null: an update
 * makes it due (`intro-due-since` beside `last-version`, the time), and it
 * stays due across launches for 14 days, so an account read late or a page
 * made later still gets it. Shown or closed, the renderer's once-flag stops
 * it first. Never on a fresh install: only an update writes the time.
 */
export const readIntroDueSince = (
  home: string,
  updatedFrom: string | null,
  now: number = Date.now()
): number | null => {
  const file = join(home, "intro-due-since");
  if (updatedFrom != null) {
    try {
      writeFileAtomicSync(file, String(now));
    } catch {
      // Unwritable: due for this launch only.
    }
    return now;
  }
  try {
    const since = Number(readFileSync(file, "utf8").trim());
    return Number.isFinite(since) && since <= now && now - since < INTRO_DUE_MS
      ? since
      : null;
  } catch {
    return null;
  }
};
