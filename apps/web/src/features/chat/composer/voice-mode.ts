import {
  isWhisperModel,
  MOONSHINE_MODEL_ID,
  SMART_TURN_MODEL_ID,
  SPEECH_VOICE_MODEL_ID,
  type VoiceName,
  voiceNameOf,
} from "@abacus-ai/contract/voice";
import { useEffect, useEffectEvent, useRef, useState } from "react";

/**
 * Voice mode: talk with the chat, hands free, in two layers.
 *
 * The loop: the microphone's 16 kHz frames → Silero VAD → TurnTaking. A pause
 * is written down (Moonshine, English, on the device); words that read
 * finished end the turn, unfinished ones wait a little longer.
 *
 * The turn goes to the talker (the voice layer: a fast model with a short
 * prompt, `voice.converse`), never straight to the chat. It answers plain
 * questions itself and hands work to the chat's agent through actions: start,
 * steer (queued like typing during a run), stop, status, preview, account,
 * answer a card. Every action answers in words, and the talker says what it
 * means. News from the work (a card waiting, the task it started ending) is
 * told to it as an event, so a hand-off always comes back with its result.
 * The reply is said sentence by sentence as it streams.
 *
 * Cutting in, one rule: when the user talks, the talker's sound holds; at
 * their pause, words take the floor (its call and sound end; its transcript
 * keeps what was heard, marked), and nothing (a cough) lets it go on. Words
 * before its first sound join the turn. Cutting in never stops the work:
 * only "stop the build" (the stop action) or the Stop button does. Ending
 * voice mode, or leaving the chat, leaves the work going too.
 *
 * Every stage is timed into the log ([voice]) for the plan's latency table.
 */
import { usePrefs } from "#renderer/data/db/prefs";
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
import { SentenceSplitter } from "#renderer/lib/voice/sentences";
import { SMART_TURN_FINISHED } from "#renderer/lib/voice/smart-turn";
import {
  chooseVoice,
  createSpeaker,
  systemEnglishVoice,
  type Speaker,
  type Synth,
} from "#renderer/lib/voice/speak";
import { spokenForm } from "#renderer/lib/voice/spoken-form";
import {
  DEFAULT_TURN_TAKING,
  soundsFinished,
  TurnTaking,
  FRAME_MS,
  FRAME_SAMPLES,
} from "#renderer/lib/voice/turn-taking";
import { createVad, type Vad } from "#renderer/lib/voice/vad";
import {
  ACK_LINES,
  CLIPS,
  clipKey,
  soundTooLong,
  warmVoiceLines,
} from "#renderer/lib/voice/voice-clips";
import { VoiceLayer } from "#renderer/lib/voice/voice-layer";
import { voiceOnOpen } from "#renderer/lib/voice/voice-on-open";
import { cleanTranscript, configureVoice } from "#renderer/lib/voice/whisper";
import {
  cardLine,
  workStatus,
  type WaitingCard,
} from "#renderer/lib/voice/work-status";

import { cardQuestions } from "../kit/permissions/decisions";
import type { ThreadSession } from "../runtime/session";
import type { PermissionDescriptor } from "../store/thread-store";

/** Below this loudness (RMS) a clip is room noise: nothing to write down, as in dictation. */
const SILENCE_RMS = 0.003;
const rms = (samples: Float32Array): number => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length));
};
const silent = (samples: Float32Array): boolean => rms(samples) < SILENCE_RMS;
/**
 * Words that may be misheard, so work waits for a yes: three words or fewer,
 * or the live words, written down while they spoke, read the start of the
 * turn otherwise (Mac, 16 Dec: "It means smile." then "Give me a small
 * study", for "a small story"; "I have." then "A bit less small app").
 */
const heardUnsure = (heard: string, live: string): boolean => {
  const words = wordsOf(heard);
  if (words.length <= 3) return true;
  const early = wordsOf(live);
  if (early.length < 2) return false;
  const start = new Set(words.slice(0, early.length + 1));
  return early.filter((word) => start.has(word)).length / early.length < 0.5;
};

/** How long a turn waits for cloud hearing's words before it keeps Moonshine's. */
const CLOUD_HEARING_MS = 1_500;

/** Float samples as pcm16 bytes, for cloud hearing. */
const pcm16Of = (audio: Float32Array): Uint8Array<ArrayBuffer> => {
  const out = new Int16Array(audio.length);
  for (let i = 0; i < audio.length; i++) {
    const sample = Math.max(-1, Math.min(1, audio[i]!));
    out[i] = Math.round(sample * 32767);
  }
  return new Uint8Array(out.buffer);
};

/** Smart Turn at or above this needs no more words to be sure a turn is finished. */
const SMART_TURN_SURE = 0.7;
/**
 * A stretch from just before its first loud frame: Moonshine writes down
 * nothing for speech after a third of a second of quiet (16 Dec, 8 of 53
 * real clips with 0.5 s before them, "stop" and "no" among them), and a
 * turn's kept lead-in or a cut-in's start is often that long.
 */
const leadIn = (audio: Float32Array): Float32Array => {
  const frames = Math.floor(audio.length / FRAME_SAMPLES);
  const levels = Array.from({ length: frames }, (_, i) =>
    rms(audio.subarray(i * FRAME_SAMPLES, (i + 1) * FRAME_SAMPLES))
  );
  const bar = Math.max(SILENCE_RMS, Math.max(0, ...levels) * 0.1);
  const first = levels.findIndex((level) => level >= bar);
  if (first < 0) return audio;
  return audio.subarray(Math.max(0, first * FRAME_SAMPLES - LEAD_IN_SAMPLES));
};
/** Quiet kept before the first loud frame: 0.15 s (0.2 s read right, 0.32 s did not). */
const LEAD_IN_SAMPLES = 2_400;
/** How often the microphone's line is logged. */
const MIC_LOG_MS = 5_000;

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

