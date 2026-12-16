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
 *   the reply (the 90th percentile), kept from one sentence to the next; no
 *   one cuts in on its level until that many are learned, so the moment
 *   before its sound reaches the microphone is never taken for it. Where
 *   echo cancelling removes the leak, its level is the room's, and a voice
 *   clears it at once. Such frames count up to `bargeFrames`;
 *   one that falls short counts one down (a word's quiet edge does not
 *   restart it). While the count is up, its frames are kept out of the leak's
 *   level, so the user talking never raises the bar they must clear; if it
 *   falls back to none, they were the leak after all and are learned.
 *   From `duckFrames` on the reply is ducked (quieter at once, before the
 *   cut decides), and back to full if the count falls to none.
 * - Where echo cancelling takes the reply out (`duckOnSpeech`), speech under
 *   it is almost always the user: a stretch starting ducks it at once, and
 *   the caller undoes that (`unduck`) when the stretch is not theirs. After
 *   `holdMs` of it, `sustained`: the caller holds the reply and makes the
 *   turn from the stretch (`cutIn`); its pause decides, as any turn's.
 * - Speech under the reply is never lost to that bar: a stretch of it is
 *   handed out (`overheard`) every `overheardMs` and at its pause, for the
 *   caller to write down, each time whole from where it began (its latest
 *   three `overheardMs` at most: a sentence said over it), so words are
 *   never read in pieces. Words that are not the reply's own are the user:
 *   `cutIn` makes the turn from that stretch on (the reply's sound stopped),
 *   and it goes on as any turn. On a system whose echo cancelling cannot
 *   hear the reply (a voice played outside the page), this is the only way
 *   in.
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
  /** Quiet this long, before the pause: what was said is handed out early, for a reply to start on. */
  earlyMs: number;
  extendMs: number;
  prerollFrames: number;
  bargeOn: number;
  bargeFrames: number;
  duckFrames: number;
  bargeMarginDb: number;
  echoWindowFrames: number;
  overheardMs: number;
  /** With echo cancelling, this much speech under the reply holds it (`sustained`): the user is heard clean from there. */
  holdMs: number;
}

export const DEFAULT_TURN_TAKING: TurnTakingOptions = {
  on: 0.5,
  off: 0.35,
  onsetFrames: 3,
  // Smart Turn decides the end (15 Dec rig: a 300 ms gap mid-sentence is
  // talked past before its verdict, 3 of 3); a longer pause that it reads
  // finished is sent, and joined to what follows if before the reply sounds.
  hangoverMs: 250,
  earlyMs: 150,
  extendMs: 900,
  prerollFrames: 10,
  bargeOn: 0.8,
  // About 0.3 s of speech before the reply is cut: a cough or a click is shorter.
  bargeFrames: 10,
  // About 0.1 s of it: the reply goes quiet at once, and is cut at bargeFrames.
  duckFrames: 3,
  bargeMarginDb: 9,
  echoWindowFrames: 47,
  // Half a second of speech (a cut needs 0.4 s) once its lead-in is
  // counted; speech that goes on is written down again, whole.
  overheardMs: 800,
  // Echo cancelling takes the user out with the reply while both sound (16
  // Dec rig: a question under it read "The"); held, the rest of it is clean.
  holdMs: 300,
};

export type TurnEvent =
  | { type: "speech-start" }
  | { type: "segment"; audio: Float32Array }
  /** Quiet for `hangoverMs`: what was said so far, to transcribe; `id` settles it. */
  | { type: "pause"; id: number; audio: Float32Array }
  /** Quiet for `earlyMs`: what was said so far, for a reply to start on before the pause. */
  | { type: "early"; audio: Float32Array }
  /** Speech again after `early` (before or after the pause): a reply started on it is not wanted. */
  | { type: "resumed" }
  /** The turn is over: `audio` is all of it. */
  | { type: "end"; audio: Float32Array }
  /** The user cut in while the reply played. */
  | { type: "barge-in" }
  /** Maybe the user, over the reply: it goes quiet until `unduck` or the cut. */
  | { type: "duck" }
  | { type: "unduck" }
  /** Speech while the reply played, from frame `from`: the reply's own, or the user (then `cutIn(from)`). */
  | { type: "overheard"; from: number; audio: Float32Array; speechMs: number }
  /** `holdMs` of speech under the reply, from frame `from` (echo cancelling on): hold it, and `cutIn(from)`. */
  | { type: "sustained"; from: number };

type Phase = "waiting" | "speaking" | "paused" | "extended";

