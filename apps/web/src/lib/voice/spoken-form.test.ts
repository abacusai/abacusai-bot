import { describe, expect, it } from "vitest";

import { spokenForm } from "./spoken-form";

describe("what the voice says of a sentence", () => {
  it.each([
    ["Sure, here's how it works.", "Here's how it works."],
    ["Happy to!", ""],
    ["Sure! ", ""],
    ["Great question. Canberra.", "Canberra."],
    ["Of course — it rains there a lot.", "It rains there a lot."],
    ["Alright, here's the whole story.", "Here's the whole story."],
    ["All right. Once upon a time.", "Once upon a time."],
    ["Alright so, first the oven.", "First the oven."],
  ])("drops a stock opener at the start of a reply: %s", (sentence, said) => {
    expect(spokenForm(sentence, true)).toBe(said);
  });

  it("keeps the same words later in a reply, and words that only start like one", () => {
    expect(spokenForm("Sure, that works too.", false)).toBe(
      "Sure, that works too."
    );
    expect(spokenForm("Surely it does.", true)).toBe("Surely it does.");
    // An action's own line is never an opener.
    expect(spokenForm("Okay.", true)).toBe("Okay.");
  });

  it("drops markdown marks: list numbers, bullets, bold, headings", () => {
    expect(spokenForm("1. Personal portfolio", false)).toBe(
      "Personal portfolio"
    );
    expect(spokenForm("- a **bold** idea", false)).toBe("a bold idea");
    expect(spokenForm("## Steps", false)).toBe("Steps");
  });
});
