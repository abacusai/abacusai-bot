import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  BrowserWindow: class {},
  session: {},
  net: {},
  nativeImage: {},
  protocol: {},
}));

const { pageToDraw, thumbnailKey } = await import("./thumbnails");

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true });
});
const folder = async (files: string[]): Promise<string> => {
  // Windows can spell the temp directory with an 8.3 user name.
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "thumbs-"))
  );
  dirs.push(dir);
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true });
    await fs.writeFile(path.join(dir, file), "x");
  }
  return dir;
};

describe("the card picture's cache key", () => {
  it("changes with the file's time or size, not otherwise", () => {
    const key = thumbnailKey("/w/menu.html", 1000, 50);
    expect(thumbnailKey("/w/menu.html", 1000, 50)).toBe(key);
    expect(thumbnailKey("/w/menu.html", 2000, 50)).not.toBe(key);
    expect(thumbnailKey("/w/menu.html", 1000, 51)).not.toBe(key);
    expect(thumbnailKey("/w/other.html", 1000, 50)).not.toBe(key);
  });
});

describe("what is drawn for a card", () => {
  it("draws a web page itself", async () => {
    const dir = await folder(["tracker/index.html"]);
    expect(
      await pageToDraw(path.join(dir, "tracker", "index.html"))
    ).toMatchObject({ page: path.join(dir, "tracker", "index.html") });
  });

  it("draws an image at the card's size, covering it", async () => {
    const dir = await folder(["photo.JPG"]);
    expect(await pageToDraw(path.join(dir, "photo.JPG"))).toEqual({
      page: path.join(dir, "photo.JPG"),
      width: 800,
      height: 500,
      image: true,
    });
  });

  it("draws a printed PDF or Word file from its kept source", async () => {
    const dir = await folder([
      "report.pdf",
      "report.docx",
      "report-source/report.print.html",
      "report-source/report.html",
    ]);
    const want = path.join(dir, "report-source", "report.print.html");
    expect(await pageToDraw(path.join(dir, "report.pdf"))).toMatchObject({
      page: want,
    });
    expect(await pageToDraw(path.join(dir, "report.docx"))).toMatchObject({
      page: want,
    });
  });

  it("resolves a folder alias for the source, title and drawing boundary", async () => {
    const dir = await folder(["report.pdf", "report-source/report.html"]);
    const source = path.join(dir, "report-source", "report.html");
    await fs.writeFile(source, "<title>Annual report</title>");
    const parent = await folder(["outside.css"]);
    const alias = path.join(parent, "report folder");
    await fs.symlink(dir, alias, "junction");
    const filePath = path.join(alias, "report.pdf");
    expect((await pageToDraw(filePath))?.page).toBe(source);
    const { artifactTitles } = await import("./thumbnails");
    expect(
      await artifactTitles([
        { filePath, hostRoot: dir },
        { filePath: path.join(dir, "report.pdf"), hostRoot: alias },
      ])
    ).toEqual(["Annual report", "Annual report"]);
    const root = path.dirname(source);
    expect(
      await drawRequestAllowed(
        root,
        pathToFileURL(path.join(alias, "report-source", "report.html")).href
      )
    ).toBe(true);
    expect(
      await drawRequestAllowed(
        root,
        pathToFileURL(path.join(parent, "outside.css")).href
      )
    ).toBe(false);
  });

  it("draws a deck from its deck page", async () => {
    const dir = await folder(["pitch.pptx", "pitch-deck/deck.html"]);
    expect(await pageToDraw(path.join(dir, "pitch.pptx"))).toMatchObject({
      page: path.join(dir, "pitch-deck", "deck.html"),
    });
  });

  it("has no picture for a PDF the app did not print, or another kind", async () => {
    const dir = await folder(["scan.pdf", "notes.md", "sheet.xlsx"]);
    for (const name of ["scan.pdf", "notes.md", "sheet.xlsx"])
      expect(await pageToDraw(path.join(dir, name))).toBeNull();
  });
});

const { drawRequestAllowed } = await import("./thumbnails");
describe("what a page being drawn may load", () => {
  it("its own folder, inline data and a few font and library hosts only", async () => {
    const root = await folder(["index.html", "css/app.css"]);
    const url = (file: string) => pathToFileURL(path.join(root, file)).href;
    expect(await drawRequestAllowed(root, url("index.html"))).toBe(true);
    expect(await drawRequestAllowed(root, url("css/app.css"))).toBe(true);
    // Not there: its real path cannot be read, so it is not loaded.
    expect(await drawRequestAllowed(root, url("missing.js"))).toBe(false);
    expect(await drawRequestAllowed(root, "data:image/png;base64,AA")).toBe(
      true
    );
    expect(
      await drawRequestAllowed(root, "https://fonts.gstatic.com/s/inter.woff2")
    ).toBe(true);
    expect(await drawRequestAllowed(root, "file:///w/notes.txt")).toBe(false);
    expect(await drawRequestAllowed(root, "file:///home/me/.ssh/id_rsa")).toBe(
      false
    );
    expect(
      await drawRequestAllowed(root, "file://attacker.example/share/a.png")
    ).toBe(false);
    expect(await drawRequestAllowed(root, "https://example.com/x.js")).toBe(
      false
    );
    for (const lib of [
      "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js",
      "https://unpkg.com/react@18.3.1/umd/react.production.min.js",
    ])
      expect(await drawRequestAllowed(root, lib)).toBe(true);
    expect(
      await drawRequestAllowed(
        root,
        "https://cdn.jsdelivr.net.example.com/x.js"
      )
    ).toBe(false);
    expect(await drawRequestAllowed(null, "file:///w/tip/index.html")).toBe(
      false
    );
  });

  it("from those hosts, only a library, sheet, font or picture fetched, nothing posted", async () => {
    const lib =
      "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js";
    expect(
      await drawRequestAllowed("/w", lib, {
        method: "GET",
        resourceType: "script",
      })
    ).toBe(true);
    expect(
      await drawRequestAllowed("/w", lib, {
        method: "POST",
        resourceType: "xhr",
      })
    ).toBe(false);
    expect(
      await drawRequestAllowed("/w", lib, {
        method: "GET",
        resourceType: "xhr",
      })
    ).toBe(false);
    expect(
      await drawRequestAllowed("/w", "https://fonts.gstatic.com/s/a.woff2", {
        method: "GET",
        resourceType: "font",
      })
    ).toBe(true);
  });
});

