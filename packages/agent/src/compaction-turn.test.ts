/**
 * A summary in the middle of a long turn must not lose what the turn read:
 * the turn is kept whole when it fits, and when it does not, the summary
 * says which reads are gone so they are read again.
 */
import { fakePi } from "@abacus-ai/test-support/fake-pi";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import { anchoredSummary, droppedReads } from "./compaction-anchor.js";
import pruner, { keepOpenTurn } from "./extensions/compaction-pruner.js";

const entry = (id: string, message: unknown): SessionEntry =>
  ({ type: "message", id, parentId: null, timestamp: "", message }) as never;
const user = (id: string, text: string) =>
  entry(id, { role: "user", content: [{ type: "text", text }] });
const reply = (id: string, text: string) =>
  entry(id, {
    role: "assistant",
    stopReason: "stop",
    content: [{ type: "text", text }],
  });
const call = (id: string, name: string, args: unknown) =>
  entry(id, {
    role: "assistant",
    stopReason: "toolUse",
    content: [{ type: "toolCall", id: `${id}-c`, name, arguments: args }],
  });
const result = (id: string, text: string) =>
  entry(id, {
    role: "toolResult",
    toolName: "read",
    content: [{ type: "text", text }],
  });

/** An answered turn, then a running one that reads `files` of `chars` each. */
function chat(files: number, chars: number): SessionEntry[] {
  const out = [
    user("u1", "Earlier question"),
    call("a1", "bash", { command: "ls" }),
    result("r1", "x".repeat(9_000)),
    reply("f1", "Earlier answer"),
    user("u2", "Read log1 to log9 and tell me the busiest day"),
  ];
  for (let i = 1; i <= files; i++)
    out.push(
      call(
        `c${i}`,
        i % 3 === 0 ? "batch_file_read" : "read",
        i % 3 === 0
          ? { paths: [`log${i}.txt`, `extra${i}.txt`] }
          : { path: `log${i}.txt` }
      ),
      result(`t${i}`, `sales ${i}\n${"y".repeat(chars)}`)
    );
  return out;
}

const messageOf = (e: SessionEntry) => (e as { message: unknown }).message;

/** pi's split: the cut sits on a late read inside the running turn. */
function preparation(entries: SessionEntry[], cutId: string) {
  const cut = entries.findIndex((e) => e.id === cutId);
  const turn = entries.findIndex((e) => e.id === "u2");
  return {
    firstKeptEntryId: cutId,
    messagesToSummarize: entries.slice(0, turn).map(messageOf),
    turnPrefixMessages: entries.slice(turn, cut).map(messageOf),
    isSplitTurn: true,
    settings: { reserveTokens: 40_000 },
  };
}

describe("a summary cut inside the running turn", () => {
  it("keeps the whole turn when it fits in half the room", () => {
    const entries = chat(9, 8_000); // ~18k tokens against 60k of room
    const prep = preparation(entries, "c8");

    expect(keepOpenTurn(prep, entries, 100_000)).toBe(true);
    expect(prep.firstKeptEntryId).toBe("u2");
    expect(prep.isSplitTurn).toBe(false);
    expect(prep.turnPrefixMessages).toEqual([]);
    expect(prep.messagesToSummarize).toHaveLength(4);
    expect(droppedReads(entries, prep.firstKeptEntryId)).toBeNull();
  });

  it("leaves pi's cut when the turn alone is too big, and the summary names every dropped read", () => {
    const entries = chat(9, 30_000); // ~68k tokens: over half of 60k
    const prep = preparation(entries, "c8");

    expect(keepOpenTurn(prep, entries, 100_000)).toBe(false);
    expect(prep.firstKeptEntryId).toBe("c8");

    const stored = anchoredSummary(
      entries,
      "## Goal\n" + "a summary ".repeat(30),
      "c8"
    );
    expect(stored).toContain("No longer in view");
    for (const file of ["log1.txt", "log3.txt", "extra6.txt", "log7.txt"])
      expect(stored).toContain(file);
    // Kept reads are still in view; the answered turn's are not this turn's.
    expect(stored).not.toContain("log8.txt");
    expect(stored).not.toContain("1 other tool result");
  });

  it("names only files read: a file written is on disk, not gone from view", () => {
    const entries = chat(4, 100);
    entries.splice(
      entries.length - 2,
      0,
      call("w1", "write", { path: "report.md" }),
      result("rw", "ok")
    );
    const dropped = droppedReads(entries, "c4");
    expect(dropped?.files).toEqual([
      "log1.txt",
      "log2.txt",
      "log3.txt",
      "extra3.txt",
    ]);
    expect(dropped?.files).not.toContain("report.md");
  });

  it("does nothing when there is no older history to summarize instead", () => {
    const entries = chat(9, 8_000).slice(4);
    const prep = preparation(entries, "c8");

    expect(keepOpenTurn(prep, entries, 100_000)).toBe(false);
  });

  it("leaves a cut between turns alone, and adds no note", () => {
    const entries = chat(2, 100);
    const prep = { ...preparation(entries, "u2"), isSplitTurn: false };

    expect(keepOpenTurn(prep, entries, 100_000)).toBe(false);
    expect(
      anchoredSummary(entries, "## Goal\n" + "a summary ".repeat(30), "u2")
    ).not.toContain("No longer in view");
  });

  it("replaces an earlier summary's note instead of stacking it", () => {
    const entries = chat(9, 30_000);
    const echoed =
      "## Goal\n" +
      "a summary ".repeat(30) +
      "\n\n## No longer in view\nEarlier in this turn you read these: old.txt.";
    const stored = anchoredSummary(entries, echoed, "c8");

    expect(stored.match(/No longer in view/g)).toHaveLength(1);
    expect(stored).not.toContain("old.txt");
  });
});

