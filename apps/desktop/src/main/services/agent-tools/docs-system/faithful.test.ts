import { describe, expect, it } from "vitest";

import { READ_MARK, unsupportedNumbers } from "./faithful";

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

// A technical note cites the contract, the process and a law from the user's
// own PDFs, read for them earlier in the chat: those figures are given.
describe("numbers from what was read for the user", () => {
  const note =
    "Contrato nº 012/2024/SEAD/DAF · Processo SEI nº 31200.004512/2024.17 · Manifestação nº 88 (SEI nº 30112233) · Lei nº 8.666/1993, art. 65";
  const pdf =
    "Manifestação 88 (30112233) SEI 31200.004512/2024.17 / pg. 10 … Contrato nº 012/2024/SEAD/DAF … Lei nº 8.666/1993, art. 65, II";
  const ctx = (read: string) => ({
    brief: `Make a Word note with every doubt.${read ? READ_MARK + read : ""}`,
    computed: [],
    today: "16 December 2026",
  });

  it("pass when the read holds them as written", () => {
    expect(unsupportedNumbers(note, ctx(pdf))).toEqual([]);
  });

  it("are still caught when nothing read holds them", () => {
    expect(unsupportedNumbers(note, ctx(""))).toEqual(
      expect.arrayContaining(["31200.004512", "30112233", "8.666"])
    );
  });

  it("must be written as read, not near", () => {
    expect(
      unsupportedNumbers("Processo SEI nº 31200.004513/2024.17", ctx(pdf))
    ).toEqual(["31200.004513"]);
  });
});

it("checks amount ratios only as rates and accepts labeled sums and differences", () => {
  const ctx = {
    invoice: true,
    brief: "Factura: 520 y 13",
    today: "",
    computed: [],
  };
  expect(
    unsupportedNumbers("Impuesto 2,5% Total 533 Subtotal 507", ctx)
  ).toEqual([]);
  expect(unsupportedNumbers("₹2.5 y 7.7%", ctx)).toEqual(["2.5", "7.7"]);
  expect(
    unsupportedNumbers("Coffee ₹2.5 ₹533 ₹507", { ...ctx, poster: true })
  ).toEqual(["2.5", "533", "507"]);
});
