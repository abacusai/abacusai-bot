import path from "node:path";

import { NATIVE_PACKAGES } from "@abacus-ai/config/native-packages";
import { defineConfig } from "tsdown";

import { writeBuildProvenance } from "../../scripts/build-provenance.mjs";

/**
 * The agent is private and consumed only from this repository, so it ships as a
 * bundle rather than as a tree: the desktop app copies `dist/` beside its asar
 * and spawns `main.js` from there, and a directory of loose modules could not be
 * copied without its whole dependency graph coming too.
 *
 * Everything is inlined except the packages that load native code, which cannot
 * be (see @abacus-ai/config/native-packages).
 */
export default defineConfig({
  onSuccess: () => writeBuildProvenance("dist"),
  // usage-stats and custom-instructions are their own tiny entries: the
  // desktop's Electron main imports them directly (`@abacus-ai/agent/usage`,
  // `@abacus-ai/agent/custom-instructions`), and routing either through the
  // index would inline the whole agent bundle into the app's main process,
  // along with the native-addon packages the index leaves external, which do
  // not exist inside the app's asar. The main process then cannot start
  // (ERR_MODULE_NOT_FOUND @earendil-works/pi-tui).
  entry: [
    "src/index.ts",
    "src/main.ts",
    "src/tls-trust.ts",
    "src/usage-stats.ts",
    "src/custom-instructions.ts",
    // Same reason: the desktop's picker reads pi's model catalog
    // (`@abacus-ai/agent/model-catalog`) from Electron's main process.
    "src/model-catalog.ts",
    // And the same again: the terminal panel offers the bundled busybox as a
    // shell, so main installs it through
    // `@abacus-ai/agent/posix-shell-install`. That module imports no pi.
    "src/posix-shell-install.ts",
    // And whether this platform has a kernel sandbox, for the Settings page.
    "src/sandbox-support.ts",
    // And the shared atomic write. Imports only node's fs, so main pays nothing.
    "src/atomic-file.ts",
    // The GitHub connector's token: the desktop's GitHub watcher asks too.
    "src/github-connector-token.ts",
    // Every child process's environment: no imports at all.
    "src/child-env.ts",
    "src/hosted-local-tools.ts",
    // The renderer's tool titles, kinds and result formatting. Browser-safe:
    // no node or pi anywhere in its closure (tool-display.test.ts).
    "src/tool-display.ts",
    // What a person sees of a command's output, and how far it has got: the
    // renderer's tool rows and the agent's results read it the same way.
    "src/terminal-progress.ts",
    "src/user-text.ts",
    // Leaked reasoning tags: the chat-app lanes' reply envelope reads it too.
    "src/reasoning-tags.ts",
    // The spend policy: the desktop's routine runner reads it too.
    "src/spend-policy.ts",
    "src/secret-files.ts",
    "src/bot-task.ts",
    // A bot's daily notes: main writes what a bot did or learned in a channel or for another bot.
    "src/memory/index.ts",
    // How a path is spelled for the model; main and the renderer show it paths.
    "src/model-path.ts",
    // The language the user wants replies in, for the chat apps' fixed lines.
    "src/user-language.ts",
    // The language a text is in, read on the device: main reads a first-run goal's before the bot speaks.
    "src/language-id.ts",
    // A chat's added folders: main validates a folder and spawns the agent with them.
    "src/workspace-folders.ts",
    // The phone reply's bubble split, for the hosted app's WhatsApp lane.
    "src/phone/phone-bubbles.ts",
    // The phone loop's zone, check-in language and due loops, for its agenda.
    "src/phone/phone-nudges.ts",
    // Whether a message names its language, for the phone agenda's ask. No imports.
    "src/reply-language.ts",
    // How a mid-task message reads, for the hosted app's tests. No imports.
    "src/mid-task-inbox.ts",
    // The user's words naming a problem: the contract's success pitch reads them. No imports.
    "src/complaint.ts",
    // A model's group for usage counts: main adds it to funnel details. Imports only spend-policy.
    "src/model-group.ts",
    // The asks only a paid plan answers in full, worded once: main's billing_plan and the hosted app's upgrade line.
    "src/plan-asks.ts",
    // Media for the chat: the hosted app's lane and main's media store read it.
    "src/send-media.ts",
    // The sexual-content check: main's paid_feature reads it. Imports only child-safety.
    "src/sexual-content.ts",
    // The user's-sign-in note: main's browser server writes it, a run reads it back.
    "src/signed-in-note.ts",
    // Whether a presented URL answers: main's present_deliverable asks it too.
    "src/deliverable-url.ts",
    "src/office-check.ts",
    // What a chat can do, and which tools it gets: main and its tests read them.
    "src/channel.ts",
    "src/secret-files.ts",
    "src/tool-policy.ts",
    // The credential stores no deliverable may be read from.
    "src/sandbox/secrets.ts",
    // Saved travelers: main's browser types a passport number from it.
    "src/traveler/traveler-store.ts",
    // What the agent shell's rm, find, git clean, cmd and PowerShell run to
    // send deletes to the trash, once per command: node builtins only.
    "src/trash-shim.ts",
    // What the Windows shell's grep runs for GNU's options: node builtins only.
    "src/grep-shim.ts",
    // Libraries the agent's own Node scripts `require` (Word and Excel files),
    // one file each under dist/modules, which NODE_PATH names (bundled-tools.ts).
    "src/modules/docx.js",
    "src/modules/exceljs.js",
    "src/modules/jszip.js",
    "src/modules/mammoth.js",
  ],
  deps: {
    // The sandbox runtime finds its vendored seccomp filters and Java agent
    // relative to its own files, so it ships as a package beside the agent.
    neverBundle: [...NATIVE_PACKAGES, "@anthropic-ai/sandbox-runtime"],
    onlyBundle: false,
  },
  // Only exceljs imports it (its streaming reader); see the stub.
  alias: {
    unzipper: path.join(import.meta.dirname, "src/modules/unzipper-stub.cjs"),
  },
  format: "esm",
  platform: "node",
  target: "node22",
  // `.js`, because `type: module` already says what that means and the desktop
  // app names the file it spawns.
  outExtensions: () => ({ js: ".js" }),
  // Two packages import this one through its `exports` map, so the build has to
  // carry types or every consumer sees `any`.
  dts: true,
  unbundle: false,
});
