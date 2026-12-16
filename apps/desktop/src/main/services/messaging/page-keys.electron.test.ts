import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { harnessAvailability } from "../browser/browser-snapshot-harness";

/**
 * A Discord send typed its text and pressed Enter, and the text stayed in the
 * composer: every send, once the Discord window had been shown and hidden
 * (signing in, linking the bot). The connector's window is hidden, so its page
 * has no focus; Enter through `sendInputEvent` reaches the page, but an editor
 * that tracks its own focus ignores it. pressPageKey sends the key through the
 * debugger, which gives the page focus inside Chromium first.
 *
 * Real Electron, a hidden child window like the connector's, and a composer
 * that ignores keys while it believes it is unfocused.
 */
const availability = harnessAvailability();
const required =
  process.env.ABACUSBOT_REQUIRE_ELECTRON_SUITES === "1" || !!process.env.CI;
if (required && !availability.usable) throw new Error(availability.reason);

const COMPOSER_PAGE = `<!doctype html><meta charset="utf-8">
<div id="box" role="textbox" contenteditable="true"
  style="margin-top:200px;width:400px;min-height:40px;border:1px solid"></div>
<script>
  const box = document.getElementById('box');
  let focused = false;
  window.ignored = 0;
  box.addEventListener('focus', () => { focused = true; });
  box.addEventListener('blur', () => { focused = false; });
  box.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (!focused) { window.ignored += 1; return; }
    box.textContent = '';
  });
</script>`;

let scratch = "";
let result: any;

describe.skipIf(!availability.usable)(
  "pressPageKey: Enter reaches an editor in a hidden window",
  () => {
    beforeAll(async () => {
      scratch = fs.mkdtempSync(path.join(os.tmpdir(), "page-keys-e2e-"));
      const { build } = await import("rolldown");
      await build({
        input: path.join(import.meta.dirname, "page-keys.e2e-entry.ts"),
        platform: "node",
        external: ["electron", "electron-store"],
        output: { file: path.join(scratch, "main.cjs"), format: "cjs" },
        logLevel: "silent",
      });
      fs.symlinkSync(
        path.resolve(import.meta.dirname, "../../../../../../node_modules"),
        path.join(scratch, "node_modules"),
        "dir"
      );
      const page = path.join(scratch, "composer.html");
      fs.writeFileSync(page, COMPOSER_PAGE);
      const report = path.join(scratch, "result.json");
      const electron = createRequire(import.meta.url)("electron") as string;
      const args = [
        path.join(scratch, "main.cjs"),
        "--no-sandbox",
        "--disable-gpu",
      ];
      execFileSync(
        availability.wrapper?.command ?? electron,
        availability.wrapper
          ? [...availability.wrapper.args, electron, ...args]
          : args,
        {
          timeout: 45_000,
          env: {
            ...process.env,
            ABACUSAI_BOT_HOME: scratch,
            PAGE_KEYS_PAGE: page,
            PAGE_KEYS_RESULT: report,
          },
          stdio: "pipe",
        }
      );
      result = JSON.parse(fs.readFileSync(report, "utf8"));
    }, 60_000);
    afterAll(() => {
      if (scratch) fs.rmSync(scratch, { force: true, recursive: true });
    });

    for (const scenario of ["neverShown", "shownThenHidden"] as const) {
      describe(scenario, () => {
        it("the text is typed, and sendInputEvent's Enter is ignored", () => {
          const trial = result[scenario];
          expect(trial.typed).toBe("hello");
          // The failure as customers saw it: the text stays.
          expect(trial.afterInputEvent).toEqual({ text: "hello", ignored: 1 });
        });
        it("pressPageKey's Enter goes through, by the debugger, and leaves it detached", () => {
          const trial = result[scenario];
          expect(trial.via).toBe("debugger");
          expect(trial.afterPageKey).toEqual({ text: "", ignored: 1 });
          expect(trial.debuggerLeftAttached).toBe(false);
        });
        it("the window stays hidden and the OS focus stays where it was", () => {
          const trial = result[scenario];
          expect(trial.hiddenWindowVisible).toBe(false);
          // A virtual X server has no window manager to hand focus around.
          if (process.platform !== "linux") {
            expect(trial.hiddenWindowFocused).toBe(false);
            expect(trial.parentFocused).toBe(true);
          }
        });
      });
    }
  }
);
