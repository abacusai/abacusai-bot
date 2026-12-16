/**
 * The page's side of a model worker (model-worker.ts): it answers the
 * worker's file requests through main, and turns its messages into promises.
 * The worker loads its one model at once; `ready` settles when it has.
 */
import { fetchVoiceModel } from "./whisper";

type Done = {
  text?: string;
  audio?: Float32Array;
  rate?: number;
  probability?: number;
};

export interface ModelWorker {
  /** The model loaded. */
  readonly ready: Promise<void>;
  /** Settles when the worker itself breaks (not when it is stopped). */
  readonly failed: Promise<Error>;
  asr(samples: Float32Array): Promise<string>;
  tts(text: string): Promise<{ audio: Float32Array; rate: number }>;
  /** The probability that the turn heard so far is finished (Smart Turn). */
  turnEnd(samples: Float32Array): Promise<number>;
  /** Ends the worker; whatever was waiting on it fails. */
  stop(): void;
}

export const startModelWorker = (
  task: "automatic-speech-recognition" | "text-to-speech" | "turn-end",
  model: string
): ModelWorker => {
  const label =
    task === "text-to-speech"
      ? "speak"
      : task === "turn-end"
        ? "turn"
        : "listen";
  const worker = new Worker(new URL("./model-worker.ts", import.meta.url), {
    type: "module",
    name: `voice-${label}`,
  });
  let next = 0;
  let broken: Error | null = null;
  let crashed!: (error: Error) => void;
  const failed = new Promise<Error>((resolve) => (crashed = resolve));
  const waiting = new Map<
    number,
    { resolve: (done: Done) => void; reject: (error: Error) => void }
  >();
  const fail = (error: Error) => {
    broken = error;
    for (const entry of waiting.values()) entry.reject(error);
    waiting.clear();
  };
  worker.onmessage = (event: MessageEvent) => {
    const message = event.data as
      | { type: "fetch"; id: number; url: string }
      | ({ type: "done"; id: number } & Done)
      | { type: "failed"; id: number; error: string };
    if (message.type === "fetch") {
      void fetchVoiceModel(message.url)
        .then(async (response) => ({
          status: response.status,
          data: response.ok ? await response.arrayBuffer() : null,
        }))
        .catch(() => ({ status: 500, data: null }))
        .then(({ status, data }) =>
          worker.postMessage(
            { type: "fetched", id: message.id, status, data },
            data == null ? [] : [data]
          )
        );
      return;
    }
    const entry = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.type === "done") entry?.resolve(message);
    else entry?.reject(new Error(message.error));
  };
  worker.onerror = () => {
    console.warn(`[voice] the ${label} worker failed`);
    const error = new Error(`the ${label} worker failed`);
    fail(error);
    crashed(error);
  };
  const ask = (
    message: Record<string, unknown>,
    transfer: Transferable[] = []
  ) =>
    new Promise<Done>((resolve, reject) => {
      if (broken != null) {
        reject(broken);
        return;
      }
      if (waiting.size >= 4) {
        reject(new Error("Voice worker overloaded"));
        return;
      }
      const id = ++next;
      waiting.set(id, { resolve, reject });
      worker.postMessage({ ...message, id }, transfer);
    });
  return {
    ready: ask({ type: "load", task, model }).then(() => undefined),
    failed,
    asr: async (samples) => {
      const copy = samples.slice();
      const done = await ask({ type: "asr", samples: copy }, [copy.buffer]);
      return done.text ?? "";
    },
    tts: async (text) => {
      const done = await ask({ type: "tts", text });
      if (done.audio == null) throw new Error("no sound");
      return { audio: done.audio, rate: done.rate ?? 16000 };
    },
    turnEnd: async (samples) => {
      const copy = samples.slice();
      const done = await ask({ type: "turn-end", samples: copy }, [
        copy.buffer,
      ]);
      if (done.probability == null) throw new Error("no answer");
      return done.probability;
    },
    stop: () => {
      worker.terminate();
      fail(new Error(`the ${label} worker stopped`));
    },
  };
};
