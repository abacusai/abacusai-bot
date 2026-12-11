import { describe, expect, it, vi } from "vitest";

import {
  lineMisplaced,
  awayDividerAt,
  forgetLeft,
  markOf,
  noteLeft,
  peekLeft,
  sentSince,
} from "./away";

const u = (id: string) => ({ id, role: "user" });
const a = (id: string) => ({ id, role: "assistant" });

describe("the New line: what arrived after the user left the chat", () => {
  it("goes before the first message that came after they left", () => {
    expect(awayDividerAt([u("1"), a("2"), a("3"), a("4")], "2")).toBe("3");
  });

  it("marks a reply that came after they sent and switched away", () => {
    expect(awayDividerAt([u("1"), a("2")], "1")).toBe("2");
  });

  it("is not drawn when nothing came while they were away", () => {
    expect(awayDividerAt([u("1"), a("2")], "2")).toBeNull();
  });

  it("is not drawn when they never left (no mark)", () => {
    expect(awayDividerAt([u("1"), a("2")], null)).toBeNull();
  });

  it("marks a send of the user's that went out while they were away", () => {
    expect(awayDividerAt([a("1"), u("2"), a("3")], "1")).toBe("2");
  });

  it("is not drawn when the mark is no longer loaded", () => {
    expect(awayDividerAt([a("5"), a("6")], "1")).toBeNull();
  });
});

describe("the mark", () => {
  it("is read by the visit that comes back, then forgotten", () => {
    noteLeft("t1", "m9");
    expect(peekLeft("t1")).toBe("m9");
    forgetLeft("t1");
    expect(peekLeft("t1")).toBeNull();
  });

  it("keeps the latest leave, and nothing for an empty chat", () => {
    noteLeft("t2", "m1");
    noteLeft("t2", "m4");
    noteLeft("t3", null);
    expect(peekLeft("t2")).toBe("m4");
    expect(peekLeft("t3")).toBeNull();
  });
});

describe("the mark across a quit", () => {
  it("is still there when the app opens again", async () => {
    noteLeft("t4", "m7");
    vi.resetModules();
    const reopened = await import("./away");
    expect(reopened.peekLeft("t4")).toBe("m7");
    reopened.forgetLeft("t4");
  });

  it("draws a line after reopening only when something came after it", async () => {
    noteLeft("t5", "m2");
    vi.resetModules();
    const { awayDividerAt: at, peekLeft: peek } = await import("./away");
    expect(at([u("m1"), a("m2")], peek("t5"))).toBeNull();
    expect(at([u("m1"), a("m2"), a("m3")], peek("t5"))).toBe("m3");
  });

  it("is forgotten for good once read", async () => {
    noteLeft("t6", "m1");
    forgetLeft("t6");
    vi.resetModules();
    expect((await import("./away")).peekLeft("t6")).toBeNull();
  });

  it("is kept in memory when storage refuses", async () => {
    const set = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    try {
      expect(() => noteLeft("t7", "m1")).not.toThrow();
      expect(peekLeft("t7")).toBe("m1");
    } finally {
      set.mockRestore();
    }
  });
});

describe("the New line goes when the user sends, and only then", () => {
  const settled = [u("m1"), a("m2"), a("m3")];

  it("stays while only replies come after the visit settled", () => {
    expect(sentSince([...settled, a("m4")], "m3")).toBe(false);
  });

  it("goes once the user sends", () => {
    expect(sentSince([...settled, u("m4")], "m3")).toBe(true);
  });

  it("stays when older messages are loaded above, the user's among them", () => {
    // Scrolling up on return: rows come in at the top.
    expect(sentSince([u("o1"), a("o2"), ...settled], "m3")).toBe(false);
  });

  it("stays when the oldest are trimmed off the top", () => {
    // A chat at the cap: retain() drops rows from the top as new ones come.
    expect(sentSince([a("m3"), a("m4")], "m3")).toBe(false);
    expect(sentSince([a("m3"), u("m4")], "m3")).toBe(true);
  });

  it("counts no send before the visit settles", () => {
    expect(sentSince(settled, null)).toBe(false);
  });
});

describe("a mark taken while a reply is being written", () => {
  const writing = (id: string, text: string) => ({
    id,
    role: "assistant",
    parts: [{ type: "text", content: text }],
  });

  it("is the last message alone when nothing is being written", () => {
    expect(markOf([u("1"), a("2")], false)).toBe("2");
  });

  it("puts the line above the reply when it grew after the user left", () => {
    const mark = markOf([u("1"), writing("2", "1 2 3")], true);
    expect(awayDividerAt([u("1"), writing("2", "1 2 3 4 5 to 80")], mark)).toBe(
      "2"
    );
  });

  it("draws no line when the reply did not grow and nothing came after", () => {
    const mark = markOf([u("1"), writing("2", "1 2 3")], true);
    expect(awayDividerAt([u("1"), writing("2", "1 2 3")], mark)).toBeNull();
  });

  it("goes after the reply for what came after it, when the reply is unchanged", () => {
    const mark = markOf([u("1"), writing("2", "done")], true);
    expect(awayDividerAt([u("1"), writing("2", "done"), a("3")], mark)).toBe(
      "3"
    );
  });

  it("marks a first reply being written, with nothing before it", () => {
    expect(markOf([writing("1", "Hel")], true)).not.toBeNull();
  });

  it("is the user's own message, even while a reply is due", () => {
    expect(markOf([a("1"), u("2")], true)).toBe("2");
  });
});

describe("where the New line is held as the view settles", () => {
  it("a line pushed above the top is brought back, whenever that happens", () => {
    expect(lineMisplaced(-153, 40, false)).toBe(true);
    expect(lineMisplaced(-1, 40, true)).toBe(true);
  });
  it("a line in view that was never moved stays where it is", () => {
    expect(lineMisplaced(0, 40, false)).toBe(false);
    expect(lineMisplaced(300, 40, false)).toBe(false);
  });
  it("once brought to the top it is held there, within a small drift", () => {
    expect(lineMisplaced(52, 40, true)).toBe(false);
    expect(lineMisplaced(120, 40, true)).toBe(true);
  });
});
