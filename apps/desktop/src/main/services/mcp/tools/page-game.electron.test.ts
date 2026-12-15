/**
 * The game checks inside the page check, run in a real Electron hidden
 * window on real files (pictures as painted, keys and clicks as the
 * browser's own input): each broken game gets its problem, and clean games,
 * a landing page with a moving canvas and a form page get none. The same
 * fixtures are played in Chrome by bot-work/tools/page-game-proof.mjs.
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
  { problems: Array<{ kind: string; text: string }>; took?: number } | null
>;

const availability = harnessAvailability();
/** The fixtures' tiny game kit: a canvas, a player, an enemy, a score. */
const KIT =
  '// Shared tiny game kit for the fixtures: a canvas, a player square, a score.\nwindow.kit = (opts = {}) => {\n  const c = document.querySelector("canvas"), g = c.getContext("2d");\n  const s = { x: 40, y: 60, ex: 0, score: 0, started: !opts.waits };\n  s.draw = () => {\n    g.fillStyle = "#123"; g.fillRect(0, 0, c.width, c.height);\n    if (opts.blank) return;\n    g.fillStyle = "#fc3"; g.fillRect(s.x, s.y, 20, 20);\n    g.fillStyle = "#e44"; g.fillRect(200 + Math.round(Math.sin(s.ex) * 60), 120, 16, 16);\n    g.fillStyle = "#fff"; g.font = "16px sans-serif"; g.fillText((s.started ? "Score: " + s.score : "Press Space to start"), 10, 20);\n  };\n  return s;\n};\n';
