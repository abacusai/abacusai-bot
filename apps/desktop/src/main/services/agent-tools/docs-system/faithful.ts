/**
 * Numbers the brief does not support. Round 1 and the E smoke run printed
 * figures nobody gave: "$27.6M revenue", a date a month ahead, a quote number
 * "2026/114". A printed number passes if it is in the brief (however it is
 * grouped), was worked out by the code (sums and data-calc), is part of
 * today's date, or is a small counting number (list items, questions, page
 * numbers). A derivation the code did not compute does not pass: round 2
 * let "28% of ₹8.3 lakh is ₹7.7 lakh" through as a "simple derivation".
 */
/** Where the facts turn to what the bot read: the same mark as request-facts.ts. */
export const READ_MARK = "\n\n\u2063read\u2063\n\n";

const TOKEN = /\d[\d.,]*\d|\d/g;

/** The values a printed number can mean, read with either grouping convention. */
const values = (token: string): number[] => {
  const out = new Set<number>();
  const en = token.replace(/,(?=\d{3}(\D|$))/g, "");
  if (/^\d+(\.\d+)?$/.test(en)) out.add(Number(en));
  const pt = token.replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  if (/^\d+(\.\d+)?$/.test(pt)) out.add(Number(pt));
  if (out.size === 0) out.add(Number(token.replace(/\D/g, "")));
  return [...out];
};

const tokens = (text: string): string[] =>
  (
    text
      .normalize("NFKC")
      .replace(/[\u00a0\u202f]/g, " ")
      .match(TOKEN) ?? []
  ).map((t) => t.replace(/[.,]$/, ""));

/** Every number the brief gives, read with either grouping convention. */
export const briefValues = (brief: string): number[] => [
  ...new Set(tokens(brief).flatMap(values)),
];

/**
 * The figures a brief gives, for the chart rule: each number once, read the
 * usual way, and no years (overnight: "480,000" also counted as 480, and
 * 2026 and 2027 counted, so a roadmap deck was asked for a chart).
 */
export const briefFigures = (brief: string): number[] => [
  ...new Set(
    tokens(brief)
      .map((t) => values(t)[0]!)
      .filter((v) => !(Number.isInteger(v) && v >= 1900 && v <= 2100))
  ),
];

const SMALL =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " "
  );
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const WORD = new RegExp(
  `\\b(?:(${TENS.join("|")})(?:[- ](${SMALL.slice(1, 10).join("|")}))?|(${SMALL.join("|")}))\\b`,
  "gi"
);

/**
 * Amounts in words ("Fifty-Three Thousand Six Hundred and Ninety"), each as one
 * number with where it starts and ends: read word by word, an invoice's
 * amount in words was "fifty-three" and "ninety", neither of them given.
 */
const SCALES: Record<string, number> = {
  hundred: 100,
  thousand: 1_000,
  lakh: 100_000,
  lakhs: 100_000,
  million: 1_000_000,
  crore: 10_000_000,
  crores: 10_000_000,
};
const amountsInWords = (
  text: string
): Array<{ value: number; start: number; end: number }> => {
  const word = `(?:${[...TENS, ...SMALL, ...Object.keys(SCALES)].join("|")})`;
  const phrase = new RegExp(
    `(\\bminus\\s+)?\\b${word}(?:(?:[\\s-]+|\\s+and\\s+)${word})*\\b(?:\\s+and\\s+(\\d{1,3})\\/(100|1000))?`,
    "gi"
  );
  const out: Array<{ value: number; start: number; end: number }> = [];
  for (const m of text.matchAll(phrase)) {
    const minor = m[2] != null ? Number(m[2]) / Number(m[3]) : 0;
    const parts = m[0]
      .replace(/\s+and\s+\d{1,3}\/\d+$/, "")
      .toLowerCase()
      .split(/[\s-]+/)
      .filter((w) => w !== "and" && w !== "minus");
    // An amount: a scale word, or cents or a sign written with it.
    if (!parts.some((w) => w in SCALES) && m[2] == null && m[1] == null)
      continue;
    let total = 0;
    let current = 0;
    for (const w of parts) {
      if (SMALL.includes(w)) current += SMALL.indexOf(w);
      else if (TENS.includes(w)) current += 20 + 10 * TENS.indexOf(w);
      else if (w === "hundred") current = (current || 1) * 100;
      else {
        total += (current || 1) * SCALES[w]!;
        current = 0;
      }
    }
    out.push({
      value: (m[1] != null ? -1 : 1) * (total + current + minor),
      start: m.index!,
      end: m.index! + m[0].length,
    });
  }
  return out;
};

