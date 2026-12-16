import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import { app } from "electron";

import { type Paper, paperOfPage, regionPaper } from "./paper";

let windowsLocation: string | null | undefined;

/**
 * Windows' own "Country or region" setting (Settings > Time & language >
 * Region), which the user sets for where they are. Electron's country is the
 * format locale's instead: English (United States) formats read "US" for a
 * user in Brazil. Read once, in the background after the window shows: a
 * synchronous read held the main process (and the UI) for up to its timeout.
 */
export const readWindowsCountry = (): Promise<string | null> =>
  process.platform !== "win32"
    ? Promise.resolve(null)
    : new Promise((resolve) => {
        execFile(
          "reg",
          ["query", "HKCU\\Control Panel\\International\\Geo", "/v", "Name"],
          { encoding: "utf8", timeout: 3000, windowsHide: true },
          (error, out) => {
            // No such value (older Windows): the format locale's country stands.
            windowsLocation =
              error == null
                ? (/\bName\s+REG_SZ\s+([A-Z]{2})\b/.exec(out)?.[1] ?? null)
                : null;
            resolve(windowsLocation);
          }
        );
      });

/** The setting once read; null before (or without) it. */
export const windowsCountry = (): string | null => windowsLocation ?? null;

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

/**
 * The sheet a document prints on: the size named now, else the one it printed
 * on before (a change keeps its size; a print from before sheets were recorded
 * was A4), else the region's. The guide names the same one.
 */
export const documentPaper = async (
  htmlPath: string,
  outBase: string,
  named?: Paper | null
): Promise<Paper> => {
  if (named != null) return named;
  const before = await fs
    .readFile(
      path.join(path.dirname(htmlPath), `${path.basename(outBase)}.print.html`),
      "utf8"
    )
    .then((html) => paperOfPage(html) ?? "A4")
    .catch(() => null);
  return before ?? paperHere();
};
