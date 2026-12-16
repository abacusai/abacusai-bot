/**
 * A request that got no answer holds back only the findings it could cause:
 * an offline font sheet, or an analytics script the page's own code never
 * needed, does not hide a button the page never wired.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, session: {} }));
vi.mock("../../agent-tools/static-server", () => ({ listServed: () => [] }));

const { heldBack } = await import("./page-check");

const found = [
  { kind: "dead" },
  { kind: "script" },
  { kind: "unstyled" },
  { kind: "sideways@390" },
];
const kinds = (failed: Array<[string, string]>, scriptNeeded = true) =>
  heldBack(found, new Map(failed), scriptNeeded).map((p) => p.kind);

describe("held back by a request that got no answer", () => {
  it("is nothing when every request was answered", () => {
    expect(kinds([])).toEqual(["dead", "script", "unstyled", "sideways@390"]);
  });

  it("is the code findings when a script or the page's own fetch failed", () => {
    expect(kinds([["https://cdn.example/lib.js", "script"]])).toEqual([
      "unstyled",
      "sideways@390",
    ]);
    expect(kinds([["Failed to fetch", "xhr"]])).toEqual([
      "unstyled",
      "sideways@390",
    ]);
  });

  it("is only the look when a stylesheet failed: a dead button still stands", () => {
    expect(kinds([["https://fonts.example/css", "stylesheet"]])).toEqual([
      "dead",
      "script",
      "sideways@390",
    ]);
  });

  it("is nothing for a script the page did not need: its own code ran without an error", () => {
    expect(kinds([["https://ads.example/tag.js", "script"]], false)).toEqual([
      "dead",
      "script",
      "unstyled",
      "sideways@390",
    ]);
  });
});
