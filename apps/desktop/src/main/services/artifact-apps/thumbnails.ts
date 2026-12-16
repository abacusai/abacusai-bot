/**
 * A picture of an artifact for its card on the Artifacts page: a web page
 * drawn as it opens, a document or deck the app printed drawn from the HTML
 * it keeps beside the file (page 1, slide 1), and an image scaled down to the
 * card. Drawn one at a time in a hidden, sealed window, newest ask first (a
 * card scrolled past is dropped), kept under the app's home by path, time
 * and size, and served to the page by URL (PICTURE_SCHEME), so a card that
 * comes back on screen costs nothing.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  BrowserWindow,
  nativeImage,
  net,
  protocol,
  session,
  type Session,
} from "electron";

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
/** A beat for the paint asked for before the capture. */
const PAINT_MS = 150;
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

/** Card pictures reach the page by URL, never as data in a reply. */
export const PICTURE_SCHEME = "abacus-picture";
const PICTURE_NAME = /^\/([0-9a-f]{40})\.jpg$/;
const pictureUrl = (key: string): string =>
  `${PICTURE_SCHEME}://card/${key}.jpg`;

/** Serves the kept pictures by name; nothing else. Call after ready. */
export const handlePictureScheme = (): void => {
  protocol.handle(PICTURE_SCHEME, (request) => {
    const name = PICTURE_NAME.exec(new URL(request.url).pathname)?.[0];
    return name == null
      ? new Response("Not found", { status: 404 })
      : net.fetch(pathToFileURL(path.join(thumbnailDir(), name)).href);
  });
};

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
 * The page to draw and its window size: a web page or an image itself; a
 * PDF, Word file or deck the app made, from its kept source (<name>-source/<name>.print.html
 * or .html, or <name>-deck/deck.html). Anything else has no picture.
 */
type Target = { page: string; width: number; height: number; image?: true };

/** Images a window shows; drawn at the card's 16:10, covering it. */
const IMAGE = /^\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/;

export const pageToDraw = async (realFile: string): Promise<Target | null> => {
  const ext = path.extname(realFile).toLowerCase();
  if (ext === ".html" || ext === ".htm")
    return { page: realFile, width: 1280, height: 800 };
  if (IMAGE.test(ext))
    return { page: realFile, width: 800, height: 500, image: true };
  if (ext !== ".pdf" && ext !== ".pptx" && ext !== ".docx") return null;
  const dir = path.dirname(realFile);
  const base = path.basename(realFile, path.extname(realFile));
  // A source is found by name beside the file: only one that really lies in
  // the file's own folder (not a link or junction out of it) is read or drawn.
  const inside = async (candidate: string): Promise<string | null> => {
    if (!(await exists(candidate))) return null;
    const [real, root] = await Promise.all([
      fs.realpath(candidate).catch(() => null),
      fs.realpath(dir).catch(() => null),
    ]);
    return real != null && root != null && isInsideRoot(root, real)
      ? real
      : null;
  };
  const deck = await inside(path.join(dir, `${base}-deck`, "deck.html"));
  if (deck != null) return { page: deck, width: 1280, height: 800 };
  // A form (pdf-agent) prints from <name>-source/document.html.
  for (const name of [`${base}.print.html`, `${base}.html`, "document.html"]) {
    const source = await inside(path.join(dir, `${base}-source`, name));
    // An A4 page is about 794 px wide: its top, at the card's 16:10.
    if (source != null) return { page: source, width: 800, height: 500 };
  }
  return null;
};

/** The folder the page being drawn may read from (one draw at a time). */
let drawRoot: string | null = null;

/**
 * What a page being drawn may load: files in its own folder (never another
 * folder, nor a network share by file://host/...), inline data, and a few
 * font and library hosts (the deck templates take their charts from
 * jsdelivr).
 */
export const drawRequestAllowed = async (
  root: string | null,
  url: string,
  /** The request's method and kind (Electron's resourceType), when known. */
  request: { method?: string; resourceType?: string } = {}
): Promise<boolean> => {
  if (/^(data|blob):/.test(url)) return true;
  if (
    /^https:\/\/(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)\//.test(
      url
    )
  )
    // Only a library, a sheet, a font or a picture fetched: nothing posted.
    return (
      (request.method ?? "GET") === "GET" &&
      (request.resourceType == null || NETWORK_KINDS.has(request.resourceType))
    );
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
  // Not there: judged by the path as written.
  // A file whose real path cannot be read (not there, a link that leads
  // nowhere) is not loaded at all.
  const real = await fs.realpath(file).catch(() => null);
  if (real == null) return false;
  file = real;
  return isInsideRoot(root, file);
};

