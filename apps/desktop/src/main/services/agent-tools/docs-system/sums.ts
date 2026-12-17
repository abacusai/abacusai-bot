/**
 * Sums worked out in code, never by the model. The model marks up what each
 * number is; this fills in every amount, subtotal, discount, tax, total and
 * marks total, then checks the marks against what the brief asked for.
 *
 * Money: a table with data-currency="BRL"; each line `tr[data-qty][data-unit]`
 * (or `tr[data-amount]` for a lump sum); cells `td[data-cell="unit"]` and
 * `td[data-cell="amount"]` are written here. Rows data-role="subtotal",
 * "discount" (data-pct), "tax" (data-pct) and "total". Anywhere else,
 * `[data-ref="subtotal|discount|tax|total"]` repeats a figure (a "tax" next to
 * CGST or SGST repeats that component), and
 * `[data-words="total"]` writes it in English words.
 *
 * Marks: each question `[data-q][data-marks]` with an empty `.marks`;
 * `.section` wraps questions and holds `[data-ref="section-marks"]`;
 * `[data-ref="total-marks"]` and `[data-ref="marks-of"][data-q]` (in a key)
 * are written here.
 *
 * Self-contained (no imports, no closures) because it is serialised into the
 * print window with Function.prototype.toString.
 */
export type SumsReport = {
  total: number | null;
  marks: number | null;
  /** Every value the code worked out, for the faithfulness check. */
  computed: number[];
  computedWords: string[];
  assumedRate: boolean;
  problems: string[];
};

/** Run after filling calculated fields and dropping unsupported prices.
 * Serialized into the print window separately from applySums. */
export function dropPriceNotes(doc: Document): number {
  const placeholder = /^(?:[\p{Sc}\s_.…–—-]*|\[price\])$/iu;
  const note =
    /^(?:(?:all )?prices? (?:shown are sample prices|include (?:all )?taxes|inclusive of (?:taxes|GST|VAT)|from [_.… ]+|to be filled in)|sample prices|inclusive of (?:taxes|GST|VAT))(?:\s*[—–-]\s*(?:please edit them before printing|replace with your own))?[.!]?$/i;
  let gone = 0;
  const roots = new Set<Element>();
  for (const grid of Array.from(doc.querySelectorAll(".menu, .offers"))) {
    const root = grid.closest(".poster") ?? doc.body;
    roots.add(root);
    for (const price of Array.from(grid.querySelectorAll(".price"))) {
      const t = (price.textContent || "").trim();
      if (
        price.matches("[data-calc], [data-ref], [data-cell], [data-words]") ||
        price.querySelector(
          "[data-calc], [data-ref], [data-cell], [data-words], img, svg"
        )
      )
        continue;
      if (
        placeholder.test(t) ||
        (/^price$/i.test(t) && price.querySelector(".blank"))
      )
        price.remove();
    }
  }
  for (const root of roots) {
    if (root.querySelector(".price, table[data-currency]")) continue;
    for (const el of Array.from(
      root.querySelectorAll("p, small, li, figcaption, .note, footer span")
    )) {
      if (el.closest(".menu, .offers, .item")) continue;
      const text = (el.textContent || "").trim();
      // The print window has already converted underscores to empty spans.
      const fromBlank =
        /^prices? from$/i.test(text) &&
        el.children.length === 1 &&
        el.firstElementChild?.matches(".blank.bare:empty");
      if (fromBlank || (!el.children.length && note.test(text))) {
        el.remove();
        gone++;
      }
    }
  }
  return gone;
}

