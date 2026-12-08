import fs from "node:fs";
import path from "node:path";

import type { UIMessage } from "@abacus-ai/contract/contract";

import { chatWriteCalls } from "../agent-tools/site-pack";

/** A path as the system compares it: real (links, /tmp on macOS), case-folded on Windows. */
const realPath = (each: string): string => {
  const resolved = path.resolve(each);
  let at = resolved;
  try {
    at = fs.realpathSync.native(resolved);
  } catch {
    /* not there (any more): as written */
  }
  return process.platform === "win32" ? at.toLowerCase() : at;
};

/** The tools that make a file whole (an edit needs one already there). */
const CREATES = new Set(["write", "artifact"]);

/**
 * Whether a chat made `file` as a new file: born after the chat began
 * (`began`, ms), and either its file tools first wrote it whole (never
 * first an edit: that file was there before), or it is a copy of a file the
 * chat wrote in its own folder `cwd` (a shell copy to the Desktop). A file
 * of the user's own project the chat only edited, or only showed, is not
 * its: an edit keeps the file's birth time, and its first touch is an edit.
 */
export const chatMadeFile = async (
  messages: readonly UIMessage[],
  cwd: string,
  began: number,
  file: string
): Promise<boolean> => {
  const stat = await fs.promises.stat(file).catch(() => null);
  if (stat == null || !stat.isFile()) return false;
  // A second's slack for coarse clocks. A system that keeps no birth time
  // (0) proves nothing: nothing is the chat's there.
  if (!(stat.birthtimeMs > 0 && stat.birthtimeMs >= began - 1000)) return false;
  const wanted = realPath(file);
  const calls = chatWriteCalls(messages, cwd).map((call) => ({
    ...call,
    file: realPath(call.file),
  }));
  const first = calls.find((call) => call.file === wanted);
  if (first != null) return CREATES.has(first.tool);
  const home = realPath(cwd);
  let content: Buffer | null = null;
  for (const at of new Set(calls.map((call) => call.file))) {
    if (!at.startsWith(`${home}${path.sep}`)) continue;
    const size = (await fs.promises.stat(at).catch(() => null))?.size;
    if (size !== stat.size) continue;
    content ??= await fs.promises.readFile(file).catch(() => null);
    const other = await fs.promises.readFile(at).catch(() => null);
    if (content != null && other?.equals(content) === true) return true;
  }
  return false;
};
