import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { UIMessage } from "@abacus-ai/contract/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { chatMadeFile } from "./chat-made";

let dir: string;
let chat: string;
let desktop: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chat-made-")));
  chat = path.join(dir, "chat");
  desktop = path.join(dir, "Desktop");
  fs.mkdirSync(chat);
  fs.mkdirSync(desktop);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A chat whose file tools wrote these paths. */
const wrote = (...calls: [tool: string, file: string][]): UIMessage[] => [
  {
    id: "m1",
    role: "assistant",
    parts: calls.map(([name, file], index) => ({
      type: "tool-call",
      id: `c${index}`,
      name,
      arguments: JSON.stringify({ path: file }),
    })),
  } as unknown as UIMessage,
];

/** Birth times on this system, or none (then only a copy can count). */
const keepsBirth = (): boolean => {
  const probe = path.join(dir, "probe");
  fs.writeFileSync(probe, "x");
  return fs.statSync(probe).birthtimeMs > 0;
};

describe("chatMadeFile", () => {
  it("is the chat's: a page it wrote as a new file on the Desktop", async () => {
    if (!keepsBirth()) return;
    const began = Date.now();
    const page = path.join(desktop, "tip-calculator.html");
    fs.writeFileSync(page, "<h1>Tips</h1>");
    expect(await chatMadeFile(wrote(["write", page]), chat, began, page)).toBe(
      true
    );
  });

  it("is the chat's: a copy (by shell) of a page it made in its folder", async () => {
    if (!keepsBirth()) return;
    const began = Date.now();
    const made = path.join(chat, "game.html");
    fs.writeFileSync(made, "<canvas></canvas><script>/* game */</script>");
    const copy = path.join(desktop, "game.html");
    fs.copyFileSync(made, copy);
    // The shell's copy is no write the chat's messages show.
    expect(await chatMadeFile(wrote(["write", made]), chat, began, copy)).toBe(
      true
    );
  });

  it("is not: a project file born in a long chat, first touched by an edit", async () => {
    if (!keepsBirth()) return;
    // The chat began long ago; the user made the page since; the chat edits it.
    const began = Date.now() - 30 * 86_400_000;
    const page = path.join(desktop, "index.html");
    fs.writeFileSync(page, "<h1>Mine</h1>");
    expect(
      await chatMadeFile(
        wrote(["edit", page], ["write", page]),
        chat,
        began,
        page
      )
    ).toBe(false);
  });

  it("is not: a copy of the user's page the chat made before the page was born", async () => {
    if (!keepsBirth()) return;
    const page = path.join(desktop, "admin.html");
    fs.writeFileSync(page, "<h1>Admin</h1>");
    const backup = path.join(chat, "admin.html");
    fs.copyFileSync(page, backup);
    const began = Date.now() + 5000;
    expect(
      await chatMadeFile(wrote(["write", backup]), chat, began, page)
    ).toBe(false);
  });

  it("is not: the index.html of the user's project it edited", async () => {
    const project = path.join(desktop, "shop");
    fs.mkdirSync(project);
    const page = path.join(project, "index.html");
    fs.writeFileSync(page, "<h1>Shop</h1>");
    // The chat began after the project was there.
    const began = Date.now() + 5000;
    fs.writeFileSync(page, "<h1>Shop, edited</h1>");
    expect(await chatMadeFile(wrote(["edit", page]), chat, began, page)).toBe(
      false
    );
  });

  it("is not: a page of the user's it only showed", async () => {
    const began = Date.now();
    const page = path.join(desktop, "admin.html");
    fs.writeFileSync(page, "<h1>Admin</h1>");
    expect(await chatMadeFile(wrote(), chat, began, page)).toBe(false);
  });

  it("is not: a copy of a file it wrote outside its own folder", async () => {
    const began = Date.now();
    const theirs = path.join(desktop, "a.html");
    fs.writeFileSync(theirs, "<p>same</p>");
    const page = path.join(dir, "b.html");
    fs.writeFileSync(page, "<p>same</p>");
    expect(
      await chatMadeFile(wrote(["edit", theirs]), chat, began + 5000, page)
    ).toBe(false);
  });
});
