import { describe, expect, it } from "vitest";

import { namedPaper, paperFor, paperOfCountry, SHEETS } from "./paper";

describe("the paper a document prints on", () => {
  it("is Letter in the US, Canada, Mexico and the Philippines, A4 elsewhere", () => {
    for (const c of ["US", "CA", "MX", "PH"])
      expect(paperOfCountry(c, null)).toBe("Letter");
    for (const c of ["BR", "TR", "GB", "IN", "DE", "AR"])
      expect(paperOfCountry(c, null)).toBe("A4");
  });

  it("falls back to the time zone when the country is empty", () => {
    expect(paperOfCountry("", "America/Chicago")).toBe("Letter");
    expect(paperOfCountry("", "America/Toronto")).toBe("Letter");
    expect(paperOfCountry("", "America/Mexico_City")).toBe("Letter");
    expect(paperOfCountry("", "Asia/Manila")).toBe("Letter");
    expect(paperOfCountry("", "Pacific/Honolulu")).toBe("Letter");
    expect(paperOfCountry("", "America/Sao_Paulo")).toBe("A4");
    expect(paperOfCountry("", "Europe/Istanbul")).toBe("A4");
    expect(paperOfCountry(null, null)).toBe("A4");
    // The country wins over the zone (a Brazilian in Chicago keeps their computer's country).
    expect(paperOfCountry("BR", "America/Chicago")).toBe("A4");
  });

  it("is the size the user named, in their words", () => {
    expect(namedPaper("Make a flyer I can print on A4")).toBe("A4");
    expect(namedPaper("A4 kağıda yazdırabileceğim bir PDF hazırla")).toBe("A4");
    expect(namedPaper("print it on US Letter paper")).toBe("Letter");
    expect(namedPaper("em papel tamanho carta")).toBe("Letter");
    expect(namedPaper("8.5 x 11 please")).toBe("Letter");
    expect(namedPaper("en hoja tamaño carta")).toBe("Letter");
    // A size named both ways, or none: not named.
    expect(
      namedPaper("A one-page printable flyer (A4/Letter portrait)")
    ).toBeNull();
    expect(namedPaper("Write a cover letter for my application")).toBeNull();
    expect(namedPaper("a school report as docx and PDF")).toBeNull();
  });

  it("follows the user's words over the country", () => {
    expect(
      paperFor({ request: "on A4 please", country: "US", timeZone: null })
    ).toBe("A4");
    expect(
      paperFor({ request: "a bake sale flyer", country: "US", timeZone: null })
    ).toBe("Letter");
    expect(
      paperFor({
        request: "um relatório",
        country: "",
        timeZone: "America/Sao_Paulo",
      })
    ).toBe("A4");
  });

  it("has each sheet's size", () => {
    expect(SHEETS.Letter.inches).toEqual({ width: 8.5, height: 11 });
    expect(SHEETS.A4.px).toEqual({ width: 794, height: 1123 });
    expect(SHEETS.Letter.px).toEqual({ width: 816, height: 1056 });
  });
});
