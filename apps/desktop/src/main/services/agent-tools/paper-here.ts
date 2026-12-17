import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import { app } from "electron";

import { type Paper, paperOfPage, regionPaper } from "./paper";

let windowsLocation: string | null | undefined;
let windowsRead: Promise<string | null> | null = null;
/** The longest a document waits for the setting before its first print. */
const REGION_WAIT_MS = 3500;

/**
 * Windows' own "Country or region" setting (Settings > Time & language >
 * Region), which the user sets for where they are. Electron's country is the
 * format locale's instead: English (United States) formats read "US" for a
 * user in Brazil. Read once, on the first document request: a
 * synchronous read held the main process (and the UI) for up to its timeout.
 */
export const readWindowsCountry = (): Promise<string | null> => {
  if (process.platform !== "win32") return Promise.resolve(null);
  windowsRead ??= new Promise<string | null>((resolve) => {
    execFile(
      // Windows' own reg.exe, never one a folder on PATH puts first.
      path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe"),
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
  }).catch(() => {
    windowsLocation = null;
    return null;
  });
  return windowsRead;
};

/** The setting once read; null before (or without) it. */
export const windowsCountry = (): string | null => windowsLocation ?? null;

/** For tests: forget the setting read. */
export const forgetWindowsCountry = (): void => {
  windowsLocation = undefined;
  windowsRead = null;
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
    const region = process.platform === "win32" ? windowsCountry() : null;
    if (region) return regionPaper(region, null);
    country = app.getLocaleCountryCode();
    // A Mac region is a user setting. Travelling does not change its paper.
    if (process.platform === "darwin" && country)
      return regionPaper(country, null);
  } catch {
    // Not in the app: the time zone says where.
  }
  return regionPaper(country, Intl.DateTimeFormat().resolvedOptions().timeZone);
};

/**
 * paperHere once Windows' region setting is read (shared by concurrent requests,
 * waited for at most REGION_WAIT_MS), so a document printed right after start
 * does not take the format locale's paper and keep it on every reprint.
 */
export const paperHereSettled = async (
  named?: Paper | null
): Promise<Paper> => {
  if (named != null) return named;
  if (process.platform === "win32" && windowsLocation === undefined)
    await Promise.race([
      readWindowsCountry(),
      new Promise((resolve) => setTimeout(resolve, REGION_WAIT_MS)),
    ]);
  return paperHere();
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
    .then(async (html) => {
      const recorded = paperOfPage(html);
      if (recorded) return recorded;
      // A raw copy of the source has never been through the renderer.
      // Only an actual legacy print should inherit the old A4 default.
      const source = await fs.readFile(htmlPath, "utf8").catch(() => null);
      return html === source ? null : ("A4" as const);
    })
    .catch(() => null);
  return before ?? (await paperHereSettled());
};
