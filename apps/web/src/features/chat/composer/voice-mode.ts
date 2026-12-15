import {
  isWhisperModel,
  MOONSHINE_MODEL_ID,
  SPEECH_VOICE_MODEL_ID,
} from "@abacus-ai/contract/voice";
/**
 * Voice mode: talk with the chat, hear its reply, back and forth, hands free.
 *
 * The loop: the microphone's 16 kHz frames → Silero VAD → TurnTaking. A pause
 * is written down (Moonshine, English); words
 * that read finished end the turn, unfinished ones wait a little longer. The
 * turn goes out through the chat's own send, tagged `voice`. Its reply (the
 * assistant's words after this turn's user message) is spoken sentence by
 * sentence as it streams.
 *
 * Taking the floor back, one rule for every case: when the user starts
 * talking, the reply's sound holds; at their pause, words take the floor and
 * nothing (a cough, a "mm") lets the reply go on.
 * - Words before the turn was sent (a pause mid sentence, a second thought)
 *   join it: one turn.
 * - Words after it was sent: its reply is cancelled, and they are the next
 *   turn (what was sent is never sent again, so nothing it did is redone).
 * Only words take the floor: noise written down as no words does not.
 * Stop takes the floor at once, and drops the turn's words.
 *
 * One conversation: a voice turn is sent only when no run is going. A reply
 * of voice mode's own still going is cancelled first; a run the user typed
 * is waited for, never cancelled. So the turn starts at once and its reply
 * is the run its send started. A question card the reply asks is read out,
 * and what the user says next answers it. Words that could not be sent, at
 * once or later, are never dropped silently: the bar says so, and so does
 * the voice.
 *
 * Leaving the chat (or the composer going away) ends voice mode and its
 * sound, but a run it started goes on, as a typed one would; only End
 * cancels it. If the in-app voice breaks, the bar says so once and replies
 * go on in the system's voice, or in the chat only.
 *
 * Every stage is timed into the log ([voice]) for the plan's latency table.
 */
import { useEffect, useRef, useState } from "react";

import { followNotices } from "#renderer/data/queries/notices";
import type { Transport } from "#renderer/data/transport";
import { voiceModeDownloadPercent } from "#renderer/lib/voice/download-status";
import { startMicFrames, type MicFrames } from "#renderer/lib/voice/mic-frames";
import {
  startModelWorker,
  type ModelWorker,
} from "#renderer/lib/voice/model-client";
import {
  VOICE_ERROR_KEYS,
  type VoiceError,
} from "#renderer/lib/voice/operation";
import { MicrophoneError } from "#renderer/lib/voice/recorder";
import { questionLine, replyAfter } from "#renderer/lib/voice/reply";
import {
  chooseVoice,
  createSpeaker,
  systemEnglishVoice,
  type Speaker,
  type Synth,
} from "#renderer/lib/voice/speak";
import { SpokenReply } from "#renderer/lib/voice/spoken-reply";
import {
  soundsFinished,
  TurnTaking,
  FRAME_MS,
} from "#renderer/lib/voice/turn-taking";
import { createVad, type Vad } from "#renderer/lib/voice/vad";
import { cleanTranscript, configureVoice } from "#renderer/lib/voice/whisper";

import { cardQuestions } from "../kit/permissions/decisions";
import type { ThreadSession } from "../runtime/session";
import { pendingQuestion } from "../store/selectors";

/** Below this loudness (RMS) a clip is room noise: nothing to write down, as in dictation. */
const SILENCE_RMS = 0.003;
const rms = (samples: Float32Array): number => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length));
};
const silent = (samples: Float32Array): boolean => rms(samples) < SILENCE_RMS;

/**
 * A frame's loudness for the bar's waveform, 0–1 in steps so a quiet room
 * renders rarely: the square root, as loudness is heard, so a normal voice
 * fills most of it (RMS 0.05 → 0.45, 0.2 → 0.9).
 */
const levelOf = (frame: Float32Array): number =>
  Math.round(Math.min(1, Math.sqrt(rms(frame)) * 2) * 20) / 20;

/** What a spoken turn's send did. */
export type VoiceSent =
  /** Sent, and its run started: the reply to speak. */
  | { kind: "started"; messageId: string; runId: string }
  /** It answered the open question card: the same run goes on. */
  | { kind: "answered" }
  | { kind: "not-sent" };

/**
 * Why voice mode stopped, or what went wrong on the way: a turn not sent, a
 * model that could not be got ready, the in-app voice breaking.
 */
