/**
 * Voice mode's English voice: sentences in, sound out, one after another,
 * stoppable at once when the user cuts in. Two kinds:
 *
 * - "system": the computer's own English voice (speechSynthesis): good on
 *   macOS and Windows, often none on Linux, and played outside the page.
 * - "app": a voice played by the page, so the browser's echo cancellation
 *   hears it: the cloud voice (voice-mode.ts), or the in-app MMS voice
 *   (VITS) in a worker, offline after a one-time download.
 *
 * The system's voice when it has an English one (no cost to the page), else
 * the app's (the owner's choice, voice-mode-plan.md).
 */

export type VoiceKind = "system" | "app";

/** A voice played in the page: a sentence's sound, in pieces as they are made; `signal` ends it. */
export type Synth = (
  text: string,
  signal: AbortSignal
) => AsyncIterable<{ audio: Float32Array; rate: number }>;

/**
 * A sentence's sound being made: what has come so far (kept, so a held
 * sentence plays again from its start), and whether it is all there.
 */
class Sound {
  readonly chunks: { audio: Float32Array; rate: number }[] = [];
  done = false;
  error: unknown = null;
  readonly abort = new AbortController();
  #wake: () => void = () => undefined;

  constructor(
    made: AsyncIterable<{ audio: Float32Array; rate: number }>,
    deadline?: number
  ) {
    // Cancel only before any audio arrives. Even an unresponsive transport
    // cannot delay the local voice or play a second copy after the switch.
    const timer =
      deadline == null
        ? undefined
        : setTimeout(
            () => {
              if (this.done || this.chunks.length) return;
              this.done = true;
              this.abort.abort();
              this.#wake();
            },
            Math.max(0, deadline - performance.now())
          );
    this.abort.signal.addEventListener("abort", () => clearTimeout(timer), {
      once: true,
    });
    void (async () => {
      try {
        for await (const chunk of made) {
          if (this.abort.signal.aborted) return;
          clearTimeout(timer);
          this.chunks.push(chunk);
          this.#wake();
        }
      } catch (error) {
        this.error = error;
      }
      clearTimeout(timer);
      this.done = true;
      this.#wake();
    })();
  }

