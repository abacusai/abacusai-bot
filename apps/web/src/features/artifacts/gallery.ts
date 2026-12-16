import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";

export const artifactGalleryRows: ArtifactRow[] = /* @__PURE__ */ [
  ["file", "Weekly briefing", "/gallery/briefing.md"],
  ["file", "Research notes", "/gallery/research.txt"],
  ["file", "Project budget", "/gallery/budget.xlsx"],
  ["file", "Presentation", "/gallery/presentation.pptx"],
  ["link", "Documentation", "https://example.com/docs"],
  ["file", "Release report", "/gallery/release.pdf"],
].map(([kind, title, location], index) => ({
  id: `gallery-artifact-${index}`,
  kind: kind as ArtifactRow["kind"],
  title: title!,
  location: location!,
  toolName: "write_file",
  workspaceId: "workspace",
  sessionId: "review-prs",
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
}));

/** Performance fixture: the same card/preview implementation, 2000 handed-over pages. */
export const artifactStressRows: ArtifactRow[] = /* @__PURE__ */ Array.from(
  { length: 2000 },
  (_, index) => ({
    ...artifactGalleryRows[0]!,
    id: `stress-artifact-${index}`,
    title: `Artifact ${String(index).padStart(4, "0")}`,
    kind: "file",
    location: `/gallery/page-${index}/index.html`,
    toolName: "present_deliverable",
    updatedAt: new Date(Date.UTC(2026, 9, 1, 0, 0, 2000 - index)).toISOString(),
  })
);
