/**
 * The page check itself, run in a real Electron on real files: what it says
 * about a page with a broken picture, faint or tiny text, template text left
 * in, a list that loses its entries on reload, and a dead button beside an
 * offline analytics script; and that a clean page gets nothing. jsdom has no
 * layout, network or reload, which is all of this.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { harnessAvailability } from "../../browser/browser-snapshot-harness";

type Found = Record<
  string,
  {
    problems: Array<{ kind: string; text: string }>;
    unchecked?: string;
  } | null
>;

const availability = harnessAvailability();
// A 1x1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64"
);
const page = (body: string, head = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>t</title><style>body{font:16px/1.5 sans-serif;margin:0;padding:16px;color:#1a1a1a;background:#fff}</style>${head}</head><body>${body}</body></html>`;

/** Files beside a page's index.html, by page name. */
const BESIDE: Record<string, Record<string, string>> = {
  // npm installed a library beside a plain page: still looked at.
  npmPlain: {
    "package.json": '{"dependencies":{"lodash":"^4.17.21"}}',
  },
  // A Vite project's source page: not what runs, and said to be unchecked.
  viteProject: {
    "package.json":
      '{"scripts":{"dev":"vite"},"devDependencies":{"vite":"^5.4.0"}}',
  },
  // An own sheet that @imports a missing one: on a file page its rules must
  // be readable for the import to count (E: that differs by platform).
  sheetImport: {
    "main.css":
      '@import "page-check-missing-theme2.css";\nbody{font:16px sans-serif}\n',
  },
};

