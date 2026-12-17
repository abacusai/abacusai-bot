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
        "src/main/services/agent-tools/docs-system/fonts.ts",
        "src/main/services/agent-tools/pdf-agent.ts",
      ],
      bundle: true,
      platform: "node",
      format: "cjs",
      external: ["electron"],
      define: {
        "import.meta.env.ABACUS_WEB_HOST": "false",
        // The reprint tool finds its resources from its own folder.
        "import.meta.dirname": JSON.stringify(join(desktop, "src/main")),
      },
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
    // A size in an imported stylesheet, the imports in a cycle: A5.
    fs.writeFileSync(path.join(dir, "a.css"), '@import url("b.css");');
    fs.writeFileSync(path.join(dir, "b.css"), '@import url("a.css"); @media print { @page { size: A5; margin: 1cm } }');
    await exportDocumentPdf({ htmlPath: page("imported", '<link rel="stylesheet" href="a.css">', "<h1>Imported size</h1>"), outputPath: path.join(dir, "imported.pdf"), pageSize: "Letter" });
    // The document tool's way: the page-number rule is added after the author's unnamed A5 rule, the page saved and printed: A5.
    const { BrowserWindow } = require("electron");
    const { hasOwnPageSize } = require(path.join(dir, "document-pdf.cjs"));
    const { PAGE_NUMBERS_CSS } = require(path.join(dir, "docs-system", "fonts.cjs"));
    const made = new BrowserWindow({ show: false });
    await made.loadFile(page("made-in", "<style>@page { size: A5 }</style>", "<p>Made</p>"));
    if (!await hasOwnPageSize(made.webContents)) throw Error("Authored size missed");
    await made.webContents.executeJavaScript("document.head.insertAdjacentHTML('beforeend', " + JSON.stringify('<style id="page-numbers">' + PAGE_NUMBERS_CSS + "</style>") + ")");
    fs.writeFileSync(path.join(dir, "made.html"), await made.webContents.executeJavaScript("'<!doctype html>\\\\n' + document.documentElement.outerHTML"));
    made.destroy();
    await exportDocumentPdf({ htmlPath: path.join(dir, "made.html"), outputPath: path.join(dir, "made.pdf"), pageSize: "Letter", cssPageNumbers: true });
    const byId = page("by-id", '<style id="page-numbers">@page { size: A5 }</style>', "<p>Author</p>");
    await exportDocumentPdf({htmlPath:byId, pageSize:"Letter", cssPageNumbers:true});
    // Reprints (this machine's region is Letter: TZ and LANG below).
    const { reprintPdf } = require(path.join(dir, "pdf-agent.cjs"));
    const checked = page("invoice.print", "", "<p>Edited</p>");
    fs.writeFileSync(path.join(dir, "invoice.brief.txt"), "Invoice");
    const edited = path.join(dir, "menu-source", "menu.print.html");
    fs.mkdirSync(path.dirname(edited));
    fs.writeFileSync(edited, "<html><body>Edited</body></html>");
    for (const htmlPath of [checked, edited]) {
      await require("node:assert/strict").rejects(reprintPdf({htmlPath}), /document tool/);
    }
    const note = '<!-- Edit this file and reprint it (pdf action "reprint") to change the document. -->';
    const source = (name, head, body) => { const d = path.join(dir, name + "-source"); fs.mkdirSync(d); const p = path.join(d, "document.html"); fs.writeFileSync(p, "<!doctype html><html>" + note + "<head><meta charset=utf-8>" + head + "</head><body>" + body + "</body></html>"); return p; };
    const mine = (name, body) => { const p = path.join(dir, name + ".html"); fs.writeFileSync(p, "<!doctype html><html><head><meta charset=utf-8></head><body>" + body + "</body></html>"); return p; };
    // One of ours from before sheets were recorded: A4, not the region's; someone else's page: the region's.
    await reprintPdf({ htmlPath: source("legacy", "", "<h1>Old</h1>") });
    await reprintPdf({ htmlPath: mine("theirs", "<h1>Theirs</h1>") });
    const other = page("external", '<meta name="paper" content="A5">', "<p>External</p>");
    const original = fs.readFileSync(other,"utf8");
    await reprintPdf({htmlPath:other,paper:"Letter"});
    if (fs.readFileSync(other,"utf8") !== original) throw Error("Rewrote external source");
    // A5, reprinted on Legal, then with no size: Legal again; a copy on A3 elsewhere does not change it.
    const tagged = source("tagged", '<meta name="paper" content="A5">', "<h1>Tagged</h1>");
    await reprintPdf({ htmlPath: tagged, paper: "Legal" });
    fs.copyFileSync(path.join(dir, "tagged.pdf"), path.join(dir, "tagged-1.pdf"));
    await reprintPdf({ htmlPath: tagged, outputPath: path.join(dir, "tagged-copy.pdf"), paper: "A3" });
    await reprintPdf({ htmlPath: tagged });
    // A certificate reprinted with no size: still sideways.
    await reprintPdf({ htmlPath: source("certificate", '<meta name="paper" content="A4">' + style, cert) });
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
      {
        timeout: 120_000,
        encoding: "utf8",
        env: {
          ...process.env,
          TZ: "America/New_York",
          LANG: "en_US.UTF-8",
          LC_ALL: "en_US.UTF-8",
        },
      }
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
    await sized("imported.pdf", 420, 595);
    await sized("by-id.pdf", 420, 595);
    await sized("made.pdf", 420, 595);
    await sized("legacy.pdf", 595, 842);
    await sized("theirs.pdf", 612, 792);
    await sized("tagged-1.pdf", 612, 1008);
    await sized("tagged-copy.pdf", 842, 1191);
    await sized("tagged.pdf", 612, 1008);
    await sized("certificate.pdf", 842, 595);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 180_000);
