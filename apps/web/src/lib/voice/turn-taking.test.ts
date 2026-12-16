import { describe, expect, it } from "vitest";

import {
  DEFAULT_TURN_TAKING,
  FRAME_MS,
  FRAME_SAMPLES,
  soundsFinished,
  TurnTaking,
  type TurnEvent,
} from "./turn-taking";

const frame = () => new Float32Array(FRAME_SAMPLES);
/** Feeds `ms` of silent frames at probability `p`; the events they raised. */
/** Feeds `ms` of frames; the events they raised, but `early` and `resumed` (their own test follows them). */
const feedEvents = (t: TurnTaking, p: number, ms: number) => {
  const events: TurnEvent[] = [];
  for (let i = 0; i < Math.round(ms / FRAME_MS); i++)
    events.push(...t.frame(p, frame()));
  return events.filter((e) => e.type !== "early" && e.type !== "resumed");
};
/** Feeds `ms` of frames at probability `p`; the events they raised (speech overheard under the reply is the caller's to judge, so not listed). */
const feed = (t: TurnTaking, p: number, ms: number, playing = false) => {
  const events: TurnEvent[] = [];
  for (let i = 0; i < Math.round(ms / FRAME_MS); i++)
    events.push(...t.frame(p, frame(), playing));
  return events
    .map((e) => e.type)
    .filter(
      (type) =>
        type !== "overheard" &&
        !type.includes("duck") &&
        type !== "early" &&
        type !== "resumed"
    );
};

