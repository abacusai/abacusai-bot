import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import { packPage, previewPage } from "./abacus-share-service";

// What a live link uploads and an installed app's copy saves, through one
// packer: a page's text keeps the logs' redaction, its code goes as written,
// and a key in any file it carries keeps it private, with where it is.
let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "share-bytes-"));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

const pageWith = async (
  html: string,
  files: Record<string, string> = {}
): Promise<string> => {
  const sub = await mkdtemp(path.join(dir, "p-"));
  for (const [name, text] of Object.entries(files))
    await writeFile(path.join(sub, name), text);
  await writeFile(path.join(sub, "index.html"), html);
  return path.join(sub, "index.html");
};

const working = [
  "const password = form.password.value; check(password);",
  'const errors = { password: "Please enter your password" };',
  'const token = "pending"; if (token === "pending") showSpinner();',
  "fetch(u, { headers: { Authorization: `Bearer ${token}` } });",
  "localStorage.setItem('todo', JSON.stringify(items));",
].join("\n");

it("sends a working page's code as written, and its text by the logs' rule", async () => {
  const file = await pageWith(
    `<!doctype html><script src="app.js"></script><button onclick="const password = form.password.value; check(password)">Go</button><p>Password: required</p><p>Next</p>`,
    { "app.js": working }
  );
  for (const result of [await previewPage(file), await packPage(file)]) {
    if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
    const out = "document" in result ? result.document : result.html;
    expect(out).toContain(working);
    expect(out).toContain(
      'onclick="const password = form.password.value; check(password)"'
    );
    expect(out).toContain("<p>Next</p>");
    expect(out).not.toContain("Password: required");
  }
});

// Review repros: each keeps the page private, on the entry page and in a
// file it loads, and says where.
it.each([
  ['const password="ContestWinner23";'],
  ['login({ password:"MySecret" });'],
  ['fetch("/api?access_token=ContestWinner23");'],
  ["const password = 98765432;"],
  [`const key = "sk-proj-${"a1".repeat(15)}";`],
])("refuses %s, wherever the page carries it", async (code) => {
  const inline = await pageWith(`<p>Hi</p>\n<script>${code}</script>`);
  expect(await previewPage(inline)).toEqual({
    ok: false,
    code: "SENSITIVE",
    where: "index.html, line 2",
  });
  const bundled = await pageWith('<script src="app.js"></script>', {
    "app.js": `// app\n${code}`,
  });
  for (const result of [await previewPage(bundled), await packPage(bundled)])
    expect(result).toEqual({
      ok: false,
      code: "SENSITIVE",
      where: "app.js, line 2",
    });
});

it("reads an SVG before it is encoded, one a stylesheet loads too", async () => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg"><script>const password = 98765432;</script></svg>';
  const file = await pageWith(
    '<link rel="stylesheet" href="site.css"><img src="logo.svg">',
    {
      "site.css": "body{background:url(bg.svg)}",
      "logo.svg": svg,
      "bg.svg": svg,
    }
  );
  const result = await packPage(file);
  expect(result).toMatchObject({ ok: false, code: "SENSITIVE" });
  expect((result as { where?: string }).where).toMatch(/\.svg, line 1$/);
});
