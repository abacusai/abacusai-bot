import { ownWords, visibleUserText } from "@abacus-ai/agent/user-text";
import { describe, expect, it } from "vitest";

import {
  WEBSITE_PROMPT_MAX,
  websitePromptCut,
  websitePromptDecision,
  websitePromptSize,
  websitePromptText,
  websitePromptTurn,
} from "./website-prompt";

describe("websitePromptText", () => {
  it.each<[unknown, string | null]>([
    ["Build a site for my bakery", "Build a site for my bakery"],
    ["  padded  ", "padded"],
    ["line one\nline two", "line one\nline two"],
    // A bidi override and a NUL read as spaces, never as hidden text.
    ["a‮b\u0000c", "a b c"],
    ["   ", null],
    ["", null],
    [null, null],
    [42, null],
    [{ text: "x" }, null],
  ])("%j", (value, expected) => {
    expect(websitePromptText(value)).toBe(expected);
  });

  it("cuts by code point", () => {
    const text = websitePromptText("😀".repeat(WEBSITE_PROMPT_MAX + 5));
    expect(Array.from(text!)).toHaveLength(WEBSITE_PROMPT_MAX);
    expect(text!.endsWith("😀")).toBe(true);
  });
});

describe("websitePromptDecision", () => {
  type Input = Parameters<typeof websitePromptDecision>[0];
  const base: Input = {
    prompt: "Make a game",
    taken: false,
    sessions: 0,
    draft: "",
  };
  it.each<[string, Partial<Input>, ReturnType<typeof websitePromptDecision>]>([
    ["fresh install runs it", {}, { kind: "run", prompt: "Make a game" }],
    ["no prompt", { prompt: null }, null],
    ["blank prompt", { prompt: "  " }, null],
    ["already taken on this install", { taken: true }, null],
    [
      "an install with chats",
      { sessions: 2 },
      { kind: "skip", reason: "has_sessions" },
    ],
    [
      "the person typed first",
      { draft: "my own words" },
      { kind: "skip", reason: "typed" },
    ],
    [
      "whitespace is not typing",
      { draft: "  \n" },
      { kind: "run", prompt: "Make a game" },
    ],
  ])("%s", (_name, change, expected) => {
    expect(websitePromptDecision({ ...base, ...change })).toEqual(expected);
  });
});

describe("websitePromptSize", () => {
  it.each<[number, string]>([
    [10, "short"],
    [60, "short"],
    [61, "medium"],
    [201, "long"],
  ])("%i characters", (length, size) => {
    expect(websitePromptSize("x".repeat(length))).toBe(size);
  });
});

/** Words of one script, `count` characters long, ending mid-word like a cut. */
const textOf = (word: string, count: number): string =>
  Array.from(`${word} `.repeat(count)).slice(0, count).join("").trimEnd();

/** What the landing page keeps: the longest start whose cookie fits in 3,000 encoded characters. */
const pageCut = (text: string): string => {
  const chars = Array.from(text);
  let low = 0;
  let high = chars.length;
  const fits = (n: number) =>
    encodeURIComponent(
      JSON.stringify({
        prompt: chars.slice(0, n).join("").trim(),
        expires: Date.now() + 7 * 86_400_000,
      })
    ).length <= 3000;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  return chars.slice(0, low).join("").trim();
};

describe("websitePromptCut", () => {
  it.each<[string, string, boolean]>([
    ["a short ask", "Build a site for my bakery", false],
    ["a long English spec well under the box", textOf("spec", 1500), false],
    ["a Turkish brief under both limits", textOf("öğrenci", 600), false],
    // The box stops a paste at 2,000 characters.
    ["a paste the box stopped", textOf("homework", WEBSITE_PROMPT_MAX), true],
    [
      "a box cut that landed on spaces",
      textOf("ab", WEBSITE_PROMPT_MAX - 3),
      true,
    ],
    // The cookie cut: an English spec with quotes and new lines, Turkish, Persian.
    [
      "an English spec the cookie cut",
      pageCut(textOf('items = ["a", "b"],\n', 5000)),
      true,
    ],
    [
      "a Turkish spec the cookie cut",
      pageCut(textOf("öğrenci için", 5000)),
      true,
    ],
    ["a Persian spec the cookie cut", pageCut(textOf("برنامه", 5000)), true],
    ["emoji the cookie cut", pageCut("😀".repeat(1000)), true],
  ])("%s", (_name, prompt, cut) => {
    expect(websitePromptCut(prompt)).toBe(cut);
  });

  it("the page's cut of a long Persian spec is far under 2,000 characters", () => {
    expect(Array.from(pageCut(textOf("برنامه", 5000))).length).toBeLessThan(
      1000
    );
  });
});

describe("websitePromptTurn", () => {
  it("sends a whole prompt as it is", () => {
    expect(websitePromptTurn("Make a game")).toEqual({ text: "Make a game" });
  });

  it("puts a hidden note ahead of a cut prompt: the chat shows only the person's words", () => {
    const prompt = textOf("homework", WEBSITE_PROMPT_MAX);
    const turn = websitePromptTurn(prompt);
    expect(turn.userText?.visibleFrom).toBeGreaterThan(0);
    expect(turn.text.endsWith(prompt)).toBe(true);
    expect(turn.text.startsWith("[website prompt cut] ")).toBe(true);
    expect(turn.text).toMatch(/cut off at the end/);
    expect(turn.text).toMatch(/paste the rest/);
    // What the chat shows and the language readers see: the words alone.
    expect(visibleUserText(turn.text, turn.userText)).toBe(prompt);
    expect(ownWords(turn.text, turn.userText)).toBe(prompt);
    // A transcript read back without its tags still finds the note the app's.
    expect(ownWords(turn.text)).toBe(prompt);
  });
});
