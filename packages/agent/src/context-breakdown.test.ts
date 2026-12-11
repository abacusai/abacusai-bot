import { describe, expect, it } from "vitest";

import { canShorten } from "./context-breakdown.js";

type Entries = Parameters<typeof canShorten>[0];

let n = 0;
const say = (role: "user" | "assistant", chars: number) => ({
  type: "message",
  id: `e${++n}`,
  parentId: null,
  timestamp: "",
  message:
    role === "user"
      ? { role, content: "x".repeat(chars), timestamp: 0 }
      : {
          role,
          content: [{ type: "text", text: "x".repeat(chars) }],
          timestamp: 0,
        },
});

const KEEP = 20_000;

describe("canShorten", () => {
  it("a short chat has nothing older than what is kept", () => {
    const entries = [say("user", 400), say("assistant", 400)] as Entries;
    expect(canShorten(entries, KEEP)).toBe(false);
  });

  it("a chat whose older part lies beyond the kept tokens can be shortened", () => {
    const entries = [
      say("user", 200_000),
      say("assistant", 400),
      say("user", 100_000),
      say("assistant", 400),
    ] as Entries;
    expect(canShorten(entries, KEEP)).toBe(true);
  });

  it("one big first message is kept whole: nothing older", () => {
    const entries = [say("user", 300_000), say("assistant", 40)] as Entries;
    expect(canShorten(entries, KEEP)).toBe(false);
  });

  it("just summarised: nothing older", () => {
    const entries = [
      say("user", 200_000),
      say("assistant", 400),
      {
        type: "compaction",
        id: "c1",
        parentId: null,
        timestamp: "",
        summary: "s",
        firstKeptEntryId: "e1",
        tokensBefore: 1,
      },
    ] as Entries;
    expect(canShorten(entries, KEEP)).toBe(false);
  });
});
