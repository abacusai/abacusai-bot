/**
 * A page served here whose file was deleted since: its address has nothing to
 * open or draw, so the Artifacts page leaves its card out. Another program's
 * server (a dev server) is not ours to judge.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir(), on: () => undefined },
}));

const { servePreview } = await import("../agent-tools/served-previews");
const { stopAllServed } = await import("../agent-tools/static-server");
const { appStatus, cardStatus, chatPageFor, servedPathOf } =
  await import("./artifact-apps");

let home: string;
const savedHome = process.env.ABACUSAI_BOT_HOME;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "status-gone-"));
  process.env.ABACUSAI_BOT_HOME = home;
});
afterEach(() => {
  vi.restoreAllMocks();
  stopAllServed();
  if (savedHome == null) delete process.env.ABACUSAI_BOT_HOME;
  else process.env.ABACUSAI_BOT_HOME = savedHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("a served page's status", () => {
  it("is gone once its page file is deleted, and names the page while it is there", async () => {
    const site = path.join(home, "site");
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "dice.html"), "<title>Dice</title>");
    const { url } = await servePreview(site);
    const address = `${url}/dice.html`;
    expect(await appStatus(address)).toMatchObject({
      page: path.join(site, "dice.html"),
    });
    expect((await appStatus(address)).gone).toBeUndefined();
    fs.rmSync(path.join(site, "dice.html"));
    expect(await appStatus(address)).toMatchObject({ gone: true });
  });

  it("never calls another program's address gone", async () => {
    expect(
      (await appStatus("http://127.0.0.1:5173/index.html")).gone
    ).toBeUndefined();
  });
});

describe("an address this app served that names a path out of its folder", () => {
  it("is refused before any file is asked about, and stays refused", async () => {
    const site = path.join(home, "site");
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "index.html"), "<title>x</title>");
    const { url } = await servePreview(site);
    expect(servedPathOf(`${url}/index.html`)).toMatchObject({
      full: path.join(site, "index.html"),
    });
    const stat = vi.spyOn(fs.promises, "stat");
    for (const escape of [
      "/..%2F..%2Fsecret.html",
      "/%5C%5Cserver%5Cshare%5Cpage.html",
      "/C:%5Cpage.html",
      "/c:/page.html",
      "/a%00.html",
    ]) {
      expect(servedPathOf(`${url}${escape}`)).toBeNull();
      const status = await appStatus(`${url}${escape}`);
      expect(status.installable).toBe(false);
      expect(status.gone).toBeUndefined();
    }
    expect(stat).not.toHaveBeenCalled();
  });
});

describe("a file handed over by its served address", () => {
  it("is not gone while it is there, whatever its kind (a picture, a PDF)", async () => {
    const site = path.join(home, "out");
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "chart.png"), "png");
    fs.writeFileSync(path.join(site, "report.pdf"), "pdf");
    const { url } = await servePreview(site);
    expect((await appStatus(`${url}/chart.png`)).gone).toBeUndefined();
    expect((await appStatus(`${url}/report.pdf`)).gone).toBeUndefined();
    // A bad escape in the address is not proof the file is gone.
    expect((await appStatus(`${url}/%E0%A4%A.png`)).gone).toBeUndefined();
    fs.rmSync(path.join(site, "chart.png"));
    expect(await appStatus(`${url}/chart.png`)).toMatchObject({ gone: true });
  });
});

describe("the page a served address names", () => {
  it("is spelled as the ledger spells its file, even where the system's own spelling differs", async () => {
    // Windows' long names and drive-letter case, played here by a second
    // spelling of the same folder (a link) that only the native call returns.
    const real = path.join(home, "real");
    const other = path.join(home, "OTHER");
    fs.mkdirSync(real);
    fs.symlinkSync(real, other);
    const site = path.join(real, "site");
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "index.html"), "<title>Menu</title>");
    const native = fs.realpathSync.native;
    const realReal = native(real);
    vi.spyOn(fs.realpathSync, "native").mockImplementation(((p: string) =>
      native(p).replace(realReal, other)) as typeof fs.realpathSync.native);
    const { canonicalPath } = await import("../session/canonical-path");
    const { url } = await servePreview(site);
    expect((await appStatus(`${url}/index.html`)).page).toBe(
      canonicalPath(path.join(site, "index.html"))
    );
  });
});

describe("a file's status", () => {
  it("is gone once the file is deleted, a page or any other file, by path or file: URL", async () => {
    const dir = fs.mkdtempSync(path.join(home, "made-"));
    const page = path.join(dir, "price-list.html");
    const pdf = path.join(dir, "flyer.pdf");
    fs.writeFileSync(page, "<!doctype html><title>Price List</title>");
    fs.writeFileSync(pdf, "%PDF-1.4");
    expect((await appStatus(page)).gone).toBeUndefined();
    expect((await appStatus(pdf)).gone).toBeUndefined();

    fs.rmSync(page);
    fs.rmSync(pdf);
    expect(await appStatus(page)).toMatchObject({ gone: true });
    expect(await appStatus(pdf)).toMatchObject({ gone: true });
    expect(await appStatus(pathToFileURL(page).href)).toMatchObject({
      gone: true,
    });
  });
});

describe("another server's address the chat wrote the page for", () => {
  const site = "/home/u/site";
  const files = [
    `${site}/index.html`,
    `${site}/about.html`,
    `${site}/notes.md`,
  ];

  it("is the chat's one file its path names, a folder's being its index.html", () => {
    expect(chatPageFor("http://127.0.0.1:8000", files)).toBe(files[0]);
    expect(chatPageFor("http://127.0.0.1:8000/", files)).toBe(files[0]);
    expect(chatPageFor("http://localhost:8000/about.html", files)).toBe(
      files[1]
    );
    expect(
      chatPageFor("http://127.0.0.1:8099/site/", [`${site}/index.html`])
    ).toBe(files[0]);
  });

  it("matches whatever the case on Windows, and exactly on Linux", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      expect(chatPageFor("http://127.0.0.1:8000/About.HTML", files)).toBe(
        files[1]
      );
      Object.defineProperty(process, "platform", { value: "linux" });
      expect(chatPageFor("http://127.0.0.1:8000/About.HTML", files)).toBeNull();
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("is not known when two of the chat's files match, or none", () => {
    expect(
      chatPageFor("http://127.0.0.1:8000/", [
        `${site}/index.html`,
        "/home/u/dist/index.html",
      ])
    ).toBeNull();
    expect(chatPageFor("http://127.0.0.1:8000/menu.html", files)).toBeNull();
  });
});

describe("a card's status", () => {
  it("names a served page only inside its folder for real, and calls a deleted one gone", async () => {
    const site = path.join(home, "site");
    const outside = path.join(home, "outside");
    fs.mkdirSync(path.join(site, "real"), { recursive: true });
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(site, "real", "page.html"), "<title>in</title>");
    fs.writeFileSync(path.join(outside, "page.html"), "<title>out</title>");
    // A subfolder that is a link to another folder.
    fs.symlinkSync(outside, path.join(site, "sub"));
    const { url } = await servePreview(site);
    expect(await cardStatus(`${url}/real/page.html`, null)).toMatchObject({
      page: fs.realpathSync(path.join(site, "real", "page.html")),
      installable: false,
    });
    const linked = await cardStatus(`${url}/sub/page.html`, null);
    expect(linked.page).toBeUndefined();
    expect(linked.gone).toBeUndefined();
    fs.rmSync(path.join(site, "real", "page.html"));
    expect(await cardStatus(`${url}/real/page.html`, null)).toMatchObject({
      gone: true,
    });
    expect(
      (await cardStatus(path.join(outside, "page.html"), null)).gone
    ).toBeUndefined();
    expect((await cardStatus(path.join(home, "nothing.html"), null)).gone).toBe(
      true
    );
  });
});
