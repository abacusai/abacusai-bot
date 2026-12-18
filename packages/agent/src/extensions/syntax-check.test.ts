import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fakePi } from "@abacus-ai/test-support/fake-pi";
import { afterEach, describe, expect, it } from "vitest";

import syntaxCheck, {
  LUA_NOTE,
  LUA_NOTE_TYPE,
  luaFilesWrittenBy,
} from "./syntax-check.js";

/**
 * Lua and Luau scripts are compiled after every write, like the languages
 * tree-sitter covers, and a clean one says so: without that the model had no
 * syntax check for them and wrote bracket counters of its own.
 */
describe("syntax check of Lua and Luau writes", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true });
  });

  async function write(name: string, source: string, command?: string) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "syntax-check-"));
    dirs.push(cwd);
    fs.writeFileSync(path.join(cwd, name), source);
    const pi = fakePi();
    syntaxCheck(pi.api as never);
    const result = (await pi.fire(
      "tool_result",
      command == null
        ? {
            toolName: "write",
            isError: false,
            input: { path: name },
            content: [{ type: "text", text: "ok" }],
          }
        : {
            toolName: "bash",
            isError: false,
            input: { command },
            content: [{ type: "text", text: "ok" }],
          },
      { cwd }
    )) as { content: Array<{ text: string }> } | undefined;
    // No answer leaves the tool result as it was.
    return result?.content.map((part) => part.text).join("\n") ?? "unchanged";
  }

  it("reports a Luau script that does not compile, with its line", async () => {
    const text = await write(
      "Main.server.luau",
      "local function onTouch(part: BasePart)\n\tif part then\n\t\tprint(part.Name)\n\tend\n"
    );

    expect(text).toContain("⚠ syntax check: Main.server.luau does not compile");
    expect(text).toMatch(
      /line 5: Expected 'end' \(to close 'function' at line 1\)/
    );
  });

  it("says a clean script compiles, that this is the check, and that nothing ran", async () => {
    const text = await write(
      "Shop.luau",
      "local price: number = 10\nprice += 5\nreturn `{price}`\n"
    );

    expect(text).toContain("✓ syntax check: Shop.luau compiles");
    expect(text).toContain("do not look for, install or write another");
    expect(text).toContain("Compiled is not tested");
  });

  it("passes a plain Lua file in a dialect Luau does not take", async () => {
    const text = await write(
      "mod.lua",
      "local a = 6 & 3\ngoto skip\n::skip::\n"
    );

    expect(text).toContain("✓ syntax check: mod.lua compiles");
  });

  it("says a Lua 5.4 file was not checked rather than broken", async () => {
    const text = await write("cfg.lua", "local max <const> = 5\nreturn max\n");

    expect(text).toContain(
      "syntax check: cfg.lua uses syntax this checker does not cover (Garry's Mod / Lua 5.4), so it was not checked."
    );
    expect(text).not.toContain("does not compile");
  });

  it("leaves other files as they were", async () => {
    expect(await write("notes.txt", "end end")).toBe("unchanged");
  });

  it("checks a script the shell wrote, as a heredoc", async () => {
    const text = await write(
      "Game.server.lua",
      "while true do\n\ttask.wait(1)\n",
      "cat > Game.server.lua <<'EOF'\nwhile true do\n\ttask.wait(1)\nEOF"
    );

    expect(text).toContain("⚠ syntax check: Game.server.lua does not compile");
  });

  it("does not check a script a shell command only reads", async () => {
    const text = await write("a.lua", "end", "cat a.lua | wc -l");

    expect(text).not.toContain("syntax check: a.lua");
  });
});

describe("the one-time Lua note", () => {
  const ok = (input: unknown, toolName = "read") => ({
    toolName,
    isError: false,
    input,
    content: [{ type: "text", text: "ok" }],
  });
  const texts = (result: unknown) =>
    (result as { content?: Array<{ text: string }> } | undefined)?.content
      ?.map((part) => part.text)
      .join("\n") ?? "unchanged";

  it("costs nothing on a turn that never touches Lua", async () => {
    const pi = fakePi();
    syntaxCheck(pi.api as never);

    expect(
      await pi.fire("before_agent_start", { prompt: "Summarize this PDF" })
    ).toBeUndefined();
    expect(
      texts(
        await pi.fire("tool_result", ok({ path: "notes.md" }), { cwd: "/" })
      )
    ).toBe("unchanged");
  });

  it("goes with a message about Roblox or Lua, once", async () => {
    const pi = fakePi();
    syntaxCheck(pi.api as never);

    const start = (await pi.fire("before_agent_start", {
      prompt: "Make me a Roblox obby",
    })) as { message: { customType: string; content: string } };
    expect(start.message.customType).toBe(LUA_NOTE_TYPE);
    expect(start.message.content).toBe(LUA_NOTE);
    // Already said this turn: a tool call naming a script adds nothing.
    expect(
      texts(
        await pi.fire("tool_result", ok({ path: "Main.luau" }), { cwd: "/" })
      )
    ).toBe("unchanged");
  });

  it("goes with the first tool result that names a script, once per turn", async () => {
    const pi = fakePi();
    syntaxCheck(pi.api as never);
    await pi.fire("before_agent_start", { prompt: "Fix my mod" });

    const first = texts(
      await pi.fire("tool_result", ok({ path: "mods/init.lua" }), {
        cwd: "/",
      })
    );
    expect(first).toContain(LUA_NOTE);
    expect(
      texts(
        await pi.fire("tool_result", ok({ path: "mods/init.lua" }), {
          cwd: "/",
        })
      )
    ).toBe("unchanged");

    // A new turn may need it again.
    await pi.fire("before_agent_start", { prompt: "and now the shop" });
    expect(
      texts(
        await pi.fire("tool_result", ok({ command: "ls *.rbxmx" }, "bash"), {
          cwd: "/",
        })
      )
    ).toContain(LUA_NOTE);
  });

  it("tells the model the compile is the check and compiling is not testing", () => {
    expect(LUA_NOTE).toMatch(/do not look for, install or write another/);
    expect(LUA_NOTE).toMatch(/never say it was tested or works/);
  });
});

describe("luaFilesWrittenBy", () => {
  it("finds redirections, tee, and Python or Node writes", () => {
    expect(
      luaFilesWrittenBy(
        [
          "cat > src/Main.server.luau <<'EOF'",
          "echo x >> 'lib/util.lua'",
          "printf y | tee -a mod.lua",
          "python3 -c \"open('gen.luau', 'w').write(s)\"",
          "node -e \"fs.writeFileSync('n.lua', s)\"",
        ].join("\n")
      )
    ).toEqual([
      "src/Main.server.luau",
      "lib/util.lua",
      "mod.lua",
      "gen.luau",
      "n.lua",
    ]);
  });

  it("ignores scripts that are only read", () => {
    expect(luaFilesWrittenBy("python3 check.py main.lua > out.txt")).toEqual(
      []
    );
    expect(luaFilesWrittenBy("cp a.lua b.luac")).toEqual([]);
  });
});