const { titleOfPage } = await import("./thumbnails");
describe("what a page calls itself", () => {
  it("its title, else its first heading, else nothing", () => {
    expect(
      titleOfPage(
        "<html><head><title>La Cocina de Rosa &amp; Co — Menú</title>"
      )
    ).toBe("La Cocina de Rosa & Co — Menú");
    expect(
      titleOfPage(
        "<title> </title><body><h1>Dog walking <em>in</em> Bristol</h1>"
      )
    ).toBe("Dog walking in Bristol");
    expect(titleOfPage("<body><p>no name</p></body>")).toBeNull();
  });
  it("passes over a template's slot never filled in", () => {
    expect(
      titleOfPage("<title>{{ title }}</title><h1>Bake sale flyer</h1>")
    ).toBe("Bake sale flyer");
    expect(titleOfPage("<title>${name} report</title>")).toBeNull();
  });
  it("keeps a title whose character reference is no character", () => {
    expect(titleOfPage("<title>Plan &#99999999; &#x41;</title>")).toBe(
      "Plan &#99999999; A"
    );
  });
});

const { inTurn } = await import("./thumbnails");
describe("the order pictures are drawn in", () => {
  it("draws the newest ask first, and never one every card stopped asking for", async () => {
    const order: string[] = [];
    let finishFirst = () => {};
    const first = inTurn(
      "k-first",
      () =>
        new Promise((resolve) => {
          order.push("first");
          finishFirst = () => resolve("first");
        })
    );
    const gone = new AbortController();
    const older = inTurn(
      "k-older",
      async () => {
        order.push("older");
        return "older";
      },
      gone.signal
    );
    const newer = inTurn("k-newer", async () => {
      order.push("newer");
      return "newer";
    });
    const kept = inTurn("k-kept", async () => {
      order.push("kept");
      return "kept";
    });
    gone.abort();
    expect(await older).toBeNull();
    finishFirst();
    expect(await Promise.all([first, newer, kept])).toEqual([
      "first",
      "newer",
      "kept",
    ]);
    expect(order).toEqual(["first", "kept", "newer"]);
  });
});

describe("a document's source found by name", () => {
  it("is drawn and read only when it really lies in the document's folder", async () => {
    // report-source is a link to a folder elsewhere.
    const dir = await folder(["report.pdf"]);
    const elsewhere = await folder(["report.html"]);
    await fs.symlink(elsewhere, path.join(dir, "report-source"));
    expect(await pageToDraw(path.join(dir, "report.pdf"))).toBeNull();
    // A form prints from <name>-source/document.html.
    const form = await folder(["invoice.pdf", "invoice-source/document.html"]);
    expect(await pageToDraw(path.join(form, "invoice.pdf"))).toMatchObject({
      page: path.join(form, "invoice-source", "document.html"),
    });
    // A real source folder beside it is drawn.
    const own = await folder(["report.pdf", "report-source/report.html"]);
    expect(await pageToDraw(path.join(own, "report.pdf"))).toMatchObject({
      page: path.join(own, "report-source", "report.html"),
    });
  });
});

const { pixelsOf } = await import("./thumbnails");
describe("a picture's size, from its header", () => {
  it("reads a PNG's and a JPEG's width and height", () => {
    const png = Buffer.alloc(24);
    png.writeUInt32BE(0x89504e47, 0);
    png.writeUInt32BE(6000, 16);
    png.writeUInt32BE(5000, 20);
    expect(pixelsOf(png)).toBe(30_000_000);
    // SOI, an APP0 of 16 bytes, then SOF0: precision, height 4000, width 3000.
    const jpeg = Buffer.from([
      0xff,
      0xd8,
      0xff,
      0xe0,
      0x00,
      0x10,
      ...Array(14).fill(0),
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      0x0f,
      0xa0,
      0x0b,
      0xb8,
      0,
      0,
      0,
    ]);
    expect(pixelsOf(jpeg)).toBe(12_000_000);
    expect(pixelsOf(Buffer.from("GIF89a"))).toBeNull();
  });
});
