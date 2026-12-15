import { eventIterator, type } from "@orpc/contract";
import * as v from "valibot";

import {
  type DictationLanguage,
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
      v.object({ text: v.pipe(v.string(), v.minLength(1), v.maxLength(1000)) })
    )
    .output(eventIterator(type<CloudSpeech>())),
  /** The user's language, which breaks a tie in the spoken language. */
  language: query.input(NoInput).output(type<DictationLanguage>()),
  /** macOS asks once; elsewhere this is always true. */
  requestMicrophone: mutation.input(NoInput).output(type<boolean>()),
};
