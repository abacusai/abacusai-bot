/**
 * The words of the request, lower-cased: what may stay of a line once a
 * number nobody gave is taken out of it.
 */
export const requestWords = (text: string): string[] => [
  ...new Set(
    text
      .normalize("NFC")
      .toLowerCase()
      .match(/\p{L}[\p{L}\p{M}'’]*/gu) ?? []
  ),
];

/**
 * A line without one number (its currency sign, and a separator left at an
 * end, go with it), and whether what is left is only the request's words.
 * Self-contained: serialised with Function.prototype.toString.
 */
export function takeOutNumber(
  text: string,
  n: string,
  words: string[]
): { rest: string; own: boolean } {
  const squash = (s: string): string =>
    s.normalize("NFKC").replace(/[\u00a0\u202f]/g, " ");
  // faithful.ts's CURRENCY_CODES (a test holds them the same): serialised
  // into the page, this cannot import it.
  const codes =
    "Rs|INR|USD|EUR|GBP|AED|SAR|TL|TRY|BRL|MXN|IDR|JPY|CNY|KRW|zł|kr|lei|rupees?|dollars?|euros?|pounds?|lira|reais|yen|yuan|won|dirhams?|riyals?|pesos?|rupiah";
  const escaped = squash(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rest = squash(text)
    .replace(
      new RegExp(
        `(?:\\p{Sc}|R\\$|(?<![\\p{L}])(?:${codes})\\.?)?\\s*(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)(?:\\s*\\/-|\\s*\\p{Sc}|\\s*(?:${codes})(?![\\p{L}]))?`,
        "giu"
      ),
      " "
    )
    .replace(/\s+/g, " ")
    .replace(/^[\s:–—|·•,@-]+|[\s:–—|·•,@-]+$/g, "");
  const known = new Set(words);
  const left =
    rest
      .normalize("NFC")
      .toLowerCase()
      .match(/\p{L}[\p{L}\p{M}'’]*/gu) ?? [];
  return { rest, own: left.every((w) => known.has(w)) };
}

/**
 * The last resort for a number nobody gave and the code did not compute: the
 * number goes, and the item keeps the user's own words ("Coffee ₹120" prints
 * "Coffee"; a café poster lost all six offers to made-up prices). A line the
 * model wrote around the number goes whole, as the smallest block that holds
 * it (a tile, a list item, a table row, a paragraph): round 2 printed a wrong
 * derived figure in a pitch.
 * Self-contained: serialised with Function.prototype.toString; `takeOut` is
 * takeOutNumber, passed in as source.
 */
export function dropNumbers(
  doc: Document,
  numbers: string[],
  words: string[],
  takeOut: typeof takeOutNumber
): string[] {
  const dropped: string[] = [];
  const squash = (s: string): string =>
    s.normalize("NFKC").replace(/[\u00a0\u202f]/g, " ");
  const said = (el: Element): string =>
    (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
  for (const n of numbers) {
    // The number whole: "30" is not the end of "£58,300" (live u05).
    const escaped = squash(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const whole = new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`);
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const hits: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (whole.test(squash(node.textContent || "")) && node.parentElement)
        hits.push(node as Text);
    }
    for (const node of hits) {
      const el = node.parentElement;
      if (el == null || !node.isConnected) continue;
      const block =
        el.closest(".tile, li, tr, p, figcaption, .card, h3, h2, td, div") ??
        el;
      if (block === doc.body) continue;
      const line = said(block);
      if (takeOut(el.textContent || "", n, words).rest === "") {
        // The number in an element of its own (a price tag): only it goes.
        el.remove();
        dropped.push(`${n} (from "${line}")`);
      } else if (takeOut(block.textContent || "", n, words).own) {
        const t = node.textContent || "";
        node.textContent = `${/^\s/.test(t) ? " " : ""}${takeOut(t, n, words).rest}${/\s$/.test(t) ? " " : ""}`;
        dropped.push(`${n} (from "${line}")`);
      } else {
        block.remove();
        dropped.push(line);
      }
    }
  }
  // A heading left with nothing under it goes too: a CV printed "Profile"
  // over an empty space once its only paragraph was dropped.
  if (dropped.length > 0)
    for (const h of Array.from(doc.body.querySelectorAll("h2, h3"))) {
      let next = h.nextElementSibling;
      while (
        next != null &&
        (next.textContent || "").trim() === "" &&
        !next.querySelector("img, svg")
      )
        next = next.nextElementSibling;
      if (next == null || /^H[1-3]$/.test(next.tagName)) h.remove();
    }
  return dropped;
}
