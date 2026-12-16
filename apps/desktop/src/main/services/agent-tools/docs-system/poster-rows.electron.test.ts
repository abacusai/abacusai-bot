import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, it } from "vitest";

import { harnessAvailability } from "../../browser/browser-snapshot-harness";

const required =
  process.env.ABACUSBOT_REQUIRE_ELECTRON_SUITES === "1" || !!process.env.CI;
const availability = harnessAvailability();

/** A live flyer (16 Dec, US user, A4): six offers in a row ran off the sheet, the last one wholly. */
const SIX_OFFERS =
  '<!doctype html>\n<html lang="en-GB" data-accent="orange" data-look="warm" data-design="flyer-atelier">\n<head><meta charset="utf-8"><title>Bake Sale \u2014 Flyer</title><link rel="stylesheet" href="system.css"></head>\n<body class="doc bleed">\n<div class="poster">\n  <div class="band">\n    <p class="kicker">Charity bake sale</p>\n    <h1>BAKE SALE</h1>\n    <div class="when">This Saturday</div>\n  </div>\n  <div class="body">\n    <p class="lead">Cakes, cookies, brownies and more \u2014 all homemade. Come early, they go fast!</p>\n\n    <div class="cols-2">\n      <div><p class="big">Date</p><p>______________________</p></div>\n      <div><p class="big">Time</p><p>____ from ____ to ____</p></div>\n      <div><p class="big">Venue</p><p>______________________</p></div>\n      <div><p class="big">Proceeds support</p><p>______________________</p></div>\n    </div>\n\n    <h2>What\'s on offer</h2>\n    <div class="offers">\n      <p>Cakes</p>\n      <p>Cupcakes</p>\n      <p>Cookies</p>\n      <p>Brownies</p>\n      <p>Traybakes</p>\n      <p>Gluten-free options</p>\n    </div>\n\n    <p class="big">Prices from ________</p>\n    <p>Cash and card welcome</p>\n  </div>\n  <div class="foot">For more information: ________________ \u2014 ________________</div>\n</div>\n</body>\n</html>';
/** Rows that fit stay one row: three short offers, and a live flyer's four (pt-BR, 16 Dec). */
const THREE_OFFERS = SIX_OFFERS.replace(
  /<div class="offers">[\s\S]*?<\/div>/,
  '<div class="offers"><p>Coffee</p><p>Cakes</p><p>Tea</p></div>'
);
const FOUR_OFFERS = SIX_OFFERS.replace(
  /<div class="offers">[\s\S]*?<\/div>/,
  '<div class="offers"><p>Bolos caseiros</p><p>Fatias</p><p>Doces</p><p>Bebidas</p></div>'
);

it("a poster's row of offers stays on the sheet: it wraps, and a short row stays one row", () => {
  if (!availability.usable) {
    if (required)
      throw new Error(`Electron display unavailable: ${availability.reason}`);
    throw new Error(
      "This native test requires a display; run main-serial on a display host."
    );
  }
  const desktop = resolve(import.meta.dirname, "../../../../..");
  const dir = mkdtempSync(join(tmpdir(), "abacus-poster-rows-"));
  try {
    cpSync(join(desktop, "resources/docs-system"), dir, { recursive: true });
    writeFileSync(join(dir, "six.html"), SIX_OFFERS);
    writeFileSync(join(dir, "three.html"), THREE_OFFERS);
    writeFileSync(join(dir, "four.html"), FOUR_OFFERS);
    writeFileSync(
      join(dir, "entry.cjs"),
      `const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const dir = ${JSON.stringify(dir)};
app.setPath("userData", path.join(dir, "profile"));
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  const out = {};
  // The A4 poster's width (pageFor: 794 px), at full type and at the fit step's floor.
  const win = new BrowserWindow({ show: false, useContentSize: true, width: 794, height: 1123 });
  for (const name of ["six", "three", "four"]) {
    await win.loadFile(path.join(dir, name + ".html"));
    await win.webContents.executeJavaScript("document.fonts.ready.then(() => 0)");
    for (const fit of ["1", "0.78"])
      out[name + "@" + fit] = await win.webContents.executeJavaScript(\`(() => {
        const poster = document.querySelector(".poster");
        poster.style.setProperty("--fit", "${"$"}{fit}");
        const edge = poster.getBoundingClientRect().right;
        const tiles = [...document.querySelectorAll(".offers > *")].map((t) => t.getBoundingClientRect());
        return { past: tiles.filter((r) => r.right > edge + 1).length, rows: new Set(tiles.map((r) => Math.round(r.top))).size };
      })()\`);
  }
  fs.writeFileSync(path.join(dir, "out.json"), JSON.stringify(out));
  app.exit(0);
});
`
    );
    const electron = createRequire(import.meta.url)(
      "electron"
    ) as unknown as string;
    spawnSync(
      electron,
      [join(dir, "entry.cjs"), "--no-sandbox", "--disable-gpu"],
      { timeout: 90_000 }
    );
    const out = JSON.parse(readFileSync(join(dir, "out.json"), "utf8"));
    // Six offers: none past the sheet, at full type or the smallest.
    expect(out["six@1"].past).toBe(0);
    expect(out["six@0.78"].past).toBe(0);
    // Three short offers: one row, as before.
    expect(out["three@1"]).toEqual({ past: 0, rows: 1 });
    expect(out["four@1"]).toEqual({ past: 0, rows: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
