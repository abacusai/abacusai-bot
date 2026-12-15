import { describe, expect, it, vi } from "vitest";

import { cloudSpeech } from "./cloud-voice";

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
    expect(said).toMatchObject({ status: "ok", replayed: true, rate: 24_000 });
    expect([...(said.status === "ok" ? said.data : [])]).toEqual([
      1, 0, 2, 0, 3, 0,
    ]);
  });

  it("a stream that never closes ends once its sound stops coming", async () => {
    const said = await cloudSpeech(
      "Hi.",
      "key",
      streamed([chunk(b64([5, 0]))], true)
    );
    expect(said).toMatchObject({ status: "ok" });
  });

  it("an error before any sound, or no key, is a failure the page says in another voice", async () => {
    const failed = await cloudSpeech(
      "Hi.",
      "key",
      streamed([`data: ${JSON.stringify({ error: { message: "quota" } })}\n\n`])
    );
    expect(failed.status).toBe("failed");
    expect((await cloudSpeech("Hi.", "", streamed([]))).status).toBe("failed");
  });
});
