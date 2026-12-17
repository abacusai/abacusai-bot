import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { expect, it, vi } from "vitest";

import { artifactPreview } from "./artifact-preview";

it("keeps a live unregistered server and hides its URL after it stops", async () => {
  const server = net.createServer((socket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = "http://127.0.0.1:" + (server.address() as net.AddressInfo).port;
  try {
    expect(await artifactPreview(url, new Map())).toBeUndefined();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  expect(await artifactPreview(url, new Map())).toBeNull();
});

it("matches only the served directory's own index or sole page and preserves unknowns", async () => {
  const dir = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "preview-link-"))
  );
  const root = path.join(dir, "site");
  const lookup = (suffix = "") =>
    artifactPreview(
      "http://localhost:34901/" + suffix,
      new Map([[34901, root]])
    );
  try {
    await fs.mkdir(root);
    await fs.writeFile(path.join(root, "one.html"), "one");
    await fs.writeFile(path.join(root, "two.html"), "two");
    expect(await lookup()).toBeUndefined();
    const index = path.join(root, "index.html");
    await fs.writeFile(index, "index");
    expect(await lookup()).toBe(index);
    expect(await lookup("missing.html")).toBeNull();
    expect(await lookup("..%2Findex.html")).toBeUndefined();
    await fs.symlink(dir, path.join(root, "outside"), "junction");
    expect(await lookup("outside")).toBeUndefined();
    vi.spyOn(fs, "realpath").mockRejectedValueOnce(
      Object.assign(new Error(), { code: "EACCES" })
    );
    expect(await lookup()).toBeUndefined();
  } finally {
    vi.restoreAllMocks();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