export function applySums(
  doc: Document,
  ask: {
    totalMarks: number | null;
    briefNumbers?: number[];
    invoice?: boolean;
    gst?: number[];
    suppliedRates?: number[];
  }
): SumsReport {
  const invoice = ask.invoice === true;
  let assumedRate = false;
  const problems: string[] = [];
  const computedWords: string[] = [];
  const computed: number[] = [];
  const lang = doc.documentElement.getAttribute("lang") || "en-GB";
  const num = (v: string | null): number => {
    if (v == null) return NaN;
    const s = v.trim();
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  };
  let lastTotal: number | null = null;

  const rowText = (row: Element): string =>
    Array.from(row.children, (cell) => cell.textContent).join(" ");
  const tables = Array.from(
    doc.querySelectorAll<HTMLTableElement>("table[data-currency]")
  );
  const percentages = (text: string) =>
    Array.from(text.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g), (match) =>
      Number(match[1]!.replace(",", "."))
    );
  const checkRates = (rates: number[]) => {
    if (!invoice || !ask.suppliedRates || !rates.length) return;
    const sum = rates.reduce((a, b) => a + b, 0);
    if (
      !ask.suppliedRates.includes(sum) &&
      !rates.every((r) => ask.suppliedRates!.includes(r))
    )
      assumedRate = true;
  };
  const round = (n: number): number => Math.round(n * 100) / 100;
  // Line extensions are net. Only a gross/line-total field includes the
  // line's tax. Keep these results out of the poster price checker.
  const lineValues = new Map<Element, number[]>();
  const lineAmounts = (row: Element, net: number, rates: number[]) => {
    const parts = rates.map((rate) => round((net * rate) / 100));
    const tax = round(parts.reduce((a, b) => a + b, 0));
    const gross = round(net + tax);
    lineValues.set(row, [net, ...parts, tax, gross]);
    computed.push(net, ...parts, tax, gross);
    checkRates(rates);
    return { parts, tax, gross };
  };
  const headers = (table: HTMLTableElement) =>
    Array.from(
      table.rows[0]?.cells ?? [],
      (cell) => cell.textContent?.trim() ?? ""
    );
  const grossLabel =
    /\b(?:line total|gross|incl(?:usive)?\.? tax|total con impuestos)\b/i;
  const cellNumber = (cell: { textContent: string | null } | undefined) =>
    num(
      (cell?.textContent ?? "")
        .replace(/[\s\p{Sc}]/gu, "")
        .replace(/,(?=\d{3}(?:\D|$))/g, "")
        .replace(",", ".")
    );
  const rowRates = (row: Element, head: string[]) => {
    const labels: number[] = [];
    const printed = Array.from(row.children).flatMap((cell, i) => {
      const label = head[i] ?? "";
      if (/discount|rebate|descuento|description|item|product/i.test(label))
        return [];
      labels.push(...percentages(label));
      return percentages(cell.textContent ?? "");
    });
    // A header can repeat the row's rate. Count one source, preserving
    // separate components even if both have the same percentage.
    return printed.length ? printed : labels;
  };
  // A typed invoice may have a currency but no line hooks. Only infer
  // extensions from identifiable quantity and price columns with supplied inputs.
  const inferred = new Map<Element, number>();
  if (invoice)
    for (const table of Array.from(doc.querySelectorAll("table"))) {
      if (table.querySelector("tr[data-qty],tr[data-amount]")) continue;
      const head = headers(table);
      const qty = head.findIndex((h) =>
        /^(qty\.?|quantity|cantidad|units?)$/i.test(h)
      );
      const unit = head.findIndex(
        (h, i) =>
          i !== qty &&
          /^(?:unit(?: price| rate| cost)?|price|rate|precio unitario)\b/i.test(
            h
          ) &&
          !h.includes("%")
      );
      if (qty < 0 || unit < 0) continue;
      const items = Array.from(table.rows)
        .slice(1)
        .filter(
          (r) => !r.hasAttribute("data-role") && r.cells.length === head.length
        );
      if (
        !items.length ||
        !items.every((row) => {
          const q = cellNumber(row.cells[qty]);
          return (
            (q === 1 || ask.briefNumbers?.includes(q)) &&
            ask.briefNumbers?.includes(cellNumber(row.cells[unit]))
          );
        })
      )
        continue;
      for (const row of items)
        inferred.set(
          row,
          round(cellNumber(row.cells[qty]) * cellNumber(row.cells[unit]))
        );
      if (!tables.includes(table)) tables.push(table);
    }
  const itemsOf = (table: HTMLTableElement) =>
    Array.from(table.rows).filter(
      (r) => r.matches("[data-qty],[data-amount]") || inferred.has(r)
    );
  // A complete, separate totals table can belong to a single line table.
  // Never combine currencies or guess between several invoices.
  const priced = tables.filter((t) => itemsOf(t).length);
  const summaries = tables.filter(
    (t) => !itemsOf(t).length && t.querySelector('tr[data-role="total"]')
  );
  const only = priced.length === 1 ? priced[0] : undefined;
  const candidate = summaries.length === 1 ? summaries[0] : undefined;
  const summary =
    invoice &&
    only &&
    candidate &&
    !only.querySelector(
      'tr[data-role="tax"], tr[data-role="total"], tr[data-role="discount"]'
    ) &&
    (!only.dataset.currency ||
      only.dataset.currency === candidate.dataset.currency)
      ? candidate
      : undefined;
  let main: {
    lines: number;
    figures: Record<string, number>;
    component?: number;
    money: (n: number) => string;
    currency: string;
    table: Element;
  } | null = null;
  for (const table of tables) {
    if (table === summary) continue;
    const currency = table.dataset.currency || summary?.dataset.currency || "";
    let fmt: Intl.NumberFormat;
    try {
      fmt = new Intl.NumberFormat(
        lang,
        currency
          ? { style: "currency", currency }
          : { minimumFractionDigits: 2, maximumFractionDigits: 2 }
      );
    } catch {
      fmt = new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "GBP",
      });
    }
    const money = (n: number): string => fmt.format(n);
    const set = (el: Element | null, text: string): void => {
      if (!el) return;
      // Never replace an authored amount, including its formatting.
      if (el.textContent?.trim()) {
        if (
          invoice &&
          el.textContent.trim() !== text &&
          cellNumber(el) !== cellNumber({ textContent: text })
        )
          problems.push(
            "A supplied invoice amount differs from the calculated amount. Check the line and its rate."
          );
        return;
      }
      el.textContent = text;
    };

    let subtotal = 0;
    const lines = itemsOf(table);
    if (invoice && lines.some((line) => line.hasAttribute("data-role")))
      problems.push(
        "Keep totals, discounts and taxes separate from priced items."
      );
    // A table with no priced lines (a summary repeating the totals) computes
    // nothing; its cells stay as written (live F: they printed R$ 0,00). A tax,
    // discount or total row there would print empty: it belongs in the lines'
    // table (live: a GST invoice's tax row in a table of its own).
    if (lines.length === 0) {
      if (
        invoice &&
        table.querySelector(
          'tr[data-role="tax"], tr[data-role="discount"], tr[data-role="total"]'
        ) != null
      )
        problems.push(
          'A tax, discount or total row (data-role) is in a table with no priced lines, so it stays empty: put it in the same table as the lines, below their subtotal; a summary elsewhere repeats a figure with data-ref="subtotal|discount|tax|total".'
        );
      continue;
    }
    const taxes = Array.from(
      (summary ?? table).querySelectorAll('tr[data-role="tax"]')
    );
    const rates = taxes
      .map((t) => num(t.getAttribute("data-pct")))
      .filter(Number.isFinite);
    const head = headers(table);
    let inlineTax = 0;
    const componentSums: number[] = [];
    for (const tr of lines) {
      let amount: number;
      if (inferred.has(tr)) {
        amount = inferred.get(tr)!;
      } else if (tr.hasAttribute("data-qty")) {
        const qty = num(tr.getAttribute("data-qty"));
        const unit = num(tr.getAttribute("data-unit"));
        if (!Number.isFinite(qty) || !Number.isFinite(unit)) {
          problems.push(
            `A line has data-qty="${tr.getAttribute("data-qty")}" data-unit="${tr.getAttribute("data-unit")}"; both must be plain numbers.`
          );
          continue;
        }
        amount = round(qty * unit);
        computed.push(amount);
        set(tr.querySelector('[data-cell="unit"]'), money(unit));
      } else {
        amount = num(tr.getAttribute("data-amount"));
        if (!Number.isFinite(amount)) {
          problems.push(
            `A line has data-amount="${tr.getAttribute("data-amount")}"; it must be a plain number.`
          );
          continue;
        }
      }
      const target = tr.querySelector<HTMLTableCellElement>(
        '[data-cell="amount"]'
      );
      if (invoice) {
        const ownRates = rowRates(tr, head);
        const applied = ownRates.length ? ownRates : rates;
        const { tax, parts, gross } = lineAmounts(tr, amount, applied);
        if (!taxes.length) {
          inlineTax = round(inlineTax + tax);
          parts.forEach((part, i) => {
            componentSums[i] = round((componentSums[i] ?? 0) + part);
          });
        }
        const inclusive =
          target && grossLabel.test(head[target.cellIndex] ?? "");
        set(target, money(inclusive ? gross : amount));
        set(tr.querySelector('[data-cell="gross"]'), money(gross));
        set(tr.querySelector('[data-cell="tax"]'), money(tax));
        for (const [i, part] of Array.from(
          tr.querySelectorAll('[data-cell="tax-part"]')
        ).entries()) {
          if (parts[i] != null) set(part, money(parts[i]!));
        }
      } else set(target, money(amount));
      subtotal = round(subtotal + amount);
    }

    // A cell hook the app does not know stays empty: a GST invoice's own
    // "tax-half" and "gross" cells printed no tax and a total without it (live).
    if (invoice)
      for (const own of Array.from(table.querySelectorAll("[data-cell]"))) {
        const hook = own.getAttribute("data-cell") || "";
        if (
          hook !== "unit" &&
          hook !== "amount" &&
          !(
            lines.some((line) => line.contains(own)) &&
            ["tax", "gross", "tax-part"].includes(hook)
          )
        )
          problems.push(
            `data-cell="${hook}" is not filled by the app: use data-cell="unit" or "amount" in a line or role row (each tax its own data-role="tax" row with data-pct), and data-ref="subtotal|discount|tax|total" for a figure in a row of its own.`
          );
      }
    const row = (role: string): Element | null =>
      summary?.querySelector(`tr[data-role="${role}"]`) ??
      table.querySelector(`tr[data-role="${role}"]`);
    const cell = (tr: Element | null): Element | null =>
      tr
        ? (tr.querySelector('[data-cell="amount"]') ?? tr.lastElementChild)
        : null;
    const figures: Record<string, number> = { subtotal };

    set(cell(row("subtotal")), money(subtotal));
    if (summary?.querySelector('tr[data-role="subtotal"]'))
      set(
        cell(table.querySelector('tr[data-role="subtotal"]')),
        money(subtotal)
      );
    let running = subtotal;
    const discount = row("discount");
    if (discount) {
      const pct = num(discount.getAttribute("data-pct"));
      const d = Number.isFinite(pct) ? round((subtotal * pct) / 100) : 0;
      figures.discount = d;
      set(cell(discount), `−${money(d)}`);
      running = round(running - d);
    }
    // Every tax row, each on the same base: GST in India is CGST 9% and SGST
    // 9% (bug hunt f14: one tax row only, so the model built its own table
    // and the items table's "total inclusive of GST" printed the subtotal).
    let component: number | undefined;
    if (invoice) {
      const roles = [...taxes, ...(discount ? [discount] : [])];
      for (const role of roles) {
        const pct = num(role.getAttribute("data-pct"));
        const label = /(\d+(?:[.,]\d+)?)\s*%/.exec(role.textContent || "");
        if (
          !Number.isFinite(pct) ||
          (label && Number(label[1]!.replace(",", ".")) !== pct)
        )
          problems.push("The printed percentage must match the invoice rate.");
      }
      checkRates(rates);
      const labels = taxes.map(rowText);
      const split = labels.some((t) => /\b[CS]GST\b/i.test(t));
      const rate = num(taxes[0]?.getAttribute("data-pct") ?? null);
      if (
        split &&
        (taxes.length !== 2 ||
          (ask.gst?.length && !ask.gst.includes(2 * rate)) ||
          !labels.some((t) => /\bCGST\b/i.test(t)) ||
          !labels.some((t) => /\bSGST\b/i.test(t)) ||
          num(taxes[0]!.getAttribute("data-pct")) !==
            num(taxes[1]!.getAttribute("data-pct")))
      )
        problems.push(
          "Use one CGST and one SGST row at equal rates. Do not add GST again."
        );
    }
    if (taxes.length > 0) {
      const base = running;
      let all = 0;
      for (const tax of taxes) {
        const pct = num(tax.getAttribute("data-pct"));
        const t = Number.isFinite(pct) ? round((base * pct) / 100) : 0;
        set(cell(tax), money(t));
        if (invoice && /\bCGST\b/i.test(rowText(tax))) component = t;
        if (invoice) computed.push(t);
        all = round(all + t);
      }
      figures.tax = all;
      running = round(running + all);
    } else if (invoice && inlineTax) {
      computed.push(...componentSums);
      if (componentSums.length === 2 && componentSums[0] === componentSums[1])
        component = componentSums[0];
      figures.tax = inlineTax;
      running = round(running + inlineTax);
    } else if (
      /\b(gst|vat|tax|inclusive|incl\.?)\b/i.test(
        row("total")?.textContent ?? ""
      )
    )
      problems.push(
        `The total says it includes tax ("${(row("total")?.textContent ?? "").trim()}") but its table has no tax row: add <tr data-role="tax" data-pct="…"> rows (one each for CGST and SGST) above the total.`
      );
    figures.total = running;
    computed.push(...Object.values(figures));
    set(cell(row("total")), money(running));
    lastTotal = running;
    if (main == null || lines.length > main.lines)
      main = {
        lines: lines.length,
        figures,
        component,
        money,
        currency,
        table,
      };
  }
  // Figures repeated elsewhere come from the table with the most lines.
  if (main != null) {
    const m = main as {
      figures: Record<string, number>;
      component?: number;
      money: (n: number) => string;
      currency: string;
      table: Element;
    };
    // Only a labeled component repeats half. The total tax and mixed
    // summaries keep the aggregate, even next to a discount percentage.
    const componentRef = (ref: Element): boolean => {
      const row = ref.closest("tr");
      const label = row ? rowText(row) : ref.parentElement?.textContent || "";
      return /\bCGST\b/i.test(label) !== /\bSGST\b/i.test(label);
    };
    // In the table itself, a row of its own ("Total GST @ 18%") repeats one
    // too; its line and role rows are written above.
    const free = (ref: Element): boolean => {
      const table = ref.closest("table[data-currency]");
      if (
        table &&
        table !== m.table &&
        table.querySelector("tr[data-qty], tr[data-amount]")
      )
        return false;
      return (
        !ref.textContent?.trim() &&
        !ref.children.length &&
        !ref.closest("tr[data-role], tr[data-qty], tr[data-amount]")
      );
    };
    for (const ref of Array.from(doc.querySelectorAll("[data-ref]"))) {
      const name = ref.getAttribute("data-ref") || "";
      if (!invoice) {
        if (
          name in m.figures &&
          !m.table.contains(ref) &&
          !ref.textContent?.trim()
        )
          ref.textContent = m.money(m.figures[name]!);
        continue;
      }
      if (Object.hasOwn(m.figures, name) && free(ref))
        ref.textContent = m.money(
          (name === "tax" && componentRef(ref) ? m.component : undefined) ??
            m.figures[name]!
        );
    }
    // An amount in words, from the figure the code worked out (an Indian
    // invoice printed "Indian Rupees only."): English words, in lakhs and
    // crores for rupees.
    const ONES =
      "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
        " "
      );
    const TENS =
      "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
    const scales: Array<[number, string]> = [
      [10000000, "crore"],
      [100000, "lakh"],
      [1000, "thousand"],
    ];
    const small = (n: number): string => {
      const out: string[] = [];
      if (n >= 100) out.push(`${ONES[Math.floor(n / 100)]} hundred`);
      const r = n % 100;
      if (r > 0 && r < 20) out.push(ONES[r]!);
      else if (r >= 20)
        out.push(
          TENS[Math.floor(r / 10)]! + (r % 10 ? `-${ONES[r % 10]}` : "")
        );
      return out.join(" ");
    };
    const words = (n: number): string => {
      if (n === 0) return "zero";
      const out: string[] = [];
      let rest = n;
      for (const [size, name] of scales) {
        const q = Math.floor(rest / size);
        if (q > 0) {
          out.push(`${words(q)} ${name}`);
          rest %= size;
        }
      }
      if (rest > 0) out.push(small(rest));
      return out.join(" ");
    };
    const title = (t: string): string =>
      t.replace(
        /(^|[\s-])([a-z])/g,
        (_, a: string, b: string) => a + b.toUpperCase()
      );
    for (const el of Array.from(doc.querySelectorAll("[data-words]"))) {
      const name = el.getAttribute("data-words") || "";
      if (!invoice || name !== "total" || !free(el)) continue;
      const value = m.figures.total!;
      if (!Number.isFinite(value)) continue;
      if (m.currency !== "INR" || !/^en\b/i.test(lang)) {
        problems.push(`Use data-words only for English invoices in rupees.`);
        continue;
      }
      const units = Math.round(Math.abs(value) * 100);
      if (!Number.isSafeInteger(units)) {
        problems.push("The total is too large to write reliably in words.");
        continue;
      }
      const whole = Math.floor(units / 100);
      const fraction = units % 100;
      const amount = title(
        (value < 0 ? "minus " : "") +
          words(whole) +
          (fraction > 0 ? ` and ${words(fraction)} paise` : "")
      );
      el.textContent = amount;
      computedWords.push(amount);
    }
  }

  // Derived numbers: <span data-calc="8.3 * 28 / 100" data-dp="1" data-prefix="₹"
  // data-suffix=" lakh">. Only arithmetic, and only on the brief's own
  // numbers (or that number x100 or /100), or unit constants.
  const UNITS = [
    1, 2, 7, 10, 12, 24, 30, 52, 60, 100, 365, 1000, 100000, 1000000, 10000000,
  ];
  const brief = ask.briefNumbers ?? [];
  const known = (v: number): boolean =>
    UNITS.includes(v) ||
    brief.some((b) =>
      // The number itself, x100 or /100 (a percentage), or written out in
      // thousands, lakhs, millions or crores.
      [
        b,
        b * 100,
        b / 100,
        b * 1000,
        b * 100000,
        b * 1000000,
        b * 10000000,
      ].some((c) => Math.abs(c - v) < 1e-9 * Math.max(1, Math.abs(v)))
    );
  for (const el of Array.from(doc.querySelectorAll("[data-calc]"))) {
    if (el.textContent?.trim()) continue;
    const expr = (el.getAttribute("data-calc") || "").trim();
    if (!/^[\d.\s+\-*/()]+$/.test(expr)) {
      problems.push(
        `data-calc="${expr}" may hold only numbers and + - * / ( ).`
      );
      continue;
    }
    const literals = (expr.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    const strange = literals.filter((v) => !known(v));
    let value: number;
    try {
      value = Number(new Function(`return (${expr});`)());
    } catch {
      problems.push(`data-calc="${expr}" is not a valid calculation.`);
      continue;
    }
    if (!Number.isFinite(value)) {
      problems.push(`data-calc="${expr}" does not give a number.`);
      continue;
    }
    // A rate or extended amount need not be a literal in the request.
    // Accept only this row’s calculated figures or a verified summary result.
    const row = el.closest("tr");
    const verified =
      row && lineValues.has(row)
        ? lineValues.get(row)!.includes(round(value))
        : invoice &&
          main != null &&
          Object.values(main.figures).includes(round(value));
    if (strange.length > 0 && !verified) {
      problems.push(
        `data-calc="${expr}" uses ${strange.join(", ")}, which is not in the brief; use the brief's own numbers.`
      );
      continue;
    }
    const dpAttr = el.getAttribute("data-dp");
    const dp =
      dpAttr != null && /^\d$/.test(dpAttr)
        ? Number(dpAttr)
        : Number.isInteger(value)
          ? 0
          : 1;
    const shown = Math.round(value * 10 ** dp) / 10 ** dp;
    const text = new Intl.NumberFormat(lang, {
      minimumFractionDigits: dp,
      maximumFractionDigits: dp,
    }).format(shown);
    el.textContent = `${el.getAttribute("data-prefix") || ""}${text}${el.getAttribute("data-suffix") || ""}`;
    computed.push(shown, value);
  }

  // An empty calculation target is a missing value, even when no
  // numeric token remained for the text checker to find.
  if (invoice)
    for (const table of Array.from(doc.querySelectorAll("table"))) {
      const head = headers(table);
      for (const row of Array.from(table.rows).slice(1)) {
        if (row.matches("[data-role]") || row.cells.length !== head.length)
          continue;
        for (const cell of Array.from(row.cells)) {
          if (cell.textContent?.trim()) continue;
          const label = head[cell.cellIndex] ?? "";
          if (
            !cell.matches("[data-cell], [data-calc]") &&
            !cell.querySelector("[data-cell], [data-calc]") &&
            !grossLabel.test(label) &&
            !/\b(?:tax|\w+ amount)\b/i.test(label)
          )
            continue;
          problems.push(
            `Missing invoice value in row ${row.rowIndex + 1} (${row.cells[0]?.textContent?.trim()}), column ${cell.cellIndex + 1} (${label}).`
          );
        }
      }
    }

  // Marks.
  const questions = Array.from(doc.querySelectorAll("[data-q][data-marks]"))
    .filter((el) => !el.matches('[data-ref="marks-of"]'))
    // Once per question number: a key that repeats data-marks is not more marks.
    .filter(
      (el, i, all) =>
        all.findIndex(
          (o) => o.getAttribute("data-q") === el.getAttribute("data-q")
        ) === i
    );
  let marks: number | null = null;
  // Marks scaled to a target total, largest remainder first, each at least 1.
  const allocate = (given: number[], target: number): number[] => {
    const total = given.reduce((a, b) => a + b, 0);
    const exact = given.map((m) => (m * target) / total);
    const out = exact.map((x) => Math.max(1, Math.floor(x)));
    let left = target - out.reduce((a, b) => a + b, 0);
    const order = exact
      .map((x, i) => ({ i, r: x - Math.floor(x) }))
      .sort((a, b) => b.r - a.r);
    for (let k = 0; left > 0; k = (k + 1) % order.length, left--)
      out[order[k]!.i]!++;
    for (
      let k = order.length - 1;
      left < 0;
      k = (k - 1 + order.length) % order.length
    ) {
      const i = order[k]!.i;
      if (out[i]! > 1) {
        out[i]!--;
        left++;
      }
    }
    return out;
  };
  if (questions.length > 0) {
    const byQ = new Map<string, number>();
    let sum = 0;
    for (const q of questions) {
      const m = num(q.getAttribute("data-marks"));
      if (!Number.isFinite(m)) {
        problems.push(
          `Question ${q.getAttribute("data-q")} has data-marks="${q.getAttribute("data-marks")}"; it must be a number.`
        );
        continue;
      }
      byQ.set(q.getAttribute("data-q") || "", m);
      sum += m;
      const label = q.querySelector(".marks");
      if (label) label.textContent = `[${m} mark${m === 1 ? "" : "s"}]`;
    }
    marks = sum;
    computed.push(sum);
    for (const section of Array.from(doc.querySelectorAll(".section"))) {
      let s = 0;
      for (const q of Array.from(
        section.querySelectorAll("[data-q][data-marks]")
      )) {
        if (questions.includes(q)) s += num(q.getAttribute("data-marks")) || 0;
      }
      // A section with no questions of its own (an answer key's) gets no total.
      if (!questions.some((q) => section.contains(q))) continue;
      computed.push(s);
      for (const ref of Array.from(
        section.querySelectorAll('[data-ref="section-marks"]')
      ))
        ref.textContent = `${s} mark${s === 1 ? "" : "s"}`;
    }
    for (const ref of Array.from(
      doc.querySelectorAll('[data-ref="total-marks"]')
    ))
      ref.textContent = String(sum);
    for (const ref of Array.from(
      doc.querySelectorAll('[data-ref="marks-of"]')
    )) {
      const m = byQ.get(ref.getAttribute("data-q") || "");
      if (m != null) ref.textContent = String(m);
    }
    if (ask.totalMarks != null && sum !== ask.totalMarks)
      problems.push(
        `The questions' marks add up to ${sum}, but the brief asks for ${ask.totalMarks} marks in total. Change data-marks on the questions so they add up to ${ask.totalMarks}` +
          (questions.length <= ask.totalMarks && sum > 0
            ? `, for example ${allocate(
                questions.map((q) => num(q.getAttribute("data-marks")) || 1),
                ask.totalMarks
              )
                .map((m, i) => `Q${questions[i]!.getAttribute("data-q")} ${m}`)
                .join(", ")}, and make the answer key's mark scheme match.`
            : ".")
      );
  }

  return {
    total: lastTotal,
    marks,
    computed,
    computedWords,
    assumedRate,
    problems,
  };
}