describe("TurnTaking", () => {
  it("segments continuous input with overlap and bounds live copies", () => {
    const turns = new TurnTaking();
    const segments = feedEvents(turns, 0.95, 125000).filter(
      (event) => event.type === "segment"
    );
    expect(segments).toHaveLength(4);
    expect(segments.every((s) => s.audio.length * 2 <= 1000000)).toBe(true);
    expect(turns.soFar()!.length).toBeLessThanOrEqual(64000);
    expect(turns.phase).toBe("speaking");
    turns.reset();
    expect(turns.soFar()).toBeNull();
  });
  it("hands out what was said early, before the pause, and says so when the speech goes on", () => {
    const t = new TurnTaking();
    t.frame(0.9, frame());
    const all = (p: number, ms: number) => {
      const events: TurnEvent[] = [];
      for (let i = 0; i < Math.round(ms / FRAME_MS); i++)
        events.push(...t.frame(p, frame()));
      return events.map((e) => e.type);
    };
    all(0.9, 300);
    expect(all(0.05, DEFAULT_TURN_TAKING.earlyMs + FRAME_MS)).toEqual([
      "early",
    ]);
    expect(all(0.9, 100)).toEqual(["resumed"]);
    expect(all(0.05, DEFAULT_TURN_TAKING.hangoverMs + FRAME_MS)).toEqual([
      "early",
      "pause",
    ]);
  });

  it("starts on speech, pauses after the hangover, ends when the words read finished", () => {
    const t = new TurnTaking();
    expect(feed(t, 0.9, 400)).toEqual(["speech-start"]);
    expect(feed(t, 0.05, DEFAULT_TURN_TAKING.hangoverMs - FRAME_MS)).toEqual(
      []
    );
    const pause = t.frame(0.05, frame());
    expect(pause.map((e) => e.type)).toEqual(["pause"]);
    const ended = t.settle((pause[0] as { id: number }).id, true);
    expect(ended.map((e) => e.type)).toEqual(["end"]);
    // The turn's audio holds the frames before the start too.
    const audio = (ended[0] as { audio: Float32Array }).audio;
    expect(audio.length).toBeGreaterThan((400 / FRAME_MS) * FRAME_SAMPLES);
    expect(t.phase).toBe("waiting");
  });

  it("an unfinished sentence waits longer, and speech in that time continues the same turn", () => {
    const t = new TurnTaking();
    feed(t, 0.9, 300);
    const first = feedEvents(t, 0.05, 700);
    expect(first.map((e) => e.type)).toEqual(["pause"]);
    const firstId = (first[0] as { id: number }).id;
    expect(t.settle(firstId, false)).toEqual([]);
    // The user goes on: no end, the same turn.
    expect(feed(t, 0.9, 300)).toEqual([]);
    const second = feedEvents(t, 0.05, 700);
    // The first pause's transcript, late, settles nothing: the user talked past it.
    expect(t.settle(firstId, true)).toEqual([]);
    t.settle((second[0] as { id: number }).id, false);
    // Silent through the extension: the turn ends by itself.
    expect(feed(t, 0.05, DEFAULT_TURN_TAKING.extendMs + 100)).toEqual(["end"]);
  });

  it("a held turn that ends after its extension, then a continuation: the continuation is heard as speech again", () => {
    const t = new TurnTaking();
    feed(t, 0.9, 600);
    const pause = feedEvents(t, 0.05, DEFAULT_TURN_TAKING.hangoverMs);
    expect(pause.map((e) => e.type)).toEqual(["pause"]);
    t.settle((pause[0] as { id: number }).id, false);
    // Quiet through the extension: the held turn ends by itself.
    expect(feed(t, 0.05, DEFAULT_TURN_TAKING.extendMs + 100)).toEqual(["end"]);
    // The user goes on a moment later: a new start, then its own pause.
    expect(feed(t, 0.9, 400)).toEqual(["speech-start"]);
    expect(feed(t, 0.05, DEFAULT_TURN_TAKING.hangoverMs)).toEqual(["pause"]);
  });

  it("a reply that starts to play while the user is mid-utterance does not swallow it", () => {
    const t = new TurnTaking();
    expect(feed(t, 0.9, 300)).toEqual(["speech-start"]);
    // Sound starts (an earlier turn's reply) while they are still talking:
    // their words still run to a pause of their own.
    expect(feed(t, 0.9, 300, true)).toEqual([]);
    expect(feed(t, 0.05, DEFAULT_TURN_TAKING.hangoverMs, true)).toEqual([
      "pause",
    ]);
  });

  it("a cough that let the reply go on: the reply's own voice, while it waits, is never the user's turn", () => {
    const t = new TurnTaking();
    feed(t, 0.9, 300);
    const pause = feedEvents(t, 0.05, DEFAULT_TURN_TAKING.hangoverMs);
    // Nothing written down: the reply goes on, and the turn waits its extension.
    t.settle((pause[0] as { id: number }).id, false);
    expect(t.phase).toBe("extended");
    // The reply plays; the VAD hears its leak as speech.
    expect(feed(t, 0.99, 3000, true)).toEqual([]);
    // It ends: nothing of it is a pause to write down, nor a turn.
    expect(feed(t, 0.05, 2000)).toEqual([]);
    expect(t.phase).toBe("waiting");
  });

  it("a short blip is not a turn", () => {
    const t = new TurnTaking();
    expect(feed(t, 0.9, 64)).toEqual([]);
    expect(feed(t, 0.05, 2000)).toEqual([]);
  });

  it("while the reply plays, its own voice never cuts in, at any level; the user talking louder does", () => {
    const loud = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const play = (t: TurnTaking, p: number, amplitude: number, ms: number) => {
      const events: string[] = [];
      for (let i = 0; i < Math.round(ms / FRAME_MS); i++)
        events.push(...t.frame(p, loud(amplitude), true).map((e) => e.type));
      return events.filter(
        (type) => type !== "overheard" && !type.includes("duck")
      );
    };
    for (const echo of [0.01, 0.05, 0.2]) {
      const t = new TurnTaking();
      // The leak is speech to the VAD (p 0.99) for seconds: never a barge-in.
      expect(play(t, 0.99, echo, 3000)).toEqual([]);
      // The user, 12 dB louder than the leak, talks over it.
      expect(play(t, 0.99, echo * 4, 400)).toEqual([
        "barge-in",
        "speech-start",
      ]);
      expect(t.phase).toBe("speaking");
      // The words that cut in start the new turn: its pause carries them.
      const pause = feedEvents(t, 0.05, 700);
      expect(pause.map((e) => e.type)).toEqual(["pause"]);
      expect(
        (pause[0] as { audio: Float32Array }).audio.some((v) => v !== 0)
      ).toBe(true);
    }
  });

  it("where echo cancelling took the reply out, the user talking over it cuts in after about 0.3 s of speech", () => {
    const t = new TurnTaking();
    const sound = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const events: string[] = [];
    // What is left of the reply: the room, never speech to the VAD.
    for (let i = 0; i < 60; i++)
      events.push(...t.frame(0.02, sound(0.001), true).map((e) => e.type));
    // About 0.3 s of their speech: no cough is that long.
    for (let i = 0; i < 12; i++)
      events.push(...t.frame(0.95, sound(0.05), true).map((e) => e.type));
    expect(
      events.filter((type) => type !== "overheard" && !type.includes("duck"))
    ).toEqual(["barge-in", "speech-start"]);
  });

  it("the reply's echo reaching the microphone a moment late, sentence after sentence, never cuts in", () => {
    const t = new TurnTaking();
    const sound = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const events: string[] = [];
    for (let sentence = 0; sentence < 3; sentence++) {
      // Its sound has started, but its echo is not in the microphone yet.
      for (let i = 0; i < 20; i++)
        events.push(...t.frame(0.05, sound(0.0005), true).map((e) => e.type));
      for (let i = 0; i < 60; i++)
        events.push(...t.frame(0.99, sound(0.1), true).map((e) => e.type));
      // The next sentence is still being made: no sound.
      for (let i = 0; i < 30; i++)
        events.push(...t.frame(0.05, sound(0.0005)).map((e) => e.type));
    }
    expect(
      events.filter((type) => type !== "overheard" && !type.includes("duck"))
    ).toEqual([]);
  });

  it("the user's own words never raise the bar they must clear: quiet edges and dips still cut in", () => {
    const loud = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const t = new TurnTaking();
    const events: string[] = [];
    // A second and a half of the leak, quiet.
    for (let i = 0; i < 48; i++)
      events.push(...t.frame(0.99, loud(0.01), true).map((e) => e.type));
    // The user: loud frames with a quieter one (the leak's level) every third.
    for (let i = 0; i < 30; i++)
      events.push(
        ...t
          .frame(0.99, loud(i % 3 === 2 ? 0.01 : 0.2), true)
          .map((e) => e.type)
      );
    expect(
      events.filter((type) => type !== "overheard" && !type.includes("duck"))
    ).toEqual(["barge-in", "speech-start"]);
  });

  it("over the reply, about 0.1 s of the user ducks it at once; it comes back if they were not cutting in", () => {
    const sound = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const t = new TurnTaking();
    const events: string[] = [];
    const frames = (
      n: number,
      p: number,
      amplitude: number,
      playing = true
    ) => {
      for (let i = 0; i < n; i++)
        events.push(
          ...t
            .frame(p, sound(amplitude), playing)
            .map((e) => e.type)
            .filter((type) => type !== "overheard")
        );
    };
    frames(60, 0.02, 0.001);
    // A short sound: ducked, then back.
    frames(4, 0.95, 0.05);
    frames(8, 0.02, 0.001);
    expect(events).toEqual(["duck", "unduck"]);
    // Speech that goes on: ducked, then cut.
    events.length = 0;
    frames(12, 0.95, 0.05);
    expect(events).toEqual(["duck", "barge-in", "speech-start"]);
    // Ducked when the reply ends by itself: back to full for what plays next.
    const u = new TurnTaking();
    const seen: string[] = [];
    for (let i = 0; i < 60; i++) u.frame(0.02, sound(0.001), true);
    for (let i = 0; i < 4; i++)
      seen.push(...u.frame(0.95, sound(0.05), true).map((e) => e.type));
    seen.push(...u.frame(0.02, sound(0.001), false).map((e) => e.type));
    expect(seen.filter((type) => type.includes("duck"))).toEqual([
      "duck",
      "unduck",
    ]);
  });

  it("with echo cancelling on, holdMs of speech under the reply is sustained once, from where it began; never without it", () => {
    const sound = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const run = (duckOnSpeech: boolean, speechFrames: number) => {
      const t = new TurnTaking();
      t.duckOnSpeech = duckOnSpeech;
      // The leak at about the user's level (echo cancelling takes them out together): no barge-in.
      for (let i = 0; i < 60; i++) t.frame(0.02, sound(0.04), true);
      const events: TurnEvent[] = [];
      for (let i = 0; i < speechFrames; i++)
        events.push(...t.frame(0.99, sound(0.05), true));
      return { t, held: events.filter((e) => e.type === "sustained") };
    };
    const frames = Math.ceil(DEFAULT_TURN_TAKING.holdMs / FRAME_MS);
    // A cough's worth: not held.
    expect(run(true, frames - 4).held).toEqual([]);
    const { t, held } = run(true, frames + 10);
    expect(held).toHaveLength(1);
    // The turn starts where the speech did, and goes on as any turn.
    const from = (held[0] as { from: number }).from;
    expect(t.cutIn(from)).toBe(true);
    expect(t.phase).toBe("speaking");
    // Without echo cancelling the reply's own leak is speech: never held.
    expect(run(false, frames + 10).held).toEqual([]);
  });

  it("with echo cancelling on, speech starting under the reply ducks it at once, at no louder than its leak", () => {
    const sound = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const run = (duckOnSpeech: boolean, leak: number) => {
      const t = new TurnTaking();
      t.duckOnSpeech = duckOnSpeech;
      const events: string[] = [];
      // The reply's leak; with echo cancelling, the room.
      for (let i = 0; i < 60; i++)
        t.frame(leak > 0.01 ? 0.99 : 0.02, sound(leak), true);
      for (let i = 0; i < 6; i++)
        events.push(...t.frame(0.99, sound(0.05), true).map((e) => e.type));
      for (let i = 0; i < 3; i++)
        events.push(...t.frame(0.02, sound(0.001), true).map((e) => e.type));
      for (let i = 0; i < 4; i++)
        events.push(...t.frame(0.99, sound(0.05), true).map((e) => e.type));
      return {
        t,
        events: events.filter(
          (type) => type !== "overheard" && type !== "sustained"
        ),
      };
    };
    // Without it, speech as loud as the leak may be the leak: never ducked.
    expect(run(false, 0.05).events).toEqual([]);
    const { t, events } = run(true, 0.001);
    // Once for the stretch, however it dips.
    expect(events).toEqual(["duck"]);
    // Judged not the user: it may duck again on the next stretch.
    t.unduck();
    for (let i = 0; i < 40; i++) t.frame(0.02, sound(0.001), true);
    expect(
      t
        .frame(0.99, sound(0.05), true)
        .map((e) => e.type)
        .concat(
          t.frame(0.99, sound(0.05), true).map((e) => e.type),
          t.frame(0.99, sound(0.05), true).map((e) => e.type)
        )
    ).toContain("duck");
  });

  it("speech going on under the reply is handed out again from where it began, longer, never in pieces", () => {
    const t = new TurnTaking();
    const out: { from: number; length: number }[] = [];
    const sound = (amplitude: number) =>
      new Float32Array(FRAME_SAMPLES).map(
        (_, i) => Math.sin(i / 3) * amplitude
      );
    const frames = (n: number, p: number, amplitude: number) => {
      for (let i = 0; i < n; i++)
        for (const e of t.frame(p, sound(amplitude), true))
          if (e.type === "overheard")
            out.push({ from: e.from, length: e.audio.length });
    };
    // The room under the reply, then 1.3 s of speech no louder than it, then quiet.
    frames(60, 0.02, 0.001);
    frames(40, 0.6, 0.001);
    frames(20, 0.02, 0.001);
    expect(out.length).toBeGreaterThan(1);
    for (const [i, each] of out.entries()) {
      expect(each.from).toBe(out[0]!.from);
      if (i > 0) expect(each.length).toBeGreaterThan(out[i - 1]!.length);
    }
  });

  it("speech under the reply, no louder than it, is handed out in stretches; one judged the user's becomes their turn from where it started", () => {
    const t = new TurnTaking();
    const said = (ms: number, value: number) => {
      const out: TurnEvent[] = [];
      for (let i = 0; i < Math.round(ms / FRAME_MS); i++)
        out.push(...t.frame(0.99, frame().fill(value), true));
      return out;
    };
    // Two seconds of speech at one level: two stretches of about a second.
    const heard = said(2000, 0.1).filter((e) => e.type === "overheard");
    expect(heard.length).toBe(2);
    const second = heard[1] as { from: number; audio: Float32Array };
    expect(second.audio.length).toBeGreaterThanOrEqual(
      ((DEFAULT_TURN_TAKING.overheardMs / FRAME_MS) | 0) * FRAME_SAMPLES
    );
    // The user's: their turn starts there, with all heard since.
    said(300, 0.2);
    expect(t.cutIn(second.from)).toBe(true);
    expect(t.phase).toBe("speaking");
    const pause = feedEvents(t, 0.05, DEFAULT_TURN_TAKING.hangoverMs);
    expect(pause.map((e) => e.type)).toEqual(["pause"]);
    const audio = (pause[0] as { audio: Float32Array }).audio;
    expect(audio.some((v) => Math.abs(v - 0.2) < 1e-6)).toBe(true);
    expect(audio.length).toBeGreaterThan(second.audio.length);
  });
});

describe("soundsFinished", () => {
  it.each([
    "Can you check the weather in Madrid tomorrow.",
    "What's in my downloads?",
    "Book it for eight!",
    "Really?",
    "Yes!",
    "Yes.",
    "What is the capital of France",
    "Hey there, how is it going",
  ])("finished: %s", (text) => expect(soundsFinished(text)).toBe(true));
  it.each([
    "I want to book a table for",
    "Let me think...",
    "Add eggs, milk,",
    "So I was thinking —",
    "Um.",
    "Eh.",
    "I want to book a table for.",
    "Tell me about the",
    "",
  ])("unfinished: %s", (text) => expect(soundsFinished(text)).toBe(false));
});
