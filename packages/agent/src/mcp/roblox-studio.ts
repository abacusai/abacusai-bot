/**
 * What the agent adds to Roblox Studio's own MCP server.
 *
 * The mode a call needs: Studio answers a call for a datamodel its mode does
 * not have ("Server datamodel is not available in Edit mode") with that line
 * alone, and models retried the same play-mode check in Edit mode again and
 * again. studioModeHint adds what the mode is and the one step that changes it.
 *
 * push_script, a script file on this computer into the open place without
 * its text passing through the model. Studio's own server has no "upload a
 * file" tool, so a model with a long script on disk retyped it into
 * execute_luau calls a few kilobytes at a time, by hand: pieces went missing,
 * hand-made base64 came out corrupt, and a 200 KB installer cost hundreds of
 * calls. Here the agent reads the file itself and sends it through
 * execute_luau in pieces it encodes, then checks that Studio holds exactly
 * those bytes before it sets the script's Source.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ROBLOX_STUDIO_AGENT_TOOLS } from "@abacus-ai/connectors/registry";

/** The tool as its route names it; the model sees it as roblox-studio_push_script. */
export const ROBLOX_PUSH_TOOL = ROBLOX_STUDIO_AGENT_TOOLS[0];

/** Studio's own server, by its connector id. */
export const ROBLOX_STUDIO_SERVER = "roblox-studio";

/** The Studio tool every piece goes through. */
const EXECUTE = "execute_luau";

/**
 * Bytes of script per execute_luau call. Studio runs calls of 30 KB and more;
 * pieces stay well under that, and a long file only takes more calls, none
 * of them the model's.
 */
export const PIECE_BYTES = 12_000;

/** One file at most; a script this size is already far past a normal one. */
const MAX_FILE_BYTES = 1024 * 1024;

/** Files per call. */
const MAX_FILES = 50;

/** Where Studio keeps pieces between calls (execute_luau shares `_G`). */
const STORE = "__abacusPush";

export const SCRIPT_CLASSES = ["Script", "LocalScript", "ModuleScript"];

export const pushScriptTool = {
  name: ROBLOX_PUSH_TOOL,
  description:
    "Put script files from the workspace into the open place as each script's full Source, verified byte for byte, " +
    "any length in one call; creates missing scripts and folders. Use it for any script that is already a file; " +
    "never copy a file's text into execute_luau or multi_edit. Needs Edit mode.",
  inputSchema: {
    type: "object",
    properties: {
      files: {
        type: "array",
        minItems: 1,
        maxItems: MAX_FILES,
        items: {
          type: "object",
          properties: {
            path: { type: "string" },
            target: {
              type: "string",
              description:
                "Dot path from a service, e.g. ServerScriptService.Combat.Sword",
            },
            class_name: {
              type: "string",
              enum: SCRIPT_CLASSES,
              description:
                "For a new script; *.server.luau / *.client.luau imply it",
            },
          },
          required: ["path", "target"],
        },
      },
      studio_id: { type: "string" },
    },
    required: ["files"],
  },
  annotations: { readOnlyHint: false, destructiveHint: true },
};

type CallResult = { text: string; isError: boolean };

/** One call to Studio's server. */
export type StudioCall = (
  tool: string,
  args: Record<string, unknown>,
  signal?: AbortSignal
) => Promise<CallResult>;

class PushError extends Error {}

/**
 * The string as a Luau long-bracket literal: no escapes to get wrong, at a
 * level the text cannot close early. The newline after the opening bracket
 * is dropped by Luau, so a text that starts with one keeps it.
 */
export const luauLongString = (text: string): string => {
  let level = 0;
  for (;;) {
    const close = `]${"=".repeat(level)}]`;
    // The text may not hold the closer, nor end in a part of it that the
    // closer completes ("…]=" before "]==]").
    if ((text + close).indexOf(close) === text.length) break;
    level++;
  }
  const eq = "=".repeat(level);
  return `[${eq}[\n${text}]${eq}]`;
};

