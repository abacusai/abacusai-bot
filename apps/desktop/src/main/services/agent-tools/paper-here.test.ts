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
  execFile: (
    _cmd: string,
    _args: string[],
    _opts: unknown,
    done: (error: Error | null, out: string) => void
  ) => {
    if (state.geo == null)
      done(
        new Error(
          "ERROR: The system was unable to find the specified registry key or value."
        ),
        ""
      );
    else
      done(
        null,
        `\r\nHKEY_CURRENT_USER\\Control Panel\\International\\Geo\r\n    Name    REG_SZ    ${state.geo}\r\n`
      );
  },
}));

const {
  forgetWindowsCountry,
  paperHere,
  paperHereSettled,
  readWindowsCountry,
} = await import("./paper-here");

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

  it("on English (US) Windows in Brazil: Windows' own Country or region, once read", async () => {
    on("win32");
    // US formats and a UTC clock: only the Location setting says Brazil.
    Object.assign(state, { locale: "US", geo: "BR", zone: "UTC" });
    expect(await readWindowsCountry()).toBe("BR");
    expect(paperHere()).toBe("A4");
  });

  it("before the setting is read: the format locale's country and the clock, without waiting", () => {
    on("win32");
    Object.assign(state, {
      locale: "US",
      geo: "BR",
      zone: "America/Sao_Paulo",
    });
    expect(paperHere()).toBe("A4");
    Object.assign(state, { zone: "America/Chicago" });
    expect(paperHere()).toBe("Letter");
  });

  it("a document printed right after start waits for the setting: Brazil's A4, not the US formats' Letter", async () => {
    on("win32");
    Object.assign(state, { locale: "US", geo: "BR", zone: "UTC" });
    expect(paperHere()).toBe("Letter");
    expect(await paperHereSettled()).toBe("A4");
    expect(await paperHereSettled("Legal")).toBe("Legal");
  });

  it("on English (US) Windows in Brazil with no Location set: the São Paulo clock wins over US formats", async () => {
    on("win32");
    Object.assign(state, {
      locale: "US",
      geo: null,
      zone: "America/Sao_Paulo",
    });
    expect(paperHere()).toBe("A4");
  });

  it("on Windows in the US: Letter", async () => {
    on("win32");
    Object.assign(state, { locale: "US", geo: "US", zone: "America/Chicago" });
    await readWindowsCountry();
    expect(paperHere()).toBe("Letter");
  });

  it("keeps the Windows region when travelling", async () => {
    on("win32");
    Object.assign(state, { locale: "GB", geo: "US", zone: "Europe/London" });
    expect(await paperHereSettled()).toBe("Letter");
  });

  it("a size the user named wins", () => {
    on("darwin");
    Object.assign(state, { locale: "US", geo: null, zone: "Europe/London" });
    expect(paperHere("A4")).toBe("A4");
    expect(paperHere()).toBe("Letter");
  });
});

describe("the sheet a document prints on", () => {
  it("is the size named, else the one it printed on before, else the region's", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const { documentPaper } = await import("./paper-here");
    Object.defineProperty(process, "platform", { value: "linux" });
    Object.assign(state, { locale: "US", geo: null, zone: "America/Chicago" });
    const dir = mkdtempSync(join(tmpdir(), "paper-doc-"));
    const source = join(dir, "flyer.html");
    // Never printed: the region's.
    expect(await documentPaper(source, join(dir, "flyer"))).toBe("Letter");
    // Printed before this release (no sheet recorded): it was A4, and stays A4.
    writeFileSync(join(dir, "flyer.print.html"), "<html><head></head></html>");
    expect(await documentPaper(source, join(dir, "flyer"))).toBe("A4");
    // An edit copied the unprinted source over the print page.
    writeFileSync(source, "<html><head></head></html>");
    expect(await documentPaper(source, join(dir, "flyer"))).toBe("Letter");
    // Printed on A5 before: A5 again, unless another size is named now.
    writeFileSync(
      join(dir, "flyer.print.html"),
      '<html><head><meta name="paper" content="A5"></head></html>'
    );
    expect(await documentPaper(source, join(dir, "flyer"))).toBe("A5");
    expect(await documentPaper(source, join(dir, "flyer"), "Letter")).toBe(
      "Letter"
    );
  });
});
