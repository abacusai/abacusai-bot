// @vitest-environment jsdom
import { expect, it } from "vitest";

import { unsupportedNumbers, workedFrom } from "./faithful";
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
      worked: workedFrom(request),
      today: "Wednesday 16 December 2026",
    })
  ).toEqual([]);
});

it("an invented unit price vouches for neither its line nor the total, and a credit's words say minus", () => {
  document.documentElement.setAttribute("lang", "en-GB");
  document.body.innerHTML = `
    <table data-currency="GBP">
      <tr data-qty="2" data-unit="35"><td>Cake</td><td data-cell="unit"></td><td data-cell="amount"></td></tr>
      <tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr>
    </table>`;
  const sums = applySums(document, { totalMarks: null, briefNumbers: [2] });
  expect(sums.computed).not.toContain(70);
  document.body.innerHTML = `
    <table data-currency="GBP">
      <tr data-amount="-50.29"><td>Refund</td><td data-cell="amount"></td></tr>
      <tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr>
    </table>
    <p data-words="total"></p>`;
  applySums(document, { totalMarks: null });
  expect(document.querySelector("[data-words]")!.textContent).toBe(
    "Minus Fifty and 29/100"
  );
});

it("certifies an invoice only from given quantities and rates, and sends back a row that says another rate", () => {
  document.documentElement.setAttribute("lang", "en-GB");
  document.body.innerHTML = `
    <table data-currency="USD">
      <tr data-qty="3" data-unit="100"><td>Desk</td><td data-cell="unit"></td><td data-cell="amount"></td></tr>
      <tr data-role="tax" data-pct="10"><td>Tax 5%</td><td data-cell="amount"></td></tr>
      <tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr>
    </table>`;
  const sums = applySums(document, { totalMarks: null, briefNumbers: [100] });
  for (const v of [300, 30, 330]) expect(sums.computed).not.toContain(v);
  expect(sums.problems.join(" ")).toMatch(/says 5% but has data-pct="10"/);
});

it("writes a yen total without cents", () => {
  document.documentElement.setAttribute("lang", "en-GB");
  document.body.innerHTML = `
    <table data-currency="JPY">
      <tr data-amount="1234"><td>Tea</td><td data-cell="amount"></td></tr>
      <tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr>
    </table>
    <p data-words="total"></p>`;
  applySums(document, { totalMarks: null });
  expect(document.querySelector("[data-words]")!.textContent).toBe(
    "One Thousand Two Hundred Thirty-Four"
  );
});
