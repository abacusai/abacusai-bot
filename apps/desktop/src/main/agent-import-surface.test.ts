import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * What the Electron main process is allowed to import from the agent.
 *
 * The agent's index bundles the whole agent, and leaves the packages that load
 * native code external (see @abacus-ai/config/native-packages) because a
 * bundler cannot inline a `.node` addon. Those packages ship beside the asar
 * for the agent's own process to resolve. They are not inside the asar, and
 * the main process runs from inside the asar.
 *
 * So a single barrel import in main is not a size regression. It is an app that
 * does not start:
 *
 *   Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@earendil-works/pi-tui'
 *   imported from .../app.asar/dist/main/index.js
 *
 * That shipped as 1.0.6, from one line added in good faith. The tsdown config
 * has warned about it in a comment since usage-stats was split out; a comment
 * cannot fail a build, and this can. Every entry below is a leaf module with no
 * agent runtime behind it. Add to the list only after checking the same.
 */
const ALLOWED = new Set([
  "@abacus-ai/agent/usage",
  "@abacus-ai/agent/custom-instructions",
  // Checked the same way: its bundle is pi's generated model data and a
  // flattener. Two chunks, no import outside `node:module`, and none of the
  // native packages. It reaches that catalog through pi's per-provider data
  // modules rather than the `providers/all` barrel, which drags the agent
  // runtime (streams, diagnostics, ~3 MB) in behind it.
  "@abacus-ai/agent/model-catalog",
  // Checked the same way: busybox's install is node:child_process (its
  // self-test), node:crypto, node:fs, node:os and node:path, plus two leaf modules of this package that import nothing
  // but node builtins. pi stays on the other side of the split, in
  // posix-shell.ts, which main never imports.
  "@abacus-ai/agent/posix-shell-install",
  // A platform-and-build table with no imports at all.
  "@abacus-ai/agent/sandbox-support",
  // A 4 kB bundle importing only node's `fs`, `fs/promises` and `path`.
  "@abacus-ai/agent/atomic-file",
  // A child process's environment: no imports at all.
  "@abacus-ai/agent/child-env",
  // The GitHub connector's token: plain fetch and the endpoint leaf (no imports).
  "@abacus-ai/agent/github-connector-token",
  // How a task one bot passed to another opens: no imports at all.
  "@abacus-ai/agent/bot-task",
  // The memory folder, which the Memory page reads and writes: four chunks
  // importing only node's fs, os, path and crypto (the store, its gate and
  // lock, the config leaf), none of the native packages.
  "@abacus-ai/agent/memory",
  // Media checks for the chat: no imports at all.
  "@abacus-ai/agent/send-media",
  // The user's-sign-in note and its _meta key: no imports at all.
  "@abacus-ai/agent/signed-in-note",
  // What a chat can do: no imports at all.
  "@abacus-ai/agent/channel",
  // Which tools a chat gets: no imports at all.
  // The list of key-file names: no imports at all.
  "@abacus-ai/agent/secret-files",
  "@abacus-ai/agent/tool-policy",
  // The credential stores: node's fs, os and path only.
  "@abacus-ai/agent/secret-paths",
  // Saved travelers: node's fs and path, and the atomic-file leaf above.
  "@abacus-ai/agent/traveler-store",
  // The user's own words in a tagged message: a type import only.
  "@abacus-ai/agent/user-text",
  // Names of files that hold keys: no imports at all.
  "@abacus-ai/agent/secret-files",
  // How a path is spelled for the model: no imports at all.
  "@abacus-ai/agent/model-path",
  // Whether a presented local URL answers: no imports at all, plain fetch.
  "@abacus-ai/agent/deliverable-url",
  // An office file opened before it is handed over: node's fs and path, jszip,
  // and pdf.js (unpdf, pure JS) as a dynamic import only a PDF loads.
  "@abacus-ai/agent/office-check",
  // The language the user wants replies in: node's fs and path, and the
  // config leaf (node's fs, os and path); its detection call is plain fetch.
  "@abacus-ai/agent/user-language",
  // The language a text is in, for a first-run goal: the user-language leaf
  // above, the import-free reply-language leaf, and eld's n-gram data, a
  // dynamic import of a chunk with no imports at all.
  "@abacus-ai/agent/language-id",
  // Tool titles and the watchdog's tool summary: an 8 kB chunk with no imports
  // at all (the renderer takes the same entry).
  "@abacus-ai/agent/tool-display",
  // How a plan-only ask is worded (billing_plan, routines): a 2 kB chunk with
  // no imports at all.
  "@abacus-ai/agent/plan-asks",
  // The hosted computer's local-tools flag name: no imports at all.
  "@abacus-ai/agent/hosted-local-tools",
  // What a turn or a routine run may spend (the routine runner's pause after
  // budget stops): a 4 kB chunk with no imports at all.
  "@abacus-ai/agent/spend-policy",
  // Which folders may join a chat, and their env name: the zone map and the
  // path leaves (child-env, model-path, secret-paths), node's fs, os and path.
  "@abacus-ai/agent/workspace-folders",
  // Whether an image prompt is sexual, and the refusal (paid_feature): term
  // lists and the child-safety leaf, neither importing anything.
  "@abacus-ai/agent/sexual-content",
]);

const MAIN_DIR = resolve(import.meta.dirname);

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    if (!/\.tsx?$/.test(entry) || entry.endsWith(".test.ts")) return [];
    return [path];
  });

/** Every `@abacus-ai/agent…` specifier this file imports. */
const agentImports = (path: string): string[] =>
  Array.from(
    readFileSync(path, "utf8").matchAll(
      /(?:from|import)\s*\(?\s*["'](@abacus-ai\/agent[^"']*)["']/g
    ),
    (match) => match[1]!
  );

describe("the main process's import surface", () => {
  it("reaches the agent only through leaf entries, never the barrel", () => {
    const offenders = sourceFiles(MAIN_DIR).flatMap((path) =>
      agentImports(path)
        .filter((specifier) => !ALLOWED.has(specifier))
        .map((specifier) => `${path.slice(MAIN_DIR.length + 1)} → ${specifier}`)
    );

    // The bare package name is the one that brings the native externals with
    // it, and it is the one that shipped broken.
    expect(offenders).toEqual([]);
  });

  it("names entries that exist, so the allowlist cannot rot", async () => {
    const { exports } = JSON.parse(
      readFileSync(
        resolve(MAIN_DIR, "../../../../packages/agent/package.json"),
        "utf8"
      )
    ) as { exports: Record<string, unknown> };

    for (const specifier of ALLOWED) {
      expect(exports).toHaveProperty(
        specifier.replace("@abacus-ai/agent", ".")
      );
    }
  });
});