const PAGES: Record<string, string> = {
  // A bakery's sticky header the page scrolls under (smooth scrolling on),
  // and an order bar fixed at the bottom over the text there: covered, not
  // text over text.
  stickyBars: page(
    `<header style="position:sticky;top:0;background:#fff;padding:12px 0;border-bottom:1px solid #ddd"><b>Rosa Bakery</b> <a href="#menu">Menu</a> <a href="#visit">Visit us</a></header>${Array.from({ length: 40 }, (_, i) => `<p id="${i === 20 ? "menu" : i === 35 ? "visit" : "p" + i}">Our sourdough number ${i + 1} rises slowly overnight and bakes at dawn.</p>`).join("")}<div style="position:fixed;left:0;right:0;bottom:0;background:#7a3e1d;color:#fff;padding:14px 16px">Order fresh bread for tomorrow</div>`,
    "<style>html{scroll-behavior:smooth}</style>"
  ),
  // A badge laid over a heading's words: still named.
  badgeOver: page(
    `<div style="position:relative"><h2 style="margin:0">Seasonal cakes</h2><span style="position:absolute;left:30px;top:4px;font-size:18px">New this week</span></div><p>Order by Friday.</p>`
  ),
  clean: page(
    `<h1>Rosa Bakery</h1><p>Fresh bread every morning from seven.</p><img src="ok.png" alt="Loaf" width="40" height="40"><button id="b">Order</button><script>document.getElementById("b").onclick=()=>{document.body.append("Ordered")}</script>`
  ),
  analytics: page(
    `<button id="go">Order</button><button>Export</button><script>document.getElementById("go").onclick=()=>{document.body.append("Ordered")}</script>`,
    `<script src="https://analytics.invalid/tag.js"></script>`
  ),
  needsLibrary: page(
    `<button id="go">Draw</button><script>Chart.init();document.getElementById("go").onclick=()=>{}</script>`,
    `<script src="https://cdn.invalid/chart.js"></script>`
  ),
  pictures: page(
    `<img src="ok.png" alt="Logo" width="40" height="40"><img src="missing.png" alt="Shop front" width="80" height="60"><div class="hero" style="background:url(gone.jpg);width:120px;height:60px">Hero</div><img src="fotos josé/foto niño.png" alt="Equipo" width="40" height="40">`
  ),
  faint: page(
    `<p style="color:#bbbbbb">Opening hours are nine to five</p><p>Plain readable text here</p><div style="background:url(ok.png);padding:20px"><p style="color:#fff">Over a photo</p></div><p style="font-size:10px">Terms apply to all orders</p>`
  ),
  template: page(
    `<p>Lorem ipsum dolor sit amet, consectetur.</p><p>TODO: add photos of the shop</p><p>Dear {{name}},</p><label>Company name <input></label>`
  ),
  fadeIn: page(
    `<div style="height:1200px">Top of the page, plain to read</div><p class="reveal">Revealed as it scrolls into view, dark when settled</p><p class="reveal slow">A slower reveal, also dark when settled</p><script>const io=new IntersectionObserver((es)=>{for(const e of es)if(e.isIntersecting)e.target.classList.add("in")});document.querySelectorAll(".reveal").forEach((el)=>io.observe(el))</script>`,
    `<style>.reveal{opacity:.4;color:#1a1a1a;transition:opacity 1.2s}.reveal.slow{transition-duration:3s}.reveal.in{opacity:1}</style>`
  ),
  cjkTiny: page(
    `<p style="font-size:10px">本店のパンは毎朝七時に焼き上がります</p>`
  ),
  generator: page(
    `<input id="t" placeholder="Your business"><button id="g">Create</button><p id="out"></p><script>document.getElementById("g").onclick=()=>{document.getElementById("out").textContent="Slogan: "+document.getElementById("t").value+", baked with love"}</script>`
  ),
  thanks: page(
    `<form id="f"><input name="n" placeholder="Name"><textarea name="m"></textarea><button>Submit</button></form><p id="ok"></p><script>document.getElementById("f").onsubmit=(e)=>{e.preventDefault();document.getElementById("ok").textContent="Thanks, "+e.target.n.value+"!"}</script>`
  ),
  signIn: page(
    `<form id="f"><input name="u" placeholder="User"><input type="password" name="p"><button>Log in</button></form><p id="hi"></p><script>const items=[];document.getElementById("f").onsubmit=(e)=>{e.preventDefault();items.push(e.target.u.value);document.getElementById("hi").textContent=items.join(", ")}</script>`
  ),
  thanksCounted: page(
    `<form id="f"><input name="n" placeholder="Name"><button>Send</button></form><p id="ok"></p><script>document.getElementById("f").onsubmit=(e)=>{e.preventDefault();localStorage.setItem("sent",String(Number(localStorage.getItem("sent")||0)+1));document.getElementById("ok").textContent="Thanks, "+e.target.n.value+"!"}</script>`
  ),
  syntaxShown: page(
    `<h1>Mail merge</h1><p>Write your letter with fields like this:</p><pre>Dear {{name}},</pre>`
  ),
  darkBroken: page(
    `<div class="card"><p>Opening hours are nine to five</p></div>`,
    `<style>.card{background:#fff;color:#1a1a1a;padding:16px}@media (prefers-color-scheme: dark){body{background:#111;color:#eee}.card{background:#1c1c1c}}</style>`
  ),
  darkFine: page(
    `<div class="card"><p>Opening hours are nine to five</p></div>`,
    `<style>.card{background:#fff;color:#1a1a1a;padding:16px}@media (prefers-color-scheme: dark){body{background:#111;color:#eee}.card{background:#1c1c1c;color:#eee}}</style>`
  ),
  // A small canvas game: its button works only while frames come at a real
  // rate (15 in the last half second), and the frame test below loads it.
  smoothLoop: page(
    `<canvas width="300" height="200"></canvas><button id="b">Jump</button><p id="o"></p><script>const c=document.querySelector("canvas"),g=c.getContext("2d");const seen=[];let x=0;(function loop(){x=(x+2)%280;g.fillStyle="#123";g.fillRect(0,0,300,200);g.fillStyle="#fc3";g.fillRect(x,90,20,20);g.fillStyle="#fff";g.font="16px sans-serif";g.fillText("Score: 0",10,20);seen.push(performance.now());if(seen.length>120)seen.shift();requestAnimationFrame(loop)})();document.getElementById("b").onclick=()=>{const now=performance.now();if(seen.filter((t)=>now-t<500).length>=15)document.getElementById("o").textContent="Jumped"}</script>`,
    `<style>body{margin:0;background:#000;color:#fff}button{color:#000}</style>`
  ),
  // A server app's page opened as a file: its own files are named from the
  // top, so nothing loads and its button does nothing.
  fromTop: page(
    `<h1>Campus network</h1><p>Find classmates who share your interests.</p><button id="go">Sign in</button>`,
    `<link rel="stylesheet" href="/page-check-missing-9f3.css"><script src="/page-check-missing-9f3.js"></script>`
  ),
  // Optional loads the page handles (E's lazy-optional): not missing, and
  // they do not excuse its dead button.
  handledOptional: page(
    `<h1>Notes</h1><p>Write down what you need to remember today.</p><button>Save</button><script>const s=document.createElement("script");s.src="config.local.js";s.onerror=()=>{};document.head.append(s);import("./plugins/extra.js").catch(()=>{})</script>`
  ),
  // A missing sheet for print only says nothing of the screen.
  printSheet: page(
    `<h1>Opening hours</h1><p>We are open every day from nine until six.</p>`,
    `<link rel="stylesheet" href="print.css" media="print">`
  ),
  // Relative paths sent to the top by a <base href="/">.
  baseTop: page(
    `<h1>Campus network</h1><p>Find classmates who share your interests.</p><button id="go">Sign in</button>`,
    `<base href="/"><link rel="stylesheet" href="page-check-missing-9f3.css"><script src="page-check-missing-9f3.js"></script>`
  ),
  // Needed with no <script> or <link> of their own: a module's
  // static import, a sheet's @import, a sheet for phones only.
  moduleImport: page(
    `<h1>Notes</h1><p>Write down what you need to remember today.</p><button id="s">Save</button><script type="module">import "./page-check-missing-utils.js"; document.getElementById("s").onclick = () => {};</script>`
  ),
  cssImport: page(
    `<h1>Opening hours</h1><p>We are open every day from nine until six.</p>`,
    `<style>@import "page-check-missing-theme.css";</style>`
  ),
  sheetImport: page(
    `<h1>Opening hours</h1><p>We are open every day from nine until six.</p>`,
    `<link rel="stylesheet" href="main.css">`
  ),
  phoneSheet: page(
    `<h1>Opening hours</h1><p>We are open every day from nine until six.</p>`,
    `<link rel="stylesheet" href="page-check-missing-phone.css" media="(max-width: 600px)">`
  ),
  // An Export button that saves a file, as a log or a sheet does.
  exports: page(
    `<h1>Site logs</h1><p>Export your logs to a spreadsheet file.</p><button id="x">Export to Excel</button><script>document.getElementById("x").onclick=()=>{const b=new Blob(["a,b\\n1,2\\n"],{type:"text/csv"});const a=document.createElement("a");a.href=URL.createObjectURL(b);a.download="site-work-logs.csv";document.body.append(a);a.click();a.remove()}</script>`
  ),
  forgetsSpanish: page(
    `<input id="t" placeholder="Tarea"><button id="a">Agregar</button><ul id="l"></ul><script>document.getElementById("a").onclick=()=>{const li=document.createElement("li");li.textContent=document.getElementById("t").value;document.getElementById("l").append(li)}</script>`
  ),
  viteProject: page(
    '<div id="root"></div><script type="module" src="/src/main.tsx"></script>'
  ),
  forgets: page(
    `<input id="t" placeholder="Task"><button id="a">Add</button><ul id="l"></ul><script>document.getElementById("a").onclick=()=>{const li=document.createElement("li");li.textContent=document.getElementById("t").value;document.getElementById("l").append(li)}</script>`
  ),
  npmPlain: page(
    `<input id="t" placeholder="Task"><button id="a">Add</button><ul id="l"></ul><script>document.getElementById("a").onclick=()=>{const li=document.createElement("li");li.textContent=document.getElementById("t").value;document.getElementById("l").append(li)}</script>`
  ),
  // Files beside its folder: a sibling's picture, a sheet through a link
  // (a junction on Windows) to another folder. Neither is read.
  outOfFolder: page(
    `<h1>Opening hours</h1><p>We are open every day from nine until six.</p><img src="../outside/badge.png" alt="Badge" width="40" height="40">`,
    `<link rel="stylesheet" href="linked/theme.css">`
  ),
  keeps: page(
    `<input id="t" placeholder="Task"><button id="a">Add</button><ul id="l"></ul><script>const items=JSON.parse(localStorage.getItem("items")||"[]");const draw=()=>{document.getElementById("l").innerHTML="";for(const i of items){const li=document.createElement("li");li.textContent=i;document.getElementById("l").append(li)}};draw();document.getElementById("a").onclick=()=>{items.push(document.getElementById("t").value);localStorage.setItem("items",JSON.stringify(items));draw()}</script>`
  ),
};

