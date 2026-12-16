import { describe, expect, it } from "vitest";

import { asksAboutSpend } from "./usage-words.js";

/** [message, a question about this app's spend]: what seeds a resumed chat. */
const ROWS: [string, boolean][] = [
  // Asks to build or change something: neither, though most carry a trap word.
  ["make the header not blue, use dark green instead", false],
  ["no, I meant the second page", false],
  ["still need a contact form at the bottom", false],
  ["do it again but shorter", false],
  ["add a pricing page with three plans and prices", false],
  ["build a money tracker app for my expenses", false],
  ["put the film credits in the footer", false],
  ["add a credits footer with the photographer's name", false],
  ["make a costume shop landing page", false],
  ["add error handling to the signup form", false],
  ["show a dashboard of how many credits each user spent", false],
  ["build a page where customers see their remaining credits", false],
  ["write a blog post about why credit cards are useful", false],
  // A payment card or school credits: another kind of credit.
  ["Use my credit card for this purchase", false],
  ["how much did I spend on my credit card this month?", false],
  ["How many credits do I need to graduate?", false],
  ["bu dönem kaç AKTS kredim kaldı, mezun olabilir miyim?", false],
  ["paga con mi tarjeta de crédito, cuánto queda", false],
  // A card named beside a real question about this app's credits: still counted.
  ["why did you use so many credits on my credit card form?", true],
  ["add a bug report form to the support page", false],
  ["show failed payments in red", false],
  ["faça uma página de preços com três planos", false],
  ["não quero azul, prefiro verde", false],
  ["crea una tienda de disfraces, que no sea cara", false],
  ["fiyat listesi sayfası ekle", false],
  ["füge eine Preisseite hinzu, nicht zu bunt", false],
  ["ajoute une page de tarifs, pas trop chargée", false],
  ["aggiungi una pagina dei prezzi, non troppo colorata", false],
  ["buat halaman harga untuk toko saya", false],
  ["fix this:\n```js\nif (!ok) throw new Error('not working');\n```", false],
  [
    "TypeError: x is undefined\n    at main (app.js:3:9)\nwhat does this mean?",
    false,
  ],
  // Complaints about the result.
  ["that's wrong, it still doesn't work", false],
  ["the page doesn't open", false],
  ["same error as before", false],
  ["nothing happened when I clicked deploy", false],
  ["you didn't add the footer", false],
  ["não funcionou, continua igual", false],
  ["deu erro de novo", false],
  ["sigue sin funcionar", false],
  ["hala çalışmıyor", false],
  ["funktioniert immer noch nicht", false],
  ["ça ne marche pas", false],
  ["non funziona ancora", false],
  ["masih error", false],
  // Questions about this app's spend.
  ["why is this using so many credits", true],
  ["how many credits do I have left?", true],
  ["you burned all my credits on one page", true],
  ["how much does this cost me?", true],
  ["why is it so expensive", true],
  ["por que gastou tantos créditos?", true],
  ["¿por qué se gastan tantos créditos?", true],
  ["kredilerim neden bitti", true],
  ["warum sind meine Credits so schnell weg?", true],
  ["pourquoi mes crédits sont partis si vite ?", true],
  ["perché ho finito i crediti così presto?", true],
  ["kenapa kredit saya cepat habis", true],
  // Both.
  ["it still doesn't work and it ate my credits", true],
  // Written for the categories a blind test found missing (none of its messages).
  // Not what they asked for.
  ["this is not what I asked for, I wanted a menu", false],
  ["isso não é o que eu pedi", false],
  ["esto no es lo que quería", false],
  ["das ist nicht das, was ich wollte", false],
  ["ce n'est pas ce que j'ai demandé", false],
  ["istediğim bu değil", false],
  ["bukan itu yang saya mau", false],
  ["maine yeh nahi maanga tha", false],
  // An empty result.
  ["the pdf is empty", false],
  ["the preview is blank again", false],
  ["a planilha veio vazia", false],
  ["el archivo está vacío", false],
  ["die Datei ist leer", false],
  ["le fichier est vide", false],
  ["file excel hasilnya kosong", false],
  ["page khali hai", false],
  // You did not fix it.
  ["no arreglaste el botón", false],
  ["você não corrigiu o menu", false],
  ["du hast es nicht behoben", false],
  ["tombolnya belum diperbaiki", false],
  // Hindi.
  ["abhi bhi button nahi chal raha", false],
  ["wahi error aa raha hai", false],
  ["login kaam nahi kar raha", false],
  ["अभी भी काम नहीं कर रहा", false],
  // Still broken, nothing changed.
  ["continua quebrado", false],
  ["nada mudou", false],
  ["sigue roto", false],
  ["no cambió nada después del cambio", false],
  ["hala bozuk", false],
  ["immer noch kaputt", false],
  ["toujours cassé", false],
  ["rien n'a changé", false],
  ["ancora rotto", false],
  ["masih rusak setelah diubah", false],
  ["abhi bhi kharab hai", false],
  ["कुछ नहीं बदला", false],
  ["still need the broken links fixed on my blog", false],
  // Asks that name an error, empty or blank.
  ["write an error message for a wrong password", false],
  ["add an empty state to the cart page", false],
  ["make a blank page template for notes", false],
  ["show a friendly error page when the server is down", false],
  // Running out.
  ["my credits ran out so fast", true],
  ["je n'ai plus de crédits", true],
  ["os créditos acabaram em um dia", true],
  ["kredilerim kalmadı", true],
  ["credits khatam ho gaye", true],
  ["क्रेडिट खत्म हो गए", true],
  // A model's price compared.
  ["is Opus more expensive than DeepSeek?", true],
  ["qual modelo é mais barato que o GPT?", true],
  ["ist Claude teurer als Gemini?", true],
  ["make a table of which phone is cheaper than the other", false],
  // What it costs me.
  ["was kostet mich eine Seite?", true],
  ["quanto me custa fazer um site?", true],
  ["ek website banane me kitna paisa lagta hai", true],
  ["कितने पैसे लगेंगे?", true],
];

const score = (
  pick: (text: string) => boolean,
  want: (row: [string, boolean]) => boolean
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

describe("spend words, over realistic messages in eight languages", () => {
  it("has enough rows to judge by", () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(30);
  });

  it("counts a question about this app's spend, not a pricing page, film credits or users' balance", () => {
    const result = score(asksAboutSpend, (row) => row[1]);
    report("spend", result);
    expect(result.precision).toBeGreaterThanOrEqual(0.95);
    expect(result.recall).toBeGreaterThanOrEqual(0.85);
  });
});
