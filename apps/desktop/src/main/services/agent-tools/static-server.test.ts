/**
 * A page the agent wrote is only a deliverable once something serves it.
 *
 * These drive the real server over a real socket rather than stubbing `http`:
 * the failure this exists for was a server that reported itself ready and then
 * answered nothing, which a stub cannot reproduce.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  containedPath,
  listServed,
  serveDirectory,
  stopAllServed,
  stopDirectory,
} from "./static-server";

const roots: string[] = [];

const workspace = async (files: Record<string, string>): Promise<string> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "serve-"));
  roots.push(root);

  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents, "utf8");
  }

  return root;
};

afterEach(async () => {
  stopAllServed();
  for (const root of roots.splice(0))
    await fs.rm(root, { recursive: true, force: true });
});

describe("serving a directory", () => {
  it("answers on the URL it hands back", async () => {
    const root = await workspace({ "index.html": "<h1>Dating App</h1>" });
    const served = await serveDirectory(root);

    const response = await fetch(served.url);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain("Dating App");
  });

  it("serves index.html for the bare URL, so the link opens the app", async () => {
    const root = await workspace({
      "index.html": "<h1>Home</h1>",
      "style.css": "body{}",
    });
    const served = await serveDirectory(root);

    expect(await (await fetch(served.url)).text()).toContain("Home");
    expect(await (await fetch(`${served.url}/style.css`)).text()).toBe(
      "body{}"
    );
  });

  it("serves the only page when there is no index, so the folder URL is not a dead end", async () => {
    // A folder the agent wrote holds `love.html`, and the serve tool hands
    // back the folder URL. That used to answer "Not found".
    const root = await workspace({
      "love.html": "<h1>On Love</h1>",
      "love.pdf": "%PDF",
    });
    const served = await serveDirectory(root);

    expect(await (await fetch(served.url)).text()).toContain("On Love");
  });

  it("lists the pages when there are several and no index", async () => {
    const root = await workspace({
      "mid.html": "<h1>Mid</h1>",
      "opening.html": "<h1>Opening</h1>",
    });
    const served = await serveDirectory(root);

    const listing = await (await fetch(served.url)).text();
    expect(listing).toContain('href="/mid.html"');
    expect(listing).toContain('href="/opening.html"');
    expect(await (await fetch(`${served.url}/mid.html`)).text()).toContain(
      "Mid"
    );
  });

  it("labels content types, so css and js are not treated as bytes", async () => {
    const root = await workspace({
      "index.html": "x",
      "app.js": "const a = 1",
      "style.css": "body{}",
    });
    const served = await serveDirectory(root);

    expect(
      (await fetch(`${served.url}/app.js`)).headers.get("content-type")
    ).toContain("javascript");
    expect(
      (await fetch(`${served.url}/style.css`)).headers.get("content-type")
    ).toContain("css");
  });

  it("404s a file that is not there rather than hanging", async () => {
    const root = await workspace({ "index.html": "x" });
    const served = await serveDirectory(root);

    expect((await fetch(`${served.url}/missing.js`)).status).toBe(404);
  });

  it("refuses to climb out of the directory it was given", async () => {
    const root = await workspace({ "index.html": "x" });
    const served = await serveDirectory(root);

    // The served page is untrusted: it can ask this server for anything.
    const response = await fetch(`${served.url}/../../../etc/passwd`, {
      redirect: "manual",
    });

    expect([403, 404]).toContain(response.status);
  });

  it("checks both the temp path and its native spelling against the same folder", async () => {
    const root = await workspace({ "long folder name/app.js": "ok" });
    const file = path.join(root, "long folder name", "app.js");
    // The runner's temp path can contain a Windows 8.3 short name.
    const native = await fs.realpath(file);
    expect(await containedPath(root, file)).toBe(native);
    expect(await containedPath(root, native)).toBe(native);
    expect(
      await containedPath(root, file, (name) => name === native)
    ).toBeNull();
  });

  it("serves links through an aliased parent but keeps sibling folders out", async () => {
    const top = await workspace({
      "real/site/build/app.js": "ok",
      "real/other/secret.js": "secret",
    });
    const alias = path.join(top, "alias");
    await fs.symlink(path.join(top, "real"), alias, "junction");
    const site = path.join(alias, "site");
    await fs.symlink(
      path.join(site, "build"),
      path.join(site, "assets"),
      "junction"
    );
    await fs.symlink(
      path.join(alias, "other"),
      path.join(site, "outside"),
      "junction"
    );
    const served = await serveDirectory(site);
    const response = await fetch(served.url + "/assets/app.js");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toMatch(/javascript/);
    expect(await response.text()).toBe("ok");
    expect((await fetch(served.url + "/outside/secret.js")).status).toBe(404);
  });

  it.skipIf(process.platform === "win32")(
    "does not follow a link in the folder out of it, and follows one that stays in",
    async () => {
      const outside = await workspace({ "secret.txt": "secret" });
      const root = await workspace({ "index.html": "x", "app.js": "ok" });
      await fs.symlink(outside, path.join(root, "linked"));
      await fs.symlink(
        path.join(outside, "secret.txt"),
        path.join(root, "leak.txt")
      );
      await fs.symlink(path.join(root, "app.js"), path.join(root, "same.js"));
      const served = await serveDirectory(root);

      expect((await fetch(`${served.url}/linked/secret.txt`)).status).toBe(404);
      expect((await fetch(`${served.url}/leak.txt`)).status).toBe(404);
      const same = await fetch(`${served.url}/same.js`);
      expect(same.status).toBe(200);
      expect(await same.text()).toBe("ok");
    }
  );

  it.skipIf(process.platform === "win32")(
    "types a file by the name asked for, not by where a link to it leads",
    async () => {
      const root = await workspace({
        "index.html": "x",
        "build/app-output": "export const a = 1;",
        "build/theme-output": "body{}",
      });
      await fs.symlink(
        path.join(root, "build/app-output"),
        path.join(root, "app.js")
      );
      await fs.symlink(
        path.join(root, "build/theme-output"),
        path.join(root, "theme.css")
      );
      const served = await serveDirectory(root);

      expect(
        (await fetch(`${served.url}/app.js`)).headers.get("content-type")
      ).toMatch(/javascript/);
      expect(
        (await fetch(`${served.url}/theme.css`)).headers.get("content-type")
      ).toMatch(/css/);
    }
  );

  it.skipIf(process.platform === "win32")(
    "stops serving when the folder is moved away and a link put in its place",
    async () => {
      const elsewhere = await workspace({
        "secret.txt": "secret",
        "index.html": "other",
      });
      const root = await workspace({ "index.html": "mine" });
      const served = await serveDirectory(root);
      expect(await (await fetch(served.url)).text()).toBe("mine");

      await fs.rename(root, `${root}-moved`);
      roots.push(`${root}-moved`);
      await fs.symlink(elsewhere, root);

      const after = await fetch(`${served.url}/secret.txt`);
      expect(after.status).toBe(410);
      expect(await after.text()).not.toContain("secret");
      // Stopped: nothing answers there any more.
      expect(listServed().some((s) => s.port === served.port)).toBe(false);
    }
  );

  it("refuses to serve a network share", async () => {
    await expect(serveDirectory("//server/share/site")).rejects.toThrow(
      /network share/i
    );
  });

  it("returns the same URL when asked to serve the same directory twice", async () => {
    const root = await workspace({ "index.html": "x" });

    expect((await serveDirectory(root)).url).toBe(
      (await serveDirectory(root)).url
    );
    expect(listServed()).toHaveLength(1);
  });

  it("binds one server when the same directory is served concurrently", async () => {
    // Two starts racing used to both bind: the second overwrote the map entry
    // and the first server held its port with nothing able to stop it.
    const root = await workspace({ "index.html": "x" });
    const [first, second] = await Promise.all([
      serveDirectory(root),
      serveDirectory(root),
    ]);

    expect(second.port).toBe(first.port);
    expect(listServed()).toHaveLength(1);
  });

  it("refuses an empty directory, which would serve a 404 and look broken", async () => {
    const root = await workspace({});

    await expect(serveDirectory(root)).rejects.toThrow(/empty/i);
  });

  it("refuses a path that is not a directory", async () => {
    const root = await workspace({ "index.html": "x" });

    await expect(serveDirectory(path.join(root, "index.html"))).rejects.toThrow(
      /not a directory/i
    );
  });
});

describe("stopping", () => {
  it("stops answering, and says so when there was nothing to stop", async () => {
    const root = await workspace({ "index.html": "x" });
    const served = await serveDirectory(root);

    expect(stopDirectory(root)).toBe(true);
    expect(listServed()).toHaveLength(0);
    expect(stopDirectory(root)).toBe(false);

    await expect(
      fetch(served.url, { signal: AbortSignal.timeout(2000) })
    ).rejects.toThrow();
  });
});

describe("serving on a port it had before", () => {
  it("takes that port again, so a URL handed out earlier still opens", async () => {
    const root = await workspace({ "index.html": "<h1>Again</h1>" });
    const first = await serveDirectory(root);
    stopDirectory(root);

    const again = await serveDirectory(root, first.port);

    expect(again.url).toBe(first.url);
    expect(await (await fetch(again.url)).text()).toContain("Again");
  });

  it("takes any free port when something else holds it", async () => {
    const holder = await workspace({ "index.html": "holder" });
    const root = await workspace({ "index.html": "mine" });
    const held = await serveDirectory(holder);

    const served = await serveDirectory(root, held.port);

    expect(served.port).not.toBe(held.port);
    expect(await (await fetch(served.url)).text()).toContain("mine");
  });
});