let dir = "";
let found: Found = {};
let frames = 0;
let saved: string[] = [];
let hits = { counter: [] as string[], own: [] as string[], refused: false };

beforeAll(async () => {
  if (!availability.usable) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-check-electron-"));
  const { build } = await import("esbuild");
  const bundle = path.join(dir, "page-check.cjs");
  await build({
    stdin: {
      contents:
        'export * from "./page-check"; export { pageProofView } from "../../browser/page-proof-view"; export { checkServedPageIn } from "../../browser/page-errors"; export { serveDirectory } from "../../agent-tools/static-server";',
      resolveDir: import.meta.dirname,
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    outfile: bundle,
    logLevel: "silent",
  });
  // The folder beside the pages: a picture and a sheet the check must not read.
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "badge.png"), PNG);
  fs.writeFileSync(path.join(outside, "theme.css"), "body{color:#123}");
  const files: Record<string, string> = {};
  for (const [name, html] of Object.entries(PAGES)) {
    const site = path.join(dir, name);
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "ok.png"), PNG);
    fs.writeFileSync(path.join(site, "index.html"), html);
    for (const [file, text] of Object.entries(BESIDE[name] ?? {}))
      fs.writeFileSync(path.join(site, file), text);
    files[name] = path.join(site, "index.html");
  }
  fs.symlinkSync(outside, path.join(dir, "outOfFolder", "linked"), "junction");
  if (process.platform !== "win32") {
    // The server must use the requested extensions for both aliases. The
    // module emits a known finding only if Chromium also applied the sheet.
    const aliases = path.join(dir, "aliases");
    fs.mkdirSync(aliases);
    fs.writeFileSync(
      path.join(aliases, "index.html"),
      page(
        "<h1>Opening hours</h1>",
        '<link rel="stylesheet" href="theme.css"><script type="module" src="app.js"></script>'
      )
    );
    fs.writeFileSync(path.join(aliases, "sheet"), "body{--alias-test:ready}");
    fs.writeFileSync(
      path.join(aliases, "module"),
      'if (getComputedStyle(document.body).getPropertyValue("--alias-test").trim() === "ready") throw new Error("alias module saw stylesheet");'
    );
    fs.symlinkSync("sheet", path.join(aliases, "theme.css"));
    fs.symlinkSync("module", path.join(aliases, "app.js"));
    // A neighboring build manifest must never classify this plain page.
    fs.symlinkSync(
      "../viteProject/package.json",
      path.join(aliases, "package.json")
    );
  }
  const input = path.join(dir, "input.json");
  fs.writeFileSync(input, JSON.stringify({ bundle, files }));
  const entry = path.join(dir, "entry.cjs");
  fs.writeFileSync(
    entry,
    `const { app } = require("electron");
const fs = require("fs");
const input = process.argv[process.argv.length - 1];
const { bundle, files } = JSON.parse(fs.readFileSync(input, "utf8"));
app.setPath("userData", require("path").join(require("path").dirname(input), "profile"));
app.setPath("downloads", require("path").join(require("path").dirname(input), "downloads"));
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  const { checkPageLook, checkWindow } = require(bundle);
  const win = checkWindow(require("electron").session.fromPartition("frames"));
  await win.loadFile(files.smoothLoop);
  await new Promise((r) => setTimeout(r, 1500));
  const frames = await win.webContents.executeJavaScript("new Promise((r)=>{let n=0;const t=performance.now();const f=()=>{n++;performance.now()-t<1000?requestAnimationFrame(f):r(n)};requestAnimationFrame(f)})");
  fs.writeFileSync(input + ".frames", String(frames));
  win.destroy();
  // The first load of a served page, held as the proof holds it: an inert
  // counter on another port must hear nothing, its own server a read.
  const http = require("http");
  const hits = { counter: [], own: [] };
  const counter = http.createServer((q, r) => { hits.counter.push(q.method + " " + q.url); r.end("x"); });
  await new Promise((r) => counter.listen(0, "127.0.0.1", r));
  const c = "http://127.0.0.1:" + counter.address().port;
  const own = http.createServer((q, r) => {
    hits.own.push(q.method + " " + q.url);
    if (q.url === "/file.bin") { r.setHeader("Content-Disposition", "attachment; filename=probe.bin"); r.end("x"); return; }
    r.setHeader("Content-Type", "text/html");
    // Its own server, so let through: a download and two permission asks, which the session denies.
    r.end(q.url === "/" ? '<img src="' + c + '/pixel.gif"><a id="d" href="/file.bin" download>d</a><script>fetch("/data.json");fetch("' + c + '/hook",{method:"POST",mode:"no-cors"}).catch(()=>{});navigator.sendBeacon("' + c + '/beacon","x");document.getElementById("d").click();navigator.mediaDevices.getUserMedia({audio:true}).then(()=>fetch("/mic-granted"),()=>fetch("/mic-denied"));Notification.requestPermission().then((p)=>fetch("/notify-"+p));</script>' : "{}");
  });
  await new Promise((r) => own.listen(0, "127.0.0.1", r));
  const pageUrl = "http://127.0.0.1:" + own.address().port + "/";
  const { holdToPage } = require(bundle);
  const { pageProofView, checkServedPageIn, serveDirectory } = require(bundle);
  const held = pageProofView();
  const refused = holdToPage(held.webContents.session, pageUrl);
  await checkServedPageIn(held.webContents, pageUrl, AbortSignal.timeout(10000));
  await new Promise((r) => setTimeout(r, 1500));
  held.webContents.close();
  hits.refused = refused();
  fs.writeFileSync(input + ".hits", JSON.stringify(hits));
  const out = {};
  for (const [name, file] of Object.entries(files))
    out[name] = await checkPageLook(file, null, undefined, "");
  const root = require("path").dirname(input);
  out.shared = await checkPageLook(files.outOfFolder, null, undefined, "", {root});
  const served = await serveDirectory(root);
  out.served = await checkPageLook(files.outOfFolder, served.url + "/outOfFolder/");
  if (process.platform !== "win32")
    out.aliases = await checkPageLook(require("path").join(root, "aliases", "index.html"), served.url + "/aliases/");
  out.failed = await checkPageLook(files.clean, served.url + "/no-page.html");
  fs.writeFileSync(input + ".out.json", JSON.stringify(out));
  app.exit(0);
});
`
  );
  const electron = createRequire(import.meta.url)("electron") as string;
  const args = [
    entry,
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    input,
  ];
  const command = availability.wrapper?.command ?? electron;
  execFileSync(
    command,
    availability.wrapper != null
      ? [...availability.wrapper.args, electron, ...args]
      : args,
    { timeout: 240_000, killSignal: "SIGKILL", stdio: "ignore" }
  );
  found = JSON.parse(fs.readFileSync(`${input}.out.json`, "utf8")) as Found;
  frames = Number(fs.readFileSync(`${input}.frames`, "utf8"));
  hits = JSON.parse(fs.readFileSync(`${input}.hits`, "utf8")) as typeof hits;
  const downloads = path.join(dir, "downloads");
  saved = fs.existsSync(downloads) ? fs.readdirSync(downloads) : [];
}, 300_000);

