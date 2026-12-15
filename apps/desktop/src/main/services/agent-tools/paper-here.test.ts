import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  locale: "US",
  geo: "BR" as string | null,
  zone: "America/Sao_Paulo",
}));

vi.mock("electron", () => ({
  app: { getLocaleCountryCode: () => state.locale },
}));
vi.mock("node:child_process", () => ({
  execFileSync: () => {
    if (state.geo == null)
      throw new Error(
        "ERROR: The system was unable to find the specified registry key or value."
      );
    return `\r\nHKEY_CURRENT_USER\\Control Panel\\International\\Geo\r\n    Name    REG_SZ    ${state.geo}\r\n`;
  },
}));

const { forgetWindowsCountry, paperHere } = await import("./paper-here");

describe("the paper on this computer", () => {
  const platform = process.platform;
  const zone = Intl.DateTimeFormat.prototype.resolvedOptions;
  beforeEach(() => {
    forgetWindowsCountry();
    vi.spyOn(
      Intl.DateTimeFormat.prototype,
      "resolvedOptions"
    ).mockImplementation(function (this: Intl.DateTimeFormat) {
      return { ...zone.call(this), timeZone: state.zone };
    });
  });
  afterEach(() => {
    Object.defineProperty(process, "platform", { value: platform });
    vi.restoreAllMocks();
  });
  const on = (p: string) =>
    Object.defineProperty(process, "platform", { value: p });

  it("on English (US) Windows in Brazil: Windows' own Country or region, not the format locale", () => {
    on("win32");
    Object.assign(state, {
      locale: "US",
      geo: "BR",
      zone: "America/Sao_Paulo",
    });
    expect(paperHere()).toBe("A4");
  });

  it("on English (US) Windows in Brazil with no Location set: the São Paulo clock wins over US formats", () => {
    on("win32");
    Object.assign(state, {
      locale: "US",
      geo: null,
      zone: "America/Sao_Paulo",
    });
    expect(paperHere()).toBe("A4");
  });

  it("on Windows in the US: Letter", () => {
    on("win32");
    Object.assign(state, { locale: "US", geo: "US", zone: "America/Chicago" });
    expect(paperHere()).toBe("Letter");
  });

  it("a size the user named wins", () => {
    on("darwin");
    Object.assign(state, { locale: "US", geo: null, zone: "America/Chicago" });
    expect(paperHere("A4")).toBe("A4");
    expect(paperHere()).toBe("Letter");
  });
});
