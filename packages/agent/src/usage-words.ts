/**
 * What a user's message says, for the usage counts (user-sends.ts): a
 * complaint about the result, and a question about what this app spends.
 * Stricter than the success pitch's veto words (complaint.ts), which take any
 * "not" or "still": a count the owner judges models by must not include
 * "make it not blue" or "a pricing page". Read in the eight languages the
 * other word lists cover, after code and pasted logs are taken out.
 */
import { isComplaint, normalizedText, wordsPattern } from "./complaint.js";

/** Pasted code: a fenced block (closed or not) or inline code. */
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

/** A pasted log or stack line, not words of theirs. */
const LOG_LINE =
  /^\s*(?:at\s+\S|\[?\d{4}-\d\d-\d\d[T ]\d|\d\d:\d\d:\d\d[.,]\d|traceback \(most recent call last\)|file ".*", line \d|[\w.]*(?:error|exception)(?::|\s*\[)|npm (?:err|warn)!|\$ |>>> |(?:error|warn|info|debug)[:\]]|\s{4,}\S)/i;

/** Their own prose: no code, no pasted log lines. */
export const proseOf = (text: string): string =>
  text
    .replace(CODE, " ")
    .split("\n")
    .filter((line) => !LOG_LINE.test(line))
    .join("\n");

/** Phrases that say the result did not work, in each language. Never a bare "not" or "still". */
const RESULT_COMPLAINTS = [
  // English
  "doesn't work",
  "doesnt work",
  "does not work",
  "didn't work",
  "didnt work",
  "did not work",
  "isn't working",
  "is not working",
  "not working",
  "won't work",
  "stopped working",
  "still not",
  "still doesn't",
  "still doesnt",
  "still don't",
  "still isn't",
  "still broken",
  "still wrong",
  "still the same",
  "still failing",
  "still getting",
  "still shows",
  "same problem",
  "same error",
  "same issue",
  "nothing happened",
  "nothing happens",
  "nothing changed",
  "doesn't open",
  "won't open",
  "can't open",
  "doesn't load",
  "won't load",
  "not loading",
  "doesn't show",
  "not showing",
  "is broken",
  "it's broken",
  "its broken",
  "you broke",
  "broke it",
  "wrong",
  "an error",
  "error again",
  "errors again",
  "it failed",
  "failed again",
  "keeps failing",
  "it crashes",
  "it crashed",
  "keeps crashing",
  "there's a bug",
  "still a bug",
  "you didn't",
  "you did not",
  "it didn't",
  "it did not",
  "that didn't",
  "this didn't",
  // Português
  "não funciona",
  "nao funciona",
  "não funcionou",
  "nao funcionou",
  "não está funcionando",
  "não ta funcionando",
  "não tá funcionando",
  "não abre",
  "não abriu",
  "não carrega",
  "não mudou",
  "não apareceu",
  "não aconteceu nada",
  "nada aconteceu",
  "ainda não",
  "ainda nao",
  "continua igual",
  "continua errado",
  "mesmo erro",
  "mesmo problema",
  "deu erro",
  "dá erro",
  "da erro",
  "está errado",
  "ta errado",
  "tá errado",
  "errado",
  "quebrou",
  "quebrado",
  "bugou",
  // Español
  "no funciona",
  "no funcionó",
  "no funciono",
  "no sirve",
  "no abre",
  "no carga",
  "no cambió",
  "no pasó nada",
  "no hace nada",
  "sigue igual",
  "sigue sin",
  "sigue mal",
  "sigue fallando",
  "todavía no",
  "aún no",
  "mismo error",
  "mismo problema",
  "da error",
  "sale un error",
  "está mal",
  "está roto",
  "falló",
  // Türkçe
  "çalışmıyor",
  "calismiyor",
  "çalışmadı",
  "calismadi",
  "olmadı",
  "olmuyor",
  "açılmıyor",
  "acilmiyor",
  "yüklenmiyor",
  "hata veriyor",
  "hata verdi",
  "aynı hata",
  "aynı sorun",
  "yanlış",
  "bozuk",
  "bozuldu",
  "hiçbir şey olmadı",
  "değişmedi",
  // Deutsch
  "funktioniert nicht",
  "geht nicht",
  "klappt nicht",
  "hat nicht funktioniert",
  "immer noch nicht",
  "immer noch falsch",
  "gleicher fehler",
  "gleiche fehler",
  "selber fehler",
  "selbe fehler",
  "gleiches problem",
  "ist kaputt",
  "kaputt",
  "falsch",
  "nichts passiert",
  "öffnet nicht",
  "lädt nicht",
  "bekomme einen fehler",
  "zeigt einen fehler",
  // Français
  "ne marche pas",
  "marche pas",
  "ne fonctionne pas",
  "fonctionne pas",
  "n'a pas marché",
  "n'a pas fonctionné",
  "toujours pas",
  "encore une erreur",
  "même erreur",
  "même problème",
  "c'est faux",
  "c'est cassé",
  "cassé",
  "rien ne se passe",
  "il ne se passe rien",
  "ne s'ouvre pas",
  "ne charge pas",
  "j'ai une erreur",
  "il y a une erreur",
  // Italiano
  "non funziona",
  "non ha funzionato",
  "non va",
  "ancora non",
  "stesso errore",
  "stesso problema",
  "sbagliato",
  "è rotto",
  "non succede niente",
  "non è successo niente",
  "non si apre",
  "non carica",
  "dà errore",
  "c'è un errore",
  // Bahasa Indonesia
  "tidak berfungsi",
  "tidak jalan",
  "nggak jalan",
  "gak jalan",
  "ga jalan",
  "tidak bisa dibuka",
  "error lagi",
  "masih error",
  "masih salah",
  "masih belum",
  "masih tidak",
  "masih gak",
  "sama saja",
  "rusak",
  "tidak terjadi apa-apa",
  "gagal",
];

const RESULT_COMPLAINT = wordsPattern(RESULT_COMPLAINTS);

/** The message says the result did not work ("it still doesn't open", "mesmo erro"). */
export const isResultComplaint = (text: string): boolean =>
  RESULT_COMPLAINT.test(normalizedText(proseOf(text)));

/** A credit, in each language. */
const CREDIT = wordsPattern(["credit*", "crédit*", "kredi*", "kredit*"]);

/** Using them up, how many, or why: the spend side of a question about credits. */
const SPEND = wordsPattern([
  // English
  "use",
  "used",
  "uses",
  "using",
  "spend*",
  "spent",
  "burn*",
  "eat*",
  "ate",
  "consum*",
  "gone",
  "left",
  "remaining",
  "drain*",
  "wast*",
  "lost",
  "deduct*",
  "charged",
  "many",
  "much",
  "out of",
  "ran out",
  "run out",
  "why",
  // Português
  "gast*",
  "consum*",
  "sobr*",
  "resta*",
  "acab*",
  "foram",
  "muitos",
  "quantos",
  "por que",
  "porque",
  "cadê",
  // Español
  "quedan",
  "queda",
  "muchos",
  "cuántos",
  "cuantos",
  "por qué",
  // Türkçe
  "harca*",
  "tüket*",
  "bitti",
  "kaldı",
  "gitti",
  "neden",
  "niye",
  "kaç",
  // Deutsch
  "verbrauch*",
  "aufgebraucht",
  "weg",
  "übrig",
  "viele",
  "warum",
  // Français
  "consomm*",
  "utilis*",
  "dépens*",
  "reste",
  "restent",
  "partis",
  "autant",
  "combien",
  "pourquoi",
  // Italiano
  "usat*",
  "spesi",
  "rimast*",
  "rimangono",
  "finit*",
  "tanti",
  "quanti",
  "perché",
  // Bahasa Indonesia
  "habis",
  "terpakai",
  "dipakai",
  "sisa",
  "boros",
  "banyak",
  "berapa",
  "kenapa",
  "mengapa",
  "kok",
]);

/** The speaker, this app or this chat: whose credits the question is about. */
const MINE = wordsPattern([
  "i",
  "i'm",
  "i've",
  "me",
  "my",
  "mine",
  "we",
  "our",
  "us",
  "you",
  "your",
  "this",
  "it",
  "eu",
  "meu*",
  "minha*",
  "você",
  "voce",
  "isso",
  "isto",
  "yo",
  "mi",
  "mis",
  "esto",
  "eso",
  "ben",
  "benim",
  "bana",
  "kredim",
  "kredilerim",
  "bu",
  "ich",
  "mein*",
  "mir",
  "mich",
  "du",
  "das",
  "es",
  "je",
  "j'",
  "mon",
  "mes",
  "ma",
  "moi",
  "m'",
  "tu",
  "vous",
  "ça",
  "cela",
  "io",
  "mio",
  "miei",
  "mia",
  "mie",
  "questo",
  "saya",
  "aku",
  "kreditku",
  "kamu",
  "ini",
]);

/** Other people's credits: a site that shows its users' balance is not a question to this app. */
const THEIRS = wordsPattern([
  "user",
  "users",
  "customer*",
  "client",
  "clients",
  "each",
  "per",
  "player*",
  "student*",
  "member*",
  "usuário*",
  "usuario*",
  "cliente*",
  "cada",
  "kullanıcı*",
  "müşteri*",
  "nutzer*",
  "kunde*",
  "jeder",
  "utilisateur*",
  "chaque",
  "utent*",
  "ogni",
  "pengguna",
  "pelanggan",
  "setiap",
]);

/** A question about what this app costs them, worded without "credits". */
const COST_ASKS = wordsPattern([
  "how much does this cost",
  "how much does it cost",
  "how much will this cost",
  "how much will it cost",
  "how much did this cost",
  "how much did it cost",
  "why is this so expensive",
  "why is it so expensive",
  "why so expensive",
  "so expensive",
  "too expensive",
  "costing me",
  "cost me",
  "costs me",
  "charged me",
  "quanto custa",
  "quanto isso custa",
  "quanto vai custar",
  "por que tão caro",
  "tão caro",
  "muito caro",
  "me cobrou",
  "me custou",
  "gastou muito",
  "gastando muito",
  "cuánto cuesta",
  "cuanto cuesta",
  "cuánto me cuesta",
  "por qué tan caro",
  "tan caro",
  "muy caro",
  "me cobró",
  "me costó",
  "ne kadar tutar",
  "neden bu kadar pahalı",
  "çok pahalı",
  "was kostet das",
  "wie viel kostet",
  "wieviel kostet",
  "warum so teuer",
  "zu teuer",
  "so teuer",
  "combien ça coûte",
  "combien coûte",
  "pourquoi si cher",
  "trop cher",
  "ça me coûte",
  "quanto costa",
  "quanto mi costa",
  "perché così caro",
  "troppo caro",
  "mi costa",
  "berapa biaya",
  "berapa harganya",
  "kenapa mahal",
  "terlalu mahal",
  "kok mahal",
  "mahal banget",
]);

/** "So many credits": said of one's own spend, with or without a "my" (Portuguese and Spanish drop it). */
const SO_MANY = wordsPattern([
  "so many",
  "too many",
  "tantos",
  "tantas",
  "tanti",
  "tante",
  "so viele",
  "autant de",
  "trop de",
  "çok fazla",
  "sebanyak",
]);

/** How many words apart a credit and its spend word may be. */
const NEAR_WORDS = 4;

const wordsOf = (sentence: string): string[] =>
  sentence.match(/[\p{L}\p{N}']+/gu) ?? [];

/** A sentence that asks about this app's credits: a credit word near a spend word, theirs, not others'. */
const asksAboutCredits = (sentence: string): boolean => {
  if (THEIRS.test(sentence)) return false;
  const words = wordsOf(sentence);
  const credits = words.flatMap((word, at) => (CREDIT.test(word) ? [at] : []));
  if (credits.length === 0) return false;
  if (
    credits.some((at) =>
      SO_MANY.test(words.slice(Math.max(0, at - 2), at).join(" "))
    )
  )
    return true;
  if (!MINE.test(sentence)) return false;
  // Two-word spend forms ("out of", "por que") are matched on the words around each credit.
  return credits.some((at) =>
    SPEND.test(
      words
        .slice(Math.max(0, at - NEAR_WORDS), at + NEAR_WORDS + 1)
        .filter((_, i, near) => near[i] !== words[at])
        .join(" ")
    )
  );
};

/**
 * The message asks about what this app spends: credits used up, left, or
 * why so many ("why is this using so many credits", "kredilerim neden bitti"),
 * or what it costs them ("how much does this cost"). A site's pricing page, a
 * film's credits or another app's users' balance is not.
 */
export const asksAboutSpend = (text: string): boolean => {
  const prose = normalizedText(proseOf(text));
  if (COST_ASKS.test(prose)) return true;
  return prose.split(/[.!?¿¡\n]+/u).some(asksAboutCredits);
};

/** Credits, cost, price, spending or paying, in the languages the complaint words cover. */
const COST_WORDS = [
  "spend*",
  "spent",
  "gasta*",
  "gaste*",
  "gasto*",
  "gastou",
  "harca*",
  "dépens*",
  "spesa",
  "spese",
  "ausgeben",
  "verbrauch*",
  "boros",
  "credit*",
  "crédit*",
  "kredi*",
  "kredit*",
  "cost*",
  "custo*",
  "coût*",
  "kosten",
  "biaya",
  "price*",
  "pricing",
  "preço*",
  "precio*",
  "preis*",
  "prix",
  "prezzo",
  "fiyat*",
  "harga",
  "expensive",
  "pricey",
  "caro",
  "teuer",
  "cher",
  "chère",
  "pahalı",
  "mahal",
  "money",
  "dinheiro",
  "dinero",
  "geld",
  "argent",
  "soldi",
  "uang",
  "pay",
  "paid",
  "paying",
  "charged",
  "pagar",
  "pago",
  "cobr*",
  "ödeme*",
  "zahlen",
  "payer",
  "pagare",
  "bayar*",
];

const COST = wordsPattern(COST_WORDS);

/**
 * A complaint that names credits or cost ("it ate my credits and still
 * didn't work"): the success pitch's complaint words with a cost word, in
 * their own prose.
 */
export const isCreditComplaint = (text: string): boolean => {
  const prose = proseOf(text);
  return isComplaint(prose) && COST.test(normalizedText(prose));
};
