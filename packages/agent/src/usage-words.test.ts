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
  // Written for the categories a blind test found missing (none of its messages).
  // Not what they asked for.
  ["this is not what I asked for, I wanted a menu", true, false],
  ["isso não é o que eu pedi", true, false],
  ["esto no es lo que quería", true, false],
  ["das ist nicht das, was ich wollte", true, false],
  ["ce n'est pas ce que j'ai demandé", true, false],
  ["istediğim bu değil", true, false],
  ["bukan itu yang saya mau", true, false],
  ["maine yeh nahi maanga tha", true, false],
  // An empty result.
  ["the pdf is empty", true, false],
  ["the preview is blank again", true, false],
  ["a planilha veio vazia", true, false],
  ["el archivo está vacío", true, false],
  ["die Datei ist leer", true, false],
  ["le fichier est vide", true, false],
  ["file excel hasilnya kosong", true, false],
  ["page khali hai", true, false],
  // You did not fix it.
  ["no arreglaste el botón", true, false],
  ["você não corrigiu o menu", true, false],
  ["du hast es nicht behoben", true, false],
  ["tombolnya belum diperbaiki", true, false],
  // Hindi.
  ["abhi bhi button nahi chal raha", true, false],
  ["wahi error aa raha hai", true, false],
  ["login kaam nahi kar raha", true, false],
  ["अभी भी काम नहीं कर रहा", true, false],
  // Asks that name an error, empty or blank.
  ["write an error message for a wrong password", false, false],
  ["add an empty state to the cart page", false, false],
  ["make a blank page template for notes", false, false],
  ["show a friendly error page when the server is down", false, false],
  // Running out.
  ["my credits ran out so fast", false, true],
  ["je n'ai plus de crédits", false, true],
  ["os créditos acabaram em um dia", false, true],
  ["kredilerim kalmadı", false, true],
  ["credits khatam ho gaye", false, true],
  ["क्रेडिट खत्म हो गए", false, true],
  // A model's price compared.
  ["is Opus more expensive than DeepSeek?", false, true],
  ["qual modelo é mais barato que o GPT?", false, true],
  ["ist Claude teurer als Gemini?", false, true],
  ["make a table of which phone is cheaper than the other", false, false],
  // What it costs me.
  ["was kostet mich eine Seite?", false, true],
  ["quanto me custa fazer um site?", false, true],
  ["ek website banane me kitna paisa lagta hai", false, true],
  ["कितने पैसे लगेंगे?", false, true],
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

/** The figures and every miss, for the PR and the next tuning pass. */
const report = (
  name: string,
  result: { precision: number; recall: number; wrong: string[] }
) =>
  console.info(
    `${name}: precision ${result.precision.toFixed(2)}, recall ${result.recall.toFixed(2)}${result.wrong.map((w) => `\n  ${w}`).join("")}`
  );

describe("usage words, over realistic messages in eight languages", () => {
  it("has enough rows to judge by", () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(30);
  });

  it("counts a complaint about the result, not a 'not' in an ask, code or a pasted log", () => {
    const result = score(isResultComplaint, (row) => row[1]);
    report("complaint", result);
    expect(result.precision).toBeGreaterThanOrEqual(0.95);
    expect(result.recall).toBeGreaterThanOrEqual(0.85);
  });

  it("counts a question about this app's spend, not a pricing page, film credits or users' balance", () => {
    const result = score(asksAboutSpend, (row) => row[2]);
    report("spend", result);
    expect(result.precision).toBeGreaterThanOrEqual(0.95);
    expect(result.recall).toBeGreaterThanOrEqual(0.85);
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
    expect(isCreditComplaint("how many credits will this cost me?")).toBe(
      false
    );
    expect(isCreditComplaint("you wasted my credits on a blank page")).toBe(
      true
    );
    expect(isCreditComplaint("the pricing page still doesn't load")).toBe(
      false
    );
  });
});
