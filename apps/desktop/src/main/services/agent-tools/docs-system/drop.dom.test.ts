// @vitest-environment jsdom
/**
 * What the last print leaves out for a number nobody gave: in running text the
 * sentence, otherwise the block; each entry names its section and number.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { dropNumbers } from "./drop";
import { READ_MARK, unsupportedNumbers } from "./faithful";

const page = (html: string): Document => {
  document.body.innerHTML = html;
  return document;
};
const text = (): string =>
  (document.body.textContent ?? "").replace(/\s+/g, " ").trim();

describe("dropNumbers", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("takes only the sentence with the number out of a finding", () => {
    const doc = page(`
      <h2>3. Marco temporal dos efeitos financeiros</h2>
      <p><strong>O que foi encontrado.</strong> As fichas usam notas fiscais de maio a agosto, posteriores ao protocolo do pedido. Cada mês de efeitos corresponde a <span data-calc="x">R$ 1.204.310,75</span>. Não está demonstrado qual é o fato gerador do desequilíbrio.<i class="mark"></i></p>`);
    const dropped = dropNumbers(doc, ["1.204.310,75"]);
    expect(text()).not.toContain("1.204.310,75");
    expect(text()).toContain("posteriores ao protocolo do pedido.");
    expect(text()).toContain("Não está demonstrado qual é o fato gerador");
    expect(doc.querySelector("span[data-calc]")).toBeNull();
    expect(doc.querySelector("i.mark")).not.toBeNull();
    expect(dropped).toEqual([
      'a sentence: "Cada mês de efeitos corresponde a R$ 1.204.310,75." (under "3. Marco temporal dos efeitos financeiros", number 1.204.310,75)',
    ]);
  });

  it("does not split at a number's own points or an abbreviation", () => {
    const doc = page(
      "<p>Regime da Lei nº 8.666/1993, art. 65, II, por força da Lei nº 14.133/2021, conforme o contrato. O valor global fica em R$ 58.410.207,19 para o período. A contratada deve apresentar a memória de cálculo completa.</p>"
    );
    dropNumbers(doc, ["58.410.207,19"]);
    expect(text()).toBe(
      "Regime da Lei nº 8.666/1993, art. 65, II, por força da Lei nº 14.133/2021, conforme o contrato. A contratada deve apresentar a memória de cálculo completa."
    );
  });

  it("drops the whole paragraph when only a label would be left", () => {
    const doc = page(
      "<h3>Efeito</h3><p><strong>Efeito financeiro anual.</strong> Cada mês corresponde a R$ 1.204.310,75.</p><h3>Next</h3><p>Kept text here.</p>"
    );
    const dropped = dropNumbers(doc, ["1.204.310,75"]);
    expect(doc.querySelectorAll("p")).toHaveLength(1);
    // Its heading had nothing left under it.
    expect(
      Array.from(doc.querySelectorAll("h3"), (h) => h.textContent)
    ).toEqual(["Next"]);
    expect(dropped).toEqual([
      '"Efeito financeiro anual. Cada mês corresponde a R$ 1.204.310,75." (under "Efeito", number 1.204.310,75)',
    ]);
  });

  it("leaves a table cell and a tile out whole, a list item its other sentences", () => {
    const doc = page(`
      <table><tr><td>Lanche</td><td>3,4172</td></tr><tr><td>Ceia</td><td>5,20</td></tr></table>
      <div class="tile"><b>+31,47%</b> Almoço. The lunch price rose sharply over the year.</div>
      <ul><li>Frango a 27,6104 por quilo. The invoice says less than the sheet does.</li><li>Other</li></ul>`);
    const dropped = dropNumbers(doc, ["3,4172", "31,47", "27,6104"]);
    expect(text()).not.toMatch(/3,4172|31,47|27,6104/);
    expect(doc.querySelector(".tile")).toBeNull();
    expect(doc.querySelectorAll("li")).toHaveLength(2);
    expect(text()).toContain("The invoice says less than the sheet does.");
    expect(text()).toContain("Ceia");
    expect(dropped).toHaveLength(3);
  });

  it("runs from its own source text, as the print window runs it", () => {
    page(
      "<p>One figure here is 9.999 units. The rest of this paragraph stays as written.</p>"
    );
    const fromSource = Function(
      `return (${dropNumbers.toString()})`
    )() as typeof dropNumbers;
    expect(fromSource(document, ["9.999"])).toHaveLength(1);
    expect(text()).toBe("The rest of this paragraph stays as written.");
  });
});

const poster = (html: string, numbers: string[]) =>
  dropNumbers(page(html), numbers, true);

it("a made-up price costs only the price: the offer keeps the user's words", () => {
  const dropped = poster(
    '<h2>Breakfast</h2><ul class="offers"><li><span class="name">Coffee</span><span class="price">₹120</span></li><li>Tea — ₹80</li></ul>',
    ["120", "80"]
  );
  expect(document.body.textContent).toBe("BreakfastCoffeeTea");
  expect(document.querySelectorAll("li")).toHaveLength(2);
  expect(dropped).toEqual([
    'a price from "Coffee" (under "Breakfast", number 120)',
    'a price from "Tea — ₹80" (under "Breakfast", number 80)',
  ]);
});

it("keeps signed prices, phone numbers, dates and IDs alongside a rejected price", () => {
  poster(
    '<div class="offers"><p>Tea −$42, 12/24/2026, +1 415 555 0123, INV-123 — $77</p></div>',
    ["77"]
  );
  expect(document.body.textContent).toBe(
    "Tea −$42, 12/24/2026, +1 415 555 0123, INV-123"
  );
});

it("leaves a following currency sign with its own price", () => {
  poster('<div class="offers"><p>Tea $77 $42</p></div>', ["77"]);
  expect(document.body.textContent).toContain("$42");
});

it("keeps the attached price and quantity when a different offer price is rejected", () => {
  const bad = unsupportedNumbers("Tea 34 $137.50 Coffee USD 77", {
    poster: true,
    brief:
      "Menu from attachment" +
      READ_MARK +
      'item,qty,price\nTea,34,"137.50"\nCoffee,,',
    computed: [],
    today: "",
  });
  expect(bad).toEqual(["77"]);
  poster(
    '<div class="offers"><p>Tea 34 $137.50</p><p>Coffee USD 77</p></div>',
    bad
  );
  expect(document.body.textContent).toBe("Tea 34 $137.50Coffee");
});

it("never deletes a whole offer for an ambiguous number", () => {
  const html =
    '<div class="offers"><p>Tea 3 for 77, $1 200</p></div><p>Call 415 555 1234 ext 89</p><h2>2026</h2>';
  poster(html, ["77", "1", "200"]);
  expect(document.body.innerHTML).toBe(html);
});

it("keeps the original block handling outside posters", () => {
  document.body.innerHTML = '<div class="offers"><p>Tea $77</p></div>';
  dropNumbers(document, ["77"]);
  expect(document.querySelector("p")).toBeNull();
});

it("preserves adjacent quantity and price fields in an attached CSV", () => {
  expect(
    unsupportedNumbers("Tea 34 $137.50", {
      brief: "item,quantity,price\nTea,34,137.50",
      today: "",
      computed: [],
      poster: true,
    })
  ).toEqual([]);
});

it("does not accept part of a grouped price, a nearby price or today's day as a price", () => {
  const ctx = {
    brief: "Coffee ₹4,500 and tea ₹70",
    today: "16 December 2026",
    computed: [],
    poster: true,
  };
  expect(unsupportedNumbers("₹500 ₹70.01 ₹16", ctx)).toEqual([
    "500",
    "70.01",
    "16",
  ]);
});

it("uses the usual sentence and section report outside a poster offer", () => {
  const result = poster(
    "<h2>News</h2><p>We roast our coffee every morning. We sold 987 bags.</p>",
    ["987"]
  );
  expect(text()).toBe("NewsWe roast our coffee every morning.");
  expect(result).toEqual([
    'a sentence: "We sold 987 bags." (under "News", number 987)',
  ]);
});

it("keeps column indices, nested markup, spans and summary rows on a final print", () => {
  const doc =
    page(`<table class="data"><tr><th>Item</th><th>Rate</th><th>Tax</th><th>Line total</th></tr>
    <tr><td>Coffee</td><td><b>2.5%</b></td><td>7.50</td><td>315.00</td></tr>
    <tr><td>Sandwich</td><td>2.5%</td><td>5.50</td><td>231.00</td></tr>
    <tr data-role="total"><th colspan="3">Total (5%)</th><td>546.00</td></tr></table>`);
  dropNumbers(doc, ["2.5", "5"]);
  const rows = doc.querySelectorAll("tr");
  expect(Array.from(rows[1]!.cells, (c) => c.textContent)).toEqual([
    "Coffee",
    "",
    "7.50",
    "315.00",
  ]);
  expect(rows[2]!.cells[3]?.textContent).toBe("231.00");
  expect(rows[3]!.cells[0]?.colSpan).toBe(3);
  expect(rows[3]!.cells[1]?.textContent).toBe("546.00");
});

it("keeps the place of supply and other fields when an official code cannot be checked", () => {
  const doc = page(
    "<dl><dt>Place of Supply</dt><dd>Mumbai (27)</dd><dt>From</dt><dd>Bengaluru</dd></dl><p>Act 2017</p><ul><li><b>Destination</b><span>Mumbai 27</span></li></ul>"
  );
  dropNumbers(doc, ["27", "2017"], false, true);
  expect(doc.querySelectorAll("dd")).toHaveLength(2);
  expect(doc.querySelector("dd")?.textContent?.trim()).toBe("Mumbai");
  expect(doc.querySelector("li")?.textContent).toContain("Mumbai");
  expect(text()).not.toMatch(/27|2017/);
});

it("a no-price menu cannot reuse a calculated amount or an unrelated counter as a price", () => {
  const ctx = {
    poster: true,
    brief: "Menú de café y té sin precios",
    today: "",
    computed: [77],
  };
  const bad = unsupportedNumbers("Café ₹77 Té 5€", ctx);
  expect(bad).toEqual(["77", "5"]);
  poster(
    '<div class="menu"><div class="item">Café <span class="price">₹77</span></div><div class="item">Té <span class="price">5€</span></div></div>',
    bad
  );
  expect(text()).toBe("Café Té");
});

it("checks even a small bare menu price without rejecting the supplied one", () => {
  const bad = unsupportedNumbers("Coffee 7 Tea 8", {
    poster: true,
    prices: ["7", "8"],
    brief: "Tea ₹8",
    computed: [],
    today: "",
  });
  expect(bad).toEqual(["7"]);
  poster(
    '<div class="menu"><div class="item">Coffee<span class="price">7</span></div><div class="item">Tea<span class="price">8</span></div></div>',
    bad
  );
  expect(text()).toBe("CoffeeTea8");
});

it("reports the exact row and column of a cleared figure", () => {
  expect(
    dropNumbers(
      page(
        "<table><tr><th>Item</th><th>Rate</th></tr><tr><td>Coffee</td><td>37%</td></tr></table>"
      ),
      ["37"]
    )[0]
  ).toContain('row 2 "Coffee", column 2 "Rate"');
});