describe("where the running turn starts", () => {
  it("counts a reply that ended on the suggestions call as finished", () => {
    const entries = chat(9, 30_000);
    // The earlier turn ends on suggest_tasks instead of a plain stop.
    entries[3] = entry("f1", {
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "text", text: "Earlier answer" },
        { type: "toolCall", id: "s", name: "suggest_tasks", arguments: {} },
      ],
    });
    const stored = anchoredSummary(
      entries,
      "## Goal\n" + "a summary ".repeat(30),
      "c8"
    );
    // Its bash call is not this turn's.
    expect(stored).not.toContain("other tool result");
  });

  it("keeps less when the provider counted the chat bigger than our estimate", () => {
    const entries = chat(9, 8_000);
    // The last request cost three times what its text estimates.
    const last = entries.at(-2) as unknown as {
      message: Record<string, unknown>;
    };
    last.message.usage = { input: 3 * 30_000 };
    const prep = preparation(entries, "c8");

    expect(keepOpenTurn(prep, entries, 100_000)).toBe(false);
  });
});

describe("the pruner and the running turn", () => {
  it("keeps the start of a split turn's results, with their length", async () => {
    const entries = chat(9, 30_000);
    const pi = fakePi();
    pruner(pi.api as never);
    const prep = preparation(entries, "c8");
    await pi.fire(
      "session_before_compact",
      { preparation: prep, branchEntries: entries },
      { model: { contextWindow: 100_000 } }
    );
    const results = (
      prep.turnPrefixMessages as { role: string; content: { text: string }[] }[]
    ).filter((m) => m.role === "toolResult");
    expect(results.length).toBeGreaterThan(0);
    for (const result of results) {
      expect(result.content[0]!.text).toMatch(/^sales \d/);
      expect(result.content[0]!.text).toMatch(
        /output, \d+ chars; the other \d+ chars are left out/
      );
      expect(result.content[0]!.text.length).toBeLessThan(2_000);
    }
  });

  it("prunes an answered turn's big result, never the running turn's", async () => {
    const entries = chat(9, 30_000);
    // The running turn starts before pi's turn start (a hidden note began a
    // new pi turn): part of it is in what is summarized.
    const messages = entries.slice(0, 9).map(messageOf);
    const pi = fakePi();
    pruner(pi.api as never);
    const prep = {
      ...preparation(entries, "c8"),
      messagesToSummarize: messages,
    };
    await pi.fire(
      "session_before_compact",
      { preparation: prep, branchEntries: entries },
      { model: { contextWindow: 100_000 } }
    );

    const texts = (
      prep.messagesToSummarize as {
        role: string;
        content: { text: string }[];
      }[]
    )
      .filter((m) => m.role === "toolResult")
      .map((m) => m.content[0]!.text);
    // Never "truncated": a summary read that as files it never saw.
    expect(texts[0]).toMatch(/^\[read output, 9000 chars; left out/);
    expect(texts.slice(1).every((t) => t.startsWith("sales"))).toBe(true);
    expect(texts.slice(1).every((t) => t.length < 2_000)).toBe(true);
    expect(texts.join(" ")).not.toMatch(/truncated|not visible/);
  });
});
