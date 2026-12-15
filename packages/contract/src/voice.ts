/**
 * Voice input: speech is transcribed on this machine by Whisper, running in
 * the renderer on WebGPU or WebAssembly. The model files come from Hugging
 * Face once, through the main process, and live under the app home after.
 */

/** English dictation: small and fast. */
export const WHISPER_BASE_MODEL_ID = "onnx-community/whisper-base";
/** Every other language: base breaks scripts such as Hindi and Portuguese. */
export const WHISPER_SMALL_MODEL_ID = "onnx-community/whisper-small";
export const WHISPER_MODEL_IDS = [
  WHISPER_BASE_MODEL_ID,
  WHISPER_SMALL_MODEL_ID,
] as const;
export type WhisperModelId = (typeof WHISPER_MODEL_IDS)[number];
export const WHISPER_REMOTE_HOST = "https://huggingface.co/";

/** Voice mode's turn detector: Silero VAD, one 2 MB file. */
export const SILERO_VAD_MODEL_ID = "onnx-community/silero-vad";
export const SILERO_VAD_FILE = "onnx/model.onnx";
/**
 * Voice mode's end of turn: Pipecat's Smart Turn v3.2 (BSD-2), one 8.7 MB
 * file. It hears from the intonation whether the user has finished.
 */
export const SMART_TURN_MODEL_ID = "pipecat-ai/smart-turn-v3";
export const SMART_TURN_FILE = "smart-turn-v3.2-cpu.onnx";
/**
 * Voice mode's speech to text for English: Moonshine encodes only the audio
 * it is given, where Whisper always encodes a 30 s window (about 5 s on one
 * CPU thread, however short the turn).
 */
export const MOONSHINE_MODEL_ID = "onnx-community/moonshine-base-ONNX";
/** Voice mode's in-app English voice (MMS VITS). */
export const SPEECH_VOICE_MODEL_ID = "Xenova/mms-tts-eng";
/** Voice mode's models: the turn detector, the end of turn, speech to text, the voice. */
export const VOICE_MODE_MODEL_IDS = [
  SILERO_VAD_MODEL_ID,
  SMART_TURN_MODEL_ID,
  MOONSHINE_MODEL_ID,
  SPEECH_VOICE_MODEL_ID,
] as const;
/** Every repo the renderer may fetch voice files from, through main. */
export const VOICE_MODEL_IDS = [
  ...WHISPER_MODEL_IDS,
  ...VOICE_MODE_MODEL_IDS,
] as const;
export type VoiceModelId = (typeof VOICE_MODEL_IDS)[number];

export const isWhisperModel = (model: string): model is WhisperModelId =>
  (WHISPER_MODEL_IDS as readonly string[]).includes(model);
/** The files the transcriber loads (q8); a model is ready when all are on disk. */
export const WHISPER_MODEL_FILES = [
  "config.json",
  "generation_config.json",
  "preprocessor_config.json",
  "tokenizer.json",
  "tokenizer_config.json",
  "onnx/encoder_model_quantized.onnx",
  "onnx/decoder_model_merged_quantized.onnx",
] as const;

/** The user's language as dictation reads it: the reply language and the app's locale tag. */
export interface DictationLanguage {
  /** English name, from the reply-language resolver: "French". */
  name: string;
  /** BCP 47 tag of the app's language, e.g. "fr-FR". */
  locale: string;
}

/** What the renderer gets back for one model file it asked for. */
export interface WhisperFileResult {
  /** 200 with bytes, 404 for a file the repo does not have, 502 otherwise. */
  status: number;
  data?: ArrayBuffer;
  error?: string;
}

/** A voice model file's download, as main fetches it. */
export interface VoiceDownloadProgress {
  model: VoiceModelId;
  /** Path inside the model repo, e.g. `onnx/encoder_model_quantized.onnx`. */
  file: string;
  loadedBytes: number;
  totalBytes: number;
  done: boolean;
  /** The download failed; `done` is true too. */
  failed?: boolean;
  /** Every file the transcriber loads is now on disk. */
  modelReady: boolean;
}

/** Sample rate Whisper's feature extractor expects. */
export const WHISPER_SAMPLE_RATE = 16_000;

/**
 * The cloud voice's voices the user picks from (voice mode's settings): a
 * few of Gemini TTS's, with Kore the default.
 */
export const VOICE_NAMES = [
  "Kore",
  "Aoede",
  "Sulafat",
  "Puck",
  "Charon",
  "Orus",
] as const;
export type VoiceName = (typeof VOICE_NAMES)[number];
export const DEFAULT_VOICE_NAME: VoiceName = "Kore";
export const voiceNameOf = (value: unknown): VoiceName =>
  VOICE_NAMES.includes(value as VoiceName)
    ? (value as VoiceName)
    : DEFAULT_VOICE_NAME;
