import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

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

export interface PageAccess {
  root: string;
  denied?: (file: string) => boolean;
}

/** Validate a path and every link from the authorized root before reading. */
export const safePageFile = async (
  file: string,
  { root, denied }: PageAccess = { root: path.dirname(path.resolve(file)) }
): Promise<string | null> => {
  const real = await containedPath(root, file, denied);
  if (real == null) return null;
  const stat = await fs.promises.stat(real).catch(() => null);
  return stat?.isFile() === true && stat.size <= MAX_FILE_BYTES ? real : null;
};

/** Resolve links as the browser does, including directory URLs and <base>. */
export const pageHash = async (
  file: string,
  access: PageAccess = { root: path.dirname(path.resolve(file)) },
  url: string | null = null,
  signal?: AbortSignal
): Promise<string | null> => {
  const entry = await safePageFile(file, access);
  if (entry == null || signal?.aborted) return null;
  const html = await fs.promises.readFile(entry, { signal }).catch(() => null);
  if (html == null) return null;
  const hash = createHash("sha256").update(html);
  const source = html.toString("utf8");
  const document = url == null ? pathToFileURL(file) : new URL(url);
  const baseHref = /<base\b[^>]*?\bhref\s*=\s*["']([^"']*)["']/i.exec(
    source
  )?.[1];
  const base =
    baseHref != null && URL.canParse(baseHref, document)
      ? new URL(baseHref, document)
      : document;
  const refs = new Set<string>();
  const tag = /<(?:link|script)\b[^>]*?\b(?:href|src)\s*=\s*["']([^"']+)["']/gi;
  for (const match of source.matchAll(tag)) {
    const ref = match[1]!.trim();
    if (!URL.canParse(ref, base)) continue;
    const resource = new URL(ref, base);
    if (
      resource.origin !== document.origin ||
      resource.protocol !== document.protocol ||
      resource.host !== document.host
    )
      continue;
    try {
      const full =
        url == null
          ? fileURLToPath(resource)
          : path.resolve(
              access.root,
              "." + decodeURIComponent(resource.pathname)
            );
      refs.add(full);
    } catch {
      // Malformed escapes do not name a local dependency.
    }
    if (refs.size >= MAX_FILES) break;
  }
  for (const full of refs) {
    if (signal?.aborted) return null;
    const real = await safePageFile(full, access);
    const body =
      real == null
        ? null
        : await fs.promises.readFile(real, { signal }).catch(() => null);
    hash.update(`\0${full}\0`).update(body == null ? "absent" : "present");
    if (body != null) hash.update(body);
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
          `${label}: Game observations: ${played} Summarize the keys tried and their effects in the conversation language.`,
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
