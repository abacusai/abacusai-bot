import { describe, expect, it, vi } from "vitest";

import { CLOUD_HEARING_MODEL, cloudHearing, wavOf } from "./cloud-hearing";

const pcm = new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0]);

describe("cloud hearing", () => {
  it("sends the turn as a 16 kHz WAV to Gemini and returns its words", async () => {
    const fetchImpl = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(
          JSON.stringify({
            choices: [
              { message: { content: " What is the capital of Austria? " } },
            ],
            usage: { credits_used: 0.02 },
          })
        )
    );
    const heard = await cloudHearing(pcm, "key", fetchImpl as never);
    expect(heard).toEqual({
      text: "What is the capital of Austria?",
      credits: 0.02,
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toMatch(/\/chat\/completions$/);
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe(CLOUD_HEARING_MODEL);
    const audio = body.messages[0].content[1].input_audio;
    expect(audio.format).toBe("wav");
    const wav = Buffer.from(audio.data, "base64");
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.subarray(44)).toEqual(Buffer.from(pcm));
  });

  it("no key, a refusal or a network error is no words, with why", async () => {
    expect(await cloudHearing(pcm, "")).toMatchObject({ text: null });
    const refused = await cloudHearing(
      pcm,
      "key",
      (async () => new Response("no", { status: 403 })) as never
    );
    expect(refused).toEqual({
      text: null,
      credits: null,
      error: "answered 403: no",
    });
    const broken = await cloudHearing(pcm, "key", (async () => {
      throw new Error("offline");
    }) as never);
    expect(broken).toMatchObject({ text: null, error: "offline" });
  });

  it("the WAV header sizes match the sound", () => {
    const wav = Buffer.from(wavOf(pcm));
    expect(wav.length).toBe(44 + pcm.length);
    expect(wav.readUInt32LE(4)).toBe(36 + pcm.length);
    expect(wav.readUInt32LE(40)).toBe(pcm.length);
  });
});
