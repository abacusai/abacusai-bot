/**
 * Voice mode's lines kept made in the cloud voice the user picked: the
 * actions' own ("On it.", "Let me check."), said the moment an action
 * arrives; and the settings' sample of each voice.
 */
import type { VoiceName } from "@abacus-ai/contract/voice";

import type { Transport } from "#renderer/data/transport";

import { ACTION_LINES } from "./voice-layer";

/** Lines said often enough to keep made: the actions' own. */
export const ACK_LINES: ReadonlySet<string> = new Set(
  Object.values(ACTION_LINES)
);
export type Clip = { audio: Float32Array; rate: number }[];
/** Their sound in each cloud voice, made once for this window. */
const CLIPS = new Map<string, Clip>();
const clipKey = (voice: VoiceName, text: string): string => `${voice}:${text}`;

/** A cold acknowledgment streams just like ordinary speech. Keep it only
 * after a successful end, never cache arbitrary replies or a partial clip. */
export const cachedAck = (voice: VoiceName, text: string) =>
  ACK_LINES.has(text) ? CLIPS.get(clipKey(voice, text)) : undefined;
export function rememberAck(voice: VoiceName, text: string, clip: Clip): void {
  if (
    ACK_LINES.has(text) &&
    clip.length &&
    !soundTooLong(
      text,
      clip.reduce((n, c) => n + c.audio.length / c.rate, 0)
    )
  )
    CLIPS.set(clipKey(voice, text), clip);
}

/** Letters that take about as long to say as a short word (CJK, kana, Hangul). */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/**
 * True when a sentence's sound runs well past what its text takes to say:
 * the voice said words that are not in the text (an instruction sent along
 * with it, 16 Dec). About 15 letters a second; plain text measured at most
 * 0.7 s past that, a spoken instruction about 3 s.
 */
export const soundTooLong = (text: string, seconds: number): boolean =>
  seconds - (text.length + 1.5 * (text.match(WIDE)?.length ?? 0)) / 15 > 1.5;

/** A sentence's whole sound in a cloud voice, or null when none came. */
const cloudClip = async (
  transport: Transport,
  voice: VoiceName,
  text: string,
  signal: AbortSignal
): Promise<Clip | null> => {
  const made: Clip = [];
  for await (const event of await transport.client.voice.speak(
    {
      text,
      voice,
    },
    { signal }
  )) {
    if (event.type === "audio") {
      const pcm = new Int16Array(event.data.slice().buffer);
      made.push({
        audio: Float32Array.from(pcm, (sample) => sample / 32768),
        rate: event.rate,
      });
    } else if (event.type === "failed") return null;
  }
  const seconds = made.reduce(
    (sum, chunk) => sum + chunk.audio.length / chunk.rate,
    0
  );
  return made.length > 0 && !soundTooLong(text, seconds) ? made : null;
};

// Only stock lines and the explicit sample are cached. Never cache free speech.
const pending = new Map<
  string,
  { promise: Promise<Clip | null>; abort: AbortController; users: number }
>();
export const stockClip = async (
  transport: Transport,
  voice: VoiceName,
  text: string,
  signal: AbortSignal
): Promise<Clip | null> => {
  signal.throwIfAborted();
  const key = clipKey(voice, text);
  const cached = CLIPS.get(key);
  if (cached) return cached;
  let job = pending.get(key);
  if (!job) {
    const abort = new AbortController();
    const promise = cloudClip(transport, voice, text, abort.signal)
      .then((clip) => {
        if (clip && !abort.signal.aborted) CLIPS.set(key, clip);
        return clip;
      })
      .finally(() => {
        if (pending.get(key)?.abort === abort) pending.delete(key);
      });
    job = { promise, abort, users: 0 };
    pending.set(key, job);
  }
  job.users++;
  const release = () => {
    if (--job.users === 0 && pending.get(key) === job) {
      pending.delete(key);
      job.abort.abort();
    }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    return await job.promise;
  } finally {
    signal.removeEventListener("abort", release);
    if (!signal.aborted) release();
  }
};

/** What the settings' sample says. */
export const VOICE_SAMPLE = "Hi, this is how I sound when we talk.";

/** A line said in `voice`, for the settings' sample. */
export const sayVoiceSample = async (
  transport: Transport,
  voice: VoiceName,
  text: string
): Promise<void> => {
  const clip = await stockClip(
    transport,
    voice,
    text,
    new AbortController().signal
  );
  if (clip == null) throw new Error("no sound");
  const output = new AudioContext();
  let at = output.currentTime + 0.05;
  for (const chunk of clip) {
    const buffer = output.createBuffer(1, chunk.audio.length, chunk.rate);
    buffer.copyToChannel(chunk.audio as Float32Array<ArrayBuffer>, 0);
    const source = output.createBufferSource();
    source.buffer = buffer;
    source.connect(output.destination);
    source.start(at);
    at += buffer.duration;
  }
  setTimeout(() => void output.close(), (at - output.currentTime + 0.5) * 1000);
};
