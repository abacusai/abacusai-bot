/**
 * Voice mode's voice: one sentence of the reply, said by Gemini 2.5 Flash TTS
 * on the user's own RouteLLM path and key (the owner's pick, 15 Dec). Only the
 * reply's text goes up; the user's speech never leaves the computer.
 *
 * The router streams the audio as base64 pcm16 at 24 kHz, then (a fault of
 * its own) sends the whole generation again and ends with an error, or never
 * ends. So the sound is read up to the end of the first generation: a chunk
 * equal to its first, a finish, an error or the end of the stream, and a
 * stream silent for IDLE_MS after its sound began is taken as done. No sound
 * within FIRST_AUDIO_MS is a failure: the page says that sentence in another
 * voice.
 */
import type { CloudSpeech } from "@abacus-ai/contract/contract/voice";

import { abacusRoutellmV1 } from "../providers/abacus-host";

export const CLOUD_VOICE_MODEL = "gemini-2.5-flash-preview-tts";
export const CLOUD_VOICE = "Kore";
export const CLOUD_VOICE_RATE = 24_000;
const FIRST_AUDIO_MS = 6_000;
const IDLE_MS = 1_500;

interface Chunk {
  choices?: {
    delta?: { audio?: { data?: string } };
    finish_reason?: unknown;
  }[];
  error?: { message?: string };
  usage?: { credits_used?: number };
}

export const cloudSpeech = async (
  text: string,
  key: string,
  fetchImpl: typeof fetch = fetch
): Promise<CloudSpeech> => {
  if (key.length === 0) return { status: "failed", error: "no Abacus key" };
  const abort = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  // Out of time: the request and any read waiting on its stream end.
  const giveUp = () => {
    abort.abort();
    void reader?.cancel().catch(() => undefined);
  };
  let timer = setTimeout(giveUp, FIRST_AUDIO_MS);
  const parts: Uint8Array[] = [];
  let first: string | null = null;
  let credits: number | null = null;
  let replayed = false;
  try {
    const response = await fetchImpl(`${abacusRoutellmV1()}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: CLOUD_VOICE_MODEL,
        modalities: ["text", "audio"],
        audio: { voice: CLOUD_VOICE, format: "pcm16" },
        // One user message: the model takes no system prompt or history.
        messages: [
          { role: "user", content: `Say in a warm, friendly voice: ${text}` },
        ],
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: abort.signal,
    });
    if (!response.ok || response.body == null)
      return { status: "failed", error: `answered ${response.status}` };
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    read: for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (let end; (end = buffer.indexOf("\n")) >= 0;) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (payload === "[DONE]") break read;
        let chunk: Chunk;
        try {
          chunk = JSON.parse(payload) as Chunk;
        } catch {
          continue;
        }
        if (chunk.usage?.credits_used != null)
          credits = chunk.usage.credits_used;
        if (chunk.error != null) {
          replayed = parts.length > 0;
          break read;
        }
        const choice = chunk.choices?.[0];
        const audio = choice?.delta?.audio?.data;
        if (audio != null && audio !== "") {
          if (audio === first) {
            replayed = true;
            break read;
          }
          first ??= audio;
          parts.push(Buffer.from(audio, "base64"));
          clearTimeout(timer);
          timer = setTimeout(giveUp, IDLE_MS);
        }
        if (choice?.finish_reason != null) break read;
      }
    }
    void reader.cancel().catch(() => undefined);
  } catch (error) {
    // Silent past IDLE_MS after its sound: the sound is all there.
    if (parts.length === 0)
      return {
        status: "failed",
        error: abort.signal.aborted
          ? "no sound in time"
          : error instanceof Error
            ? error.message
            : String(error),
      };
  } finally {
    clearTimeout(timer);
    abort.abort();
  }
  if (parts.length === 0) return { status: "failed", error: "no sound" };
  return {
    status: "ok",
    data: new Uint8Array(Buffer.concat(parts)),
    rate: CLOUD_VOICE_RATE,
    credits,
    replayed,
  };
};
