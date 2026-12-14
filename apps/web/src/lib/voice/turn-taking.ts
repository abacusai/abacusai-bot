/**
 * Voice mode's turn-taking, frame by frame (32 ms at 16 kHz): when the user
 * starts and stops speaking, and when they cut in while the reply is spoken.
 * Pure: the voice-activity probability and the samples come in, events go out.
 *
 * - A turn starts after `onsetFrames` frames at or above `on`; the frames
 *   just before it are kept, so the first syllable is not lost.
 * - It may end after `hangoverMs` below `off`: a tentative end. The caller
 *   transcribes what was said; a sentence that reads unfinished ("I want to
 *   book a table for…", "um") asks for `extendMs` more before the turn ends,
 *   and speech in that time continues the same turn.
 * - While the reply plays, its own voice can leak into the microphone, and
 *   the VAD hears that as speech at any level (it is speech). So a barge-in
 *   needs speech (`bargeOn`) that is also `bargeMarginDb` louder than the
 *   leak, whose level is learned from the last `echoWindowFrames` frames of
 *   the reply (the 90th percentile). Such frames count up to `bargeFrames`;
 *   one that falls short counts one down (a word's quiet edge does not
 *   restart it). While the count is up, its frames are kept out of the leak's
 *   level, so the user talking never raises the bar they must clear; if it
 *   falls back to none, they were the leak after all and are learned.
 * - A turn waiting out its extension when the reply plays again is over (the
 *   reply goes on only when nothing was heard): from then on the same rule
 *   holds, and only a barge-in starts a turn.
 */
export const FRAME_SAMPLES = 512;
export const FRAME_MS = 32;

export interface TurnTakingOptions {
  on: number;
  off: number;
  onsetFrames: number;
  hangoverMs: number;
  extendMs: number;
  prerollFrames: number;
  bargeOn: number;
  bargeFrames: number;
  bargeMarginDb: number;
  echoWindowFrames: number;
}

export const DEFAULT_TURN_TAKING: TurnTakingOptions = {
  on: 0.5,
  off: 0.35,
  onsetFrames: 3,
  hangoverMs: 400,
  extendMs: 900,
  prerollFrames: 10,
  bargeOn: 0.8,
  bargeFrames: 6,
  bargeMarginDb: 9,
  echoWindowFrames: 47,
};

export type TurnEvent =
  | { type: "speech-start" }
  /** Quiet for `hangoverMs`: what was said so far, to transcribe; `id` settles it. */
  | { type: "pause"; id: number; audio: Float32Array }
  /** The turn is over: `audio` is all of it. */
  | { type: "end"; audio: Float32Array }
  /** The user cut in while the reply played. */
  | { type: "barge-in" };

type Phase = "waiting" | "speaking" | "paused" | "extended";

export class TurnTaking {
  #phase: Phase = "waiting";
  #onset = 0;
  #quiet = 0;
  #barge = 0;
  /** Levels held out of the leak's while a barge-in builds. */
  #held: number[] = [];
  /** The latest pause: only its transcript may settle the turn. */
  #pauseId = 0;
  /** Loudness of the reply's recent frames that were not the user (dB). */
  #echo: number[] = [];
  #preroll: Float32Array[] = [];
  #audio: Float32Array[] = [];
  constructor(readonly options: TurnTakingOptions = DEFAULT_TURN_TAKING) {}

  get phase(): Phase {
    return this.#phase;
  }

