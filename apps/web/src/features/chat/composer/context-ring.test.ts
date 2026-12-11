import { describe, expect, it } from "vitest";

import { shownFigure } from "./context-ring";

const deepseek = { tokens: 36_100, cap: 144_000, model: "deepseek" };

describe("shownFigure", () => {
  it("shows the chat's count for the model it was counted on", () => {
    expect(shownFigure(deepseek, "deepseek", undefined)).toBe(deepseek);
    // Back on that model: the count again, whatever was measured meanwhile.
    expect(shownFigure(deepseek, "deepseek", { tokens: 1, cap: 2 })).toBe(
      deepseek
    );
  });

  it("a chat set to another model shows the measure taken when it opened", () => {
    expect(
      shownFigure(deepseek, "gemini", { tokens: 40_000, cap: 144_000 })
    ).toEqual({ tokens: 40_000, cap: 144_000, model: "gemini" });
  });

  it("while that is measured, or when it cannot be, the last count stays", () => {
    expect(shownFigure(deepseek, "gemini", undefined)).toBe(deepseek);
    expect(shownFigure(deepseek, "gemini", null)).toBe(deepseek);
  });

  it("a chat from before the ring: its measure, else nothing", () => {
    expect(shownFigure(null, "deepseek", { tokens: 9, cap: 10 })).toEqual({
      tokens: 9,
      cap: 10,
      model: "deepseek",
    });
    expect(shownFigure(null, "deepseek", null)).toBeNull();
  });
});
