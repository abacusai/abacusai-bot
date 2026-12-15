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

/** The in-app voice: a sentence's sound. */
export type Synth = (
  text: string
) => Promise<{ audio: Float32Array; rate: number }>;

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
  /** Sound is playing, or about to (queued). */
  busy(): boolean;
  /**
   * Sound is coming out now, or ended less than ECHO_TAIL_MS ago (its echo
   * is still reaching the microphone); not a piece still being made.
   */
  sounding(): boolean;
  /** When the first sound of this reply started, for latency. */
  firstSoundAt(): number | null;
  /** Called each time the queue runs dry. */
  onIdle(callback: () => void): void;
}

/** How long a sound's echo still reaches the microphone after it ends (output and capture latency, the room). */
export const ECHO_TAIL_MS = 400;

interface Piece {
  text: string;
  /** The in-app voice's sound, asked for when the piece is next or playing. */
  sound: Promise<{ audio: Float32Array; rate: number }> | null;
}

export const createSpeaker = (
  /**
   * The in-app voice; null says it with the system's. Read for each piece, so
   * a voice that breaks mid-reply hands the rest to the system's.
   */
  voice: () => Synth | null,
  /** Made on the click that started voice mode: a later one may stay muted. */
  context: AudioContext
): Speaker => {
  const queue: Piece[] = [];
  let current: Piece | null = null;
  let running = false;
  let held = false;
  let generation = 0;
  let firstSound: number | null = null;
  let idle: () => void = () => undefined;
  let source: AudioBufferSourceNode | null = null;
  let sounding = false;
  let endedAt = -Infinity;
  const ended = () => {
    if (sounding) endedAt = performance.now();
    sounding = false;
  };

  const playApp = async (piece: Piece, mine: number) => {
    const started = performance.now();
    const { audio, rate } = await piece.sound!;
    console.info(
      `[voice] said ${piece.text.length} chars, ready ${Math.round(performance.now() - started)} ms after its turn (${(audio.length / rate).toFixed(1)} s of sound)`
    );
    if (mine !== generation) return;
    if (context.state === "suspended") await context.resume();
    if (mine !== generation) return;
    const buffer = context.createBuffer(1, audio.length, rate);
    buffer.getChannelData(0).set(audio);
    await new Promise<void>((resolve) => {
      source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => {
        ended();
        resolve();
      };
      firstSound ??= performance.now();
      sounding = true;
      source.start();
    });
  };

  const playSystem = (text: string, mine: number) =>
    new Promise<void>((resolve) => {
      if (mine !== generation || typeof speechSynthesis === "undefined") {
        resolve();
        return;
      }
      const utterance = new SpeechSynthesisUtterance(text);
      const voice = systemEnglishVoice();
      if (voice != null) utterance.voice = voice;
      utterance.lang = voice?.lang ?? "en";
      utterance.onstart = () => {
        firstSound ??= performance.now();
        sounding = true;
      };
      utterance.onend = utterance.onerror = () => {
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
          : playSystem(current.text, mine));
      } catch (error) {
        // Not made in the page (the cloud voice failed, no stand-in): the
        // system's voice says it; with none, one sentence is not said, and
        // the reply is still written in the chat.
        console.warn("[voice] could not say a sentence", error);
        if (current.sound != null && systemEnglishVoice() != null)
          await playSystem(current.text, mine);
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
    piece.sound = synth(piece.text);
    piece.sound.catch(() => undefined);
  };

  /** Whatever is sounding stops; the loop that played it ends. */
  const silence = () => {
    generation++;
    running = false;
    ended();
    try {
      source?.stop();
    } catch {
      /* already stopped */
    }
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
    release() {
      if (!held) return;
      held = false;
      if (queue.length > 0) void run();
      else idle();
    },
    busy: () => running || queue.length > 0,
    sounding: () => sounding || performance.now() - endedAt < ECHO_TAIL_MS,
    firstSoundAt: () => firstSound,
    onIdle(callback) {
      idle = callback;
    },
  };
};
