import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Ported from codingagent-lite (abacusai/codingagent-lite), MIT.
 *
 * Post-edit syntax check: after every successful write/edit, re-parse the
 * file (tree-sitter via ast-grep) and append parse errors to the same tool
 * result, so the model fixes them now rather than from a later test failure.
 */
import type {
  ExtensionAPI,
  ToolResultEvent,
} from "@earendil-works/pi-coding-agent";

import { findSyntaxErrors, langForFile } from "../lang.js";
import { checkLuaSource, luaDialectFor, type LuaCheck } from "../lua-check.js";

export default function (pi: ExtensionAPI) {
  // The Lua note goes out once per turn, and only on a turn that touches Lua:
  // every other request carries nothing new.
  let notedLua = false;

  pi.on("before_agent_start", (event) => {
    notedLua = false;
    if (!LUA_TOPIC.test(event.prompt ?? "")) return;
    notedLua = true;
    return {
      message: { customType: LUA_NOTE_TYPE, content: LUA_NOTE, display: false },
    };
  });

  pi.on("tool_result", async (event, ctx) => {
    const result = await checkResult(event, ctx);
    if (notedLua || !LUA_FILE.test(JSON.stringify(event.input ?? {})))
      return result;
    notedLua = true;
    return {
      content: [
        ...(result?.content ?? event.content),
        { type: "text" as const, text: LUA_NOTE },
      ],
    };
  });
}

/** What the tool result gains: the check's line for a file it covers. */
async function checkResult(
  event: ToolResultEvent,
  ctx: { cwd: string }
): Promise<{ content: ToolResultEvent["content"] } | undefined> {
  {
    // A script written from the shell (a heredoc, a Python one-off) gets the
    // same check: the model writes Lua that way too.
    if (event.toolName === "bash" && !event.isError) {
      const command = String(
        (event.input as { command?: unknown }).command ?? ""
      );
      const lines: string[] = [];
      for (const file of luaFilesWrittenBy(command)) {
        const dialect = luaDialectFor(file);
        let source: string;
        try {
          source = fs.readFileSync(path.resolve(ctx.cwd, file), "utf8");
        } catch {
          continue;
        }
        const check = dialect ? await checkLuaSource(source, dialect) : null;
        if (check != null) lines.push(luaCheckLine(file, check));
      }
      if (lines.length === 0) return;
      return {
        content: [
          ...event.content,
          { type: "text" as const, text: lines.join("\n") },
        ],
      };
    }

    const mutates =
      event.toolName === "edit" ||
      event.toolName === "batch_edit" ||
      event.toolName === "write";
    if (!mutates || event.isError) return;

    const input = event.input as { path?: string };
    if (!input.path) return;
    const abs = path.resolve(ctx.cwd, input.path);

    let source: string;
    try {
      source = fs.readFileSync(abs, "utf8");
    } catch {
      return;
    }

    // JSON: exact, cheap, no grammar needed.
    if (abs.endsWith(".json")) {
      try {
        JSON.parse(source);
      } catch (e: unknown) {
        return {
          content: [
            ...event.content,
            {
              type: "text" as const,
              text: `⚠ syntax check: ${input.path} is no longer valid JSON (${(e as Error).message}). Fix it before proceeding.`,
            },
          ],
        };
      }
      return;
    }

    // Lua and Luau: compiled the way Roblox Studio would load them, and a
    // clean result is said too, so the model knows the check exists and
    // stops counting brackets with scripts of its own.
    const dialect = luaDialectFor(abs);
    if (dialect) {
      const check = await checkLuaSource(source, dialect);
      if (check == null) return;
      return {
        content: [
          ...event.content,
          { type: "text" as const, text: luaCheckLine(input.path, check) },
        ],
      };
    }

    const lang = langForFile(abs);
    if (!lang) return;

    let errors;
    try {
      errors = findSyntaxErrors(lang, source);
    } catch {
      return; // never let the checker break the tool result
    }
    if (errors.length === 0) return;

    const details = errors
      .map((e) => `  line ${e.line}: ${e.snippet}`)
      .join("\n");
    return {
      content: [
        ...event.content,
        {
          type: "text" as const,
          text:
            `⚠ syntax check: ${input.path} has ${errors.length} parse error(s) after this change:\n${details}\n` +
            `Fix the syntax before doing anything else.`,
        },
      ],
    };
  }
}

/** The line a Lua write gets: its errors, or that it compiles and nothing ran. */
export function luaCheckLine(file: string, check: LuaCheck): string {
  if (check.unsupported != null)
    return `syntax check: ${file} uses syntax this checker does not cover (${check.unsupported}), so it was not checked. Do not call it checked.`;
  if (check.errors.length === 0)
    return `✓ syntax check: ${file} compiles (${check.checker}). This compile is the syntax check: do not look for, install or write another. Compiled is not tested: nothing was run.`;
  const details = check.errors
    .map((e) => `  line ${e.line}: ${e.message}`)
    .join("\n");
  return (
    `⚠ syntax check: ${file} does not compile (${check.checker}):\n${details}\n` +
    `Fix the syntax before doing anything else.`
  );
}

export const LUA_NOTE_TYPE = "abacusai-bot:lua-check";

/** Once per turn that touches Lua, so the model knows before its first write. */
export const LUA_NOTE = [
  "<system_reminder>",
  "Lua and Luau: every write or edit of a .lua or .luau file is compiled with the Luau compiler and the result says whether it compiles; present_deliverable compiles scripts again (inside .rbxmx/.rbxlx too). That compile is the syntax check: do not look for, install or write another (counting brackets or `end`s is not one). A script that compiles is not tested: never say it was tested or works, since nothing here runs it in Studio or a game.",
  "</system_reminder>",
].join("\n");

/** A user's message about Lua work: the language, Roblox, or a script or place file. */
const LUA_TOPIC = /\blua(?:u)?\b|\broblox\b|\.(?:lua|luau|rbxlx?|rbxmx?)\b/i;
/** A tool call that names a Lua script or Roblox place or model file. */
const LUA_FILE = /\.(?:lua|luau|rbxlx?|rbxmx?)\b/i;

const WRITTEN_LUA = [
  // > file.lua, >> file.lua, cat > "file.luau" <<EOF
  />>?\s*["']?([^\s"'|;&<>()]+\.luau?)\b/gi,
  // tee [-a] file.lua
  /\btee\s+(?:-a\s+)?["']?([^\s"'|;&<>()]+\.luau?)\b/gi,
  // Python's open("file.lua", "w"), Node's writeFileSync("file.lua", ...)
  /\bopen\(\s*["']([^"']+\.luau?)["']\s*,\s*["'][wa]/gi,
  /\bwriteFileSync\(\s*["']([^"']+\.luau?)["']/gi,
];

/** The Lua and Luau files a shell command writes by name, at most five. */
export function luaFilesWrittenBy(command: string): string[] {
  const files = new Set<string>();
  for (const pattern of WRITTEN_LUA)
    for (const match of command.matchAll(pattern))
      if (match[1]) files.add(match[1]);
  return [...files].slice(0, 5);
}
