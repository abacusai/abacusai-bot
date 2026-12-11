/**
 * A picture of an artifact for its card on the Artifacts page: a web page
 * drawn as it opens, and a document or deck the app printed drawn from the
 * HTML it keeps beside the file (page 1, slide 1). Drawn one at a time in a
 * hidden, sealed window, kept under the app's home by path, time and size,
 * so a card that comes back on screen costs nothing.
 */
import crypto from "node:crypto";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { BrowserWindow, session, type Session } from "electron";

import { abacusBotHome } from "../../paths";
import { isInsideRoot } from "../browser/local-preview-file";
import { openHostFile } from "../workspace/host-path";

/** The width a card shows; twice its CSS size on a 2x screen. */
const OUT_WIDTH = 480;
/** The longest a page may take to load, or a capture to come back. */
const LOAD_MS = 6_000;
/** The longest a page's fonts may take before it is drawn as it is. */
const FONTS_MS = 1_500;
/** A beat after the fonts for the first paint. */
const SETTLE_MS = 400;
/** Pictures kept on disk; the oldest go first. */
const KEEP = 400;
/** A card's name is cut to this many characters. */
const TITLE_MAX = 120;
/** A title is looked for in the page's first bytes only. */
const TITLE_SCAN_BYTES = 256 * 1024;
/** JPEG quality for a card picture. */
const JPEG_QUALITY = 82;

export const thumbnailDir = (): string =>
  path.join(abacusBotHome(), "cache", "thumbnails");

/** A changed file is a new picture: the key is its path, time and size. */
export const thumbnailKey = (
  realFile: string,
  mtimeMs: number,
  size: number
): string =>
  crypto
    .createHash("sha256")
    .update(`${realFile}\0${Math.round(mtimeMs)}\0${size}`)
    .digest("hex")
    .slice(0, 40);

const exists = (file: string): Promise<boolean> =>
  fs
    .stat(file)
    .then((stat) => stat.isFile())
    .catch(() => false);

/**
 * The page to draw and its window size: a web page itself; a PDF, Word file
 * or deck the app made, from its kept source (<name>-source/<name>.print.html
 * or .html, or <name>-deck/deck.html). Anything else has no picture.
 */
export const pageToDraw = async (
  realFile: string
): Promise<{ page: string; width: number; height: number } | null> => {
  const ext = path.extname(realFile).toLowerCase();
  if (ext === ".html" || ext === ".htm")
    return { page: realFile, width: 1280, height: 800 };
  if (ext !== ".pdf" && ext !== ".pptx" && ext !== ".docx") return null;
  const dir = path.dirname(realFile);
  const base = path.basename(realFile, path.extname(realFile));
  const deck = path.join(dir, `${base}-deck`, "deck.html");
  if (await exists(deck)) return { page: deck, width: 1280, height: 800 };
  for (const name of [`${base}.print.html`, `${base}.html`]) {
    const source = path.join(dir, `${base}-source`, name);
    // An A4 page is about 794 px wide: its top, at the card's 16:10.
    if (await exists(source)) return { page: source, width: 800, height: 500 };
  }
  return null;
};

/** The folder the page being drawn may read from (one draw at a time). */
let drawRoot: string | null = null;

/**
 * What a page being drawn may load: files in its own folder (never another
 * folder, nor a network share by file://host/...), inline data, and a few
 * font and library hosts.
 */
export const drawRequestAllowed = (
  root: string | null,
  url: string
): boolean => {
  if (/^(data|blob):/.test(url)) return true;
  if (
    /^https:\/\/(cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//.test(
      url
    )
  )
    return true;
  if (root == null) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "file:" || parsed.host !== "") return false;
  let file: string;
  try {
    file = fileURLToPath(parsed);
  } catch {
    return false;
  }
  if (file.startsWith("\\\\")) return false;
  try {
    file = realpathSync(file);
  } catch {
    // Not there: judged by the path as written.
  }
  return isInsideRoot(root, file);
};

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/**
 * What a page calls itself: its <title>, else its first heading. A card is
 * named by what the thing is ("La Cocina de Rosa"), not by the label it was
 * handed over with ("Designed PDF") or its file name.
 */
