// @vitest-environment jsdom
import { expect, it } from "vitest";

import { unsupportedNumbers } from "./faithful";
import { applySums } from "./sums";

// Live invoice (16 Dec): an 18% GST split into CGST and SGST, as the guide
// shows it. The page check dropped the 9% rows, the summary printed the
// whole GST on each, and the amount in words was empty.
it("an Indian invoice prints each half of its GST, the total in words, and passes the number check", () => {
  const request =
    "Make an invoice: 2 office chairs at ₹4,500 each, 3 desk lamps at ₹1,200 each, 1 filing cabinet at ₹8,750. 18% GST split into CGST and SGST.";
  document.documentElement.setAttribute("lang", "en-IN");
  document.body.innerHTML = `
    <table data-currency="INR">
      <tr data-qty="2" data-unit="4500"><td>Chair</td><td data-cell="unit"></td><td data-cell="amount"></td></tr>
      <tr data-qty="3" data-unit="1200"><td>Lamp</td><td data-cell="unit"></td><td data-cell="amount"></td></tr>
      <tr data-amount="8750"><td>Cabinet</td><td></td><td data-cell="amount"></td></tr>
      <tr data-role="subtotal"><td colspan="2">Taxable value</td><td data-cell="amount"></td></tr>
      <tr data-role="tax" data-pct="9"><td colspan="2">CGST @ 9%</td><td data-cell="amount"></td></tr>
      <tr data-role="tax" data-pct="9"><td colspan="2">SGST @ 9%</td><td data-cell="amount"></td></tr>
      <tr><td colspan="2">Total GST @ 18%</td><td data-ref="tax"></td></tr>
      <tr data-role="total"><td colspan="2">Grand total</td><td data-cell="amount"></td></tr>
    </table>
    <table class="data">
      <tr><td>CGST</td><td>9%</td><td data-ref="tax"></td></tr>
      <tr><td>Total tax (GST)</td><td>18%</td><td data-ref="tax"></td></tr>
    </table>
    <p>Indian Rupees <b data-words="total"></b> only.</p>`;
  const sums = applySums(document, { totalMarks: null });
  const refs = Array.from(document.querySelectorAll('[data-ref="tax"]'));
  expect(refs.map((r) => r.textContent)).toEqual([
    "₹3,843.00",
    "₹1,921.50",
    "₹3,843.00",
  ]);
  expect(sums.problems).toEqual([]);
  expect(document.querySelector("[data-words]")!.textContent).toBe(
    "Twenty-Five Thousand One Hundred Ninety-Three"
  );
  expect(
    unsupportedNumbers(document.body.textContent ?? "", {
      brief: request,
      computed: sums.computed,
      today: "Wednesday 16 December 2026",
    })
  ).toEqual([]);
});

// Narrow: only an even split of a rate the user gave, and only as a rate.
it("a half of a given rate passes only as a rate, and nothing else is vouched for", () => {
  const ctx = {
    brief: "Invoice for 3 lamps at ₹1,200 each, 18% GST.",
    computed: [],
    today: "Wednesday 16 December 2026",
  };
  expect(unsupportedNumbers("CGST 9% and SGST 9%", ctx)).toEqual([]);
  expect(unsupportedNumbers("IGST 18%", ctx)).toEqual([]);
  expect(unsupportedNumbers("Service tax 6%", ctx)).toEqual(["6"]);
  expect(unsupportedNumbers("Delivery ₹9 and 4.5%", ctx)).toEqual(["4.5"]);
  expect(unsupportedNumbers("Chair ₹900", ctx)).toEqual(["900"]);
});
