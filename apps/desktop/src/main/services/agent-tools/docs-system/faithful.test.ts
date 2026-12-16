import { describe, expect, it } from "vitest";

import { unsupportedNumbers, workedFrom } from "./faithful";

const brief =
  "Pintura da fachada, 420 m² a R$ 28,00; 18 grades a R$ 150,00; lavagem R$ 1.900,00. Desconto de 5%. Validade de 15 dias. Prazo 20 dias úteis.";

describe("numbers the brief does not support", () => {
  // Live (E smoke): the model gave the quote a number of its own, "2026/114".
  it("finds a number that is in neither the brief nor the code's sums", () => {
    expect(
      unsupportedNumbers("Orçamento nº 2026/114 · Validade 15 dias", {
        brief,
        computed: [],
        today: "15 November 2026",
      })
    ).toEqual(["114"]);
  });

  // Round 2: "28% of revenue is roughly ₹7.7 lakh a month" (it is about ₹2.3
  // lakh) passed as a "simple derivation". A worked-out number is now either
  // computed by code (data-calc) or sent back.
  it("does not accept a derivation the code did not compute", () => {
    expect(
      unsupportedNumbers(
        "Tiffinly keeps roughly ₹7.7 lakh a month; growth 8.4%",
        {
          brief:
            "₹8.3 lakh monthly revenue, we keep 28%. Revenue 186,400 (Q2 171,900).",
          computed: [],
          today: "15 November 2026",
        }
      )
    ).toEqual(["7.7", "8.4"]);
    expect(
      unsupportedNumbers("roughly ₹2.3 lakh a month", {
        brief: "₹8.3 lakh monthly revenue, we keep 28%.",
        computed: [2.3],
        today: "15 November 2026",
      })
    ).toEqual([]);
  });
});

// A brief is checked before any page exists (docs-system-task.ts): its total,
// tax and remainder of the user's own figures go ahead; prices nobody gave do not.
describe("what a brief works out from the request", () => {
  const check = (user: string, brief: string): string[] =>
    unsupportedNumbers(brief, {
      brief: user,
      computed: [],
      worked: workedFrom(user),
      today: "Wednesday 16 December 2026",
    });
  it("lets a total, a tax and a share of the user's figures through", () => {
    expect(
      check(
        "Invoice: 2 chairs at ₹1,500 each and 3 lamps at ₹800, add 18% GST",
        "Chairs 2 × ₹1,500 = ₹3,000; Lamps 3 × ₹800 = ₹2,400; Subtotal ₹5,400; CGST 9% ₹486; SGST 9% ₹486; GST ₹972; Total ₹6,372"
      )
    ).toEqual([]);
    expect(
      check(
        "Monthly budget: salary 45000, rent 15000, food 8000, transport 3000",
        "Spend 26,000; left to save 19,000 (42.2%)"
      )
    ).toEqual([]);
    expect(
      check(
        "A café poster: coffee, tea, juice, each with a price.",
        "Coffee ₹120, Tea ₹80, Juice ₹140"
      )
    ).toEqual(["120", "80", "140"]);
    // A small price is a price, not a counting number.
    expect(
      check(
        "A menu poster: coffee, tea, cake.",
        "Coffee $7 · Tea €12 · Cake ₹20 · 3 items"
      )
    ).toEqual(["7", "12", "20"]);
    // Counts are no operands of a price.
    expect(
      check("A poster with 6 offers and 12 photos.", "Bundle of all six: $72")
    ).toEqual(["72"]);
  });
});
