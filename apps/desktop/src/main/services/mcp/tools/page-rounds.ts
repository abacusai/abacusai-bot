import { createHash } from "crypto";
import fs from "fs";
import path from "path";

import { containedPath } from "../../agent-tools/static-server";
import type { PageProblem } from "./page-look";

/**
 * What a page check says back to the model, round by round, and what counts
 * as "the same page" between rounds. No Electron here.
 */

/** Per chat and page: the content last looked at, what went back, how many rounds. */
export interface PageLookState {
  hash: string;
  sent: Set<string>;
  rounds: number;
  /** The turn the rounds were counted in: a new turn starts them again. */
  turn?: string | null;
}

/** A new turn's first look starts its rounds again: the two rounds are per turn. */
export const startPageLookTurn = (
  state: PageLookState,
  turn: string | null
): void => {
  if (turn == null || state.turn === turn) return;
  state.turn = turn;
  state.rounds = 0;
  state.sent.clear();
};

const MAX_FILES = 20;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

/**
 * The page and the stylesheets and scripts of its own that it names, hashed
 * together: a fix (or a new break) in style.css or app.js is a new page.
 * Null when the page itself cannot be read.
 */
export const pageHash = async (file: string): Promise<string | null> => {
  const html = await fs.promises.readFile(file).catch(() => null);
  if (html == null) return null;
  const hash = createHash("sha256").update(html);
  const dir = path.dirname(file);
  const refs = new Set<string>();
  const tag =
    /<(?:link|script)\b[^>]*?\b(?:href|src)\s*=\s*["']([^"'#?]+)[^"']*["']/gi;
  for (const match of html.toString("utf8").matchAll(tag)) {
    const ref = match[1]!.trim();
    // Remote, protocol-relative and inline sources are not the page's files.
    if (ref === "" || /^([a-z][a-z0-9+.-]*:|\/\/)/i.test(ref)) continue;
    refs.add(ref);
    if (refs.size >= MAX_FILES) break;
  }
  for (const ref of refs) {
    const full = path.resolve(dir, ref.replace(/^\/+/, ""));
    let body: Buffer | null = null;
    // Only a file really in the page's folder is opened: one outside it, or
    // reached through a link that leads out, is hashed as missing.
    const real = full.startsWith(dir + path.sep)
      ? await containedPath(dir, full)
      : null;
    if (real != null) {
      const stat = await fs.promises.stat(real).catch(() => null);
      if (stat?.isFile() && stat.size <= MAX_FILE_BYTES)
        body = await fs.promises.readFile(real).catch(() => null);
    }
    hash.update(`\0${ref}\0`).update(body ?? "missing");
  }
  return hash.digest("hex");
};

/**
 * The lines that go back with the hand-over. A problem goes back once to fix.
 * One still there after that fix, and everything left after two rounds, goes
 * back for the model to tell the user, not to keep editing for. Problems are
 * told apart by what they say (which control, which words, which width), not
 * only by kind.
 */
export const pageLookLines = (
  label: string,
  problems: readonly PageProblem[],
  state: PageLookState,
  /** A game on it was played (PageCheck.played): said whatever was found. */
  played?: string
): string[] => {
  const play =
    played == null
      ? []
      : [
          "",
          `${label}: the game was played. Tell the user this line as written: "${played}"`,
        ];
  if (problems.length === 0) {
    state.rounds = 0;
    state.sent.clear();
    return play;
  }
  state.rounds++;
  const tell =
    "Do not keep editing for these. In your reply, tell the user in one line what is left.";
  if (state.rounds > 2)
    return [
      ...play,
      "",
      `${label} is still not right after two rounds of fixes:`,
      ...problems.map((p) => `- ${p.text}`),
      tell,
    ];
  const fresh = problems.filter((p) => !state.sent.has(p.text));
  const still = problems.filter((p) => state.sent.has(p.text));
  for (const p of fresh) state.sent.add(p.text);
  const lines: string[] = [...play];
  if (fresh.length > 0)
    lines.push(
      "",
      `Looked at as a phone (390 px) and a desktop (1280 px) show it, ${label} has problems a person would hit:`,
      ...fresh.map((p) => `- ${p.text}`),
      "Fix only these, in place (do not rebuild the page), then present it again before you tell the user it is done."
    );
  if (still.length > 0)
    lines.push(
      "",
      `${label}, still there after your fix:`,
      ...still.map((p) => `- still: ${p.text}`),
      tell
    );
  return lines;
};
