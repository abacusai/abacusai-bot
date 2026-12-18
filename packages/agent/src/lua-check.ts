/**
 * Whether a Lua or Luau script compiles, as Roblox Studio (or a Lua
 * interpreter) would load it. Without a checker the model counted brackets and
 * `end`s with scripts of its own, reported files "syntax checked" on that
 * count, or spent the turn debugging its counter.
 *
 * Luau's own parser and compiler, built to WebAssembly (luau-check-wasm.ts,
 * from scripts/build-luau-check.js), give the errors Studio would show, Luau's
 * type syntax included. Plain Lua (5.1 to 5.3, LuaJIT) is not all valid Luau
 * (goto, bitwise operators), so a `.lua` file Luau refuses is also tried with
 * luaparse, and passes when either accepts it. Nothing here runs the script.
 */
import fs from "node:fs";
import path from "node:path";

import luaparse from "luaparse";

export type LuaDialect = "luau" | "lua";

export interface LuaError {
  /** 1-based. */
  line: number;
  message: string;
}

export interface LuaCheck {
  /** Errors in source order; empty when the script compiles. */
  errors: LuaError[];
  /** What it was checked with, for the result line. */
  checker: string;
  /**
   * Set when a `.lua` file is in a dialect no parser here covers (Garry's
   * Mod, Lua 5.4): it was not checked, and `errors` is empty.
   */
  unsupported?: string;
}

/** The dialect a file's name implies, or undefined for a file that is not a script. */
export function luaDialectFor(file: string): LuaDialect | undefined {
  const lower = file.toLowerCase();
  if (lower.endsWith(".luau")) return "luau";
  if (lower.endsWith(".lua")) return "lua";
  return undefined;
}

/** Bigger than any script a person pastes; past it, the check is skipped. */
const MAX_SOURCE_BYTES = 4_000_000;
/** The wasm memory is dropped once a huge file has grown it past this. */
const MAX_KEPT_MEMORY = 64 * 1024 * 1024;

interface LuauExports {
  memory: { buffer: ArrayBuffer };
  _initialize: () => void;
  luau_check: (source: number, size: number, maxErrors: number) => number;
  luau_check_alloc: (size: number) => number;
  luau_check_free: (pointer: number) => void;
}

/** Node's WebAssembly, typed here: this package's lib has no DOM types. */
interface WasmApi {
  instantiate: (
    bytes: Uint8Array,
    imports: object
  ) => Promise<{ instance: { exports: unknown } }>;
}

let luau: Promise<LuauExports | null> | undefined;

/** Compiled on first use (~0.4 MB); null when this runtime cannot. */
function loadLuau(): Promise<LuauExports | null> {
  luau ??= (async () => {
    try {
      const { LUAU_CHECK_WASM } = await import("./luau-check-wasm.js");
      const wasm = (globalThis as unknown as { WebAssembly: WasmApi })
        .WebAssembly;
      const { instance } = await wasm.instantiate(
        Buffer.from(LUAU_CHECK_WASM, "base64"),
        { env: { emscripten_notify_memory_growth: () => {} } }
      );
      const exports = instance.exports as unknown as LuauExports;
      exports._initialize();
      return exports;
    } catch {
      return null;
    }
  })();
  return luau;
}

/**
 * What an editor or interpreter drops before Lua sees the text: a byte-order
 * mark, and a shebang line (blanked, so lines still count from 1).
 */
const withoutPreamble = (source: string): string => {
  const text = source.startsWith("\uFEFF") ? source.slice(1) : source;
  return text.startsWith("#") ? text.replace(/^#[^\n]*/, "") : text;
};

function runLuau(
  exports: LuauExports,
  source: string,
  maxErrors: number
): LuaError[] {
  const bytes = Buffer.from(source, "utf8");
  const pointer = exports.luau_check_alloc(bytes.length + 1);
  if (pointer === 0) throw new Error("out of memory");
  let text: string;
  try {
    new Uint8Array(exports.memory.buffer, pointer, bytes.length).set(bytes);
    const result = exports.luau_check(pointer, bytes.length, maxErrors);
    // Read after the call: the memory may have grown and moved.
    const memory = new Uint8Array(exports.memory.buffer);
    let end = result;
    while (memory[end] !== 0) end++;
    text = Buffer.from(memory.subarray(result, end)).toString("utf8");
  } finally {
    exports.luau_check_free(pointer);
  }

  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const [row = "0", , ...message] = line.split("\t");
      return { line: Number(row), message: message.join("\t") };
    });
}

