import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

import {
  SITE_ZIP_CONVERSATION,
  SITE_ZIP_LIMITS,
} from "@abacus-ai/contract/site-deploy";
import { afterEach, describe, expect, it } from "vitest";

import {
  cssReferences,
  htmlReferences,
  isSiteExport,
  packSite,
  pageReference,
  referencedPath,
  chatWrites,
  scriptReferences,
  servedPage,
  srcsetUrls,
  siteDirTooBroad,
  siteExportDir,
  siteExportsDir,
  walkPage,
} from "./site-pack";

const roots: string[] = [];
const tree = (files: Record<string, string>): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "site-pack-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, "bakery", name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0))
    fs.rmSync(root, { recursive: true, force: true });
});

const pack = (
  root: string,
  signal = new AbortController().signal,
  asked = "Build my bakery site"
) =>
  packSite({
    siteDir: path.join(root, "bakery"),
    messages: [
      {
        id: "1",
        role: "user",
        parts: [{ type: "text", content: asked }],
      },
      {
        id: "2",
        role: "assistant",
        parts: [{ type: "text", content: "Done." }],
      },
    ] as never,
    outDir: path.join(root, "out"),
    signal,
    onProgress: () => undefined,
  });

/** The archive's entry names, read off its central directory. */
const entries = (zip: Buffer): string[] => {
  const names: string[] = [];
  for (
    let at = zip.indexOf("PK\x01\x02");
    at >= 0;
    at = zip.indexOf("PK\x01\x02", at + 4)
  ) {
    const length = zip.readUInt16LE(at + 28);
    names.push(zip.subarray(at + 46, at + 46 + length).toString("utf8"));
  }
  return names;
};

/** One entry's text, inflated off its local header. */
const entry = (zip: Buffer, name: string): string => {
  const at = zip.indexOf(name);
  const size = zip.readUInt32LE(at - 30 + 18);
  const start = at + name.length;
  return zlib.inflateRawSync(zip.subarray(start, start + size)).toString();
};

describe("siteExportDir", () => {
  it("gives each chat its own folder, inside the exports", () => {
    expect(siteExportDir("chat-1")).not.toBe(siteExportDir("chat-2"));
    for (const id of ["chat-1", "../../outside", "a/b:c"]) {
      expect(path.dirname(siteExportDir(id))).toBe(siteExportsDir());
      expect(isSiteExport(path.join(siteExportDir(id), "site.zip"))).toBe(true);
    }
  });
});

