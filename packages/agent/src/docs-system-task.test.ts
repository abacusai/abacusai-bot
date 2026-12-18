import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  chatOf,
  docsSystemResultText,
  htmlOf,
  markPassed,
  pathForChat,
  printFailure,
  refusedAsPassed,
  resetPassedForTesting,
  visibleWords,
} from "./docs-system-task.js";

// Round 4 (bot u01): text printed over the cards. A last print that still
// draws text over text hands over no file, and says why, rather than a broken
// file the user would send on.
describe("a document whose last print failed", () => {
  it("hands over nothing, and tells the bot why", () => {
    const made = {
      pdfPath: null,
      pptxPath: null,
      docxPath: null,
      pages: 7,
      sums: { total: null, marks: null },
      sendBack: [],
      dropped: [],
      failed: ['Slide 2: "Two weeks, every bin" is drawn over a chart.'],
    };
    expect(printFailure(made)).toMatch(
      /^The print failed, so no file was made: Slide 2: "Two weeks, every bin" is drawn over a chart\..*Tell the user/
    );
    expect(printFailure({ ...made, pdfPath: "/w/a.pdf", failed: [] })).toBe(
      null
    );
  });
});

describe("visibleWords", () => {
  it("counts a probe page as a few words, not a document", () => {
    const probe =
      '<!doctype html><html><head><title>Test</title><link rel="stylesheet" href="system.css"><style>p{color:red}</style></head>' +
      '<body class="doc"><p class="kicker">Kicker</p><h1>Title</h1><p>Hello</p></body></html>';
    expect(visibleWords(probe)).toBe(3);
    const guide = `<body class="doc"><h1>How to make Dariacore</h1><ol class="steps">${"<li>Chop the sample into short slices and pitch them up.</li>".repeat(5)}</ol></body>`;
    expect(visibleWords(guide)).toBeGreaterThan(25);
  });

  it("counts Chinese by word, not by space", () => {
    const notice =
      "<body><h1>停水通知</h1><p>因管道维修，本小区将于明天上午八点至下午五点停止供水。请各位居民提前做好储水准备，给您带来的不便，敬请谅解。</p></body>";
    expect(visibleWords(notice)).toBeGreaterThan(25);
  });
});

describe("htmlOf", () => {
  const page = "<!doctype html><html><body><h1>Guide</h1></body></html>";
  it("unwraps a fenced page, with or without prose around it", () => {
    expect(htmlOf("```html\n" + page + "\n```")).toBe(page + "\n");
    expect(htmlOf("Here it is:\n```html\n" + page + "\n```\nDone.")).toBe(
      page + "\n"
    );
  });
  it("keeps a page that shows an HTML example in a fence", () => {
    const withExample =
      "<html><body><p>Write this:</p><pre>```html\n<b>bold</b>\n```</pre></body></html>";
    expect(htmlOf(withExample)).toBe(withExample);
  });
});

describe("pathForChat", () => {
  it("never prints over another chat's file unless the user names it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "chat-"));
    const pdf = path.join(dir, "guide.pdf");
    await mkdir(path.join(dir, "guide-source"));
    await writeFile(path.join(dir, "guide-source", "guide.html"), "<p>a</p>");
    await writeFile(path.join(dir, "guide-source", "guide.chat.txt"), "A");
    await writeFile(pdf, "%PDF");

    expect(await pathForChat(pdf, "A", "")).toBe(pdf);
    expect(await pathForChat(pdf, "B", "")).toBe(path.join(dir, "guide-2.pdf"));
    expect(await pathForChat(pdf, "B", "change guide.pdf")).toBe(pdf);

    // Made before chats were recorded: no chat's, so not this one's either.
    await rm(path.join(dir, "guide-source", "guide.chat.txt"));
    expect(await chatOf(pdf)).toBe("");
    expect(await pathForChat(pdf, "A", "")).toBe(path.join(dir, "guide-2.pdf"));
  });
});

