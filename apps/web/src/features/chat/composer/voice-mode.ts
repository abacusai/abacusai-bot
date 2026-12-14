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
 * - Words before the reply made a sound (a pause mid sentence, a second
 *   thought): the reply is cancelled and the new words join the same turn.
 * - Words over the sound: the reply is cancelled, and they are the next turn.
 * Stop takes the floor at once, and drops the turn's words.
 *
 * One conversation: a voice turn is sent only when no run is going (one
 * still going, a reply cut short or a typed message, is cancelled first), so
 * it starts at once and its reply is the run its send started. A question
 * card the reply asks is read out, and what the user says next answers it.
 * Words that could not be sent are never dropped silently: the bar says so,
 * and so does the voice.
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
import { SentenceSplitter } from "#renderer/lib/voice/sentences";
import {
  chooseVoice,
  createSpeaker,
  type Speaker,
  type Synth,
} from "#renderer/lib/voice/speak";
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
const silent = (samples: Float32Array): boolean => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length)) < SILENCE_RMS;
};

/** What a spoken turn's send did. */
export type VoiceSent =
  /** Sent, and its run started: the reply to speak. */
  | { kind: "started"; messageId: string; runId: string }
  /** It answered the open question card: the same run goes on. */
  | { kind: "answered" }
  | { kind: "not-sent" };

/** Why voice mode stopped, or (not-sent) what went wrong on a turn. */
export type VoiceModeError = VoiceError | "not-sent";

/** Each reason's line for the user. */
export const VOICE_MODE_ERROR_KEYS = {
  ...VOICE_ERROR_KEYS,
  "not-sent": "chat.composer.voiceMode.notSent",
} as const satisfies Record<VoiceModeError, string>;