/** Lua's own dialects, tried in turn; null when one accepts the source. */
function luaparseError(source: string): LuaError | null {
  let furthest: LuaError | null = null;
  for (const luaVersion of ["5.3", "LuaJIT", "5.1"] as const) {
    try {
      luaparse.parse(source, {
        luaVersion,
        comments: false,
        locations: false,
        ranges: false,
        scope: false,
      });
      return null;
    } catch (error) {
      const e = error as { line?: number; message?: string };
      const line = typeof e.line === "number" ? e.line : 0;
      if (furthest == null || line > furthest.line)
        furthest = {
          line,
          message: String(e.message ?? error).replace(/^\[\d+:\d+\] /, ""),
        };
    }
  }
  return furthest;
}

/**
 * Check a script. Null when no check could be made (the parser did not load,
 * or the file is too big): say nothing rather than call it clean.
 */
export async function checkLuaSource(
  source: string,
  dialect: LuaDialect,
  maxErrors = 5
): Promise<LuaCheck | null> {
  if (source.length > MAX_SOURCE_BYTES) return null;
  const exports = await loadLuau();
  if (exports == null) return null;

  const code = withoutPreamble(source);
  let errors: LuaError[];
  try {
    errors = runLuau(exports, code, maxErrors);
  } catch {
    // A trap leaves the instance in an unknown state: start over next time.
    luau = undefined;
    return null;
  }
  if (exports.memory.buffer.byteLength > MAX_KEPT_MEMORY) luau = undefined;

  const checker = "the Luau compiler";
  if (errors.length === 0 || dialect === "luau") return { errors, checker };

  // Plain Lua: valid if any Lua dialect takes it. When none does, the parser
  // that got further is the likelier dialect, so its error is the one shown.
  const lua = luaparseError(code);
  if (lua == null) return { errors: [], checker: "a Lua 5.1-5.3 parser" };
  // Valid code in a dialect neither parser knows must not read as broken:
  // the model would "fix" it. Not checked, and said so.
  if (inUncoveredDialect(code, [...errors, lua]))
    return { errors: [], checker, unsupported: UNCOVERED_DIALECTS };
  return lua.line > (errors[0]?.line ?? 0)
    ? { errors: [lua], checker: "a Lua 5.1-5.3 parser" }
    : { errors, checker };
}

const UNCOVERED_DIALECTS = "Garry's Mod / Lua 5.4";

/** Garry's Mod's own API: such a file is GLua, which takes C-style syntax. */
const GMOD_MARKERS =
  /\b(?:hook\.Add|net\.Receive|net\.Start|util\.AddNetworkString|AddCSLuaFile|concommand\.Add|SWEP\.|ENT\.)/;

/** GLua's `!=`, `&&`, `||`, `!x`, `//` and `/* *\/` comments, `continue`; Lua 5.4's `<const>`/`<close>`. */
const DIALECT_TOKEN =
  /!=|&&|\|\||(?:^|[\s(=,])!\s*[\w(]|\/\/|\/\*|\bcontinue\b|<\s*(?:const|close)\s*>/;

/** Whether the parsers' errors come from a dialect they do not cover. */
function inUncoveredDialect(source: string, errors: LuaError[]): boolean {
  if (GMOD_MARKERS.test(source)) return true;
  const lines = source.split("\n");
  return errors.some((error) =>
    DIALECT_TOKEN.test(lines[error.line - 1] ?? "")
  );
}

export interface EmbeddedScript {
  /** The script's Name in the place or model file, or its position. */
  name: string;
  source: string;
}

const unescapeXml = (text: string): string =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      String.fromCodePoint(Number(code))
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      String.fromCodePoint(Number.parseInt(code, 16))
    )
    .replace(/&amp;/g, "&");

/** An XML text node's value: its CDATA sections verbatim, the rest unescaped. */
const xmlText = (raw: string): string =>
  raw
    .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/)
    .map((part) =>
      part.startsWith("<![CDATA[") ? part.slice(9, -3) : unescapeXml(part)
    )
    .join("");

/**
 * The scripts inside a Roblox XML place or model (.rbxlx, .rbxmx): each
 * instance's `Source` property, named by its `Name`.
 */
