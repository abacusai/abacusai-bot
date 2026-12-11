import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { describe, expect, it } from "vitest";

import {
  artifactSections,
  cardTime,
  chatsWithArtifacts,
  dateBucket,
  listedArtifacts,
  itemFormat,
  mergeFormats,
  showOf,
  shownChips,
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

describe("which chip a thing is under", () => {
  it("puts pages, documents, images and links each under their own", () => {
    expect(showOf(row("/w/tip/index.html"))).toBe("pages");
    for (const file of ["r.pdf", "r.docx", "d.pptx", "s.xlsx", "n.md", "t.txt"])
      expect(showOf(row(`/w/${file}`))).toBe("documents");
    expect(showOf(row("/w/logo.png"))).toBe("images");
    expect(showOf(row("https://example.com"))).toBe("links");
    expect(showOf(row("/w/song.mp3"))).toBeNull();
  });

  it("puts a page the chat served on this computer under pages, never links", () => {
    // Mac: three served sites sat under Links, badged "Web".
    for (const url of [
      "http://127.0.0.1:41234/menu.html",
      "http://localhost:3000/",
      "http://[::1]:8080/index.html",
    ]) {
      expect(showOf(row(url))).toBe("pages");
      expect(itemFormat(row(url))).toBe("page");
    }
    expect(showOf(row("https://127.0.0.1.example.com/"))).toBe("links");
  });
});

describe("what the page lists", () => {
  it("drops a page's local preview link and a helper script beside what the chat made", () => {
    const page = row("/w/card/index.html");
    const preview = row("http://127.0.0.1:41234/");
    const helper = row("/w/make_images.py");
    const found = row("https://example.com/guide");
    expect(listedArtifacts([page, preview, helper, found])).toEqual([
      page,
      found,
    ]);
  });

  it("keeps a script when the chat only found links beside it", () => {
    const script = row("/w/rename_photos.py", { sessionId: "s4" });
    const found = row("https://docs.python.org/3/library/os.html", {
      sessionId: "s4",
    });
    expect(listedArtifacts([script, found])).toEqual([script, found]);
  });

  it("keeps a script a chat made on its own, and a preview with no page", () => {
    const script = row("/w/backup.sh", { sessionId: "s2" });
    const preview = row("http://localhost:3000/", { sessionId: "s3" });
    expect(listedArtifacts([script, preview])).toEqual([script, preview]);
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

  it("All shows what was made, newest first, never links", () => {
    expect(viewArtifacts([page, pdf, link], sources, {})).toEqual([pdf, page]);
  });

  it("a chip, one chat, and words narrow it", () => {
    expect(
      viewArtifacts([page, pdf, link], sources, { show: "links" })
    ).toEqual([link]);
    expect(viewArtifacts([page, pdf, link], sources, { from: "s2" })).toEqual([
      pdf,
    ]);
    expect(viewArtifacts([page, pdf, link], sources, { q: "cafe" })).toEqual([
      page,
    ]);
  });

  it("shows a chip only when it has something", () => {
    expect(shownChips([page, pdf])).toEqual(["pages", "documents"]);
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