describe("packSite", () => {
  it("never names a folder's zip after a Windows device", async () => {
    const root = tree({ "Çon/index.html": "<h1>Hi</h1>" });
    const result = await packSite({
      siteDir: path.join(root, "bakery", "Çon"),
      messages: [],
      outDir: path.join(root, "out"),
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });
    if (result.state !== "ready") throw new Error(JSON.stringify(result));
    expect(path.basename(result.path)).toBe("site-Con.zip");
  });

  it("sends the project and the conversation, never dependencies, history or keys", async () => {
    const root = tree({
      "index.html": "<h1>Bakery</h1>",
      "css/site.css": "h1{}",
      ".env": "API_KEY=abc",
      ".env.example": "API_KEY=",
      // A key's shape, built here so no scanner reads it as a real one.
      "config.js": `const key = '${["sk", "a1".repeat(12)].join("-")}';`,
      "login.ts": 'const password = form.get("password");',
      "node_modules/x/index.js": "x",
      ".git/HEAD": "ref",
    });
    const result = await pack(root);
    expect(result).toMatchObject({
      state: "ready",
      name: "bakery",
      files: 4,
      leftOut: [".git", "node_modules"],
      heldBack: [".env", "config.js"],
    });
    if (result.state !== "ready") return;
    const zip = fs.readFileSync(result.path);
    expect(entries(zip).sort()).toEqual(
      [
        "bakery/.env.example",
        "bakery/css/site.css",
        "bakery/index.html",
        "bakery/login.ts",
        SITE_ZIP_CONVERSATION,
      ].sort()
    );
  });

  it("takes keys out of the conversation it writes in", async () => {
    const key = ["sk", "a1".repeat(12)].join("-");
    const root = tree({ "index.html": "<h1>Bakery</h1>" });
    const result = await pack(root, undefined, `Use this key: ${key}`);
    if (result.state !== "ready") throw new Error(result.state);
    const written = entry(fs.readFileSync(result.path), SITE_ZIP_CONVERSATION);
    expect(written).toContain("Use this key");
    expect(written).not.toContain(key);
  });

  it("says a project over the limits is too big, and a cancel is a cancel", async () => {
    const big = tree({ "video.bin": "" });
    fs.writeFileSync(
      path.join(big, "bakery", "video.bin"),
      Buffer.alloc(26 * 1024 * 1024)
    );
    expect(await pack(big)).toEqual({ state: "too-big", name: "bakery" });

    const stopped = new AbortController();
    stopped.abort();
    expect(await pack(tree({ "index.html": "x" }), stopped.signal)).toEqual({
      state: "cancelled",
    });
  });

  it("refuses a folder that is not the site's own", () => {
    const home = "/home/me";
    const bot = "/home/me/.abacusai-bot";
    expect(siteDirTooBroad("/", null, home, bot)).toBe(true);
    expect(siteDirTooBroad(home, null, home, bot)).toBe(true);
    expect(siteDirTooBroad(bot, null, home, bot)).toBe(true);
    expect(siteDirTooBroad(`${bot}/bots/b1`, `${bot}/bots/b1`, home, bot)).toBe(
      true
    );
    expect(
      siteDirTooBroad(`${bot}/bots/b1/site`, `${bot}/bots/b1`, home, bot)
    ).toBe(false);
    expect(
      siteDirTooBroad(
        "/home/me/Sites/bakery",
        "/home/me/Sites/bakery",
        home,
        bot
      )
    ).toBe(false);
  });

  it.each([
    ["the desktop", "/home/me/Desktop"],
    ["documents", "/home/me/Documents"],
    ["downloads", "/home/me/Downloads"],
    ["a lower-case name", "/home/me/downloads"],
    ["pictures", "/home/me/Pictures"],
    ["a synced desktop", "/home/me/OneDrive/Desktop"],
    ["app data", "/home/me/Library/Caches"],
    ["the temp folder", os.tmpdir()],
    ["shared temp", "/tmp"],
    ["a folder in temp", "/tmp/report"],
  ])("refuses %s", (_name, dir) => {
    expect(siteDirTooBroad(dir, null, "/home/me", "/home/me/.bot")).toBe(true);
  });

  it("takes a project folder inside a standard one", () => {
    expect(
      siteDirTooBroad(
        "/home/me/Desktop/bakery",
        null,
        "/home/me",
        "/home/me/.bot"
      )
    ).toBe(false);
  });

  it("follows a link to the folder it names", () => {
    const root = tree({ "home/Desktop/report.html": "x" });
    const home = path.join(root, "bakery", "home");
    const link = path.join(home, "work");
    fs.symlinkSync(path.join(home, "Desktop"), link, "junction");
    expect(siteDirTooBroad(link, null, home, path.join(home, ".bot"))).toBe(
      true
    );
  });
});

describe("pageReference", () => {
  it.each([
    ["img/logo.png", "img/logo.png"],
    ["./img/logo.png", "img/logo.png"],
    ["img/../logo.png", "logo.png"],
    ["img\\logo.png", "img/logo.png"],
    [".\\img\\Logo.PNG", "img/Logo.PNG"],
    ["logo.png?v=2#top", "logo.png"],
    ["my%20photo.jpg", "my photo.jpg"],
    ["  css/site.css  ", "css/site.css"],
  ])("reads %s as a file in the folder", (ref, local) => {
    expect(pageReference(ref)).toEqual({ kind: "local", path: local });
  });

  it.each([
    ["https://fonts.example.com/a.css"],
    ["//cdn.example.com/x.js"],
    ["data:image/png;base64,AAAA"],
    ["mailto:hello@example.com"],
    ["tel:0"],
    ["#menu"],
    [""],
    ["./"],
    ["img/"],
  ])("leaves %s alone", (ref) => {
    expect(pageReference(ref)).toEqual({ kind: "skip" });
  });

  it.each([
    ["../secret.txt"],
    ["img/../../secret.txt"],
    ["..\\secret.txt"],
    ["%2e%2e/secret.txt"],
    ["..%2Fsecret.txt"],
    ["..%5Csecret.txt"],
    ["/etc/passwd"],
    ["\\Windows\\win.ini"],
    ["C:\\Users\\me\\secret.txt"],
    ["c:/Users/me/secret.txt"],
    ["C:secret.txt"],
    ["%43:/secret.txt"],
    ["file:///C:/secret.txt"],
    ["FILE://server/share/x.png"],
    ["bad%zzname.png"],
  ])("refuses %s, which leaves the folder", (ref) => {
    expect(pageReference(ref)).toEqual({ kind: "outside" });
  });

  it("reads a stylesheet's references from the stylesheet's folder", () => {
    expect(pageReference("../img/bg.png", "css")).toEqual({
      kind: "local",
      path: "img/bg.png",
    });
    expect(pageReference("../../bg.png", "css")).toEqual({ kind: "outside" });
  });
});

