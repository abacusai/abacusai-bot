import { expect, it, vi } from "vitest";

import { createSpeaker } from "./speak";

it("switches a stalled first clause to English before two seconds and drops late PCM", async () => {
  vi.useFakeTimers();
  try {
    const spoken: string[] = [];
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        constructor(readonly text: string) {}
      }
    );
    vi.stubGlobal("speechSynthesis", {
      getVoices: () => [{ lang: "en-US" }],
      speak: (utterance: SpeechSynthesisUtterance) => {
        spoken.push(utterance.text);
        utterance.onstart?.({} as SpeechSynthesisEvent);
        utterance.onend?.({} as SpeechSynthesisEvent);
      },
    });
    const end = performance.now();
    await vi.advanceTimersByTimeAsync(1400);
    const aborted = vi.fn();
    const speaker = createSpeaker(
      () =>
        async function* (_text, signal) {
          signal.addEventListener("abort", aborted);
          await new Promise((resolve) => setTimeout(resolve, 1800));
          yield { audio: new Float32Array(16), rate: 16000 };
        },
      {} as AudioContext,
      end + 1650
    );
    speaker.say("Four.");
    await vi.advanceTimersByTimeAsync(249);
    expect(spoken).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(speaker.firstSoundAt()).toBe(end + 1650);
    expect(aborted).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2000);
    expect(spoken).toEqual(["Four."]);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
