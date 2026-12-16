import { describe, expect, it } from "vitest";

import { SentenceSplitter, spoken } from "./sentences";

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

  it("never reads a code fence, even one that streams in pieces", () => {
    const s = new SentenceSplitter();
    expect(s.push("Here is the code:\n``")).toEqual(["Here is the code:"]);
    expect(s.push("`ts\nconst a = 1. Then b\n")).toEqual([]);
    expect(s.push("``")).toEqual([]);
    expect(s.push("`\nThat's it. Run it")).toEqual(["That's it."]);
    expect(s.flush()).toEqual(["Run it"]);
  });

  it("never reads a ~~~ fence, which only ~~~ closes", () => {
    const s = new SentenceSplitter();
    expect(s.push("Try this:\n~~~\nsay ``` hi. Done\n~~~\nOk. ")).toEqual([
      "Try this:",
      "Ok.",
    ]);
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
