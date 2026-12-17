/**
 * The last resort for a number nobody gave and the code did not compute. In
 * running text only the sentence that holds it goes; otherwise the smallest
 * block that holds it (a tile, a list item, a table row, a paragraph). Each
 * entry names what went, its section and the number. Round 2 printed a wrong
 * derived figure in a pitch.
 * Self-contained: serialised with Function.prototype.toString.
 */
export function dropNumbers(
  doc: Document,
  numbers: string[],
  poster = false,
  invoice = false
): string[] {
  const dropped: string[] = [];
  const squash = (s: string): string => s.replace(/[\u00a0\u202f]/g, " ");
  const clip = (s: string, max: number): string => {
    const t = s.replace(/\s+/g, " ").trim();
    return t.length > max ? `${t.slice(0, max)}…` : t;
  };
  // The heading a block sits under, so five "What was found" paragraphs are
  // told apart.
  const sectionOf = (el: Element): string => {
    for (let node: Element | null = el; node && node !== doc.body;) {
      for (let prev = node.previousElementSibling; prev;) {
        const inner = prev.matches("h1, h2, h3, h4")
          ? [prev]
          : Array.from(prev.querySelectorAll("h1, h2, h3, h4"));
        const last = inner[inner.length - 1];
        if (last) return clip(last.textContent || "", 60);
        prev = prev.previousElementSibling;
      }
      node = node.parentElement;
    }
    return "";
  };
  const entry = (what: string, block: Element, n: string): string => {
    const section = sectionOf(block);
    return `${what} (${section ? `under "${section}", ` : ""}number ${n})`;
  };
  // A sentence ends at . ! ? or … before a capital, a quote or a bracket: not
  // inside "1.487.140,24" or after "art." before a number.
  const ENDS = /[.!?…]+(?=\s+["“‘'(«¿¡]?\p{Lu})/gu;
  const words = (s: string): number =>
    s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
  const sentences = (text: string): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    let from = 0;
    for (const m of text.matchAll(ENDS)) {
      const to = m.index! + m[0].length;
      out.push([from, to]);
      from = to;
    }
    out.push([from, text.length]);
    return out;
  };
  /**
   * Takes the sentence holding the number out of running text, or returns
   * null when nothing that reads on its own would be left: then the block goes.
   */
  const cutSentence = (block: Element, whole: RegExp): string | null => {
    if (
      !/^(P|LI|DIV|DD|BLOCKQUOTE|FIGCAPTION)$/.test(block.tagName) ||
      block.matches(".tile")
    )
      return null;
    if (block.querySelector("p, li, div, table, ul, ol, h1, h2, h3, h4"))
      return null;
    const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode())
      nodes.push(n as Text);
    const text = nodes.map((n) => n.data).join("");
    const hit = whole.exec(squash(text));
    if (hit == null) return null;
    const spans = sentences(text);
    const [start, end] =
      spans.find(([, to]) => to > hit.index) ?? spans[spans.length - 1]!;
    if (hit.index + hit[0].length > end) return null;
    // Left standing only with a sentence of its own, not just a label such as
    // "What was found.".
    const rest = spans.filter(([from]) => from !== start);
    if (!rest.some(([from, to]) => words(text.slice(from, to)) >= 5))
      return null;
    const marked = Array.from(block.querySelectorAll("*")).filter(
      (el) => (el.textContent || "").trim() !== ""
    );
    let pos = 0;
    for (const n of nodes) {
      const a = pos;
      pos += n.data.length;
      const from = Math.max(start, a);
      const to = Math.min(end, pos);
      if (from < to) n.data = n.data.slice(0, from - a) + n.data.slice(to - a);
    }
    // Inline marks the cut emptied (a bold figure, a data-calc span) go too.
    for (const el of marked.reverse())
      if (
        (el.textContent || "").trim() === "" &&
        !el.matches("img, svg, br") &&
        !el.querySelector("img, svg")
      )
        el.remove();
    return text.slice(start, end);
  };
  for (const n of numbers) {
    // The number whole: "30" is not the end of "£58,300" (live u05).
    const escaped = squash(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const whole = new RegExp(`(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)`);
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const hits: Element[] = [];
    const emptyPrices = new Set<Element>();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || !whole.test(squash(node.textContent || ""))) continue;
      // A field is a position, not a disposable block. Preserve even empty
      // cells, spanning headers, labels and adjacent values in the same field.
      const offer = poster && el.closest(".offers > *, .menu .item");
      const field = el.closest(
        "td, th, dt, dd, .field, .value, .kv, .pair, .meta, address, [data-role]"
      );
      const line = field ?? el.closest("p, li, div");
      const labeled =
        line &&
        (/^[^:\n]{1,80}:/.test(line.textContent ?? "") ||
          line.firstElementChild?.matches("label, .label") ||
          (line.children.length >= 2 &&
            !Array.from(line.childNodes).some(
              (child) => child.nodeType === 3 && child.textContent?.trim()
            ) &&
            line.firstElementChild?.matches("strong, b, span") &&
            !line.querySelector("p, div, li")));
      if (
        !offer &&
        (field ||
          labeled ||
          invoice ||
          (line?.matches("li") && line.children.length >= 2))
      ) {
        const t = (node as Text).data;
        // Never blank a monetary input, calculation or rate on an invoice
        // and still hand over its total. Leave unresolved money to fail closed.
        if (
          invoice &&
          (el.closest(
            "table[data-currency], [data-calc], [data-ref], [data-words], .num, .price"
          ) ||
            /[\p{Sc}%]/u.test(t) ||
            (!/\p{L}/u.test(line?.textContent ?? t) && !field))
        )
          continue;
        const target = line ?? el;
        const value = new RegExp(
          `(?<![\\d.,])${escaped}(?![\\d]|[.,]\\d)(?:[ \\t]*%)?`,
          "gu"
        );
        const rest = t.replace(value, "");
        const cell = el.closest<HTMLTableCellElement>("td, th");
        const row = cell?.closest("tr");
        const header = cell?.closest("table")?.rows[0]?.cells[cell.cellIndex];
        const label =
          row && cell
            ? `row ${row.rowIndex + 1} "${clip(row.cells[0]?.textContent ?? "", 50)}", column ${cell.cellIndex + 1} "${clip(header?.textContent ?? "", 50)}"`
            : `"${clip(target.textContent || "", 80)}"`;
        dropped.push(entry(`a value from ${label}`, target, n));
        (node as Text).data = /^[\p{Sc}\s+−–—-]*$/u.test(rest)
          ? ""
          : rest.replace(/\(\s*\)/g, "");
        continue;
      }
      if (!offer) {
        hits.push(el);
        continue;
      }
      // Keep the offer and its other figures. Ambiguous prices go back
      // for correction instead of costing the whole item.
      if (el.closest("[data-calc], [data-cell], [data-ref]")) continue;
      const price = el.closest(".price");
      const amount = new RegExp(
        `(?:\\p{Sc}|\\b(?:Rs|INR|USD|EUR|GBP)\\.?)\\s*${escaped}(?![\\d]|[.,]\\d)(?:\\s*\\/-)?|(?<![\\d.,])${escaped}\\s*\\p{Sc}(?!\\s*\\d)`,
        "gu"
      );
      const text = (node as Text).data;
      // A space may separate thousands. Never strip a fragment of a price.
      if (
        new RegExp(escaped + "\\s\\d{3}\\b|\\d\\s" + escaped + "\\b").test(text)
      )
        continue;
      const rest = text.replace(amount, "");
      const bare = price && text.trim() === n;
      if (rest !== text || bare) {
        const item = offer.querySelector(".name") ?? offer;
        dropped.push(
          entry(`a price from "${clip(item.textContent || "", 80)}"`, offer, n)
        );
        (node as Text).data = bare ? "" : rest.replace(/\s+[–—|·•-]?\s*$/u, "");
        if (price && !price.textContent?.trim()) emptyPrices.add(price);
      }
    }
    for (const price of emptyPrices) price.remove();
    for (const el of hits) {
      const block =
        el.closest(".tile, li, tr, p, figcaption, .card, h3, h2, td, div") ??
        el;
      if (block === doc.body || !block.isConnected) continue;
      // The number in two sentences: each goes.
      for (let i = 0; i < 20; i++) {
        const sentence = cutSentence(block, whole);
        if (sentence == null) break;
        dropped.push(entry(`a sentence: "${clip(sentence, 80)}"`, block, n));
      }
      if (!whole.test(squash(block.textContent || ""))) continue;
      dropped.push(entry(`"${clip(block.textContent || "", 80)}"`, block, n));
      block.remove();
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
      if (
        !invoice &&
        !h.closest("td, th, dt, dd, .field, .pair, .kv") &&
        (next == null || /^H[1-3]$/.test(next.tagName))
      )
        h.remove();
    }
  return dropped;
}
