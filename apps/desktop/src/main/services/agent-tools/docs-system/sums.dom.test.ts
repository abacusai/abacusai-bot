// @vitest-environment jsdom
import { expect, it } from "vitest";

import { READ_MARK, unsupportedNumbers } from "./faithful";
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
  const sums = applySums(document, { invoice: true, totalMarks: null });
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
      invoice: true,
      brief: request,
      computed: sums.computed,
      today: "Wednesday 16 December 2026",
    })
  ).toEqual([]);
});

// Narrow: only an even split of a rate the user gave, and only as a rate.
it("a half of a given rate passes only as a rate, and nothing else is vouched for", () => {
  const ctx = {
    invoice: true,
    brief: "Invoice for 3 lamps at ₹1,200 each, 18% GST.",
    computed: [],
    today: "Wednesday 16 December 2026",
  };
  expect(unsupportedNumbers("CGST 9% and SGST 9%", ctx)).toEqual([]);
  expect(
    unsupportedNumbers("CGST 9% and SGST 9%", {
      ...ctx,
      brief: "Invoice" + READ_MARK + "GST 18%",
    })
  ).toEqual([]);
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
  const sums = applySums(document, { invoice: true, totalMarks: null });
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
  applySums(document, { invoice: true, totalMarks: null });
  dropPriceNotes(document);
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
  applySums(document, { invoice: true, totalMarks: null });
  dropPriceNotes(document);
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
  applySums(document, { invoice: true, totalMarks: null });
  dropPriceNotes(document);
  expect(document.querySelector(".note")?.textContent).toBe(
    "All prices inclusive of taxes"
  );
});

it("an offer grid outside .menu with blank prices loses them but keeps a mixed price and availability note", () => {
  document.body.innerHTML = `<div class="offers"><div><span class="name">Coffee</span><span class="price"></span></div>
    <div><span class="name">Tea</span><span class="price">[price]</span></div></div>
    <p class="big">Prices include all taxes. Available while stocks last.</p><p>Freshly made, every day</p>`;
  applySums(document, { invoice: true, totalMarks: null });
  dropPriceNotes(document);
  expect(document.querySelectorAll(".price").length).toBe(0);
  expect(
    Array.from(document.querySelectorAll("p")).map((p) => p.textContent)
  ).toEqual([
    "Prices include all taxes. Available while stocks last.",
    "Freshly made, every day",
  ]);
});

it("a tax row in a table of its own goes back instead of printing empty", () => {
  document.documentElement.setAttribute("lang", "en-IN");
  document.body.innerHTML = `
    <table data-currency="INR"><tr data-qty="2" data-unit="4500"><td>Chair</td><td data-cell="amount"></td></tr>
      <tr data-role="subtotal"><td>Subtotal</td><td data-cell="amount"></td></tr></table>
    <table data-currency="INR"><tr data-role="tax" data-pct="18"><td>GST 18%</td><td data-cell="amount"></td></tr></table>
    <table data-currency="INR"><tr><td>Summary</td><td data-ref="total"></td></tr></table>`;
  const sums = applySums(document, { invoice: true, totalMarks: null });
  expect(sums.problems).toHaveLength(1);
  expect(sums.problems[0]).toMatch(/same table as the lines/);
});

it("after made-up prices are dropped, the menu's price line goes; an invoice's GST lines never", () => {
  document.body.innerHTML = `<div class="menu"><section><h2>Hot</h2>
    <div class="item"><span class="name">Coffee</span></div></section></div>
    <div class="foot"><p class="small">Sample prices — replace with your own.</p><p>Come in, sit down.</p></div>`;
  expect(dropPriceNotes(document)).toBe(1);
  expect(
    Array.from(document.querySelectorAll("p")).map((p) => p.textContent)
  ).toEqual(["Come in, sit down."]);
  document.body.innerHTML = `<table data-currency="INR"><tr><td>Chair</td></tr></table><p>CGST and SGST as applicable</p>`;
  expect(dropPriceNotes(document)).toBe(0);
  expect(document.querySelector("p")?.textContent).toBe(
    "CGST and SGST as applicable"
  );
});