export const titleOfPage = (html: string): string | null => {
  const clean = (raw: string): string =>
    raw
      .replace(/<[^>]*>/g, " ")
      .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (all, code: string) => {
        if (!code.startsWith("#")) return ENTITIES[code.toLowerCase()] ?? all;
        const point =
          code[1]?.toLowerCase() === "x"
            ? Number.parseInt(code.slice(2), 16)
            : Number(code.slice(1));
        // Not a character (past U+10FFFF): left as written.
        return point <= 0x10ffff ? String.fromCodePoint(point) : all;
      })
      .replace(/\s+/g, " ")
      .trim();
  for (const pattern of [
    /<title[^>]*>([\s\S]*?)<\/title>/i,
    /<h1[^>]*>([\s\S]*?)<\/h1>/i,
  ]) {
    const found = pattern.exec(html)?.[1];
    const title = found == null ? "" : clean(found);
    if (title !== "") return title.slice(0, TITLE_MAX);
  }
  return null;
};

const readTitle = async (page: string): Promise<string | null> => {
  const handle = await fs.open(page, "r").catch(() => null);
  if (handle == null) return null;
  try {
    const buffer = Buffer.alloc(TITLE_SCAN_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return titleOfPage(buffer.subarray(0, bytesRead).toString("utf8"));
  } finally {
    await handle.close();
  }
};

/** One sealed session for every picture: see drawRequestAllowed. */
let sealed: Session | null = null;
const drawSession = (): Session => {
  if (sealed != null) return sealed;
  const ses = session.fromPartition("artifact-thumbnails");
  ses.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !drawRequestAllowed(drawRoot, details.url) });
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  );
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  sealed = ses;
  return ses;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A picture; "blank" when the page loaded and drew nothing (not drawn again
 * until it changes); null when it could not be drawn this time (it did not
 * load or answer in time, or failed), asked again next time.
 */
type Drawn = Buffer | "blank" | null;

const draw = async (target: {
  page: string;
  width: number;
  height: number;
}): Promise<Drawn> => {
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: target.width,
    height: target.height,
    webPreferences: {
      session: drawSession(),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      disableDialogs: true,
      backgroundThrottling: false,
    },
  });
  drawRoot = (() => {
    try {
      return realpathSync(path.dirname(target.page));
    } catch {
      return path.dirname(target.page);
    }
  })();
  const contents = win.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  try {
    // A load that failed may still have drawn (a page whose script threw);
    // one that ran out of time is asked again next time.
    const loaded = await Promise.race([
      win.loadFile(target.page).then(
        () => true,
        () => true
      ),
      sleep(LOAD_MS).then(() => false),
    ]);
    if (!loaded) return null;
    // Fonts and a first paint; a page that never settles is drawn as it is.
    await Promise.race([
      contents
        .executeJavaScript("document.fonts.ready.then(() => true)")
        .catch(() => undefined),
      sleep(FONTS_MS),
    ]);
    await sleep(SETTLE_MS);
    // A renderer that never answers must not hold the queue.
    const image = await Promise.race([
      contents.capturePage(),
      sleep(LOAD_MS).then(() => null),
    ]);
    if (image == null) return null;
    if (image.isEmpty()) return "blank";
    return image
      .resize({ width: OUT_WIDTH, quality: "good" })
      .toJPEG(JPEG_QUALITY);
  } catch {
    return null;
  } finally {
    if (!win.isDestroyed()) win.destroy();
    drawRoot = null;
    await drawSession()
      .clearStorageData()
      .catch(() => undefined);
  }
};

/** The oldest pictures go past the keep limit. */
const prune = async (dir: string): Promise<void> => {
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  if (names.length <= KEEP) return;
  const dated = await Promise.all(
    names.map(async (name) => ({
      name,
      at: (await fs.stat(path.join(dir, name)).catch(() => null))?.mtimeMs ?? 0,
    }))
  );
  for (const { name } of dated
    .toSorted((a, b) => a.at - b.at)
    .slice(0, names.length - KEEP))
    await fs.rm(path.join(dir, name), { force: true });
};

