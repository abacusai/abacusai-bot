import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, appendFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { pathToFileURL } from "node:url";

// Run from the repository root. No external requests and no chat or actions.
// Bundle the renderer in memory. Expose its private frame queue and observe
// the decision immediately before dispatch, without shipping test hooks.
import { build } from "esbuild";

const [dir, cache, output, part = "0", total = "1"] = process.argv.slice(2);
if (
  !output ||
  !/^\d+$/.test(part) ||
  !/^\d+$/.test(total) ||
  Number(part) >= Number(total)
)
  throw Error(
    "Usage: node scripts/voice-accuracy/run.mjs corpus model-cache output.jsonl [part total]"
  );
if (existsSync(output)) throw Error("Use a fresh output file: " + output);
const src = resolve("apps/web/src");
const ortDir = resolve("node_modules/onnxruntime-web/dist");
const ort = await import(join(ortDir, "ort.node.min.mjs"));
globalThis[Symbol.for("onnxruntime")] = ort;
globalThis.AudioContext = class {
  resume() {}
};
globalThis.fetch = () => {
  throw Error("Network disabled");
};
const model = resolve(
  cache,
  "huggingface.co/onnx-community/moonshine-base-ONNX/resolve/main"
);
const worker = {};
globalThis.self = worker;
globalThis.readVad = () =>
  new Response(readFileSync(join(cache, "onnx/silero-vad.onnx")));
const once = (s, key, value) => {
  if (s.split(key).length !== 2) throw Error("Review benchmark hook: " + key);
  return s.replace(key, () => value);
};
const noopModules = {
  "#renderer/data/db/prefs": "usePrefs",
  "#renderer/data/queries/notices": "followNotices",
  "#renderer/lib/voice/mic-frames": "startMicFrames",
  "#renderer/lib/voice/model-client": "startModelWorker",
  "#renderer/lib/voice/work-status": "workStatus",
  "./voice-card": "spokenCard",
};
const bundle = await build({
  stdin: {
    resolveDir: src,
    contents: `
    import "./lib/voice/model-worker";
    export {VoiceLoop} from "./features/chat/composer/voice-mode";
    export {createVad} from "./lib/voice/vad";
    export {createTurnEnd} from "./lib/voice/smart-turn";
    export {MOONSHINE_MODEL_ID} from "@abacus-ai/contract/voice";`,
  },
  write: false,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  alias: { "#renderer": src },
  plugins: [
    {
      name: "offline",
      setup(b) {
        b.onResolve({ filter: /.*/ }, ({ path }) => {
          if (
            path === "onnxruntime-web/webgpu" ||
            path === "@huggingface/transformers"
          )
            return {
              path: pathToFileURL(
                path === "onnxruntime-web/webgpu"
                  ? join(ortDir, "ort.node.min.mjs")
                  : resolve(
                      "node_modules/@huggingface/transformers/dist/transformers.web.js"
                    )
              ).href,
              external: true,
            };
          if (
            path.startsWith("ort-dist/") ||
            Object.hasOwn(noopModules, path) ||
            path === "#platform/host-files" ||
            path === "#renderer/lib/platform"
          )
            return { path, namespace: "stub" };
        });
        b.onLoad({ filter: /.*/, namespace: "stub" }, ({ path }) => {
          if (path.startsWith("ort-dist/"))
            return {
              contents:
                "export default " +
                JSON.stringify(join(ortDir, "ort-wasm-simd-threaded.wasm")),
            };
          if (path === "#platform/host-files")
            return {
              contents: "export const fetchHostModel=globalThis.readVad",
            };
          if (path === "#renderer/lib/platform")
            return {
              contents: "export const IS_BROWSER=true,IS_ELECTRON=false",
            };
          return {
            contents:
              "export function " +
              noopModules[path] +
              "(){throw Error('outside hearing path')}",
          };
        });
        // Transformers' web build in Node discovers no named devices.
        // The only registered runtime above is ORT's single-threaded WASM.
        // Its Node loader also needs a cache to resolve model buffers.
        b.onLoad({ filter: /\/model-worker\.ts$/ }, ({ path }) => ({
          contents: once(
            readFileSync(path, "utf8").replace(
              "env.useCustomCache = false;",
              "env.useCustomCache=true; env.customCache={match:fetchThroughPage,put:async()=>{}};env.useFSCache=false;"
            ),
            'device: "wasm"',
            'device: "auto"'
          ),
          loader: "ts",
        }));
        b.onLoad({ filter: /\/voice-mode\.ts$/ }, ({ path }) => {
          let s =
            process.env.BASELINE === "1"
              ? execFileSync(
                  "git",
                  [
                    "show",
                    "75b4eae888eb9c557cc6df35b65532271b35887c:apps/web/src/features/chat/composer/voice-mode.ts",
                  ],
                  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
                )
              : readFileSync(path, "utf8");
          s = once(
            s,
            "class VoiceLoop {",
            `export class VoiceLoop {
        setup(vad,asr,judge,playing){
          if(playing) {
            this.#turns.duckOnSpeech=true;
            let held=false;
            this.#turn={abort:new AbortController(),speaker:{
              firstSoundAt:()=>1, heard:()=>"Here is the forecast.",
              sounding:()=>!held, busy:()=>!held, hold:()=>held=true,
              duck:()=>{}, release:()=>held=false, stop:()=>{held=true;this.deps.cut()}
            }};
            this.#said="Here is the forecast.";
          }
          this.#ready=true; this.#vad=vad; this.#listener={asr};
          this.#turnEnd=judge; this.#turns.options.extendMs=SMART_TURN_EXTEND_MS;
          this.#micFrames=MIC_SETTLE_FRAMES;
        }
        async push(frame){ this.#onFrame(frame); await this.#frames }
      `
          );
          s = once(
            s,
            "const transcribed = performance.now();",
            `
        this.deps.result({heard,repeat:this.#unclear && !!heard});
        return;
        const transcribed = performance.now();`
          );
          s = once(
            s,
            "    this.#peak = this.#prob = 0;",
            "this.deps.gate({weak,peak:this.#peak,prob:this.#prob,live}); this.#peak = this.#prob = 0;"
          );
          return { contents: s, loader: "ts" };
        });
      },
    },
  ],
});
const app = await import(
  "data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);
console.info = () => {};
const requests = new Map();
let nextId = 0;
worker.postMessage = (msg) => {
  if (msg.type === "fetch") {
    const name = new URL(msg.url).pathname.split("/resolve/main/")[1];
    if (!name || name.includes("..") || name.startsWith("/"))
      throw Error(msg.url);
    const file = join(model, name);
    const data = existsSync(file)
      ? Uint8Array.from(readFileSync(file)).buffer
      : null;
    queueMicrotask(() =>
      worker.onmessage({
        data: { type: "fetched", id: msg.id, status: data ? 200 : 404, data },
      })
    );
    return;
  }
  requests.get(msg.id)(msg);
  requests.delete(msg.id);
};
const call = (data) =>
  new Promise((res, rej) => {
    const id = ++nextId;
    requests.set(id, (m) =>
      m.type === "failed" ? rej(Error(m.error)) : res(m.text)
    );
    worker.onmessage({ data: { id, ...data } });
  });
await call({
  type: "load",
  task: "automatic-speech-recognition",
  model: app.MOONSHINE_MODEL_ID,
});
const judge = await app.createTurnEnd(
  readFileSync(join(cache, "onnx/smart-turn-v3.2-cpu.onnx"))
);
const vad = await app.createVad();
const rows = JSON.parse(readFileSync(join(dir, "manifest.json")));
// Replay the stop questions with an echo-cancelled response in progress.
rows.push(
  ...rows
    .filter((r) => r.kind === "clean" && /^stop /i.test(r.ref))
    .map((r) => ({
      ...r,
      file: r.name,
      name: "barge" + r.name.slice(5),
      kind: "barge",
    }))
);
const readLines = (file) =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse)
    : [];
