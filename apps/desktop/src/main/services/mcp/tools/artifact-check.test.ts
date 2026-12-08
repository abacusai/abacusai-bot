import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {}, session: {} }));

const { selfContained } = await import("./artifact-check");

describe("which written pages the phone check can look at", () => {
  const rooted = `<link rel="stylesheet" href="/style.css"><script type="module" src="/app.js"></script>`;

  it("from disk, only a page that needs nothing from a server", () => {
    expect(selfContained(`<style>p{margin:0}</style>`)).toBe(true);
    expect(selfContained(rooted)).toBe(false);
  });

  it("served, a page added to an old site with root paths is looked at too", () => {
    // Windows: menu.html written into yesterday's site, linking /style.css.
    expect(selfContained(rooted, true)).toBe(true);
    // A CDN's styles are still missing here either way.
    expect(
      selfContained(
        `<link rel="stylesheet" href="https://cdn.example.com/x.css">`,
        true
      )
    ).toBe(false);
  });
});
