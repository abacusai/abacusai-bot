/**
 * Sums worked out in code, never by the model. The model marks up what each
 * number is; this fills in every amount, subtotal, discount, tax, total and
 * marks total, then checks the marks against what the brief asked for.
 *
 * Money: a table with data-currency="BRL"; each line `tr[data-qty][data-unit]`
 * (or `tr[data-amount]` for a lump sum); cells `td[data-cell="unit"]` and
 * `td[data-cell="amount"]` are written here. Rows data-role="subtotal",
 * "discount" (data-pct), "tax" (data-pct) and "total". Anywhere else,
 * `[data-ref="subtotal|discount|tax|total"]` repeats a figure (a "tax" beside
 * one rate, by data-pct or its row, is that rate's row), and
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
  problems: string[];
};

/**
 * A menu or offer grid left with no price at all: a line outside it about
 * prices ("Prices shown are sample prices", "inclusive of taxes") describes
 * prices the poster does not have, and goes. Only short lines with no figure.
 * Run by applySums, and again after the page check drops made-up prices.
 * Self-contained: serialised with Function.prototype.toString.
 */
export function dropPriceNotes(doc: Document, hadPrices: boolean): number {
  if (
    (doc.querySelector(".menu") == null && !hadPrices) ||
    doc.querySelector(".price") != null
  )
    return 0;
  const aboutPrices =
    /\b(prices?|pricing|taxes|GST|VAT)\b|\bprix\b|\bprecios?\b|\bpreise?\b|\bprezz[io]\b|\bpreços?\b|\bfiyat/i;
  let gone = 0;
  for (const el of Array.from(
    doc.querySelectorAll("p, small, li, figcaption, .note, footer span")
  )) {
    const t = (el.textContent || "").trim();
    if (
      !el.closest(".menu, .item") &&
      t.length < 160 &&
      !/\d/.test(t) &&
      aboutPrices.test(t)
    ) {
      el.remove();
      gone++;
    }
  }
  return gone;
}

