// @vitest-environment jsdom
/**
 * A number nobody gave, in a table cell, empties that cell: removing it moved
 * the next cells under the wrong headings (live, 7 Dec: weekly revenue
 * printed under "Transactions").
 */
import { describe, expect, it } from "vitest";

import { dropNumbers } from "./drop";

describe("dropNumbers in a table", () => {
  it("empties the cell, so every other value stays under its own heading", () => {
    document.body.innerHTML = `<table>
      <tr><th>Week</th><th>Transactions</th><th>Revenue</th></tr>
      <tr><td>Week 1</td><td>412</td><td>₹1,78,200</td></tr></table>`;
    dropNumbers(document, ["412"]);
    const rows = [...document.querySelectorAll("tr")].map((r) =>
      [...r.cells].map((c) => c.textContent)
    );
    expect(rows).toEqual([
      ["Week", "Transactions", "Revenue"],
      ["Week 1", "", "₹1,78,200"],
    ]);
  });
});
