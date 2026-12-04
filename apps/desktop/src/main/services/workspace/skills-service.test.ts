/**
 * openFile is "double-click this file": it must only reach paths inside a
 * skills directory, the same boundary remove() enforces.
 */
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const openPath = vi.fn(async (_target: string) => "");
const showItemInFolder = vi.fn((_target: string) => {});
vi.mock("electron", () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir() },
  shell: {
    openPath: (p: string) => openPath(p),
    showItemInFolder: (p: string) => showItemInFolder(p),
  },
}));

let home: string;
let workspace: string;
let skillsService: typeof import("./skills-service").SkillsService.prototype;

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "skills-home-"));
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), "skills-ws-"));
  // The skills roots are derived from ABACUSAI_BOT_HOME at module load, so the
  // env must be in place before the service is imported.
  process.env.ABACUSAI_BOT_HOME = home;
  const { SkillsService } = await import("./skills-service");
  skillsService = new SkillsService();

  fs.mkdirSync(path.join(home, "skills"), { recursive: true });
  fs.writeFileSync(path.join(home, "skills", "greet.md"), "# greet");
  fs.mkdirSync(path.join(workspace, ".abacusai-bot", "skills"), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(workspace, ".abacusai-bot", "skills", "local.md"),
    "# local"
  );
  fs.writeFileSync(path.join(workspace, "README.md"), "not a skill");
});

afterAll(() => {
  delete process.env.ABACUSAI_BOT_HOME;
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(workspace, { recursive: true, force: true });
});

describe("SkillsService.openFile", () => {
  it("opens a global skill", async () => {
    const res = await skillsService.openFile({
      path: path.join(home, "skills", "greet.md"),
    });
    expect(res.success).toBe(true);
    // The resolved path, which is what the decision was made about.
    expect(openPath).toHaveBeenCalledWith(
      fs.realpathSync(path.join(home, "skills", "greet.md"))
    );
  });

  it("reveals a helper the OS would run, rather than claiming it is outside", () => {
    // The boundary is satisfied (it is a file in a skills directory), so a
    // message about being outside one would simply be untrue, and the click
    // must still take the user to the file.
    // "Something the OS would run" is the executable bit on POSIX and the
    // extension on Windows, where an extensionless `setup` is just a file.
    const helper = path.join(
      home,
      "skills",
      process.platform === "win32" ? "setup.cmd" : "setup"
    );
    fs.writeFileSync(helper, "#!/bin/sh\necho hi\n", { mode: 0o755 });

    return skillsService.openFile({ path: helper }).then((res) => {
      expect(res.success).toBe(true);
      expect(openPath).not.toHaveBeenCalledWith(helper);
      expect(showItemInFolder).toHaveBeenCalledWith(fs.realpathSync(helper));
      fs.rmSync(helper, { force: true });
    });
  });

  it("opens a project skill when the workspace is named", async () => {
    const res = await skillsService.openFile({
      path: path.join(workspace, ".abacusai-bot", "skills", "local.md"),
      workspacePath: workspace,
    });
    expect(res.success).toBe(true);
  });

  it("opens a skill file wherever it is, as any file link does", async () => {
    openPath.mockClear();
    const res = await skillsService.openFile({
      path: path.join(workspace, ".abacusai-bot", "skills", "local.md"),
    });
    expect(res.success).toBe(true);
    expect(openPath).toHaveBeenCalledTimes(1);
  });

  it("says so when the file is no longer there", async () => {
    openPath.mockClear();
    const res = await skillsService.openFile({
      path: path.join(home, "skills", "gone.md"),
    });
    expect(res.success).toBe(false);
    expect(openPath).not.toHaveBeenCalled();
  });
});

describe("refreshSeededSkills", () => {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  it("brings an unedited copy up to date, keeps an edited one and never restores a deleted one", async () => {
    const { refreshSeededSkills } = await import("./skills-service");
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "skills-refresh-"));
    const write = (file: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), text);
    };
    for (const id of ["plain", "edited", "deleted"])
      write(`bundle/${id}/SKILL.md`, "new");
    write("mine/plain/SKILL.md", "old\r\n");
    write("mine/edited/SKILL.md", "old, with my notes");
    const shipped = Object.fromEntries(
      ["plain", "edited", "deleted"].map((id) => [
        id,
        { "SKILL.md": [sha("old\n"), sha("new")] },
      ])
    );

    refreshSeededSkills(
      path.join(root, "bundle"),
      path.join(root, "mine"),
      new Set(["plain", "edited", "deleted"]),
      shipped
    );

    const read = (id: string) =>
      fs.readFileSync(path.join(root, "mine", id, "SKILL.md"), "utf8");
    expect(read("plain")).toBe("new");
    expect(read("edited")).toBe("old, with my notes");
    expect(fs.existsSync(path.join(root, "mine", "deleted"))).toBe(false);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("knows the version of every bundled skill file this build ships", () => {
    // A skill changed without rerunning scripts/skill-fingerprints.mjs would
    // leave this release's copies behind at the next update.
    const resources = path.join(__dirname, "../../../../resources");
    const shipped = JSON.parse(
      fs.readFileSync(path.join(resources, "skills-shipped.json"), "utf8")
    ) as Record<string, Record<string, string[]>>;
    const skills = path.join(resources, "skills");
    for (const id of fs.readdirSync(skills))
      for (const file of fs.readdirSync(path.join(skills, id), {
        recursive: true,
      }) as string[]) {
        if (!fs.statSync(path.join(skills, id, file)).isFile()) continue;
        const text = fs.readFileSync(path.join(skills, id, file), "utf8");
        expect(shipped[id]?.[file.split(path.sep).join("/")]).toContain(
          sha(text.replace(/\r\n/g, "\n"))
        );
      }
  });
});
