import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  checkLuaSource,
  checkScriptDeliverable,
  luaDialectFor,
  scriptsInRobloxXml,
} from "./lua-check.js";
import { LUAU_CHECK_WASM, LUAU_CHECK_WASM_SHA256 } from "./luau-check-wasm.js";

/** What a Roblox script written by the model looks like: Luau types, `continue`, compound assignment, interpolation. */
const ROBLOX_SCRIPT = `--!strict
local Players = game:GetService("Players")

export type Stats = { coins: number, level: number? }

local function award(player: Player, amount: number): Stats
\tlocal stats: Stats = { coins = 0 }
\tfor i = 1, amount do
\t\tif i % 2 == 0 then continue end
\t\tstats.coins += i
\tend
\tprint(\`{player.Name} has {stats.coins}\`)
\treturn stats
end

Players.PlayerAdded:Connect(function(player)
\tlocal label = if player.AccountAge > 30 then "veteran" else "new"
\taward(player, 10)
end)
`;

describe("checkLuaSource", () => {
  it("passes valid Luau, type syntax and all", async () => {
    expect(await checkLuaSource(ROBLOX_SCRIPT, "luau")).toEqual({
      errors: [],
      checker: "the Luau compiler",
    });
  });

  it("finds an unclosed block, with the line Studio would show", async () => {
    // The shape users hit: a patch deleted a function header's `end`.
    const broken = ROBLOX_SCRIPT.replace("\tend\n\tprint", "\tprint");
    const check = await checkLuaSource(broken, "luau");

    expect(check?.errors).toHaveLength(1);
    expect(check?.errors[0]?.message).toMatch(/Expected 'end'/);
    expect(check?.errors[0]?.line).toBe(19);
  });

  it("finds a stray end", async () => {
    const check = await checkLuaSource("local x = 1\nend\n", "luau");

    expect(check?.errors).toEqual([
      { line: 2, message: "Expected <eof>, got 'end'" },
    ]);
  });

  it("reports what only the compiler refuses, not just the parser", async () => {
    const locals = Array.from(
      { length: 210 },
      (_, i) => `local v${i} = math.random()`
    ).join("\n");
    const uses = Array.from({ length: 210 }, (_, i) => `v${i}`).join(" + ");
    const check = await checkLuaSource(
      `local function f()\n${locals}\nreturn ${uses}\nend\n`,
      "luau"
    );

    expect(check?.errors[0]?.message).toMatch(/Out of local registers/);
  });

  it("does not crash on deep nesting", async () => {
    const deep = `local x = ${"(".repeat(5000)}1${")".repeat(5000)}`;
    const check = await checkLuaSource(deep, "luau");

    expect(check?.errors[0]?.message).toMatch(/recursion depth/);
    // And the checker still works afterwards.
    expect((await checkLuaSource("return 1", "luau"))?.errors).toEqual([]);
  });

  it("ignores a shebang line, and keeps line numbers", async () => {
    const check = await checkLuaSource("#!/usr/bin/env lua\nprint(1\n", "lua");

    expect(check?.errors[0]?.line).toBe(3);
  });

  it("ignores a byte-order mark", async () => {
    expect((await checkLuaSource("\uFEFFprint(1)\n", "luau"))?.errors).toEqual(
      []
    );
  });

  it("passes plain Lua that Luau refuses (goto, bitwise operators)", async () => {
    const lua53 =
      "local a = 5 & 3\nif a then goto done end\n::done::\nprint(a)\n";

    expect((await checkLuaSource(lua53, "luau"))?.errors).not.toEqual([]);
    expect(await checkLuaSource(lua53, "lua")).toEqual({
      errors: [],
      checker: "a Lua 5.1-5.3 parser",
    });
  });

  it("still fails a .lua file no Lua dialect accepts", async () => {
    const check = await checkLuaSource(
      "local function f()\n  if x then\n    print(1)\nend\n",
      "lua"
    );

    expect(check?.errors[0]?.message).toMatch(/'end' expected|Expected 'end'/);
  });

  it("does not call valid Garry's Mod Lua broken: it says it was not checked", async () => {
    const gmod = [
      'util.AddNetworkString("Ping")',
      'hook.Add("PlayerSay", "Greet", function(ply, text)',
      '  if text != "!hi" && !ply:IsBot() then return end // C-style comment',
      "  for i = 1, 3 do if i == 2 then continue end end",
      '  return ""',
      "end)",
      "",
    ].join("\n");

    expect(await checkLuaSource(gmod, "lua")).toEqual({
      errors: [],
      checker: "the Luau compiler",
      unsupported: "Garry's Mod / Lua 5.4",
    });
  });

  it("does not call valid Lua 5.4 broken: it says it was not checked", async () => {
    const lua54 =
      "local limit <const> = 10\nlocal f <close> = nil\nprint(limit)\n";

    expect((await checkLuaSource(lua54, "lua"))?.unsupported).toBe(
      "Garry's Mod / Lua 5.4"
    );
  });

  it("still reports a real error in plain Lua", async () => {
    const check = await checkLuaSource("local t = { 1, 2\nprint(#t)\n", "lua");

    expect(check?.unsupported).toBeUndefined();
    expect(check?.errors.length).toBeGreaterThan(0);
  });

  it("checks Luau as Luau: GLua tokens in a .luau file are errors", async () => {
    const check = await checkLuaSource("if a != b then end\n", "luau");

    expect(check?.unsupported).toBeUndefined();
    expect(check?.errors.length).toBeGreaterThan(0);
  });

  it("names the dialect from the extension", () => {
    expect(luaDialectFor("Main.server.luau")).toBe("luau");
    expect(luaDialectFor("C:\\mods\\init.LUA")).toBe("lua");
    expect(luaDialectFor("notes.txt")).toBeUndefined();
  });

  it("embeds the wasm the build script recorded", () => {
    const digest = createHash("sha256")
      .update(Buffer.from(LUAU_CHECK_WASM, "base64"))
      .digest("hex");

    expect(digest).toBe(LUAU_CHECK_WASM_SHA256);
  });
});