describe("htmlReferences", () => {
  it("finds src, href, poster, srcset and CSS urls, not comments", () => {
    const html = `<!doctype html><html><head><title>Bakery</title>
      <link rel="stylesheet" href="css/site.css">
      <link rel=icon href=favicon.ico>
      <style>body { background: url('img/bg.jpg') } @import "css/print.css";</style>
      </head><body>
      <img src="img/cake.png" srcset="img/cake-2x.png 2x, img/cake-3x.png 3x" alt="">
      <video poster='img/poster.jpg' src="media/clip.mp4"></video>
      <div style="background-image:url(&quot;img/hero.webp&quot;)"></div>
      <a href="menu.pdf">Menu</a> <a href="#order">Order</a>
      <!-- <img src="old.png"> -->
      <script src="js/app.js"></script>
      </body></html>`;
    const { refs, base } = htmlReferences(html);
    expect(base).toBe(false);
    expect(refs.sort()).toEqual(
      [
        "css/site.css",
        "favicon.ico",
        "img/bg.jpg",
        "css/print.css",
        "img/cake.png",
        "img/cake-2x.png",
        "img/cake-3x.png",
        "img/poster.jpg",
        "media/clip.mp4",
        "img/hero.webp",
        "menu.pdf",
        "#order",
        "js/app.js",
      ].sort()
    );
  });

  it("reads a script or style block whose end tag has a space", () => {
    const page = htmlReferences(
      '<script>fetch("data/a.json")</script ><style>a{background:url(b.png)}</style\n>'
    );
    expect(page.scripts.flatMap(scriptReferences)).toEqual(["data/a.json"]);
    expect(page.refs).toEqual(["b.png"]);
  });

  it("drops comments as a browser does: nested, abrupt and unclosed", () => {
    expect(
      htmlReferences(
        '<!-- <!-- <img src="a.png"> --> <img src="b.png"> <!--> <img src="c.png"> <!-- <img src="d.png">'
      ).refs
    ).toEqual(["b.png", "c.png"]);
  });

  it("says when a page sets <base>", () => {
    expect(htmlReferences('<base href="/x/"><img src="a.png">').base).toBe(
      true
    );
  });

  it("reads url() and @import in a stylesheet", () => {
    expect(
      cssReferences(
        "@import url(\"fonts.css\"); @import 'more.css'; /* url(old.png) */ a { background: url(img/a.png) }"
      ).sort()
    ).toEqual(["fonts.css", "img/a.png", "more.css"]);
  });
});

describe("referencedPath", () => {
  it("places a file under a Windows folder, whatever the case or slashes", () => {
    const folder = "C:\\Users\\me\\.abacusai-bot\\p\\session-home";
    expect(referencedPath(folder, "img/Logo.PNG", [], path.win32)).toBe(
      `${folder}\\img\\Logo.PNG`
    );
    const other = "c:\\users\\ME\\.abacusai-bot\\P\\SESSION-HOME\\cake-shop";
    expect(
      referencedPath(folder, "Cake-Shop/logo.png", [other], path.win32)
    ).toBeNull();
    expect(
      referencedPath(folder, "img/logo.png", [other], path.win32)
    ).not.toBeNull();
  });

  it("never takes a name Windows reads as a stream or a drive", () => {
    const folder = "C:\\site";
    expect(
      referencedPath(folder, "logo.png:secret", [], path.win32)
    ).toBeNull();
    expect(referencedPath(folder, "a\\b.png", [], path.win32)).toBeNull();
  });

  it("refuses another chat's folder, keys and what is never sent", () => {
    const folder = "/home/me/.abacusai-bot/session-home";
    const others = [folder, `${folder}/bakery`, `${folder}/cafe/index.html`];
    expect(
      referencedPath(folder, "bakery/logo.png", others, path.posix)
    ).toBeNull();
    expect(
      referencedPath(folder, "cafe/index.html", others, path.posix)
    ).toBeNull();
    expect(referencedPath(folder, ".env", [], path.posix)).toBeNull();
    expect(referencedPath(folder, ".git/config", [], path.posix)).toBeNull();
    expect(
      referencedPath(folder, "node_modules/x.js", [], path.posix)
    ).toBeNull();
    expect(referencedPath(folder, "img/logo.png", others, path.posix)).toBe(
      `${folder}/img/logo.png`
    );
  });
});

