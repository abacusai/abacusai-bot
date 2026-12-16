/**
 * Printing a document to PDF. Separate from the deck exporter: a deck must not
 * reflow, a document must reflow well (margins, page numbers, no stranded
 * headings).
 */
import fs from "fs/promises";
import path from "path";

import { modelPath } from "@abacus-ai/agent/model-path";
import { BrowserWindow, type WebContents } from "electron";

import { fillPage } from "./document-fill";
import { type Paper, paperOfPage, SHEETS } from "./paper";
import { paperHereSettled } from "./paper-here";

export type DocumentPdfOptions = {
  /** Absolute path to the document's HTML file. */
  htmlPath: string;
  /** Where to write the PDF; defaults to the HTML path with a .pdf suffix. */
  outputPath?: string;
  /**
   * The sheet the user named. Not given: the sheet the page says it printed
   * on before (a reprint keeps its size), else the region's (paper.ts). A
   * page's own `@page { size }` is kept whatever is given: it is the author's.
   */
  pageSize?: Paper;
  /**
   * No page margins; the document's own padding sets the inset. The only way
   * to print a background colour edge to edge, since Chromium paints the margin
   * and no stylesheet reaches it. Costs the page number, which lives in the
   * margin (see FOOTER_TEMPLATE).
   */
  fullBleed?: boolean;
  /** The sheet turned sideways, for a certificate. */
  landscape?: boolean;
  /**
   * The page's own `@page` rule sets the margins and draws the page number
   * (a CSS margin box), in the page's own fonts. Chromium's footer template
   * cannot load a web font, so its number printed in the machine's default
   * font (DejaVuSans on Linux), which a user's machine does not have.
   */
  cssPageNumbers?: boolean;
};

export type DocumentPdfResult = {
  pdfPath: string;
  pages: number;
  bytes: number;
  /**
   * PNG of the first viewport of the printed document, so the caller can look
   * at what it made without paginating the PDF. Null when the capture fails:
   * the PDF is already written and must not be lost over a screenshot.
   */
  previewPath: string | null;
};

const EXPORT_TIMEOUT_MS = 120_000;

/**
 * Whether the page's own stylesheets set a sheet size (`@page { size: … }`),
 * at the top, inside a print rule (`@media print`, `@supports`) or in a
 * stylesheet it imports (each sheet read once, so an import cycle ends).
 */
const OWN_PAGE_SIZE = `(() => {
  const seen = new Set()
  const printed = (media) => !media.mediaText || !/^screen\\b(?!.*,)/i.test(media.mediaText)
  const inSheet = (sheet) => {
    if (sheet == null || seen.has(sheet)) return false
    seen.add(sheet)
    let rules
    try { rules = sheet.cssRules } catch { return false }
    return sets(rules)
  }
  const sets = (rules) => {
    for (const rule of rules) {
      if (rule instanceof CSSPageRule && rule.style.getPropertyValue("size").trim() !== "") return rule.style.getPropertyValue("size")
      if (rule instanceof CSSImportRule) {
        const size = printed(rule.media) && inSheet(rule.styleSheet)
        if (size) return size
        continue
      }
      if (rule instanceof CSSMediaRule && !printed(rule.media)) continue
      const size = rule.cssRules && sets(rule.cssRules)
      if (size) return size
    }
    return false
  }
  for (const sheet of document.styleSheets) {
    if (sheet.disabled || !printed(sheet.media)) continue
    const size = inSheet(sheet)
    if (size) return size
  }
  return false
})()`;

/**
 * Read a named sheet for the layout and Word copy. Chromium resolves the
 * full print cascade, including custom sizes, for the PDF.
 */
export const authoredSize = async (
  contents: WebContents
): Promise<string | false> => contents.executeJavaScript(OWN_PAGE_SIZE);
export const hasOwnPageSize = async (contents: WebContents): Promise<boolean> =>
  Boolean(await authoredSize(contents));

/** Wait for webfonts and images, which otherwise silently ruin a capture. */
const AWAIT_READY = `(async () => {
  try { await document.fonts.ready } catch { /* no font API */ }
  await Promise.all([...document.images].map((img) =>
    img.complete ? null : new Promise((resolve) => {
      // addEventListener, not onload/onerror: assigning the properties would
      // clobber handlers the page itself installed.
      img.addEventListener('load', resolve, { once: true });
      img.addEventListener('error', resolve, { once: true });
    })));
  await new Promise((resolve) => setTimeout(resolve, 250));
  return true;
})()`;

