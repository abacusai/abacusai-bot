import type {
  VoiceTalk,
  VoiceTalkMessage,
} from "@abacus-ai/contract/contract/voice";
import {
  isWhisperModel,
  MOONSHINE_MODEL_ID,
  SMART_TURN_MODEL_ID,
  SPEECH_VOICE_MODEL_ID,
  type VoiceName,
  voiceNameOf,
} from "@abacus-ai/contract/voice";
import {
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { usePrefs } from "#renderer/data/db/prefs";
import { followNotices } from "#renderer/data/queries/notices";
import type { Transport } from "#renderer/data/transport";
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
 * steer, stop, status, preview and account. Completion events are speech-only.
 * Cards are read and answered locally, outside the talker's action loop.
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
import { IS_ELECTRON } from "#renderer/lib/platform";
import {
  captureHidden,
  stopWhenHidden,
} from "#renderer/lib/voice/capture-lifetime";
import { voiceModeDownloadPercent } from "#renderer/lib/voice/download-status";
import { englishReply, REPEAT, unclear } from "#renderer/lib/voice/english";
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
  cachedAck,
  rememberAck,
  type Clip,
  soundTooLong,
} from "#renderer/lib/voice/voice-clips";
import { VoiceLayer } from "#renderer/lib/voice/voice-layer";
import { voiceOnOpen } from "#renderer/lib/voice/voice-on-open";
import { cleanTranscript, configureVoice } from "#renderer/lib/voice/whisper";
import { workStatus } from "#renderer/lib/voice/work-status";

import type { ThreadSession } from "../runtime/session";
import { spokenCard, type SpokenCard } from "./voice-card";

/** Below this loudness (RMS) a clip is room noise: nothing to write down, as in dictation. */
const SILENCE_RMS = 0.003;
const rms = (samples: Float32Array): number => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length));
};
const silent = (samples: Float32Array): boolean => rms(samples) < SILENCE_RMS;
// Moonshine switches between digits and spoken numbers as it gains
// context. Compare like forms without changing the transcript or actions.
const SMALL_NUMBERS =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " "
  );
const TENS =
  "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const comparisonWords = (text: string): string[] => {
  const words = wordsOf(text);
  const result: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const ten = TENS.indexOf(word);
    if (ten >= 2) {
      const unit = SMALL_NUMBERS.indexOf(words[i + 1] ?? "");
      const compound = unit > 0 && unit < 10;
      result.push(String(10 * ten + (compound ? unit : 0)));
      if (compound) i++;
    } else {
      const n = SMALL_NUMBERS.indexOf(word);
      result.push(n < 0 ? word : String(n));
    }
  }
  return result;
};

