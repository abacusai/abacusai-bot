import JSZip from "jszip";
import { describe, expect, it } from "vitest";

import { buildDocx } from "./docx-export";
import { pageNumbersCss, sheetCss } from "./fonts";
import { pageFor } from "./page";

const pgSz = async (paper?: "A4" | "Letter") => {
  const doc = await buildDocx(
    [{ t: "p", runs: [{ text: "Optical disc drives" }] }] as never,
    paper as never
  );
  const xml = await (
    await JSZip.loadAsync(doc)
  )
    .file("word/document.xml")!
    .async("string");
  return /<w:pgSz[^>]*w:w="(\d+)"[^>]*w:h="(\d+)"/
    .exec(xml)!
    .slice(1)
    .map(Number);
};

describe("a document prints on the user's paper", () => {
  it("Word's sheet is US Letter for a US user and A4 for the rest", async () => {
    expect(await pgSz("Letter")).toEqual([12240, 15840]);
    expect(await pgSz("A4")).toEqual([11906, 16838]);
  });

  it("the PDF prints on that sheet, laid out at its width", () => {
    const letter = pageFor({
      bleed: false,
      landscape: false,
      paper: "Letter",
    } as never);
    expect(letter.print).toMatchObject({
      pageSize: "Letter",
      cssPageNumbers: true,
    });
    expect(letter.window.width).toBe(672);
    expect(
      pageFor({ bleed: false, landscape: false, paper: "A4" } as never).window
        .width
    ).toBe(650);
    expect(
      pageFor({ bleed: true, landscape: true, paper: "Letter" } as never)
    ).toMatchObject({
      print: { pageSize: "Letter", fullBleed: true, landscape: true },
      window: { width: 1056, height: 816 },
    });
    expect(pageNumbersCss("Letter")).toContain("size: letter");
    // A page with its own size keeps it: the later rule names none.
    expect(pageNumbersCss("Letter", true)).not.toMatch(/[{;]\s*size:/);
  });

  it("a poster and a certificate fill the Letter sheet to its edge", () => {
    expect(sheetCss("Letter")).toContain(
      ".poster { width: 8.5in; height: 11in; }"
    );
    expect(sheetCss("Letter")).toContain(
      ".certificate { width: 11in; height: 8.5in; }"
    );
  });
});
