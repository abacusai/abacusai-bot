/**
 * For a button whose label is a sentence (a card's action): the label wraps
 * and the button never grows past its row, a long word (German, Turkish)
 * breaking too, so nothing leaves the card at any width.
 */
export const wrappingLabel =
  "h-auto min-h-6 max-w-full py-1 text-start whitespace-normal [overflow-wrap:anywhere]";