/**
 * Page numbers only. There is no running header: Chromium ignores
 * `printToPDF`'s header template, has no `@page` margin boxes or
 * `counter(page)`, and reprints a `position: fixed` element over body text.
 */
const FOOTER_TEMPLATE =
  '<div style="width:100%;padding:0 14mm;text-align:right;font-size:9px;color:#8b9099;">' +
  '<span class="pageNumber"></span>/<span class="totalPages"></span></div>';

/**
 * Counts `/Type /Page` objects (whitespace optional, `/Pages` tree nodes
 * excluded). A valid PDF can defeat the literal scan. Compressed object
 * streams hide the markers, so a non-empty document never reports fewer than
 * one page.
 */
const countPages = (pdf: Buffer): number => {
  const text = pdf.toString("latin1");
  const pages = (text.match(/\/Type\s*\/Page\b/g) ?? []).length;
  return pages > 0 ? pages : pdf.length > 0 ? 1 : 0;
};

/**
 * Screenshots the loaded document beside its PDF, after printing so a failed
 * capture cannot cost the document.
 */
const capturePreview = async (
  win: BrowserWindow,
  pdfPath: string
): Promise<string | null> => {
  try {
    const image = await win.webContents.capturePage();
    const target = `${pdfPath.replace(/\.pdf$/i, "")}-preview.png`;

    await fs.writeFile(target, image.toPNG());

    return target;
  } catch {
    return null;
  }
};

export const exportDocumentPdf = async (
  options: DocumentPdfOptions
): Promise<DocumentPdfResult> => {
  const htmlPath = path.resolve(options.htmlPath);
  const stat = await fs.stat(htmlPath).catch(() => null);
  if (stat == null || !stat.isFile())
    throw new Error(`No such HTML file: ${modelPath(htmlPath)}`);

  const pdfPath = path.resolve(
    options.outputPath ?? `${htmlPath.replace(/\.[^./\\]+$/, "")}.pdf`
  );

  const source = await fs.readFile(htmlPath, "utf8").catch(() => "");
  const paper =
    options.pageSize ?? paperOfPage(source) ?? (await paperHereSettled());
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    // Roughly a page wide, so the on-screen layout the model's HTML produces is
    // close to what gets printed.
    width: SHEETS[paper].px.width,
    height: SHEETS[paper].px.height,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });

  const timeout = setTimeout(() => {
    if (!win.isDestroyed()) win.destroy();
  }, EXPORT_TIMEOUT_MS);

  try {
    await win.loadFile(htmlPath);
    await win.webContents.executeJavaScript(AWAIT_READY);

    const bleed = options.fullBleed === true;
    // The sheet's sides, for a page drawn to its edges (a certificate).
    const { width: short, height: long } = SHEETS[paper].inches;
    await win.webContents.executeJavaScript(
      `document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(`<style id="sheet-size">:root { --sheet-short: ${short}in; --sheet-long: ${long}in; }</style>`)})`
    );
    // A page that sets its own size (its author's @page) keeps it.
    const ownSize = await hasOwnPageSize(win.webContents);
    // A one-page form grows to use its page, measured for its margins; a page
    // with its own size (an A5 form on a Letter machine) is not fitted to ours.
    if (!bleed && !ownSize)
      await win.webContents.executeJavaScript(fillPage(paper));
    const sheet = {
      pageSize: paper,
      landscape: options.landscape === true,
      preferCSSPageSize: true,
      printBackground: true,
    };
    const data = await win.webContents.printToPDF(
      ownSize
        ? sheet
        : !bleed && options.cssPageNumbers === true
          ? { ...sheet, preferCSSPageSize: true, displayHeaderFooter: false }
          : {
              ...sheet,
              // Room for the page number, which prints inside the margin. Zero when
              // bleeding; see `fullBleed`.
              margins: bleed
                ? { top: 0, bottom: 0, left: 0, right: 0 }
                : { top: 0.7, bottom: 0.6, left: 0.75, right: 0.75 },
              displayHeaderFooter: !bleed,
              // An empty header, not an absent one: leaving the template out brings
              // back Chromium's default title-and-date line.
              ...(bleed
                ? {}
                : {
                    headerTemplate: "<span></span>",
                    footerTemplate: FOOTER_TEMPLATE,
                  }),
            }
    );

    await fs.writeFile(pdfPath, data);

    const previewPath = await capturePreview(win, pdfPath);

    return {
      pdfPath,
      pages: countPages(data),
      bytes: data.length,
      previewPath,
    };
  } finally {
    clearTimeout(timeout);
    if (!win.isDestroyed()) win.destroy();
  }
};