/** The text cut into pieces of at most `max` UTF-8 bytes, never inside a character. */
export const utf8Pieces = (text: string, max = PIECE_BYTES): string[] => {
  const bytes = Buffer.from(text, "utf8");
  const pieces: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(start + max, bytes.length);
    // A continuation byte (10xxxxxx) is the middle of a character.
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    pieces.push(bytes.subarray(start, end).toString("utf8"));
    start = end;
  }
  return pieces;
};

/** The checksum Studio recomputes: a polynomial over the bytes, mod 2^31 - 1. */
export const sourceChecksum = (text: string): number => {
  let hash = 0;
  for (const byte of Buffer.from(text, "utf8"))
    hash = (hash * 31 + byte) % 2147483647;
  return hash;
};

/**
 * The file's text as Luau will hold it: a long bracket turns every line
 * ending into "\n", so the bytes checked are the ones Studio gets. A leading
 * byte-order mark is not part of a script.
 */
export const normalizeSource = (text: string): string =>
  text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");

/** The class a file named the Rojo way says it is, else null. */
export const classFromFileName = (file: string): string | null => {
  const base = path.basename(file).toLowerCase();
  if (/\.server\.luau?$/.test(base)) return "Script";
  if (/\.client\.luau?$/.test(base)) return "LocalScript";
  return null;
};

/** A dot path as names; a leading `game.` is the DataModel itself. */
export const targetSegments = (target: string): string[] => {
  const segments = target
    .trim()
    .split(".")
    .map((segment) => segment.trim());
  if (segments[0] === "game") segments.shift();
  return segments;
};

const luauString = (value: string): string => JSON.stringify(value);

/** The call that keeps one piece: the first starts the push's buffer. */
export const pieceCode = (id: string, index: number, piece: string): string =>
  [
    `local store = _G.${STORE}`,
    index === 0
      ? `if store == nil then store = {} _G.${STORE} = store end store[${luauString(id)}] = {}`
      : "",
    `local buffer = store and store[${luauString(id)}]`,
    `if buffer == nil or #buffer ~= ${index} then error("piece ${index + 1} arrived out of order", 0) end`,
    `table.insert(buffer, ${luauLongString(piece)})`,
    `return "kept piece ${index + 1}"`,
  ]
    .filter((line) => line.length > 0)
    .join("\n");

/**
 * The last call: join the pieces, check them against the file, find or make
 * the script, and set its Source; the answer says what is there now.
 */
