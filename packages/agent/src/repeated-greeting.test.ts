import { describe, expect, it } from "vitest";

import {
  botNameFromPersona,
  GREETING_HOLD_CHARS,
  GreetingGate,
  namesBot,
  withoutReintroduction,
} from "./repeated-greeting.js";

/** One message through the gate: deltas in, what the user saw out. */
function stream(
  gate: GreetingGate,
  deltas: string[],
  callsTool = false
): string {
  gate.beginMessage();
  let shown = "";
  for (const delta of deltas) shown += gate.text(delta);
  if (callsTool) shown += gate.endText();
  return shown + gate.endMessage();
}

/** Split text into small deltas, the way a stream delivers it. */
const chunks = (text: string, size = 7): string[] =>
  Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
    text.slice(index * size, (index + 1) * size)
  );

describe("withoutReintroduction", () => {
  it.each([
    [
      "a whole-sentence introduction",
      "Hi — I'm My Assistant, your YouTube channel bot. Here is the calendar.",
      "My Assistant",
      "Here is the calendar.",
    ],
    [
      "a greeting, then the introduction",
      "Merhaba! Ben Asistanım, kanalın için buradayım. Takvimi hazırladım.",
      "Asistanım",
      "Takvimi hazırladım.",
    ],
    [
      "the name in bold",
      "Je suis **Prospecteur**, votre chasseur de leads. Voici la liste.",
      "Prospecteur",
      "Voici la liste.",
    ],
    [
      "an introduction that is the whole line",
      "I'm Chief of Staff — I keep your inbox moving\n\n- Reply to the landlord",
      "Chief of Staff",
      "- Reply to the landlord",
    ],
    [
      "a user's name before the bot's",
      "Ciao Roberto, sono Il mio assistente. Hai detto che vuoi un sito.",
      "Il mio assistente",
      "Hai detto che vuoi un sito.",
    ],
  ])("drops %s", (_name, text, bot, kept) => {
    expect(withoutReintroduction(text, bot)).toBe(kept);
  });

  it.each([
    [
      "a sentence with a result in it",
      "Chief of Staff here: 3 emails need you today.",
      "Chief of Staff",
    ],
    [
      "the name late in the sentence",
      "The digest you asked for is ready and it lists everything that came in overnight for My Assistant.",
      "My Assistant",
    ],
    [
      "a name that is only part of a word",
      "Bolting the pieces together now. Done.",
      "Bolt",
    ],
    [
      "text without the name",
      "Here is your calendar. Enjoy.",
      "Chief of Staff",
    ],
    [
      "the name in a later sentence",
      "I checked the inbox. Chief of Staff out.",
      "Chief of Staff",
    ],
  ])("keeps %s", (_name, text, bot) => {
    expect(withoutReintroduction(text, bot)).toBe(text);
  });

  it("keeps an unfinished sentence while the message streams", () => {
    expect(
      withoutReintroduction("I'm Chief of Staff and", "Chief of Staff", false)
    ).toBe("I'm Chief of Staff and");
  });
});

describe("namesBot", () => {
  it("matches across case and emphasis, as a whole name", () => {
    expect(namesBot("Hola, soy **betlab**.", "BetLab")).toBe(true);
    expect(namesBot("BetLabs is a site.", "BetLab")).toBe(false);
  });
});

describe("GreetingGate", () => {
  const INTRO = "Hi, I'm Chief of Staff. Let me look at your inbox.";
  const AGAIN =
    "Hi — I'm Chief of Staff, your inbox bot. I found two threads that need you.";
  const THIRD =
    "Hey! I'm Chief of Staff. Here is your digest:\n\n- Landlord\n- Dentist";

  it("shows a first run's introduction once across its messages", () => {
    const gate = new GreetingGate();
    gate.beginTurn("Chief of Staff");
    const shown = [
      stream(gate, chunks(INTRO), true),
      stream(gate, chunks(AGAIN), true),
      stream(gate, chunks(THIRD)),
    ];
    expect(shown).toEqual([
      INTRO,
      "I found two threads that need you.",
      "Here is your digest:\n\n- Landlord\n- Dentist",
    ]);
  });

  it("changes nothing outside a first run", () => {
    const gate = new GreetingGate();
    gate.beginTurn(null);
    expect(stream(gate, chunks(INTRO), true)).toBe(INTRO);
    expect(stream(gate, chunks(AGAIN))).toBe(AGAIN);
  });

  it("holds nothing before the bot has said its name", () => {
    const gate = new GreetingGate();
    gate.beginTurn("Chief of Staff");
    gate.beginMessage();
    expect(gate.text("Checking your inbox.")).toBe("Checking your inbox.");
  });

  it("keeps the first introduction when an earlier message did not introduce", () => {
    const gate = new GreetingGate();
    gate.beginTurn("Chief of Staff");
    expect(stream(gate, ["Checking your inbox."], true)).toBe(
      "Checking your inbox."
    );
    expect(stream(gate, chunks(INTRO), true)).toBe(INTRO);
    expect(stream(gate, chunks(AGAIN))).toBe(
      "I found two threads that need you."
    );
  });

  it("starts each turn afresh", () => {
    const gate = new GreetingGate();
    gate.beginTurn("Chief of Staff");
    stream(gate, chunks(INTRO), true);
    gate.beginTurn("Chief of Staff");
    expect(stream(gate, chunks(AGAIN))).toBe(AGAIN);
  });

  it("shows held text once the opening is known, before the message ends", () => {
    const gate = new GreetingGate();
    gate.beginTurn("Chief of Staff");
    stream(gate, [INTRO], true);
    gate.beginMessage();
    expect(gate.text("I'm Chief of Staff. ")).toBe("");
    expect(gate.text("Two threads. More")).toBe("Two threads. More");
    expect(gate.text(" text")).toBe(" text");
  });

  it("releases a long opening with no sentence end unchanged", () => {
    const gate = new GreetingGate();
    gate.beginTurn("Chief of Staff");
    stream(gate, [INTRO], true);
    gate.beginMessage();
    const long = `I'm Chief of Staff ${"and ".repeat(GREETING_HOLD_CHARS / 4)}`;
    expect(gate.text(long)).toBe(long);
  });
});

describe("botNameFromPersona", () => {
  it("reads the heading the desktop writes first", () => {
    expect(botNameFromPersona("# Chief of Staff\n\n**Role:** x")).toBe(
      "Chief of Staff"
    );
    expect(botNameFromPersona("no heading")).toBeNull();
    expect(botNameFromPersona("")).toBeNull();
  });
});
