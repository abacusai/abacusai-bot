import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  briefNumbersNotGiven,
  chatOf,
  htmlOf,
  pathForChat,
  printFailure,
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

// Mac, café poster: the brief gave made-up prices, the page printed none, and
// the reply listed them anyway. The brief goes back twice a turn at most, never in a loop.
describe("a brief with numbers the request does not give", () => {
  it("goes back twice a turn at most, then goes ahead", async () => {
    const asked: unknown[] = [];
    const context = {
      cwd: tmpdir(),
      hostServices: {
        request: async (_: string, payload: unknown) => (
          asked.push(payload),
          ["120"]
        ),
      },
      requestSources: () => ({ user: ["A café poster, six offers"], read: [] }),
    } as unknown as Parameters<typeof briefNumbersNotGiven>[0];
    const o = {
      brief: "Coffee ₹120",
      outputPath: path.join(tmpdir(), "no-such-poster.pdf"),
      kind: "doc" as const,
    };
    expect(await briefNumbersNotGiven(context, o)).toMatch(
      /^Nothing was made yet: .* 120\. .*Call document again/
    );
    expect(await briefNumbersNotGiven(context, o)).toMatch(
      /^Nothing was made yet/
    );
    expect(await briefNumbersNotGiven(context, o)).toBe(null);
    expect(asked).toHaveLength(2);
  });
});