export const finishCode = (options: {
  id: string;
  pieces: number;
  bytes: number;
  checksum: number;
  segments: readonly string[];
  className: string | null;
}): string =>
  [
    `local id = ${luauString(options.id)}`,
    `local store = _G.${STORE}`,
    "local buffer = store and store[id]",
    "if store then store[id] = nil end",
    `if buffer == nil or #buffer ~= ${options.pieces} then error("Studio kept " .. (buffer and #buffer or 0) .. " of ${options.pieces} pieces", 0) end`,
    "local source = table.concat(buffer)",
    `if #source ~= ${options.bytes} then error("Studio got " .. #source .. " of ${options.bytes} bytes", 0) end`,
    "local hash = 0",
    "for i = 1, #source do hash = (hash * 31 + string.byte(source, i)) % 2147483647 end",
    `if hash ~= ${options.checksum} then error("the text Studio got differs from the file", 0) end`,
    `local names = {${options.segments.map(luauString).join(", ")}}`,
    "local ok, parent = pcall(function() return game:GetService(names[1]) end)",
    "if not ok or parent == nil then parent = game:FindFirstChild(names[1]) end",
    `if parent == nil then error(names[1] .. " is not a service in this place", 0) end`,
    "for i = 2, #names - 1 do",
    "  local child = parent:FindFirstChild(names[i])",
    '  if child == nil then child = Instance.new("Folder") child.Name = names[i] child.Parent = parent end',
    "  parent = child",
    "end",
    "local name = names[#names]",
    `local className = ${options.className == null ? "nil" : luauString(options.className)}`,
    "local target = parent:FindFirstChild(name)",
    "local created = false",
    "if target ~= nil then",
    '  if not target:IsA("LuaSourceContainer") then error(target:GetFullName() .. " is a " .. target.ClassName .. ", not a script", 0) end',
    '  if className ~= nil and target.ClassName ~= className then error(target:GetFullName() .. " is a " .. target.ClassName .. ", not a " .. className .. ": pass class_name " .. target.ClassName .. " or another target", 0) end',
    "else",
    '  if className == nil then error(name .. " does not exist yet: pass class_name (Script, LocalScript or ModuleScript)", 0) end',
    "  target = Instance.new(className)",
    "  target.Name = name",
    "  created = true",
    "end",
    "target.Source = source",
    "if target.Source ~= source then",
    '  local editor = game:GetService("ScriptEditorService")',
    "  pcall(function() editor:UpdateSourceAsync(target, function() return source end) end)",
    "end",
    "if created then target.Parent = parent end",
    'if target.Source ~= source then error("Studio did not take the new Source for " .. target:GetFullName(), 0) end',
    `return "pushed " .. target:GetFullName() .. " (" .. target.ClassName .. ", ${options.bytes} bytes, " .. (created and "new" or "replaced") .. ")"`,
  ].join("\n");

/** A file inside the workspace, read as text, or a reason the model can act on. */
const readScriptFile = (workspace: string, raw: string): string => {
  let real: string;
  let root: string;
  try {
    root = fs.realpathSync(workspace);
    real = fs.realpathSync(path.resolve(root, raw));
  } catch {
    throw new PushError(`${raw}: no such file`);
  }
  const relative = path.relative(root, real);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw new PushError(
      `${raw} is outside the workspace: copy it into the workspace first`
    );
  const stat = fs.statSync(real);
  if (!stat.isFile()) throw new PushError(`${raw} is not a file`);
  if (stat.size > MAX_FILE_BYTES)
    throw new PushError(
      `${raw} is ${Math.round(stat.size / 1024)} KB, over the 1 MB a script file may be`
    );
  const text = fs.readFileSync(real, "utf8");
  if (text.includes("\0")) throw new PushError(`${raw} is not a text file`);
  return normalizeSource(text);
};

interface FileAsk {
  path: string;
  target: string;
  class_name?: string;
}

const asFiles = (value: unknown): FileAsk[] => {
  if (!Array.isArray(value) || value.length === 0)
    throw new PushError("files must list at least one {path, target}");
  if (value.length > MAX_FILES)
    throw new PushError(`at most ${MAX_FILES} files per call`);
  return value.map((item, index) => {
    const record = (item ?? {}) as Record<string, unknown>;
    const file = record.path;
    const target = record.target;
    const className = record.class_name;
    if (typeof file !== "string" || file.length === 0)
      throw new PushError(`files[${index}] has no path`);
    if (typeof target !== "string" || targetSegments(target).length < 2)
      throw new PushError(
        `files[${index}].target must be a dot path from a service to the script, e.g. ServerScriptService.Main`
      );
    if (targetSegments(target).some((segment) => segment.length === 0))
      throw new PushError(`files[${index}].target has an empty name in it`);
    if (
      className != null &&
      (typeof className !== "string" || !SCRIPT_CLASSES.includes(className))
    )
      throw new PushError(
        `files[${index}].class_name must be Script, LocalScript or ModuleScript`
      );
    return {
      path: file,
      target,
      ...(typeof className === "string" ? { class_name: className } : {}),
    };
  });
};

/** Studio's answer cut to what the model needs. */
const brief = (text: string): string =>
  text.length > 400 ? `${text.slice(0, 400)}…` : text;

