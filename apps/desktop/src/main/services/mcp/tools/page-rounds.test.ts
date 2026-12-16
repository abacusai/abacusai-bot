import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { pageHash, safePageFile } from "./page-rounds";

const dirs: string[] = [];
const folder = (files: Record<string, string>): string => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-rounds-"));
  dirs.push(dir);
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
};

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")(
  "a page is judged before anything of it is read",
  () => {
    it("hashes a page in its folder with its own stylesheet", async () => {
      const site = folder({
        "index.html": '<link rel="stylesheet" href="style.css">',
        "style.css": "body{}",
      });
      const page = path.join(site, "index.html");
      expect(await safePageFile(page)).toBe(fs.realpathSync(page));
      const before = await pageHash(page);
      fs.writeFileSync(path.join(site, "style.css"), "body{color:red}");
      expect(await pageHash(page)).not.toBe(before);
    });

    it("never reads a page that is a link out of its folder", async () => {
      const outside = folder({ "secret.html": "<p>secret</p>" });
      const site = folder({});
      const page = path.join(site, "index.html");
      fs.symlinkSync(path.join(outside, "secret.html"), page);
      const reads = vi.spyOn(fs.promises, "readFile");
      const stats = vi.spyOn(fs.promises, "stat");

      expect(await safePageFile(page)).toBeNull();
      expect(await pageHash(page)).toBeNull();
      const touched = [...reads.mock.calls, ...stats.mock.calls].map((call) =>
        String(call[0])
      );
      expect(touched.some((p) => p.startsWith(outside))).toBe(false);
    });

    it("never reads a stylesheet linked out of the folder, and hashes it as missing", async () => {
      const outside = folder({ "theme.css": "secret" });
      const site = folder({
        "index.html": '<link rel="stylesheet" href="theme.css">',
      });
      fs.symlinkSync(
        path.join(outside, "theme.css"),
        path.join(site, "theme.css")
      );
      const reads = vi.spyOn(fs.promises, "readFile");

      expect(await pageHash(path.join(site, "index.html"))).not.toBeNull();
      // The spy sees reads: the page itself was read through it.
      expect(
        reads.mock.calls.some((call) => String(call[0]).endsWith("index.html"))
      ).toBe(true);
      expect(
        reads.mock.calls.some((call) => String(call[0]).startsWith(outside))
      ).toBe(false);
    });

    it("refuses a page over 2 MB before reading it", async () => {
      const site = folder({ "big.html": "x".repeat(2 * 1024 * 1024 + 1) });
      const reads = vi.spyOn(fs.promises, "readFile");
      expect(await pageHash(path.join(site, "big.html"))).toBeNull();
      expect(reads).not.toHaveBeenCalled();
    });
  }
);

describe("presentation URLs", () => {
  it("resolves an encoded root-relative URL and a base relative to the served URL", async () => {
    const root = folder({
      "pages/index.html":
        '<base href="../shared/"><script src="a%20b.js?v=2"></script><link href="/theme.css">',
      "shared/a b.js": "1",
      "theme.css": "body{}",
    });
    const hash = () =>
      pageHash(
        path.join(root, "pages/index.html"),
        { root },
        "http://127.0.0.1:1234/pages/"
      );
    const first = await hash();
    fs.writeFileSync(path.join(root, "shared/a b.js"), "2");
    const second = await hash();
    expect(second).not.toBe(first);
    fs.writeFileSync(path.join(root, "theme.css"), "p{}");
    expect(await hash()).not.toBe(second);
  });

  it("does not stat or read a denied dependency", async () => {
    const root = folder({
      "index.html": '<script src="private/app.js"></script>',
      "private/app.js": "1",
    });
    const denied = (file: string) =>
      file.includes(path.sep + "private" + path.sep + "app.js");
    const stats = vi.spyOn(fs.promises, "stat");
    const reads = vi.spyOn(fs.promises, "readFile");
    expect(
      await pageHash(path.join(root, "index.html"), { root, denied })
    ).not.toBeNull();
    expect(
      [...stats.mock.calls, ...reads.mock.calls].some(([file]) =>
        denied(String(file))
      )
    ).toBe(false);
  });
});