const rbxmx = (source: string) => `<roblox version="4">
  <Item class="Script" referent="RBX1">
    <Properties>
      <ProtectedString name="Source"><![CDATA[${source}]]></ProtectedString>
      <string name="Name">GameLoop</string>
    </Properties>
    <Item class="ModuleScript" referent="RBX2">
      <Properties>
        <string name="Name">Config</string>
        <ProtectedString name="Source">return { speed = 1 &lt; 2 }</ProtectedString>
      </Properties>
    </Item>
  </Item>
</roblox>`;

describe("scriptsInRobloxXml", () => {
  it("reads every Source, CDATA or escaped, with its Name", () => {
    expect(scriptsInRobloxXml(rbxmx("print('a < b')"))).toEqual([
      { name: "GameLoop", source: "print('a < b')" },
      { name: "Config", source: "return { speed = 1 < 2 }" },
    ]);
  });
});

describe("checkScriptDeliverable", () => {
  const dirs: string[] = [];
  const tempDir = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lua-check-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0))
      fs.rmSync(dir, { recursive: true, force: true });
  });

  it("says a clean script compiles, and that nothing ran", async () => {
    const file = path.join(tempDir(), "Main.server.luau");
    fs.writeFileSync(file, ROBLOX_SCRIPT);

    expect(await checkScriptDeliverable(file)).toEqual({
      notes: [
        "Main.server.luau: the script compiles (the Luau compiler); nothing was run.",
      ],
      problems: [],
    });
  });

  it("lists the errors in a Roblox model file by script name", async () => {
    const file = path.join(tempDir(), "Game.rbxmx");
    fs.writeFileSync(file, rbxmx("local function f()\n  print(1)\n"));

    const check = await checkScriptDeliverable(file);

    expect(check.problems).toHaveLength(1);
    expect(check.problems[0]).toMatch(
      /^Game\.rbxmx › GameLoop: does not compile, line 3: Expected 'end'/
    );
    expect(check.notes).toEqual([
      "Game.rbxmx: 1 of 2 scripts compile (the Luau compiler); nothing was run.",
    ]);
  });

  it("checks every script in a folder, skipping node_modules and dot folders", async () => {
    const root = tempDir();
    fs.mkdirSync(path.join(root, "src", "server"), { recursive: true });
    fs.mkdirSync(path.join(root, "node_modules", "x"), { recursive: true });
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "server", "a.luau"), "return 1");
    fs.writeFileSync(path.join(root, "src", "b.lua"), "x = = 1");
    fs.writeFileSync(path.join(root, "node_modules", "x", "c.lua"), "end");
    fs.writeFileSync(path.join(root, ".git", "d.lua"), "end");

    const check = await checkScriptDeliverable(root);

    expect(check.problems).toHaveLength(1);
    expect(check.problems[0]).toMatch(/^src\/b\.lua: does not compile, line 1/);
    expect(check.notes[0]).toMatch(/1 of 2 scripts compile/);
  });

  it("says a Garry's Mod script was not checked, not that it fails", async () => {
    const file = path.join(tempDir(), "init.lua");
    fs.writeFileSync(
      file,
      'net.Receive("Buy", function(len, ply)\n  if !IsValid(ply) then return end\nend)\n'
    );

    expect(await checkScriptDeliverable(file)).toEqual({
      notes: [
        "init.lua: not checked, because it uses syntax this checker does not cover (Garry's Mod / Lua 5.4): init.lua.",
      ],
      problems: [],
    });
  });

  it("says nothing about files that are not scripts", async () => {
    const file = path.join(tempDir(), "notes.txt");
    fs.writeFileSync(file, "end end end");

    expect(await checkScriptDeliverable(file)).toEqual({
      notes: [],
      problems: [],
    });
  });
});
