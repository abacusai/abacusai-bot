import type {
  ArtifactRow,
  SessionRow,
  RoutineRow,
  BotRow,
} from "@abacus-ai/contract/contract/rows";
import { describe, it, expect } from "vitest";

import { sourceFor, artifactTarget, viewArtifacts } from "./data";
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
  it("R5-T14 separates routine display from bot provenance and searches session labels", () => {
    const source = sourceFor(
      artifact,
      [session],
      [routine],
      [{ id: "b", name: "Ada" } as BotRow],
      []
    );
    expect(source.label).toBe("Briefing");
    expect(source.botIds).toEqual(["b"]);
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