/** The kinds of request a page being drawn may make to the hosts above. */
const NETWORK_KINDS = new Set(["script", "stylesheet", "font", "image"]);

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
/** A template's slot left as written: {{ }}, ${ }, <% %>. */
const UNFILLED = /\{\{[^}]*\}\}|\$\{[^}]*\}|<%[\s\S]*?%>/;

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
    // A template's slot never filled in ("{{title}}", "${name}") names nothing.
    if (title !== "" && !UNFILLED.test(title)) return title.slice(0, TITLE_MAX);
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
    void drawRequestAllowed(drawRoot, details.url, details).then(
      (allowed) => callback({ cancel: !allowed }),
      () => callback({ cancel: true })
    );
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
 * until it changes or the app starts again); null when it could not be drawn this time (it did not
 * load or answer in time, or failed), asked again next time.
 */
type Drawn = Buffer | "blank" | null;

/**
 * An image's own page: the image covering the window, as a card shows it. A
 * fresh <img> in place of Chromium's own, whose image-page sizing (fit, with
 * bars) would otherwise win.
 */
const COVER =
  "(async () => { const img = new Image(); img.src = location.href;" +
  " img.style.cssText = 'display:block;width:100vw;height:100vh;" +
  "object-fit:cover;object-position:top';" +
  " document.body.style.cssText = 'margin:0;overflow:hidden';" +
  " document.body.replaceChildren(img);" +
  " await img.decode().catch(() => undefined); })()";

/** A photo app pictures decode in main: the two every system decodes. */
const DECODED = /\.(png|jpe?g)$/i;
/** A photo larger than this is not decoded for a card (it would hold main). */
// Decoded on the main thread: a larger image is not drawn (a phone photo is
// well under this; a 40 MB scan would hold the window).
const DECODE_MAX_BYTES = 12 * 1024 * 1024;
/** Nor one of more pixels than this (a 6000 x 4000 photo). */
const DECODE_MAX_PIXELS = 24_000_000;
/** An image of a kind whose pixels are not read from its header: this many bytes at most. */
const UNKNOWN_SIZE_MAX_BYTES = 2 * 1024 * 1024;

/** A PNG's or JPEG's width times height from its header, or null. */
export const pixelsOf = (bytes: Buffer): number | null => {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1]!;
    // A start of frame (not DHT, JPG or DAC) holds the height and width.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    )
      return bytes.readUInt16BE(i + 5) * bytes.readUInt16BE(i + 7);
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  return null;
};

/**
 * A PNG or JPEG, scaled to the card's width; null for another kind (drawn in
 * the window), "blank" for one that does not decode. No window: a hidden
 * window's paint of an image page is not reliable.
 */
const decodedImage = async (file: string): Promise<Drawn | undefined> => {
  if (!DECODED.test(file)) return undefined;
  const size = (await fs.stat(file).catch(() => null))?.size ?? 0;
  if (size === 0 || size > DECODE_MAX_BYTES) return "blank";
  const bytes = await fs.readFile(file);
  // A small file can still be a huge picture: its size is read first.
  // A format whose size its header does not tell (WebP, GIF, ...) is drawn
  // only when small.
  const pixels = pixelsOf(bytes);
  if (
    pixels == null ? size > UNKNOWN_SIZE_MAX_BYTES : pixels > DECODE_MAX_PIXELS
  )
    return "blank";
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return "blank";
  const { width } = image.getSize();
  return image
    .resize({ width: Math.min(OUT_WIDTH, width), quality: "good" })
    .toJPEG(JPEG_QUALITY);
};

