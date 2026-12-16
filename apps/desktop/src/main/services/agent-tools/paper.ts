/**
 * The paper a document prints on: the size the user named (the model passes
 * it, from their words in any language), else their region's: US Letter where
 * it is the everyday paper, A4 everywhere else. Every printer and the Word
 * export take it from here, so a document, its PDF and its .docx agree.
 */
export const PAPERS = ["A4", "Letter", "Legal", "A3", "A5"] as const;
export type Paper = (typeof PAPERS)[number];

export const isPaper = (value: unknown): value is Paper =>
  typeof value === "string" && (PAPERS as readonly string[]).includes(value);

/**
 * Where US Letter is the everyday paper: Unicode CLDR's paperSize data
 * (supplemental/measurementData.json, cldr-core 46), checked 16 Dec 2026.
 */
const LETTER_COUNTRIES = new Set([
  "BZ",
  "CA",
  "CL",
  "CO",
  "CR",
  "GT",
  "MX",
  "NI",
  "PA",
  "PH",
  "PR",
  "SV",
  "US",
  "VE",
]);

/**
 * Those countries' time zones, with their older names: the tz database's
 * zone.tab and its links, for the same countries. None is shared with an A4
 * country.
 */
const LETTER_ZONES = new Set([
  "America/Adak",
  "America/Anchorage",
  "America/Atikokan",
  "America/Atka",
  "America/Bahia_Banderas",
  "America/Belize",
  "America/Blanc-Sablon",
  "America/Bogota",
  "America/Boise",
  "America/Cambridge_Bay",
  "America/Cancun",
  "America/Caracas",
  "America/Chicago",
  "America/Chihuahua",
  "America/Ciudad_Juarez",
  "America/Coral_Harbour",
  "America/Costa_Rica",
  "America/Coyhaique",
  "America/Creston",
  "America/Dawson",
  "America/Dawson_Creek",
  "America/Denver",
  "America/Detroit",
  "America/Edmonton",
  "America/El_Salvador",
  "America/Ensenada",
  "America/Fort_Nelson",
  "America/Fort_Wayne",
  "America/Glace_Bay",
  "America/Goose_Bay",
  "America/Guatemala",
  "America/Halifax",
  "America/Hermosillo",
  "America/Indiana/Indianapolis",
  "America/Indiana/Knox",
  "America/Indiana/Marengo",
  "America/Indiana/Petersburg",
  "America/Indiana/Tell_City",
  "America/Indiana/Vevay",
  "America/Indiana/Vincennes",
  "America/Indiana/Winamac",
  "America/Indianapolis",
  "America/Inuvik",
  "America/Iqaluit",
  "America/Juneau",
  "America/Kentucky/Louisville",
  "America/Kentucky/Monticello",
  "America/Knox_IN",
  "America/Los_Angeles",
  "America/Louisville",
  "America/Managua",
  "America/Matamoros",
  "America/Mazatlan",
  "America/Menominee",
  "America/Merida",
  "America/Metlakatla",
  "America/Mexico_City",
  "America/Moncton",
  "America/Monterrey",
  "America/Montreal",
  "America/New_York",
  "America/Nipigon",
  "America/Nome",
  "America/North_Dakota/Beulah",
  "America/North_Dakota/Center",
  "America/North_Dakota/New_Salem",
  "America/Ojinaga",
  "America/Panama",
  "America/Pangnirtung",
  "America/Phoenix",
  "America/Puerto_Rico",
  "America/Punta_Arenas",
  "America/Rainy_River",
  "America/Rankin_Inlet",
  "America/Regina",
  "America/Resolute",
  "America/Santa_Isabel",
  "America/Santiago",
  "America/Shiprock",
  "America/Sitka",
  "America/St_Johns",
  "America/Swift_Current",
  "America/Thunder_Bay",
  "America/Tijuana",
  "America/Toronto",
  "America/Vancouver",
  "America/Whitehorse",
  "America/Winnipeg",
  "America/Yakutat",
  "America/Yellowknife",
  "Asia/Manila",
  "Canada/Atlantic",
  "Canada/Central",
  "Canada/Eastern",
  "Canada/Mountain",
  "Canada/Newfoundland",
  "Canada/Pacific",
  "Canada/Saskatchewan",
  "Canada/Yukon",
  "Chile/Continental",
  "Chile/EasterIsland",
  "Mexico/BajaNorte",
  "Mexico/BajaSur",
  "Mexico/General",
  "Navajo",
  "Pacific/Easter",
  "Pacific/Honolulu",
  "Pacific/Johnston",
  "US/Alaska",
  "US/Aleutian",
  "US/Arizona",
  "US/Central",
  "US/East-Indiana",
  "US/Eastern",
  "US/Hawaii",
  "US/Indiana-Starke",
  "US/Michigan",
  "US/Mountain",
  "US/Pacific",
]);

/** A zone that says where someone is (not UTC, GMT or Etc/*). */
const placed = (zone: string | null | undefined): zone is string =>
  typeof zone === "string" &&
  zone.includes("/") &&
  !/^(Etc|UTC|GMT|Universal|Zulu)\b/.test(zone);

/**
 * The region's paper. The country the computer is set to, unless it is a
 * Letter country and the clock is plainly elsewhere: Windows can name the
 * country of its format locale, so a Brazilian on English (US) Windows reads
 * "US" with a São Paulo clock. No country: the time zone's.
 */
export const regionPaper = (
  country: string | null | undefined,
  timeZone: string | null | undefined
): Paper => {
  if (typeof country === "string" && /^[A-Z]{2}$/.test(country)) {
    if (!LETTER_COUNTRIES.has(country)) return "A4";
    return placed(timeZone) && !LETTER_ZONES.has(timeZone) ? "A4" : "Letter";
  }
  return placed(timeZone) && LETTER_ZONES.has(timeZone) ? "Letter" : "A4";
};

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
  Legal: {
    css: "legal",
    inches: { width: 8.5, height: 14 },
    px: { width: 816, height: 1344 },
    twips: { width: 12240, height: 20160 },
    name: "US Legal",
  },
  A3: {
    css: "A3",
    inches: { width: 11.69, height: 16.54 },
    px: { width: 1123, height: 1587 },
    twips: { width: 16838, height: 23811 },
    name: "A3",
  },
  A5: {
    css: "A5",
    inches: { width: 5.83, height: 8.27 },
    px: { width: 559, height: 794 },
    twips: { width: 8391, height: 11906 },
    name: "A5",
  },
};

/** The paper a printed page says it is on (`<meta name="paper">`), or null. */
export const paperOfPage = (html: string): Paper | null => {
  const m = /<meta\s+name="paper"\s+content="([A-Za-z0-9]+)"/i.exec(html);
  return m != null && isPaper(m[1]) ? m[1] : null;
};

/** The tag a printed page carries, so a reprint or a change keeps its sheet. */
export const paperMeta = (paper: Paper): string =>
  `<meta name="paper" content="${paper}">`;

/** The page with its tag saying `paper`: replaced where it has one, else first in its head. */
export const withPaperMeta = (html: string, paper: Paper): string =>
  paperOfPage(html) != null
    ? html.replace(
        /(<meta\s+name="paper"\s+content=")[A-Za-z0-9]+"/i,
        `$1${paper}"`
      )
    : html.replace(/<head\b[^>]*>/i, (head) => `${head}\n${paperMeta(paper)}`);
