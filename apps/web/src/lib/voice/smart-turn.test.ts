import { describe, expect, it } from "vitest";

import { turnFeatures } from "./smart-turn";

describe("Smart Turn's input", () => {
  it("is Pipecat's: the same log-mel features as its Python feature extractor", async () => {
    const audio = new Float32Array(16_000 * 2).map((_, i) => {
      const t = i / 16_000;
      return (
        0.3 * Math.sin(2 * Math.PI * (200 + 300 * t) * t) +
        0.05 * Math.sin(2 * Math.PI * 1500 * t)
      );
    });
    const features = turnFeatures(audio);
    expect(features.length).toBe(80 * 800);
    // From WhisperFeatureExtractor(chunk_length=8)(audio, padding="max_length",
    // max_length=128000, truncation=True, do_normalize=True): [mel, frame].
    const expected: [number, number, number][] = [
      [0, 0, 1.39694],
      [5, 10, 1.58289],
      [20, 50, 0.17038],
      [40, 100, -0.03036],
      [79, 150, -0.32489],
      [10, 199, 0.33457],
      [30, 250, -0.32489],
      [0, 799, -0.32489],
    ];
    for (const [mel, frame, value] of expected)
      expect(features[mel * 800 + frame]).toBeCloseTo(value, 3);
  });
});
