import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildSync } from "esbuild";
import { getDocumentProxy } from "unpdf";
import { expect, it } from "vitest";

import { harnessAvailability } from "../browser/browser-snapshot-harness";

const required =
  process.env.ABACUSBOT_REQUIRE_ELECTRON_SUITES === "1" || !!process.env.CI;
const availability = harnessAvailability();

/** The PDF's first page: its size in points, and its largest text's height (the title). */
const look = async (file: string) => {
  const pdf = await getDocumentProxy(new Uint8Array(readFileSync(file)));
  const page = await pdf.getPage(1);
  const [, , width, height] = page.view;
  const text = await page.getTextContent();
  const title = Math.max(
    ...text.items.map((i) => ("transform" in i ? Math.abs(i.transform[3]) : 0))
  );
  return { width: Math.round(width!), height: Math.round(height!), title };
};

it("prints a certificate to the edges of a Letter sheet, and keeps a page's own or earlier size", async () => {
  if (!availability.usable) {
    if (required)
      throw new Error(`Electron display unavailable: ${availability.reason}`);
    throw new Error(
      "This native test requires a display; run main-serial on a display host."
    );
  }
  const desktop = resolve(import.meta.dirname, "../../../..");
  const scratch = mkdtempSync(join(tmpdir(), "abacus-paper-print-"));
  try {
    buildSync({
      absWorkingDir: desktop,
      entryPoints: [
        "src/main/services/agent-tools/document-pdf.ts",
        "src/main/services/agent-tools/document-forms.ts",
      ],
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      define: { "import.meta.env.ABACUS_WEB_HOST": "false" },
      outdir: scratch,
      outExtension: { ".js": ".cjs" },
      logLevel: "silent",
    });
    const templates = join(desktop, "resources/pdf/templates");
    const css = ["_base.css", "atlas.css", "_forms.css"]
      .map((f) => readFileSync(join(templates, f), "utf8"))
      .join("\n");
    writeFileSync(
      join(scratch, "entry.cjs"),
      `const { app } = require("electron");
const fs = require("fs");
const path = require("path");
const dir = ${JSON.stringify(scratch)};
app.setPath("userData", path.join(dir, "profile"));
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  try {
    const { exportDocumentPdf } = require(path.join(dir, "document-pdf.cjs"));
    const { formArticle } = require(path.join(dir, "document-forms.cjs"));
    const page = (name, head, body) => { const p = path.join(dir, name + ".html"); fs.writeFileSync(p, "<!doctype html><html><head><meta charset=utf-8>" + head + "</head><body class=bleed>" + body + "</body></html>"); return p; };
    const cert = formArticle({ kind: "certificate", data: { title: "Certificate of Achievement", recipient: "Maria Fernanda Oliveira", statement: "for outstanding work in the 2026 science fair", issuer: "Riverside Middle School", date: "12 December 2026" } });
    const style = "<style>" + ${JSON.stringify(css)} + "</style>";
    for (const size of ["A4", "Letter"])
      await exportDocumentPdf({ htmlPath: page("cert-" + size, style, cert), outputPath: path.join(dir, "cert-" + size + ".pdf"), pageSize: size, landscape: true, fullBleed: true });
    // The author's own @page size, with another size asked: theirs.
    await exportDocumentPdf({ htmlPath: page("own", "<style>@page { size: A4; margin: 1cm }</style>", "<h1>Own size</h1>"), outputPath: path.join(dir, "own.pdf"), pageSize: "Letter" });
    // An A5 form whose size sits inside @media print, on a Letter machine: A5, and not fitted to Letter.
    await exportDocumentPdf({ htmlPath: page("nested", "<style>@media print { @page { size: A5; margin: 1cm } }</style>", '<form data-fill-page><h1>Sign-up</h1><p>Name ____</p></form>'), outputPath: path.join(dir, "nested.pdf"), pageSize: "Letter" });
    // A page printed before on A5, reprinted with no size: A5 again; with one named: that one.
    const earlier = page("earlier", '<meta name="paper" content="A5">', "<h1>Printed before</h1>");
    await exportDocumentPdf({ htmlPath: earlier, outputPath: path.join(dir, "earlier.pdf") });
    await exportDocumentPdf({ htmlPath: earlier, outputPath: path.join(dir, "earlier-named.pdf"), pageSize: "A3" });
    app.exit(0);
  } catch (error) { fs.writeFileSync(path.join(dir, "error.txt"), String(error && error.stack || error)); app.exit(1); }
});
`
    );
    const electron = createRequire(import.meta.url)(
      "electron"
    ) as unknown as string;
    const run = spawnSync(
      electron,
      [join(scratch, "entry.cjs"), "--no-sandbox", "--disable-gpu"],
      { timeout: 120_000, encoding: "utf8" }
    );
    if (run.status !== 0)
      throw new Error(readFileSync(join(scratch, "error.txt"), "utf8"));

    const a4 = await look(join(scratch, "cert-A4.pdf"));
    const letter = await look(join(scratch, "cert-Letter.pdf"));
    expect([letter.width, letter.height]).toEqual([792, 612]);
    // Drawn at the sheet's size, not shrunk to fit it: the title prints as large on Letter as on A4.
    expect(letter.title / a4.title).toBeGreaterThan(0.99);
    // Sizes in points, to Chromium's rounding.
    const sized = async (name: string, width: number, height: number) => {
      const got = await look(join(scratch, name));
      expect(
        Math.abs(got.width - width) <= 2 && Math.abs(got.height - height) <= 2,
        `${name}: ${got.width}x${got.height}`
      ).toBe(true);
    };
    await sized("own.pdf", 595, 842);
    await sized("nested.pdf", 420, 595);
    await sized("earlier.pdf", 420, 595);
    await sized("earlier-named.pdf", 842, 1191);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 180_000);