const PAGES: Record<string, string> = {
  blank:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Space Game</title><script>const s=kit({blank:true});addEventListener(\'keydown\',()=>{});(function loop(){s.draw();requestAnimationFrame(loop)})()</script>',
  still:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Dodge Game</title><script>const s=kit();s.draw();</script>',
  nocontrols:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Dodge Game</title><script>const s=kit();(function loop(){s.ex+=0.08;s.draw();requestAnimationFrame(loop)})()</script>',
  loopstops:
    "<!doctype html><meta charset=\"utf-8\"><body style=\"margin:0;background:#000\"><canvas width=\"480\" height=\"320\"></canvas><script src=\"_game.js\"></script><title>Runner Game</title><script>const s=kit();let t0=performance.now();addEventListener('keydown',e=>{if(e.key==='ArrowRight')s.x+=10;if(e.key==='ArrowLeft')s.x-=10;if(e.key==='ArrowUp')s.y-=10;if(e.key==='ArrowDown')s.y+=10;s.draw()});(function loop(t){s.ex+=0.08;s.draw();if(performance.now()-t0<1000)requestAnimationFrame(loop)})()</script>",
  playerror:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Snake Game</title><script>const s=kit({waits:true});addEventListener(\'keydown\',e=>{if(e.code===\'Space\'){s.started=true;s.draw()} if(e.key===\'ArrowRight\'){s.snake.push(1)}});s.draw();(function loop(){requestAnimationFrame(loop)})()</script>',
  doubledialog:
    '<!doctype html><meta charset="utf-8"><title>Shop</title><style>.modal{position:fixed;inset:10%;background:#fff;border:1px solid #333;z-index:10}</style><body><h1>My shop</h1><button id="s">Settings</button><p>Welcome.</p><script>document.getElementById("s").onclick=()=>{const m=document.createElement("div");m.className="modal";m.textContent="Settings";document.body.append(m)}</script>',
  clean_snake:
    "<!doctype html><meta charset=\"utf-8\"><body style=\"margin:0;background:#000\"><canvas width=\"480\" height=\"320\"></canvas><script src=\"_game.js\"></script><title>Snake Game</title><script>const s=kit({waits:true});addEventListener('keydown',e=>{if(e.code==='Space')s.started=true;if(!s.started)return;if(e.key==='ArrowRight')s.x+=10;if(e.key==='ArrowLeft')s.x-=10;if(e.key==='ArrowUp')s.y-=10;if(e.key==='ArrowDown')s.y+=10;s.score++});(function loop(){s.draw();requestAnimationFrame(loop)})()</script>",
  clean_anim:
    "<!doctype html><meta charset=\"utf-8\"><body style=\"margin:0;background:#000\"><canvas width=\"480\" height=\"320\"></canvas><script src=\"_game.js\"></script><title>Dodge Game</title><script>const s=kit();addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key==='d')s.x+=10;if(e.key==='ArrowLeft'||e.key==='a')s.x-=10});(function loop(){s.ex+=0.08;s.draw();requestAnimationFrame(loop)})()</script>",
  clean_mouse:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Click Game</title><script>const s=kit();const c=document.querySelector(\'canvas\');c.addEventListener(\'pointerdown\',()=>{s.score++});(function loop(){s.ex+=0.08;s.draw();requestAnimationFrame(loop)})()</script>',
  clean_domgame:
    '<!doctype html><meta charset="utf-8"><title>Maze Game</title><body><p id="sc">Score: 0</p><div id="board" style="position:relative;width:300px;height:200px;background:#eee"><div id="p" style="position:absolute;left:0px;top:0px;width:20px;height:20px;background:red"></div></div><script>let x=0,y=0;addEventListener("keydown",e=>{if(e.key==="ArrowRight")x+=10;if(e.key==="ArrowLeft")x-=10;if(e.key==="ArrowDown")y+=10;if(e.key==="ArrowUp")y-=10;const p=document.getElementById("p");p.style.left=x+"px";p.style.top=y+"px"})</script>',
  clean_landing:
    '<!doctype html><meta charset="utf-8"><title>Acme Cloud</title><body style="margin:0"><canvas id="bg" width="1200" height="600" style="position:fixed;inset:0;z-index:-1"></canvas><h1>Ship faster</h1><a href="#">Start free trial</a><script>const c=document.getElementById("bg"),g=c.getContext("2d");let t=0;(function f(){t+=.02;g.fillStyle="#014";g.fillRect(0,0,1200,600);g.fillStyle="#39f";for(let i=0;i<40;i++)g.fillRect((i*97+t*50)%1200,(i*53)%600,4,4);requestAnimationFrame(f)})()</script>',
  clean_form:
    '<!doctype html><meta charset="utf-8"><title>Bookings</title><body><h1>Book a table</h1><button id="o">Open booking</button><dialog id="d"><p>Booking</p><button id="x">Close</button></dialog><button id="a">Add guest</button><p id="g">0 guests</p><script>const d=document.getElementById("d");document.getElementById("o").onclick=()=>{if(!d.open)d.showModal()};document.getElementById("x").onclick=()=>d.close();let n=0;document.getElementById("a").onclick=()=>{document.getElementById("g").textContent=(++n)+" guests"}</script>',
};

const GAME_KINDS = new Set([
  "game-blank",
  "game-still",
  "game-keys",
  "game-loop",
  "game-error",
  "double-dialog",
]);

let dir = "";
let found: Found = {};

beforeAll(async () => {
  if (!availability.usable) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "page-game-electron-"));
  const { build } = await import("esbuild");
  const bundle = path.join(dir, "page-check.cjs");
  await build({
    entryPoints: [path.join(import.meta.dirname, "page-check.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    outfile: bundle,
    logLevel: "silent",
  });
  const files: Record<string, string> = {};
  for (const [name, html] of Object.entries(PAGES)) {
    const site = path.join(dir, name);
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "_game.js"), KIT);
    fs.writeFileSync(path.join(site, "index.html"), html);
    files[name] = path.join(site, "index.html");
  }
  const game = path.join(dir, "page-game.cjs");
  await build({
    entryPoints: [path.join(import.meta.dirname, "page-game.ts")],
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    outfile: game,
    logLevel: "silent",
  });
  const input = path.join(dir, "input.json");
  fs.writeFileSync(input, JSON.stringify({ bundle, game, files }));
  const entry = path.join(dir, "entry.cjs");
  fs.writeFileSync(
    entry,
    `const { app } = require("electron");
const fs = require("fs");
const input = process.argv[process.argv.length - 1];
const { bundle, game, files } = JSON.parse(fs.readFileSync(input, "utf8"));
app.setPath("userData", require("path").join(require("path").dirname(input), "profile"));
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  const { checkPageLook } = require(bundle);
  const out = {};
  for (const [name, file] of Object.entries(files))
    out[name] = await checkPageLook(file, null, undefined, "");
  // The game step alone, given the time the page check has left.
  const { checkGameIn } = require(game);
  const { BrowserWindow } = require("electron");
  const cut = async (left) => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { backgroundThrottling: false } });
    await win.loadFile(files.nocontrols);
    const t0 = Date.now();
    const problems = await checkGameIn(win.webContents, t0, undefined, t0 + left);
    const took = Date.now() - t0;
    win.destroy();
    return { problems, took };
  };
  out.cut_plenty = await cut(60000);
  out.cut_short = await cut(5000);
  out.cut_none = await cut(1000);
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
    { timeout: 420_000, killSignal: "SIGKILL", stdio: "ignore" }
  );
  found = JSON.parse(fs.readFileSync(`${input}.out.json`, "utf8")) as Found;
}, 480_000);

afterAll(() => {
  if (dir !== "") fs.rmSync(dir, { recursive: true, force: true });
});

const kinds = (name: string) =>
  found[name]?.problems.map((p) => p.kind).filter((k) => GAME_KINDS.has(k)) ??
  null;

describe.skipIf(!availability.usable)(
  "the game checks, in a real window",
  () => {
    it("names blank", () => {
      expect(kinds("blank")).toEqual(["game-blank"]);
    });
    it("names still", () => {
      expect(kinds("still")).toEqual(["game-still"]);
    });
    it("names nocontrols", () => {
      expect(kinds("nocontrols")).toEqual(["game-keys"]);
    });
    it("names loopstops", () => {
      expect(kinds("loopstops")).toEqual(["game-loop"]);
    });
    it("names playerror", () => {
      expect(kinds("playerror")).toEqual(["game-error"]);
    });
    it("names doubledialog", () => {
      expect(kinds("doubledialog")).toEqual(["double-dialog"]);
    });
    it("says nothing about clean_snake", () => {
      expect(kinds("clean_snake")).toEqual([]);
    });
    it("says nothing about clean_anim", () => {
      expect(kinds("clean_anim")).toEqual([]);
    });
    it("says nothing about clean_mouse", () => {
      expect(kinds("clean_mouse")).toEqual([]);
    });
    it("says nothing about clean_domgame", () => {
      expect(kinds("clean_domgame")).toEqual([]);
    });
    it("says nothing about clean_landing", () => {
      expect(kinds("clean_landing")).toEqual([]);
    });
    it("says nothing about clean_form", () => {
      expect(kinds("clean_form")).toEqual([]);
    });
    it("plays the whole game when the page check has time", () => {
      expect(kinds("cut_plenty")).toEqual(["game-keys"]);
    });
    it("stops by the page check's deadline and says nothing about the game", () => {
      expect(kinds("cut_short")).toEqual([]);
      expect(found.cut_short!.took).toBeLessThan(5500);
    });
    it("does not start with too little time left", () => {
      expect(kinds("cut_none")).toEqual([]);
      expect(found.cut_none!.took).toBeLessThan(500);
    });
  }
);