afterAll(() => {
  if (dir !== "") fs.rmSync(dir, { recursive: true, force: true });
});

const kinds = (name: string) =>
  found[name]?.problems.map((p) => p.kind) ?? null;
const said = (name: string, kind: string) =>
  found[name]?.problems.find((p) => p.kind === kind)?.text ?? "";

describe.skipIf(!availability.usable)(
  "the page check, in a real window",
  () => {
    it("takes a sticky header and a fixed bar over the page's text as covering it", () => {
      expect(
        kinds("stickyBars")?.filter((k) => k.startsWith("overlap"))
      ).toEqual([]);
    });

    it("still names words drawn over other words", () => {
      expect(kinds("badgeOver")?.some((k) => k.startsWith("overlap@"))).toBe(
        true
      );
    });

    it("says nothing about a clean page", () => {
      expect(kinds("clean")).toEqual([]);
    });

    it("looks at a plain page beside a package.json, and says a build tool's page was not checked", () => {
      expect(kinds("npmPlain")).toEqual(["lost"]);
      expect(found.npmPlain?.unchecked).toBeUndefined();
      expect(kinds("viteProject")).toEqual([]);
      expect(found.viteProject?.unchecked).toContain("build tool");
    });

    it("still names a dead button beside an analytics script that did not load", () => {
      expect(kinds("analytics")).toEqual(["dead"]);
      expect(said("analytics", "dead")).toContain('"Export"');
    });

    it("holds back what a library the page's code needed explains", () => {
      expect(kinds("needsLibrary")).toEqual([]);
    });

    it("names the page's own pictures that do not show, and only those", () => {
      expect(kinds("pictures")).toEqual(["picture"]);
      expect(said("pictures", "picture")).toContain('"Shop front"');
      expect(said("pictures", "picture")).toContain("gone.jpg");
      expect(said("pictures", "picture")).not.toContain('"Logo"');
      expect(said("pictures", "picture")).toContain("foto niño.png");
    });

    it("names faint text and tiny text, not text over a photo", () => {
      expect(kinds("faint")?.sort()).toEqual(["contrast", "tiny"]);
      expect(said("faint", "contrast")).toContain("Opening hours");
      expect(said("faint", "contrast")).not.toContain("Over a photo");
      expect(said("faint", "contrast")).not.toContain("Plain readable");
      expect(said("faint", "tiny")).toContain("Terms apply");
    });

    it("names template text left in, not a form's own labels", () => {
      expect(kinds("template")).toEqual(["placeholder"]);
      expect(said("template", "placeholder")).toContain("lorem ipsum");
      expect(said("template", "placeholder")).toContain("TODO");
      expect(said("template", "placeholder")).toContain("{{");
      expect(said("template", "placeholder")).not.toContain("Company");
    });

    it("reads text once its reveal animation has ended, not half faded", () => {
      expect(kinds("fadeIn")).toEqual([]);
    });

    it("knows reading text in a script written without spaces", () => {
      expect(kinds("cjkTiny")).toEqual(["tiny"]);
    });

    it("says nothing of a page that only echoes what was typed, or a sign-in", () => {
      expect(kinds("generator")).toEqual([]);
      expect(kinds("thanks")).toEqual([]);
      expect(kinds("signIn")).toEqual([]);
      expect(kinds("thanksCounted")).toEqual([]);
    });

    it("runs a page's animation frames at a real rate, so a game loop works", () => {
      expect(kinds("smoothLoop")).toEqual([]);
      // A game drawing a canvas still gets full frames in the check window
      // (a plain hidden window gets about 2 a second).
      expect(frames).toBeGreaterThanOrEqual(30);
    });

    it("does not prescribe edits for dependencies outside the preview root", () => {
      for (const name of ["fromTop", "baseTop", "outOfFolder"]) {
        expect(found[name]?.unchecked).toContain("outside");
        expect(kinds(name)).toEqual([]);
      }
    });

    it("accepts shared assets under the authorized root in either mode", () => {
      for (const name of ["shared", "served"]) {
        expect(found[name]?.unchecked).toBeUndefined();
        expect(kinds(name)).toEqual([]);
      }
    });

    it.skipIf(process.platform === "win32")(
      "loads module and stylesheet aliases and ignores a linked build manifest",
      () => {
        expect(found.aliases?.unchecked).toBeUndefined();
        expect(said("aliases", "script")).toContain(
          "alias module saw stylesheet"
        );
      }
    );

    it("reports a failed navigation", () => {
      expect(found.failed?.unchecked).toBeTruthy();
    });

    it("counts only own files the page needed", () => {
      expect(kinds("handledOptional")).toEqual(["dead"]);
      expect(kinds("printSheet")).toEqual([]);
    });

    it("says a module's import, a sheet's @import and a phone-only sheet are missing", () => {
      expect(kinds("moduleImport")).toEqual(["missing"]);
      expect(said("moduleImport", "missing")).toContain(
        "page-check-missing-utils.js"
      );
      expect(kinds("cssImport")).toEqual(["missing"]);
      expect(kinds("phoneSheet")).toEqual(["missing"]);
      expect(kinds("sheetImport")).toEqual(["missing"]);
      expect(said("sheetImport", "missing")).toContain(
        "page-check-missing-theme2.css"
      );
    });

    it("holds a served page's first load to its own server: nothing else hears from it", () => {
      expect(hits.counter).toEqual([]);
      expect(hits.own).toEqual(
        expect.arrayContaining(["GET /", "GET /data.json"])
      );
      expect(hits.refused).toBe(true);
    });

    it("denies a served page's first load every permission and download", () => {
      expect(hits.own).toEqual(
        expect.arrayContaining([
          "GET /file.bin",
          "GET /mic-denied",
          "GET /notify-denied",
        ])
      );
      expect(hits.own).not.toContain("GET /mic-granted");
      expect(saved).not.toContain("probe.bin");
    });

    it("presses an Export button without saving anything to the user's Downloads", () => {
      expect(kinds("exports")).toEqual([]);
      expect(saved).toEqual([]);
    });

    it("reads a page with a dark set in dark too", () => {
      expect(kinds("darkBroken")).toEqual(["contrast-dark"]);
      expect(said("darkBroken", "contrast-dark")).toContain("Opening hours");
      expect(kinds("darkFine")).toEqual([]);
    });

    it("says nothing of template syntax shown as an example", () => {
      expect(kinds("syntaxShown")).toEqual([]);
    });

    it("says a list loses its entries on reload when it does, and not when it keeps them", () => {
      expect(kinds("forgets")).toEqual(["lost"]);
      expect(said("forgets", "lost")).toContain('"Add"');
      expect(kinds("forgetsSpanish")).toEqual(["lost"]);
      expect(kinds("keeps")).toEqual([]);
    });
  }
);