/** Pictures are drawn one at a time: a page of cards must not open twenty windows. */
let queue: Promise<unknown> = Promise.resolve();
const inFlight = new Map<string, Promise<string | null>>();

/**
 * The picture for a file as a data URL, or null when it has none (a kind
 * with no page to draw, or a page that drew nothing).
 */
export const artifactThumbnail = async (
  filePath: string,
  hostRoot: string
): Promise<{ dataUrl: string | null }> => {
  const file = await openHostFile(filePath, hostRoot);
  if (file.ok === false) throw new Error(file.error);
  const target = await pageToDraw(file.realFile);
  if (target == null) return { dataUrl: null };
  return { dataUrl: await picture(file.realFile, file.stat, target) };
};

/** Titles read, by the page drawn and its time and size. */
const titles = new Map<string, string | null>();
/** Titles read at once: a library of pages is read a few files at a time. */
const TITLE_READERS = 8;

const titleOf = async (filePath: string, hostRoot: string) => {
  const file = await openHostFile(filePath, hostRoot);
  if (file.ok === false) return null;
  const target = await pageToDraw(file.realFile);
  if (target == null) return null;
  const source =
    target.page === file.realFile
      ? file.stat
      : await fs.stat(target.page).catch(() => null);
  if (source == null) return null;
  const key = `${target.page}\0${source.mtimeMs}\0${source.size}`;
  if (titles.has(key)) return titles.get(key) ?? null;
  const title = await readTitle(target.page).catch(() => null);
  titles.set(key, title);
  return title;
};

/**
 * What each file calls itself (see titleOfPage), in order; null for one with
 * no page, or none named. One call for a whole page of cards: the name a card
 * shows is the one search finds.
 */
export const artifactTitles = async (
  files: ReadonlyArray<{ filePath: string; hostRoot: string }>
): Promise<Array<string | null>> => {
  const out: Array<string | null> = files.map(() => null);
  let next = 0;
  const reader = async () => {
    while (next < files.length) {
      const index = next++;
      const { filePath, hostRoot } = files[index]!;
      out[index] = await titleOf(filePath, hostRoot).catch(() => null);
    }
  };
  await Promise.all(Array.from({ length: TITLE_READERS }, reader));
  return out;
};

const picture = async (
  realFile: string,
  stat: { mtimeMs: number; size: number },
  target: { page: string; width: number; height: number }
): Promise<string | null> => {
  // The source can change without the file (a "Try another look"): both count.
  const sourceStat =
    target.page === realFile ? stat : await fs.stat(target.page);
  const key = thumbnailKey(
    `${realFile}\0${target.page}`,
    Math.max(stat.mtimeMs, sourceStat.mtimeMs),
    stat.size + sourceStat.size
  );
  const dir = thumbnailDir();
  const cached = path.join(dir, `${key}.jpg`);
  const blank = path.join(dir, `${key}.none`);
  const hit = await fs.readFile(cached).catch(() => null);
  if (hit != null) {
    // Used again: kept over pictures nobody looks at (prune drops the oldest).
    const now = new Date();
    void fs.utimes(cached, now, now).catch(() => undefined);
    return `data:image/jpeg;base64,${hit.toString("base64")}`;
  }
  // A page that drew nothing is not drawn again until it changes.
  if (await exists(blank)) return null;
  const running = inFlight.get(key);
  if (running != null) return running;
  const job = (async () => {
    const turn = queue.then(() => draw(target));
    queue = turn.catch(() => undefined);
    const jpeg = await turn;
    if (jpeg == null) return null;
    await fs.mkdir(dir, { recursive: true });
    if (jpeg === "blank") {
      await fs.writeFile(blank, "").catch(() => undefined);
      return null;
    }
    await fs.writeFile(cached, jpeg);
    void prune(dir);
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
};
