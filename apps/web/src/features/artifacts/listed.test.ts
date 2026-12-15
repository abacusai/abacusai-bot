import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { describe, expect, it } from "vitest";

import { isHandedOver, oneCardEach, shownRows, withNames } from "./listed";

const row = (id: string, sessionId: string, title: string) =>
  ({ id, sessionId, title, location: `/w/${id}/index.html` }) as ArtifactRow;

describe("a card's name", () => {
  it("is what the page calls itself, unless pages of several chats share it", () => {
    const rows = [
      row("a", "s1", "Tip calculator"),
      row("b", "s2", "Rota page"),
      row("c", "s3", "Garden planner"),
    ];
    const titles: Record<string, string> = {
      a: "Split the bill",
      b: "Vite + React",
      c: "Vite + React",
    };
    expect(withNames(rows, (r) => [titles[r.id]]).map((r) => r.name)).toEqual([
      "Split the bill",
      "Rota page",
      "Garden planner",
    ]);
  });

  it("keeps a title one chat's pages share", () => {
    const rows = [row("a", "s1", "menu"), row("b", "s1", "menu v2")];
    expect(
      withNames(rows, () => ["La Cocina de Rosa"]).map((r) => r.name)
    ).toEqual(["La Cocina de Rosa", "La Cocina de Rosa"]);
  });
});

describe("what the page lists", () => {
  const at = (
    location: string,
    handedOver: boolean | undefined,
    sessionId = "s1"
  ) =>
    ({
      id: `${sessionId}::${location}`,
      sessionId,
      location,
      handedOver,
    }) as ArtifactRow;

  it("is what the ledger marks handed over (a row from a host that marks nothing counts)", () => {
    expect(isHandedOver(at("/w/notes.docx", true))).toBe(true);
    expect(isHandedOver(at("/w/make_chart.py", false))).toBe(false);
    expect(isHandedOver(at("/w/old.html", undefined))).toBe(true);
  });

  it("keeps a page an older ledger marked edited after it was handed over", () => {
    // 1.1.23 stored present then edit as one row with the tool "edit".
    const edited = at("/w/menu/index.html", false);
    const helper = at("/w/build/check.html", false);
    expect(
      shownRows([edited, helper], (a) => a.location === "/w/menu/index.html")
    ).toEqual([edited]);
  });

  it("shows every row of a file one chat handed over, so it is one card with the others", () => {
    const handed = at("/w/menu/index.html", true, "s1");
    const editedElsewhere = at("/w/menu/index.html", false, "s2");
    const script = at("/w/make_logo.py", false, "s2");
    expect(shownRows([handed, editedElsewhere, script], () => false)).toEqual([
      handed,
      editedElsewhere,
    ]);
  });
});

describe("one thing, one card", () => {
  const at = (
    id: string,
    sessionId: string,
    kind: string,
    location: string,
    updatedAt: string
  ) => ({ id, sessionId, kind, location, updatedAt }) as ArtifactRow;

  it("one file handed over in two chats is one card, from the chat that last handed it over", () => {
    const first = at(
      "a",
      "s1",
      "file",
      "/w/menu/index.html",
      "2026-12-15T09:00:00Z"
    );
    const again = at(
      "b",
      "s2",
      "file",
      "/w/menu/index.html",
      "2026-12-15T10:00:00Z"
    );
    expect(oneCardEach([first, again], () => null)).toEqual([again]);
  });

  it("an address served here is its page file's card, dated by its newest hand-over", () => {
    const file = at(
      "f",
      "s1",
      "file",
      "/w/menu/index.html",
      "2026-12-15T09:00:00Z"
    );
    const served = at(
      "u",
      "s1",
      "link",
      "http://127.0.0.1:38777/",
      "2026-12-15T09:01:00Z"
    );
    const other = at(
      "o",
      "s2",
      "link",
      "http://127.0.0.1:39775/",
      "2026-12-15T08:00:00Z"
    );
    const web = at(
      "w",
      "s2",
      "link",
      "https://example.com/",
      "2026-12-15T08:00:00Z"
    );
    const pages: Record<string, string> = {
      u: "/w/menu/index.html",
      o: "/w/yoga/index.html",
    };
    expect(oneCardEach([file, served, other, web], (a) => pages[a.id])).toEqual(
      [{ ...file, updatedAt: served.updatedAt }, other, web]
    );
  });

  it("keeps an address the host cannot place as its own card", () => {
    const file = at(
      "f",
      "s1",
      "file",
      "/w/menu/index.html",
      "2026-12-15T09:00:00Z"
    );
    const served = at(
      "u",
      "s1",
      "link",
      "http://127.0.0.1:38777/",
      "2026-12-15T09:00:00Z"
    );
    expect(oneCardEach([file, served], () => null)).toEqual([file, served]);
  });
});