describe("packSite, one page in a shared folder", () => {
  const onePage = (root: string, page = "index.html", others: string[] = []) =>
    packSite({
      siteDir: path.join(root, "bakery"),
      page: {
        file: path.join(root, "bakery", page),
        others,
        handedOverAt: Date.now() + 60_000,
        cwd: root,
      },
      messages: [],
      outDir: path.join(root, "out"),
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });

  it("sends the page and what it uses, nothing else in the folder", async () => {
    const root = tree({
      "index.html":
        '<title>Sweet Crumbs</title><link rel="stylesheet" href="css/site.css"><img src="img/cake.png"><img src="https://example.com/x.png">',
      "css/site.css":
        "body{background:url(../img/bg.png)} @import 'fonts.css';",
      "css/fonts.css": "x",
      "img/cake.png": "png",
      "img/bg.png": "png",
      "other-chat.html": "<h1>Not this</h1>",
      "notes.txt": "private",
    });
    const result = await onePage(root);
    expect(result).toMatchObject({
      state: "ready",
      name: "Sweet-Crumbs",
      files: 5,
    });
    if (result.state !== "ready") return;
    expect(path.basename(result.path)).toBe("Sweet-Crumbs.zip");
    expect(entries(fs.readFileSync(result.path)).sort()).toEqual(
      [
        "Sweet-Crumbs/index.html",
        "Sweet-Crumbs/css/site.css",
        "Sweet-Crumbs/css/fonts.css",
        "Sweet-Crumbs/img/cake.png",
        "Sweet-Crumbs/img/bg.png",
        SITE_ZIP_CONVERSATION,
      ].sort()
    );
  });

  it.each([
    ["a file outside the folder", '<img src="../secret.txt">'],
    ["a missing image", '<img src="img/missing.png">'],
    ["another page", '<a href="about.html">About</a>'],
    ["an absolute path", '<img src="/img/cake.png">'],
    ["a key file", '<script src=".env"></script>'],
  ])("refuses a page that uses %s", async (_name, html) => {
    const root = tree({
      "index.html": html,
      "img/cake.png": "png",
      "about.html": "x",
      ".env": "K=1",
    });
    fs.writeFileSync(path.join(root, "secret.txt"), "secret");
    expect(await onePage(root)).toMatchObject({ state: "too-broad" });
  });

  it("refuses a file from another chat's folder", async () => {
    const root = tree({
      "index.html": '<img src="cafe/logo.png">',
      "cafe/logo.png": "png",
    });
    expect(
      await onePage(root, "index.html", [path.join(root, "bakery", "cafe")])
    ).toMatchObject({ state: "too-broad" });
  });

  it("refuses a link that points out of the folder", async () => {
    const root = tree({ "index.html": '<img src="logo.png">' });
    fs.writeFileSync(path.join(root, "logo.png"), "png");
    fs.symlinkSync(
      path.join(root, "logo.png"),
      path.join(root, "bakery", "logo.png")
    );
    expect(await onePage(root)).toMatchObject({ state: "too-broad" });
  });
});

describe("review follow-ups", () => {
  it("never takes a name Windows reads as a key file or a device", () => {
    const folder = "C:\\site";
    for (const name of [
      ".env.",
      ".env ",
      "id_rsa.",
      "ENV~1",
      "con.png",
      "NUL",
      ".GIT/config",
      "Node_Modules/x.js",
      ".ENV",
    ])
      expect(referencedPath(folder, name, [], path.win32), name).toBeNull();
  });

  it("keeps a data: URL in a srcset whole", () => {
    expect(srcsetUrls("data:image/png;base64,AAAA 1x, img/b.png 2x")).toEqual([
      "data:image/png;base64,AAAA",
      "img/b.png",
    ]);
    expect(srcsetUrls("a.png 1x,b.png 2x")).toEqual(["a.png", "b.png"]);
  });

  it("reads xlink:href, image-set strings and a stylesheet without .css", () => {
    const page = htmlReferences(
      '<svg><use xlink:href="icons.svg#cake"/></svg><link rel="stylesheet" href="theme"><script>fetch("data/menu.json")</script>'
    );
    expect(page.refs).toEqual(
      expect.arrayContaining(["icons.svg#cake", "theme"])
    );
    expect(page.stylesheets).toEqual(["theme"]);
    expect(page.scripts.flatMap(scriptReferences)).toEqual(["data/menu.json"]);
    expect(
      cssReferences('a { background: image-set("a.png" 1x, "b.png" 2x) }')
    ).toEqual(["a.png", "b.png"]);
  });

  it("reads a numeric entity past Unicode as a browser does, not as a failure", () => {
    expect(htmlReferences('<img src="a&#x110000;.png">').refs).toEqual([
      "a\uFFFD.png",
    ]);
  });
});

