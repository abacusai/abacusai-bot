import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { describe, expect, it } from "vitest";

import { isBuiltPage, onePerPage, withNames } from "./listed";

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
  const at = (location: string, toolName: string, kind = "file") =>
    ({ kind, location, toolName }) as ArtifactRow;

  it("lists the pages a chat handed over, a page file or one it served here", () => {
    expect(isBuiltPage(at("/w/menu/index.html", "present_deliverable"))).toBe(
      true
    );
    expect(
      isBuiltPage(at("http://127.0.0.1:41234/", "present_deliverable", "link"))
    ).toBe(true);
    // A row stored before rows named their tool is read with none.
    expect(isBuiltPage(at("/w/old/index.html", ""))).toBe(true);
    // A design or an app the desktop's own tools built.
    expect(isBuiltPage(at("/w/plan.html", "agent-tools_design"))).toBe(true);
  });

  it("leaves documents, pictures, web addresses and work along the way in the chat", () => {
    for (const row of [
      at("/w/notes.docx", "present_deliverable"),
      at("/w/rota.pdf", "agent-tools_pdf"),
      at("/w/logo.png", "present_deliverable", "image"),
      at("https://example.com/", "present_deliverable", "link"),
      // A page it only wrote, or its own served page it only visited.
      at("/w/build/check.html", "write"),
      at("/w/menu/index.html", "edit"),
      at("http://127.0.0.1:41234/", "browser_navigate", "link"),
    ])
      expect(isBuiltPage(row)).toBe(false);
  });
});

describe("one page, one card", () => {
  const at = (id: string, sessionId: string, kind: string, location: string) =>
    ({ id, sessionId, kind, location }) as ArtifactRow;

  it("shows a served address as its file's card when the chat handed over both", () => {
    const file = at("f", "s1", "file", "/w/menu/index.html");
    const served = at("u", "s1", "link", "http://127.0.0.1:38777/");
    const other = at("o", "s2", "link", "http://127.0.0.1:39775/");
    const pages: Record<string, string> = {
      u: "/w/menu/index.html",
      o: "/w/yoga/index.html",
    };
    // Another chat's address, or one whose file was never handed over, stays.
    expect(onePerPage([file, served, other], (a) => pages[a.id])).toEqual([
      file,
      other,
    ]);
    // An address the host cannot place stays too.
    expect(onePerPage([file, served], () => null)).toEqual([file, served]);
  });
});
