/**
 * One of voice mode's models off the page's thread: speech to text
 * (Moonshine), the in-app voice (MMS VITS) or the end of turn (Smart Turn),
 * so listening (the microphone
 * frames, the VAD, a cut-in) never waits on them. One instance per model,
 * each with its own runtime.
 *
 * Model files come through the page, which alone reaches main: a "fetch"
 * message out, the bytes back.
 *
 * In:  { type: "load", id, task, model } (first) · { type: "asr", id, samples }
 *      { type: "tts", id, text } · { type: "turn-end", id, samples }
 *      { type: "fetched", id, status, data }
 * Out: { type: "done", id, text?, audio?, rate?, probability? }
 *      { type: "failed", id, error }
 *      { type: "fetch", id, url }
 */
import ortWasmUrl from "ort-dist/ort-wasm-simd-threaded.asyncify.wasm?url";

import { createTurnEnd, SMART_TURN_URL } from "./smart-turn";

type Task = "automatic-speech-recognition" | "text-to-speech" | "turn-end";
type Pipe = (input: unknown) => Promise<unknown>;

const scope = self as unknown as {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
};

let fetches = 0;
const fetching = new Map<number, (response: Response) => void>();

/** A model file, asked of the page. */
const fetchThroughPage = (url: string): Promise<Response> =>
  new Promise((resolve) => {
    const id = ++fetches;
    fetching.set(id, resolve);
    scope.postMessage({ type: "fetch", id, url });
  });

const load = async (task: Task, model: string): Promise<Pipe> => {
  if (task === "turn-end") {
    const response = await fetchThroughPage(SMART_TURN_URL);
    if (!response.ok)
      throw new Error(`end-of-turn model: HTTP ${response.status}`);
    const judge = await createTurnEnd(
      new Uint8Array(await response.arrayBuffer())
    );
    return (input) => judge(input as Float32Array);
  }
  const transformers = await import("@huggingface/transformers");
  const { env } = transformers;
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.useBrowserCache = false;
  env.useCustomCache = false;
  env.useWasmCache = false;
  env.fetch = ((input: string | URL) =>
    fetchThroughPage(String(input))) as typeof env.fetch;
  const wasm = env.backends.onnx.wasm;
  if (wasm != null) {
    wasm.wasmPaths = { wasm: ortWasmUrl };
    wasm.numThreads = 1;
    wasm.proxy = false;
  }
  // The voice in fp32 (on one thread its quantized model is slower);
  // speech to text in q8, as dictation ships it.
  const created = await transformers.pipeline(task, model, {
    device: "wasm",
    dtype: task === "text-to-speech" ? "fp32" : "q8",
  });
  return created as unknown as Pipe;
};

let pipe: Promise<Pipe> | null = null;

type Message =
  | { type: "fetched"; id: number; status: number; data: ArrayBuffer | null }
  | { type: "load"; id: number; task: Task; model: string }
  | { type: "asr"; id: number; samples: Float32Array }
  | { type: "tts"; id: number; text: string }
  | { type: "turn-end"; id: number; samples: Float32Array };

const run = async (message: Exclude<Message, { type: "fetched" }>) => {
  if (message.type === "load") {
    pipe = load(message.task, message.model);
    await pipe;
    return { message: { type: "done", id: message.id }, transfer: [] };
  }
  if (pipe == null) throw new Error("no model loaded");
  const model = await pipe;
  if (message.type === "turn-end") {
    const probability = (await model(message.samples)) as number;
    return {
      message: { type: "done", id: message.id, probability },
      transfer: [],
    };
  }
  if (message.type === "asr") {
    const out = (await model(message.samples)) as
      | { text?: string }
      | { text?: string }[];
    const text = Array.isArray(out)
      ? out.map((entry) => entry.text ?? "").join(" ")
      : (out.text ?? "");
    return { message: { type: "done", id: message.id, text }, transfer: [] };
  }
  const out = (await model(message.text)) as {
    audio: Float32Array;
    sampling_rate: number;
  };
  return {
    message: {
      type: "done",
      id: message.id,
      audio: out.audio,
      rate: out.sampling_rate,
    },
    transfer: [out.audio.buffer as ArrayBuffer],
  };
};

scope.onmessage = (event: MessageEvent) => {
  const message = event.data as Message;
  if (message.type === "fetched") {
    // Only a fetch this worker asked for, by its own numeric id.
    const id = message.id;
    if (typeof id !== "number" || !fetching.has(id)) return;
    const resolve = fetching.get(id);
    fetching.delete(id);
    if (typeof resolve !== "function") return;
    resolve(
      message.data == null
        ? new Response(null, { status: message.status })
        : new Response(message.data, {
            status: 200,
            headers: { "content-length": String(message.data.byteLength) },
          })
    );
    return;
  }
  void run(message)
    .then(({ message: reply, transfer }) => scope.postMessage(reply, transfer))
    .catch((error: unknown) =>
      scope.postMessage({
        type: "failed",
        id: message.id,
        error: String(error),
      })
    );
};
