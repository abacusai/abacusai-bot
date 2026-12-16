import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { describe, expect, it } from "vitest";

import {
  artifactSections,
  cardTime,
  chatsWithArtifacts,
  dateBucket,
  itemFormat,
  kindOf,
  mergeFormats,
  viewArtifacts,
  type ArtifactSource,
} from "./data";

let n = 0;
const row = (location: string, extra: Partial<ArtifactRow> = {}): ArtifactRow =>
  ({
    id: `a${++n}`,
    sessionId: "s1",
    workspaceId: "w",
    kind: /^https?:/.test(location)
      ? "link"
      : /\.(png|jpg)$/.test(location)
        ? "image"
        : "file",
    title: location.split("/").at(-1),
    location,
    toolName: "present_deliverable",
    createdAt: "2026-12-07T10:00:00Z",
    updatedAt: "2026-12-07T10:00:00Z",
    ...extra,
  }) as ArtifactRow;
const sourceOf = (label: string) =>
  ({ label, sessionLabel: label }) as ArtifactSource;

describe("a page served on this computer", () => {
  it("is a page, never a web address", () => {
    // Mac: three served sites sat under Links, badged "Web".
    for (const url of [
      "http://127.0.0.1:41234/menu.html",
      "http://localhost:3000/",
      "http://[::1]:8080/index.html",
    ])
      expect(itemFormat(row(url))).toBe("page");
    expect(itemFormat(row("https://127.0.0.1.example.com/"))).toBe("web");
  });
});

describe("the page's view", () => {
  const page = row("/w/menu.html", {
    sessionId: "s1",
    updatedAt: "2026-12-07T09:00:00Z",
  });
  const pdf = row("/w/rota.pdf", {
    sessionId: "s2",
    updatedAt: "2026-12-07T10:00:00Z",
  });
  const link = row("https://example.com", { sessionId: "s1" });
  const sources = new Map([
    [page.id, sourceOf("Web menu for my café")],
    [pdf.id, sourceOf("Weekly staff rota")],
    [link.id, sourceOf("Web menu for my café")],
  ]);

  it("shows every row it is given, newest first", () => {
    expect(viewArtifacts([page, pdf, link], sources, {})).toEqual([
      pdf,
      link,
      page,
    ]);
  });

  it("one chat and words narrow it", () => {
    expect(viewArtifacts([page, pdf, link], sources, { from: "s2" })).toEqual([
      pdf,
    ]);
    expect(viewArtifacts([page, pdf, link], sources, { q: "cafe" })).toEqual([
      link,
      page,
    ]);
  });

  it("lists the chats that made something, newest first, with counts", () => {
    expect(
      chatsWithArtifacts(
        [page, pdf, row("/w/b.html", { updatedAt: "2026-12-07T08:00:00Z" })],
        sources
      ).map((c) => `${c.label}:${c.count}`)
    ).toEqual(["Weekly staff rota:1", "Web menu for my café:2"]);
  });
});

describe("date sections and card times", () => {
  // Thursday 10 December 2026.
  const now = new Date(2026, 11, 10, 15, 0);
  const at = (days: number, hour = 10) =>
    new Date(2026, 11, 10 - days, hour, 30).toISOString();

  it("cuts into today, yesterday, this calendar week, last week, then months", () => {
    // Weeks start on Monday in Britain.
    expect(dateBucket(at(0), now, "en-GB")).toBe("today");
    expect(dateBucket(at(1), now, "en-GB")).toBe("yesterday");
    expect(dateBucket(at(3), now, "en-GB")).toBe("thisWeek");
    expect(dateBucket(at(4), now, "en-GB")).toBe("lastWeek");
    expect(dateBucket(at(10), now, "en-GB")).toBe("lastWeek");
    expect(dateBucket(at(11), now, "en-GB")).toBe("2026-11");
    // On Sunday in the United States.
    expect(dateBucket(at(4), now, "en-US")).toBe("thisWeek");
    expect(dateBucket(at(5), now, "en-US")).toBe("lastWeek");
    expect(dateBucket(at(11), now, "en-US")).toBe("lastWeek");
    expect(dateBucket(at(12), now, "en-US")).toBe("2026-11");
  });

  it("on a Monday, last Friday is last week, not this week", () => {
    const monday = new Date(2026, 11, 7, 9, 0);
    const friday = new Date(2026, 11, 4, 10, 0).toISOString();
    expect(dateBucket(friday, monday, "es-ES")).toBe("lastWeek");
    expect(cardTime(friday, monday, "en-GB")).toBe("4 Dec");
  });

  it("groups rows that are already newest first", () => {
    const rows = [0, 0, 1, 9].map((d) => row("/w/x.pdf", { updatedAt: at(d) }));
    expect(
      artifactSections(rows, now, "en-GB").map(
        (s) => `${s.bucket}:${s.rows.length}`
      )
    ).toEqual(["today:2", "yesterday:1", "lastWeek:1"]);
  });

  it("says a time today, a weekday this week, a date after", () => {
    expect(cardTime(at(0), now, "en-US")).toMatch(/10:30/);
    expect(cardTime(at(3), now, "en-US")).toBe("Mon");
    expect(cardTime(at(20), now, "en-US")).toBe("Nov 20");
  });
});