/** Said when a turn could not be sent (the voice speaks English only). */
const NOT_SENT_LINE = "Sorry, I couldn't send that.";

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
  transcribed: number;
  /** The user message and run this send made: its reply follows that message and ends with that run. */
  messageId: string | null;
  runId: string | null;
  spokenUpTo: number;
  splitter: SentenceSplitter;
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
  /** Speech to text, in a worker. */
  #listener: ModelWorker | null = null;
  /** The in-app voice, in a worker; null when the system's voice speaks. */
  #speaker: ModelWorker | null = null;
  #synth: Synth | null = null;
  #unsubscribe: (() => void) | null = null;
  /** A line voice mode says on its own (a turn not sent). */
  #notice: Speaker | null = null;
  readonly #output = new AudioContext();

  constructor(
    readonly session: ThreadSession,
    readonly transport: Transport,
    readonly deps: {
      send: () => (text: string) => Promise<VoiceSent>;
      state: (state: VoiceModeState) => void;
      error: (error: VoiceModeError | null) => void;
      /** How far its first-time model downloads are, or null. */
      progress: (percent: number | null) => void;
    }
  ) {
    // On the click: the reply's sound plays without another gesture.
    void this.#output.resume();
  }

  #log(line: string): void {
    console.info(`[voice] ${line}`);
  }

  #set(state: VoiceModeState): void {
    if (this.alive) this.deps.state(state);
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
    this.#followDownloads();
    try {
      const voice = await chooseVoice();
      if (!this.alive) return;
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
        this.#synth = (text) => speaker.tts(text);
      }
      this.#vad = await createVad();
      if (!this.alive) return;
      await Promise.all([this.#listener.ready, this.#speaker?.ready]);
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
      this.#downloads.abort();
      this.deps.progress(null);
      this.#log(`ready (voice ${voice})`);
    } catch (thrown) {
      // Ended while it started (its workers stopped): nothing went wrong.
      if (!this.alive) return;
      console.warn("[voice] could not start", thrown);
      this.deps.error(
        thrown instanceof MicrophoneError ? thrown.reason : "unsupported"
      );
      this.stop();
      return;
    }
    const subscription = this.session.hostStore.subscribe(() =>
      this.#watchReply()
    );
    this.#unsubscribe = () => subscription.unsubscribe();
    this.#ready = true;
    this.#set("listening");
  }

  /** Voice mode ends: the turn in flight, its sound and its run, end with it. */
  stop(): void {
    if (!this.alive) return;
    this.alive = false;
    this.#downloads.abort();
    this.deps.progress(null);
    this.#mic?.stop();
    this.#notice?.stop();
    // The turn loses the floor: a send still in flight cancels its run when it lands.
    const turn = this.#turn;
    this.#turn = null;
    turn?.speaker.stop();
    if (turn?.runId != null) this.#cancel(turn.runId);
    this.#unsubscribe?.();
    this.#listener?.stop();
    this.#speaker?.stop();
    void this.#output.close().catch(() => undefined);
    this.deps.state("off");
  }

  /** Writing down failed (the worker is gone): voice mode ends and says why. */
  #failed(error: unknown): void {
    console.warn("[voice] could not write down speech", error);
    if (!this.alive) return;
    this.deps.error("transcription-failed");
    this.stop();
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
    turn.speaker.stop();
    if (turn.runId != null) this.#cancel(turn.runId);
    if (turn.speaker.firstSoundAt() == null) {
      this.#carry = [this.#carry, turn.text].filter(Boolean).join(" ");
      this.#log("went on before the reply: one turn");
    } else this.#log("cut in");
    return turn;
  }

  /** A stretch of speech written down. */
  async #listenIn(audio: Float32Array): Promise<string> {
    if (silent(audio) || this.#listener == null) return "";
    return cleanTranscript(await this.#listener.asr(audio));
  }

  /**
   * Until no run is going: one still going is cancelled first. False when it
   * has not ended after RUN_END_WAIT_MS. Ends early when the turn loses the floor.
   */
  async #noRunGoing(turn: Turn): Promise<boolean> {
    const active = () => this.session.hostStore.state.store.state.runs.active;
    const going = active();
    if (going == null) return true;
    this.#cancel(going.runId);
    const until = performance.now() + RUN_END_WAIT_MS;
    while (active() != null && this.alive && this.#turn === turn) {
      if (performance.now() > until) return false;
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
    const notice = createSpeaker(this.#synth, this.#output);
    this.#notice = notice;
    notice.onIdle(() => {
      if (this.#notice === notice) this.#notice = null;
      this.#frames = this.#frames.then(() => this.#listen());
    });
    notice.say(NOT_SENT_LINE);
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
        const probability = await this.#vad.probability(frame);
        const turn = this.#turn;
        // Any sound voice mode makes (a reply, a notice) is not the user;
        // a piece still being made is silence, and speech in it is theirs.
        const sounding =
          turn?.speaker.sounding() === true ||
          this.#notice?.sounding() === true;
        for (const event of this.#turns.frame(probability, frame, sounding)) {
          if (event.type === "barge-in") continue;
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
                for (const next of this.#turns.settle(event.id, finished))
                  if (next.type === "end") void this.#send(heard, speechEnd);
              })
              .catch((error: unknown) => this.#failed(error));
          } else if (event.type === "end") {
            const speechEnd = performance.now() - FRAME_MS;
            void this.#listenIn(event.audio)
              .then((heard) => {
                this.#decide(heard);
                return this.#send(heard, speechEnd);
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

  async #send(heard: string, speechEnd: number): Promise<void> {
    const transcribed = performance.now();
    const text = [this.#carry, heard.trim()].filter(Boolean).join(" ");
    this.#carry = "";
    if (!this.alive) return;
    // Nothing heard at all (a cough): a turn in flight goes on (#decide).
    if (text === "") {
      this.#frames = this.#frames.then(() =>
        this.#turn == null ? this.#listen() : this.#turns.reset()
      );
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
      transcribed,
      messageId: null,
      runId: null,
      spokenUpTo: 0,
      splitter: new SentenceSplitter(),
      speaker: createSpeaker(this.#synth, this.#output),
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
    const sent = free
      ? await this.deps
          .send()(text)
          .catch((): VoiceSent => ({ kind: "not-sent" }))
      : ({ kind: "not-sent" } as const);
    if (sent.kind !== "started") {
      if (this.#turn !== turn) return;
      this.#turn = null;
      this.#notSent(text);
      return;
    }
    turn.messageId = sent.messageId;
    turn.runId = sent.runId;
    // The floor was taken while it was being sent: its run goes too.
    if (this.#turn !== turn) {
      this.#cancel(sent.runId);
      return;
    }
    this.#watchReply();
  }

  #watchReply(): void {
    const turn = this.#turn;
    if (turn == null || turn.ended) return;
    if (turn.messageId == null) return;
    const { messages, store } = this.session.hostStore.state;
    const at = messages.findIndex((message) => message.id === turn.messageId);
    if (at < 0) return;
    const text = replyAfter(messages, at);
    if (text.length > turn.spokenUpTo) {
      turn.firstText ??= performance.now();
      for (const sentence of turn.splitter.push(text.slice(turn.spokenUpTo))) {
        turn.firstClause ??= performance.now();
        turn.speaker.say(sentence);
      }
      turn.spokenUpTo = text.length;
      this.#set("speaking");
    }
    // The run waits on a question card: what the reply said so far, then the question.
    const asking = pendingQuestion(store.state);
    if (asking != null && turn.asked !== asking.id) {
      turn.asked = asking.id;
      // A line break ends what was being said (a code fence stays unsaid).
      for (const sentence of turn.splitter.push("\n"))
        turn.speaker.say(sentence);
      turn.speaker.say(questionLine(cardQuestions(asking)));
      this.#set("speaking");
    }
    if (
      store.state.runs.outcomes.some((outcome) => outcome.runId === turn.runId)
    ) {
      turn.ended = true;
      for (const sentence of turn.splitter.flush()) turn.speaker.say(sentence);
      if (!turn.speaker.busy()) this.#finish(turn);
    }
  }

  #finish(turn: Turn): void {
    const first = turn.speaker.firstSoundAt();
    const ms = (at: number | null) =>
      at == null ? "-" : `${Math.round(at - turn.speechEnd)} ms`;
    this.#log(
      `turn: transcript ${ms(turn.transcribed)}, first text ${ms(turn.firstText)}, first clause ${ms(turn.firstClause)}, first sound ${ms(first)} after the end of speech`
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
  send(text: string): Promise<VoiceSent>;
}) => {
  const [state, setState] = useState<VoiceModeState>("off");
  const [error, setError] = useState<VoiceModeError | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const loop = useRef<VoiceLoop | null>(null);
  // The composer's latest send: it reads its current state.
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });

  const stop = () => {
    loop.current?.stop();
    loop.current = null;
  };
  // Another chat, or the composer gone: voice mode ends.
  useEffect(() => stop, [threadId]);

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
    start,
    stop,
    /** The Stop button: the same as talking over the reply. */
    interrupt: () => loop.current?.cutIn(),
  };
};
