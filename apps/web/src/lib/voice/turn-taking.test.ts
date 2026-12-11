import { describe, expect, it } from "vitest";

import { SentenceSplitter, spoken } from "./sentences";
import { clauses } from "./speak";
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
const feedEvents = (t: TurnTaking, p: number, ms: number) => {
  const events: TurnEvent[] = [];
  for (let i = 0; i < Math.round(ms / FRAME_MS); i++)
    events.push(...t.frame(p, frame()));
  return events;
};
/** Feeds `ms` of frames at probability `p`; the events they raised. */
const feed = (t: TurnTaking, p: number, ms: number, playing = false) => {
  const events: TurnEvent[] = [];
  for (let i = 0; i < Math.round(ms / FRAME_MS); i++)
    events.push(...t.frame(p, frame(), playing));
  return events.map((e) => e.type);
};

describe("TurnTaking", () => {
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
      return events;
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
});

describe("soundsFinished", () => {
  it.each([
    "Can you check the weather in Madrid tomorrow.",
    "What's in my downloads?",
    "Book it for eight!",
  ])("finished: %s", (text) => expect(soundsFinished(text)).toBe(true));
  it.each([
    "I want to book a table for",
    "Let me think...",
    "Add eggs, milk,",
    "So I was thinking —",
    "Um.",
    "Eh.",
    "",
  ])("unfinished: %s", (text) => expect(soundsFinished(text)).toBe(false));
});

describe("SentenceSplitter", () => {
  it("gives each sentence as soon as it is complete, and the rest at the end", () => {
    const s = new SentenceSplitter();
    expect(s.push("Sure. I'll look in ")).toEqual(["Sure."]);
    expect(s.push("your Downloads now. It has 3.5 GB")).toEqual([
      "I'll look in your Downloads now.",
    ]);
    expect(s.push(" of files")).toEqual([]);
    expect(s.flush()).toEqual(["It has 3.5 GB of files"]);
  });

  it("keeps a short sentence, and reads a list's number as part of its item", () => {
    const s = new SentenceSplitter();
    expect(s.push("Yes. It is in Downloads. ")).toEqual([
      "Yes.",
      "It is in Downloads.",
    ]);
    expect(s.push("1. Open the app. 2. Click Save. ")).toEqual([
      "Open the app.",
      "Click Save.",
    ]);
  });

  it("says the first piece as soon as its first comma, when it is long enough", () => {
    const s = new SentenceSplitter();
    expect(s.push("It was built as a compromise, because Sydney")).toEqual([
      "It was built as a compromise,",
    ]);
    // After the first piece, whole sentences.
    expect(s.push(" and Melbourne, both, wanted it. Next")).toEqual([
      "because Sydney and Melbourne, both, wanted it.",
    ]);
    // A short opening is not cut at its comma.
    expect(new SentenceSplitter().push("Yes, sure. ")).toEqual(["Yes, sure."]);
  });

  it("reads markdown as words and leaves code, links and paths unsaid", () => {
    expect(
      spoken(
        "**Done** — saved to `/home/me/list.txt`, see [the page](https://x.y/z)."
      )
    ).toBe("Done — saved to , see the page.");
    expect(spoken("- eggs\n- milk")).toBe("eggs milk");
  });
});

describe("clauses", () => {
  it("cuts a long sentence after its commas into short pieces, and leaves a short one whole", () => {
    expect(clauses("Canberra.")).toEqual(["Canberra."]);
    const long =
      "It was built as a compromise, because Sydney and Melbourne both wanted it, and neither would give way to the other.";
    const pieces = clauses(long);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join(" ")).toBe(long);
    expect(pieces.every((piece) => piece.length <= 70)).toBe(true);
  });
});
