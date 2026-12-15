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
import { DIALOGS_MIN_MS, GAME_MIN_MS } from "./page-game";

type Found = Record<
  string,
  { problems: Array<{ kind: string; text: string }>; took?: number } | null
>;

const availability = harnessAvailability();
/** The fixtures' tiny game kit: a canvas, a player, an enemy, a score. */
const KIT =
  '// Shared tiny game kit for the fixtures: a canvas, a player square, a score.\nwindow.kit = (opts = {}) => {\n  const c = document.querySelector("canvas"), g = c.getContext("2d");\n  const s = { x: 40, y: 60, ex: 0, score: 0, started: !opts.waits };\n  s.draw = () => {\n    g.fillStyle = "#123"; g.fillRect(0, 0, c.width, c.height);\n    if (opts.blank) return;\n    g.fillStyle = "#fc3"; g.fillRect(s.x, s.y, 20, 20);\n    g.fillStyle = "#e44"; g.fillRect(200 + Math.round(Math.sin(s.ex) * 60), 120, 16, 16);\n    g.fillStyle = "#fff"; g.font = "16px sans-serif"; g.fillText((s.started ? "Score: " + s.score : "Press Space to start"), 10, 20);\n  };\n  return s;\n};\n';
/** bot-work/page-game-fixtures, inlined: broken-* (named here without the prefix), clean-* and miss-*. */
const PAGES: Record<string, string> = {
  blank:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Space Game</title><script>const s=kit({blank:true});addEventListener(\'keydown\',()=>{});(function loop(){s.draw();requestAnimationFrame(loop)})()</script>',
  doubledialog:
    '<!doctype html><meta charset="utf-8"><title>Shop</title><style>.modal{position:fixed;inset:10%;background:#fff;border:1px solid #333;z-index:10}</style><body><h1>My shop</h1><button id="s">Settings</button><p>Welcome.</p><script>document.getElementById("s").onclick=()=>{const m=document.createElement("div");m.className="modal";m.textContent="Settings";document.body.append(m)}</script>',
  loopstops:
    "<!doctype html><meta charset=\"utf-8\"><body style=\"margin:0;background:#000\"><canvas width=\"480\" height=\"320\"></canvas><script src=\"_game.js\"></script><title>Runner Game</title><script>const s=kit();let t0=performance.now();addEventListener('keydown',e=>{if(e.key==='ArrowRight')s.x+=10;if(e.key==='ArrowLeft')s.x-=10;if(e.key==='ArrowUp')s.y-=10;if(e.key==='ArrowDown')s.y+=10;s.draw()});(function loop(t){s.ex+=0.08;s.draw();if(performance.now()-t0<1000)requestAnimationFrame(loop)})()</script>",
  playerror:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Snake Game</title><script>const s=kit({waits:true});addEventListener(\'keydown\',e=>{if(e.code===\'Space\'){s.started=true;s.draw()} if(e.key===\'ArrowRight\'){s.snake.push(1)}});s.draw();(function loop(){requestAnimationFrame(loop)})()</script>',
  still:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Dodge Game</title><script>const s=kit();s.draw();addEventListener(\'keydown\',e=>{if(e.key===\'Right\')s.x+=10;if(e.key===\'Left\')s.x-=10;});</script>',
  clean_anim:
    "<!doctype html><meta charset=\"utf-8\"><body style=\"margin:0;background:#000\"><canvas width=\"480\" height=\"320\"></canvas><script src=\"_game.js\"></script><title>Dodge Game</title><script>const s=kit();addEventListener('keydown',e=>{if(e.key==='ArrowRight'||e.key==='d')s.x+=10;if(e.key==='ArrowLeft'||e.key==='a')s.x-=10});(function loop(){s.ex+=0.08;s.draw();requestAnimationFrame(loop)})()</script>",
  clean_chart:
    '<!doctype html><meta charset="utf-8"><title>Test scores</title><body style="font-family:sans-serif"><h1>Class test scores</h1><p>Average score by level</p><canvas id="c" width="700" height="320"></canvas>\n<script>const c=document.getElementById("c"),g=c.getContext("2d");const v=[62,71,58,84,77];let t0=null;\nfunction draw(p){g.clearRect(0,0,700,320);g.fillStyle="#36c";v.forEach((x,i)=>g.fillRect(40+i*130,300-x*3*p,90,x*3*p));}\nfunction step(t){t0??=t;const p=Math.min(1,(t-t0)/900);draw(p);if(p<1)requestAnimationFrame(step);}requestAnimationFrame(step);\nc.addEventListener("mousemove",e=>{c.title=Math.round(e.offsetX)});c.addEventListener("click",()=>{});</script>',
  clean_domgame:
    '<!doctype html><meta charset="utf-8"><title>Maze Game</title><body><p id="sc">Score: 0</p><div id="board" style="position:relative;width:300px;height:200px;background:#eee"><div id="p" style="position:absolute;left:0px;top:0px;width:20px;height:20px;background:red"></div></div><script>let x=0,y=0;addEventListener("keydown",e=>{if(e.key==="ArrowRight")x+=10;if(e.key==="ArrowLeft")x-=10;if(e.key==="ArrowDown")y+=10;if(e.key==="ArrowUp")y-=10;const p=document.getElementById("p");p.style.left=x+"px";p.style.top=y+"px"})</script>',
  clean_e_escape_todo:
    '<!doctype html><html><head><title>My tasks</title></head><body>\n<h1>My tasks</h1><ul id="l"><li>Buy milk</li><li>Call the bank</li></ul>\n<button id="help">Help</button><div id="m" hidden role="dialog">Add tasks with the box. <button id="x">Close</button></div>\n<script>\nhelp.onclick=()=>m.hidden=false; x.onclick=()=>m.hidden=true;\ndocument.addEventListener(\'keydown\',e=>{ if(e.key===\'Escape\') m.hidden=true; });\n</script></body></html>',
  clean_e_landing_countup:
    '<!doctype html><html><head><title>Acme Coaching</title></head><body>\n<h1>Level up your team</h1><p>Clients helped: <b id="n">0</b></p>\n<script>\nlet t0=null; function step(t){ t0??=t; const p=Math.min(1,(t-t0)/1200); n.textContent=Math.round(p*1200); if(p<1) requestAnimationFrame(step); }\nrequestAnimationFrame(step);\n</script></body></html>',
  clean_e_modal_backdrop:
    '<!doctype html><html><head><title>Contact</title><style>\n.bd{position:fixed;inset:0;background:#0008;z-index:40;display:none}\n.md{position:fixed;left:10%;top:10%;width:80%;height:60%;background:#fff;z-index:50;display:none}\n.open .bd,.open .md{display:block}</style></head><body>\n<h1>Contact us</h1><button id="b">Book a call</button>\n<div class="bd"></div><div class="md" role="dialog" aria-modal="true">Pick a time</div>\n<script>b.onclick=()=>document.body.classList.add(\'open\');</script></body></html>',
  clean_form:
    '<!doctype html><meta charset="utf-8"><title>Bookings</title><body><h1>Book a table</h1><button id="o">Open booking</button><dialog id="d"><p>Booking</p><button id="x">Close</button></dialog><button id="a">Add guest</button><p id="g">0 guests</p><script>const d=document.getElementById("d");document.getElementById("o").onclick=()=>{if(!d.open)d.showModal()};document.getElementById("x").onclick=()=>d.close();let n=0;document.getElementById("a").onclick=()=>{document.getElementById("g").textContent=(++n)+" guests"}</script>',
  clean_landing:
    '<!doctype html><meta charset="utf-8"><title>Acme Cloud</title><body style="margin:0"><canvas id="bg" width="1200" height="600" style="position:fixed;inset:0;z-index:-1"></canvas><h1>Ship faster</h1><a href="#">Start free trial</a><script>const c=document.getElementById("bg"),g=c.getContext("2d");let t=0;(function f(){t+=.02;g.fillStyle="#014";g.fillRect(0,0,1200,600);g.fillStyle="#39f";for(let i=0;i<40;i++)g.fillRect((i*97+t*50)%1200,(i*53)%600,4,4);requestAnimationFrame(f)})()</script>',
  clean_mouse:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Click Game</title><script>const s=kit();const c=document.querySelector(\'canvas\');c.addEventListener(\'pointerdown\',()=>{s.score++});(function loop(){s.ex+=0.08;s.draw();requestAnimationFrame(loop)})()</script>',
  clean_palette:
    '<!doctype html><meta charset="utf-8"><title>Sales dashboard</title><body style="font-family:sans-serif"><h1>Sales</h1><canvas id="c" width="700" height="300"></canvas><div id="p" hidden role="dialog">Search commands</div>\n<script>const g=document.getElementById("c").getContext("2d");g.fillStyle="#3a7";[5,9,4,8].forEach((x,i)=>g.fillRect(40+i*150,280-x*25,100,x*25));\ndocument.addEventListener("keydown",e=>{if((e.ctrlKey||e.metaKey)&&e.key==="k"){e.preventDefault();p.hidden=!p.hidden}if(e.key==="Escape")p.hidden=true});</script>',
  clean_slideshow:
    '<!doctype html><meta charset="utf-8"><title>Our menu</title><style>.s{display:none;padding:40px;font-size:28px}.s.on{display:block}</style><body><div class="s on">Starters</div><div class="s">Mains</div><div class="s">Desserts</div><p>Use the arrow keys to see the menu.</p>\n<script>let i=0;const s=document.querySelectorAll(".s");document.addEventListener("keydown",e=>{if(e.key==="ArrowRight")i=(i+1)%3;if(e.key==="ArrowLeft")i=(i+2)%3;s.forEach((x,j)=>x.classList.toggle("on",j===i))});</script>',
  clean_snake:
    "<!doctype html><meta charset=\"utf-8\"><body style=\"margin:0;background:#000\"><canvas width=\"480\" height=\"320\"></canvas><script src=\"_game.js\"></script><title>Snake Game</title><script>const s=kit({waits:true});addEventListener('keydown',e=>{if(e.code==='Space')s.started=true;if(!s.started)return;if(e.key==='ArrowRight')s.x+=10;if(e.key==='ArrowLeft')s.x-=10;if(e.key==='ArrowUp')s.y-=10;if(e.key==='ArrowDown')s.y+=10;s.score++});(function loop(){s.draw();requestAnimationFrame(loop)})()</script>",
  miss_nocontrols:
    '<!doctype html><meta charset="utf-8"><body style="margin:0;background:#000"><canvas width="480" height="320"></canvas><script src="_game.js"></script><title>Dodge Game</title><script>const s=kit();(function loop(){s.ex+=0.08;s.draw();requestAnimationFrame(loop)})()</script>',
};

/** What each page must get; every other page gets nothing. miss_* are broken in a way no check can tell from a normal page. */
const WANT: Record<string, string[]> = {
  blank: ["game-blank"],
  still: ["game-still"],
  loopstops: ["game-loop"],
  playerror: ["game-error"],
  doubledialog: ["double-dialog"],
};

const GAME_KINDS = new Set([
  "game-blank",
  "game-still",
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
  const cut = async (name, left, abortAfter) => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, webPreferences: { backgroundThrottling: false } });
    await win.loadFile(files[name]);
    // Old enough that the play does not wait for the page's first seconds.
    await new Promise((r) => setTimeout(r, 3000));
    const stop = new AbortController();
    if (abortAfter != null) setTimeout(() => stop.abort(), abortAfter);
    const t0 = Date.now();
    const problems = await checkGameIn(win.webContents, t0, stop.signal, t0 + left);
    const took = Date.now() - t0;
    win.destroy();
    return { problems, took };
  };
  out.cut_plenty = await cut("still", 60000);
  out.cut_short = await cut("doubledialog", 5000);
  out.cut_none = await cut("still", 1000);
  out.cut_stop = await cut("still", 60000, 2000);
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
    for (const name of Object.keys(PAGES))
      it(`${name}: ${(WANT[name] ?? ["nothing"]).join(", ")}`, () => {
        expect(kinds(name)).toEqual(WANT[name] ?? []);
      });
    it("plays a whole game in less than GAME_MIN_MS", () => {
      expect(kinds("cut_plenty")).toEqual(["game-still"]);
      expect(found.cut_plenty!.took).toBeLessThan(GAME_MIN_MS);
    });
    it("with too little time for a play, still says which button opens two dialogs", () => {
      expect(kinds("cut_short")).toEqual(["double-dialog"]);
      expect(found.cut_short!.took).toBeLessThan(DIALOGS_MIN_MS);
    });
    it("does nothing with too little time left", () => {
      expect(kinds("cut_none")).toEqual([]);
      expect(found.cut_none!.took).toBeLessThan(300);
    });
    it("stops a play at a Stop and says nothing about the game", () => {
      expect(kinds("cut_stop")).toEqual([]);
      expect(found.cut_stop!.took).toBeLessThan(2600);
    });
  }
);