/** English number words ("seven", "twenty-five"), with where each ends. */
const numberWords = (
  text: string
): Array<{ raw: string; value: number; end: number }> =>
  [...text.matchAll(WORD)].map((m) => ({
    raw: m[0].toLowerCase(),
    value: m[3]
      ? SMALL.indexOf(m[3].toLowerCase())
      : 20 +
        10 * TENS.indexOf(m[1]!.toLowerCase()) +
        (m[2] ? SMALL.indexOf(m[2].toLowerCase()) : 0),
    end: m.index! + m[0].length,
  }));

/**
 * A number that measures something (7 years, two weeks, 6%) is checked even
 * when small: the counting-number pass is for lists and questions (overnight:
 * a CV's "seven years' experience" was the model's own sum).
 */
const MEASURES =
  /^\+?[\s'’]*(%|per ?cent\b|percent\b|(years?|months?|weeks?|days?|hours?)\b)/i;

/**
 * Clock times a schedule works out from the request: a start it gives plus
 * durations it gives (a timetable "starting 8:30", "45 minutes", "a 20-minute
 * break" lost its whole row of period times as numbers nobody gave).
 */
const scheduleTimes = (given: string): Set<string> => {
  const starts = [...given.matchAll(/\b(\d{1,2})[:.](\d{2})\b/g)].map(
    (m) => Number(m[1]) * 60 + Number(m[2])
  );
  const steps = [
    ...new Set(
      [...given.matchAll(/\b(\d{1,3})[\s-]*(?:min|mins|minutes?)\b/gi)].map(
        (m) => Number(m[1])
      )
    ),
  ].filter((d) => d > 0 && d <= 240);
  const out = new Set<string>();
  const add = (t: number): void => {
    const h = Math.floor(t / 60) % 24;
    const m = t % 60;
    for (const hh of [h, h > 12 ? h - 12 : h])
      out.add(`${hh}:${String(m).padStart(2, "0")}`);
  };
  for (const start of starts) {
    add(start);
    // Up to 12 of the first step and 3 of each other, as a day's periods.
    const [first, ...rest] = steps;
    if (first == null) continue;
    for (let a = 0; a <= 12; a++)
      for (let b = 0; b <= 3; b++)
        for (const other of rest.length > 0 ? rest : [0])
          add(start + a * first + b * other);
  }
  return out;
};

export const unsupportedNumbers = (
  printed: string,
  ctx: {
    brief: string;
    computed: number[];
    today: string;
    figure?: boolean;
    /** What the request's own numbers work out to (workedFrom): matched only to their rounding. */
    worked?: Worked;
    /** Every number here is a price (a price column, a price tag). */
    priced?: boolean;
    /** Check money only (a how-to's general figures stay; its fees do not). */
    moneyOnly?: boolean;
  }
): string[] => {
  // The facts end with what the bot read, after READ_MARK (request-facts.ts):
  // a number from there counts only as written, never as near one.
  const [given = "", read = ""] = ctx.brief.split(READ_MARK);
  const base = [
    ...tokens(given).flatMap(values),
    ...numberWords(given).map((w) => w.value),
  ];
  const exact = new Set<number>([
    ...tokens(read).flatMap(values),
    ...numberWords(read).map((w) => w.value),
  ]);
  const allowed = new Set<number>([
    ...base,
    ...ctx.computed.map(Math.abs),
    ...tokens(ctx.today).flatMap(values),
  ]);
  // A long reference written another way ("98765 43210"), never a price: a
  // given $7.50 does not vouch for $750.
  const digitStrings = new Set(
    tokens(given)
      .map((t) => t.replace(/\D/g, ""))
      .filter((d) => d.length >= 6)
  );
  const near = (
    list: readonly number[],
    v: number,
    tolerance: number
  ): boolean => {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]! < v - tolerance) lo = mid + 1;
      else hi = mid;
    }
    return lo < list.length && list[lo]! <= v + tolerance;
  };
  const workedMoney = ctx.worked?.money ?? [];
  const workedAny = ctx.worked?.any ?? [];
  const allowedList = [...allowed].sort((a, b) => a - b);
  // Money matches to the cent, and is worked out from amounts only; a year
  // is given or not, never near ("2025" passed as close to today's 2026);
  // anything else to its rounding, a large figure to its last digits.
  const close = (v: number, money = false): boolean =>
    allowed.has(v) ||
    exact.has(v) ||
    (money
      ? near(allowedList, v, 0.0051) || near(workedMoney, v, 0.0051)
      : !(Number.isInteger(v) && v >= 1900 && v <= 2100) &&
        (near(workedAny, v, 0.051) ||
          allowedList.some(
            (a) =>
              Math.abs(a - v) <= 0.051 ||
              (a > 100 && Math.abs(a - v) / a < 0.0005)
          )));

  const out: string[] = [];
  // Times a schedule works out from the request's own start and durations.
  const times = scheduleTimes(given);
  const text = printed
    .normalize("NFKC")
    .replace(/[\u00a0\u202f]/g, " ")
    .replace(/\b(\d{1,2}):(\d{2})\b/g, (all, h: string, m: string) =>
      times.has(`${Number(h)}:${m}`) ? " " : all
    );
  // An amount in words is one number, its cents and sign with it ("Minus
  // One Hundred Twenty-Three and 45/100"): allowed, it vouches for its words.
  const amounts = amountsInWords(text).filter((a) =>
    close(Math.abs(a.value), true)
  );
  const inAmount = (at: number): boolean =>
    amounts.some((a) => at >= a.start && at < a.end);
  for (const m of text.matchAll(TOKEN)) {
    if (inAmount(m.index!)) continue;
    const raw = m[0].replace(/[.,]$/, "");
    const measures = MEASURES.test(text.slice(m.index! + m[0].length));
    // A price is never a counting number ("Coffee $7").
    const money =
      ctx.priced === true || isMoney(text, m.index!, m.index! + m[0].length);
    if (ctx.moneyOnly === true && !money) continue;
    for (const part of raw.split("/")) {
      if (part === "") continue;
      if (!money && digitStrings.has(part.replace(/\D/g, ""))) continue;
      const vs = values(part);
      if (
        !measures &&
        !money &&
        ctx.figure !== true &&
        vs.some((v) => v <= 20 && Number.isInteger(v))
      )
        continue;
      if (vs.some((v) => close(v, money))) continue;
      if (!out.includes(part)) out.push(part);
    }
  }
  if (ctx.moneyOnly === true || ctx.priced === true) return out;
  for (const w of numberWords(text)) {
    if (inAmount(w.end - 1)) continue;
    const measures = MEASURES.test(text.slice(w.end));
    if ((w.value <= 20 && !measures && ctx.figure !== true) || close(w.value))
      continue;
    if (!out.includes(w.raw)) out.push(w.raw);
  }
  return out;
};

