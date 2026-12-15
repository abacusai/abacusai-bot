/**
 * A page served here whose file was deleted since: its address has nothing to
 * open or draw, so the Artifacts page leaves its card out. Another program's
 * server (a dev server) is not ours to judge.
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
const { appStatus } = await import("./artifact-apps");

let home: string;
const savedHome = process.env.ABACUSAI_BOT_HOME;
beforeEach(() => {
  home = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "status-gone-"))
  );
  process.env.ABACUSAI_BOT_HOME = home;
});
afterEach(() => {
  stopAllServed();
  if (savedHome == null) delete process.env.ABACUSAI_BOT_HOME;
  else process.env.ABACUSAI_BOT_HOME = savedHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe("a served page's status", () => {
  it("is gone once its page file is deleted, and names the page while it is there", async () => {
    const site = path.join(home, "site");
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, "dice.html"), "<title>Dice</title>");
    const { url } = await servePreview(site);
    const address = `${url}/dice.html`;
    expect(await appStatus(address)).toMatchObject({
      page: path.join(site, "dice.html"),
    });
    expect((await appStatus(address)).gone).toBeUndefined();
    fs.rmSync(path.join(site, "dice.html"));
    expect(await appStatus(address)).toMatchObject({ gone: true });
  });

  it("never calls another program's address gone", async () => {
    expect(
      (await appStatus("http://127.0.0.1:5173/index.html")).gone
    ).toBeUndefined();
  });
});
