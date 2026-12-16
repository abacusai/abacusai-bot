import { describe, expect, it } from "vitest";

import {
  paperMeta,
  paperOfPage,
  regionPaper,
  SHEETS,
  withPaperMeta,
} from "./paper";

describe("the region's paper", () => {
  it("is Letter where CLDR says it is the everyday paper, A4 elsewhere", () => {
    for (const c of [
      "US",
      "CA",
      "MX",
      "PH",
      "PR",
      "CO",
      "VE",
      "CL",
      "CR",
      "PA",
      "GT",
      "SV",
      "NI",
      "BZ",
    ])
      expect(regionPaper(c, null)).toBe("Letter");
    for (const c of ["BR", "TR", "GB", "IN", "DE", "AR", "DO", "HN"])
      expect(regionPaper(c, null)).toBe("A4");
  });

  it("falls back to the time zone when the country is empty, old zone names too", () => {
    for (const z of [
      "America/Chicago",
      "America/Toronto",
      "America/Mexico_City",
      "Asia/Manila",
      "Pacific/Honolulu",
      "America/Indianapolis",
      "America/Coral_Harbour",
      "America/Bogota",
      "America/Puerto_Rico",
    ])
      expect(regionPaper("", z)).toBe("Letter");
    for (const z of [
      "America/Sao_Paulo",
      "Europe/Istanbul",
      "Asia/Kolkata",
      "America/Cayman",
    ])
      expect(regionPaper("", z)).toBe("A4");
    expect(regionPaper(null, null)).toBe("A4");
    expect(regionPaper(null, "UTC")).toBe("A4");
  });

  it("follows the clock when a Letter country is plainly elsewhere (English (US) Windows in Brazil)", () => {
    expect(regionPaper("US", "America/Sao_Paulo")).toBe("A4");
    expect(regionPaper("US", "Asia/Kolkata")).toBe("A4");
    expect(regionPaper("US", "Europe/Istanbul")).toBe("A4");
    // A clock that says nothing (UTC) leaves the country.
    expect(regionPaper("US", "UTC")).toBe("Letter");
    expect(regionPaper("US", "America/New_York")).toBe("Letter");
    // An A4 country keeps A4 wherever its clock is.
    expect(regionPaper("BR", "America/Chicago")).toBe("A4");
  });

  it("names each sheet and reads it back from a printed page", () => {
    expect(SHEETS.Letter.twips).toEqual({ width: 12240, height: 15840 });
    expect(SHEETS.A5.css).toBe("A5");
    expect(paperOfPage(`<head>${paperMeta("Legal")}</head>`)).toBe("Legal");
    expect(paperOfPage("<head></head>")).toBeNull();
  });

  it("writes the sheet a page printed on back into it, once", () => {
    const tagged = withPaperMeta(`<head>${paperMeta("A5")}</head>`, "Legal");
    expect(paperOfPage(tagged)).toBe("Legal");
    expect(tagged.match(/name="paper"/g)).toHaveLength(1);
    const untagged = withPaperMeta(
      '<head lang="en"><title>x</title></head>',
      "A4"
    );
    expect(paperOfPage(untagged)).toBe("A4");
    expect(untagged.startsWith('<head lang="en">')).toBe(true);
  });
});