  /** Until more has come, or it is all there. */
  more(): Promise<void> {
    return new Promise((resolve) => (this.#wake = resolve));
  }
}

export const systemEnglishVoice = (): SpeechSynthesisVoice | undefined =>
  typeof speechSynthesis === "undefined"
    ? undefined
    : speechSynthesis
        .getVoices()
        .find((voice) => voice.lang.toLowerCase().startsWith("en"));

/**
 * The system's English voice when it has one, else the app's. The browser
 * may list its voices only a moment after the page asks (an empty list,
 * then `voiceschanged`), so an empty list is given up to a second.
 */
export const chooseVoice = async (): Promise<VoiceKind> => {
  if (typeof speechSynthesis === "undefined") return "app";
  if (speechSynthesis.getVoices().length === 0)
    await new Promise<void>((resolve) => {
      const done = () => {
        speechSynthesis.removeEventListener("voiceschanged", done);
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(done, 1000);
      speechSynthesis.addEventListener("voiceschanged", done);
    });
  return systemEnglishVoice() != null ? "system" : "app";
};

export interface Speaker {
  /** Queue a sentence; it is said after those before it. */
  say(sentence: string): void;
  /** Stop now and drop the queue (the user cut in). */
  stop(): void;
  /**
   * Quiet now, keeping the queue (the user started talking): what was being
   * said is said again from its start on release.
   */
  hold(): void;
  /** Go on after a hold (it was not the user's turn after all). */
  release(): void;
  /** Quieter at once while the user may be cutting in (true), or back to full. */
  duck(on: boolean): void;
  /** Sound is playing, or about to (queued). */
  busy(): boolean;
  /**
   * Sound is coming out now, or ended less than ECHO_TAIL_MS ago (its echo
   * is still reaching the microphone); not a piece still being made.
   */
  sounding(): boolean;
  /** When the first sound of this reply started, for latency. */
  firstSoundAt(): number | null;
  /**
   * What the user heard of it: each sentence that played to its end, and
   * the words of the one playing up to now (by its time).
   */
  heard(): string;
  /** Called each time the queue runs dry. */
  onIdle(callback: () => void): void;
}

/** How long a sound's echo still reaches the microphone after it ends (output and capture latency, the room). */
export const ECHO_TAIL_MS = 400;

/**
 * A sound that stops (the user cut in) fades out over this long: cut at
 * once, a wave ends mid-cycle with a click. Short enough to hear as at once.
 */
export const FADE_MS = 60;
/** How loud a ducked reply is: still heard, clearly giving way. */
const DUCKED = 0.2;

interface Piece {
  text: string;
  /** The in-app voice's sound, asked for when the piece is next or playing. */
  sound: Sound | null;
}

export const createSpeaker = (
  /**
   * The in-app voice; null says it with the system's. Read for each piece, so
   * a voice that breaks mid-reply hands the rest to the system's.
   */
  voice: () => Synth | null,
  /** Made on the click that started voice mode: a later one may stay muted. */
  context: AudioContext,
  firstAudioDeadline?: number
): Speaker => {
  const queue: Piece[] = [];
  let current: Piece | null = null;
  let running = false;
  let held = false;
  let generation = 0;
  let firstSound: number | null = null;
  let idle: () => void = () => undefined;
  const sources = new Set<AudioBufferSourceNode>();
  /** What the in-app voice plays through: a fresh one after each fade out. */
  let out: GainNode | null = null;
  const output = (): GainNode => {
    if (out == null) {
      out = context.createGain();
      out.connect(context.destination);
    }
    return out;
  };
  /** Each sentence that made a sound: when, until when it is planned to, and whether it played to its end. */
  const played_ = new Map<
    Piece,
    { start: number; end: number; whole: boolean }
  >();
  let sounding = false;
  let endedAt = -Infinity;
  const ended = () => {
    if (sounding) endedAt = performance.now();
    sounding = false;
  };

  /** The sentence's sound, each piece as it comes, back to back. */
  const playApp = async (piece: Piece, mine: number) => {
    const sound = piece.sound!;
    const asked = performance.now();
    if (context.state === "suspended") await context.resume();
    let at = 0;
    let played = 0;
    let last: AudioBufferSourceNode | null = null;
    for (;;) {
      if (mine !== generation) return;
      for (; played < sound.chunks.length; played++) {
        const { audio, rate } = sound.chunks[played]!;
        const buffer = context.createBuffer(1, audio.length, rate);
        buffer.getChannelData(0).set(audio);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(output());
        source.onended = () => sources.delete(source);
        // Back to back; after a gap in what came, from now.
        at = Math.max(at, context.currentTime + 0.02);
        source.start(at);
        at += buffer.duration;
        sources.add(source);
        last = source;
        played_.set(piece, {
          start: played_.get(piece)?.start ?? performance.now(),
          end: performance.now() + (at - context.currentTime) * 1000,
          whole: false,
        });
        if (played === 0) {
          firstSound ??= performance.now();
          sounding = true;
          console.info(
            `[voice] said ${piece.text.length} chars, first sound ${Math.round(performance.now() - asked)} ms after its turn`
          );
        }
      }
      if (sound.done) break;
      await sound.more();
    }
    if (last == null) throw sound.error ?? new Error("no sound");
    const end = last;
    await new Promise<void>((resolve) => {
      if (!sources.has(end)) resolve();
      else
        end.onended = () => {
          sources.delete(end);
          resolve();
        };
    });
    if (mine === generation) {
      ended();
      played_.get(piece)!.whole = true;
    }
  };

  const playSystem = (piece: Piece, mine: number) =>
    new Promise<void>((resolve) => {
      if (mine !== generation || typeof speechSynthesis === "undefined") {
        resolve();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(piece.text);
      const voice = systemEnglishVoice();
      if (voice != null) utterance.voice = voice;
      utterance.lang = voice?.lang ?? "en";
      utterance.onstart = () => {
        firstSound ??= performance.now();
        sounding = true;
        // The system's voice gives no length: half of it counts as heard.
        played_.set(piece, {
          start: performance.now(),
          end: performance.now(),
          whole: false,
        });
      };
      utterance.onerror = () => {
        ended();
        resolve();
      };
      utterance.onend = () => {
        if (mine === generation && played_.has(piece))
          played_.get(piece)!.whole = true;
        ended();
        resolve();
      };
      speechSynthesis.speak(utterance);
    });

  const run = async () => {
    if (running || held) return;
    running = true;
    const mine = generation;
    while (queue.length > 0 && mine === generation) {
      current = queue.shift()!;
      // The in-app voice makes the next piece's sound while this one plays;
      // only one ahead, so a reply cut short leaves the voice nothing to finish.
      prepare(current);
      if (queue[0] != null) prepare(queue[0]);
      try {
        await (current.sound != null
          ? playApp(current, mine)
          : playSystem(current, mine));
      } catch {
        // Not made in the page (the cloud voice failed, no stand-in): the
        // system's voice says it; with none, one sentence is not said, and
        // the reply is still written in the chat.
        if (mine !== generation) return;
        if (current.sound?.abort.signal.aborted)
          console.info("[voice] first audio late, using system English");
        else console.warn("[voice] could not say a sentence");
        if (current.sound != null && systemEnglishVoice() != null)
          await playSystem(current, mine);
      }
      if (mine === generation) current = null;
    }
    if (mine !== generation) return;
    running = false;
    idle();
  };

  const prepare = (piece: Piece) => {
    const synth = voice();
    if (synth == null || piece.sound != null) return;
    const abort = new AbortController();
    const deadline = firstAudioDeadline;
    firstAudioDeadline = undefined;
    if (deadline != null && performance.now() >= deadline) return;
    piece.sound = new Sound(synth(piece.text, abort.signal), deadline);
    piece.sound.abort.signal.addEventListener("abort", () => abort.abort());
  };

  /** Whatever is sounding fades out and stops; the loop that played it ends. */
  const silence = () => {
    generation++;
    running = false;
    ended();
    const now = context.currentTime;
    const until = now + FADE_MS / 1000;
    if (out != null) {
      // From where it is now down to none: what plays next has its own.
      out.gain.cancelScheduledValues(now);
      out.gain.setValueAtTime(out.gain.value, now);
      out.gain.linearRampToValueAtTime(0, until);
      const faded = out;
      setTimeout(() => faded.disconnect(), FADE_MS + 50);
      out = null;
    }
    for (const source of sources)
      try {
        source.stop(until);
      } catch {
        /* already stopped */
      }
    sources.clear();
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
  };

  return {
    say(text) {
      // Nothing to say (a lone dash or quote): the model fails on no letters.
      if (!/[\p{L}\p{N}]/u.test(text)) return;
      queue.push({ text, sound: null });
      // The one after the piece playing now starts its sound at once.
      if (running && queue.length === 1) prepare(queue[0]!);
      void run();
    },
    stop() {
      silence();
      held = false;
      // Every sound still being made ends: its calls are not paid for.
      current?.sound?.abort.abort();
      for (const piece of queue) piece.sound?.abort.abort();
      current = null;
      queue.length = 0;
    },
    hold() {
      if (held) return;
      held = true;
      if (current != null) queue.unshift(current);
      current = null;
      silence();
    },
    duck(on) {
      if (out == null) return;
      const now = context.currentTime;
      out.gain.cancelScheduledValues(now);
      out.gain.setValueAtTime(out.gain.value, now);
      out.gain.linearRampToValueAtTime(on ? DUCKED : 1, now + FADE_MS / 1000);
    },
    release() {
      if (!held) return;
      held = false;
      if (queue.length > 0) void run();
      else idle();
    },
    busy: () => running || queue.length > 0,
    sounding: () => sounding || performance.now() - endedAt < ECHO_TAIL_MS,
    firstSoundAt: () => firstSound,
    heard() {
      const now = performance.now();
      return [...played_]
        .map(([piece, { start, end, whole }]) => {
          if (whole) return piece.text;
          const words = piece.text.split(/\s+/);
          const part =
            end > start ? Math.min(1, (now - start) / (end - start)) : 0.5;
          const kept = words.slice(0, Math.floor(words.length * part));
          return kept.length > 0 ? `${kept.join(" ")}…` : "";
        })
        .filter(Boolean)
        .join(" ");
    },
    onIdle(callback) {
      idle = callback;
    },
  };
};
