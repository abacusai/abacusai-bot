/**
 * Whether a message asks what this app spends, read without a model call:
 * the credit_question count (user-sends.ts), for each new message. It
 * undercounts (a blind set found 40% recall at 100%
 * precision): nothing leaves the computer for it, and nothing is paid.
 * Read in the eight languages, after code and pasted logs are taken out.
 */
import { normalizedText, wordsPattern } from "./complaint.js";

/** Pasted code: a fenced block (closed or not) or inline code. */
const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;

/**
 * How a pasted log or stack line starts, once its indent is taken off. No
 * leading whitespace in the pattern: two whitespace runs in a row rescanned a
 * long one for each of its characters (seconds before the message ran).
 */
const LOG_START =
  /^(?:at\s+\S|\[?\d{4}-\d\d-\d\d[T ]\d|\d\d:\d\d:\d\d[.,]\d|traceback \(most recent call last\)|file ".*", line \d|[\w.]*(?:error|exception)(?::|\s*\[)|npm (?:err|warn)!|\$ |>>> |(?:error|warn|info|debug)[:\]])/i;

/** A pasted log or stack line, or indented code: not words of theirs. */
const isLogLine = (line: string): boolean => {
  const body = line.trimStart();
  return (
    (body !== "" && line.length - body.length >= 4) || LOG_START.test(body)
  );
};

/** Their own prose: no code, no pasted log lines. */
export const proseOf = (text: string): string =>
  text
    .replace(CODE, " ")
    .split("\n")
    .filter((line) => !isLogLine(line))
    .join("\n");

const sentencesOf = (prose: string): string[] => prose.split(/[.!?¿¡\n]+/u);

/** A credit, in each language. */
const CREDIT = wordsPattern([
  "credit*",
  "crédit*",
  "kredi*",
  "kredit*",
  "क्रेडिट*",
]);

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
  // What it costs me
  "kostet mich",
  "kostet das mich",
  "koste mich",
  "me coûte",
  "quanto me custa",
  "vai me custar",
  "cuánto me cuesta",
  "me va a costar",
  "bana kaça",
  "bana maliyeti",
  "kaça mal olur",
  "biayanya berapa",
  "berapa bayar",
  "mi costerà",
  "kitna paisa",
  "kitne paise",
  "kitna kharcha",
  "kitna cost",
  "paise kat",
  "paisa kat",
  "कितना पैसा",
  "कितने पैसे",
  "कितना खर्च",
  "पैसे कट",
]);

/**
 * So many credits, or none left: said of one's own spend, with or without a
 * "my" (Portuguese, Spanish and Hindi drop it).
 */
const STRONG = wordsPattern([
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
  "itne",
  "itna",
  "इतने",
  // Running out
  "ran out",
  "run out",
  "running out",
  "out of",
  "no more",
  "finished",
  "used up",
  "so fast",
  "so quickly",
  "acabaram",
  "acabou",
  "sem",
  "não tenho mais",
  "se acabaron",
  "se acabó",
  "sin",
  "ya no tengo",
  "no me quedan",
  "kalmadı",
  "bitti",
  "aufgebraucht",
  "keine",
  "plus de",
  "plus aucun",
  "finiti",
  "esauriti",
  "non ho più",
  "habis",
  "tidak ada lagi",
  "khatam",
  "khatm",
  "khtm",
  "khatam ho gaye",
  "nahi bache",
  "खत्म",
  "ख\u093cत्म",
]);

/** A model's price compared: "is Opus more expensive than DeepSeek?" */
const COMPARED = wordsPattern([
  "more expensive than",
  "cheaper than",
  "costs more than",
  "costs less than",
  "pricier than",
  "which is cheaper",
  "which one is cheaper",
  "which is more expensive",
  "mais caro que",
  "mais barato que",
  "custa mais que",
  "qual é mais barato",
  "más caro que",
  "más barato que",
  "cuesta más que",
  "cuál es más barato",
  "daha pahalı",
  "daha ucuz",
  "teurer als",
  "billiger als",
  "günstiger als",
  "plus cher que",
  "moins cher que",
  "coûte plus que",
  "più caro di",
  "più economico di",
  "costa più di",
  "lebih mahal",
  "lebih murah",
  "zyada mehenga",
  "jyada mehenga",
  "zyada mahenga",
  "se sasta",
  "से सस्ता",
  "से महंगा",
]);

/** A payment card or a credit score: another kind of credit, read as if absent. */
const CARD = new RegExp(
  wordsPattern([
    "credit card*",
    "credit score*",
    "kredi kart*",
    "kreditkart*",
    "carte de crédit",
    "cartes de crédit",
    "cartão de crédito",
    "cartões de crédito",
    "tarjeta de crédito",
    "tarjetas de crédito",
    "carta di credito",
    "carte di credito",
    "kartu kredit",
    "क्रेडिट कार्ड",
  ]).source,
  "gu"
);

/** School credits: a sentence about a degree's or a course's credits is not about this app. */
const SCHOOL = wordsPattern([
  "graduat*",
  "semester*",
  "degree",
  "college*",
  "universit*",
  "ects",
  "akts",
  "gpa",
  "diploma*",
  "üniversite*",
  "mezun*",
  "faculdade",
  "universidad*",
  "laurea",
  "kuliah",
  "sks",
  "कॉलेज",
  "डिग्री",
]);

/** A model, or the app's router: what a price comparison here is about. */
const MODEL = wordsPattern([
  "model*",
  "modèle*",
  "modell*",
  "claude",
  "opus",
  "sonnet",
  "haiku",
  "gpt*",
  "gemini",
  "deepseek*",
  "llama",
  "grok",
  "router",
  "routellm",
  "route-llm",
  "yapay zeka",
]);

/** How many words apart a credit and its spend word may be. */
const NEAR_WORDS = 4;

// Devanagari's vowel signs are marks: a word keeps them.
const wordsOf = (sentence: string): string[] =>
  sentence.match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];

/** A sentence that asks about this app's credits: a credit word near a spend word, theirs, not others'. */
const asksAboutCredits = (sentence: string): boolean => {
  if (THEIRS.test(sentence) || SCHOOL.test(sentence)) return false;
  const words = wordsOf(sentence.replace(CARD, " "));
  const credits = words.flatMap((word, at) => (CREDIT.test(word) ? [at] : []));
  if (credits.length === 0) return false;
  const near = (at: number): string =>
    words
      .slice(Math.max(0, at - NEAR_WORDS), at + NEAR_WORDS + 1)
      .filter((_, i, around) => around[i] !== words[at])
      .join(" ");
  // None left or so many: theirs whoever says it. Otherwise a spend word, said of their own.
  if (credits.some((at) => STRONG.test(near(at)))) return true;
  return MINE.test(sentence) && credits.some((at) => SPEND.test(near(at)));
};

/**
 * The message asks about what this app spends: credits used up, left, gone
 * or why so many ("why is this using so many credits", "kredilerim neden
 * bitti", "क्रेडिट खत्म"), what it costs them ("was kostet mich das", "kitna
 * paisa lagta"), or a model's price against another's. A site's pricing
 * page, a film's credits or another app's users' balance is not.
 */
export const asksAboutSpend = (text: string): boolean => {
  const prose = normalizedText(proseOf(text));
  if (COST_ASKS.test(prose)) return true;
  return sentencesOf(prose).some(
    (sentence) =>
      (COMPARED.test(sentence) && MODEL.test(sentence)) ||
      asksAboutCredits(sentence)
  );
};
