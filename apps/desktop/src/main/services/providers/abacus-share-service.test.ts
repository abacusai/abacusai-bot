import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, expect, it } from "vitest";

import { previewPage } from "./abacus-share-service";

// The bytes a live link uploads, page and folded-in script together: keys
// out in every form a page writes them, the page's own code intact.
const marker = (n: number): string => `ZQX${n}${"k7".repeat(9)}`;
let dir = "";
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "share-bytes-"));
  await writeFile(
    path.join(dir, "app.js"),
    [
      `const API_KEY = "${marker(1)}";`,
      `fetch(u, { headers: { Authorization: "Bearer ${"abcdefghijklmnopqrstuv"}" } });`,
      "const password = form.password.value;",
      "localStorage.setItem('todo', JSON.stringify(items));",
    ].join("\n")
  );
  await writeFile(
    path.join(dir, "index.html"),
    `<!doctype html><html><head><script src="app.js"></script></head><body>
<pre>OPENAI_API_KEY=${marker(2)}
api_key = ${marker(3)}
token: ${marker(4)}</pre>
<input type="password" name="password">
</body></html>`
  );
});
afterAll(() => rm(dir, { recursive: true, force: true }));

it("uploads a page and its script with every key taken out and its code kept", async () => {
  const preview = await previewPage(path.join(dir, "index.html"));
  if (!preview.ok)
    throw new Error(`refused: ${preview.ok === false ? preview.code : ""}`);
  for (const n of [1, 2, 3, 4])
    expect(preview.document).not.toContain(marker(n));
  expect(preview.document).not.toContain("abcdefghijklmnopqrstuv");
  expect(preview.document).toContain("const password = form.password.value;");
  expect(preview.document).toContain('<input type="password" name="password">');
  expect(preview.forgets).toBe(true);
});
