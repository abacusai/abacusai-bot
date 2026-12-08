/**
 * The shape of `main/` and its `services/`, pinned.
 *
 * This directory reached 71 loose files, which is how it was reported: one flat
 * folder nobody could navigate. Grouping it is only half a fix. The half that
 * lasts is that the next service has somewhere obvious to go, and that dropping
 * one at the top level fails here instead of being noticed a year later.
 *
 * The rule is deliberately about placement, not about count. A group growing
 * large is fine; a file with no group is the thing that does not scale.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SERVICES = import.meta.dirname;

/** The groups a service can belong to. Adding one is a deliberate decision. */
const GROUPS = [
  "agent-tools",
  // Artifacts installed as apps: launcher entries, their windows, their store.
  "artifact-apps",
  // Main's AG-UI relay: an agent's `--wire agui` stream to the renderer's
  // `ai.*` procedures (transcript, replay ring, run log, thread snapshot).
  "agui",
  "bots",
  "browser",
  // Channels: the user and several bots in one thread (who answers, the
  // rounds, the stores). Bots are its members; the bots group stays theirs.
  "channels",
  "config",
  // The connector registry's status table and connect flow. One answer to
  // "is it connected?" and one way to connect, for every kind.
  "connectors",
  // Whether this machine can reach Abacus: one owner agents and routines read.
  "connectivity",
  "conversation",
  "debug-sync",
  "diagnostics",
  "device",
  "links",
  "mcp",
  // The memory folder as the app sees it: whose chat an agent is (its env),
  // and the Memory page's reads, edits, history and undo.
  "memory",
  "messaging",
  "pptx",
  "providers",
  "sandbox",
  "session",
  // The user's own servers over SSH: the saved list and the server_* tools' runs.
  "servers",
  // The status board: the one teller of what stopped (routines, lanes, runs).
  "status",
  "updates",
  // The user's vault as the agent reaches it: its client, per-session state,
  // the waiter, its tools, the fill plan and the Pay guard.
  "vault",
  "voice",
  "workspace",
];

/**
 * What `main/` itself may hold: the process entry point, the IPC surface, and
 * the handful of process-level concerns that belong to no service. Everything
 * that serves a feature goes in `services/`.
 */
const MAIN_ROOT_FILES = [
  // The other half of the same question, one process over: what THIS process
  // can resolve from inside the asar. Also no module of its own, and also a
  // process-level concern rather than any one service's.
  "agent-import-surface.test.ts",
  // No module of its own: it is a check on how the app is packaged, and what
  // it checks (what the spawned agent process can resolve beside itself) is
  // a process-level concern rather than any one service's.
  "agent-runtime-deps.test.ts",
  "app-quit-state.ts",
  // The main window's reveal, shared the way the quit flag above is: a service
  // that sends the user to their browser needs them back afterwards, and must
  // not import the entry module to say so.
  "bring-to-front.test.ts",
  "bring-to-front.ts",
  // Clipboard IPC and native chrome belong to the main window/process.
  "clipboard-image.test.ts",
  "clipboard-image.ts",
  "compose-host.ts",
  "crash-guard.test.ts",
  "crash-guard.ts",
  "external-links.test.ts",
  "external-links.ts",
  // A fourth check of the same kind, and here for the same reason as the
  // three above: it spawns Electron to ask what the terminal's vendored VT
  // library does to the viewport, which renderer tests have no browser for
  // and renderer sources may not import main to borrow.
  "ghostty-scrollback.browser.test.ts",
  "handler.test.ts",
  "handler.ts",
  "index.ts",
  "build-env.d.ts",
  "smoke.ts",
  "smoke.test.ts",
  "keep-awake.test.ts",
  "keep-awake.ts",
  // Where a quit the user asks for meets running work: every way the app
  // quits goes through it, so it belongs to the process, not one service.
  "quit-guard.test.ts",
  "quit-guard.ts",
  // Registers the app as a login item once per install: an OS setting, made
  // at sign-in, that no one service owns.
  "login-item.test.ts",
  "login-item.ts",
  // When the main window's page may be throttled: its window's state and
  // whether a turn is running, both process-level.
  "main-window-throttle.ts",
  // `abacusaibot://` links: the OS hands them to the process (open-url,
  // argv, second-instance) before any window or service exists to take them.
  "open-link.test.ts",
  "open-link.ts",
  "local-open-guard.test.ts",
  "local-open-guard.ts",
  // The third process-level check, next to the other two: whether the app the
  // installer produces can load itself at all.
  "packaged-startup.test.ts",
  "pasted-temp-files.test.ts",
  "pasted-temp-files.ts",
  "paths.test.ts",
  "paths.ts",
  // The account-profile home switch. Process-level by necessity: it must run
  // before any module that reads abacusBotHome() loads.
  "profile-home-init.ts",
  "profile-home.test.ts",
  "profile-home.ts",
  // Recreation owns the process-level window-all-closed quit guard.
  "recreate-main-window.test.ts",
  "recreate-main-window.ts",
  // Which renderer generation and document the window loads (spec 01 §3.6).
  "renderer-entry.test.ts",
  "renderer-entry.ts",
  "renderer-csp.test.ts",
  "renderer-csp.ts",
  // The main window's renderer view, its swap machinery, and the send-to-
  // renderer registry the services broadcast through.
  "renderer-host.test.ts",
  "renderer-host.ts",
  "resources.ts",
  "service-host.bot-ask.test.ts",
  "service-host.channel-work.test.ts",
  "service-host.continuation.test.ts",
  "service-host.feedback-comment.test.ts",
  "service-host.handoff.test.ts",
  "service-host.routines.test.ts",
  "service-host.ts",
  "spellcheck-dictionary.ts",
  "startup-theme.test.ts",
  "startup-theme.ts",
  // Main's requests on the system proxy and certificate store. Process-level
  // for the same reason as profile-home-init: it must run before any module
  // that keeps a reference to fetch loads.
  "system-network-init.ts",
  "system-network.test.ts",
  "system-network.ts",
  // The test-only signed-in home the e2e setup loads (#758).
  "test-home.setup.ts",
  "window-chrome-options.test.ts",
  "window-chrome-options.ts",
  "window-chrome-probe.test.ts",
  "window-chrome-probe.ts",
  "window-chrome-settings.test.ts",
  "window-chrome-settings.ts",
  "window-chrome.electron.test.ts",
  "window-chrome.e2e-entry.ts",
];

const entries = readdirSync(SERVICES, { withFileTypes: true });

describe("the services directory", () => {
  it("holds no loose service files", () => {
    // This test is the exception, since it is about the directory itself.
    const loose = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => name !== "layout.test.ts");

    expect(loose).toEqual([]);
  });

  it("has only the groups it declares", () => {
    const found = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    // A new directory here is a new category of service, which is worth
    // choosing on purpose rather than discovering in a diff.
    expect(found).toEqual([...GROUPS].sort());
  });

  it("keeps every group populated", () => {
    for (const group of GROUPS) {
      const files = readdirSync(join(SERVICES, group));
      expect(files.length, `${group} is empty`).toBeGreaterThan(0);
    }
  });
});

describe("the main directory above it", () => {
  // The same failure mode one level up: this directory accumulated loose
  // provider and settings modules for a while before they were grouped, so it
  // gets the same rule as `services/`. A file here is a deliberate decision.
  it("holds nothing loose but the process-level modules", () => {
    const loose = readdirSync(join(SERVICES, ".."), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();

    expect(loose).toEqual([...MAIN_ROOT_FILES].sort());
  });
});
