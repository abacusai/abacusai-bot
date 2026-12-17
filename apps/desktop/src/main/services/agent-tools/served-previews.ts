/**
 * The directories `serve` handed out, remembered across restarts. A served
 * page lives only as long as this process, but its URL lives on in the chat's
 * files card, the pane's tabs and the agent's next turn: after a restart (an
 * update installs itself by restarting) that URL answered nothing and the
 * app read as broken. So the port each directory was served on is kept on
 * disk, serving a directory again takes the same port, and opening a URL
 * whose server is down brings its directory back up first.
 */
import fs from "fs";
import path from "path";

import { writeFileAtomicSync } from "@abacus-ai/agent/atomic-file";
import { isLoopbackUrl } from "@abacus-ai/agent/deliverable-url";

import { abacusBotHome } from "../../paths";
import {
  listServed,
  serveDirectory,
  stopDirectory,
  type ServedDirectory,
} from "./static-server";

const SERVED_PREVIEWS_FILE = "served-previews.json";
/** Directories remembered, the least recently served dropped first. */
const MAX_SERVED_PREVIEWS = 200;

interface ServedPreview {
  directory: string;
  port: number;
}

const storePath = (): string =>
  path.join(abacusBotHome(), SERVED_PREVIEWS_FILE);

const isServedPreview = (value: unknown): value is ServedPreview => {
  const entry = value as Partial<ServedPreview> | null;
  return (
    typeof entry?.directory === "string" &&
    typeof entry.port === "number" &&
    Number.isInteger(entry.port) &&
    entry.port > 0
  );
};

/** Oldest first. A file that is missing means nothing was served yet. */
const readPreviews = (): ServedPreview[] => {
  let raw: string;
  try {
    raw = fs.readFileSync(storePath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return parsePreviews(raw);
};

const parsePreviews = (raw: string): ServedPreview[] => {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isServedPreview) : [];
  } catch (error) {
    // Only a memory of URLs: unreadable, it is started over, not fatal.
    console.error(
      `[serve] ${SERVED_PREVIEWS_FILE} is unreadable, starting over: ${(error as Error).message}`
    );
    return [];
  }
};

/** One snapshot for a gallery scan, including ports remembered across restarts. */
export const previewDirectories = async (): Promise<Map<number, string>> => {
  const raw = await fs.promises
    .readFile(storePath(), "utf8")
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "[]";
      throw error;
    });
  return new Map(
    [...parsePreviews(raw), ...listServed()].map(({ port, directory }) => [
      port,
      directory,
    ])
  );
};

/** Decode the URL once and reject anything outside the served directory. */
export const previewPathIn = (dir: string, target: string) => {
  let entry: string;
  try {
    entry = decodeURIComponent(new URL(target).pathname).replace(/^\/+/, "");
  } catch {
    return null;
  }
  if (
    /[\0\\]/.test(entry) ||
    entry.split("/").some((part) => part === ".." || /^[a-z]:/i.test(part))
  )
    return null;
  const full = path.resolve(dir, entry);
  const rel = path.relative(dir, full);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel))
    return null;
  return { dir, entry, full };
};

const writePreviews = (previews: ServedPreview[]): void => {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  writeFileAtomicSync(
    storePath(),
    `${JSON.stringify(previews.slice(-MAX_SERVED_PREVIEWS), null, 2)}\n`
  );
};

/** `directory` is now served on `port`: the newest entry, and the only one for either. */
const remember = (directory: string, port: number): void => {
  const others = readPreviews().filter(
    (entry) => entry.directory !== directory && entry.port !== port
  );
  writePreviews([...others, { directory, port }]);
};

/** Serves `directory` on the port it had before, if it had one, and remembers it. */
export const servePreview = async (
  directory: string
): Promise<ServedDirectory> => {
  const root = path.resolve(directory);
  const before = readPreviews().find((entry) => entry.directory === root);
  const served = await serveDirectory(root, before?.port);
  if (before?.port !== served.port) remember(served.directory, served.port);
  return served;
};

/** Stops serving `directory` and forgets it: its URL is meant to be dead now. */
export const stopPreview = (directory: string): boolean => {
  const root = path.resolve(directory);
  const stopped = stopDirectory(root);
  const previews = readPreviews();
  const kept = previews.filter((entry) => entry.directory !== root);
  if (kept.length !== previews.length) writePreviews(kept);
  return stopped;
};

/**
 * The URL to open for `url`. A loopback URL whose port a served directory
 * had, and that nothing of ours serves now, gets that directory served again
 * first; on another port if something else took this one, and the URL then
 * names that port. Any other URL is returned as it is. A directory that is
 * gone (or empty) is forgotten: there is nothing left to bring back.
 */
export const revivePreview = async (url: string): Promise<string> => {
  if (!isLoopbackUrl(url)) return url;
  const parsed = new URL(url);
  const port = Number(parsed.port);
  if (port === 0 || listServed().some((served) => served.port === port))
    return url;
  const known = readPreviews().find((entry) => entry.port === port);
  if (known == null) return url;

  let served: ServedDirectory;
  try {
    served = await serveDirectory(known.directory, port);
  } catch (error) {
    console.warn(
      `[serve] could not bring a served directory back: ${(error as Error).message}`
    );
    writePreviews(readPreviews().filter((entry) => entry.port !== port));
    return url;
  }
  if (served.port === port) return url;
  remember(served.directory, served.port);
  parsed.port = String(served.port);
  return parsed.href;
};

/** The directory a loopback `url` was served from, if `serve` handed it out. */
export const previewDirectory = (url: string): string | null => {
  if (!isLoopbackUrl(url)) return null;
  const port = Number(new URL(url).port);
  return (
    listServed().find((served) => served.port === port)?.directory ??
    readPreviews().find((entry) => entry.port === port)?.directory ??
    null
  );
};

/** The folder `serve` is serving on `url`'s loopback port right now, or null. */
export const servedDirectoryNow = (url: string): string | null => {
  if (!isLoopbackUrl(url)) return null;
  const port = Number(new URL(url).port);
  return listServed().find((served) => served.port === port)?.directory ?? null;
};

/**
 * Whether `url` is a page `serve` is serving right now: a static server over
 * the agent's own folder, on loopback. The agent's browser may open it to
 * check its own work, whether or not the user wrote the address.
 */
export const isServedNow = (url: string): boolean =>
  servedDirectoryNow(url) != null;

/**
 * The URL a folder `serve` is serving right now shows `file` at (the deepest
 * such folder), or null: where the chat preview may have kept its rows.
 */
export const servedUrlOf = (file: string): string | null => {
  const at = path.resolve(file);
  const served = listServed()
    .filter((s) => at.startsWith(`${path.resolve(s.directory)}${path.sep}`))
    .sort((a, b) => b.directory.length - a.directory.length)[0];
  if (served == null) return null;
  const rel = path
    .relative(path.resolve(served.directory), at)
    .split(path.sep)
    .map(encodeURIComponent)
    .join("/");
  // The served URL's own host: the preview's storage is per origin.
  return new URL(rel, `${new URL(served.url).origin}/`).href;
};