export function scriptsInRobloxXml(xml: string): EmbeddedScript[] {
  const scripts: EmbeddedScript[] = [];
  for (const block of xml.matchAll(/<Properties>([\s\S]*?)<\/Properties>/g)) {
    const properties = block[1] ?? "";
    const source =
      /<ProtectedString\s+name="Source"\s*>([\s\S]*?)<\/ProtectedString>/.exec(
        properties
      );
    if (source == null) continue;
    const name = /<string\s+name="Name"\s*>([\s\S]*?)<\/string>/.exec(
      properties
    );
    scripts.push({
      name: name
        ? xmlText(name[1] ?? "").trim()
        : `script ${scripts.length + 1}`,
      source: xmlText(source[1] ?? ""),
    });
  }
  return scripts;
}

const ROBLOX_XML = /\.rbx[lm]x$/i;
const MAX_FOLDER_SCRIPTS = 300;
const MAX_FOLDER_DEPTH = 8;

/** The scripts in a folder, by relative path; dot folders and node_modules are skipped. */
async function scriptsInFolder(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_FOLDER_DEPTH || found.length >= MAX_FOLDER_SCRIPTS) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (found.length >= MAX_FOLDER_SCRIPTS) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && entry.name !== "node_modules")
          await walk(full, depth + 1);
      } else if (
        entry.isFile() &&
        (luaDialectFor(entry.name) || ROBLOX_XML.test(entry.name))
      ) {
        found.push(full);
      }
    }
  };
  await walk(root, 0);
  return found;
}

export interface ScriptDeliverableCheck {
  /** "Checked:" lines; empty when there was nothing to check. */
  notes: string[];
  /** One line per error, prefixed with the file (and the script, inside a place file). */
  problems: string[];
}

/**
 * What present_deliverable says about scripts it hands over: a Lua or Luau
 * file, the scripts inside a Roblox XML place or model, or every one of those
 * in a folder. A script that compiles is said to compile, never to work.
 */
export async function checkScriptDeliverable(
  target: string
): Promise<ScriptDeliverableCheck> {
  let files: string[];
  let base: string;
  try {
    const stat = await fs.promises.stat(target);
    if (stat.isDirectory()) {
      files = await scriptsInFolder(target);
      base = target;
    } else {
      files = luaDialectFor(target) || ROBLOX_XML.test(target) ? [target] : [];
      base = path.dirname(target);
    }
  } catch {
    return { notes: [], problems: [] };
  }
  if (files.length === 0) return { notes: [], problems: [] };

  const problems: string[] = [];
  const failed = new Set<string>();
  let scripts = 0;
  let unchecked = 0;
  const uncovered: string[] = [];
  const checkers = new Set<string>();
  for (const file of files) {
    const label = path.relative(base, file).replaceAll("\\", "/");
    let text: string;
    try {
      text = await fs.promises.readFile(file, "utf8");
    } catch {
      unchecked++;
      continue;
    }
    const units: Array<{ name: string; source: string; dialect: LuaDialect }> =
      ROBLOX_XML.test(file)
        ? scriptsInRobloxXml(text).map((script) => ({
            name: `${label} › ${script.name}`,
            source: script.source,
            dialect: "luau" as const,
          }))
        : [{ name: label, source: text, dialect: luaDialectFor(file)! }];
    for (const unit of units) {
      const check = await checkLuaSource(unit.source, unit.dialect, 3);
      if (check == null) {
        unchecked++;
        continue;
      }
      if (check.unsupported != null) {
        uncovered.push(unit.name);
        continue;
      }
      scripts++;
      checkers.add(check.checker);
      if (check.errors.length > 0) failed.add(unit.name);
      for (const error of check.errors)
        problems.push(
          `${unit.name}: does not compile, line ${error.line}: ${error.message}`
        );
    }
  }

  const name = path.basename(target);
  const notes: string[] = [];
  if (scripts > 0) {
    const by = [...checkers].join(" and ");
    const verdict =
      scripts === 1
        ? failed.size === 0
          ? "the script compiles"
          : "the script does not compile"
        : failed.size === 0
          ? `all ${scripts} scripts compile`
          : `${scripts - failed.size} of ${scripts} scripts compile`;
    notes.push(`${name}: ${verdict} (${by}); nothing was run.`);
  }
  if (uncovered.length > 0)
    notes.push(
      `${name}: not checked, because ${uncovered.length === 1 ? "it uses" : `${uncovered.length} scripts use`} syntax this checker does not cover (${UNCOVERED_DIALECTS}): ${uncovered.slice(0, 5).join(", ")}${uncovered.length > 5 ? ", …" : ""}.`
    );
  if (unchecked > 0)
    notes.push(
      `${name}: ${unchecked} script(s) could not be checked for syntax.`
    );
  return { notes, problems };
}
