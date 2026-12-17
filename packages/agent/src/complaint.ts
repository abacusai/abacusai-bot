/**
 * The user's words naming a problem: the success pitch's veto (contract
 * success-pitch.ts re-exports these). The usage counts read them too, for a
 * complaint about credits (usage-words.ts).
 */

const escape = (word: string): string =>
  word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * One pattern for a word list, on letter boundaries in any script (`\b` only
 * knows ASCII). Alternatives of literals, so matching stays linear.
 */
export const wordsPattern = (words: readonly string[]): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${words
      .map((word) =>
        word.endsWith("*")
          ? escape(word.slice(0, -1))
          : `${escape(word)}(?![\\p{L}\\p{N}])`
      )
      .join("|")})`,
    "u"
  );

export const normalizedText = (text: string): string =>
  text
    .normalize("NFC")
    .toLowerCase()
    // "İ" lowercases to "i" and a combining dot outside Turkish.
    .replace(/̇/g, "")
    .replace(/[’`]/g, "'")
    .trim();

/**
 * A problem with the result: a negation, a failure, a repeat ask. Any of
 * these vetoes praise, and after the card they withdraw it.
 */
const COMPLAINT_WORDS = [
  // English
  "not",
  "no",
  "don't",
  "doesn't",
  "didn't",
  "isn't",
  "wasn't",
  "aren't",
  "can't",
  "couldn't",
  "won't",
  "dont",
  "doesnt",
  "didnt",
  "isnt",
  "cant",
  "wont",
  "broken",
  "broke",
  "error*",
  "bug*",
  "wrong",
  "still",
  "again",
  "fail*",
  "problem*",
  "issue*",
  "nothing",
  "missing",
  "useless",
  "terrible",
  "awful",
  "worst",
  "where is",
  "would be nice",
  // Português
  "não",
  "nao",
  "erro*",
  "ainda",
  "de novo",
  "nada",
  "nenhum*",
  "quebr*",
  "péssim*",
  "pessim*",
  "horrível",
  "ruim",
  "seria bom",
  "seria legal",
  "cadê",
  // Türkçe
  "değil",
  "degil",
  "olmad*",
  "olmuyor",
  "çalışmı*",
  "calismi*",
  "açılmı*",
  "hata*",
  "hâlâ",
  "hala",
  "tekrar",
  "yanlış",
  "hiç",
  "berbat",
  "kötü",
  "olsa iyi",
  "siktir*",
  // Español
  "todavía",
  "otra vez",
  "mal",
  "falla*",
  "roto",
  // Deutsch, Français, Italiano
  "nicht",
  "kein*",
  "fehler*",
  "immer noch",
  "kaputt",
  "pas",
  "erreur*",
  "encore",
  "cassé",
  "non",
  "errore",
  "ancora",
  "rotto",
  // Bahasa Indonesia
  "tidak",
  "belum",
  "gagal",
  "salah",
];

const COMPLAINT = wordsPattern(COMPLAINT_WORDS);

/** A message that names a problem with the result. */
export const isComplaint = (text: string): boolean =>
  COMPLAINT.test(normalizedText(text));
