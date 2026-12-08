// @vitest-environment jsdom
/**
 * "34 %" never breaks between the number and its sign (Mac es, 8 Dec: "(34"
 * ended a line and "%)" began the next).
 */
import { describe, expect, it } from "vitest";

import { keepPercentWithNumber } from "./layout";

describe("keepPercentWithNumber", () => {
  it("keeps the sign with its number in text, tables and legends", () => {
    document.body.innerHTML = `<p>Las panes (34 %) y la bollería (27  %).</p>
      <table><tr><td>Cafés</td><td>12 %</td></tr></table>
      <ul><li>Otros 6 %</li></ul><p>Turkish %34 and plain 50% stay.</p>`;
    keepPercentWithNumber(document);
    const text = document.body.textContent!;
    expect(text).toContain("(34\u00a0%)");
    expect(text).toContain("(27\u00a0%)");
    expect(text).toContain("12\u00a0%");
    expect(text).toContain("6\u00a0%");
    expect(text).toContain("%34 and plain 50% stay");
    expect(text).not.toMatch(/\d %/);
  });
});
