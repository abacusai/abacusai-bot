/**
 * The one rule for numbers a request did not give: the brief check, the page
 * and a template deck's slots. Light on purpose: deck-agent loads it with the
 * app, so it must not pull in the printing code (make.ts).
 */
import type { Ask } from "./ask";
import {
  briefFigures,
  READ_MARK,
  swappedPrices,
  unsupportedNumbers,
  type Worked,
  workedFrom,
} from "./faithful";

/**
 * Whether a number must come from the request. A teaching page keeps its
 * general numbers, and so does a how-to the bot writes from general knowledge
 * (a router's address, its bands) unless the user's own words or files give a
 * figure. What the bot read never counts here: it lists folders before every
 * change (Mac, 30 Nov).
 */
export const checksFacts = (ask: Ask, facts: string): boolean =>
  ask.genre !== "teaching" &&
  !(ask.howTo && briefFigures(facts.split(READ_MARK)[0] ?? "").length === 0);

/** Which numbers a request's page must take from it: all, its money, or none (teaching). */
export const checksFor = (ask: Ask, facts: string): "all" | "money" | "none" =>
  checksFacts(ask, facts) ? "all" : ask.genre !== "teaching" ? "money" : "none";

/**
 * Numbers a text prints that the request does not give and the app did not
 * work out: the one rule for a brief, a page and a template deck's slots.
 * Money is matched to the cent (a price column or tag included), worked out
 * from amounts only, and to its own item where the request names one.
 */
export const numbersNotGiven = (
  text: string,
  o: {
    checks: "all" | "money" | "none";
    facts: string;
    today: string;
    worked?: Worked;
    computed?: number[];
    prices?: readonly string[];
    figure?: boolean;
  }
): string[] => {
  if (o.checks === "none") return [];
  const ctx = {
    brief: o.facts,
    computed: o.computed ?? [],
    worked: o.worked ?? workedFrom(o.facts.split(READ_MARK)[0] ?? ""),
    today: o.today,
    ...(o.figure != null ? { figure: o.figure } : {}),
  };
  return [
    ...new Set([
      ...unsupportedNumbers(text, { ...ctx, moneyOnly: o.checks === "money" }),
      ...(o.prices ?? []).flatMap((t) =>
        unsupportedNumbers(t, { ...ctx, priced: true })
      ),
      ...swappedPrices(text, o.facts),
    ]),
  ];
};