describe("packSite, one page: what its scripts load", () => {
  const onePage = (root: string, others: string[] = []) =>
    packSite({
      siteDir: path.join(root, "bakery"),
      page: {
        file: path.join(root, "bakery", "index.html"),
        others,
        handedOverAt: Date.now() + 60_000,
        cwd: root,
      },
      messages: [],
      outDir: path.join(root, "out"),
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });

  it("sends the files its scripts load, and leaves a guess that is not there", async () => {
    const root = tree({
      "index.html":
        '<title>CON</title><link rel="stylesheet" href="theme"><script type="module" src="js/app.js"></script><script>const tip = "see notes.txt";</script>',
      theme: "body{background:url(img/bg.png)}",
      "img/bg.png": "png",
      "js/app.js":
        'import "./util.js"; fetch("data/menu.json"); const x = "img/none.png";',
      "js/util.js": "export {}",
      "data/menu.json": "[]",
      "notes.txt": "private",
    });
    const result = await onePage(root);
    expect(result).toMatchObject({ state: "ready", name: "site-CON" });
    if (result.state !== "ready") return;
    expect(entries(fs.readFileSync(result.path)).sort()).toEqual(
      [
        "site-CON/index.html",
        "site-CON/theme",
        "site-CON/img/bg.png",
        "site-CON/js/app.js",
        "site-CON/js/util.js",
        "site-CON/data/menu.json",
        SITE_ZIP_CONVERSATION,
      ].sort()
    );
  });

  it("refuses another chat's file reached through a linked folder", async () => {
    const root = tree({
      "index.html": '<img src="link/logo.png">',
      "cafe/logo.png": "png",
    });
    fs.symlinkSync(
      path.join(root, "bakery", "cafe"),
      path.join(root, "bakery", "link"),
      "junction"
    );
    expect(
      await onePage(root, [path.join(root, "bakery", "cafe")])
    ).toMatchObject({ state: "too-broad" });
  });
});

describe("packSite, one page changed since it was handed over", () => {
  it("refuses a page or file written after the chat handed it over", async () => {
    const root = tree({
      "index.html": '<img src="logo.png">',
      "logo.png": "png",
    });
    const options = (handedOverAt: number) => ({
      siteDir: path.join(root, "bakery"),
      page: {
        file: path.join(root, "bakery", "index.html"),
        others: [],
        handedOverAt,
        cwd: root,
      },
      messages: [],
      outDir: path.join(root, "out"),
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });
    expect((await packSite(options(Date.now()))).state).toBe("ready");
    const later = new Date(Date.now() + 10 * 60_000);
    fs.utimesSync(path.join(root, "bakery", "logo.png"), later, later);
    expect(await packSite(options(Date.now()))).toMatchObject({
      state: "too-broad",
    });
  });
});

describe("servedPage", () => {
  it("reads the page a preview link opens in the served folder", () => {
    const dir = "/home/me/.abacusai-bot/session-home";
    expect(servedPage("http://127.0.0.1:45653", dir, path.posix)).toBe(
      `${dir}/index.html`
    );
    expect(servedPage("http://127.0.0.1:45653/menu/", dir, path.posix)).toBe(
      `${dir}/menu/index.html`
    );
    expect(
      servedPage(
        "http://localhost:8080/My%20Page.html?x=1#top",
        dir,
        path.posix
      )
    ).toBe(`${dir}/My Page.html`);
    expect(servedPage("http://127.0.0.1:1/app.js", dir, path.posix)).toBeNull();
    // The URL parser folds an encoded ".." at the root, as the server does.
    expect(
      servedPage("http://127.0.0.1:1/%2e%2e/x.html", dir, path.posix)
    ).toBe(`${dir}/x.html`);
    expect(
      servedPage("http://127.0.0.1:1/..%2Fx.html", dir, path.posix)
    ).toBeNull();
    expect(servedPage("not a url", dir, path.posix)).toBeNull();
  });

  it("places it under a Windows folder", () => {
    expect(
      servedPage(
        "http://127.0.0.1:1/",
        "C:\\Users\\me\\session-home",
        path.win32
      )
    ).toBe("C:\\Users\\me\\session-home\\index.html");
  });
});