// A Word note lost ten sections to the number check, and the reply named
// three small defects: told to sum it up in one line, the bot never listed them.
describe("parts the number check left out", () => {
  const dropped = [
    'a sentence: "Processo SEI nº 31200.004512/2024.17." (under "Identificação", number 31200.004512)',
    '"O que foi encontrado. Os percentuais de tributos (9,512%…" (under "1. Base de cálculo", number 9,512)',
    '"O que foi encontrado. A mediana dos três menores preços…" (under "6. Preços unitários", number 41,15)',
  ];
  const result = (factsClipped?: boolean) =>
    docsSystemResultText(
      {
        text: "",
        turns: 3,
        stoppedBy: "completed",
        edited: false,
        prints: 2,
        made: {
          pdfPath: null,
          pptxPath: null,
          docxPath: "/w/nota.docx",
          pages: 0,
          sums: { total: null, marks: null },
          sendBack: [],
          dropped,
        },
        ...(factsClipped != null ? { factsClipped } : {}),
      },
      "doc"
    );

  it("are each named, with their section, and the bot must list every one", () => {
    const text = result();
    for (const [i, d] of dropped.entries())
      expect(text).toContain(`${i + 1}. ${d}`);
    expect(text).toContain("(3 parts)");
    expect(text).toMatch(/name every one, with its section, not a summary/);
    expect(text).not.toMatch(/in one line/);
    expect(text).not.toMatch(/too long to check in full/);
  });

  it("say when part of what was read could not be checked", () => {
    expect(result(true)).toMatch(
      /too long to check in full, so a figure from the user's own files may be among them/
    );
  });
});

it("gives the replying model the actual sheet and separates omissions from printed amounts", () => {
  const text = docsSystemResultText(
    {
      text: "A4 portrait",
      turns: 1,
      stoppedBy: "completed",
      edited: false,
      prints: 1,
      made: {
        paper: "US Letter",
        pdfPath: "/w/menu.pdf",
        pptxPath: null,
        docxPath: null,
        pages: 1,
        sums: { total: null, marks: null },
        sendBack: [],
        dropped: ["a price from Coffee"],
      },
    },
    "doc"
  );
  expect(text).toContain("Actual printed paper: US Letter");
  expect(text).not.toContain("A4");
  expect(text).toContain("Never quote figures from omissions");
  expect(text).not.toContain("passed the app");
});

it("only accepts a sheet the user actually requested", async () => {
  const { requestedPaper } = await import("./document-tool.js");
  expect(
    requestedPaper("A4", ["Make a café menu", "@/files/A4.pdf"])
  ).toBeNull();
  expect(requestedPaper("A4", ["A4", "Actually use US Letter"])).toBeNull();
  expect(requestedPaper("Letter", ["Write a letter."])).toBeNull();
  expect(requestedPaper("Letter", ["En tamaño carta"])).toBe("Letter");
  expect(requestedPaper("A4", ["Use A4 portrait"])).toBe("A4");
});

// KB-087: the bot read its own passed PDF, found a cut question and wrong
// numbering, and its fix was refused as a re-polish.
describe("a document call after one passed in this turn", () => {
  const turn = "Make a quiz";
  const passed = (reads: string[][] = []) => {
    resetPassedForTesting();
    markPassed(turn, "doc", { files: ["/W/Quiz.pdf"], reads });
  };

  it("is refused as a polish when the bot did not read the file back", () => {
    passed();
    expect(refusedAsPassed(turn, "doc", undefined)).toBe(true);
    // A read of another file is not a read-back.
    expect(refusedAsPassed(turn, "doc", [["/w/notes.txt"]])).toBe(true);
  });

  it("is let through once to fix what a read-back found", () => {
    passed();
    expect(refusedAsPassed(turn, "doc", [["text", "/w/quiz.pdf"]])).toBe(false);
    // The fix passed too: a second read-back earns no second fix.
    markPassed(turn, "doc", {
      files: ["/W/Quiz.pdf"],
      reads: [["/w/quiz.pdf"]],
    });
    expect(
      refusedAsPassed(turn, "doc", [["/w/quiz.pdf"], ["/w/quiz.pdf"]])
    ).toBe(true);
  });

  it("matches a read by a path relative to the workspace", () => {
    passed();
    expect(refusedAsPassed(turn, "doc", [["./quiz.pdf"]])).toBe(false);
  });

  it("counts only reads made after the pass", () => {
    // The turn read an earlier print of the same file before this one passed.
    passed([["/w/quiz.pdf"]]);
    expect(refusedAsPassed(turn, "doc", [["/w/quiz.pdf"]])).toBe(true);
    expect(
      refusedAsPassed(turn, "doc", [["/w/quiz.pdf"], ["/w/quiz.pdf"]])
    ).toBe(false);
  });

  it("stays refused for a deck, and opens again on the user's next message", () => {
    resetPassedForTesting();
    markPassed(turn, "deck");
    expect(refusedAsPassed(turn, "deck", [["/w/deck.pdf"]])).toBe(true);
    passed();
    expect(refusedAsPassed("Make it longer", "doc", undefined)).toBe(false);
  });
});
