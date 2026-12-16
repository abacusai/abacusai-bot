import { describe, expect, it, vi } from "vitest";

import { cloudSpeech as speech } from "./cloud-voice";

/** The stream collected: its sound, and how it ended. */
const cloudSpeech = async (...args: Parameters<typeof speech>) => {
  const sound: number[] = [];
  let last: { type: string; replayed?: boolean } = { type: "none" };
  for await (const event of speech(...args)) {
    if (event.type === "audio") sound.push(...event.data);
    else last = event;
  }
  return { ...last, sound };
};

const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64");
const chunk = (data: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { audio: { data } } }] })}\n\n`;
/** A stream of SSE lines; `hang` leaves it open after them. */
const streamed = (lines: string[], hang = false) =>
  vi.fn(async () => {
    const encoder = new TextEncoder();
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const line of lines) controller.enqueue(encoder.encode(line));
          if (!hang) controller.close();
        },
      }),
      { status: 200 }
    );
  }) as unknown as typeof fetch;

describe("cloudSpeech", () => {
  it("the router's replay after the first generation, and its error, are not part of the sound", async () => {
    const a = b64([1, 0, 2, 0]);
    const b = b64([3, 0]);
    const said = await cloudSpeech(
      "Hello there.",
      "key",
      streamed([
        chunk(a),
        chunk(b),
        chunk(a),
        chunk(b),
        `data: ${JSON.stringify({ error: { message: "RetryRequest: Empty response" } })}\n\n`,
      ])
    );
    expect(said).toMatchObject({ type: "end", replayed: true });
    expect(said.sound).toEqual([1, 0, 2, 0, 3, 0]);
  });

  it("a stream that never closes ends once its sound stops coming", async () => {
    const said = await cloudSpeech(
      "Hi.",
      "key",
      streamed([chunk(b64([5, 0]))], true)
    );
    expect(said).toMatchObject({ type: "end", sound: [5, 0] });
  });

  it("an error before any sound, or no key, is a failure the page says in another voice", async () => {
    const failed = await cloudSpeech(
      "Hi.",
      "key",
      streamed([`data: ${JSON.stringify({ error: { message: "quota" } })}\n\n`])
    );
    expect(failed.type).toBe("failed");
    expect((await cloudSpeech("Hi.", "", streamed([]))).type).toBe("failed");
  });
});
