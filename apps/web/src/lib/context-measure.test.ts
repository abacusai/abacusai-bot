import { describe, expect, it } from "vitest";

import { ringReading } from "./context-measure";

const BIG = "abacus/deepseek";
const SMALL = "small/small-90k";
// The last run: 48,000 tokens of the 160,000 cap it ran under on BIG, ended at t=100.
const run = { contextTokens: 48_000, contextCap: 160_000, contextModel: BIG };

describe("ringReading: a figure stands only for the cap it is a share of", () => {
  it("same cap: the run's figure stands, nothing to measure", () => {
    expect(
      ringReading({ run, after: 100, fresh: undefined, live: BIG })
    ).toEqual({ percent: 30, measure: false });
  });

  it("changed cap: once the agent runs another model, no figure until a measure, then the measure", () => {
    expect(
      ringReading({ run, after: 100, fresh: undefined, live: SMALL })
    ).toEqual({ percent: null, measure: true });
    // A measure (or a shorten) taken on the old model is just as stale.
    expect(
      ringReading({
        run,
        after: 100,
        fresh: { percent: 12, after: 100, model: BIG },
        live: SMALL,
      })
    ).toEqual({ percent: null, measure: true });
    expect(
      ringReading({
        run,
        after: 100,
        fresh: { percent: 67, after: 100, model: SMALL },
        live: SMALL,
      })
    ).toEqual({ percent: 67, measure: false });
    // Back on the run's model, the newer measure is for the other cap: measure again.
    expect(
      ringReading({
        run,
        after: 100,
        fresh: { percent: 67, after: 100, model: SMALL },
        live: BIG,
      })
    ).toEqual({ percent: null, measure: true });
  });

  it("missing cap: a run from before the ring measures, then shows the measure", () => {
    const old = { contextTokens: 48_000 };
    expect(
      ringReading({ run: old, after: 100, fresh: undefined, live: BIG })
    ).toEqual({ percent: null, measure: true });
    // Its agent stopped: no measure by itself, which would start it.
    expect(
      ringReading({ run: old, after: 100, fresh: undefined, live: null })
    ).toEqual({ percent: null, measure: false });
    expect(
      ringReading({ run, after: 100, fresh: "stale", live: null })
    ).toEqual({ percent: 30, measure: false });
    expect(
      ringReading({
        run: old,
        after: 100,
        fresh: { percent: 55, after: 100, model: BIG },
        live: BIG,
      })
    ).toEqual({ percent: 55, measure: false });
  });

  it("unknown model on either side, /compact, a newer run, no run", () => {
    // No agent running, or a run/measure from a build before models were recorded.
    expect(
      ringReading({ run, after: 100, fresh: undefined, live: null })
    ).toEqual({ percent: 30, measure: false });
    expect(
      ringReading({
        run: { contextTokens: 48_000, contextCap: 160_000 },
        after: 100,
        fresh: undefined,
        live: SMALL,
      })
    ).toEqual({ percent: 30, measure: false });
    expect(ringReading({ run, after: 100, fresh: "stale", live: BIG })).toEqual(
      { percent: 30, measure: true }
    );
    expect(
      ringReading({
        run,
        after: 200,
        fresh: { percent: 67, after: 100, model: SMALL },
        live: BIG,
      })
    ).toEqual({ percent: 30, measure: false });
    expect(
      ringReading({ run: undefined, after: 0, fresh: undefined, live: BIG })
    ).toEqual({ percent: null, measure: false });
  });
});