it("runs each print helper from its own source without module bindings", () => {
  document.body.innerHTML =
    '<p class="price">[€75]</p><p>Prices include all taxes.</p>';
  for (const fn of [applySums, dropPriceNotes]) {
    const run = new Function(
      "document",
      `return (${fn.toString()})(document, {totalMarks:null})`
    );
    run(document);
  }
  expect(document.body.textContent).toBe("[€75]Prices include all taxes.");
});

it("keeps real and calculated prices, including blank markup from the print window", () => {
  document.body.innerHTML = `<div class="menu">
    <span class="price">[₹120]</span><span class="price"><span class="blank inline">price</span></span>
    <span class="price" data-calc="37 * 2"></span>
    <span class="price">[Free]</span></div>`;
  applySums(document, { invoice: true, totalMarks: null, briefNumbers: [37] });
  dropPriceNotes(document);
  expect(document.body.textContent?.replace(/\s/g, "")).toBe("[₹120]74[Free]");
});

it("does not mistake user copy, Unicode numbers or a future total for a price note", () => {
  document.body.innerHTML =
    '<div class="menu"></div><p>VAT １８%</p><p>Meet at Price Street</p><p>Prices include all taxes<span data-ref="total"></span></p>';
  expect(dropPriceNotes(document)).toBe(0);
});

it("does not treat halves of unrelated rates as supplied GST", () => {
  const ctx = {
    invoice: true,
    brief: "18% GST, 30% discount",
    today: "",
    computed: [],
  };
  expect(unsupportedNumbers("Growth 9%", ctx)).toEqual(["9"]);
  expect(unsupportedNumbers("CGST 15% and SGST 15%", ctx)).toEqual(["15"]);
  expect(unsupportedNumbers("CGST 9%", ctx)).toEqual(["9"]);
});

it("keeps rupees and paise in words and leaves existing identifiers alone", () => {
  document.documentElement.lang = "en-IN";
  document.body.innerHTML = `<table data-currency="INR"><tr data-amount="123456.29"><td data-cell="amount"></td></tr>
  <tr><td data-ref="total">Invoice 785</td></tr></table><span data-words="total"></span>`;
  const sums = applySums(document, { invoice: true, totalMarks: null });
  expect(document.querySelector("[data-ref]")?.textContent).toBe("Invoice 785");
  expect(sums.computedWords).toEqual([
    "One Lakh Twenty-Three Thousand Four Hundred Fifty-Six And Twenty-Nine Paise",
  ]);
});

it("flags duplicate tax and conflicting supplied amounts without overwriting them", () => {
  document.body.innerHTML = `<table data-currency="INR"><tr data-amount="100"><td data-cell="amount"></td></tr>
  ${["CGST", "SGST", "GST"].map((t) => `<tr data-role="tax" data-pct="9"><td>${t} 9%</td><td data-cell="amount"></td></tr>`).join("")}
  <tr data-role="total"><td data-cell="amount">₹118</td></tr></table>`;
  const sums = applySums(document, { invoice: true, totalMarks: null });
  expect(sums.problems).toHaveLength(2);
  expect(document.querySelector('[data-role="total"]')?.textContent).toBe(
    "₹118"
  );
});

it("keeps normal document calculations and checks unchanged", () => {
  document.body.innerHTML =
    '<table data-currency="USD"><tr data-amount="123.456"><td data-cell="amount"></td></tr><tr><td data-ref="total"></td></tr></table><span data-words="total"></span>';
  const sums = applySums(document, { totalMarks: null });
  expect(sums.total).toBe(123.46);
  expect(document.querySelector("[data-ref]")?.textContent).toBe("");
  expect(sums.computedWords).toEqual([]);
  const ctx = { brief: "18% GST", today: "", computed: [] };
  expect(unsupportedNumbers("CGST 9% and SGST 9%", ctx)).toEqual(["9"]);
  expect(unsupportedNumbers("Coffee $5", { ...ctx, poster: true })).toEqual([
    "5",
  ]);
});