// Opt-in for threshold experiments with unchanged models only. Cached
// inference durations refer to earlier runs. Disable memoization for timing.
const memo =
  process.env.MEMO === "1" ? join(dir, "inference-" + part + ".jsonl") : null;
const results = new Map((memo ? readLines(memo) : []).map((r) => [r.key, r]));

for (const [i, row] of rows.entries()) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(row.kind))
    continue;
  if (i % Number(total) !== Number(part)) continue;
  const x = new Float32Array(
    Uint8Array.from(readFileSync(join(dir, row.file ?? row.name))).buffer
  );
  const pcm = new Float32Array(512 * (Math.ceil(x.length / 512) + 115));
  pcm.set(x, 512 * 12);
  const turns = [];
  let failure;
  let cut = null,
    at,
    gate,
    compute = 0,
    calls = 0;
  const infer = (name, fn) => async (samples) => {
    const key = createHash("sha256").update(name).update(samples).digest("hex");
    let r = results.get(key);
    if (!r) {
      const start = performance.now();
      const value = await fn(samples).catch((error) => {
        failure = error;
        throw error;
      });
      r = { key, value, ms: performance.now() - start };
      if (memo) {
        results.set(key, r);
        appendFileSync(memo, JSON.stringify(r) + "\n");
      }
    }
    compute += r.ms;
    calls++;
    return r.value;
  };
  const loop = new app.VoiceLoop(null, null, {
    cut: () => (cut = at),
    cloudHearing: () => false,
    state: () => {},
    level: () => {},
    words: () => {},
    gate: (g) => (gate = g),
    result: (r) => turns.push({ ...gate, ...r, at }),
    error: (e) => {
      throw Error(String(e));
    },
  });
  vad.reset();
  loop.setup(
    vad,
    infer("asr", (samples) => call({ type: "asr", samples })),
    infer("end", judge),
    row.kind === "barge"
  );
  const start = performance.now();
  for (let offset = 0; offset < pcm.length; offset += 512) {
    at = (offset + 512) / 16 - 384;
    await loop.push(pcm.subarray(offset, offset + 512));
    await tick();
    if (failure) throw failure;
    if (!loop.alive) throw Error("loop stopped");
  }
  const result = {
    ...row,
    cut,
    turns,
    compute,
    calls,
    wall: performance.now() - start,
  };
  console.log(row.name, Math.round(result.wall));
  appendFileSync(output, JSON.stringify(result) + "\n");
}