describe("one page: why it was refused, and the chat's own files", () => {
  const writeCall = (file: string) => ({
    id: file,
    role: "assistant",
    parts: [
      {
        type: "tool-call",
        id: file,
        name: "write",
        arguments: JSON.stringify({ path: file, content: "" }),
      },
    ],
  });
  const onePage = (root: string, messages: unknown[] = []) =>
    packSite({
      siteDir: path.join(root, "bakery"),
      page: {
        file: path.join(root, "bakery", "index.html"),
        others: [],
        handedOverAt: Date.now() + 60_000,
        cwd: path.join(root, "bakery"),
      },
      messages: messages as never,
      outDir: path.join(root, "out"),
      signal: new AbortController().signal,
      onProgress: () => undefined,
    });

  it("leaves out a write that failed or was refused", () => {
    const messages = [
      {
        id: "1",
        role: "assistant",
        parts: [
          {
            type: "tool-call",
            id: "c1",
            name: "write",
            arguments: JSON.stringify({ path: "a.css" }),
            state: "error",
          },
          {
            type: "tool-call",
            id: "c2",
            name: "write",
            arguments: JSON.stringify({ path: "b.css" }),
            approval: { id: "x", needsApproval: true, approved: false },
          },
          {
            type: "tool-call",
            id: "c3",
            name: "edit",
            arguments: JSON.stringify({ path: "c.css" }),
          },
          {
            type: "tool-result",
            id: "c3#result",
            toolCallId: "c3",
            error: "no such file",
          },
          {
            type: "tool-call",
            id: "c4",
            name: "write",
            arguments: JSON.stringify({ path: "d.css" }),
            state: "complete",
          },
        ],
      },
    ];
    expect(chatWrites(messages as never, "/work", path.posix)).toEqual([
      "/work/d.css",
    ]);
  });

  it("leaves out one of the chat's own files over the limits, not the whole zip", async () => {
    const root = tree({ "index.html": "<h1>Hi</h1>", "data/big.bin": "" });
    fs.writeFileSync(
      path.join(root, "bakery", "data", "big.bin"),
      Buffer.alloc(26 * 1024 * 1024)
    );
    const result = await onePage(root, [writeCall("data/big.bin")]);
    expect(result).toMatchObject({ state: "ready", files: 1 });
  });

  it("reads the files a chat wrote with its file tools, from its folder when relative", () => {
    const messages = [
      writeCall("css/a.css"),
      writeCall("/abs/b.js"),
      {
        id: "x",
        role: "assistant",
        parts: [{ type: "tool-call", id: "y", name: "bash", arguments: "{}" }],
      },
    ];
    expect(chatWrites(messages as never, "/work", path.posix)).toEqual([
      "/work/css/a.css",
      "/abs/b.js",
    ]);
  });

  it("leaves out another page the chat wrote beside the site when the site does not link to it", async () => {
    const root = tree({
      "index.html":
        '<title>Kalem Kutusu Kırtasiye</title><img src="img/logo.svg">',
      "img/logo.svg": "<svg/>",
      "stok.html": "<h1>Stock</h1>",
      "img/extra.png": "png",
    });
    const result = await onePage(root, [
      writeCall("index.html"),
      writeCall("img/logo.svg"),
      writeCall("stok.html"),
      writeCall("img/extra.png"),
    ]);
    if (result.state !== "ready") throw new Error(JSON.stringify(result));
    expect(path.basename(result.path)).toBe("Kalem-Kutusu-Kirtasiye.zip");
    expect(entries(fs.readFileSync(result.path)).sort()).toEqual(
      [
        "Kalem-Kutusu-Kirtasiye/index.html",
        "Kalem-Kutusu-Kirtasiye/img/logo.svg",
        "Kalem-Kutusu-Kirtasiye/img/extra.png",
        SITE_ZIP_CONVERSATION,
      ].sort()
    );
  });

  it("follows the links of the chat's other pages the site links to, and pages a script opens", async () => {
    const root = tree({
      "index.html":
        '<a href="about.html">About</a><script>location.href = "menu.html"</script>',
      "about.html": '<a href="team/contact.html">Contact</a>',
      "team/contact.html": '<img src="../img/map.png">',
      "img/map.png": "png",
      "menu.html": "<h1>Menu</h1>",
    });
    const result = await onePage(root, [
      writeCall("index.html"),
      writeCall("about.html"),
      writeCall("team/contact.html"),
      writeCall("menu.html"),
    ]);
    if (result.state !== "ready") throw new Error(JSON.stringify(result));
    expect(entries(fs.readFileSync(result.path)).sort()).toEqual(
      [
        "site/index.html",
        "site/about.html",
        "site/team/contact.html",
        "site/img/map.png",
        "site/menu.html",
        SITE_ZIP_CONVERSATION,
      ].sort()
    );
  });

  it("leaves out what a linked page's stylesheet misses, not refusing the site", async () => {
    const root = tree({
      "index.html": '<a href="about.html">About</a>',
      "about.html": '<link rel="stylesheet" href="about.css">',
      "about.css":
        "body { background: url(../shared/bg.png) } @font-face { src: url(fonts/gone.woff2) } h1 { background: url(img/ok.png) }",
      "img/ok.png": "png",
    });
    const result = await onePage(root, [
      writeCall("index.html"),
      writeCall("about.html"),
      writeCall("about.css"),
    ]);
    if (result.state !== "ready") throw new Error(JSON.stringify(result));
    expect(entries(fs.readFileSync(result.path)).sort()).toEqual(
      [
        "site/index.html",
        "site/about.html",
        "site/about.css",
        "site/img/ok.png",
        SITE_ZIP_CONVERSATION,
      ].sort()
    );
    // The same sheet imported by the page's own is the page's: still refused.
    const shared = tree({
      "index.html":
        '<a href="about.html">About</a><link rel="stylesheet" href="main.css">',
      "about.html": '<link rel="stylesheet" href="about.css">',
      "about.css": "body { background: url(../shared/bg.png) }",
      "main.css": '@import "about.css";',
    });
    expect(
      await onePage(shared, [
        writeCall("index.html"),
        writeCall("about.html"),
        writeCall("about.css"),
        writeCall("main.css"),
      ])
    ).toEqual({
      state: "too-broad",
      problem: { kind: "outside", file: "../shared/bg.png" },
    });
  });

  it("names the zip in plain letters, whatever the title's alphabet", async () => {
    for (const [title, name] of [
      ["Panadería Ñandú", "Panaderia-Nandu"],
      ["Çiçekçi Şükrü ığdır", "Cicekci-Sukru-igdir"],
      ["Straße Øre Łódź", "Strasse-Ore-Lodz"],
      ["मेरी दुकान", "site"],
    ]) {
      const root = tree({ "index.html": `<title>${title}</title>` });
      const result = await onePage(root);
      expect(result, title).toMatchObject({ state: "ready", name });
    }
  });

  it("names the file and what is wrong with it", async () => {
    const cases: [string, string, string][] = [
      ['<img src="img/gone.png">', "missing", "img/gone.png"],
      ['<img src="../secret.txt">', "outside", "../secret.txt"],
      ['<script src=".env"></script>', "not-sent", ".env"],
      ['<a href="about.html">About</a>', "not-sent", "about.html"],
    ];
    for (const [html, kind, file] of cases) {
      const root = tree({
        "index.html": html,
        ".env": "K=1",
        "about.html": "x",
      });
      expect(await onePage(root), html).toEqual({
        state: "too-broad",
        problem: { kind, file },
      });
    }
  });

  it("adds what the chat wrote beside the page that its references missed, never another chat's", async () => {
    const root = tree({
      "index.html":
        '<a href="about.html">About</a><script src="app.js"></script>',
      "about.html": "<h1>About</h1>",
      "app.js": "const page = 'menu';",
      "data/menu-items.txt": "bread",
      "other-chat.txt": "not ours",
    });
    const result = await onePage(root, [
      writeCall(path.join(root, "bakery", "index.html")),
      writeCall("about.html"),
      writeCall("app.js"),
      writeCall("data/menu-items.txt"),
      writeCall(path.join(root, "elsewhere.txt")),
    ]);
    if (result.state !== "ready") throw new Error(JSON.stringify(result));
    expect(entries(fs.readFileSync(result.path)).sort()).toEqual(
      [
        "site/index.html",
        "site/about.html",
        "site/app.js",
        "site/data/menu-items.txt",
        SITE_ZIP_CONVERSATION,
      ].sort()
    );
  });
});

