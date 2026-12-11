/**
 * Roughly how many tokens a text costs, by the script of each character.
 * Tokenizers spend about four characters a token on ASCII but near one on
 * Devanagari or Han, so four characters a token under-counts most of the
 * world's writing: a Hindi paste judged at a third of its size slips past the
 * check that summarises a full chat before sending. Rates per character are
 * in RATES; ASCII stays exactly four characters a token.
 */
import { estimateTokens } from "@earendil-works/pi-coding-agent";

/**
 * [last code point of the range, tokens per character], in order. Checked
 * against DeepSeek V4.1 Flash's own counts (7 Dec) of everyday sentences
 * and of notes in uncommon words, which cost more: no script is judged
 * under them. An accented Latin letter splits the word it sits in, so it
 * costs about two tokens on its own; Vietnamese tone letters, whole syllables
 * to the tokenizer, cost far less (8 Dec, measured).
 */
const RATES: readonly (readonly [number, number])[] = [
  [0x2af, 2], // Latin-1 Supplement, Latin Extended-A and B, IPA
  [0x36f, 1], // spacing modifiers, combining marks
  [0x3ff, 0.6], // Greek
  [0x52f, 0.5], // Cyrillic
  [0x8ff, 0.6], // Armenian, Hebrew, Arabic, Syriac, Thaana
  [0x10ff, 0.75], // Indic scripts, Sinhala, Thai, Lao, Tibetan, Myanmar, Georgian
  [0x11ff, 1.1], // Hangul jamo
  [0x177f, 0.6], // Ethiopic, Cherokee, Canadian syllabics, Ogham, Runic, Philippine
  [0x17ff, 0.75], // Khmer
  [0x1dff, 0.6], // Mongolian to phonetic extensions
  [0x1eff, 0.6], // Latin Extended Additional (Vietnamese tone letters)
  [0x2dff, 0.6], // Greek Extended, punctuation, symbols
  [0xa4cf, 1], // CJK radicals, kana, bopomofo, Han, Yi
  [0xabff, 0.75], // Southeast Asian scripts
  [0xd7ff, 1.1], // Hangul syllables
  [0xf8ff, 0.6], // a lone surrogate, private use
  [0xfaff, 1], // CJK compatibility ideographs
  [0xfe0f, 0.5], // presentation forms, variation selectors
  [0xffef, 1], // CJK compatibility forms, halfwidth and fullwidth forms
  [0xffff, 0.6],
];

/** Beyond the Basic Multilingual Plane: emoji and rare Han, a few tokens each. */
const ASTRAL = 2;

/** Each Basic Multilingual Plane character's rate, filled from RATES once. */
const BMP = new Float64Array(0x10000);
{
  let first = 0x80;
  for (const [last, rate] of RATES) {
    BMP.fill(rate, first, last + 1);
    first = last + 1;
  }
}

/** The last long text counted: the system prompt is counted on every check. */
let memo: { text: string; tokens: number } | null = null;

export const textTokens = (text: string): number => {
  if (memo?.text === text) return memo.tokens;
  let ascii = 0;
  let other = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) ascii++;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      index + 1 < text.length &&
      (text.charCodeAt(index + 1) & 0xfc00) === 0xdc00
    ) {
      other += ASTRAL;
      index++;
    } else other += BMP[code] ?? 0.6;
  }
  const tokens = Math.ceil(ascii / 4 + other);
  if (text.length >= 4096) memo = { text, tokens };
  return tokens;
};

type Message = Parameters<typeof estimateTokens>[0];

/** The text pi counts in a message, block by block, as `estimateTokens` reads it. */
const textsOf = (message: Message): string[] => {
  const m = message as {
    role?: string;
    content?: unknown;
    command?: string;
    output?: string;
    summary?: string;
  };
  const blocks = (content: unknown): string[] =>
    typeof content === "string"
      ? [content]
      : Array.isArray(content)
        ? content.flatMap((block: Record<string, unknown>) =>
            block.type === "text" && typeof block.text === "string"
              ? [block.text]
              : block.type === "thinking" && typeof block.thinking === "string"
                ? [block.thinking]
                : block.type === "toolCall"
                  ? [String(block.name ?? ""), JSON.stringify(block.arguments)]
                  : []
          )
        : [];
  switch (m.role) {
    case "user":
    case "assistant":
    case "custom":
    case "toolResult":
      return blocks(m.content);
    case "bashExecution":
      return [m.command ?? "", m.output ?? ""];
    case "branchSummary":
    case "compactionSummary":
      return [m.summary ?? ""];
    default:
      return [];
  }
};

/**
 * A message's tokens: pi's estimate with its text counted by script (images
 * and anything else pi counts stay as pi counts them).
 */
export const messageTokens = (message: Message): number => {
  const texts = textsOf(message);
  const chars = texts.reduce((sum, text) => sum + text.length, 0);
  const rest = Math.max(0, estimateTokens(message) - Math.ceil(chars / 4));
  return rest + texts.reduce((sum, text) => sum + textTokens(text), 0);
};

/**
 * The provider's count over our estimate of the same request: what estimates
 * by script still miss (a tokenizer's own drift; tool schemas run nearer
 * three characters a token than four). Never below 1 (an estimate never
 * shrinks), at most 2.
 */
export const countScale = (sent: number, estimated: number): number =>
  estimated > 0 ? Math.min(2, Math.max(1, sent / estimated)) : 1;
