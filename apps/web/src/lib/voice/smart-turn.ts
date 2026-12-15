/**
 * Whether the user has finished their turn, heard from how they said it
 * (the intonation of its end), not from its words: Pipecat's Smart Turn
 * v3.2, a Whisper-tiny encoder of 8.7 MB, run on onnxruntime-web's
 * WebAssembly in the renderer like the VAD. On Pipecat's real English
 * clips it was right 94 times in 100 where a rule on the words was right
 * 76 (bot-work/designs/voice-mode-plan.md).
 *
 * Its input is Pipecat's own: the turn's last 8 s, normalized, as
 * Whisper's log-mel features (80 × 800).
 */
import {
  SMART_TURN_FILE,
  SMART_TURN_MODEL_ID,
  WHISPER_REMOTE_HOST,
} from "@abacus-ai/contract/voice";
import ortWasmUrl from "ort-dist/ort-wasm-simd-threaded.asyncify.wasm?url";

import { fetchVoiceModel } from "./whisper";

const RATE = 16_000;
const SECONDS = 8;

const N_FFT = 400;
const HOP = 160;
const MELS = 80;
const BINS = N_FFT / 2 + 1;
const FRAMES = (SECONDS * RATE) / HOP;

/** Whisper's filters: 80 triangles on the Slaney mel scale, 0 to 8 kHz, Slaney-normalized. */
const melFilters = (): Float32Array => {
  const toMel = (hz: number) =>
    hz < 1000
      ? (3 * hz) / 200
      : 15 + (27 * Math.log(hz / 1000)) / Math.log(6.4);
  const toHz = (mel: number) =>
    mel < 15
      ? (200 * mel) / 3
      : 1000 * Math.exp(((mel - 15) * Math.log(6.4)) / 27);
  const top = toMel(RATE / 2);
  const edges = Array.from({ length: MELS + 2 }, (_, i) =>
    toHz((top * i) / (MELS + 1))
  );
  const filters = new Float32Array(MELS * BINS);
  for (let m = 0; m < MELS; m++) {
    const [low, mid, high] = [edges[m]!, edges[m + 1]!, edges[m + 2]!];
    const norm = 2 / (high - low);
    for (let k = 0; k < BINS; k++) {
      const hz = (k * RATE) / N_FFT;
      const weight = Math.max(
        0,
        Math.min((hz - low) / (mid - low), (high - hz) / (high - mid))
      );
      filters[m * BINS + k] = weight * norm;
    }
  }
  return filters;
};

let tables: {
  cos: Float32Array;
  sin: Float32Array;
  window: Float32Array;
  filters: Float32Array;
} | null = null;
const prepared = () => {
  if (tables != null) return tables;
  const cos = new Float32Array(BINS * N_FFT);
  const sin = new Float32Array(BINS * N_FFT);
  for (let k = 0; k < BINS; k++)
    for (let n = 0; n < N_FFT; n++) {
      const angle = (2 * Math.PI * k * n) / N_FFT;
      cos[k * N_FFT + n] = Math.cos(angle);
      sin[k * N_FFT + n] = Math.sin(angle);
    }
  // Periodic Hann, as Whisper's.
  const window = new Float32Array(N_FFT).map(
    (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT)
  );
  tables = { cos, sin, window, filters: melFilters() };
  return tables;
};

/**
 * The model's input for a turn, as Pipecat's Python makes it: its last 8 s,
 * zero mean and unit variance, then zeros to 8 s; Whisper's log-mel features
 * of that (centred frames, reflected at the edges), [mel][frame], 80 × 800.
 */
export const turnFeatures = (audio: Float32Array): Float32Array => {
  const last = audio.subarray(Math.max(0, audio.length - SECONDS * RATE));
  let mean = 0;
  for (const sample of last) mean += sample;
  mean /= Math.max(1, last.length);
  let variance = 0;
  for (const sample of last) variance += (sample - mean) ** 2;
  variance /= Math.max(1, last.length);
  const scale = 1 / Math.sqrt(variance + 1e-7);
  const half = N_FFT / 2;
  // The 8 s, reflected by half a window at each end.
  const padded = new Float32Array(SECONDS * RATE + N_FFT);
  for (let i = 0; i < last.length; i++)
    padded[half + i] = (last[i]! - mean) * scale;
  for (let i = 1; i <= half; i++) {
    padded[half - i] = padded[half + i]!;
    padded[half + SECONDS * RATE - 1 + i] =
      padded[half + SECONDS * RATE - 1 - i]!;
  }
  const { cos, sin, window, filters } = prepared();
  const out = new Float32Array(MELS * FRAMES);
  const frame = new Float32Array(N_FFT);
  const power = new Float32Array(BINS);
  let max = -Infinity;
  for (let f = 0; f < FRAMES; f++) {
    let silent = true;
    for (let n = 0; n < N_FFT; n++) {
      frame[n] = padded[f * HOP + n]! * window[n]!;
      if (frame[n] !== 0) silent = false;
    }
    if (silent) power.fill(0);
    else
      for (let k = 0; k < BINS; k++) {
        let re = 0;
        let im = 0;
        const row = k * N_FFT;
        for (let n = 0; n < N_FFT; n++) {
          re += frame[n]! * cos[row + n]!;
          im -= frame[n]! * sin[row + n]!;
        }
        power[k] = re * re + im * im;
      }
    for (let m = 0; m < MELS; m++) {
      let sum = 0;
      const row = m * BINS;
      for (let k = 0; k < BINS; k++) sum += filters[row + k]! * power[k]!;
      const value = Math.log10(Math.max(sum, 1e-10));
      out[m * FRAMES + f] = value;
      if (value > max) max = value;
    }
  }
  for (let i = 0; i < out.length; i++)
    out[i] = (Math.max(out[i]!, max - 8) + 4) / 4;
  return out;
};

export type TurnEnd = (audio: Float32Array) => Promise<number>;

let loading: Promise<TurnEnd> | null = null;

/** The probability that a turn, as heard so far, is finished. */
export const loadTurnEnd = (): Promise<TurnEnd> => {
  loading ??= (async () => {
    const ort = await import("onnxruntime-web/webgpu");
    ort.env.wasm.wasmPaths = { wasm: ortWasmUrl };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const response = await fetchVoiceModel(
      `${WHISPER_REMOTE_HOST}${SMART_TURN_MODEL_ID}/resolve/main/${SMART_TURN_FILE}`
    );
    if (!response.ok)
      throw new Error(`end-of-turn model: HTTP ${response.status}`);
    const session = await ort.InferenceSession.create(
      new Uint8Array(await response.arrayBuffer()),
      { executionProviders: ["wasm"] }
    );
    const input = session.inputNames[0]!;
    const output = session.outputNames[0]!;
    return async (audio: Float32Array) => {
      const data = turnFeatures(audio);
      const result = await session.run({
        [input]: new ort.Tensor("float32", data, [1, MELS, FRAMES]),
      });
      return Number((result[output]!.data as Float32Array)[0]);
    };
  })().catch((error: unknown) => {
    loading = null;
    throw error;
  });
  return loading;
};
