import { describe, expect, it } from "vitest";

import {
  factsForChecks,
  factsHistory,
  READ_MARK,
  requestSources,
} from "./request-facts.js";

const user = (text: string) => ({
  role: "user",
  content: [{ type: "text", text }],
});
const said = (text: string) => ({
  role: "assistant",
  content: [{ type: "text", text }],
});
const read = (text: string) => ({
  role: "toolResult",
  toolName: "read",
  content: [{ type: "text", text }],
});
let nextId = 0;
/** A tool call and its result, as the session holds them. */
const tool = (
  toolName: string,
  args: Record<string, unknown>,
  text: string
): unknown[] => {
  const id = `call-${++nextId}`;
  return [
    {
      role: "assistant",
      content: [{ type: "toolCall", id, name: toolName, arguments: args }],
    },
    {
      role: "toolResult",
      toolCallId: id,
      toolName,
      content: [{ type: "text", text }],
    },
  ];
};
/** A search result of the given size, with figures of its own. */
const output = (n: number, size = 25_000): unknown[] =>
  tool(
    "search",
    { query: `sheet-${n}` },
    `row ${n}: 9${n}.111,${n} | `.repeat(size / 20).slice(0, size)
  );

/** A file read as the tools return one: about 30k characters inline. */
const page = (text: string): string =>
  `${text} ${"Considerando o pedido de reequilíbrio e a instrução do processo. ".repeat(470)}`;

const ATTACHED = "/home/u/Downloads/Manifestacao_88.pdf";
const MANIFESTACAO =
  "Contrato nº 012/2024/SEAD/DAF. Processo SEI nº 31200.004512/2024.17. " +
  "Manifestação nº 88 (SEI nº 30112233). Lei nº 8.666/1993, art. 65.";
/** A long multi-file turn: the user's file first, then 30 large search results. */
const longTurn = (): unknown[] => [
  user(`Check this rebalancing claim.\n\n@${ATTACHED}`),
  ...tool("pdf", { action: "read", path: ATTACHED }, page(MANIFESTACAO)),
  ...Array.from({ length: 30 }, (_, n) => output(n)).flat(),
  said("Found 13 discrepancies."),
  user("Make a Word note with every doubt, most urgent first."),
];

// Live (chat u05): the chat bot worked out "+5.6%" itself (it is +8.4%), wrote
// it into its brief to document, and the number check trusted the brief.
// Numbers are checked against what the user gave and what the bot read, never
// against the bot's own words.
describe("what a document's numbers are checked against", () => {
  it("is the user's words and what the bot read, not what the bot wrote", () => {
    const facts = factsForChecks({
      sources: requestSources([
        user("Q3 revenue £186,400, Q2 £171,900. Make it Word and PDF."),
        said("Revenue rose +5.6% on Q2, I will put that in the table."),
        read("Footfall report: 6% down in July."),
      ]),
      files: [],
      brief: "Rows: Total revenue £186,400 / £171,900 / +5.6%",
      original: null,
    });
    expect(facts).toContain("186,400");
    expect(facts).toContain("171,900");
    expect(facts).toContain("6% down in July");
    expect(facts).not.toContain("5.6");
  });
});

// A long multi-file turn: the user's own file was read first, then dozens of
// large outputs. Filled newest first, the cap pushed the file out and every
// paragraph citing its contract and process numbers was dropped as made up.
describe("the user's own files in a long turn", () => {
  it("keeps the read of an attached file however much was read after it", () => {
    const sources = requestSources(longTurn());
    expect(sources.read).toContain(page(MANIFESTACAO));
    const facts = factsForChecks({
      sources,
      files: [],
      brief: "Nota técnica",
      original: null,
    });
    expect(facts.split(READ_MARK)[1]).toContain("31200.004512/2024.17");
  });

  it("still bounds the other reads, newest first, and says some did not fit", () => {
    const sources = requestSources(longTurn());
    const outputs = sources.read.filter((t) => t.startsWith("row "));
    expect(outputs.length).toBeLessThan(30);
    expect(outputs.length).toBeGreaterThan(10);
    expect(outputs.at(-1)).toMatch(/^row 29:/);
    expect(sources.read.some((t) => t.startsWith("row 0:"))).toBe(false);
    expect(sources.clipped).toBe(true);
    expect(requestSources([user("hi"), read("short")]).clipped).toBeUndefined();
  });

  it("keeps the saved rest of a long read of the user's file", () => {
    const spill = "/home/u/.abacusai-bot/spill/1/out-1.txt";
    const sources = requestSources([
      user(`Check this.\n\n@${ATTACHED}`),
      ...tool(
        "pdf",
        { action: "read", path: ATTACHED },
        `Page 1 … [9000 chars omitted. Full output saved to ${spill} (40 lines). Read the omitted middle with read_output id "out-1" plus an offset/grep.] …`
      ),
      ...Array.from({ length: 20 }, (_, n) => output(n)).flat(),
      ...tool(
        "read",
        { path: spill, offset: 18 },
        page("Valor R$ 58.410.207,19")
      ),
      ...tool("read_output", { id: "out-1" }, page("Item 3.1 do 2º Termo")),
      ...Array.from({ length: 20 }, (_, n) => output(n + 20)).flat(),
      user("Now the Word note."),
    ]);
    expect(sources.read).toContain(page("Valor R$ 58.410.207,19"));
    expect(sources.read).toContain(page("Item 3.1 do 2º Termo"));
    expect(sources.attachedRead).toContain(page("Item 3.1 do 2º Termo"));
  });

  it("keeps this turn's file reads ahead of its other output", () => {
    const sources = requestSources([
      user("Summarise the tender folder into a Word note."),
      ...tool("read", { path: "/home/u/tender/prices.md" }, page("Unit 41,15")),
      ...Array.from({ length: 30 }, (_, n) => output(n)).flat(),
    ]);
    expect(sources.read).toContain(page("Unit 41,15"));
  });

  it("matches a Windows path however its slashes and case were written", () => {
    const sources = requestSources([
      user("Read this\n\n@/home/u/Docs/Nota.PDF"),
      ...tool(
        "pdf",
        { path: "\\home\\u\\docs\\nota.pdf" },
        page("SEI 40556677")
      ),
      ...Array.from({ length: 30 }, (_, n) => output(n)).flat(),
      user("Word note please"),
    ]);
    expect(sources.read).toContain(page("SEI 40556677"));
  });
});