/**
 * Put each file into Studio. Each file stands alone: one that fails says why,
 * and the rest still go, except when Studio is in a playtest, which every
 * file would hit the same way.
 */
export async function pushScripts(
  call: StudioCall,
  params: Record<string, unknown>,
  workspace: string,
  signal?: AbortSignal
): Promise<CallResult> {
  let files: FileAsk[];
  try {
    files = asFiles(params.files);
  } catch (error) {
    return { text: `push_script: ${(error as Error).message}.`, isError: true };
  }
  const studio =
    typeof params.studio_id === "string" && params.studio_id.length > 0
      ? { studio_id: params.studio_id }
      : {};
  const run = async (code: string): Promise<CallResult> =>
    await call(EXECUTE, { code, datamodel_type: "Edit", ...studio }, signal);

  const lines: string[] = [];
  let failed = 0;
  for (const [index, file] of files.entries()) {
    if (signal?.aborted === true) {
      lines.push(`${file.path}: not sent (stopped)`);
      failed++;
      continue;
    }
    try {
      const source = readScriptFile(workspace, file.path);
      const id = randomBytes(6).toString("hex");
      const pieces = utf8Pieces(source);
      // An empty file is one empty piece, so the script is still made.
      if (pieces.length === 0) pieces.push("");
      for (const [at, piece] of pieces.entries()) {
        const kept = await run(pieceCode(id, at, piece));
        if (kept.isError || !kept.text.includes(`kept piece ${at + 1}`))
          throw new PushError(
            `Studio did not take piece ${at + 1} of ${pieces.length}: ${brief(kept.text)}`
          );
      }
      const done = await run(
        finishCode({
          id,
          pieces: pieces.length,
          bytes: Buffer.byteLength(source, "utf8"),
          checksum: sourceChecksum(source),
          segments: targetSegments(file.target),
          className: file.class_name ?? classFromFileName(file.path),
        })
      );
      const pushed = /pushed [^\n]*\)/.exec(done.text);
      if (done.isError || pushed == null) throw new PushError(brief(done.text));
      lines.push(`${file.path} → ${pushed[0]}`);
    } catch (error) {
      failed++;
      const reason = error instanceof Error ? error.message : String(error);
      lines.push(`${file.path}: FAILED, ${reason}`);
      // Studio in a playtest refuses every file the same way.
      if (/not available in Play mode/.test(reason)) {
        for (const rest of files.slice(index + 1))
          lines.push(`${rest.path}: not sent`);
        failed += files.length - index - 1;
        break;
      }
    }
  }
  const head =
    failed === 0
      ? `All ${files.length} file(s) are in Studio, byte for byte:`
      : `${files.length - failed} of ${files.length} file(s) are in Studio:`;
  return { text: [head, ...lines].join("\n"), isError: failed > 0 };
}

/**
 * The step after Studio refused a call for a datamodel its mode lacks, or
 * null for any other answer. Studio's word for the mode is taken as is.
 */
export const studioModeHint = (text: string): string | null => {
  const refused =
    /\b(Edit|Server|Client) datamodel is not available in (Edit|Play) mode/.exec(
      text
    );
  if (refused == null) return null;
  const [, wanted, mode] = refused;
  if (mode === "Edit")
    return (
      `Studio is in Edit mode, not a playtest, so only datamodel_type Edit exists now; a ${wanted} call ` +
      "cannot work until a playtest runs. Do not repeat this call as it is. To check the running game, start a " +
      "playtest with start_stop_play (is_start true), confirm it with get_studio_state, and make the check right " +
      "after; to read or change the place itself, use datamodel_type Edit."
    );
  return (
    "Studio is in a playtest (Play mode), so the Edit datamodel, the place itself, is not there until it stops. " +
    "Do not repeat this call as it is. To change or read the place, stop the playtest with start_stop_play " +
    "(is_start false) first; to look at the running game, use datamodel_type Server or Client."
  );
};
