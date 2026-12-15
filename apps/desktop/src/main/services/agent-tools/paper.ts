/**
 * The paper a document prints on: the size the user named, or their country's
 * (US Letter in the US, Canada, Mexico and the Philippines; A4 elsewhere).
 * Every printer and the Word export take it from here, so a document, its PDF
 * and its .docx agree, and the words the model reads name the same sheet.
 */
export type Paper = "A4" | "Letter";

/** Countries that print on US Letter. */
const LETTER_COUNTRIES = new Set(["US", "CA", "MX", "PH"]);

/**
 * Time zones of those countries, for a computer that names no country (a
 * language set without a region). The country wins when it is known.
 */
const LETTER_ZONES =
  /^(America\/(New_York|Detroit|Kentucky\/.+|Indiana\/.+|Chicago|Menominee|North_Dakota\/.+|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Toronto|Montreal|Nipigon|Thunder_Bay|Iqaluit|Winnipeg|Rankin_Inlet|Resolute|Regina|Swift_Current|Edmonton|Calgary|Cambridge_Bay|Yellowknife|Inuvik|Whitehorse|Dawson|Dawson_Creek|Fort_Nelson|Creston|Vancouver|Halifax|Glace_Bay|Moncton|Goose_Bay|St_Johns|Atikokan|Blanc-Sablon|Mexico_City|Monterrey|Merida|Cancun|Matamoros|Chihuahua|Ciudad_Juarez|Ojinaga|Hermosillo|Mazatlan|Bahia_Banderas|Tijuana|Puerto_Rico)|Pacific\/Honolulu|Asia\/Manila|US\/.+|Canada\/.+|Mexico\/.+)$/;

export const SHEETS: Record<
  Paper,
  {
    /** CSS `@page size` and Chromium's `pageSize`. */
    css: string;
    inches: { width: number; height: number };
    /** At 96 px an inch, rounded as Chromium lays a sheet out. */
    px: { width: number; height: number };
    /** Word's exact size, in twentieths of a point. */
    twips: { width: number; height: number };
    /** What a person calls it, for the words the model reads. */
    name: string;
  }
> = {
  A4: {
    css: "A4",
    inches: { width: 8.27, height: 11.69 },
    px: { width: 794, height: 1123 },
    twips: { width: 11906, height: 16838 },
    name: "A4",
  },
  Letter: {
    css: "letter",
    inches: { width: 8.5, height: 11 },
    px: { width: 816, height: 1056 },
    twips: { width: 12240, height: 15840 },
    name: "US Letter",
  },
};

/** The country's paper; the time zone's when the country is empty. */
export const paperOfCountry = (
  country: string | null | undefined,
  timeZone: string | null | undefined
): Paper => {
  if (typeof country === "string" && /^[A-Z]{2}$/.test(country))
    return LETTER_COUNTRIES.has(country) ? "Letter" : "A4";
  return typeof timeZone === "string" && LETTER_ZONES.test(timeZone)
    ? "Letter"
    : "A4";
};

const SAYS_A4 = /(^|[^\p{L}\d])A4(?![\p{L}\d])/iu;
const SAYS_LETTER =
  /\b(us[- ]letter|letter[- ](size|paper|format|sized)|letter[- ]sheet|tamanho carta|tamaño carta|papel carta|formato carta|hoja carta|8[.,]5\s*(x|×|by)\s*11)\b/i;

/** The size the words name, or null when they name none (or both). */
export const namedPaper = (words: string): Paper | null => {
  // "A4/Letter", "A4 or Letter": either will do.
  if (
    /\bA4\s*(\/|or|ou|o|veya|ya da)\s*(us[- ])?letter\b|\bletter\s*(\/|or)\s*A4\b/i.test(
      words
    )
  )
    return null;
  const a4 = SAYS_A4.test(words);
  const letter = SAYS_LETTER.test(words);
  return a4 === letter ? null : a4 ? "A4" : "Letter";
};

/** The user's named size, else their country's. */
export const paperFor = (o: {
  /** The user's own words (the brief when there are none). */
  request: string;
  country: string | null | undefined;
  timeZone: string | null | undefined;
}): Paper => namedPaper(o.request) ?? paperOfCountry(o.country, o.timeZone);
