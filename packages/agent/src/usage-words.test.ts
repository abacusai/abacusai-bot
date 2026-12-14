import { describe, expect, it } from "vitest";

import {
  asksAboutSpend,
  isCreditComplaint,
  isResultComplaint,
} from "./usage-words.js";

/** [message, a complaint about the result, a question about this app's spend] */
const ROWS: [string, boolean, boolean][] = [
  // Asks to build or change something: neither, though most carry a trap word.
  ["make the header not blue, use dark green instead", false, false],
  ["no, I meant the second page", false, false],
  ["still need a contact form at the bottom", false, false],
  ["do it again but shorter", false, false],
  ["add a pricing page with three plans and prices", false, false],
  ["build a money tracker app for my expenses", false, false],
  ["put the film credits in the footer", false, false],
  ["add a credits footer with the photographer's name", false, false],
  ["make a costume shop landing page", false, false],
  ["add error handling to the signup form", false, false],
  ["show a dashboard of how many credits each user spent", false, false],
  ["build a page where customers see their remaining credits", false, false],
  ["write a blog post about why credit cards are useful", false, false],
  ["add a bug report form to the support page", false, false],
  ["show failed payments in red", false, false],
  ["faça uma página de preços com três planos", false, false],
  ["não quero azul, prefiro verde", false, false],
  ["crea una tienda de disfraces, que no sea cara", false, false],
  ["fiyat listesi sayfası ekle", false, false],
  ["füge eine Preisseite hinzu, nicht zu bunt", false, false],
  ["ajoute une page de tarifs, pas trop chargée", false, false],
  ["aggiungi una pagina dei prezzi, non troppo colorata", false, false],
  ["buat halaman harga untuk toko saya", false, false],
  [
    "fix this:\n```js\nif (!ok) throw new Error('not working');\n```",
    false,
    false,
  ],
  [
    "TypeError: x is undefined\n    at main (app.js:3:9)\nwhat does this mean?",
    false,
    false,
  ],
  // Complaints about the result.
  ["that's wrong, it still doesn't work", true, false],
  ["the page doesn't open", true, false],
  ["same error as before", true, false],
  ["nothing happened when I clicked deploy", true, false],
  ["you didn't add the footer", true, false],
  ["não funcionou, continua igual", true, false],
  ["deu erro de novo", true, false],
  ["sigue sin funcionar", true, false],
  ["hala çalışmıyor", true, false],
  ["funktioniert immer noch nicht", true, false],
  ["ça ne marche pas", true, false],
  ["non funziona ancora", true, false],
  ["masih error", true, false],
  // Questions about this app's spend.
  ["why is this using so many credits", false, true],
  ["how many credits do I have left?", false, true],
  ["you burned all my credits on one page", false, true],
  ["how much does this cost me?", false, true],
  ["why is it so expensive", false, true],
  ["por que gastou tantos créditos?", false, true],
  ["¿por qué se gastan tantos créditos?", false, true],
  ["kredilerim neden bitti", false, true],
  ["warum sind meine Credits so schnell weg?", false, true],
  ["pourquoi mes crédits sont partis si vite ?", false, true],
  ["perché ho finito i crediti così presto?", false, true],
  ["kenapa kredit saya cepat habis", false, true],
  // Both.
  ["it still doesn't work and it ate my credits", true, true],
];

const score = (
  pick: (text: string) => boolean,
  want: (row: [string, boolean, boolean]) => boolean
) => {
  let hit = 0;
  let falsePositive = 0;
  let missed = 0;
  const wrong: string[] = [];
  for (const row of ROWS) {
    const got = pick(row[0]);
    if (got && want(row)) hit += 1;
    else if (got) {
      falsePositive += 1;
      wrong.push(`counted: ${row[0]}`);
    } else if (want(row)) {
      missed += 1;
      wrong.push(`missed: ${row[0]}`);
    }
  }
  return {
    precision: hit / (hit + falsePositive),
    recall: hit / (hit + missed),
    wrong,
  };
};

describe("usage words, over realistic messages in eight languages", () => {
  it("has enough rows to judge by", () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(30);
  });

  it("counts a complaint about the result, not a 'not' in an ask, code or a pasted log", () => {
    const result = score(isResultComplaint, (row) => row[1]);
    expect(result.wrong).toEqual([]);
    expect(result.precision).toBe(1);
  });

  it("counts a question about this app's spend, not a pricing page, film credits or users' balance", () => {
    const result = score(asksAboutSpend, (row) => row[2]);
    expect(result.wrong).toEqual([]);
    expect(result.precision).toBe(1);
  });

  it("counts a complaint about this app's spend, not a cost word beside a 'not' in an ask", () => {
    expect(
      isCreditComplaint("it still doesn't work and it ate my credits")
    ).toBe(true);
    expect(isCreditComplaint("you wasted my credits, this is not right")).toBe(
      true
    );
    expect(
      isCreditComplaint(
        "Make a one-line pricing note for a cake shop, and make the title not blue."
      )
    ).toBe(false);
    expect(isCreditComplaint("why is this using so many credits")).toBe(false);
    expect(isCreditComplaint("the pricing page still doesn't load")).toBe(
      false
    );
  });
});
