import { describe, expect, it } from "vitest";

import { REST_IN_CHAT, SpokenReply } from "./spoken-reply";

describe("SpokenReply", () => {
  it("a short answer is said whole, and nothing more", () => {
    const reply = new SpokenReply();
    expect(reply.push(["Canberra. It was built as a compromise. "])).toEqual([
      "Canberra.",
      "It was built as a compromise.",
    ]);
    expect(reply.end()).toEqual([]);
  });

  it("a reply written for reading is said up to its first sentences, then says the rest is in the chat", () => {
    const reply = new SpokenReply();
    const said = [
      ...reply.push([
        "Here is how to make carbonara at home with a few simple ingredients. ",
      ]),
      ...reply.push([
        "Here is how to make carbonara at home with a few simple ingredients. You need spaghetti, eggs, pecorino, guanciale and black pepper.\n- Boil the pasta in salted water.\n- Fry the guanciale until crisp.\n- Whisk the eggs with the cheese.\n",
      ]),
      ...reply.end(),
    ];
    expect(said.at(-1)).toBe(REST_IN_CHAT);
    expect(said.join(" ")).not.toContain("Whisk");
    expect(said.join(" ").split(" ").length).toBeLessThan(50);
  });

  it("each piece gets its own budget: the line before a tool call and the outcome after it are both said", () => {
    const reply = new SpokenReply();
    const long = Array.from(
      { length: 8 },
      (_, i) => `Point number ${i} is here and it matters.`
    ).join(" ");
    const said = [
      ...reply.push([`${long} Let me look in your Downloads.`]),
      ...reply.push([
        `${long} Let me look in your Downloads.`,
        "You have three PDFs there.",
      ]),
      ...reply.end(),
    ];
    expect(said).toContain("You have three PDFs there.");
    expect(said.at(-1)).toBe(REST_IN_CHAT);
  });

  it("a question card ends what was being said, within the budget", () => {
    const reply = new SpokenReply();
    expect(reply.push(["I can do that"])).toEqual([]);
    expect(reply.pause()).toEqual(["I can do that"]);
    expect(reply.end()).toEqual([]);
  });
});