it("cleans the bare price prompt after placeholder conversion", () => {
  document.body.innerHTML =
    '<div class="offers"><p>Tea</p></div><p>Prices from <span class="blank bare"></span></p>';
  expect(dropPriceNotes(document)).toBe(1);
  expect(document.body.textContent).toBe("Tea");
});

it("rejects charging the full requested rate on each GST component", () => {
  document.body.innerHTML = `<table data-currency="INR">
    <tr data-amount="100"><td data-cell="amount"></td></tr>
    <tr data-role="tax" data-pct="18"><td>CGST 18%</td><td data-cell="amount"></td></tr>
    <tr data-role="tax" data-pct="18"><td>SGST 18%</td><td data-cell="amount"></td></tr></table>`;
  expect(
    applySums(document, { invoice: true, gst: [18], totalMarks: null }).problems
  ).toHaveLength(1);
});

it("discounts once before splitting tax and distinguishes tax from a nearby discount", () => {
  document.documentElement.lang = "en-IN";
  document.body.innerHTML = `<table data-currency="INR">
    <tr data-qty="2" data-unit="500"><td>2</td><td data-cell="amount"></td></tr>
    <tr data-role="discount" data-pct="9"><td>Discount 9%</td><td data-cell="amount"></td></tr>
    <tr data-role="tax" data-pct="9"><td>CGST 9%</td><td data-cell="amount"></td></tr>
    <tr data-role="tax" data-pct="9"><td>SGST 9%</td><td data-cell="amount"></td></tr>
    <tr><td>Tax after 9% discount</td><td data-ref="tax"></td></tr></table>
    <p>CGST <span data-ref="tax"></span></p>`;
  const sums = applySums(document, {
    invoice: true,
    gst: [18],
    totalMarks: null,
  });
  expect(sums.problems).toEqual([]);
  expect(sums.total).toBe(1073.8);
  expect(
    Array.from(document.querySelectorAll("[data-ref]"), (r) => r.textContent)
  ).toEqual(["₹163.80", "₹81.90"]);
});

it.each([
  [2.5, 2],
  [5, 1],
])(
  "checks café invoice components at %s percent against their base",
  (rate, count) => {
    const brief = "2 coffees at ₹150, 1 sandwich at ₹220";
    document.documentElement.lang = "en-IN";
    document.body.innerHTML = `<table data-currency="INR">
    <tr data-qty="2" data-unit="150"><td>Coffee</td><td data-cell="amount"></td></tr>
    <tr data-qty="1" data-unit="220"><td>Sandwich</td><td data-cell="amount"></td></tr>
    <tr data-role="subtotal"><td>Subtotal</td><td data-cell="amount"></td></tr>
    ${Array.from({ length: count }, (_, i) => `<tr data-role="tax" data-pct="${rate}"><td>${count === 1 ? "IGST" : i ? "SGST" : "CGST"} ${rate}%</td><td data-cell="amount"></td></tr>`).join("")}
    <tr><td>Total tax 5%</td><td data-ref="tax"></td></tr>
    <tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr></table>`;
    const sums = applySums(document, { invoice: true, totalMarks: null });
    expect(sums.total).toBe(546);
    expect(sums.problems).toEqual([]);
    const printed = Array.from(
      document.querySelectorAll("td"),
      (c) => c.textContent
    ).join(" ");
    expect(
      unsupportedNumbers(printed, {
        invoice: true,
        brief,
        computed: sums.computed,
        today: "",
      })
    ).toEqual([]);
  }
);

it("keeps an unsourced rate provisional even if its arithmetic balances", () => {
  document.documentElement.lang = "es";
  document.body.innerHTML =
    '<table data-currency="INR"><tr data-amount="520"><td data-cell="amount"></td></tr><tr data-role="tax" data-pct="5"><td>Impuesto 5%</td><td data-cell="amount"></td></tr></table>';
  const sums = applySums(document, {
    invoice: true,
    totalMarks: null,
    suppliedRates: [],
  });
  expect(sums.assumedRate).toBe(true);
  expect(document.querySelector("p")).toBeNull();
});

