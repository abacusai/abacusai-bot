/**
 * Voice mode's voice: one sentence of the reply, said by Gemini 2.5 Flash TTS
 * on the user's own RouteLLM path and key (the owner's pick, 15 Dec). Only the
 * reply's text goes up; the user's speech never leaves the computer.
 *
 * Streamed, the first sound comes about 1 s after the call, against 2.4–3 s
 * for the same sentence unstreamed. But RouteLLM's stream of an audio-only
 * reply never says it is done: no finish reason, no [DONE], no close, and
 * after a ~2.5 s pause it sends the same sound again (re-chunked), then
 * keep-alives or an error. Unstreamed calls end cleanly, so this is how it
 * streams audio, not our request (tried with and without usage, and with an
 * Accept header). So the sound is read until a pause of IDLE_MS after it
 * began (or a finish, an error, a chunk equal to its first, the end). No
 * sound within FIRST_AUDIO_MS is a failure: the page says that sentence in
 * another voice.
 */
import type { CloudSpeech } from "@abacus-ai/contract/contract/voice";
import { DEFAULT_VOICE_NAME, type VoiceName } from "@abacus-ai/contract/voice";

import { abacusRoutellmV1 } from "../providers/abacus-host";

export const CLOUD_VOICE_MODEL = "gemini-2.5-flash-preview-tts";
export const CLOUD_VOICE: VoiceName = DEFAULT_VOICE_NAME;
export const CLOUD_VOICE_RATE = 24_000;
const FIRST_AUDIO_MS = 6_000;
/**
 * A pause this long after the sound began ends it: inside a generation the
 * chunks come at most ~0.4 s apart; the router's second copy follows a
 * ~2.5 s pause (measured 15 Dec).
 */
const IDLE_MS = 1_000;

interface Chunk {
  choices?: {
    delta?: { audio?: { data?: string } };
    finish_reason?: unknown;
  }[];
  error?: { message?: string };
  usage?: { credits_used?: number };
}

/**
 * The sentence's sound as it arrives: audio chunks, then an end (or a
 * failure, only when no sound came). Aborting `signal` (the user cut in)
 * ends the call at once.
 */
export async function* cloudSpeech(
  text: string,
  key: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
  voice: VoiceName = CLOUD_VOICE
): AsyncGenerator<CloudSpeech> {
  if (key.length === 0) {
    yield { type: "failed", error: "no Abacus key" };
    return;
  }
  const abort = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  // Out of time, or cut in on: the request and any read waiting on it end.
  const giveUp = () => {
    abort.abort();
    void reader?.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", giveUp, { once: true });
  let timer = setTimeout(giveUp, FIRST_AUDIO_MS);
  let first: string | null = null;
  let credits: number | null = null;
  let replayed = false;
  let error: string | null = null;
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
        audio: { voice, format: "pcm16" },
        // Only the words to say. Through this router the model says every
        // word it is sent, a style line before the text too (heard on a Mac,
        // 16 Dec), and a system message is refused; the voice is the style.
        messages: [{ role: "user", content: text }],
        stream: true,
      }),
      signal: abort.signal,
    });
    if (!response.ok || response.body == null) {
      // The router's reason, short: a refused key, model or request reads differently.
      const why = (await response.text().catch(() => ""))
        .replace(/\s+/g, " ")
        .slice(0, 160);
      error = `answered ${response.status}${why === "" ? "" : `: ${why}`}`;
    } else {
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
            replayed = first != null;
            if (first == null) error = chunk.error.message ?? "error";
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
            clearTimeout(timer);
            timer = setTimeout(giveUp, IDLE_MS);
            yield {
              type: "audio",
              data: new Uint8Array(Buffer.from(audio, "base64")),
              rate: CLOUD_VOICE_RATE,
            };
          }
          if (choice?.finish_reason != null) break read;
        }
      }
    }
  } catch (thrown) {
    // Quiet past IDLE_MS after its sound: the sound is all there.
    if (first == null)
      error = signal?.aborted
        ? "cut in"
        : abort.signal.aborted
          ? "no sound in time"
          : thrown instanceof Error
            ? thrown.message
            : String(thrown);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", giveUp);
    giveUp();
  }
  yield first == null
    ? { type: "failed", error: error ?? "no sound" }
    : { type: "end", credits, replayed };
}
