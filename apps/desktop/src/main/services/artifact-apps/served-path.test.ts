/**
 * An address this app served names a file in its folder: a path naming a
 * drive, a share, a backslash or `..` is refused before any file is asked.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => os.tmpdir(), on: () => undefined },
}));

const { servePreview } = await import("../agent-tools/served-previews");
const { stopAllServed } = await import("../agent-tools/static-server");
const { appStatus, servedPathOf } = await import("./artifact-apps");

let home: string;
const savedHome = process.env.ABACUSAI_BOT_HOME;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "served-path-"));
  process.env.ABACUSAI_BOT_HOME = home;
});
afterEach(() => {
  vi.restoreAllMocks();
  stopAllServed();
  if (savedHome == null) delete process.env.ABACUSAI_BOT_HOME;
  else process.env.ABACUSAI_BOT_HOME = savedHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("an address this app served that names a path out of its folder", () => {
  it("is refused before any file is asked about, and stays refused", async () => {
    const site = path.join(home, "site");
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "index.html"), "<title>x</title>");
    const { url } = await servePreview(site);
    expect(servedPathOf(`${url}/index.html`)).toMatchObject({
      full: path.join(site, "index.html"),
    });
    const stat = vi.spyOn(fs.promises, "stat");
    for (const escape of [
      "/..%2F..%2Fsecret.html",
      "/%5C%5Cserver%5Cshare%5Cpage.html",
      "/C:%5Cpage.html",
      "/c:/page.html",
      "/a%00.html",
    ]) {
      expect(servedPathOf(`${url}${escape}`)).toBeNull();
      const status = await appStatus(`${url}${escape}`);
      expect(status.installable).toBe(false);
    }
    expect(stat).not.toHaveBeenCalled();
  });
});