it.each([true, false])(
  "checks every tax and gross field and spells the inclusive total (split %s)",
  (split) => {
    document.documentElement.lang = "en-IN";
    document.body.innerHTML = `<table data-currency="INR">
    <tr><th>Item</th><th>Rate</th>${split ? "<th>Central</th><th>Local</th>" : "<th>Tax amount</th>"}<th>Line total</th></tr>
    ${[
      ["Coffee", 2, 150],
      ["Sandwich", 1, 220],
    ]
      .map(
        ([name, q, u]) =>
          `<tr data-qty="${q}" data-unit="${u}"><td>${name}</td>${split ? '<td>2.5% + 2.5%</td><td data-cell="tax-part"></td><td data-cell="tax-part"></td><td data-cell="amount"></td>' : '<td>5%</td><td data-cell="tax"></td><td data-cell="gross"></td>'}</tr>`
      )
      .join("")}
    ${split ? "" : '<tr data-role="tax" data-pct="5"><td>Tax 5%</td><td data-cell="amount"></td></tr>'}
    <tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr></table><p data-words="total"></p>`;
    const report = applySums(document, {
      invoice: true,
      totalMarks: null,
      suppliedRates: [],
      briefNumbers: [2, 150, 1, 220],
    });
    const rows = Array.from(document.querySelectorAll("tr[data-qty]"), (r) =>
      Array.from(r.querySelectorAll("[data-cell]"), (c) => c.textContent)
    );
    expect(rows).toEqual(
      split
        ? [
            ["₹7.50", "₹7.50", "₹315.00"],
            ["₹5.50", "₹5.50", "₹231.00"],
          ]
        : [
            ["₹15.00", "₹315.00"],
            ["₹11.00", "₹231.00"],
          ]
    );
    expect(report.total).toBe(546);
    expect(report.computedWords).toEqual(["Five Hundred Forty-Six"]);
    expect(report.assumedRate).toBe(true);
    expect(report.problems).toEqual([]);
    expect(
      unsupportedNumbers("Five hundred forty-six rupees only", {
        invoice: true,
        brief: "2 coffees at ₹150, 1 sandwich at ₹220",
        today: "",
        computed: report.computed,
      })
    ).toEqual([]);
  }
);

it("never overwrites a populated calculation, amount, reference or amount in words", () => {
  document.body.innerHTML =
    '<table data-currency="INR"><tr data-qty="2" data-unit="150"><td data-cell="amount">315.00</td></tr></table><b data-ref="total">546.00</b><span data-calc="2*150">315.00</span><p data-words="total">Five hundred forty-six rupees only</p>';
  const before = document.body.innerHTML;
  applySums(document, {
    invoice: true,
    totalMarks: null,
    briefNumbers: [2, 150],
  });
  expect(document.body.innerHTML).toBe(before);
});

it("checks typed amounts in an ordinary table from the supplied quantities and prices", () => {
  document.body.innerHTML =
    "<table><tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Rate</th><th>Tax amount</th><th>Line total</th></tr><tr><td>Coffee</td><td>2</td><td>₹150</td><td>5%</td><td>15.00</td><td>315.00</td></tr><tr><td>Sandwich</td><td>1</td><td>₹220</td><td>5%</td><td>11.00</td><td>231.00</td></tr></table>";
  const report = applySums(document, {
    invoice: true,
    totalMarks: null,
    briefNumbers: [2, 150, 1, 220],
  });
  expect(report.computed).toEqual(
    expect.arrayContaining([300, 220, 315, 231, 15, 11, 520, 26, 546])
  );
  document.querySelectorAll("tr")[1]!.cells[4]!.textContent = "";
  expect(
    applySums(document, {
      invoice: true,
      totalMarks: null,
      briefNumbers: [2, 150, 1, 220],
    }).problems[0]
  ).toContain("row 2 (Coffee), column 5 (Tax amount)");
});

