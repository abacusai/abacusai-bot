import { execFileSync } from "node:child_process";

import { app } from "electron";

import { type Paper, regionPaper } from "./paper";

let windowsLocation: string | null | undefined;

/**
 * Windows' own "Country or region" setting (Settings > Time & language >
 * Region), which the user sets for where they are. Electron's country is the
 * format locale's instead: English (United States) formats read "US" for a
 * user in Brazil. Read once.
 */
export const windowsCountry = (): string | null => {
  if (windowsLocation !== undefined) return windowsLocation;
  windowsLocation = null;
  try {
    const out = execFileSync(
      "reg",
      ["query", "HKCU\\Control Panel\\International\\Geo", "/v", "Name"],
      { encoding: "utf8", timeout: 3000, windowsHide: true }
    );
    windowsLocation = /\bName\s+REG_SZ\s+([A-Z]{2})\b/.exec(out)?.[1] ?? null;
  } catch {
    // No such value (older Windows): the format locale's country stands.
  }
  return windowsLocation;
};

/** For tests: forget the setting read. */
export const forgetWindowsCountry = (): void => {
  windowsLocation = undefined;
};

/**
 * This computer's paper: the size the user named (passed by the model), else
 * its region's. A hosted server's region is its data centre's, not the user's:
 * A4 there unless one is named.
 */
export const paperHere = (named?: Paper | null): Paper => {
  if (named != null) return named;
  if (import.meta.env.ABACUS_WEB_HOST === true) return "A4";
  let country: string | null = null;
  try {
    country =
      (process.platform === "win32" ? windowsCountry() : null) ??
      app.getLocaleCountryCode();
  } catch {
    // Not in the app: the time zone says where.
  }
  return regionPaper(country, Intl.DateTimeFormat().resolvedOptions().timeZone);
};