/** A stop word, or a word that starts like one of the longer ones ("Start", "Star" for "Stop"). */
const soundsLikeStop = (word: string): boolean =>
  STOP_WORDS.has(word) ||
  (word.length >= 3 &&
    [...STOP_WORDS].some(
      (stop) => stop.length >= 4 && word.slice(0, 2) === stop.slice(0, 2)
    ));

/**
 * Said while listening, not to take the floor ("yeah", "uh-huh", "okay"),
 * and what a cough is often written down as (16 Dec rig: "Yeah"): over the
 * reply, words that are only these never cut it.
 */
const ACKNOWLEDGEMENTS = new Set([
  "yeah",
  "yes",
  "yep",
  "yup",
  "ok",
  "okay",
  "right",
  "sure",
  "mm",
  "mmm",
  "mhm",
  "hmm",
  "uh",
  "huh",
  "ah",
  "oh",
  "aha",
]);

/**
 * Words heard while voice mode spoke are the user's when two or more are
 * not its own, or one is a stop word it did not say. A heard word is its
 * own when it was just said, or shares its first four letters with a word
 * that was (its voice in the microphone is often misheard: "lamp" for
 * "lamplighter"); a lone unknown word is a fragment of it.
 *
 * Where echo cancelling takes its voice out of the microphone, what is
 * heard under it is the user, misheard as often as not, or noise written
 * down as a word (16 Dec rig, typing as "Let", a cough as "Yeah"): two
 * words it did not just say, or one that sounds like a stop word (a lone
 * "Stop" comes out "Start", "Star"), are theirs. Speech that goes
 * on is written down again, longer, so a sentence soon has two.
 */
