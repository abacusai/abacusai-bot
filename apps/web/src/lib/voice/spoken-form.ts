/**
 * A sentence of the talker's reply as the voice says it. Whatever the model
 * writes: no markdown marks (bold, code ticks, headings, list numbers and
 * bullets), and no stock opener ("Sure,", "Happy to!", "Great question.")
 * at the start of a reply. An opener alone is dropped whole, and the next
 * sentence is the reply's first. Its words stay in the transcript as written.
 */
const OPENER =
  /^(?:sure|of course|happy to(?: help)?|absolutely|certainly|great question|good question|okay so|ok so|(?:alright|all right)(?: so)?)\b\s*(?:[,!.:;—–-]+|$)\s*/i;

export const spokenForm = (sentence: string, first: boolean): string => {
  let text = sentence
    .replace(/\*\*|__|`+/g, "")
    .replace(/^\s*#+\s+/, "")
    .replace(/^\s*(?:\d+[.)]|[-*•])\s+/, "")
    .trim();
  if (first) {
    text = text.replace(OPENER, "");
    text = text.charAt(0).toUpperCase() + text.slice(1);
  }
  return text;
};
