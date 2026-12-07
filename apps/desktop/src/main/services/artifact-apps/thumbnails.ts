/**
 * A picture of an artifact for its card on the Artifacts page: a web page
 * drawn as it opens, and a document or deck the app printed drawn from the
 * HTML it keeps beside the file (page 1, slide 1). Drawn one at a time in a
 * hidden, sealed window, kept under the app's home by path, time and size,
 * so a card that comes back on screen costs nothing.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { BrowserWindow, session, type Session } from "electron";

import { abacusBotHome } from "../../paths";
import { openHostFile } from "../workspace/host-path";

/** The width a card shows; twice its CSS size on a 2x screen. */
const OUT_WIDTH = 480;
const LOAD_MS = 6_000;
const SETTLE_MS = 400;
const KEEP = 400;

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

/** One sealed session for every picture: local files and a few font and library hosts only. */
let sealed: Session | null = null;
const drawSession = (): Session => {
  if (sealed != null) return sealed;
  const ses = session.fromPartition("artifact-thumbnails");
  const ALLOWED =
    /^https:\/\/(cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//;
  ses.webRequest.onBeforeRequest((details, callback) => {
    const local = /^(file|data|blob):/.test(details.url);
    callback({ cancel: !local && !ALLOWED.test(details.url) });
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

const draw = async (target: {
  page: string;
  width: number;
  height: number;
}): Promise<Buffer | null> => {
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
  const contents = win.webContents;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  try {
    await Promise.race([
      win.loadFile(target.page).catch(() => undefined),
      sleep(LOAD_MS),
    ]);
    // Fonts and a first paint; a page that never settles is drawn as it is.
    await Promise.race([
      contents
        .executeJavaScript("document.fonts.ready.then(() => true)")
        .catch(() => undefined),
      sleep(1_500),
    ]);
    await sleep(SETTLE_MS);
    const image = await contents.capturePage();
    if (image.isEmpty()) return null;
    return image.resize({ width: OUT_WIDTH, quality: "good" }).toJPEG(82);
  } catch {
    return null;
  } finally {
    if (!win.isDestroyed()) win.destroy();
    void drawSession()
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
): Promise<string | null> => {
  const file = await openHostFile(filePath, hostRoot);
  if (file.ok === false) throw new Error(file.error);
  const { realFile, stat } = file;
  const target = await pageToDraw(realFile);
  if (target == null) return null;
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
  const hit = await fs.readFile(cached).catch(() => null);
  if (hit != null) return `data:image/jpeg;base64,${hit.toString("base64")}`;
  const running = inFlight.get(key);
  if (running != null) return running;
  const job = (async () => {
    const turn = queue.then(() => draw(target));
    queue = turn.catch(() => undefined);
    const jpeg = await turn;
    if (jpeg == null) return null;
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(cached, jpeg);
    void prune(dir);
    return `data:image/jpeg;base64,${jpeg.toString("base64")}`;
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
};