const userWords = (
  heard: string,
  said: string,
  echoCancelled: boolean
): boolean => {
  const saidWords = wordsOf(said);
  const exact = new Set(saidWords);
  const heardWords = wordsOf(heard).filter(
    (word) => !ACKNOWLEDGEMENTS.has(word)
  );
  if (echoCancelled) {
    const theirs = heardWords.filter((word) => !exact.has(word));
    return theirs.length >= 2 || theirs.some(soundsLikeStop);
  }
  const stems = new Set(
    saidWords.filter((word) => word.length >= 4).map((w) => w.slice(0, 4))
  );
  const theirs = heardWords.filter(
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

/**
 * How often the words of a turn being spoken are written down for the bar
 * (frames: about 0.3 s); one at a time, so a slow computer shows them less
 * often, never late.
 */
const LIVE_WORDS_FRAMES = 10;

/**
 * After a pause Smart Turn hears as unfinished, this much more silence ends
 * the turn anyway (with the pause's own, about 2.4 s): a thinking pause.
 */
const SMART_TURN_EXTEND_MS = 2_000;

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
/** The language voice mode listens and talks in (English only, for now). */
const VOICE_LANGUAGE = "English";

const NO_TALKER_LINE = "Sorry, I couldn't reach the voice just now.";

/** The cloud voice failing this many sentences in a row: the rest of voice mode uses the voice on this computer. */
const CLOUD_FAILURES = 2;

/** What the talker is told to open what was built. */
const SHOW_PREVIEW =
  "Open the preview of what you built so the user can see it on screen. Change nothing else.";

export type VoiceModeState =
  | "off"
  | "starting"
  | "listening"
  | "hearing"
  | "thinking"
  | "speaking";

/** One reply of the talker in flight: to what the user said, or to news from the work. */
interface Turn {
  text: string;
  /** What was heard may be wrong (few words, or the live words read it otherwise): work waits for a yes. */
  unsure: boolean;
  /** This turn answers a question asking it to confirm. */
  confirms: boolean;
  speechEnd: number;
  /** When the turn was called over: its last pause read finished, or its extension ran out. */
  called: number;
  transcribed: number;
  speaker: Speaker;
  /** Ends the talker's call: the user cut in, or voice mode ended. */
  abort: AbortController;
  firstText: number | null;
  /** The first sentence complete and handed to the voice. */
  firstClause: number | null;
  ended: boolean;
  /** Started early, before the pause: not heard, and no action of it runs, until `open`. */
  held: boolean;
  /** Settles when its actions may run: at once, or once a held turn is kept. */
  gate: Promise<void>;
  open: () => void;
  /** A held turn dropped: its actions never run. */
  shut: () => void;
}

/** A stretch handed out early: its verdict, and the reply started on it, if any. */
interface Early {
  verdict: Promise<{ heard: string; finished: boolean; how: string }>;
  speechEnd: number;
  /** Its pause came: the pause decides now. */
  paused: boolean;
  /** Speech again: it is not the end of the turn. */
  dropped: boolean;
  turn: Turn | null;
}

/** News from the work for the talker to tell, and the plain line said if it cannot. */
interface News {
  content: string;
  fallback: string;
}

/** The card waiting on the user, as the talker reads it. */
const waitingCard = (
  item: PermissionDescriptor | undefined
): WaitingCard | null => {
  if (item == null) return null;
  const request = item.metadata.abacus.request;
  if (request.type === "ask_user_question") {
    const questions = cardQuestions(item);
    return {
      id: item.id,
      question: questions.map((q) => q.question).join(" "),
      options: questions.flatMap((q) =>
        q.options.map((option) => option.label)
      ),
    };
  }
  return {
    id: item.id,
    permission:
      request.type === "run_terminal"
        ? "run a command"
        : request.type.replaceAll("_", " "),
    options: ["Allow", "Deny"],
  };
};

class VoiceLoop {
  alive = true;
  #ready = false;
  #mic: MicFrames | null = null;
  #vad: Vad | null = null;
  #turns = new TurnTaking({ ...DEFAULT_TURN_TAKING });
  /** Smart Turn, once loaded: until then (or if it cannot load) the words decide. */
  #turnEnd: ((audio: Float32Array) => Promise<number>) | null = null;
  /** Smart Turn's own worker: it judges a pause while the speech-to-text writes it down. */
  #judge: ModelWorker | null = null;
  #frames = Promise.resolve();
  #turn: Turn | null = null;
  /** What was said, handed out early, until its pause or more speech. */
  #early: Early | null = null;
  /** Words of a turn the user went on with before its reply made a sound. */
  #carry = "";
  /** Speech to text, in a worker. */
  #listener: ModelWorker | null = null;
  /** The in-app voice (MMS), in a worker: the cloud voice's stand-in where the system has no English voice. */
  #speaker: ModelWorker | null = null;
  #fallback: Synth | null = null;
  /** The cloud voice is tried until it fails CLOUD_FAILURES times in a row. */
  #cloudFailures = 0;
  /** No voice at all (the in-app one broke, and the system has none): replies show in the chat only. */
  #mute = false;
  /** The talker: this voice session's transcript and its actions on the chat. */
  readonly #layer: VoiceLayer;
  /** The run the talker started: its end is news to tell. */
  #task: string | null = null;
  /** The card last told about, so it is told once. */
  #toldCard: string | null = null;
  /** News from the work waiting to be told (the user talks, or the talker does). */
  readonly #news: News[] = [];
  #unsubscribe: (() => void) | null = null;
  /** A line voice mode says on its own (a turn not sent). */
  #notice: Speaker | null = null;
  /** What voice mode said lately: words heard under its voice are matched to it. */
  #said = "";
  /** Live words: frames since they were last written down, and whether that is under way. */
  #sinceWords = 0;
  /** Frames since the microphone opened: its first moments are not listened to. */
  #micFrames = 0;
  /** The reply is held for speech under it (`sustained`), until the pause decides. */
  #held = false;
  /** The latest live words of the turn being spoken, to check its final words against. */
  #liveHeard = "";
  /** The last reply asked the user to confirm work: their next turn may start it. */
  #askedToConfirm = false;
  /**
   * The microphone over the last MIC_LOG_MS, logged in one line: frames that
   * came in and frames judged (a stalled chain shows as fewer judged), the
   * loudest frame and the highest speech probability, and speech starts.
   */
  #heardMic = { at: 0, in: 0, judged: 0, level: 0, speech: 0, starts: 0 };
  #writingWords = false;
  readonly #output = new AudioContext();

  constructor(
    readonly session: ThreadSession,
    readonly transport: Transport,
    readonly deps: {
      send: () => (text: string) => Promise<VoiceSent>;
      /** Adds to the run going, as typing during it would. */
      steer: () => (text: string) => Promise<boolean>;
      /** Answers the waiting permission card. */
      decide: () => (allow: boolean) => Promise<boolean>;
      state: (state: VoiceModeState) => void;
      error: (error: VoiceModeError | null) => void;
      /** How far its first-time model downloads are, or null. */
      progress: (percent: number | null) => void;
      /** The microphone's loudness while nothing of voice mode's own sounds, 0–1. */
      level: (level: number) => void;
      /** What the user is saying, written down as they speak, then what was sent until the reply speaks; null otherwise. */
      words: (words: string | null) => void;
      /** The cloud voice the user picked. */
      voice: () => VoiceName;
      /** Cloud hearing is on: a turn's words come from Gemini when it answers in time. */
      cloudHearing: () => boolean;
    }
  ) {
    // On the click: the reply's sound plays without another gesture.
    void this.#output.resume();
    this.#layer = new VoiceLayer(
      (input, signal) =>
        this.transport.client.voice.converse(
          { ...input, language: VOICE_LANGUAGE },
          { signal }
        ),
      // A reply started early acts only once it is kept.
      (name, args) => {
        const turn = this.#turn;
        if (turn == null) return Promise.reject(new Error("no turn"));
        return turn.gate.then(() => this.#act(name, args));
      },
      () => this.#status(),
      (line) => this.#log(line)
    );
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
        if (this.#turns.phase !== "waiting" && heard !== "") {
          this.#liveHeard = heard;
          this.deps.words([this.#carry, heard].filter(Boolean).join(" "));
        }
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
    this.#startedAt = Date.now();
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
      // Not waited for: the words decide until it is ready.
      const judge = startModelWorker("turn-end", SMART_TURN_MODEL_ID);
      this.#judge = judge;
      void judge.ready.then(
        () => {
          this.#turnEnd = (audio) => judge.turnEnd(audio);
          // It hears an unfinished turn well: a thinking pause can be longer.
          this.#turns.options.extendMs = SMART_TURN_EXTEND_MS;
          stage("end of turn ready");
        },
        (error: unknown) =>
          this.#log(`end of turn not ready, the words decide: ${String(error)}`)
      );
      stage("turn detector ready");
      if (this.#cloudOn()) warmVoiceLines(this.transport, this.deps.voice());
      void this.#listener.ready.then(
        () => stage("speech to text ready"),
        () => undefined
      );
      void this.#speaker?.ready.then(
        () => stage("in-app voice ready"),
        () => undefined
      );
      // With the cloud voice on, the in-app voice is only its stand-in: it
      // goes on loading, and listening does not wait for it (its 114 MB
      // took 2 s of an 8 s first start on the rig).
      await Promise.all([
        this.#listener.ready,
        this.#cloudOn() ? undefined : this.#speaker?.ready,
      ]).catch((error: unknown) => {
        throw new ModelsNotReady("a voice model is not ready", {
          cause: error,
        });
      });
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
      this.#turns.duckOnSpeech = mic.echoCancelled;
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
        thread = store.subscribe(() => this.#watchWork());
      }
      this.#watchWork();
    };
    watch();
    const host = this.session.hostStore.subscribe(watch);
    this.#unsubscribe = () => {
      host.unsubscribe();
      thread?.unsubscribe();
    };
  }

  /** This press of the voice button: one session, one card in the chat. */
  readonly #sessionId = crypto.randomUUID().replace(/-/g, "");
  #startedAt = Date.now();
  /** Its "Started" marker is in the chat (written at the first thing the user said). */
  #inChat = false;

  #markStarted(): void {
    if (this.#inChat) return;
    this.#inChat = true;
    void this.session
      .voiceSession({
        sessionId: this.#sessionId,
        phase: "started",
        at: this.#startedAt,
      })
      .catch((error: unknown) =>
        this.#log(`could not mark the start: ${String(error)}`)
      );
  }

  /** Voice mode ends with its sound; work it handed off goes on (only "stop" or the Stop button ends that). */
  stop(): void {
    if (!this.alive) return;
    this.alive = false;
    if (this.#inChat) {
      const entries = this.#layer.transcript();
      void this.session
        .voiceSession({
          sessionId: this.#sessionId,
          phase: "ended",
          at: Date.now(),
          startedAt: this.#startedAt,
          summary: (
            entries.find((entry) => entry.role === "user")?.text ?? ""
          ).slice(0, 300),
          entries,
        })
        .catch((error: unknown) =>
          this.#log(`could not keep the transcript: ${String(error)}`)
        );
    }
    this.#downloads.abort();
    this.deps.progress(null);
    this.#mic?.stop();
    this.#notice?.stop();
    const turn = this.#turn;
    this.#turn = null;
    turn?.abort.abort();
    turn?.speaker.stop();
    this.#unsubscribe?.();
    this.#listener?.stop();
    this.#judge?.stop();
    this.#speaker?.stop();
    void this.#output.close().catch(() => undefined);
    this.deps.state("off");
  }

  /** Writing down failed (the worker is gone): voice mode ends and says why; a reply under way goes on. */
  #failed(error: unknown): void {
    console.warn("[voice] could not write down speech", error);
    if (!this.alive) return;
    this.deps.error("transcription-failed");
    this.stop();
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
    const voice = this.deps.voice();
    const clip = CLIPS.get(clipKey(voice, text));
    if (this.#cloudOn() && clip != null) {
      yield* clip;
      return;
    }
    if (this.#cloudOn()) {
      const asked = performance.now();
      let sound = 0;
      let failed: string | null = null;
      const made: { audio: Float32Array; rate: number }[] = [];
      try {
        const events = await this.transport.client.voice.speak(
          { text, voice },
          { signal }
        );
        for await (const event of events) {
          if (event.type === "audio") {
            const pcm = new Int16Array(event.data.slice().buffer);
            sound += pcm.length / event.rate;
            const chunk = {
              audio: Float32Array.from(pcm, (sample) => sample / 32768),
              rate: event.rate,
            };
            made.push(chunk);
            yield chunk;
          } else if (event.type === "end") {
            this.#log(
              `cloud voice (${voice}): ${text.length} chars, ${sound.toFixed(1)} s of sound in ${Math.round(performance.now() - asked)} ms, credits ${event.credits ?? "not given"}${event.replayed ? ", the router's second copy cut off" : ""}`
            );
            if (soundTooLong(text, sound))
              this.#log(
                `cloud voice: ${sound.toFixed(1)} s of sound is too long for ${text.length} chars; it said words that are not in the text`
              );
          } else failed = event.error;
        }
      } catch (error) {
        if (signal.aborted) return;
        failed = String(error);
      }
      if (sound > 0 || signal.aborted) {
        this.#cloudFailures = 0;
        if (
          sound > 0 &&
          !signal.aborted &&
          failed == null &&
          ACK_LINES.has(text) &&
          !soundTooLong(text, sound)
        )
          CLIPS.set(clipKey(voice, text), made);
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
    if (speechMs < STOP_WORD_MS) {
      this.#unduck();
      return;
    }
    void this.#listenIn(audio)
      .then((heard) => {
        if (heard === "") {
          this.#log(`over the reply: no words in ${speechMs} ms of speech`);
          this.#unduck();
          return;
        }
        const echoCancelled = this.#turns.duckOnSpeech;
        const theirs =
          userWords(heard, this.#said, echoCancelled) &&
          (speechMs >= MIN_CUT_SPEECH_MS ||
            echoCancelled ||
            wordsOf(heard).some((word) => STOP_WORDS.has(word)));
        this.#log(
          `over the reply: "${heard}" (${theirs ? "the user" : "its own voice"})`
        );
        if (!theirs) {
          this.#unduck();
          return;
        }
        this.#frames = this.#frames.then(() => {
          if (!this.alive || !this.#turns.cutIn(from)) return;
          this.#notice?.stop();
          this.#takeFloor();
          this.#set("hearing");
        });
      })
      .catch((error: unknown) => this.#failed(error));
  }

  /** What ducked the reply was not the user: it is at full again. */
  #unduck(): void {
    this.#turns.unduck();
    this.#turn?.speaker.duck(false);
    this.#notice?.duck(false);
  }

  /** The Stop button: the reply stops, and its words are not kept. */
  cutIn(): void {
    if (this.#takeFloor() == null) return;
    this.#carry = "";
    this.#frames = this.#frames.then(() => this.#listen());
  }

  /**
   * At a pause, what the user said decides: words take the floor (unless
   * they answer the reply's question); nothing lets the reply go on. A turn
   * the reply was held for (`sustained`) is the user's only by the rule for
   * words heard under it (userWords): its own voice, or noise, lets it go
   * on. Returns the words that are the user's turn.
   */
  #decide(heard: string): string {
    const turn = this.#turn;
    const held = this.#held;
    this.#held = false;
    if (turn == null) return heard;
    const theirs =
      heard !== "" &&
      (!held || userWords(heard, this.#said, this.#turns.duckOnSpeech));
    if (theirs) {
      this.#takeFloor();
      return heard;
    }
    if (heard !== "") this.#log(`over the reply: "${heard}" (its own voice)`);
    turn.speaker.release();
    this.#set(turn.speaker.busy() ? "speaking" : "thinking");
    return "";
  }

  /**
   * The user has the floor again while the talker is in flight: its call and
   * sound stop (never the work). Before its first sound, its turn's words are
   * kept to join what the user says now; after, its transcript keeps what
   * was heard.
   */
  #takeFloor(): Turn | null {
    const turn = this.#turn;
    if (turn == null) return null;
    this.#turn = null;
    const heard = turn.speaker.heard();
    turn.abort.abort();
    turn.speaker.stop();
    if (turn.speaker.firstSoundAt() == null && this.#layer.retract()) {
      this.#carry = [this.#carry, turn.text].filter(Boolean).join(" ");
      this.#log("went on before it was said: one turn");
    } else {
      this.#layer.cut(heard);
      this.#log(`cut in; heard: "${heard}"`);
    }
    return turn;
  }

  /** What a stretch said, and whether it sounds finished (Smart Turn; the words without it). */
  async #verdict(
    audio: Float32Array
  ): Promise<{ heard: string; finished: boolean; how: string }> {
    const judged = performance.now();
    const ended = this.#turnEnd?.(audio).then(
      (probability) => ({
        probability,
        ms: Math.round(performance.now() - judged),
      }),
      () => null
    );
    const heard = await this.#hear(audio);
    const intonation = (await ended) ?? null;
    // A word or two, only just finished ("Hey", "So"), is mostly a lead-in:
    // it waits the extension, and speech in it is the same turn (Mac, 16 Dec:
    // one word at 0.52 was sent). Whole questions read 0.57 and up (rig).
    const unsure =
      intonation != null &&
      intonation.probability < SMART_TURN_SURE &&
      wordsOf(heard).length <= 2;
    return {
      heard,
      finished:
        intonation == null
          ? soundsFinished(heard)
          : intonation.probability >= SMART_TURN_FINISHED && !unsure,
      how:
        intonation == null
          ? "words"
          : `intonation ${intonation.probability.toFixed(2)} in ${intonation.ms} ms${unsure ? ", short and unsure" : ""}`,
    };
  }

  /**
   * Quiet for `earlyMs`: what was said is written down and judged at once.
   * Finished, with nothing else in flight, a reply starts on it, held: the
   * pause lets it be heard; speech before then drops it.
   */
  #earlyStart(audio: Float32Array): void {
    const early: Early = {
      verdict: this.#verdict(audio),
      speechEnd: performance.now() - this.#turns.options.earlyMs - FRAME_MS,
      paused: false,
      dropped: false,
      turn: null,
    };
    early.verdict.catch(() => undefined);
    this.#early = early;
    void early.verdict.then(
      ({ heard, finished, how }) => {
        if (early.paused || early.dropped || this.#early !== early) return;
        if (!finished || heard === "" || onlyStop(heard) || this.#turn != null)
          return;
        if (!this.alive) return;
        this.#log(`early: "${heard}" finished (${how}): a reply starts, held`);
        const now = performance.now();
        void this.#talk(
          {
            role: "user",
            content: [this.#carry, heard].filter(Boolean).join(" "),
          },
          { speechEnd: early.speechEnd, called: now, transcribed: now },
          undefined,
          true
        );
        early.turn = this.#turn;
      },
      () => undefined
    );
  }

  /** The pause came with no more speech: the reply started early is the user's turn's. */
  #keepEarly(turn: Turn): void {
    turn.held = false;
    turn.open();
    this.#carry = "";
    this.deps.error(null);
    this.#log(`heard: ${turn.text} (started early)`);
    this.#markStarted();
    turn.speaker.release();
    if (turn.ended && !turn.speaker.busy()) {
      this.#finish(turn);
      return;
    }
    if (turn.speaker.busy() && !this.#mute) this.#set("speaking");
    else {
      this.#set("thinking");
      this.deps.words(turn.text);
    }
  }

  /** The user went on: the reply started early stops unheard, and nothing of it is kept. */
  #dropEarly(turn: Turn): void {
    if (this.#turn !== turn) return;
    this.#turn = null;
    turn.shut();
    turn.abort.abort();
    turn.speaker.stop();
    this.#layer.retract();
    this.#log("early: they went on, the reply started early is dropped");
  }

  /** A stretch of speech written down; noise written down as no words is nothing. */
  async #listenIn(audio: Float32Array): Promise<string> {
    if (silent(audio) || this.#listener == null) return "";
    const heard = cleanTranscript(await this.#listener.asr(leadIn(audio)));
    return hasWords(heard) ? heard : "";
  }

  /**
   * A turn's words: Moonshine's, or, with cloud hearing on, Gemini's when
   * they come within CLOUD_HEARING_MS (16 Dec comparison, Flash-Lite: 16% of words
   * misheard against 29%). Late, failed or empty, Moonshine's are kept. When
   * the two read the turn differently, Moonshine's stand in for the live
   * words, so work from it waits for a yes (heardUnsure).
   */
  async #hear(audio: Float32Array): Promise<string> {
    const local = this.#listenIn(audio);
    if (!this.deps.cloudHearing() || silent(audio)) return local;
    const asked = performance.now();
    const cloud = this.transport.client.voice
      .hear({ audio: pcm16Of(leadIn(audio)) })
      .then(
        (result) => {
          const ms = Math.round(performance.now() - asked);
          if (result.error != null)
            this.#log(`cloud hearing: ${result.error} (${ms} ms)`);
          else if (ms > CLOUD_HEARING_MS)
            this.#log(
              `cloud hearing: came in ${ms} ms, too late: "${result.text ?? ""}"`
            );
          return cleanTranscript(result.text ?? "");
        },
        (error: unknown) => {
          this.#log(`cloud hearing: failed, ${String(error).slice(0, 160)}`);
          return "";
        }
      );
    let late!: ReturnType<typeof setTimeout>;
    const timer = new Promise<null>((resolve) => {
      late = setTimeout(() => resolve(null), CLOUD_HEARING_MS);
    });
    const [mine, theirs] = await Promise.all([
      local,
      Promise.race([cloud, timer]).finally(() => clearTimeout(late)),
    ]);
    const ms = Math.round(performance.now() - asked);
    if (theirs == null) {
      this.#log(
        `cloud hearing: nothing in ${CLOUD_HEARING_MS} ms, kept "${mine}"`
      );
      return mine;
    }
    if (!hasWords(theirs)) return mine;
    this.#log(
      `cloud hearing: "${theirs}" in ${ms} ms (on the device: "${mine}")`
    );
    if (mine !== "" && heardUnsure(theirs, mine)) this.#liveHeard = mine;
    return theirs;
  }

  #store() {
    return this.session.hostStore.state.store.state;
  }

  #status(): string {
    const { messages } = this.session.hostStore.state;
    const store = this.#store();
    return workStatus(
      {
        messages,
        active: store.runs.active,
        outcomes: store.runs.outcomes,
        card: waitingCard(store.permissions.items[0]),
      },
      Date.now()
    );
  }

  /** One of the talker's actions, run on the chat: its result in words, always. */
  async #act(name: string, args: Record<string, string>): Promise<string> {
    const active = this.#store().runs.active;
    const start = async (instructions: string) => {
      if (instructions.trim() === "") return "Nothing to do was given.";
      const turn = this.#turn;
      if (turn?.unsure === true && !turn.confirms) {
        this.#askedToConfirm = true;
        this.#log(`work held for a yes: heard "${turn.text}"`);
        return `Not started: what was heard ("${turn.text}") may be misheard. In one short line, say what you would do and ask if that's right. Start it only when they say yes.`;
      }
      const sent = await this.deps
        .send()(instructions)
        .catch((): VoiceSent => ({ kind: "not-sent" }));
      if (sent.kind !== "started")
        return "The chat did not take it, so it was not started. Say so plainly.";
      this.#task = sent.runId;
      return "Started. The work agent is on it; a work update comes when it ends.";
    };
    const steer = async (message: string) =>
      (await this.deps
        .steer()(message)
        .catch(() => false))
        ? "Sent to the work agent; it reads it after its current step."
        : "It could not be sent to the work agent. Say so plainly.";
    switch (name) {
      case "start_task":
        return active != null
          ? "A task is already running: steer it with steer_task, or stop it first if the user wants a new one."
          : start(args.instructions ?? "");
      case "steer_task":
        return active != null
          ? steer(args.message ?? "")
          : start(args.message ?? "");
      case "stop_task":
        if (active == null) return "No task is running.";
        await this.session.cancelRun(active.runId);
        return "Stopped.";
      case "task_status":
        return this.#status();
      case "show_preview":
        return active != null ? steer(SHOW_PREVIEW) : start(SHOW_PREVIEW);
      case "get_account": {
        const account = await this.transport.client.account.abacus({
          refresh: true,
        });
        if (account == null) return "Not signed in: the credits can't be seen.";
        const { plan, credits_granted: granted, credits_used: used } = account;
        if (granted == null || used == null)
          return `Plan: ${plan ?? "unknown"}. The account does not show its credits.`;
        const renews =
          account.credits_reset_at != null
            ? ` They renew on ${new Date(account.credits_reset_at).toDateString()}.`
            : "";
        return `Plan: ${plan ?? "unknown"}. Credits left: ${Math.max(0, Math.round(granted - used))} of ${Math.round(granted)}.${renews}`;
      }
      case "answer_card": {
        const card = waitingCard(this.#store().permissions.items[0]);
        if (card == null) return "No card is waiting.";
        const choice = args.choice ?? "";
        if (card.question != null) {
          const sent = await this.deps
            .send()(choice)
            .catch((): VoiceSent => ({ kind: "not-sent" }));
          return sent.kind === "answered"
            ? `Answered: ${choice}.`
            : "The answer did not go through.";
        }
        const allow = !/\b(?:deny|no|don't|do not|reject|cancel)\b/i.test(
          choice
        );
        return (await this.deps
          .decide()(allow)
          .catch(() => false))
          ? allow
            ? "Allowed."
            : "Denied."
          : "The answer did not go through.";
      }
      default:
        return `There is no action called ${name}.`;
    }
  }

  /**
   * The talker could not answer: the voice says `line` (that it could not
   * reach it, or the news it was to tell, plainly), then listening.
   */
  #notSent(text: string, line = NO_TALKER_LINE): void {
    this.#log(`could not answer: ${text}`);
    if (line === NO_TALKER_LINE) this.deps.error("not-sent");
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
    this.#say(notice, line);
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
    this.#micLog();
    this.#frames = this.#frames
      .then(async () => {
        if (!this.alive || !this.#ready || this.#vad == null) return;
        // The microphone's first moments (its gain settling, the click of
        // it opening) are not speech.
        if (++this.#micFrames <= MIC_SETTLE_FRAMES) return;
        const probability = await this.#vad.probability(frame);
        const mic = this.#heardMic;
        mic.judged++;
        mic.level = Math.max(mic.level, rms(frame));
        mic.speech = Math.max(mic.speech, probability);
        const turn = this.#turn;
        // Any sound voice mode makes (a reply, a notice) is not the user;
        // a piece still being made is silence, and speech in it is theirs.
        const sounding =
          turn?.speaker.sounding() === true ||
          this.#notice?.sounding() === true;
        this.deps.level(sounding ? 0 : levelOf(frame));
        this.#liveWords(probability);
        for (const event of this.#turns.frame(probability, frame, sounding)) {
          if (event.type === "duck" || event.type === "unduck") {
            turn?.speaker.duck(event.type === "duck");
            this.#notice?.duck(event.type === "duck");
            if (event.type === "duck") this.#log("over the reply: ducked");
            continue;
          }
          if (event.type === "barge-in") {
            this.#log("over the reply: the user, cut");
            continue;
          }
          if (event.type === "overheard") {
            this.#overheard(event.from, event.audio, event.speechMs);
            continue;
          }
          if (event.type === "sustained") {
            // The user, most likely: the reply holds (its sound stops, so echo
            // cancelling lets them through whole), and their turn starts where
            // they began. Its pause decides: words take the floor, none let
            // the reply go on (#decide).
            if (!this.#turns.cutIn(event.from)) continue;
            this.#held = turn != null;
            turn?.speaker.hold();
            turn?.speaker.duck(false);
            this.#notice?.stop();
            this.#log("over the reply: held, someone is speaking");
            this.#set("hearing");
            continue;
          }
          if (event.type === "speech-start") {
            mic.starts++;
            this.#log("speech started");
            // A turn in flight holds its sound until the pause decides (over
            // its sound only past the echo margin: the barge-in before this).
            turn?.speaker.hold();
            this.#notice?.stop();
            this.#set("hearing");
          } else if (event.type === "early") {
            this.#earlyStart(event.audio);
          } else if (event.type === "resumed") {
            const early = this.#early;
            this.#early = null;
            if (early != null) {
              early.dropped = true;
              if (early.turn != null) this.#dropEarly(early.turn);
            }
          } else if (event.type === "pause") {
            // What was handed out early is what this pause holds (speech
            // since would have been `resumed`): its verdict is this one's.
            const early = this.#early;
            this.#early = null;
            if (early != null) early.paused = true;
            const speechEnd =
              early?.speechEnd ??
              performance.now() - this.#turns.options.hangoverMs - FRAME_MS;
            // Off the frame chain: frames keep coming while it is written
            // down, so speech that resumes continues the same turn. How it
            // was said is judged meanwhile.
            void (early?.verdict ?? this.#verdict(event.audio))
              .then((verdict) => {
                const { heard, finished } = verdict;
                if (early?.turn != null) {
                  // A reply already started on it: the pause lets it be heard.
                  this.#turns.settle(event.id, true);
                  if (this.#turn === early.turn) this.#keepEarly(early.turn);
                  return;
                }
                const theirs = this.#decide(heard);
                // Words that were not the user's end the turn at once: the reply goes on.
                const done = finished || theirs !== heard;
                this.#log(
                  `pause (${(event.audio.length / 16000).toFixed(1)} s): "${heard}" ${done ? "finished" : "unfinished, waiting"} (${verdict.how})`
                );
                const called = performance.now();
                for (const next of this.#turns.settle(event.id, done))
                  if (next.type === "end")
                    void this.#send(theirs, speechEnd, called);
              })
              .catch((error: unknown) => this.#failed(error));
          } else if (event.type === "end") {
            const called = performance.now();
            const speechEnd =
              called -
              FRAME_MS -
              this.#turns.options.hangoverMs -
              this.#turns.options.extendMs;
            void this.#hear(event.audio)
              .then((heard) =>
                this.#send(this.#decide(heard), speechEnd, called)
              )
              .catch((error: unknown) => this.#failed(error));
          }
        }
      })
      .catch((error: unknown) => {
        // One bad frame never ends listening.
        console.warn("[voice] frame failed", error);
      });
  }

  /** Counts a frame in; every MIC_LOG_MS, the line for the time before. */
  #micLog(): void {
    const mic = this.#heardMic;
    mic.in++;
    const now = performance.now();
    if (mic.at === 0) mic.at = now;
    if (now - mic.at < MIC_LOG_MS || !this.#ready) return;
    this.#log(
      `mic ${((now - mic.at) / 1000).toFixed(0)} s: ${mic.in} frames, ${mic.judged} judged, level ${mic.level.toFixed(3)}, speech ${mic.speech.toFixed(2)}, ${mic.starts} start${mic.starts === 1 ? "" : "s"} (${this.#turns.phase}, mic ${this.#mic?.state() ?? "none"})`
    );
    this.#heardMic = {
      at: now,
      in: 0,
      judged: 0,
      level: 0,
      speech: 0,
      starts: 0,
    };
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
    // Only "stop": the talker has stopped (the user took the floor), and nothing is said back.
    if (onlyStop(heard)) {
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
    this.#log(`heard: ${text}`);
    this.#markStarted();
    void this.#talk(
      { role: "user", content: text },
      { speechEnd, called, transcribed }
    );
  }

  /** The talker's reply, said sentence by sentence as it streams. */
  async #talk(
    entry: { role: "user" | "event"; content: string },
    times: { speechEnd: number; called: number; transcribed: number },
    /** For news: said if the talker cannot tell it, so it is never lost. */
    fallback?: string,
    /** Started before the pause: held until #keepEarly. */
    held = false
  ): Promise<void> {
    let open!: () => void;
    let shut!: () => void;
    const gate = new Promise<void>((resolve, reject) => {
      open = resolve;
      shut = () => reject(new Error("dropped"));
    });
    gate.catch(() => undefined);
    if (!held) open();
    const turn: Turn = {
      held,
      gate,
      open,
      shut,
      text: entry.role === "user" ? entry.content : "",
      unsure:
        entry.role === "user" && heardUnsure(entry.content, this.#liveHeard),
      confirms: entry.role === "user" && this.#askedToConfirm,
      ...times,
      speaker: createSpeaker(() => this.#voiceFor(), this.#output),
      abort: new AbortController(),
      firstText: null,
      firstClause: null,
      ended: false,
    };
    turn.speaker.onIdle(() => {
      if (this.#turn === turn && turn.ended && !turn.held) this.#finish(turn);
    });
    if (entry.role === "user") {
      this.#liveHeard = "";
      this.#askedToConfirm = false;
    }
    // In flight from here: speech or Stop takes the floor.
    this.#turn = turn;
    if (held) turn.speaker.hold();
    else {
      this.#set("thinking");
      // The words heard settle into what was sent, shown until the reply speaks.
      if (entry.role === "user") this.deps.words(entry.content);
    }
    const splitter = new SentenceSplitter();
    let first = true;
    const say = (sentences: string[]) => {
      if (this.#turn !== turn) return;
      for (const written of sentences) {
        const sentence = spokenForm(written, first);
        if (sentence === "") continue;
        first = false;
        turn.firstClause ??= performance.now();
        this.#say(turn.speaker, sentence);
        if (!this.#mute && !turn.held) this.#set("speaking");
      }
    };
    try {
      for await (const words of this.#layer.reply(entry, turn.abort.signal)) {
        turn.firstText ??= performance.now();
        say(splitter.push(words));
      }
      say(splitter.flush());
    } catch (error) {
      if (turn.abort.signal.aborted || this.#turn !== turn) return;
      this.#turn = null;
      turn.speaker.stop();
      this.#notSent(String(error), fallback);
      return;
    }
    if (this.#turn !== turn) return;
    turn.ended = true;
    // Held, it is over only once kept and said.
    if (!turn.speaker.busy() && !turn.held) this.#finish(turn);
  }

  /**
   * News from the work, followed on the chat's stores: a card that waits on
   * the user, and the end of the task the talker started. Each is told once,
   * when neither the user nor the talker is talking.
   */
  #watchWork(): void {
    const store = this.#store();
    const card = waitingCard(store.permissions.items[0]);
    if (card != null && card.id !== this.#toldCard) {
      this.#toldCard = card.id;
      this.#news.push({
        content: `${cardLine(card)} Read it to the user in one line and wait for their answer.`,
        fallback:
          card.question != null
            ? `${card.question} The choices are on screen.`
            : `The work needs your OK to ${card.permission ?? "go on"}. Say allow or deny.`,
      });
    }
    const ended = store.runs.outcomes.find(
      (outcome) => outcome.runId === this.#task
    );
    if (ended != null) {
      this.#task = null;
      const how =
        ended.kind === "success"
          ? "finished"
          : ended.kind === "cancelled"
            ? "was stopped"
            : "failed";
      this.#news.push({
        content: `The task you started ${how}. From its final words in the work status, tell the user the outcome and the one thing they must decide, if any, in one or two short sentences, and point them to the screen. No paths, file names or code.`,
        fallback:
          ended.kind === "success"
            ? "That's done. Have a look at the screen."
            : ended.kind === "cancelled"
              ? "The task was stopped."
              : "The task failed. The chat says why.",
      });
    }
    this.#tell();
  }

  #tell(): void {
    if (!this.alive || !this.#ready || this.#turn != null) return;
    if (this.#turns.phase !== "waiting") return;
    const news = this.#news.shift();
    if (news == null) return;
    const now = performance.now();
    void this.#talk(
      { role: "event", content: news.content },
      { speechEnd: now, called: now, transcribed: now },
      news.fallback
    );
  }

  #finish(turn: Turn): void {
    const first = turn.speaker.firstSoundAt();
    const ms = (at: number | null) =>
      at == null ? "-" : `${Math.round(at - turn.speechEnd)} ms`;
    if (turn.text !== "")
      this.#log(
        `turn: called ${ms(turn.called)}, transcript ${ms(turn.transcribed)}, first text ${ms(turn.firstText)}, first clause ${ms(turn.firstClause)}, first sound ${ms(first)} after the end of speech`
      );
    if (this.#turn === turn) this.#turn = null;
    this.#frames = this.#frames.then(() => {
      this.#listen();
      this.#tell();
    });
  }
}

export const useVoiceMode = ({
  session,
  threadId,
  transport,
  begin,
  send,
  steer,
  decide,
}: {
  session: ThreadSession;
  threadId: string;
  transport: Transport | null;
  /** Where there is no chat yet: makes it, and voice mode starts as it opens (voiceOnOpen). */
  begin?: () => void;
  /** Starts a task with the talker's words, or answers the open question with them. */
  send(text: string): Promise<VoiceSent>;
  /** Adds to the run going, as typing during it would. */
  steer(text: string): Promise<boolean>;
  /** Answers the waiting permission card. */
  decide(allow: boolean): Promise<boolean>;
}) => {
  const [state, setState] = useState<VoiceModeState>("off");
  const [error, setError] = useState<VoiceModeError | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [level, setLevel] = useState(0);
  const [words, setWords] = useState<string | null>(null);
  const loop = useRef<VoiceLoop | null>(null);
  const prefs = usePrefs();
  const voice = voiceNameOf(prefs.voiceName);
  const voiceRef = useRef(voice);
  const cloudHearing = prefs.voiceCloudHearing === true;
  const cloudHearingRef = useRef(cloudHearing);
  // The composer's latest send: it reads its current state.
  const sendRef = useRef(send);
  const steerRef = useRef(steer);
  const decideRef = useRef(decide);
  useEffect(() => {
    sendRef.current = send;
    steerRef.current = steer;
    decideRef.current = decide;
    voiceRef.current = voice;
    cloudHearingRef.current = cloudHearing;
  });

  const end = () => {
    loop.current?.stop();
    loop.current = null;
  };
  // Another chat, or the composer gone: voice mode ends; work it handed off goes on.
  useEffect(() => () => end(), [threadId]);

  const start = () => {
    if (transport == null) {
      begin?.();
      return;
    }
    if (loop.current != null) return;
    setError(null);
    const next = new VoiceLoop(session, transport, {
      send: () => sendRef.current,
      steer: () => steerRef.current,
      decide: () => decideRef.current,
      state: (value) => {
        setState(value);
        if (value === "off" && loop.current === next) loop.current = null;
      },
      error: setError,
      progress: setProgress,
      level: setLevel,
      words: setWords,
      voice: () => voiceRef.current,
      cloudHearing: () => cloudHearingRef.current,
    });
    loop.current = next;
    void next.start();
  };

  // Opened by a new chat's voice button: it starts at once.
  const startOnOpen = useEffectEvent(() => {
    if (transport != null && voiceOnOpen.delete(threadId)) start();
  });
  useEffect(() => startOnOpen(), [threadId, transport]);

  return {
    /** Voice mode can run here (a chat on the desktop app, or a new one it makes). */
    available: transport != null || begin != null,
    state,
    error,
    /** First-time model downloads while it starts: how far, or null. */
    progress,
    /** The microphone's loudness while listening, 0–1, for the bar's waveform. */
    level,
    /** What the user is saying, as they say it; null when they are not. */
    words,
    start,
    /** End: voice mode ends; the work goes on (the Stop button ends that). */
    stop: end,
    /** The Stop button: the same as talking over the reply. */
    interrupt: () => loop.current?.cutIn(),
  };
};