it("recognizes tax expressions for their own line even when only the quantities and prices were supplied", () => {
  document.body.innerHTML =
    '<table data-currency="INR"><tr><th>Item</th><th>Rate</th><th>Tax amount</th><th>Line total</th></tr><tr data-qty="2" data-unit="150"><td>Coffee</td><td>5%</td><td data-calc="300*5/100" data-dp="2"></td><td data-calc="300+15" data-dp="2"></td></tr></table>';
  document.documentElement.lang = "en-IN";
  const result = applySums(document, {
    invoice: true,
    totalMarks: null,
    briefNumbers: [2, 150],
  });
  expect(result.problems).toEqual([]);
  expect(
    Array.from(document.querySelectorAll("[data-calc]"), (c) => c.textContent)
  ).toEqual(["15.00", "315.00"]);
});

it.each(["", 'data-currency="INR"'])(
  "verifies typed items and a separate totals table on the first pass (%s)",
  (currency) => {
    document.documentElement.lang = "en-IN";
    document.body.innerHTML = `<table ${currency}>
    <tr><th>Item</th><th>Qty.</th><th>Rate (₹)</th><th>Taxable value</th><th>IGST (5%)</th><th>Line total</th></tr>
    <tr><td>Coffee</td><td>2</td><td>₹150</td><td>300.00</td><td>15.00</td><td>315.00</td></tr>
    <tr><td>Sandwich</td><td>1</td><td>₹220</td><td>220.00</td><td>11.00</td><td>231.00</td></tr></table>
    <table data-currency="INR">
    <tr data-role="subtotal"><td>Subtotal</td><td data-cell="amount"></td></tr>
    <tr data-role="tax" data-pct="5"><td>IGST 5%</td><td data-cell="amount"></td></tr>
    <tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr></table>
    <p data-words="total"></p><p data-calc="300+220"></p><p data-calc="15+11"></p><p data-calc="315+231"></p>`;
    const report = applySums(document, {
      invoice: true,
      totalMarks: null,
      briefNumbers: [2, 150, 1, 220],
      suppliedRates: [],
    });
    expect(report.problems).toEqual([]);
    expect(report.total).toBe(546);
    expect(report.assumedRate).toBe(true);
    expect(
      Array.from(
        document.querySelectorAll("[data-cell]"),
        (el) => el.textContent
      )
    ).toEqual(["₹520.00", "₹26.00", "₹546.00"]);
    expect(document.querySelector("[data-words]")?.textContent).toBe(
      "Five Hundred Forty-Six"
    );
    expect(
      unsupportedNumbers(
        "300.00 220.00 5% 15.00 11.00 315.00 231.00 520.00 26.00 546.00",
        {
          invoice: true,
          brief: "2 coffees at ₹150, 1 sandwich at ₹220",
          computed: report.computed,
          today: "",
        }
      )
    ).toEqual([]);
  }
);

it("does not infer a total from unsupplied typed prices", () => {
  document.body.innerHTML =
    '<table data-currency="INR"><tr><th>Qty</th><th>Price</th><th>Tax 5%</th></tr><tr><td>2</td><td>160</td><td>16</td></tr></table>';
  expect(
    applySums(document, {
      invoice: true,
      totalMarks: null,
      briefNumbers: [2, 150],
    }).computed
  ).toEqual([]);
});

it("does not double a rate repeated in a header or combine different currencies", () => {
  document.body.innerHTML = `<table data-currency="EUR">
 <tr><th>Item</th><th>Rate</th><th>Tax 5%</th></tr>
 <tr data-qty="2" data-unit="150"><td>Coffee</td><td>5%</td><td data-cell="tax"></td></tr></table>
 <table data-currency="USD"><tr data-role="total"><td>Total</td><td data-cell="amount"></td></tr></table>`;
  const result = applySums(document, {
    invoice: true,
    totalMarks: null,
    briefNumbers: [2, 150],
  });
  expect(result.total).toBe(315);
  expect(result.problems.join(" ")).toContain("no priced lines");
  expect(
    document.querySelector('[data-role="total"] [data-cell]')?.textContent
  ).toBe("");
});
