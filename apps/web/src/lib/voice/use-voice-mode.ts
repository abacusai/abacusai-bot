import {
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
 * Taking the floor back, one rule for every case:
 * - the user speaks again before the reply makes a sound (a pause mid
 *   sentence, a second thought): the reply is cancelled and the new words
 *   join the same turn;
 * - the user talks over the sound: it stops, the reply is cancelled, and
 *   what they say is the next turn.
 * Stop is the same, and drops the turn's words.
 *
 * One conversation: a voice turn is sent only when no run is going (one
 * still going, a reply cut short or a typed message, is cancelled first), so
 * it starts at once and its reply is the run its send started.
 *
 * Every stage is timed into the log ([voice]) for the plan's latency table.
 */
import type { UIMessage } from "@tanstack/ai-client";
import { useEffect, useRef, useState } from "react";

import type { Transport } from "#renderer/data/transport";
import type { ThreadSession } from "#renderer/features/chat/runtime/session";
import { hiddenUserMessage } from "#renderer/lib/user-message";

import { startMicFrames, type MicFrames } from "./mic-frames";
import { startModelWorker, type ModelWorker } from "./model-client";
import type { VoiceError } from "./operation";
import { MicrophoneError } from "./recorder";
import { SentenceSplitter } from "./sentences";
import { chooseVoice, createSpeaker, type Speaker, type Synth } from "./speak";
import { soundsFinished, TurnTaking, FRAME_MS } from "./turn-taking";
import { createVad, type Vad } from "./vad";
import { cleanTranscript, configureVoice } from "./whisper";

/** Below this loudness (RMS) a clip is room noise: nothing to write down, as in dictation. */
const SILENCE_RMS = 0.003;
const silent = (samples: Float32Array): boolean => {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length)) < SILENCE_RMS;
};

export type VoiceModeState =
  | "off"
  | "starting"
  | "listening"
  | "hearing"
  | "thinking"
  | "speaking";

/** The assistant's words after the user message at `from`, as one text. */
const replyAfter = (messages: readonly UIMessage[], from: number): string => {
  let text = "";
  for (const message of messages.slice(from + 1)) {
    // Up to the next thing the user said: a later turn's reply is not this one's.
    if (message.role === "user" && !hiddenUserMessage(message)) break;
    if (message.role !== "assistant") continue;
    for (const part of message.parts)
      if (
        part.type === "text" &&
        (part as { metadata?: { abacus?: { kind?: string } } }).metadata?.abacus
          ?.kind == null
      ) {
        const content = (part as { content: string }).content;
        // Words before a tool call and after it are two things said.
        text += text !== "" && !/\s$/.test(text) ? `\n${content}` : content;
      }
  }
  return text;
};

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
  readonly #output = new AudioContext();

  constructor(
    readonly session: ThreadSession,
    readonly transport: Transport,
    readonly deps: {
      send: () => (
        text: string
      ) => Promise<{ messageId: string; runId: string } | null>;
      state: (state: VoiceModeState) => void;
      error: (error: VoiceError) => void;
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

  async start(): Promise<void> {
    configureVoice(this.transport);
    this.#set("starting");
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
      const mic = await startMicFrames((frame) => this.#onFrame(frame));
      if (!this.alive) {
        mic.stop();
        return;
      }
      this.#mic = mic;
      await Promise.all([this.#listener.ready, this.#speaker?.ready]);
      if (!this.alive) return;
      this.#log(`ready (voice ${voice})`);
    } catch (thrown) {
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

  stop(): void {
    if (!this.alive) return;
    this.alive = false;
    this.#mic?.stop();
    this.#turn?.speaker.stop();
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

  /** Until no run is going: one still going is cancelled first. Ends early when the turn loses the floor. */
  async #noRunGoing(turn: Turn): Promise<void> {
    const active = () => this.session.hostStore.state.store.state.runs.active;
    const going = active();
    if (going == null) return;
    this.#cancel(going.runId);
    while (active() != null && this.alive && this.#turn === turn)
      await new Promise((resolve) => setTimeout(resolve, 100));
  }

  /** Back to listening; runs inside the frame chain. */
  #listen(): void {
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
        const sounding = turn?.speaker.busy() === true;
        for (const event of this.#turns.frame(probability, frame, sounding)) {
          if (event.type === "barge-in") continue;
          if (event.type === "speech-start") {
            // Any speech while a turn is in flight takes the floor (over its
            // sound only past the echo margin: the barge-in before this).
            if (turn != null) this.#takeFloor();
            this.#set("hearing");
          } else if (event.type === "pause") {
            const speechEnd =
              performance.now() - this.#turns.options.hangoverMs - FRAME_MS;
            // Off the frame chain: frames keep coming while it is written
            // down, so speech that resumes continues the same turn.
            void this.#listenIn(event.audio)
              .then((heard) => {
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
              .then((heard) => this.#send(heard, speechEnd))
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
    // Nothing new heard (a cough): what was carried still goes.
    if (text === "") {
      this.#frames = this.#frames.then(() => this.#listen());
      return;
    }
    // The user is already speaking again (they went on while this was being
    // written down): these words wait to join what they are saying now.
    if (this.#turns.phase !== "waiting") {
      this.#carry = text;
      this.#log("went on before it was sent: one turn");
      return;
    }
    this.#set("thinking");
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
      ended: false,
    };
    turn.speaker.onIdle(() => {
      if (turn.ended && this.#turn === turn) this.#finish(turn);
    });
    // In flight from here: speech or Stop while it waits or sends takes the floor.
    this.#turn = turn;
    await this.#noRunGoing(turn);
    if (!this.alive || this.#turn !== turn) return;
    this.#log(`heard: ${text}`);
    const sent = await this.deps
      .send()(text)
      .catch(() => null);
    if (sent == null) {
      if (this.#turn !== turn) return;
      this.#log("could not send");
      this.#turn = null;
      this.#frames = this.#frames.then(() => this.#listen());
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
  /** Sends the user's words as a voice turn: its message and run ids, or null. */
  send(text: string): Promise<{ messageId: string; runId: string } | null>;
}) => {
  const [state, setState] = useState<VoiceModeState>("off");
  const [error, setError] = useState<VoiceError | null>(null);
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
    });
    loop.current = next;
    void next.start();
  };

  return {
    /** Voice mode can run here (a chat that exists, on the desktop app). */
    available: transport != null,
    state,
    error,
    start,
    stop,
    /** The Stop button: the same as talking over the reply. */
    interrupt: () => loop.current?.cutIn(),
  };
};