describe("one card per thing", () => {
  it("makes a PDF and its Word file one card, with the Word file as its twin", () => {
    const pdf = row("/w/report.pdf", { sessionId: "s5" });
    const docx = row("/w/report.docx", { sessionId: "s5" });
    const other = row("/w/other.pdf", { sessionId: "s5" });
    const { rows, twins } = mergeFormats([docx, pdf, other]);
    expect(rows).toEqual([pdf, other]);
    expect(twins.get(pdf.id)).toEqual([docx]);
  });

  it("keeps the same name from two chats as two cards", () => {
    const a = row("/w/report.pdf", { sessionId: "s6" });
    const b = row("/w/report.docx", { sessionId: "s7" });
    expect(mergeFormats([a, b]).rows).toEqual([a, b]);
  });
});

describe("itemFormat", () => {
  const file = (location: string) => ({ kind: "file" as const, location });
  it("names what a card in several formats was made as, never its printed PDF", () => {
    expect(itemFormat(file("/w/deck.pdf"), [file("/w/deck.pptx")])).toBe(
      "slides"
    );
    expect(itemFormat(file("/w/report.pdf"), [file("/w/report.docx")])).toBe(
      "word"
    );
    // A deck also saved as a document is a deck.
    expect(
      itemFormat(file("/w/deck.pdf"), [
        file("/w/deck.docx"),
        file("/w/deck.pptx"),
      ])
    ).toBe("slides");
    // One format only: that format, a PDF too.
    expect(itemFormat(file("/w/scan.pdf"))).toBe("pdf");
    expect(itemFormat(file("/w/deck.pptx"))).toBe("slides");
  });
});

describe("a card's badge", () => {
  it("names what the item is: page, app, document, slides, image, link, else file", () => {
    const kind = (location: string, app = false) =>
      kindOf(itemFormat(row(location)), app);
    expect(kind("/w/menu/index.html")).toBe("page");
    expect(kind("/w/tip/index.html", true)).toBe("app");
    for (const file of ["n.docx", "r.pdf", "s.xlsx", "n.md"])
      expect(kind(`/w/${file}`)).toBe("document");
    expect(kind("/w/d.pptx")).toBe("slides");
    // A deck's card opens its PDF; the badge still says what it was made as.
    expect(kindOf(itemFormat(row("/w/d.pdf"), [row("/w/d.pptx")]))).toBe(
      "slides"
    );
    expect(kind("/w/logo.png")).toBe("image");
    expect(kind("https://example.com/")).toBe("link");
    expect(kind("http://127.0.0.1:4000/")).toBe("page");
    expect(kind("/w/song.mp3")).toBe("file");
  });

  it("a spreadsheet and its PDF are one card", () => {
    const xlsx = row("/w/budget.xlsx");
    const pdf = row("/w/budget.pdf");
    expect(mergeFormats([xlsx, pdf]).rows).toEqual([pdf]);
    expect(itemFormat(pdf, [xlsx])).toBe("spreadsheet");
  });
});
