import { describe, expect, it, vi } from "vitest";

import type { Transport } from "#renderer/data/transport";

import { soundTooLong, stockClip } from "./voice-clips";

it("shares pending stock clips and aborts when the last listener stops", async () => {
  const speak = vi.fn(
    async (_input: unknown, { signal }: { signal: AbortSignal }) =>
      (async function* () {
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve())
        );
        yield { type: "failed" };
      })()
  );
  const transport = { client: { voice: { speak } } } as unknown as Transport;
  const first = new AbortController();
  const second = new AbortController();
  const jobs = [first, second].map((controller) =>
    stockClip(transport, "Kore", "On it.", controller.signal)
  );
  await Promise.resolve();
  expect(speak).toHaveBeenCalledOnce();
  first.abort();
  expect(speak.mock.calls[0]![1].signal.aborted).toBe(false);
  second.abort();
  expect(speak.mock.calls[0]![1].signal.aborted).toBe(true);
  await Promise.all(jobs);
});

// Gemini TTS through the router, voice Kore, measured 16 Dec: each text
// plain, then with "Say warmly and conversationally: " before it, which the
// voice said aloud.
const MEASURED: [string, number, number][] = [
  ["On it.", 1.04, 3.48],
  ["Sure, one moment.", 1.76, 4.0],
  ["Four.", 1.04, 3.24],
  ["The capital of Austria is Vienna.", 2.6, 5.36],
];

describe("a cloud voice's sound against its text", () => {
  it.each(MEASURED)(
    "%s: fits plain, too long with words added",
    (text, plain, added) => {
      expect(soundTooLong(text, plain)).toBe(false);
      expect(soundTooLong(text, added)).toBe(true);
    }
  );

  it("gives letters said as a word (Japanese) their time", () => {
    // 14 letters, about 2 s said.
    expect(soundTooLong("東京は日本の首都で、人口が多いです。", 3)).toBe(false);
  });
});