const draw = async (target: Target): Promise<Drawn> => {
  if (target.image) {
    const decoded = await decodedImage(target.page).catch(() => null);
    if (decoded !== undefined) return decoded;
  }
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
  // pageToDraw's page is already its real path, inside the file's folder.
  drawRoot = path.dirname(target.page);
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
    if (target.image)
      await contents.executeJavaScript(COVER).catch(() => undefined);
    // Fonts and a first paint; a page that never settles is drawn as it is.
    await Promise.race([
      contents
        .executeJavaScript("document.fonts.ready.then(() => true)")
        .catch(() => undefined),
      sleep(FONTS_MS),
    ]);
    await sleep(SETTLE_MS);
    // A hidden window does not paint on its own after a change: two frames,
    // then a paint asked for, or the capture is a stale, half-drawn frame.
    await Promise.race([
      contents
        .executeJavaScript(
          "new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))"
        )
        .catch(() => undefined),
      sleep(FONTS_MS),
    ]);
    contents.invalidate();
    await sleep(PAINT_MS);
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

/** A picture asked for: drawn once, for as long as a card still wants it. */
type Job = {
  wanted: number;
  started: boolean;
  start: () => void;
  drop: () => void;
  result: Promise<string | null>;
};
const jobs = new Map<string, Job>();
/** Not started yet; the last is the newest ask, drawn first. */
const waiting: Job[] = [];
let drawing = false;

/** Pictures are drawn one at a time: a page of cards must not open twenty windows. */
const pump = async (): Promise<void> => {
  if (drawing) return;
  drawing = true;
  try {
    for (let job = waiting.pop(); job != null; job = waiting.pop()) {
      job.started = true;
      job.start();
      await job.result.catch(() => undefined);
    }
  } finally {
    drawing = false;
  }
};

/**
 * Runs `make` in its turn: the newest ask first, and never once every card
 * that asked has gone (scrolled past, its page closed).
 */
export const inTurn = (
  key: string,
  make: () => Promise<string | null>,
  signal?: AbortSignal
): Promise<string | null> => {
  let job = jobs.get(key);
  if (job == null) {
    let start = () => {};
    let drop = () => {};
    const go = new Promise<boolean>((resolve) => {
      start = () => resolve(true);
      drop = () => resolve(false);
    });
    const created: Job = {
      wanted: 0,
      started: false,
      start,
      drop,
      result: go
        .then((yes) => (yes ? make() : null))
        .finally(() => jobs.delete(key)),
    };
    jobs.set(key, created);
    job = created;
  }
  const mine = job;
  if (!mine.started) {
    const at = waiting.indexOf(mine);
    if (at >= 0) waiting.splice(at, 1);
    waiting.push(mine);
  }
  mine.wanted += 1;
  signal?.addEventListener(
    "abort",
    () => {
      mine.wanted -= 1;
      if (mine.started || mine.wanted > 0) return;
      const at = waiting.indexOf(mine);
      if (at >= 0) waiting.splice(at, 1);
      mine.drop();
    },
    { once: true }
  );
  void pump();
  return mine.result;
};

/**
 * The picture for a file, as a URL the page can show, or null when it has
 * none (a kind with no page to draw, a page that drew nothing, or a card that
 * stopped asking).
 */
export const artifactThumbnail = async (
  filePath: string,
  hostRoot: string,
  signal?: AbortSignal
): Promise<{ url: string | null }> => {
  const file = await openHostFile(filePath, hostRoot);
  if (file.ok === false) throw new Error(file.error);
  const target = await pageToDraw(file.realFile);
  if (target == null) return { url: null };
  return { url: await picture(file.realFile, file.stat, target, signal) };
};

/** Titles read, by the page drawn and its time and size. */
const titles = new Map<string, string | null>();
/** Titles read at once: a library of pages is read a few files at a time. */
const TITLE_READERS = 8;

const titleOf = async (filePath: string, hostRoot: string) => {
  const file = await openHostFile(filePath, hostRoot);
  if (file.ok === false) return null;
  const target = await pageToDraw(file.realFile);
  // An image names nothing; its bytes are not read for a title.
  if (target == null || target.image) return null;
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

/** Pictures that drew nothing, this run only. */
const blanks = new Set<string>();

const picture = async (
  realFile: string,
  stat: { mtimeMs: number; size: number },
  target: Target,
  signal?: AbortSignal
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
  if (await exists(cached)) {
    // Used again: kept over pictures nobody looks at (prune drops the oldest).
    const now = new Date();
    void fs.utimes(cached, now, now).catch(() => undefined);
    return pictureUrl(key);
  }
  // A page that drew nothing is not drawn again until it changes, or the
  // app starts again (what failed may work next time).
  if (blanks.has(key)) return null;
  return inTurn(
    key,
    async () => {
      const jpeg = await draw(target);
      if (jpeg == null) return null;
      if (jpeg === "blank") {
        blanks.add(key);
        return null;
      }
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(cached, jpeg);
      void prune(dir);
      return pictureUrl(key);
    },
    signal
  );
};