export type VoiceModeError =
  | VoiceError
  | "not-sent"
  | "download-failed"
  | "voice-lost";

/** Each reason's line for the user. */
export const VOICE_MODE_ERROR_KEYS = {
  ...VOICE_ERROR_KEYS,
  "not-sent": "chat.composer.voiceMode.notSent",
  "download-failed": "chat.composer.voiceMode.downloadFailed",
  "voice-lost": "chat.composer.voiceMode.voiceLost",
} as const satisfies Record<VoiceModeError, string>;

/** A model voice mode needs could not be loaded (its download, or the worker). */
class ModelsNotReady extends Error {}

/** Speech written down as no words at all (a dash, dots): noise, not the user talking. */
const hasWords = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

const wordsOf = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** Words that stop voice mode when said over it, even alone. */
const STOP_WORDS = new Set([
  "stop",
  "wait",
  "no",
  "pause",
  "quiet",
  "enough",
  "hold",
]);

/**
 * Words heard while voice mode spoke are the user's when two or more are
 * not its own, or one is a stop word it did not say. A heard word is its
 * own when it was just said, or shares its first four letters with a word
 * that was (its voice in the microphone is often misheard: "lamp" for
 * "lamplighter"); a lone unknown word is a fragment of it.
 */
const userWords = (heard: string, said: string): boolean => {
  const saidWords = wordsOf(said);
  const exact = new Set(saidWords);
  const stems = new Set(
    saidWords.filter((word) => word.length >= 4).map((w) => w.slice(0, 4))
  );
  const theirs = wordsOf(heard).filter(
    (word) =>
      !exact.has(word) && !(word.length >= 4 && stems.has(word.slice(0, 4)))
  );
  return theirs.length >= 2 || theirs.some((word) => STOP_WORDS.has(word));
};

/** The microphone's first frames (about 1 s) are not listened to: its gain and echo cancelling settle. */
export const MIC_SETTLE_FRAMES = 32;

/**
 * Speech heard over the reply cuts it only when there is this much of it (a
 * cough, a click, an "mm" is less), or a stop word in at least STOP_WORD_MS.
 */
const MIN_CUT_SPEECH_MS = 400;
const STOP_WORD_MS = 200;

/** How often the words of a turn being spoken are written down for the bar (frames: about 0.6 s). */
const LIVE_WORDS_FRAMES = 20;

/**
 * A turn that only says to stop ("Stop.", "Wait a second", "OK, stop
 * please"): the reply stops, and nothing is sent; voice mode listens.
 */
export const onlyStop = (text: string): boolean =>
  /^(?:(?:ok|okay|hey|please|just|no)\s+)*(?:stop|wait|pause|hold on|quiet|enough|shh+|be quiet)(?:\s+(?:please|now|there|it|a (?:second|sec|moment|minute)))*$/u.test(
    wordsOf(text).join(" ")
  );

/** How much of what voice mode said lately an overheard stretch is matched against. */
const SAID_WORDS = 80;

/** Said when a turn could not be sent (the voice speaks English only). */
const NOT_SENT_LINE = "Sorry, I couldn't send that.";

/** The cloud voice failing this many sentences in a row: the rest of voice mode uses the voice on this computer. */
const CLOUD_FAILURES = 2;

/** How long a turn waits for a run still going to stop. */
const RUN_END_WAIT_MS = 5_000;

export type VoiceModeState =
  | "off"
  | "starting"
  | "listening"
  | "hearing"
  | "thinking"
  | "speaking";

/** One spoken turn in flight: what was sent, and its reply as it is said. */
interface Turn {
  text: string;
  speechEnd: number;
  /** When the turn was called over: its last pause read finished, or its extension ran out. */
  called: number;
  transcribed: number;
  /** When its send was made (a run still going waited for first). */
  sentAt: number | null;
  /** Its words went to the chat (the send was made): they are never sent again. */
  sent: boolean;
  /** The user message and run this send made: its reply follows that message and ends with that run. */
  messageId: string | null;
  runId: string | null;
  /** What of the reply is said: each piece's first sentences. */
  spoken: SpokenReply;
  speaker: Speaker;
  firstText: number | null;
  /** The first sentence complete and handed to the voice. */
  firstClause: number | null;
  /** The question card it has read out, so it is read once. */
  asked: string | null;
  ended: boolean;
}

