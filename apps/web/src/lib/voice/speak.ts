/**
 * Voice mode's English voice: sentences in, sound out, one after another,
 * stoppable at once when the user cuts in. Two kinds:
 *
 * - "system": the computer's own English voice (speechSynthesis): good on
 *   macOS and Windows, often none on Linux, and played outside the page.
 * - "app": the in-app MMS voice (VITS), in a worker the voice loop owns:
 *   offline and free after a one-time download, the same on every system,
 *   and played by the page, so the browser's echo cancellation hears it.
 *
 * The system's voice when it has an English one (no cost to the page), else
 * the app's (the owner's choice, voice-mode-plan.md).
 */

export type VoiceKind = "system" | "app";

/** The in-app voice: a sentence's sound. */
export type Synth = (
  text: string
) => Promise<{ audio: Float32Array; rate: number }>;

const systemEnglishVoice = (): SpeechSynthesisVoice | undefined =>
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
  /** Sound is playing, or about to (queued). */
  busy(): boolean;
  /** When the first sound of this reply started, for latency. */
  firstSoundAt(): number | null;
  /** Called each time the queue runs dry. */
  onIdle(callback: () => void): void;
}

export const createSpeaker = (
  /** The in-app voice; null says it with the system's. */
  synth: Synth | null,
  /** Made on the click that started voice mode: a later one may stay muted. */
  context: AudioContext
): Speaker => {
  const queue: string[] = [];
  let running = false;
  let generation = 0;
  let firstSound: number | null = null;
  let idle: () => void = () => undefined;
  let source: AudioBufferSourceNode | null = null;

  const playApp = async (synth: Synth, text: string, mine: number) => {
    // Nothing to say (a lone dash or quote): the model fails on no letters.
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const started = performance.now();
    const { audio, rate } = await synth(text);
    console.info(
      `[voice] said ${text.length} chars in ${Math.round(performance.now() - started)} ms (${(audio.length / rate).toFixed(1)} s of sound)`
    );
    if (mine !== generation) return;
    if (context.state === "suspended") await context.resume();
    const buffer = context.createBuffer(1, audio.length, rate);
    buffer.getChannelData(0).set(audio);
    await new Promise<void>((resolve) => {
      source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      source.onended = () => resolve();
      firstSound ??= performance.now();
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
      };
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      speechSynthesis.speak(utterance);
    });

  const run = async () => {
    if (running) return;
    running = true;
    const mine = generation;
    while (queue.length > 0 && mine === generation) {
      const text = queue.shift()!;
      try {
        await (synth != null
          ? playApp(synth, text, mine)
          : playSystem(text, mine));
      } catch (error) {
        // One sentence not said; the reply is still written in the chat.
        console.warn("[voice] could not say a sentence", error);
      }
    }
    running = false;
    if (mine === generation) idle();
  };

  return {
    say(sentence) {
      // The in-app voice holds the page while it works: a long sentence goes
      // in clause-sized pieces, so listening (and a cut-in) runs between them.
      queue.push(...(synth != null ? clauses(sentence) : [sentence]));
      void run();
    },
    stop() {
      generation++;
      queue.length = 0;
      running = false;
      try {
        source?.stop();
      } catch {
        /* already stopped */
      }
      if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    },
    busy: () => running || queue.length > 0,
    firstSoundAt: () => firstSound,
    onIdle(callback) {
      idle = callback;
    },
  };
};

/** A sentence in pieces of about `max` characters, cut after , ; : or a dash. */
export const clauses = (sentence: string, max = 60): string[] => {
  if (sentence.length <= max) return [sentence];
  const out: string[] = [];
  let current = "";
  for (const piece of sentence.split(/(?<=[,;:—–])\s+/u)) {
    if (current !== "" && current.length + piece.length + 1 > max) {
      out.push(current);
      current = piece;
    } else current = current === "" ? piece : `${current} ${piece}`;
  }
  if (current !== "") out.push(current);
  return out;
};