describe("walkPage for an installed app (not strict)", () => {
  const walk = (root: string) =>
    walkPage(
      path.join(root, "bakery", "index.html"),
      [],
      [],
      Infinity,
      new AbortController().signal,
      () => undefined,
      false
    );

  it("takes the page's files, leaves out the rest of the folder and what is missing or never sent", async () => {
    const root = tree({
      "index.html":
        '<link href="style.css" rel="stylesheet"><img src="logo.png"><img src="gone.png"><a href="other.html">x</a><img src=".env">',
      "style.css": "body { background: url(bg.jpg) }",
      "logo.png": "png",
      "bg.jpg": "jpg",
      "other.html": "<p>another page of the site</p>",
      ".env": "KEY=1",
      "notes.txt": "private",
    });
    const walked = await walk(root);
    expect(
      "walked" in walked && walked.walked.files.map((f) => f.relative).sort()
    ).toEqual(["bg.jpg", "index.html", "logo.png", "other.html", "style.css"]);
  });

  it("brings the site's other pages, through every page they link, with what each uses", async () => {
    const root = tree({
      "index.html":
        '<link href="estilos.css" rel="stylesheet"><a href="precios.html">Precios</a><a href="contacto.html#mapa">Contacto</a><a href="https://example.com/x.html">fuera</a>',
      "estilos.css": "body { color: green }",
      "precios.html":
        '<link href="estilos.css" rel="stylesheet"><script src="precios.js"></script><a href="galeria/index.html">Galería</a><a href="index.html">Inicio</a>',
      "precios.js": 'fetch("ramos.json")',
      "ramos.json": "[]",
      "contacto.html": '<img src="mapa.svg"><a href="borrador.html">x</a>',
      "mapa.svg": "<svg/>",
      "galeria/index.html":
        '<img src="ramo1.svg"><a href="../index.html">Inicio</a>',
      "galeria/ramo1.svg": "<svg/>",
      "suelto.html": "<p>linked from nowhere</p>",
      "notas.txt": "private",
    });
    const walked = await walk(root);
    expect(
      "walked" in walked && walked.walked.files.map((f) => f.relative).sort()
    ).toEqual(
      [
        "index.html",
        "estilos.css",
        "precios.html",
        "precios.js",
        "ramos.json",
        "contacto.html",
        "mapa.svg",
        "galeria/index.html",
        "galeria/ramo1.svg",
      ].sort()
    );
  });

  it("marks what came through another page, opens a folder link's index, and leaves a linked page's oversized file out instead of failing", async () => {
    const root = tree({
      "index.html":
        '<link href="a.css" rel="stylesheet"><a href="blog/">Blog</a><a href="big.html">Big</a>',
      "a.css": "p{}",
      "blog/index.html": '<img src="foto.png">',
      "blog/foto.png": "png",
      "big.html": '<img src="huge.bin">',
    });
    fs.writeFileSync(
      path.join(root, "bakery", "huge.bin"),
      Buffer.alloc(SITE_ZIP_LIMITS.fileBytes + 1)
    );
    const walked = await walk(root);
    if (!("walked" in walked)) throw new Error(JSON.stringify(walked));
    const marks = Object.fromEntries(
      walked.walked.files.map((f) => [f.relative, f.viaPage === true])
    );
    expect(marks).toEqual({
      "index.html": false,
      "a.css": false,
      "blog/index.html": true,
      "blog/foto.png": true,
      "big.html": true,
    });
  });

  it("reads '/x' as the app serves it (the page's folder) and skips links that only lead somewhere", async () => {
    const root = tree({
      "index.html": [
        '<link rel="icon" href="/favicon.ico">',
        '<link rel="stylesheet" href="/game.css">',
        '<script src="/game.js"></script>',
        '<a href="/">Home</a><a href="/scores.html">x</a>',
        '<a href="../index.html">Back</a><a href="../../menu.html">Menu</a>',
        '<link rel="canonical" href="../site/index.html">',
      ].join(""),
      "game.css": "body { background: url(/bg.png) }",
      "bg.png": "png",
      "game.js": "1",
    });
    const walked = await walk(root);
    expect(
      "walked" in walked && walked.walked.files.map((f) => f.relative).sort()
    ).toEqual(["bg.png", "game.css", "game.js", "index.html"]);
  });

  it("still stops at what the page shows from outside its folder", async () => {
    for (const html of [
      // The same address as an icon or a link and as a picture: a picture.
      '<link rel="icon" href="../logo.png"><img src="../logo.png">',
      '<a href="../pic.jpg"><img src="../pic.jpg"></a>',
      '<img src="../logo.png">',
      '<script src="../../lib.js"></script>',
      '<link rel="stylesheet" href="../theme.css">',
      '<link rel="preload" as="font" href="../font.woff2">',
    ]) {
      const root = tree({ "index.html": html });
      expect(await walk(root)).toMatchObject({ problem: { kind: "outside" } });
    }
  });

  it("stops at a file outside the page's folder", async () => {
    const root = tree({ "index.html": '<img src="../secret.png">' });
    fs.writeFileSync(path.join(root, "secret.png"), "png");
    expect(await walk(root)).toMatchObject({ problem: { kind: "outside" } });
  });
});
