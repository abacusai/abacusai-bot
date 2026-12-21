import { eventIterator, type } from "@orpc/contract";
import * as v from "valibot";

import {
  type DictationLanguage,
  VOICE_NAMES,
  WHISPER_MODEL_IDS,
  type VoiceDownloadProgress,
  type WhisperFileResult,
} from "../voice";
import { mutation, query, subscription } from "./base";
import { NoInput } from "./ids";

/** One sentence in the cloud voice, as it arrives: pcm16 mono chunks, then its end, or why there was no sound. */
export type CloudSpeech =
  | { type: "audio"; data: Uint8Array; rate: number }
  | { type: "end"; credits: number | null; replayed: boolean }
  | { type: "failed"; error: string };

/** One entry of a voice session, as the talker reads it. */
export type VoiceTalkMessage =
  | { role: "user"; content: string }
  /** News from the work agent (a task ended, a card waits), not the user's words. */
  | { role: "event"; content: string }
  | {
      role: "assistant";
      content: string;
      actions: { id: string; name: string; args: Record<string, string> }[];
    }
  | { role: "tool"; actionId: string; content: string };

export interface VoiceTalkInput {
  messages: VoiceTalkMessage[];
  /** The work agent's status, read off the chat now. */
  status: string;
  /** The reply's last call: it may only talk (it says what its actions did). */
  final?: boolean;
  /** The language the talker replies in (English until voice mode is multilingual). */
  language?: string;
}

/** The talker's reply as it streams: words, then each action whole, then its end. */
export type VoiceTalk =
  | { type: "text"; text: string }
  | { type: "action"; id: string; name: string; args: Record<string, string> }
  | { type: "end"; credits: number | null }
  | { type: "failed"; error: string };

const talkText = v.pipe(v.string(), v.maxLength(8000));

/** `WhisperFileResult` with its bytes as a `Uint8Array`, which the wire carries. */
export type WhisperFile = Omit<WhisperFileResult, "data"> & {
  data?: Uint8Array;
};

export const voice = {
  whisper: {
    /** One model file by its Hugging Face URL, from disk or the network. */
    fetch: mutation
      .input(v.object({ url: v.pipe(v.string(), v.url()) }))
      .output(type<WhisperFile>()),
    /** Whether a model is on disk; when not, its download starts in the background. */
    prepare: mutation
      .input(v.object({ model: v.picklist(WHISPER_MODEL_IDS) }))
      .output(type<boolean>()),
    progress: subscription
      .input(NoInput)
      .output(eventIterator(type<VoiceDownloadProgress>())),
  },
  /**
   * One sentence of voice mode's reply, said by the cloud voice: its sound as
   * it arrives, or why not (the page then says it in another voice).
   */
  speak: subscription
    .input(
      v.object({
        text: v.pipe(v.string(), v.minLength(1), v.maxLength(1000)),
        voice: v.optional(v.picklist(VOICE_NAMES)),
      })
    )
    .output(eventIterator(type<CloudSpeech>())),
  /**
   * One turn's speech written down in the cloud (Gemini), only when the user
   * turned cloud hearing on: pcm16 mono at 16 kHz in, its words out, or null
   * (off, failed). Moonshine on the device is what the turn keeps otherwise.
   */
  hear: mutation
    .input(
      v.object({
        // 30 s of pcm16 at 16 kHz is 960 KB: a turn is never longer.
        audio: v.pipe(
          v.instance(Uint8Array),
          v.check((audio) => audio.length <= 1_000_000, "too long")
        ),
      })
    )
    .output(
      type<{ text: string | null; credits: number | null; error?: string }>()
    ),
  /**
   * One reply of voice mode's talker (the voice layer) to its session so
   * far: its words as they stream, and the actions it calls on the chat.
   */
  converse: subscription
    .input(
      v.object({
        messages: v.pipe(
          v.array(
            v.variant("role", [
              v.object({ role: v.literal("user"), content: talkText }),
              v.object({ role: v.literal("event"), content: talkText }),
              v.object({
                role: v.literal("assistant"),
                content: talkText,
                actions: v.array(
                  v.object({
                    id: v.string(),
                    name: v.string(),
                    args: v.record(v.string(), v.string()),
                  })
                ),
              }),
              v.object({
                role: v.literal("tool"),
                actionId: v.string(),
                content: talkText,
              }),
            ])
          ),
          v.maxLength(200)
        ),
        status: talkText,
        final: v.optional(v.boolean()),
        language: v.optional(v.pipe(v.string(), v.maxLength(40))),
      })
    )
    .output(eventIterator(type<VoiceTalk>())),
  /** The user's language, which breaks a tie in the spoken language. */
  language: query.input(NoInput).output(type<DictationLanguage>()),
  /** A nonempty local transcription was accepted. No audio or text. */
  dictated: mutation.input(NoInput).output(type<void>()),
  /** macOS asks once; elsewhere this is always true. */
  requestMicrophone: mutation.input(NoInput).output(type<boolean>()),
};