/** Each money figure of a text with the word just before it on its line. */
const pricePairs = (
  text: string
): Array<{ label: string; v: number; raw: string }> => {
  const out: Array<{ label: string; v: number; raw: string }> = [];
  const lines = text
    .normalize("NFKC")
    .replace(/[\u00a0\u202f]/g, " ")
    .split(/\n|,|;|·|\|/);
  for (const line of lines)
    for (const m of line.matchAll(TOKEN)) {
      if (!isMoney(line, m.index!, m.index! + m[0].length)) continue;
      const words =
        line
          .slice(0, m.index!)
          .toLowerCase()
          .match(/\p{L}[\p{L}'’-]*/gu) ?? [];
      const currency = new RegExp(`^(?:${CURRENCY_CODES})$`, "iu");
      const label = words.filter((w) => !currency.test(w)).at(-1);
      const raw = m[0].replace(/[.,]$/, "");
      const v = values(raw)[0];
      if (label != null && v != null) out.push({ label, v, raw });
    }
  return out;
};

/**
 * Prices the page gives an item that the request prices otherwise ("coffee
 * ₹120, tea ₹80" printed "Coffee ₹80"): each money figure read with the word
 * just before it on its line, against the request's own pairs.
 */
export const swappedPrices = (printed: string, request: string): string[] => {
  const given = new Map<string, number[]>();
  for (const p of pricePairs(request.split(READ_MARK)[0] ?? ""))
    given.set(p.label, [...(given.get(p.label) ?? []), p.v]);
  return [
    ...new Set(
      pricePairs(printed)
        .filter((p) => {
          const vs = given.get(p.label);
          return vs != null && !vs.some((v) => Math.abs(v - p.v) < 0.0051);
        })
        .map((p) => p.raw)
    ),
  ];
};

/**
 * A share chart's given parts that the request does not give as percentages
 * (overnight: "31 households" drawn as a share printed "31%").
 */
export const sharesNotGiven = (parts: number[], facts: string): number[] => {
  const text = facts.normalize("NFKC");
  return parts.filter((v) => {
    const n = String(v).replace(".", "[.,]");
    return !new RegExp(`(?<![\\d.,])${n}\\s*(%|per ?cent|percent)`, "i").test(
      text
    );
  });
};

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
const DAY = DAYS.join("|");
const MONTH = MONTHS.join("|");
/** "Tuesday 24 December", "Tuesday, 24 December 2026", "Tuesday, December 24, 2026". */
const DATED = new RegExp(
  `\\b(${DAY}),?\\s+(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})|(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?)(?:,?\\s+(\\d{4}))?`,
  "gi"
);

/**
 * Weekdays that do not match their date. The memo in the 1.1.17 sanity said
 * "Tuesday 24 December" in 2026, a Thursday: the bot wrote 2024's weekdays.
 * A date without a year is the next one from today.
 */
export const wrongWeekdays = (text: string, today: string): string[] => {
  const now = new Date(today.replace(/^[A-Za-z]+,?\s*/, ""));
  if (Number.isNaN(now.getTime())) return [];
  const name = (word: string, list: string[]): number =>
    list.findIndex((item) => item.toLowerCase() === word.toLowerCase());
  const out: string[] = [];
  for (const m of text.normalize("NFKC").replace(/\s+/g, " ").matchAll(DATED)) {
    const month = name(m[3] ?? m[4]!, MONTHS);
    const day = Number(m[2] ?? m[5]);
    let year = m[6] != null ? Number(m[6]) : now.getFullYear();
    if (m[6] == null && new Date(year, month, day + 1) < now) year += 1;
    const date = new Date(year, month, day);
    if (date.getMonth() !== month) continue;
    const actual = DAYS[date.getDay()]!;
    if (actual.toLowerCase() !== m[1]!.toLowerCase())
      out.push(
        `"${m[0].trim()}" is wrong: ${day} ${MONTHS[month]} ${year} is a ${actual}.`
      );
  }
  return [...new Set(out)];
};

/**
 * Currency codes and words beside an amount. drop.ts keeps its own copy (it
 * is serialised into the page); a test holds the two the same.
 */
export const CURRENCY_CODES =
  "Rs|INR|USD|EUR|GBP|AED|SAR|TL|TRY|BRL|MXN|IDR|JPY|CNY|KRW|zł|kr|lei|rupees?|dollars?|euros?|pounds?|lira|reais|yen|yuan|won|dirhams?|riyals?|pesos?|rupiah";
const MONEY_BEFORE = new RegExp(
  `(?:\\p{Sc}|R\\$|(?<![\\p{L}])(?:${CURRENCY_CODES})\\.?)\\s*$`,
  "iu"
);
const MONEY_AFTER = new RegExp(
  `^\\s*(?:\\p{Sc}|\\/-|(?:${CURRENCY_CODES})(?![\\p{L}]))`,
  "iu"
);
const isMoney = (text: string, at: number, end: number): boolean =>
  MONEY_BEFORE.test(text.slice(Math.max(0, at - 8), at)) ||
  MONEY_AFTER.test(text.slice(end, end + 9));

type Kind = "money" | "rate" | "count" | "amount";

/**
 * Each number of a text with what it is: money (a currency beside it), a
 * rate (a percent), a count (a word follows: "6 offers") or a bare amount
 * ("rent 1200, food 400").
 */
const kinds = (text: string): Array<{ v: number; kind: Kind }> => {
  const out: Array<{ v: number; kind: Kind }> = [];
  for (const m of text.matchAll(TOKEN)) {
    const v = values(m[0].replace(/[.,]$/, ""))[0];
    if (v == null || !Number.isFinite(v)) continue;
    const end = m.index! + m[0].length;
    const after = text.slice(end);
    out.push({
      v,
      kind: isMoney(text, m.index!, end)
        ? "money"
        : /^\s*(%|per ?cent\b|percent\b)/i.test(after)
          ? "rate"
          : /^\s+[\p{L}]/u.test(after)
            ? "count"
            : "amount",
    });
  }
  return out;
};

/** What a request's figures work out to: for money, and for any other number. */
export interface Worked {
  money: number[];
  any: number[];
}

/** At most this many operands: a long price list must not stall the app. */
const MAX_OPERANDS = 40;

/** Pairs, the total, a remainder, each rate applied, a share in percent, even splits. */
const derive = (
  amounts: number[],
  lines: number[],
  rates: number[]
): number[] => {
  const out = new Set<number>(rates);
  const split = (v: number): void => {
    for (let n = 2; n <= 12; n++) out.add(v / n);
  };
  const sum = (vs: number[]): number => vs.reduce((a, b) => a + b, 0);
  const all = [...new Set([...amounts, ...lines])].slice(0, MAX_OPERANDS * 2);
  const totals = [sum(amounts), sum(lines)].filter((v) => v > 0);
  const base = [
    ...all,
    ...totals,
    ...amounts.map((a) => sum(amounts) - a),
    ...amounts.map((a) => 2 * a - sum(amounts)),
  ];
  for (const a of all)
    for (const b of all) {
      out.add(a + b);
      out.add(Math.abs(a - b));
    }
  for (const r of rates) split(r);
  for (const x of base) {
    out.add(x);
    split(x);
    for (const r of rates) {
      out.add((x * r) / 100);
      split((x * r) / 100);
      out.add(x + (x * r) / 100);
      out.add(x - (x * r) / 100);
    }
    for (const y of [...amounts, ...totals]) if (y > 0) out.add((x / y) * 100);
  }
  return [...out]
    .filter((v) => Number.isFinite(v) && v > 0)
    .sort((a, b) => a - b);
};

/**
 * What the request's own figures work out to, read by the brief check and the
 * page check alike, so they never disagree (the guide's own CGST 9% row on
 * an 18% GST was dropped from the page). Amounts work out from amounts:
 * pairs, the total, a remainder, quantity × price (a count right before an
 * amount), a rate the request gives, a share in percent, and each split
 * evenly (CGST and SGST halves). A count is never an operand of a price:
 * "6 offers, 12 photos" vouches for no 72. A request with no currency at all
 * (a budget's bare figures) reads every figure as an amount.
 */
export const workedFrom = (request: string): Worked => {
  const text = request.normalize("NFKC").replace(/[\u00a0\u202f]/g, " ");
  const items = kinds(text);
  const of = (k: Kind): number[] =>
    items
      .filter((item) => item.kind === k)
      .map((item) => item.v)
      .slice(0, MAX_OPERANDS);
  const rates = of("rate").slice(0, 8);
  // Money from money: a request with no currency at all (a budget's bare
  // figures) gives its bare amounts; a count ("6 offers") is never one.
  const money = of("money").length > 0 ? of("money") : of("amount");
  const lines = items
    .flatMap((item, at) =>
      item.kind === "money" && items[at - 1]?.kind === "count"
        ? [items[at - 1]!.v * item.v]
        : []
    )
    .slice(0, MAX_OPERANDS);
  return {
    money: derive(money, lines, rates),
    any: derive(
      [...of("money"), ...of("amount"), ...of("count")].slice(0, MAX_OPERANDS),
      lines,
      rates
    ),
  };
};

/**
 * What a table row works out from its own cells: each pair's difference, sum
 * and change in percent. A number that equals one is checked by code, as if
 * written with data-calc: a 30-row sales table typed its changes, and two
 * thirds of the column was dropped as unsupported (hard asks).
 */
export const rowDerivations = (
  rows: readonly string[][],
  /** Whether a cell's number is the request's or the app's: only those are operands. */
  supported: (v: number) => boolean = () => true
): number[] => {
  // A table's own row numbers are counters: a 30-row table's "#" column lost
  // rows 21 to 30 as numbers nobody gave. Only a first cell that is just that
  // number: every count up to the rows' total let a 16-row deck print a "7%"
  // nobody gave.
  const out = new Set<number>();
  for (const cells of rows) {
    const counter = /^(\d{1,3})\.?$/.exec((cells[0] ?? "").trim());
    if (counter != null && Number(counter[1]) <= rows.length)
      out.add(Number(counter[1]));
  }
  for (const cells of rows) {
    const nums = cells
      .map((cell) => tokens(cell).flatMap(values)[0])
      .filter(
        (v): v is number => v != null && Number.isFinite(v) && supported(v)
      );
    for (const a of nums)
      for (const b of nums) {
        if (a === b) continue;
        out.add(Math.abs(b - a));
        out.add(a + b);
        if (a !== 0) out.add(Math.abs(((b - a) / a) * 100));
      }
  }
  return [...out];
};
