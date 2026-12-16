import type {
  ArtifactRow,
  SessionRow,
  RoutineRow,
  BotRow,
} from "@abacus-ai/contract/contract/rows";
import { describe, it, expect } from "vitest";

import {
  sourceFor,
  artifactTarget,
  dirname,
  typeOf,
  viewArtifacts,
} from "./data";
const artifact = {
  id: "a",
  sessionId: "s",
  workspaceId: "w",
  kind: "file",
  title: "résumé",
  location: "/a.txt",
  updatedAt: "2026-01-01",
} as ArtifactRow;
const session = {
  id: "s",
  workspaceId: "w",
  label: "Daily dispatch",
  routineId: "r",
  owner: null,
} as SessionRow;
const routine = { id: "r", name: "Briefing", botId: "b" } as RoutineRow;
describe("artifact provenance and bounded cards", () => {
  it("R5-T14 names a routine's artifact by the routine and searches session labels", () => {
    const source = sourceFor(
      artifact,
      [session],
      [routine],
      [{ id: "b", name: "Ada" } as BotRow],
      []
    );
    expect(source.label).toBe("Briefing");
    const sources = new Map([["a", source]]);
    expect(viewArtifacts([artifact], sources, { q: "daily dispatch" })).toEqual(
      [artifact]
    );
    expect(viewArtifacts([artifact], sources, { q: "resume" })).toEqual([
      artifact,
    ]);
  });
  it("R5-T14 routes routine artifacts to the report", () => {
    expect(
      artifactTarget(sourceFor(artifact, [session], [routine], [], []), "s")
    ).toEqual({
      to: "/routines/$routineId",
      params: { routineId: "r" },
      search: { run: "s" },
    });
    expect(artifactTarget(sourceFor(artifact, [], [], [], []), "s")).toBeNull();
  });
});

describe("the sidebar's By type", () => {
  const row = (id: string, sessionId: string, kind: string, location: string) =>
    ({ ...artifact, id, sessionId, kind, location }) as ArtifactRow;
  const page = row("page", "s", "file", "/menu.html");
  const game = row("game", "s", "file", "/snake.html");
  const deck = row("deck", "s", "file", "/pitch.pptx");
  const pdf = row("pdf", "t", "file", "/flyer.pdf");
  const zip = row("zip", "t", "file", "/site.zip");
  const picture = row("picture", "t", "image", "/logo.png");
  const link = row("link", "t", "link", "https://example.com");
  const rows = [page, game, deck, pdf, zip, picture, link];
  const sources = new Map(
    rows.map((a) => [a.id, { label: "", sessionLabel: "Café menu" }])
  );
  const typeOfRow = (a: ArtifactRow) => typeOf(a, [], a.id === "game");

  it("types a card as its badge does: slides apart, any other file a document", () => {
    expect(rows.map(typeOfRow)).toEqual([
      "pages",
      "apps",
      "slides",
      "documents",
      "documents",
      "images",
      "links",
    ]);
    // A deck also printed as a PDF is a deck.
    expect(typeOf(pdf, [row("d", "t", "file", "/flyer.pptx")])).toBe("slides");
  });

  it("filters by type, with a chat and with the words searched for", () => {
    const ids = (view: Parameters<typeof viewArtifacts>[2]) =>
      viewArtifacts(rows, sources, view, typeOfRow).map((a) => a.id);
    expect(ids({ type: "documents" }).toSorted()).toEqual(["pdf", "zip"]);
    expect(ids({ type: "documents", from: "s" })).toEqual([]);
    expect(ids({ type: "apps", from: "s" })).toEqual(["game"]);
    expect(ids({ type: "pages", q: "cafe" })).toEqual(["page"]);
    expect(ids({ type: "pages", q: "flyer" })).toEqual([]);
  });
});

describe("a file's folder", () => {
  it("keeps a drive's or a share's root separator, either slash", () => {
    expect(dirname("C:\\report.pdf")).toBe("C:\\");
    expect(dirname("C:/report.pdf")).toBe("C:/");
    expect(dirname("\\\\server\\share\\report.pdf")).toBe(
      "\\\\server\\share\\"
    );
    expect(dirname("//server/share/report.pdf")).toBe("//server/share/");
    expect(dirname("C:\\work\\report.pdf")).toBe("C:\\work");
    expect(dirname("\\\\server\\share\\docs\\report.pdf")).toBe(
      "\\\\server\\share\\docs"
    );
    expect(dirname("/home/me/report.pdf")).toBe("/home/me");
    expect(dirname("/report.pdf")).toBe("/");
  });
});