export class TurnTaking {
  /** Echo cancelling is on: speech starting under the reply ducks it. */
  duckOnSpeech = false;
  #phase: Phase = "waiting";
  /** `early` was handed out in this quiet: speech again is `resumed`. */
  #early = false;
  #onset = 0;
  #quiet = 0;
  #barge = 0;
  /** The reply is ducked, and by what: speech louder than its leak, or any speech (`duckOnSpeech`). */
  #ducked: "loud" | "speech" | null = null;
  /** Levels held out of the leak's while a barge-in builds. */
  #held: number[] = [];
  /** The latest pause: only its transcript may settle the turn. */
  #pauseId = 0;
  /** Loudness of the reply's recent frames that were not the user (dB). */
  #echo: number[] = [];
  #preroll: Float32Array[] = [];
  #audio: Float32Array[] = [];
  /** Frames counted, for `overheard` stretches to name where they start. */
  #frameNo = 0;
  /** While the reply plays: its last seconds of frames, and the stretch of speech being heard. */
  #heard: { n: number; samples: Float32Array }[] = [];
  #stretch: number | null = null;
  #stretchOnset = 0;
  /** The frame the stretch was last handed out at (or the one before it began). */
  #stretchTold = 0;
  #stretchQuiet = 0;
  /** Frames of the stretch the VAD heard as speech. */
  #stretchSpeech = 0;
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
    // The reply stopped while ducked: what plays next is at full again.
    if (playing || this.#ducked == null)
      return this.#step(probability, samples, playing);
    this.#ducked = null;
    return [{ type: "unduck" }, ...this.#step(probability, samples, playing)];
  }

  #step(
    probability: number,
    samples: Float32Array,
    playing: boolean
  ): TurnEvent[] {
    const o = this.options;
    const n = ++this.#frameNo;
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
        this.#echo.length >= o.echoWindowFrames &&
        level >= echo + o.bargeMarginDb;
      const duck: TurnEvent[] = [];
      if (user) this.#barge++;
      else if (this.#barge > 0) {
        this.#barge--;
        this.#held.push(level);
        if (this.#held.length > o.echoWindowFrames) this.#held.shift();
        if (this.#barge === 0) this.#learn(this.#held.splice(0));
      } else this.#learn([level]);
      if (this.#ducked == null && this.#barge >= o.duckFrames) {
        this.#ducked = "loud";
        duck.push({ type: "duck" });
      } else if (this.#ducked === "loud" && this.#barge === 0) {
        this.#ducked = null;
        duck.push({ type: "unduck" });
      }
      if (this.#barge < o.bargeFrames)
        return [...duck, ...this.#overhear(n, probability, samples)];
      this.#barge = 0;
      this.#ducked = null;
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
    this.#heard = [];
    this.#stretch = null;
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
    // 30 seconds, including preroll. Keep half a second across boundaries.
    if (this.#audio.length >= Math.floor(30000 / FRAME_MS)) {
      const audio = this.#joined();
      this.#audio = this.#audio.slice(-16);
      this.#phase = "speaking";
      this.#quiet = 0;
      this.#early = false;
      return [{ type: "segment", audio }];
    }
    if (probability >= o.on) {
      // Speech again: a pause or an extension continues the same turn.
      this.#quiet = 0;
      if (this.#phase !== "speaking") this.#phase = "speaking";
      if (!this.#early) return [];
      this.#early = false;
      return [{ type: "resumed" }];
    }
    if (probability < o.off) this.#quiet++;
    const quietMs = this.#quiet * FRAME_MS;
    if (
      this.#phase === "speaking" &&
      !this.#early &&
      quietMs >= o.earlyMs &&
      o.earlyMs < o.hangoverMs
    ) {
      this.#early = true;
      return [{ type: "early", audio: this.#joined() }];
    }
    if (this.#phase === "speaking" && quietMs >= o.hangoverMs) {
      this.#phase = "paused";
      return [{ type: "pause", id: ++this.#pauseId, audio: this.#joined() }];
    }
    if (this.#phase === "extended" && quietMs >= o.hangoverMs + o.extendMs)
      return [this.#end()];
    return [];
  }

  /** Under the reply: speech is followed in stretches, each handed out to be written down. */
  #overhear(
    n: number,
    probability: number,
    samples: Float32Array
  ): TurnEvent[] {
    const o = this.options;
    const out: TurnEvent[] = [];
    this.#heard.push({ n, samples });
    const keep = Math.ceil((4 * o.overheardMs) / FRAME_MS);
    if (this.#heard.length > keep) this.#heard.shift();
    this.#stretchOnset = probability >= o.on ? this.#stretchOnset + 1 : 0;
    if (this.#stretch == null) {
      if (this.#stretchOnset < o.onsetFrames) return out;
      this.#stretch = n - o.onsetFrames - o.prerollFrames + 1;
      this.#stretchTold = this.#stretch - 1;
      this.#stretchQuiet = 0;
      this.#stretchSpeech = o.onsetFrames - 1;
      if (this.duckOnSpeech && this.#ducked == null) {
        this.#ducked = "speech";
        out.push({ type: "duck" });
      }
    }
    if (probability >= o.on) {
      this.#stretchSpeech++;
      if (
        this.duckOnSpeech &&
        this.#stretchSpeech * FRAME_MS >= o.holdMs &&
        (this.#stretchSpeech - 1) * FRAME_MS < o.holdMs
      )
        out.push({ type: "sustained", from: this.#stretch });
    }
    if (probability >= o.on) this.#stretchQuiet = 0;
    else if (probability < o.off) this.#stretchQuiet++;
    // A long stretch (the reply's own leak, with no echo cancelling) slides:
    // only its latest part is written down each time.
    const longest = Math.ceil((3 * o.overheardMs) / FRAME_MS);
    if (n - this.#stretch + 1 > longest) this.#stretch = n - longest + 1;
    const from = this.#stretch;
    const paused = this.#stretchQuiet * FRAME_MS >= o.hangoverMs;
    if (!paused && (n - this.#stretchTold) * FRAME_MS < o.overheardMs)
      return out;
    // Handed out whole, from where it started: speech that goes on is handed
    // out again, longer, so its words are never read in pieces.
    this.#stretchTold = n;
    if (paused) this.#stretch = null;
    const speechMs = this.#stretchSpeech * FRAME_MS;
    out.push({ type: "overheard", from, audio: this.#since(from), speechMs });
    return out;
  }

  #since(from: number): Float32Array {
    const parts = this.#heard.filter((frame) => frame.n >= from);
    const out = new Float32Array(parts.length * FRAME_SAMPLES);
    parts.forEach((frame, i) => out.set(frame.samples, i * FRAME_SAMPLES));
    return out;
  }

  /**
   * What was overheard from frame `from` was the user: their turn starts
   * there, with everything heard since, and goes on as any turn (the
   * caller stops the reply's sound). False when that is no longer kept.
   */
  cutIn(from: number): boolean {
    if (this.#phase !== "waiting" || this.#heard.length === 0) return false;
    const audio = this.#heard.filter((frame) => frame.n >= from);
    if (audio.length === 0) return false;
    this.#audio = audio.map((frame) => frame.samples);
    this.#heard = [];
    this.#stretch = null;
    this.#barge = 0;
    this.#ducked = null;
    this.#held = [];
    this.#echo = [];
    this.#preroll = [];
    this.#quiet = 0;
    this.#phase = "speaking";
    return true;
  }

  /** The speech that ducked the reply was not the user's: it is at full again. */
  unduck(): void {
    this.#ducked = null;
  }

  /** What the turn being spoken holds so far, for live words; null when no one is speaking. */
  soFar(): Float32Array | null {
    return this.#phase === "speaking"
      ? this.#joined(this.#audio.slice(-125))
      : null;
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
    this.#early = false;
    this.#onset = 0;
    this.#quiet = 0;
    this.#preroll = [];
    this.#audio = [];
  }

  reset(): void {
    this.#reset();
    this.#barge = 0;
    this.#ducked = null;
    this.#held = [];
    this.#echo = [];
  }

  #end(): TurnEvent {
    const audio = this.#joined();
    this.#reset();
    return { type: "end", audio };
  }

  #joined(parts = this.#audio): Float32Array {
    const length = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Float32Array(length);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

/**
 * Words a sentence does not end on: a turn that stops on one ("a table
 * for", "and", "um") is still going.
 */
const GOING_ON =
  /\b(?:a|an|the|and|or|but|so|because|if|then|than|that|to|of|for|with|at|in|on|by|from|about|into|like|my|your|our|their|his|her|its|this|these|those|is|are|was|were|be|i|we|you|they|it's|i'm|um|uh|erm|er|eh|hmm|mm|well)$/iu;

/**
 * Whether a transcript reads as a finished turn. Speech recognition's own
 * full stop is no guide (it puts one after "a table for", and none after a
 * whole question), so the words decide: a turn that stops on a comma, a
 * dash or an ellipsis, or on a word a sentence does not end on, is still
 * going; anything else is finished.
 */
export const soundsFinished = (text: string): boolean => {
  const trimmed = text.trim();
  if (trimmed === "" || /(?:\.\.\.|…|[,;:\-–—])["'”’)\]]*$/u.test(trimmed))
    return false;
  const last = trimmed.replace(/[.?!"'”’)\]]+$/u, "");
  return !GOING_ON.test(last);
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