// The chat was summarized twice before the note was asked for: the messages
// in view no longer held the attachment or its read, so the brief no longer
// counted and the file's figures were all "not in the request".
describe("what a summary took out of view", () => {
  const early = [
    user(`Check this claim.\n\n@${ATTACHED}`),
    ...tool("pdf", { action: "read", path: ATTACHED }, MANIFESTACAO),
  ];
  const later = [
    said("Done, 13 discrepancies."),
    user("Make a Word note with every doubt, most urgent first."),
  ];
  const entries = [...early, ...later].map((message, i) => ({
    type: "message",
    id: `e${i}`,
    message,
  }));
  const compaction = {
    type: "compaction",
    id: "c1",
    summary: "The user asked for a review of the claim.",
    firstKeptEntryId: `e${early.length}`,
  };
  const session = {
    messages: [
      { role: "compactionSummary", summary: compaction.summary },
      ...later,
    ],
    sessionManager: {
      getBranch: () =>
        [
          ...entries.slice(0, early.length),
          compaction,
          ...entries.slice(early.length),
        ] as never,
    },
  };

  it("is still checked against", () => {
    const sources = requestSources(factsHistory(session));
    expect(sources.read).toContain(MANIFESTACAO);
    expect(sources.attachedRead).toContain(MANIFESTACAO);
    expect(sources.user[0]).toContain(ATTACHED);
    // A PDF the user attached reaches the page through the brief: it counts.
    const facts = factsForChecks({
      sources,
      files: [],
      brief: "Contrato nº 012/2024; Desjejum 4,80 → 6,1284",
      original: null,
    });
    expect(facts.split(READ_MARK)[0]).toContain("6,1284");
  });

  it("changes nothing for a chat that was never summarized", () => {
    const messages = [...early, ...later];
    expect(
      factsHistory({
        messages,
        sessionManager: { getBranch: () => entries as never },
      })
    ).toBe(messages);
    expect(factsHistory(undefined)).toEqual([]);
  });
});

describe("earlier generated document files", () => {
  it("excludes source reads, shell output and their saved continuations", () => {
    const sources = requestSources([
      user("Otro menú de café sin precios"),
      ...tool(
        "read",
        { path: "/work/menu-source/menu.brief.txt" },
        'Café ₹77. Full output saved to /spill/out-7.txt (40 lines). read_output id "out-7"'
      ),
      ...tool("read_output", { id: "out-7" }, "Tea ₹89"),
      ...tool("read", { path: "/spill/out-7.txt" }, "Tea ₹89"),
      ...tool(
        "bash",
        { command: "cat C:\\Work\\Menu-SOURCE\\menu.html" },
        "Tea ₹93"
      ),
      ...tool("read", { path: "old.BRIEF.txt" }, "Tea ₹86"),
      ...tool("read", { path: "/data/catalog.csv" }, "Tea ₹42"),
    ]);
    expect(sources.read).toEqual(["Tea ₹42"]);
  });
  it("keeps a generated file explicitly supplied by the user", () => {
    const path = "/work/menu-source/menu.brief.txt";
    const sources = requestSources([
      user("Tea ₹42\n@" + path),
      ...tool("read", { path }, "Coffee ₹77"),
    ]);
    expect(sources.read).toEqual(["Coffee ₹77"]);
    expect(sources.user[0]).toContain("₹42");
  });
});

it("keeps prices from a generated script, edited page and their spills out of attachment evidence", () => {
  const prices = "₹120 ₹80 ₹150 ₹130 ₹220 ₹160";
  const sources = requestSources([
    user("Repeat the menu without prices\n@/data/catalog.csv"),
    ...tool("write", { path: "/work/change.py", content: prices }, "ok"),
    ...tool("read", { path: "/work/change.py" }, prices),
    ...tool(
      "bash",
      { command: "python change.py" },
      prices + ' read_output id "out-77"'
    ),
    ...tool("read_output", { id: "out-77" }, prices),
    ...tool("read", { path: "menu.print.html" }, prices),
    ...tool("read", { path: "menu.html.printed" }, prices),
    ...tool("read", { path: "menu.facts.txt" }, prices),
    ...tool("edit", { path: "/work/copy.csv" }, "ok"),
    ...tool("read", { path: "/work/copy.csv" }, prices),
    ...tool("read", { path: "/data/catalog.csv" }, "Tea ₹42"),
    ...tool("read", { path: "/work/unknown.csv" }, "Coffee ₹88"),
  ]);
  expect(sources.read).toEqual(["Tea ₹42", "Coffee ₹88"]);
  expect(sources.attachedRead).toEqual(["Tea ₹42"]);
});