class VoiceLoop {
  alive = true;
  #ready = false;
  #mic: MicFrames | null = null;
  #vad: Vad | null = null;
  #turns = new TurnTaking();
  #frames = Promise.resolve();
  #turn: Turn | null = null;
  /** Words of a turn the user went on with before its reply made a sound. */
  #carry = "";
  /** What the user heard of the reply they cut off, for their next turn to carry; null when none was cut. */
  #cutOff: string | null = null;
  /** Speech to text, in a worker. */
  #listener: ModelWorker | null = null;
  /** The in-app voice (MMS), in a worker: the cloud voice's stand-in where the system has no English voice. */
  #speaker: ModelWorker | null = null;
  #fallback: Synth | null = null;
  /** The cloud voice is tried until it fails CLOUD_FAILURES times in a row. */
  #cloudFailures = 0;
  /** No voice at all (the in-app one broke, and the system has none): replies show in the chat only. */
  #mute = false;
  /** Runs voice mode's own turns started: only these does a new turn cancel. */
  readonly #ownRuns = new Set<string>();
  /** How it ended: End cancels the turn's run; leaving the chat does not. */
  #cancelsRun = true;
  #unsubscribe: (() => void) | null = null;
  /** A line voice mode says on its own (a turn not sent). */
  #notice: Speaker | null = null;
  /** What voice mode said lately: words heard under its voice are matched to it. */
  #said = "";
  /** Live words: frames since they were last written down, and whether that is under way. */
  #sinceWords = 0;
  /** Frames since the microphone opened: its first moments are not listened to. */
  #micFrames = 0;
  #writingWords = false;
  readonly #output = new AudioContext();

  constructor(
    readonly session: ThreadSession,
    readonly transport: Transport,
    readonly deps: {
      send: () => (text: string, cutOff?: string) => Promise<VoiceSent>;
      state: (state: VoiceModeState) => void;
      error: (error: VoiceModeError | null) => void;
      /** How far its first-time model downloads are, or null. */
      progress: (percent: number | null) => void;
      /** The microphone's loudness while nothing of voice mode's own sounds, 0–1. */
      level: (level: number) => void;
      /** What the user is saying, written down as they speak; null when they are not. */
      words: (words: string | null) => void;
    }
  ) {
    // On the click: the reply's sound plays without another gesture.
    void this.#output.resume();
  }