// Live recognition is a rolling window, not necessarily the opening words.
const conflicts = (heard: string, live: string): boolean => {
  const words = comparisonWords(heard);
  const early = comparisonWords(live);
  if (!early.length) return false;
  const negative = (list: string[]) =>
    list.some((word) =>
      /^(no|not|never|without|cannot|dont|.*n't)$/.test(word)
    );
  if (negative(words) !== negative(early)) return true;
  const final = new Set(words);
  return (
    early.length >= 2 &&
    early.filter((word) => final.has(word)).length / early.length < 0.5
  );
};

/** How long a turn waits for cloud hearing's words before it keeps Moonshine's. */
const CLOUD_HEARING_MS = 1_500;

/** Float samples as pcm16 bytes, for cloud hearing. */
const pcm16Of = (audio: Float32Array): Uint8Array<ArrayBuffer> => {
  if (audio.length > 500_000) throw new RangeError("Audio too long");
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
  { kind: "started"; messageId: string; runId: string } | { kind: "not-sent" };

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
 * When neither the words nor Smart Turn sound finished, this much more silence ends
 * the turn anyway (with the pause's own, about 2.4 s): a thinking pause.
 */
const SMART_TURN_EXTEND_MS = 2_000;
const FRAGMENT_EXTEND_MS = 480;

/**
 * A turn that only says to stop ("Stop.", "Wait a second", "OK, stop
 * please"): the reply stops, and nothing is sent; voice mode listens.
 */
export const onlyStop = (text: string): boolean =>
  /^(?:(?:ok|okay|hey|please|just|no)\s+)*(?:stop|wait|pause|hold on|quiet|enough|shh+|be quiet)(?:\s+(?:please|now|there|it|a (?:second|sec|moment|minute)))*$/u.test(
    wordsOf(text).join(" ")
  );

// Give a fragment a short chance to continue even with final intonation.
// Conversely, when only the words sound complete, keep the ordinary grace
// period instead of waiting out a full thinking pause.
const smartExtension = (
  heard: string,
  finished: boolean,
  interrupting: boolean
): number => {
  const complete = soundsFinished(heard);
  const short = wordsOf(heard).length <= 2;
  const punctuated = /[.?!]$/.test(heard);
  if (!finished)
    return complete && !short && punctuated
      ? DEFAULT_TURN_TAKING.extendMs
      : SMART_TURN_EXTEND_MS;
  if (
    interrupting ||
    !heard ||
    onlyStop(heard) ||
    /^(yes|no|ok|okay|thanks)$/i.test(heard)
  )
    return 0;
  return !complete || (short && !punctuated) ? FRAGMENT_EXTEND_MS : 0;
};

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
  entry: { role: "user" | "event"; content: string };
  protected: boolean;
  disagreed: boolean;
  quiet?: boolean;
  text: string;
  /** What was heard may be wrong (few words, or the live words read it otherwise): work waits for a yes. */
  unsure: boolean;
  proposal?: string;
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
}

type Verdict = { heard: string; finished: boolean };

/** News from the work for the talker to tell, and the plain line said if it cannot. */
interface News {
  content: string;
  fallback: string;
}

const sameWords = (a: string, b: string) =>
  wordsOf(a).join(" ") === wordsOf(b).join(" ");
// Remove repeated words in the half-second overlap between ASR windows.
const joinSegments = (before: string, after: string) => {
  const left = before.trim().split(/\s+/);
  const right = after.trim().split(/\s+/);
  for (let n = Math.min(6, left.length, right.length); n > 0; n--) {
    if (sameWords(left.slice(-n).join(" "), right.slice(0, n).join(" "))) {
      return [before, ...right.slice(n)].join(" ").trim();
    }
  }
  return [before, after].filter(Boolean).join(" ");
};
const CONFIRM = "Should I go ahead with that request?";
// Only a clear, standalone build or the subject of the immediately
// preceding app question can bypass a model round trip.
function namedBuild(messages: VoiceTalkMessage[]): string | null {
  const last = messages.at(-1);
  if (last?.role !== "user") return null;
  const text = last.content.trim();
  if (
    /\b(no|not|never|if|instead|cancel|stop|don't|without|or|maybe)\b/i.test(
      text
    )
  )
    return null;
  const request =
    /^(?:please )?(?:build|make|create) (?:me )?(?:an? |the )?([a-z][a-z0-9-]*(?: [a-z0-9-]+){0,3})[.!]?$/i.exec(
      text
    );
  const subject = request?.[1] ?? "";
  if (
    subject &&
    !/^(?:(?:small|simple|new|basic) )?(?:app|website|site|page|it|that|one)$/i.test(
      subject
    ) &&
    (/ (?:app|game|website|site)$/i.test(subject) ||
      /^(calculator|timer|calendar|stopwatch)$/i.test(subject))
  )
    return text;
  const question = messages.at(-2);
  const prior = messages.at(-3);
  if (
    question?.role === "assistant" &&
    /\?\s*$/.test(question.content) &&
    prior?.role === "user" &&
    /^(?:please )?(?:build|make|create) (?:me )?(?:an? |the )?(?:small |simple )?(?:app|website|site)[.!]?$/i.test(
      prior.content
    ) &&
    /^(?:an? |the )?[a-z][a-z0-9-]*(?: [a-z0-9-]+){0,2} (?:app|game|website|site)[.!]?$/i.test(
      text
    )
  )
    return prior.content + " " + text;
  return null;
}

async function* startBuild(
  instructions: string,
  id: string
): AsyncGenerator<VoiceTalk> {
  yield { type: "action", id, name: "start_task", args: { instructions } };
  yield { type: "end", credits: 0 };
}

const MIN_ONSET = 0.009;
const QUIET_ONSET = 0.0045;
const CLEAR_LEVEL = 0.017;

// A lone word decoded from a sustained wash of sound is often an
// invention. Ignore edge silence and look for a syllable rising above
// the rest of the clip. Never use this to veto an interruption.
const steadyBackground = (audio: Float32Array): boolean => {
  const levels: number[] = [];
  for (let i = 0; i + FRAME_SAMPLES <= audio.length; i += FRAME_SAMPLES) {
    const level = rms(audio.subarray(i, i + FRAME_SAMPLES));
    if (level >= SILENCE_RMS) levels.push(level);
  }
  if (levels.length * FRAME_MS < 640) return false;
  const peak = Math.max(...levels);
  return (
    levels.filter((level) => level < peak / 3).length < levels.length * 0.1
  );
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
  #early: Promise<Verdict> | null = null;
  #settled = "";
  #generation = 0;
  #pendingFrames = 0;
  #inference = 0;
  #hearing: AbortController | null = null;
  #segments = Promise.resolve("");
  #segmented = false;
  readonly #capture = new AbortController();
  /** Words of a turn the user went on with before its reply made a sound. */
  #carry = "";
  #withdrawn = false;
  #holdUntil = 0;
  #localCall = 0;
  #queued = "";
  #peak = 0;
  #prob = 0;
  #tail: Speaker | null = null;
  #unclear = false;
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
  #cardKey = "";
  #cardPending = false;
  #announced: SpokenCard | null = null;
  #speechCard: SpokenCard | null = null;
  #cardVersion = 0;
  #speechVersion = 0;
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
  #proposal: string | null = null;
  #disagreed = false;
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
      decide: () => (key: string, text: string) => Promise<boolean>;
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
      async (input, signal) => {
        const turn = this.#turn;
        const build = namedBuild(input.messages);
        if (
          build &&
          !input.final &&
          !turn?.disagreed &&
          !turn?.quiet &&
          !this.#store().runs.active &&
          !this.#store().permissions.items.length
        ) {
          if (turn) turn.unsure = false;
          return startBuild(build, `build-${++this.#localCall}`);
        }
        return englishReply(
          await this.transport.client.voice.converse(
            { ...input, language: VOICE_LANGUAGE },
            { signal }
          ),
          () => {
            if (turn) turn.firstText ??= performance.now();
          },
          turn?.unsure === true
        );
      },

      (name, args) => {
        const turn = this.#turn;
        if (!this.alive || !turn?.text || turn.abort.signal.aborted)
          return Promise.reject(new Error("no turn"));
        return this.#act(name, args);
      },
      () => this.#status(),
      (line) => this.#log(line),
      () => this.#turn?.unsure === true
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
    const generation = this.#generation;
    void this.#listenIn(audio)
      .then((heard) => {
        if (
          this.alive &&
          generation === this.#generation &&
          this.#turns.phase !== "waiting" &&
          heard !== ""
        ) {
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
      const granted = await this.transport.client.voice.requestMicrophone({});
      if (!this.alive) return;
      if (!granted) throw new MicrophoneError("permission-denied");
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
        () => this.#log(`end of turn not ready`)
      );
      stage("turn detector ready");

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
      const mic = await startMicFrames(
        (frame) => this.#onFrame(frame),
        () => {
          if (!this.alive) return;
          this.deps.error("no-microphone");
          this.stop();
        },
        this.#capture.signal
      );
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
      console.warn("[voice] could not start");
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
    this.#tell();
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
      .catch(() => this.#log(`could not mark the start`));
  }

  /** Voice mode ends with its sound; work it handed off goes on (only "stop" or the Stop button ends that). */
  stop(): void {
    if (!this.alive) return;
    this.alive = false;
    this.#capture.abort();
    this.#hearing?.abort();
    this.#mic?.stop();
    if (this.#turn) this.#layer.cut(this.#turn.speaker.heard());
    if (this.#inChat) {
      const entries = this.#layer.transcript();
      const pending = [this.#queued, this.#carry].filter(Boolean).join(" ");
      if (pending) entries.push({ role: "user", text: pending.slice(0, 8000) });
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
        .catch(() => this.#log(`could not keep the transcript`));
    }
    this.#downloads.abort();
    this.deps.progress(null);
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
  #failed(_error: unknown): void {
    console.warn("[voice] could not write down speech");
    if (!this.alive) return;
    this.deps.error("transcription-failed");
    this.stop();
  }

  /**
   * The in-app voice's worker broke: the cloud voice goes on. Without it and
   * without a system voice, said once on the bar, and replies show in the
   * chat only.
   */
  #voiceLost(_error: Error): void {
    if (!this.alive) return;
    console.warn("[voice] the in-app voice stopped");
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
    if (signal.aborted || !this.alive) return;
    if (this.#cloudOn()) {
      const clip = cachedAck(voice, text);
      if (clip) {
        yield* clip;
        return;
      }
      const ack: Clip | null = ACK_LINES.has(text) ? [] : null;
      const asked = performance.now();
      let sound = 0;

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

            ack?.push(chunk);
            yield chunk;
          } else if (event.type === "end") {
            if (ack && !signal.aborted) rememberAck(voice, text, ack);
            this.#log(
              `cloud voice (${voice}): ${text.length} chars, ${sound.toFixed(1)} s of sound in ${Math.round(performance.now() - asked)} ms, credits ${event.credits ?? "not given"}${event.replayed ? ", the router's second copy cut off" : ""}`
            );
            if (soundTooLong(text, sound))
              this.#log(
                `cloud voice: ${sound.toFixed(1)} s of sound is too long for ${text.length} chars; it said words that are not in the text`
              );
          }
        }
      } catch {
        if (signal.aborted) return;
      }
      if (sound > 0 || signal.aborted) {
        this.#cloudFailures = 0;
        return;
      }
      this.#cloudFailures++;
      this.#log(
        `cloud voice failed${this.#cloudOn() ? "" : ": the rest is said on this computer"}`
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
    const speaker = this.#turn?.speaker ?? this.#notice;
    if (!speaker) return;
    void this.#listenIn(audio)
      .then((heard) => {
        if (speaker !== (this.#turn?.speaker ?? this.#notice)) return;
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
        this.#log(`over the reply: (${theirs ? "the user" : "its own voice"})`);
        if (!theirs) {
          this.#unduck();
          return;
        }
        this.#frames = this.#frames.then(() => {
          if (
            !this.alive ||
            speaker !== (this.#turn?.speaker ?? this.#notice) ||
            !this.#turns.cutIn(from)
          )
            return;
          this.#beginSpeech();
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
    this.#proposal = null;
    this.#announced = null;
    this.#notice?.stop();
    this.#notice = null;
    this.#takeFloor();
    this.#carry = "";
    this.#queued = "";
    this.#withdrawn = false;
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
    this.#holdUntil = 0;
    if (turn == null) return heard;
    const theirs =
      heard !== "" &&
      (!held || userWords(heard, this.#said, this.#turns.duckOnSpeech));
    if (
      theirs &&
      turn.protected &&
      turn.speaker.firstSoundAt() == null &&
      !onlyStop(heard)
    ) {
      // One withdrawal per reply. Later fragments wait in order for its end.
      this.#queued = [this.#queued, heard].filter(Boolean).join(" ");
      turn.speaker.release();
      this.#set(turn.speaker.busy() ? "speaking" : "thinking");
      this.#log("continuation queued until reply ends");
      return "";
    }
    if (theirs) {
      this.#takeFloor();
      return heard;
    }
    if (heard !== "") this.#log("over the reply: its own voice");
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
    this.#holdUntil = 0;
    if (this.#queued) {
      this.#carry = [this.#queued, this.#carry].filter(Boolean).join(" ");
      this.#queued = "";
    }
    const heard = turn.speaker.heard();
    turn.abort.abort();
    turn.speaker.stop();
    this.#tail = turn.speaker;
    if (
      turn.speaker.firstSoundAt() == null &&
      (this.#layer.retract(turn.entry) ||
        (turn.text !== "" && !this.#layer.messages.includes(turn.entry)))
    ) {
      this.#withdrawn = true;
      this.#carry = [turn.text, this.#carry].filter(Boolean).join(" ");
      this.#log("went on before it was said: one turn");
    } else {
      this.#layer.cut(heard);
      this.#log("cut in");
    }
    return turn;
  }

  /** What a stretch said, and whether it sounds finished (Smart Turn; the words without it). */
  async #verdict(audio: Float32Array): Promise<Verdict> {
    const ended = this.#turnEnd?.(audio).catch(() => null);
    const heard = await this.#listenIn(audio);
    const intonation = (await ended) ?? null;
    // A word or two, only just finished ("Hey", "So"), is mostly a lead-in:
    // it waits the extension, and speech in it is the same turn (Mac, 16 Dec:
    // one word at 0.52 was sent). Whole questions read 0.57 and up (rig).
    const unsure =
      intonation != null &&
      intonation < SMART_TURN_SURE &&
      wordsOf(heard).length <= 2;
    return {
      heard,
      finished:
        intonation == null
          ? soundsFinished(heard)
          : intonation >= SMART_TURN_FINISHED && !unsure,
    };
  }

  /** A stretch of speech written down; noise written down as no words is nothing. */
  async #listenIn(audio: Float32Array): Promise<string> {
    if (silent(audio) || this.#listener == null) return "";
    if (this.#inference >= 4) throw new Error("Speech recognition overloaded");
    this.#inference++;
    try {
      const heard = cleanTranscript(await this.#listener.asr(leadIn(audio)));
      return hasWords(heard) ? heard : "";
    } finally {
      this.#inference--;
    }
  }

  // Only settled speech may leave the device. Late results cannot act on
  // another turn, even when the transport ignores cancellation.
  async #complete(
    audio: Float32Array,
    mine: string,
    speechEnd: number
  ): Promise<void> {
    const generation = this.#generation;
    const live = this.#liveHeard;
    const called = performance.now();
    const segments = this.#segments;
    this.#segments = Promise.resolve("");
    const segmented = this.#segmented;
    this.#segmented = false;
    const weak = this.#peak < CLEAR_LEVEL || this.#prob < 0.75;
    // Quiet local speech needs a strong VAD peak and the same phrase in
    // two decodes. Never promote a single confirmation or an interruption.
    // Keep the original weak gate for cloud audio and stale continuations.
    const quiet =
      weak &&
      this.#peak >= 0.008 &&
      this.#prob >= 0.99 &&
      !segmented &&
      !this.#held &&
      !this.#turn &&
      !this.#notice &&
      !this.#carry &&
      wordsOf(mine).length >= 3 &&
      sameWords(mine, live);
    this.#peak = this.#prob = 0;
    let heard = mine;
    let engine = "Moonshine";
    let rejected = false;
    if (!weak && this.deps.cloudHearing() && !silent(audio) && this.alive) {
      engine = "Moonshine (cloud fallback)";
      const abort = new AbortController();
      this.#hearing = abort;
      const timer = setTimeout(() => abort.abort(), CLOUD_HEARING_MS);
      try {
        const result = await Promise.race([
          this.transport.client.voice.hear(
            { audio: pcm16Of(leadIn(audio)) },
            { signal: abort.signal }
          ),
          new Promise<null>((resolve) =>
            abort.signal.addEventListener("abort", () => resolve(null), {
              once: true,
            })
          ),
        ]);
        if (
          !abort.signal.aborted &&
          result &&
          !result.error &&
          result.text != null
        ) {
          const cloud = cleanTranscript(result.text);
          rejected = !hasWords(cloud);
          if (hasWords(cloud)) {
            heard = cloud;
            engine = "Gemini";
          }
        }
      } catch {
        /* Local recognition remains available. */
      } finally {
        clearTimeout(timer);
        if (this.#hearing === abort) this.#hearing = null;
      }
    }
    const prefix = await segments;
    if (!this.alive) return;
    this.#log(
      `hearing: ${segmented ? "Moonshine + " : ""}${engine}, peak ${weak ? "weak" : "clear"}`
    );
    if (
      engine !== "Gemini" &&
      !prefix &&
      wordsOf(heard).length === 1 &&
      !onlyStop(heard) &&
      !this.#turn &&
      steadyBackground(audio)
    )
      heard = "";
    const words = joinSegments(prefix, heard);
    if (generation !== this.#generation) {
      // A fresh onset aborted cloud recognition after the previous pause
      // had settled. Its local words belong before the next stretch.
      if (
        words &&
        !weak &&
        !rejected &&
        !unclear(words) &&
        !conflicts(heard, live) &&
        (!this.#held || userWords(words, this.#said, this.#turns.duckOnSpeech))
      )
        this.#carry = [this.#carry, words].filter(Boolean).join(" ");
      return;
    }
    this.#disagreed = !sameWords(mine, heard);
    this.#unclear =
      (weak && !quiet) ||
      rejected ||
      unclear(words) ||
      conflicts(heard, live) ||
      (mine !== "" && conflicts(heard, mine));
    if (this.#unclear && this.#turn) {
      this.#holdUntil = 0;
      this.#turn.speaker.release();
      this.#held = false;
      if (this.#turn)
        this.#set(this.#turn.speaker.busy() ? "speaking" : "thinking");
      return;
    }
    await this.#send(this.#decide(words), speechEnd, called, quiet);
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
        cardWaiting: store.permissions.items.length > 0,
      },
      Date.now()
    );
  }

  /** One of the talker's actions, run on the chat: its result in words, always. */
  async #act(
    name: string,
    args: Record<string, string>
  ): Promise<string | { prompt: string }> {
    if (this.#turn?.disagreed) return { prompt: REPEAT };
    const active = this.#store().runs.active;
    const start = async (instructions: string) => {
      if (instructions.trim() === "") return "Nothing to do was given.";
      const turn = this.#turn;
      if (turn?.unsure) {
        if (instructions.length > 800)
          return "Please ask the user to enter this long task in the chat.";
        turn.proposal = turn.text;
        return { prompt: CONFIRM };
      }
      const sent = await this.deps
        .send()(instructions)
        .catch((): VoiceSent => ({ kind: "not-sent" }));
      if (sent.kind !== "started")
        return "The chat did not take it, so it was not started. Say so plainly.";
      this.#task = sent.runId;
      return "Started. The work agent is on it; a work update comes when it ends.";
    };
    if (
      this.#turn?.unsure &&
      active &&
      ["steer_task", "stop_task", "show_preview"].includes(name)
    )
      return { prompt: REPEAT };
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
      default:
        return `There is no action called ${name}.`;
    }
  }

  /**
   * The talker could not answer: the voice says `line` (that it could not
   * reach it, or the news it was to tell, plainly), then listening.
   */
  #noticeLine(line = NO_TALKER_LINE, card?: SpokenCard): void {
    if (line === NO_TALKER_LINE) this.deps.error("not-sent");
    this.#notice?.stop();
    if (this.#mute) {
      this.#notice = null;
      this.#frames = this.#frames.then(() => this.#listen());
      return;
    }
    // Card contents are read locally, never by a remote talker or TTS.
    const notice = createSpeaker(
      () => (card || line === REPEAT ? this.#fallback : this.#voiceFor()),
      this.#output
    );
    this.#notice = notice;
    notice.onIdle(() => {
      if (this.#notice !== notice || !this.alive) return;
      this.#notice = null;
      this.#tail = notice;
      if (
        card &&
        notice.heard() === line &&
        this.#turns.phase === "waiting" &&
        card.key === spokenCard(this.#store().permissions.items)?.key
      )
        this.#announced = card;
      this.#frames = this.#frames.then(() => {
        this.#listen();
        this.#tell();
      });
    });
    this.#set("speaking");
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
    if (!this.alive) return;
    // Never drop individual words (especially negations) under overload.
    if (this.#pendingFrames >= 32) {
      this.#failed(new Error("Audio backlog"));
      return;
    }
    this.#pendingFrames++;
    this.#micLog();
    this.#frames = this.#frames
      .then(async () => {
        if (!this.alive || !this.#ready || this.#vad == null) return;
        // The microphone's first moments (its gain settling, the click of
        // it opening) are not speech.
        if (++this.#micFrames <= MIC_SETTLE_FRAMES) return;
        const raw = await this.#vad.probability(frame);
        const level = rms(frame);
        const floor =
          raw >= 0.95 && !this.#turn && !this.#notice && !this.#tail?.sounding()
            ? QUIET_ONSET
            : MIN_ONSET;
        const probability =
          this.#turns.phase === "waiting" && level < floor ? 0 : raw;
        if (probability >= this.#turns.options.on) {
          this.#peak = Math.max(this.#peak, level);
          this.#prob = Math.max(this.#prob, probability);
        } else if (this.#turns.phase === "waiting") this.#peak = this.#prob = 0;
        if (!this.alive) return;
        const mic = this.#heardMic;
        mic.judged++;
        mic.level = Math.max(mic.level, level);
        mic.speech = Math.max(mic.speech, raw);
        const turn = this.#turn;
        // Even an uninterrupted stretch (no pause to decide it) must
        // eventually let an already requested answer start.
        if (turn && this.#holdUntil && performance.now() >= this.#holdUntil) {
          this.#holdUntil = 0;
          turn.protected = true;
          turn.speaker.release();
        }
        // Any sound voice mode makes (a reply, a notice) is not the user;
        // a piece still being made is silence, and speech in it is theirs.
        const playing =
          turn?.speaker.sounding() === true ||
          this.#notice?.sounding() === true;
        const tailOnly = !playing && this.#tail?.sounding() === true;
        const sounding = playing || tailOnly;
        this.deps.level(sounding ? 0 : levelOf(frame));
        this.#liveWords(probability);
        // A finished speaker cannot be barged into. Keep its echo out of
        // onset detection without suppressing speech already in progress.
        const onset =
          tailOnly && this.#turns.phase === "waiting" ? 0 : probability;
        for (const event of this.#turns.frame(onset, frame, sounding)) {
          if (event.type === "duck" || event.type === "unduck") {
            turn?.speaker.duck(event.type === "duck");
            this.#notice?.duck(event.type === "duck");
            if (event.type === "duck") this.#log("over the reply: ducked");
            continue;
          }
          if (event.type === "barge-in") {
            this.#held = turn != null;
            this.#log("over the reply: checking louder speech");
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
            this.#beginSpeech();
            this.#log("over the reply: held, someone is speaking");
            this.#set("hearing");
            continue;
          }
          if (event.type === "speech-start") {
            // A turn in flight holds its sound until the pause decides (over
            // its sound only past the echo margin: the barge-in before this).
            if (
              turn &&
              (!turn.protected || turn.speaker.firstSoundAt() != null)
            ) {
              turn.speaker.hold();
              if (turn.speaker.firstSoundAt() == null)
                this.#holdUntil = performance.now() + 1200;
            }
            this.#beginSpeech();
            this.#set("hearing");
          } else if (event.type === "segment") {
            this.#generation++;
            this.#early = null;
            this.#segmented = true;
            const piece = this.#listenIn(event.audio);
            this.#segments = Promise.all([this.#segments, piece]).then(
              ([before, after]) => {
                const joined = joinSegments(before, after);
                if (joined.length > 8000) throw new Error("Turn too long");
                return joined;
              }
            );
            void this.#segments.catch((error) => this.#failed(error));
          } else if (event.type === "early") {
            this.#early = this.#verdict(event.audio);
            void this.#early.catch((error) => this.#failed(error));
          } else if (event.type === "resumed") {
            this.#generation++;
            this.#early = null;
            this.#settled = "";
          } else if (event.type === "pause") {
            const generation = this.#generation;
            const verdict = this.#early ?? this.#verdict(event.audio);
            this.#early = null;
            const end =
              performance.now() - this.#turns.options.hangoverMs - FRAME_MS;
            void verdict
              .then(({ heard, finished }) => {
                if (!this.alive || generation !== this.#generation) return;
                this.#settled = heard;
                if (this.#turnEnd) {
                  const extension = smartExtension(
                    heard,
                    finished,
                    this.#held || this.#turn != null
                  );
                  this.#turns.options.extendMs = extension;
                  finished = extension === 0;
                }
                if (this.#turns.settle(event.id, finished).length)
                  return this.#complete(event.audio, heard, end);
              })
              .catch((error) => this.#failed(error));
          } else if (event.type === "end") {
            void this.#complete(
              event.audio,
              this.#settled,
              performance.now() -
                FRAME_MS -
                this.#turns.options.hangoverMs -
                this.#turns.options.extendMs
            ).catch((error) => this.#failed(error));
          }
        }
      })
      .catch((error) => this.#failed(error))
      .finally(() => {
        this.#pendingFrames--;
      });
  }

  #beginSpeech(): void {
    this.#heardMic.starts++;
    this.#log(
      `speech started: peak level ${this.#peak.toFixed(3)}, probability ${this.#prob.toFixed(2)}`
    );
    this.#generation++;
    this.#hearing?.abort();
    this.#hearing = null;
    this.#notice?.stop();
    if (this.#notice) this.#tail = this.#notice;
    this.#notice = null;
    this.#speechVersion = this.#cardVersion;
    this.#speechCard = this.#announced;
    this.#announced = null;
    this.#liveHeard = "";
    this.#settled = "";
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

  async #send(
    heard: string,
    speechEnd: number,
    called: number,
    quiet = false
  ): Promise<void> {
    const transcribed = performance.now();
    if (!heard && this.#turn) return;
    const text = [this.#carry, heard.trim()].filter(Boolean).join(" ");
    this.#carry = "";
    if (!this.alive) return;
    // Nothing heard at all (a cough): a turn in flight goes on (#decide).
    // Speech that started since is the user's, followed to its pause.
    if (text === "") {
      if (this.#speechCard && this.#speechVersion === this.#cardVersion) {
        this.#noticeLine(
          "Please confirm again. " + this.#speechCard.prompt,
          this.#speechCard
        );
        return;
      }
      this.#frames = this.#frames.then(() => {
        if (this.#turn == null) this.#listen();
        else if (this.#turns.phase === "waiting") this.#turns.reset();
      });
      return;
    }
    // Only "stop": the talker has stopped (the user took the floor), and nothing is said back.
    if (onlyStop(heard) && !this.#unclear) {
      this.#withdrawn = false;
      this.#proposal = null;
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
    this.#markStarted();
    const items = this.#store().permissions.items;
    const card = spokenCard(items);
    const proposal = this.#proposal;
    this.#proposal = null;
    // Cloud corrections can resolve a factual question. Conflicting
    // transcripts never authorize actions, approvals or confirmations.
    if (
      this.#unclear ||
      (this.#disagreed &&
        !items.length &&
        !proposal &&
        !/^(what|why|when|who|where|how)\b/i.test(text))
    ) {
      this.#withdrawn = false;
      this.#noticeLine(REPEAT);
      return;
    }
    const finalWords = wordsOf(text);
    const uncertain =
      quiet ||
      this.#disagreed ||
      /[?…]$/.test(text) ||
      wordsOf(this.#liveHeard).some(
        (word, index) => finalWords[index] !== word
      );
    if (items.length || this.#speechVersion !== this.#cardVersion) {
      if (
        card &&
        this.#speechVersion === this.#cardVersion &&
        this.#speechCard?.key === card.key &&
        !uncertain &&
        card.answer(text)
      ) {
        this.#speechCard = null;
        this.#layer.messages.push({ role: "user", content: text });
        const sent = await this.deps
          .decide()(card.key, text)
          .catch(() => false);
        if (
          this.alive &&
          !this.#notice &&
          this.#turn == null &&
          this.#turns.phase === "waiting"
        )
          this.#noticeLine(
            sent ? "Answer sent." : "Please check the card on screen."
          );
      } else {
        this.#cardPending = false;
        this.#noticeLine(
          card
            ? "Please confirm again. " + card.prompt
            : "Please review the card on screen.",
          card ?? undefined
        );
      }
      return;
    }
    if (proposal && /^(yes|yes please|confirm)[.!]?$/i.test(text)) {
      this.#layer.messages.push({ role: "user", content: text });
      if (uncertain) {
        this.#noticeLine(REPEAT);
        return;
      }
      const result = this.#store().runs.active
        ? null
        : await this.deps
            .send()(proposal)
            .catch(() => null);
      if (!this.alive) return;
      if (result?.kind === "started") this.#task = result.runId;
      if (!this.#notice && !this.#turn && this.#turns.phase === "waiting")
        this.#noticeLine(
          result?.kind === "started" ? "Started." : "I couldn't start that."
        );
      return;
    }
    if (proposal && /^(no|cancel|never mind|do not|don't)\b/i.test(text)) {
      this.#noticeLine("Cancelled.");
      return;
    }
    if (!proposal && /^(yes|yes please|confirm)[.!]?$/i.test(text)) {
      this.#noticeLine("What would you like me to do?");
      return;
    }
    void this.#talk(
      { role: "user", content: text },
      { speechEnd, called, transcribed, quiet }
    );
  }

  /** The talker's reply, said sentence by sentence as it streams. */
  async #talk(
    entry: { role: "user" | "event"; content: string },
    times: {
      speechEnd: number;
      called: number;
      transcribed: number;
      quiet?: boolean;
    },
    /** For news: said if the talker cannot tell it, so it is never lost. */
    fallback?: string
  ): Promise<void> {
    const turn: Turn = {
      entry,
      protected: this.#withdrawn,
      disagreed: this.#disagreed,
      text: entry.role === "user" ? entry.content : "",
      unsure:
        entry.role === "user" &&
        (times.quiet ||
          this.#disagreed ||
          (wordsOf(entry.content).length <= 3 &&
            !/^(?:please )?(?:build|create|make|open|show|find|write) (?!it\b|that\b|(?:small |simple )?app\b)/i.test(
              entry.content
            ) &&
            !/^stop the (?:build|task|work)[.!]?$/i.test(entry.content))),
      ...times,
      speaker: createSpeaker(
        () => this.#voiceFor(),
        this.#output,
        this.#cloudOn() && systemEnglishVoice() != null
          ? times.speechEnd + 1650
          : undefined
      ),
      abort: new AbortController(),
      firstText: null,
      firstClause: null,
      ended: false,
    };
    this.#withdrawn = false;
    turn.speaker.onIdle(() => {
      if (this.#turn === turn && turn.ended) this.#finish(turn);
    });
    if (entry.role === "user") this.#liveHeard = "";
    // In flight from here: speech or Stop takes the floor.
    this.#turn = turn;
    this.#set("thinking");
    // The words heard settle into what was sent, shown until the reply speaks.
    if (entry.role === "user") this.deps.words(entry.content);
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
        if (!this.#mute) this.#set("speaking");
      }
    };
    try {
      for await (const words of this.#layer.reply(entry, turn.abort.signal)) {
        turn.firstText ??= performance.now();
        say(splitter.push(words));
      }
      say(splitter.flush());
    } catch {
      if (turn.abort.signal.aborted || this.#turn !== turn) return;
      this.#turn = null;
      turn.speaker.stop();
      if (this.#queued) {
        this.#resumeQueue();
        return;
      }
      this.#noticeLine(fallback);
      return;
    }
    if (this.#turn !== turn) return;
    turn.ended = true;
    if (!turn.speaker.busy()) this.#finish(turn);
  }

  /**
   * News from the work, followed on the chat's stores: a card that waits on
   * the user, and the end of the task the talker started. Each is told once,
   * when neither the user nor the talker is talking.
   */
  #watchWork(): void {
    const store = this.#store();
    const items = store.permissions.items;
    const key = items.length
      ? JSON.stringify(items.map((item) => [item.id, item.metadata.abacus]))
      : "";
    if (key !== this.#cardKey) {
      this.#cardVersion++;
      this.#cardKey = key;
      this.#cardPending = !!key;
      this.#announced = null;
      this.#proposal = null;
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
        content: `The task you started ${how}. Tell the user the outcome briefly and point them to the screen. No paths, file names or code.`,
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
    if (this.#notice != null || this.#hearing != null) return;
    if (this.#cardPending) {
      this.#cardPending = false;
      const card = spokenCard(this.#store().permissions.items);
      this.#noticeLine(
        card?.prompt ?? "Please review the card on screen.",
        card ?? undefined
      );
      return;
    }
    if (this.#cardKey || this.#proposal) return;
    const news = this.#news.shift();
    if (news == null) return;
    const now = performance.now();
    void this.#talk(
      { role: "event", content: news.content },
      { speechEnd: now, called: now, transcribed: now },
      news.fallback
    );
  }

  #resumeQueue(): boolean {
    if (this.#queued) {
      this.#carry = [this.#queued, this.#carry].filter(Boolean).join(" ");
      this.#queued = "";
      if (this.#turns.phase === "waiting" && !this.#hearing) {
        this.#proposal = null;
        this.#speechCard = null;
        void this.#send("", performance.now(), performance.now());
        return true;
      }
    }
    return false;
  }

  #finish(turn: Turn): void {
    if (
      turn.proposal &&
      this.#turns.phase === "waiting" &&
      !this.#cardKey &&
      turn.speaker.heard().endsWith(CONFIRM)
    )
      this.#proposal = turn.proposal;
    const first = turn.speaker.firstSoundAt();
    const ms = (at: number | null) =>
      at == null ? "-" : `${Math.round(at - turn.speechEnd)} ms`;
    if (turn.text !== "")
      this.#log(
        `turn: called ${ms(turn.called)}, transcript ${ms(turn.transcribed)}, first text ${ms(turn.firstText)}, first clause ${ms(turn.firstClause)}, first sound ${ms(first)} after the end of speech`
      );
    this.#holdUntil = 0;
    this.#tail = turn.speaker;
    if (this.#turn === turn) this.#turn = null;
    if (this.#resumeQueue()) return;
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
  /** Starts work only when there is no pending card. */
  send(text: string): Promise<VoiceSent>;
  /** Adds to the run going, as typing during it would. */
  steer(text: string): Promise<boolean>;
  /** Answers the waiting permission card. */
  decide(key: string, text: string): Promise<boolean>;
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
  useLayoutEffect(() => {
    const detach = stopWhenHidden(end);
    return () => {
      detach();
      end();
    };
  }, [threadId, transport]);

  const start = () => {
    if (!IS_ELECTRON || captureHidden()) return;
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
    available: IS_ELECTRON && (transport != null || begin != null),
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