export function applySums(
  doc: Document,
  ask: { totalMarks: number | null; briefNumbers?: number[] }
): SumsReport {
  const problems: string[] = [];
  const computed: number[] = [];
  // A menu price that is only a blank ("$ ___", "₹ ...", "[price]") is a
  // price nobody gave: it goes, so the item draws no leader to it (café
  // poster, Mac). Words a user gave ("Free", "Market price") stay.
  const priceTags = Array.from(doc.querySelectorAll(".price"));
  for (const price of priceTags) {
    const t = (price.textContent || "").trim();
    if (/^[\p{Sc}\s_.…\-–—]*$/u.test(t) || /^\[[^\]]*\]$/.test(t))
      price.remove();
  }
  dropPriceNotes(doc, priceTags.length > 0);
  const lang = doc.documentElement.getAttribute("lang") || "en-GB";
  const round2 = (n: number): number => Math.round(n * 100) / 100;
  const num = (v: string | null): number => {
    if (v == null) return NaN;
    const s = v.trim();
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  };
  let lastTotal: number | null = null;

  const tables = Array.from(doc.querySelectorAll("table[data-currency]"));
  let main: {
    lines: number;
    figures: Record<string, number>;
    taxes: Array<{ pct: number; amount: number }>;
    money: (n: number) => string;
    currency: string;
    table: Element;
  } | null = null;
  for (const table of tables) {
    const currency = table.getAttribute("data-currency") || "GBP";
    let fmt: Intl.NumberFormat;
    try {
      fmt = new Intl.NumberFormat(lang, { style: "currency", currency });
    } catch {
      fmt = new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency: "GBP",
      });
    }
    const money = (n: number): string => fmt.format(n);
    const set = (el: Element | null, text: string): void => {
      if (el) el.textContent = text;
    };

    let subtotal = 0;
    const lines = Array.from(table.querySelectorAll("tr")).filter(
      (tr) => tr.hasAttribute("data-qty") || tr.hasAttribute("data-amount")
    );
    // A table with no priced lines (a summary repeating the totals) computes
    // nothing; its cells stay as written (live F: they printed R$ 0,00). A tax,
    // discount or total row there would print empty: it belongs in the lines'
    // table (live: a GST invoice's tax row in a table of its own).
    if (lines.length === 0) {
      if (
        table.querySelector(
          'tr[data-role="tax"], tr[data-role="discount"], tr[data-role="total"]'
        ) != null
      )
        problems.push(
          'A tax, discount or total row (data-role) is in a table with no priced lines, so it stays empty: put it in the same table as the lines, below their subtotal; a summary elsewhere repeats a figure with data-ref="subtotal|discount|tax|total".'
        );
      continue;
    }
    for (const tr of lines) {
      let amount: number;
      if (tr.hasAttribute("data-qty")) {
        const qty = num(tr.getAttribute("data-qty"));
        const unit = num(tr.getAttribute("data-unit"));
        if (!Number.isFinite(qty) || !Number.isFinite(unit)) {
          problems.push(
            `A line has data-qty="${tr.getAttribute("data-qty")}" data-unit="${tr.getAttribute("data-unit")}"; both must be plain numbers.`
          );
          continue;
        }
        amount = round2(qty * unit);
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
      set(tr.querySelector('[data-cell="amount"]'), money(amount));
      subtotal = round2(subtotal + amount);
    }

    // A cell hook the app does not know stays empty: a GST invoice's own
    // "tax-half" and "gross" cells printed no tax and a total without it (live).
    for (const own of Array.from(table.querySelectorAll("[data-cell]"))) {
      const hook = own.getAttribute("data-cell") || "";
      if (hook !== "unit" && hook !== "amount")
        problems.push(
          `data-cell="${hook}" is not filled by the app: use data-cell="unit" or "amount" in a line or role row (each tax its own data-role="tax" row with data-pct), and data-ref="subtotal|discount|tax|total" for a figure in a row of its own.`
        );
    }
    const row = (role: string): Element | null =>
      table.querySelector(`tr[data-role="${role}"]`);
    const cell = (tr: Element | null): Element | null =>
      tr
        ? (tr.querySelector('[data-cell="amount"]') ?? tr.lastElementChild)
        : null;
    const figures: Record<string, number> = { subtotal };

    set(cell(row("subtotal")), money(subtotal));
    let running = subtotal;
    const discount = row("discount");
    if (discount) {
      const pct = num(discount.getAttribute("data-pct"));
      const d = Number.isFinite(pct) ? round2((subtotal * pct) / 100) : 0;
      figures.discount = d;
      set(cell(discount), `−${money(d)}`);
      running = round2(running - d);
    }
    // Every tax row, each on the same base: GST in India is CGST 9% and SGST
    // 9% (bug hunt f14: one tax row only, so the model built its own table
    // and the items table's "total inclusive of GST" printed the subtotal).
    const taxes = Array.from(table.querySelectorAll('tr[data-role="tax"]'));
    const eachTax: Array<{ pct: number; amount: number }> = [];
    if (taxes.length > 0) {
      const base = running;
      let all = 0;
      for (const tax of taxes) {
        const pct = num(tax.getAttribute("data-pct"));
        const t = Number.isFinite(pct) ? round2((base * pct) / 100) : 0;
        set(cell(tax), money(t));
        eachTax.push({ pct, amount: t });
        computed.push(t);
        all = round2(all + t);
      }
      figures.tax = all;
      running = round2(running + all);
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
        taxes: eachTax,
        money,
        currency,
        table,
      };
  }
  // Figures repeated elsewhere come from the table with the most lines.
  if (main != null) {
    const m = main as {
      figures: Record<string, number>;
      taxes: Array<{ pct: number; amount: number }>;
      money: (n: number) => string;
      currency: string;
      table: Element;
    };
    // A "tax" beside one rate is that rate's row: a summary's CGST 9% and
    // SGST 9% rows each printed the whole GST (live invoice). The rate is
    // the ref's data-pct, else the one its row names.
    const own = (ref: Element): number | undefined => {
      const said =
        ref.getAttribute("data-pct") ??
        /(\d+(?:[.,]\d+)?)\s*%/.exec(ref.closest("tr")?.textContent ?? "")?.[1];
      const pct = said == null ? NaN : Number(said.replace(",", "."));
      return m.taxes.length > 1
        ? m.taxes.find((t) => t.pct === pct)?.amount
        : undefined;
    };
    // In the table itself, a row of its own ("Total GST @ 18%") repeats one
    // too; its line and role rows are written above.
    const free = (ref: Element): boolean =>
      !m.table.contains(ref) ||
      ref.closest("tr[data-role], tr[data-qty], tr[data-amount]") == null;
    for (const ref of Array.from(doc.querySelectorAll("[data-ref]"))) {
      const name = ref.getAttribute("data-ref") || "";
      if (name in m.figures && free(ref))
        ref.textContent = m.money(
          (name === "tax" ? own(ref) : undefined) ?? m.figures[name]!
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
    const scales: Array<[number, string]> =
      m.currency === "INR"
        ? [
            [10000000, "crore"],
            [100000, "lakh"],
            [1000, "thousand"],
          ]
        : [
            [1000000000, "billion"],
            [1000000, "million"],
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
      const value = name in m.figures ? m.figures[name]! : NaN;
      if (!Number.isFinite(value)) continue;
      if (!/^en\b/i.test(lang)) {
        problems.push(
          `data-words writes English words only: write the amount in words yourself on a page in ${lang}.`
        );
        continue;
      }
      const whole = Math.floor(value);
      const cents = Math.round((value - whole) * 100);
      el.textContent = title(
        words(whole) +
          (cents > 0 ? ` and ${String(cents).padStart(2, "0")}/100` : "")
      );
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
    const expr = (el.getAttribute("data-calc") || "").trim();
    if (!/^[\d.\s+\-*/()]+$/.test(expr)) {
      problems.push(
        `data-calc="${expr}" may hold only numbers and + - * / ( ).`
      );
      continue;
    }
    const literals = (expr.match(/\d+(\.\d+)?/g) ?? []).map(Number);
    const strange = literals.filter((v) => !known(v));
    if (strange.length > 0) {
      problems.push(
        `data-calc="${expr}" uses ${strange.join(", ")}, which is not in the brief; use the brief's own numbers.`
      );
      continue;
    }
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
    problems,
  };
}