  #log(line: string): void {
    console.info(`[voice] ${line}`);
  }

  #set(state: VoiceModeState): void {
    if (!this.alive) return;
    this.deps.state(state);
    if (state !== "hearing") this.deps.words(null);
  }

  /**
   * While the user speaks, what they said so far is written down every
   * LIVE_WORDS_FRAMES, one at a time, and shown with what they said before
   * it in this turn. Started only on a frame of speech: the pause comes at
   * least its hangover later, so its own writing waits for little or none.
   */
  #liveWords(probability: number): void {
    if (this.#turns.phase !== "speaking") {
      this.#sinceWords = 0;
      return;
    }
    if (this.#writingWords || ++this.#sinceWords < LIVE_WORDS_FRAMES) return;
    if (probability < this.#turns.options.on) return;
    const audio = this.#turns.soFar();
    if (audio == null) return;
    this.#sinceWords = 0;
    this.#writingWords = true;
    void this.#listenIn(audio)
      .then((heard) => {
        if (this.#turns.phase !== "waiting" && heard !== "")
          this.deps.words([this.#carry, heard].filter(Boolean).join(" "));
      })
      .catch(() => undefined)
      .finally(() => (this.#writingWords = false));
  }

  /** Voice mode's model downloads, followed until it is ready. */
  #downloads = new AbortController();

  #followDownloads(): void {
    const files = new Map<
      string,
      { loaded: number; total: number; done: boolean }
    >();
    void followNotices(
      this.transport,
      ({ signal }) =>
        this.transport.client.voice.whisper.progress({}, { signal }),
      (event) => {
        if (isWhisperModel(event.model)) return;
        if (event.done)
          this.#log(
            `downloaded ${event.model}/${event.file}: ${Math.round(event.loadedBytes / 1e6)} MB${event.totalBytes > 0 ? "" : " (size not known ahead: no percent shown)"}${event.failed === true ? ", FAILED" : ""}`
          );
        files.set(`${event.model}/${event.file}`, {
          loaded: event.loadedBytes,
          total: event.totalBytes,
          done: event.done,
        });
        this.deps.progress(voiceModeDownloadPercent(files));
      },
      this.#downloads.signal
    ).catch(() => undefined);
  }

  async start(): Promise<void> {
    configureVoice(this.transport);
    this.#set("starting");
    const t0 = performance.now();
    const stage = (name: string) =>
      this.#log(`start: ${name} at ${Math.round(performance.now() - t0)} ms`);
    this.#followDownloads();
    try {
      const voice = await chooseVoice();
      if (!this.alive) return;
      stage(`voice chosen (${voice})`);
      // Each model loads now, in its own worker: none loads on a turn.
      this.#listener = startModelWorker(
        "automatic-speech-recognition",
        MOONSHINE_MODEL_ID
      );
      if (voice === "app") {
        const speaker = startModelWorker(
          "text-to-speech",
          SPEECH_VOICE_MODEL_ID
        );
        this.#speaker = speaker;
        this.#fallback = async function* (text) {
          yield await speaker.tts(text);
        };
        void speaker.failed.then((error) => this.#voiceLost(error));
      }
      this.#vad = await createVad();
      if (!this.alive) return;
      stage("turn detector ready");
      void this.#listener.ready.then(() => stage("speech to text ready"));
      void this.#speaker?.ready.then(() => stage("in-app voice ready"));
      await Promise.all([this.#listener.ready, this.#speaker?.ready]).catch(
        (error: unknown) => {
          throw new ModelsNotReady("a voice model is not ready", {
            cause: error,
          });
        }
      );
      if (!this.alive) return;
      // The microphone opens only now: from the moment the system shows it
      // on, voice mode is listening (a first download takes a while, and
      // words said during it were heard by no one).
      const mic = await startMicFrames((frame) => this.#onFrame(frame));
      if (!this.alive) {
        mic.stop();
        return;
      }
      this.#mic = mic;
      stage("microphone open");
      this.#downloads.abort();
      this.deps.progress(null);
      this.#log(`ready (voice ${voice})`);
    } catch (thrown) {
      // Ended while it started (its workers stopped): nothing went wrong.
      if (!this.alive) return;
      console.warn("[voice] could not start", thrown);
      this.deps.error(
        thrown instanceof MicrophoneError
          ? thrown.reason
          : thrown instanceof ModelsNotReady
            ? "download-failed"
            : "unsupported"
      );
      this.stop();
      return;
    }
    this.#follow();
    this.#ready = true;
    this.#set("listening");
  }

  /**
   * The reply's words come on the host store (messages, the outbox); its
   * question cards and its run's end on the thread's store, which a reload
   * replaces: both are followed.
   */
  #follow(): void {
    let followed: ThreadSession["hostStore"]["state"]["store"] | null = null;
    let thread: { unsubscribe(): void } | null = null;
    const watch = () => {
      const store = this.session.hostStore.state.store;
      if (store !== followed) {
        thread?.unsubscribe();
        followed = store;
        thread = store.subscribe(() => this.#watchReply());
      }
      this.#watchReply();
    };
    watch();
    const host = this.session.hostStore.subscribe(watch);
    this.#unsubscribe = () => {
      host.unsubscribe();
      thread?.unsubscribe();
    };
  }

  /**
   * Voice mode ends with its sound. `cancelRun` (End): the turn's run ends
   * too; otherwise (the user left the chat) it goes on, as a typed one would.
   */
  stop(cancelRun = true): void {
    if (!this.alive) return;
    this.alive = false;
    this.#cancelsRun = cancelRun;
    this.#downloads.abort();
    this.deps.progress(null);
    this.#mic?.stop();
    this.#notice?.stop();
    // The turn loses the floor: a send still in flight cancels its run when it lands.
    const turn = this.#turn;
    this.#turn = null;
    turn?.speaker.stop();
    if (cancelRun && turn?.runId != null) this.#cancel(turn.runId);
    this.#unsubscribe?.();
    this.#listener?.stop();
    this.#speaker?.stop();
    void this.#output.close().catch(() => undefined);
    this.deps.state("off");
  }

  /** Writing down failed (the worker is gone): voice mode ends and says why; a reply under way goes on. */
  #failed(error: unknown): void {
    console.warn("[voice] could not write down speech", error);
    if (!this.alive) return;
    this.deps.error("transcription-failed");
    this.stop(false);
  }

  /**
   * The in-app voice's worker broke: the cloud voice goes on. Without it and
   * without a system voice, said once on the bar, and replies show in the
   * chat only.
   */
  #voiceLost(error: Error): void {
    if (!this.alive) return;
    console.warn("[voice] the in-app voice stopped", error);
    this.#speaker = null;
    this.#fallback = null;
    this.#mute = !this.#cloudOn() && systemEnglishVoice() == null;
    if (!this.#mute) return;
    this.#turn?.speaker.stop();
    this.#notice?.stop();
    this.deps.error("voice-lost");
    if (this.#turn != null) this.#set("thinking");
  }

  #cloudOn(): boolean {
    return (
      this.transport.client?.voice?.speak != null &&
      this.#cloudFailures < CLOUD_FAILURES
    );
  }

  /** The voice played in the page (the echo canceller hears it): the cloud one, or MMS; null: the system's. */
  #voiceFor(): Synth | null {
    return this.#cloudOn() || this.#fallback != null
      ? (text, signal) => this.#inPage(text, signal)
      : null;
  }

  /**
   * One sentence's sound: the cloud voice's, else MMS's. A failure says that
   * sentence in the next voice (the speaker falls back to the system's), so
   * the reply is never silent.
   */
  async *#inPage(
    text: string,
    signal: AbortSignal
  ): AsyncGenerator<{ audio: Float32Array; rate: number }> {
    if (this.#cloudOn()) {
      const asked = performance.now();
      let sound = 0;
      let failed: string | null = null;
      try {
        const events = await this.transport.client.voice.speak(
          { text },
          { signal }
        );
        for await (const event of events) {
          if (event.type === "audio") {
            const pcm = new Int16Array(event.data.slice().buffer);
            sound += pcm.length / event.rate;
            yield {
              audio: Float32Array.from(pcm, (sample) => sample / 32768),
              rate: event.rate,
            };
          } else if (event.type === "end")
            this.#log(
              `cloud voice: ${text.length} chars, ${sound.toFixed(1)} s of sound in ${Math.round(performance.now() - asked)} ms, credits ${event.credits ?? "not given"}${event.replayed ? ", the router's second copy cut off" : ""}`
            );
          else failed = event.error;
        }
      } catch (error) {
        if (signal.aborted) return;
        failed = String(error);
      }
      if (sound > 0 || signal.aborted) {
        this.#cloudFailures = 0;
        return;
      }
      this.#cloudFailures++;
      this.#log(
        `cloud voice failed (${failed ?? "no sound"})${this.#cloudOn() ? "" : ": the rest is said on this computer"}`
      );
    }
    if (this.#fallback != null) {
      yield* this.#fallback(text, signal);
      return;
    }
    throw new Error("no in-page voice");
  }

  /** A sentence to say, unless there is no voice to say it. */
  #say(speaker: Speaker, sentence: string): void {
    if (this.#mute) return;
    this.#said = wordsOf(`${this.#said} ${sentence}`)
      .slice(-SAID_WORDS)
      .join(" ");
    speaker.say(sentence);
  }

  /**
   * Speech heard while voice mode spoke, written down: the user's words
   * (not its own voice) stop the sound and start their turn from there.
   */
  #overheard(from: number, audio: Float32Array, speechMs: number): void {
    if (speechMs < STOP_WORD_MS) return;
    void this.#listenIn(audio)
      .then((heard) => {
        if (heard === "") return;
        const theirs =
          userWords(heard, this.#said) &&
          (speechMs >= MIN_CUT_SPEECH_MS ||
            wordsOf(heard).some((word) => STOP_WORDS.has(word)));
        this.#log(
          `over the reply: "${heard}" (${theirs ? "the user" : "its own voice"})`
        );
        if (!theirs) return;
        this.#frames = this.#frames.then(() => {
          if (!this.alive || !this.#turns.cutIn(from)) return;
          this.#notice?.stop();
          this.#takeFloor();
          this.#set("hearing");
        });
      })
      .catch((error: unknown) => this.#failed(error));
  }

  /** The Stop button: the reply stops, and its words are not kept. */
  cutIn(): void {
    if (this.#takeFloor() == null) return;
    this.#carry = "";
    this.#frames = this.#frames.then(() => this.#listen());
  }

  /**
   * At a pause, what the user said decides: words take the floor (unless
   * they answer the reply's question); nothing lets the reply go on.
   */
  #decide(heard: string): void {
    const turn = this.#turn;
    if (turn == null) return;
    if (heard === "") {
      turn.speaker.release();
      this.#set(turn.speaker.busy() ? "speaking" : "thinking");
    } else if (this.#asking() == null) this.#takeFloor();
  }

  #cancel(runId: string): void {
    void this.session.cancelRun(runId).catch((error: unknown) => {
      console.warn("[voice] could not cancel a reply", error);
    });
  }

  /**
   * The user has the floor again while a turn is in flight: its sound stops
   * and its run, once it has one, is cancelled. Before the reply's first
   * sound, its words are kept to join what the user says now.
   */
  #takeFloor(): Turn | null {
    const turn = this.#turn;
    if (turn == null) return null;
    this.#turn = null;
    // Its reply was cut off: the next turn tells the model what was heard.
    if (turn.sent) this.#cutOff = turn.speaker.heard();
    turn.speaker.stop();
    if (turn.runId != null) this.#cancel(turn.runId);
    if (!turn.sent) {
      this.#carry = [this.#carry, turn.text].filter(Boolean).join(" ");
      this.#log("went on before it was sent: one turn");
    } else this.#log("cut in");
    return turn;
  }

  /** A stretch of speech written down; noise written down as no words is nothing. */
  async #listenIn(audio: Float32Array): Promise<string> {
    if (silent(audio) || this.#listener == null) return "";
    const heard = cleanTranscript(await this.#listener.asr(audio));
    return hasWords(heard) ? heard : "";
  }

  /**
   * Until no run is going. One of voice mode's own is cancelled first, and
   * false when it has not ended after RUN_END_WAIT_MS; one the user typed is
   * waited for, never cancelled. Ends early when the turn loses the floor.
   */
  async #noRunGoing(turn: Turn): Promise<boolean> {
    const active = () => this.session.hostStore.state.store.state.runs.active;
    const until = performance.now() + RUN_END_WAIT_MS;
    const cancelled = new Set<string>();
    for (
      let going = active();
      going != null && this.alive && this.#turn === turn;
      going = active()
    ) {
      if (this.#ownRuns.has(going.runId)) {
        if (!cancelled.has(going.runId)) this.#cancel(going.runId);
        cancelled.add(going.runId);
        if (performance.now() > until) return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
  }

  /** The question card waiting on the user, if any. */
  #asking() {
    return pendingQuestion(this.session.hostStore.state.store.state);
  }

  /** A turn's words were not sent: the bar says so, the voice too, then listening. */
  #notSent(text: string): void {
    this.#log(`could not send: ${text}`);
    this.deps.error("not-sent");
    this.#notice?.stop();
    if (this.#mute) {
      this.#frames = this.#frames.then(() => this.#listen());
      return;
    }
    const notice = createSpeaker(() => this.#voiceFor(), this.#output);
    this.#notice = notice;
    notice.onIdle(() => {
      if (this.#notice === notice) this.#notice = null;
      this.#frames = this.#frames.then(() => this.#listen());
    });
    this.#say(notice, NOT_SENT_LINE);
  }

  /**
   * Back to listening; runs inside the frame chain. Speech already under way
   * is left alone: it is followed to its pause as usual.
   */
  #listen(): void {
    if (this.#turns.phase !== "waiting") return;
    this.#turns.reset();
    this.#vad?.reset();
    this.#set("listening");
  }

  #onFrame(frame: Float32Array): void {
    this.#frames = this.#frames
      .then(async () => {
        if (!this.alive || !this.#ready || this.#vad == null) return;
        // The microphone's first moments (its gain settling, the click of
        // it opening) are not speech.
        if (++this.#micFrames <= MIC_SETTLE_FRAMES) return;
        const probability = await this.#vad.probability(frame);
        const turn = this.#turn;
        // Any sound voice mode makes (a reply, a notice) is not the user;
        // a piece still being made is silence, and speech in it is theirs.
        const sounding =
          turn?.speaker.sounding() === true ||
          this.#notice?.sounding() === true;
        this.deps.level(sounding ? 0 : levelOf(frame));
        this.#liveWords(probability);
        for (const event of this.#turns.frame(probability, frame, sounding)) {
          if (event.type === "barge-in") continue;
          if (event.type === "overheard") {
            this.#overheard(event.from, event.audio, event.speechMs);
            continue;
          }
          if (event.type === "speech-start") {
            // A turn in flight holds its sound until the pause decides (over
            // its sound only past the echo margin: the barge-in before this).
            turn?.speaker.hold();
            this.#notice?.stop();
            this.#set("hearing");
          } else if (event.type === "pause") {
            const speechEnd =
              performance.now() - this.#turns.options.hangoverMs - FRAME_MS;
            // Off the frame chain: frames keep coming while it is written
            // down, so speech that resumes continues the same turn.
            void this.#listenIn(event.audio)
              .then((heard) => {
                this.#decide(heard);
                const finished = soundsFinished(heard);
                this.#log(
                  `pause (${(event.audio.length / 16000).toFixed(1)} s): "${heard}" ${finished ? "finished" : "unfinished, waiting"}`
                );
                const called = performance.now();
                for (const next of this.#turns.settle(event.id, finished))
                  if (next.type === "end")
                    void this.#send(heard, speechEnd, called);
              })
              .catch((error: unknown) => this.#failed(error));
          } else if (event.type === "end") {
            const called = performance.now();
            const speechEnd =
              called -
              FRAME_MS -
              this.#turns.options.hangoverMs -
              this.#turns.options.extendMs;
            void this.#listenIn(event.audio)
              .then((heard) => {
                this.#decide(heard);
                return this.#send(heard, speechEnd, called);
              })
              .catch((error: unknown) => this.#failed(error));
          }
        }
      })
      .catch((error: unknown) => {
        // One bad frame never ends listening.
        console.warn("[voice] frame failed", error);
      });
  }

  async #send(heard: string, speechEnd: number, called: number): Promise<void> {
    const transcribed = performance.now();
    const text = [this.#carry, heard.trim()].filter(Boolean).join(" ");
    this.#carry = "";
    if (!this.alive) return;
    // Nothing heard at all (a cough): a turn in flight goes on (#decide).
    // Speech that started since is the user's, followed to its pause.
    if (text === "") {
      this.#frames = this.#frames.then(() => {
        if (this.#turn == null) this.#listen();
        else if (this.#turns.phase === "waiting") this.#turns.reset();
      });
      return;
    }
    // Only "stop": the reply has stopped (the user took the floor), and nothing is sent.
    if (onlyStop(heard) && this.#asking() == null) {
      this.#log(
        `stopped: "${heard}"${text !== heard.trim() ? " (what came before it is dropped)" : ""}`
      );
      this.#frames = this.#frames.then(() => {
        if (this.#turn == null) this.#listen();
      });
      return;
    }
    // The user is already speaking again (they went on while this was being
    // written down): these words wait to join what they are saying now.
    if (this.#turns.phase !== "waiting") {
      this.#carry = text;
      this.#log("went on before it was sent: one turn");
      return;
    }
    this.deps.error(null);
    this.#set("thinking");
    // The reply asked a question: these words answer it, and its run goes on.
    if (this.#asking() != null) {
      this.#log(`answer: ${text}`);
      this.#turn?.speaker.stop();
      const sent = await this.deps
        .send()(text)
        .catch((): VoiceSent => ({ kind: "not-sent" }));
      if (!this.alive) return;
      if (sent.kind !== "answered") this.#notSent(text);
      else if (this.#turn == null)
        this.#frames = this.#frames.then(() => this.#listen());
      return;
    }
    const turn: Turn = {
      text,
      speechEnd,
      called,
      transcribed,
      sentAt: null,
      sent: false,
      messageId: null,
      runId: null,
      spoken: new SpokenReply(),
      speaker: createSpeaker(() => this.#voiceFor(), this.#output),
      firstText: null,
      firstClause: null,
      asked: null,
      ended: false,
    };
    turn.speaker.onIdle(() => {
      if (this.#turn !== turn) return;
      if (turn.ended) this.#finish(turn);
      // Its question read out: listening for the answer.
      else if (this.#asking() != null)
        this.#frames = this.#frames.then(() => this.#listen());
    });
    // In flight from here: speech or Stop while it waits or sends takes the floor.
    this.#turn = turn;
    const free = await this.#noRunGoing(turn);
    if (!this.alive || this.#turn !== turn) return;
    this.#log(`heard: ${text}`);
    turn.sent = free;
    const cutOff = this.#cutOff ?? undefined;
    this.#cutOff = null;
    const sent = free
      ? await this.deps
          .send()(text, cutOff)
          .catch((): VoiceSent => ({ kind: "not-sent" }))
      : ({ kind: "not-sent" } as const);
    turn.sentAt = performance.now();
    if (sent.kind !== "started") {
      if (this.#turn !== turn) return;
      this.#turn = null;
      this.#notSent(text);
      return;
    }
    turn.messageId = sent.messageId;
    turn.runId = sent.runId;
    this.#ownRuns.add(sent.runId);
    // The floor was taken while it was being sent, or End: its run goes too.
    // Leaving the chat lets it go on.
    if (this.#turn !== turn) {
      if (this.alive || this.#cancelsRun) this.#cancel(sent.runId);
      return;
    }
    this.#watchReply();
  }

  #watchReply(): void {
    const turn = this.#turn;
    if (turn == null || turn.ended) return;
    if (turn.messageId == null) return;
    const { messages, store, outbox } = this.session.hostStore.state;
    const at = messages.findIndex((message) => message.id === turn.messageId);
    if (at < 0) {
      // Sent but not confirmed, then given up on: not sent after all.
      if (
        outbox.some(
          (entry) => entry.id === turn.messageId && entry.state === "failed"
        )
      ) {
        this.#turn = null;
        turn.speaker.stop();
        this.#notSent(turn.text);
      }
      return;
    }
    const pieces = replyAfter(messages, at);
    if (pieces.some((piece) => piece !== ""))
      turn.firstText ??= performance.now();
    const said = turn.spoken.push(pieces);
    if (said.length > 0) {
      turn.firstClause ??= performance.now();
      for (const sentence of said) this.#say(turn.speaker, sentence);
      if (!this.#mute) this.#set("speaking");
    }
    // The run waits on a question card: what the reply said so far, then the question.
    const asking = pendingQuestion(store.state);
    if (asking != null && turn.asked !== asking.id) {
      turn.asked = asking.id;
      // A line break ends what was being said (a code fence stays unsaid).
      for (const sentence of turn.spoken.pause())
        this.#say(turn.speaker, sentence);
      this.#say(turn.speaker, questionLine(cardQuestions(asking)));
      if (!this.#mute) this.#set("speaking");
    }
    if (
      store.state.runs.outcomes.some((outcome) => outcome.runId === turn.runId)
    ) {
      turn.ended = true;
      for (const sentence of turn.spoken.end())
        this.#say(turn.speaker, sentence);
      if (!turn.speaker.busy()) this.#finish(turn);
    }
  }

  #finish(turn: Turn): void {
    const first = turn.speaker.firstSoundAt();
    const ms = (at: number | null) =>
      at == null ? "-" : `${Math.round(at - turn.speechEnd)} ms`;
    this.#log(
      `turn: called ${ms(turn.called)}, transcript ${ms(turn.transcribed)}, sent ${ms(turn.sentAt)}, first text ${ms(turn.firstText)}, first clause ${ms(turn.firstClause)}, first sound ${ms(first)} after the end of speech`
    );
    if (this.#turn === turn) this.#turn = null;
    this.#frames = this.#frames.then(() => this.#listen());
  }
}

export const useVoiceMode = ({
  session,
  threadId,
  transport,
  send,
}: {
  session: ThreadSession;
  threadId: string;
  transport: Transport | null;
  /** Sends the user's words as a voice turn, or answers the open question with them. */
  send(text: string, cutOff?: string): Promise<VoiceSent>;
}) => {
  const [state, setState] = useState<VoiceModeState>("off");
  const [error, setError] = useState<VoiceModeError | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [level, setLevel] = useState(0);
  const [words, setWords] = useState<string | null>(null);
  const loop = useRef<VoiceLoop | null>(null);
  // The composer's latest send: it reads its current state.
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });

  const end = (cancelRun: boolean) => {
    loop.current?.stop(cancelRun);
    loop.current = null;
  };
  // Another chat, or the composer gone: voice mode ends, but a run it
  // started goes on, as a typed one would.
  useEffect(() => () => end(false), [threadId]);

  const start = () => {
    if (loop.current != null || transport == null) return;
    setError(null);
    const next = new VoiceLoop(session, transport, {
      send: () => sendRef.current,
      state: (value) => {
        setState(value);
        if (value === "off" && loop.current === next) loop.current = null;
      },
      error: setError,
      progress: setProgress,
      level: setLevel,
      words: setWords,
    });
    loop.current = next;
    void next.start();
  };

  return {
    /** Voice mode can run here (a chat that exists, on the desktop app). */
    available: transport != null,
    state,
    error,
    /** First-time model downloads while it starts: how far, or null. */
    progress,
    /** The microphone's loudness while listening, 0–1, for the bar's waveform. */
    level,
    /** What the user is saying, as they say it; null when they are not. */
    words,
    start,
    /** End: voice mode ends, and the turn's run with it. */
    stop: () => end(true),
    /** The Stop button: the same as talking over the reply. */
    interrupt: () => loop.current?.cutIn(),
  };
};
