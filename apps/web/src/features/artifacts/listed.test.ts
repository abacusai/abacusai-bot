import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { describe, expect, it } from "vitest";

import { withNames } from "./listed";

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
