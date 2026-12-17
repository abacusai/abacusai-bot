/**
 * Voice mode's cloud hearing, off unless the user turns it on: one turn's
 * speech written down by Gemini 3.1 Flash-Lite on the user's own RouteLLM
 * path and key. On the 16 Dec comparison it misheard 16% of words against
 * Moonshine's 29%. Gemini 2.5 Flash (15%) took 1.4–2.2 s for a short turn,
 * past the page's 1.5 s wait; Flash-Lite takes about 1.0 s. Moonshine stays
 * on the device for the live words and is what the turn keeps when this is
 * off, fails or is late.
 */
import { abacusRoutellmV1 } from "../providers/abacus-host";

export const CLOUD_HEARING_MODEL = "gemini-3.1-flash-lite-preview";
export const CLOUD_HEARING_RATE = 16_000;
const PROMPT =
  "Transcribe only clear foreground English speech verbatim. Ignore background voices. For silence or unclear speech return an empty string. Never guess, translate or answer.";
/** The page waits less (1.5 s); this only stops a call nobody reads. */
const TIMEOUT_MS = 8_000;

export interface CloudHeard {
  text: string | null;
  credits: number | null;
  error?: string;
}

/** 16 kHz mono pcm16 as a WAV file. */
export const wavOf = (pcm: Uint8Array): Uint8Array => {
  const out = new Uint8Array(44 + pcm.length);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++)
      view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + pcm.length, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, CLOUD_HEARING_RATE, true);
  view.setUint32(28, CLOUD_HEARING_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, pcm.length, true);
  out.set(pcm, 44);
  return out;
};

/** The words in one turn's speech (pcm16 at 16 kHz), or why there are none. */
export const cloudHearing = async (
  pcm: Uint8Array,
  key: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<CloudHeard> => {
  if (key.length === 0)
    return { text: null, credits: null, error: "no Abacus key" };
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetchImpl(`${abacusRoutellmV1()}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: CLOUD_HEARING_MODEL,
        stream: false,
        temperature: 0,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: PROMPT },
              {
                type: "input_audio",
                input_audio: {
                  data: Buffer.from(wavOf(pcm)).toString("base64"),
                  format: "wav",
                },
              },
            ],
          },
        ],
      }),
      signal: signal == null ? timeout : AbortSignal.any([signal, timeout]),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      return {
        text: null,
        credits: null,
        error: `answered ${response.status}: ${body.slice(0, 160)}`,
      };
    }
    const data = (await response.json()) as {
      choices?: { message?: { content?: unknown } }[];
      usage?: { credits_used?: number };
    };
    const content = data.choices?.[0]?.message?.content;
    return {
      text: typeof content === "string" ? content.trim() : null,
      credits: data.usage?.credits_used ?? null,
    };
  } catch (error) {
    return {
      text: null,
      credits: null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};
