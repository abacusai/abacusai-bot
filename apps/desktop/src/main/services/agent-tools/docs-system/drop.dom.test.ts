// @vitest-environment jsdom
/**
 * What the last print leaves out for a number nobody gave: in running text the
 * sentence, otherwise the block; each entry names its section and number.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { dropNumbers } from "./drop";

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
