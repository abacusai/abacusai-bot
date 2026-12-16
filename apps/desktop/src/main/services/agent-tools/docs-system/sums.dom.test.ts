// @vitest-environment jsdom
import { expect, it } from "vitest";

import { unsupportedNumbers } from "./faithful";
import { applySums, dropPriceNotes } from "./sums";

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

it("a cell hook the app does not know is sent back, not left empty", () => {
  document.documentElement.setAttribute("lang", "en-IN");
  document.body.innerHTML = `
    <table data-currency="INR">
      <tr data-qty="2" data-unit="4500"><td>Chair</td><td data-cell="amount"></td><td data-cell="tax-half"></td></tr>
      <tr data-role="total"><td>Total</td><td data-cell="amount"></td><td data-cell="gross"></td></tr>
    </table>`;
  const sums = applySums(document, { totalMarks: null });
  expect(sums.problems.map((p) => p.split(" ")[0])).toEqual([
    'data-cell="tax-half"',
    'data-cell="gross"',
  ]);
});

it("a menu price with no figure goes, a real one stays", () => {
  document.body.innerHTML = `<div class="menu"><section><h2>Hot</h2>
    <div class="item"><span class="name">Coffee</span><span class="price">$ ___</span></div>
    <div class="item"><span class="name">Tea</span><span class="price">[price]</span></div>
    <div class="item"><span class="name">Juice</span><span class="price">₹100</span></div>
    <div class="item"><span class="name">Water</span><span class="price">Free</span></div></section></div>`;
  applySums(document, { totalMarks: null });
  expect(
    Array.from(document.querySelectorAll(".price")).map((p) => p.textContent)
  ).toEqual(["₹100", "Free"]);
  expect(document.querySelectorAll(".item .name").length).toBe(4);
});

it("a menu with no price loses its lines about prices, and only those", () => {
  document.body.innerHTML = `<h1>Good Morning</h1><div class="menu"><section><h2>Hot</h2>
    <div class="item"><span class="name">Coffee</span><span class="price">$ ___</span><p class="desc">Fresh prices of beans</p></div></section></div>
    <p>Prices shown are sample prices — please edit them before printing.</p>
    <p class="note">All prices inclusive of taxes</p>
    <p>Made fresh every morning.</p>
    <p>Open 7 days, 8am to 6pm</p>`;
  applySums(document, { totalMarks: null });
  const left = Array.from(document.querySelectorAll("p")).map(
    (p) => p.textContent
  );
  expect(left).toEqual([
    "Fresh prices of beans",
    "Made fresh every morning.",
    "Open 7 days, 8am to 6pm",
  ]);
});

it("a menu with prices keeps its price notes", () => {
  document.body.innerHTML = `<div class="menu"><section><h2>Hot</h2>
    <div class="item"><span class="name">Coffee</span><span class="price">₹120</span></div></section></div>
    <p class="note">All prices inclusive of taxes</p>`;
  applySums(document, { totalMarks: null });
  expect(document.querySelector(".note")?.textContent).toBe(
    "All prices inclusive of taxes"
  );
});

it("an offer grid outside .menu with blank prices loses them and its price line", () => {
  document.body.innerHTML = `<div class="offers"><div><span class="name">Coffee</span><span class="price"></span></div>
    <div><span class="name">Tea</span><span class="price">[price]</span></div></div>
    <p class="big">Prices include all taxes. Available while stocks last.</p><p>Freshly made, every day</p>`;
  applySums(document, { totalMarks: null });
  expect(document.querySelectorAll(".price").length).toBe(0);
  expect(
    Array.from(document.querySelectorAll("p")).map((p) => p.textContent)
  ).toEqual(["Freshly made, every day"]);
});

it("a tax row in a table of its own goes back instead of printing empty", () => {
  document.documentElement.setAttribute("lang", "en-IN");
  document.body.innerHTML = `
    <table data-currency="INR"><tr data-qty="2" data-unit="4500"><td>Chair</td><td data-cell="amount"></td></tr>
      <tr data-role="subtotal"><td>Subtotal</td><td data-cell="amount"></td></tr></table>
    <table data-currency="INR"><tr data-role="tax" data-pct="18"><td>GST 18%</td><td data-cell="amount"></td></tr></table>
    <table data-currency="INR"><tr><td>Summary</td><td data-ref="total"></td></tr></table>`;
  const sums = applySums(document, { totalMarks: null });
  expect(sums.problems).toHaveLength(1);
  expect(sums.problems[0]).toMatch(/same table as the lines/);
});

it("after made-up prices are dropped, the menu's price line goes; an invoice's GST lines never", () => {
  document.body.innerHTML = `<div class="menu"><section><h2>Hot</h2>
    <div class="item"><span class="name">Coffee</span></div></section></div>
    <div class="foot"><p class="small">Sample prices — replace with your own.</p><p>Come in, sit down.</p></div>`;
  expect(dropPriceNotes(document, true)).toBe(1);
  expect(
    Array.from(document.querySelectorAll("p")).map((p) => p.textContent)
  ).toEqual(["Come in, sit down."]);
  document.body.innerHTML = `<table data-currency="INR"><tr><td>Chair</td></tr></table><p>CGST and SGST as applicable</p>`;
  expect(dropPriceNotes(document, false)).toBe(0);
  expect(document.querySelector("p")?.textContent).toBe(
    "CGST and SGST as applicable"
  );
});
