/**
 * Silero VAD in the renderer: the probability that a 32 ms frame is speech.
 * One 2 MB model, fetched once through main like Whisper's files, run on
 * onnxruntime-web's WebAssembly (about 0.4 ms a frame on one thread).
 */
import {
  SILERO_VAD_FILE,
  SILERO_VAD_MODEL_ID,
  WHISPER_REMOTE_HOST,
} from "@abacus-ai/contract/voice";
import ortWasmUrl from "ort-dist/ort-wasm-simd-threaded.asyncify.wasm?url";

import { FRAME_SAMPLES } from "./turn-taking";
import { fetchWhisperModel } from "./whisper";

type Ort = typeof import("onnxruntime-web/webgpu");

/** Silero's input: the last 64 samples of the previous frame, then this one. */
const CONTEXT = 64;

export interface Vad {
  /** Speech probability of one frame of FRAME_SAMPLES samples at 16 kHz. */
  probability(frame: Float32Array): Promise<number>;
  reset(): void;
}

let loading: Promise<{
  ort: Ort;
  session: import("onnxruntime-web/webgpu").InferenceSession;
}> | null = null;

const loadSession = () => {
  loading ??= (async () => {
    // The entry transformers.js uses: one runtime, and the binary it was built with.
    const ort = await import("onnxruntime-web/webgpu");
    ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const response = await fetchWhisperModel(
      `${WHISPER_REMOTE_HOST}${SILERO_VAD_MODEL_ID}/resolve/main/${SILERO_VAD_FILE}`
    );
    if (!response.ok) throw new Error(`VAD model: HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"],
    });
    return { ort, session };
  })().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
};

export const createVad = async (): Promise<Vad> => {
  const { ort, session } = await loadSession();
  const sr = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);
  let state = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  let context = new Float32Array(CONTEXT);
  return {
    async probability(frame) {
      const input = new Float32Array(CONTEXT + FRAME_SAMPLES);
      input.set(context);
      input.set(frame, CONTEXT);
      context = frame.slice(FRAME_SAMPLES - CONTEXT);
      const out = await session.run({
        input: new ort.Tensor("float32", input, [1, CONTEXT + FRAME_SAMPLES]),
        state,
        sr,
      });
      state = out.stateN as typeof state;
      return (out.output!.data as Float32Array)[0] ?? 0;
    },
    reset() {
      state = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
      context = new Float32Array(CONTEXT);
    },
  };
};
