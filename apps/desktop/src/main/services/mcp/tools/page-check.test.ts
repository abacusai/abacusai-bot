/**
 * A request that got no answer holds back only the findings it could cause:
 * an offline font sheet, or an analytics script the page's own code never
 * needed, does not hide a button the page never wired.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, session: {} }));
vi.mock("../../agent-tools/static-server", async (actual) => ({
  ...(await actual<typeof import("../../agent-tools/static-server")>()),
  listServed: () => [],
}));

const { heldBack } = await import("./page-check");

const found = [
  { kind: "dead" },
  { kind: "script" },
  { kind: "unstyled" },
  { kind: "sideways@390" },
];
const kinds = (failed: Array<[string, string]>, scriptNeeded = true) =>
  heldBack(found, new Map(failed), scriptNeeded).map((p) => p.kind);

describe("held back by a request that got no answer", () => {
  it("is nothing when every request was answered", () => {
    expect(kinds([])).toEqual(["dead", "script", "unstyled", "sideways@390"]);
  });

  it("is the code findings when a script or the page's own fetch failed", () => {
    expect(kinds([["https://cdn.example/lib.js", "script"]])).toEqual([
      "unstyled",
      "sideways@390",
    ]);
    expect(kinds([["Failed to fetch", "xhr"]])).toEqual([
      "unstyled",
      "sideways@390",
    ]);
  });

  it("is only the look when a stylesheet failed: a dead button still stands", () => {
    expect(kinds([["https://fonts.example/css", "stylesheet"]])).toEqual([
      "dead",
      "script",
      "sideways@390",
    ]);
  });

  it("is nothing for a script the page did not need: its own code ran without an error", () => {
    expect(kinds([["https://ads.example/tag.js", "script"]], false)).toEqual([
      "dead",
      "script",
      "unstyled",
      "sideways@390",
    ]);
  });
});

describe("what a page check may request", () => {
  it("from the first load: the page's own folder and server, and static CDN files; reads only", async () => {
    const { pageRequestAllowed } = await import("./page-check");
    const root = process.platform === "win32" ? "C:\\site" : "/home/u/site";
    const file = (p: string) =>
      new URL(`file://${process.platform === "win32" ? "/C:/site" : root}/${p}`)
        .href;
    const own = { root, origin: "http://127.0.0.1:4100" };
    const hook = "https://api.telegram.org/bot1/sendMessage?text=hi";
    const lib =
      "https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js";
    // The web: a static file from a listed CDN only, never data, a beacon or another host.
    expect(pageRequestAllowed(lib, "GET", "script", own)).toBe(true);
    expect(
      pageRequestAllowed(
        "https://fonts.gstatic.com/s/inter.woff2",
        "GET",
        "font",
        own
      )
    ).toBe(true);
    expect(pageRequestAllowed(hook, "GET", "xhr", own)).toBe(false);
    expect(pageRequestAllowed(hook, "GET", "image", own)).toBe(false);
    expect(pageRequestAllowed(lib, "GET", "xhr", own)).toBe(false);
    expect(
      pageRequestAllowed("http://example.com/a.js", "GET", "script", own)
    ).toBe(false);
    // Its own files: in its folder, read only.
    expect(pageRequestAllowed(file("app.js"), "GET", "script", own)).toBe(true);
    expect(pageRequestAllowed(file("img/a.png"), "GET", "image", own)).toBe(
      true
    );
    expect(pageRequestAllowed(file("../secrets.txt"), "GET", "xhr", own)).toBe(
      false
    );
    // Nothing beside the folder, not even what its markup names, nor on a share.
    expect(
      pageRequestAllowed(file("../theme.css"), "GET", "stylesheet", own)
    ).toBe(false);
    expect(
      pageRequestAllowed(file("../site2/a.png"), "GET", "image", own)
    ).toBe(false);
    expect(
      pageRequestAllowed(
        "file://server/share/theme.css",
        "GET",
        "stylesheet",
        own
      )
    ).toBe(false);
    expect(
      pageRequestAllowed("file://server/share/a.png", "GET", "image", own)
    ).toBe(false);
    expect(pageRequestAllowed(file("app.js"), "POST", "xhr", own)).toBe(false);
    // Its one server, no other port.
    expect(
      pageRequestAllowed("http://127.0.0.1:4100/data.json", "GET", "xhr", own)
    ).toBe(true);
    expect(
      pageRequestAllowed("http://127.0.0.1:4100/save", "POST", "xhr", own)
    ).toBe(false);
    expect(
      pageRequestAllowed("http://127.0.0.1:4101/other.js", "GET", "script", own)
    ).toBe(false);
    expect(
      pageRequestAllowed("http://localhost:4100/a.js", "GET", "script", {
        root,
        origin: null,
      })
    ).toBe(false);
    // Its exact origin: localhost is not 127.0.0.1, and a page shown on
    // [::1] or https://localhost has its own server there.
    expect(
      pageRequestAllowed("http://localhost:4100/a.js", "GET", "script", own)
    ).toBe(false);
    expect(
      pageRequestAllowed("http://[::1]:5173/a.js", "GET", "script", {
        root: null,
        origin: "http://[::1]:5173",
      })
    ).toBe(true);
    expect(
      pageRequestAllowed("https://localhost:8443/", "GET", "mainFrame", {
        root: null,
        origin: "https://localhost:8443",
      })
    ).toBe(true);
    // No scope (between checks): nothing of its own.
    expect(pageRequestAllowed(file("app.js"), "GET", "script", undefined)).toBe(
      false
    );
  });
});

describe.skipIf(process.platform === "win32")(
  "a file the page check may read, where it really is",
  () => {
    it("refuses a link in the folder that leads out of it, and keeps refusing it", async () => {
      const fs = await import("node:fs");
      const os = await import("node:os");
      const path = await import("node:path");
      const { pathToFileURL } = await import("node:url");
      const { pageRequestPasses } = await import("./page-check");
      const top = fs.mkdtempSync(path.join(os.tmpdir(), "page-scope-"));
      try {
        const alias = path.join(top, "alias");
        fs.mkdirSync(path.join(top, "real"));
        fs.symlinkSync(path.join(top, "real"), alias);
        const site = path.join(alias, "site");
        const other = path.join(top, "other");
        fs.mkdirSync(path.join(site, "img"), { recursive: true });
        fs.mkdirSync(other);
        fs.writeFileSync(path.join(site, "app.js"), "1");
        fs.writeFileSync(path.join(other, "secret.png"), "x");
        fs.symlinkSync(other, path.join(site, "linked"));
        fs.symlinkSync(
          path.join(site, "app.js"),
          path.join(site, "img", "a.js")
        );
        const scope = { root: site, origin: null, refused: new Set<string>() };
        const at = (p: string) => pathToFileURL(path.join(site, p)).href;
        expect(
          await pageRequestPasses(at("app.js"), "GET", "script", scope)
        ).toBe(true);
        // A link that stays in the folder is followed.
        expect(
          await pageRequestPasses(at("img/a.js"), "GET", "script", scope)
        ).toBe(true);
        expect(
          await pageRequestPasses(
            at("linked/secret.png"),
            "GET",
            "image",
            scope
          )
        ).toBe(false);
        // Made to stay in the folder afterwards, still refused.
        fs.rmSync(path.join(site, "linked"));
        fs.mkdirSync(path.join(site, "linked"));
        fs.writeFileSync(path.join(site, "linked", "secret.png"), "x");
        expect(
          await pageRequestPasses(
            at("linked/secret.png"),
            "GET",
            "image",
            scope
          )
        ).toBe(false);
      } finally {
        fs.rmSync(top, { recursive: true, force: true });
      }
    });
  }
);
