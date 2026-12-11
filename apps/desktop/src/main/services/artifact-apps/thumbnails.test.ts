import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "thumbs-"));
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
  it("its own folder, inline data and a few font and library hosts only", () => {
    const root = "/w/tip";
    expect(drawRequestAllowed(root, "file:///w/tip/index.html")).toBe(true);
    expect(drawRequestAllowed(root, "file:///w/tip/css/app.css")).toBe(true);
    expect(drawRequestAllowed(root, "data:image/png;base64,AA")).toBe(true);
    expect(
      drawRequestAllowed(root, "https://fonts.gstatic.com/s/inter.woff2")
    ).toBe(true);
    expect(drawRequestAllowed(root, "file:///w/notes.txt")).toBe(false);
    expect(drawRequestAllowed(root, "file:///home/me/.ssh/id_rsa")).toBe(false);
    expect(
      drawRequestAllowed(root, "file://attacker.example/share/a.png")
    ).toBe(false);
    expect(drawRequestAllowed(root, "https://example.com/x.js")).toBe(false);
    for (const lib of [
      "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js",
      "https://unpkg.com/react@18.3.1/umd/react.production.min.js",
    ])
      expect(drawRequestAllowed(root, lib)).toBe(true);
    expect(
      drawRequestAllowed(root, "https://cdn.jsdelivr.net.example.com/x.js")
    ).toBe(false);
    expect(drawRequestAllowed(null, "file:///w/tip/index.html")).toBe(false);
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