  /** One frame. `playing`: the reply's voice is playing now. */
  frame(
    probability: number,
    samples: Float32Array,
    playing = false
  ): TurnEvent[] {
    const o = this.options;
    // A turn waiting out its extension while the reply plays: the reply went
    // on because nothing was heard (a cough), so that turn is over, and the
    // reply's own voice must not continue it.
    if (playing && this.#phase === "extended") this.#reset();
    // The reply's sound never overrides a turn already in progress: the
    // user's words are followed to their pause as usual.
    if (playing && this.#phase === "waiting") {
      // Kept while it plays: a cut-in turn starts with the words that cut in.
      this.#preroll.push(samples);
      if (this.#preroll.length > o.prerollFrames + o.bargeFrames)
        this.#preroll.shift();
      // Its own voice must not start a turn; only speech clearly louder than it cuts in.
      const level = decibels(samples);
      const echo = percentile(this.#echo, 0.9);
      const user =
        probability >= o.bargeOn &&
        this.#echo.length >= Math.min(16, o.echoWindowFrames) &&
        level >= echo + o.bargeMarginDb;
      if (user) this.#barge++;
      else if (this.#barge > 0) {
        this.#barge--;
        this.#held.push(level);
        if (this.#barge === 0) this.#learn(this.#held.splice(0));
      } else this.#learn([level]);
      if (this.#barge < o.bargeFrames) return [];
      this.#barge = 0;
      this.#held = [];
      this.#echo = [];
      const heard = this.#preroll;
      this.#reset();
      this.#audio = heard;
      this.#phase = "speaking";
      return [{ type: "barge-in" }, { type: "speech-start" }];
    }
    this.#barge = 0;
    this.#held = [];
    this.#echo = [];
    if (this.#phase === "waiting") {
      this.#preroll.push(samples);
      if (this.#preroll.length > o.prerollFrames) this.#preroll.shift();
      this.#onset = probability >= o.on ? this.#onset + 1 : 0;
      if (this.#onset < o.onsetFrames) return [];
      this.#phase = "speaking";
      this.#audio = [...this.#preroll];
      this.#preroll = [];
      this.#quiet = 0;
      return [{ type: "speech-start" }];
    }
    this.#audio.push(samples);
    if (probability >= o.on) {
      // Speech again: a pause or an extension continues the same turn.
      this.#quiet = 0;
      if (this.#phase !== "speaking") this.#phase = "speaking";
      return [];
    }
    if (probability < o.off) this.#quiet++;
    const quietMs = this.#quiet * FRAME_MS;
    if (this.#phase === "speaking" && quietMs >= o.hangoverMs) {
      this.#phase = "paused";
      return [{ type: "pause", id: ++this.#pauseId, audio: this.#joined() }];
    }
    if (this.#phase === "extended" && quietMs >= o.hangoverMs + o.extendMs)
      return [this.#end()];
    return [];
  }

  /** The leak's level learns these frames (the last `echoWindowFrames`). */
  #learn(levels: readonly number[]): void {
    this.#echo.push(...levels);
    const over = this.#echo.length - this.options.echoWindowFrames;
    if (over > 0) this.#echo.splice(0, over);
  }

  /**
   * After pause `id`: its words read finished (end now) or not (wait
   * `extendMs` more). A pause the user has talked past since is ignored.
   */
  settle(id: number, finished: boolean): TurnEvent[] {
    if (this.#phase !== "paused" || id !== this.#pauseId) return [];
    if (finished) return [this.#end()];
    this.#phase = "extended";
    return [];
  }

  /** Back to waiting, nothing kept (a reply starts, voice mode stops). */
  #reset(): void {
    this.#phase = "waiting";
    this.#onset = 0;
    this.#quiet = 0;
    this.#preroll = [];
    this.#audio = [];
  }

  reset(): void {
    this.#reset();
    this.#barge = 0;
    this.#held = [];
  }

  #end(): TurnEvent {
    const audio = this.#joined();
    this.#reset();
    return { type: "end", audio };
  }

  #joined(): Float32Array {
    const length = this.#audio.reduce((sum, part) => sum + part.length, 0);
    const out = new Float32Array(length);
    let offset = 0;
    for (const part of this.#audio) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

/**
 * Whether a transcript reads as a finished turn, from speech recognition's
 * own punctuation: a question or an exclamation is finished, and so is a
 * sentence ending in a full stop, unless it is a lone word ("Um.", "Eh."),
 * which costs a real one-word answer only the short extension. A trailing
 * comma, dash or ellipsis, or no mark at all, is not finished.
 */
export const soundsFinished = (text: string): boolean => {
  const trimmed = text.trim();
  if (trimmed === "" || /(?:\.\.\.|…|[,;:\-–—])["'”’)\]]*$/u.test(trimmed))
    return false;
  if (/[?!]["'”’)\]]*$/u.test(trimmed)) return true;
  if (!/\.["'”’)\]]*$/u.test(trimmed)) return false;
  return trimmed.split(/\s+/).length > 1;
};

/** A frame's loudness in dB (full scale). */
const decibels = (samples: Float32Array): number => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return 10 * Math.log10(sum / Math.max(1, samples.length) + 1e-12);
};

const percentile = (values: readonly number[], p: number): number => {
  if (values.length === 0) return -Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
};
