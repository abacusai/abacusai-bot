/**
 * Serving a directory the agent just wrote, held open by this process. `bash`
 * cannot hold a server: pi runs a command to completion under a timeout, so
 * `npx live-server` dies a moment after it prints its URL. A copy of the
 * desktop's agent-tools/static-server.ts (this package cannot reach the app's
 * tree); behaviour must stay identical, the path traversal guard above all.
 */
import fs from "fs/promises";
import http from "http";
import net from "net";
import path from "path";

export type ServedDirectory = { directory: string; url: string; port: number };

/** Servers this process started, so they can be listed, stopped and cleaned up. */
const running = new Map<
  string,
  ServedDirectory & { server: http.Server; pin: PinnedRoot }
>();

/**
 * Starts in flight, claimed before the first await, so two concurrent serves
 * of one directory cannot both bind and orphan the first server's port.
 */
const starting = new Map<string, Promise<ServedDirectory>>();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

const freePort = async (): Promise<number> =>
  await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port =
        typeof address === "object" && address != null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });

/**
 * Where a request lands on disk, or null if it escapes the served directory.
 * `..` in a URL is the whole threat model: loopback-bound, but a page in the
 * preview can still ask for anything.
 */
const resolveRequest = (root: string, rawUrl: string): string | null => {
  const requested = decodeURIComponent(
    new URL(rawUrl, "http://127.0.0.1").pathname
  );
  const target = path.resolve(root, `.${requested}`);

  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null;

  return target;
};

/** `rel` (from path.relative) names the folder itself or a path inside it. */
const insideRel = (rel: string): boolean =>
  rel === "" ||
  (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));

/**
 * Where `target` really is on disk, when it stays inside `root`; null when it
 * is not there, or when it or a link on the way leads out of the folder (to
 * another folder, drive or network share). Each link is read and judged
 * before it is followed, so a link to a share is never opened: Windows would
 * hand that share the user's sign-in.
 */
export const containedPath = async (
  root: string,
  target: string,
  denied?: (file: string) => boolean,
  onMissing?: () => void
): Promise<string | null> => {
  if (denied?.(target)) return null;
  const realRoot = (await pinRoot(root, denied))?.real;
  if (realRoot == null) return null;
  return walkInside(root, realRoot, target, denied, onMissing);
};

// Absolute links can use the original folder spelling (e.g. /var or a
// Windows short name) even when the request starts at the pinned real path.
// Translate only that prefix, then inspect every child from the real root.
const walkInside = async (
  root: string,
  realRoot: string,
  target: string,
  denied?: (file: string) => boolean,
  onMissing?: () => void
): Promise<string | null> => {
  const relative = (file: string) =>
    [path.resolve(root), realRoot]
      .map((base) => path.relative(base, file))
      .find(insideRel);
  const rel = relative(path.resolve(target));
  if (rel == null) return null;
  const parts = rel === "" ? [] : rel.split(path.sep);
  let at = realRoot;
  let links = 0;
  while (parts.length > 0) {
    const next = path.join(at, parts.shift()!);
    if (denied?.(next)) return null;
    const stat = await fs.lstat(next).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") onMissing?.();
      return null;
    });
    if (stat == null) return null;
    if (!stat.isSymbolicLink()) {
      // Expand 8.3 names only after ruling out a link or junction.
      const real =
        process.platform === "win32"
          ? await fs.realpath(next).catch(() => null)
          : next;
      if (
        real == null ||
        !insideRel(path.relative(realRoot, real)) ||
        denied?.(real)
      )
        return null;
      at = real;
      continue;
    }
    const link = await fs.readlink(next).catch(() => null);
    if (link == null || ++links > 40 || /^(\\\\|\/\/)/.test(link)) return null;
    const destination = path.resolve(at, link);
    if (denied?.(destination)) return null;
    const back = relative(destination);
    if (back == null) return null;
    parts.unshift(...(back === "" ? [] : back.split(path.sep)));
    at = realRoot;
  }
  return at;
};

/** A share path (\\\\server\\share or //server/share): never opened. */
const isNetworkPath = (value: string): boolean => /^(\\\\|\/\/)/.test(value);

/**
 * The served folder as it was when serving started: where it really is and
 * which folder that is on disk. Each request is answered from this folder
 * only, and only while it is still that folder, so a folder moved away and
 * replaced by a link (to another folder, drive or share) serves nothing.
 */
export interface PinnedRoot {
  real: string;
  dev: number;
  ino: number;
}

/** The folder pinned for serving; null when it is not a local folder (a share, or a link to one, is refused before it is followed). */
export const pinRoot = async (
  root: string,
  denied?: (file: string) => boolean
): Promise<PinnedRoot | null> => {
  if (isNetworkPath(root) || denied?.(root)) return null;
  // Inspect each ancestor and each link in a chain before asking the OS
  // about its children. Even lstat of a child follows parent junctions.
  let full = path.resolve(root);
  for (let links = 0; links <= 40; links++) {
    const base = path.parse(full).root;
    if (isNetworkPath(base) || denied?.(full)) return null;
    const parts = path.relative(base, full).split(path.sep);
    let at = base;
    let redirected = false;
    for (const [i, part] of parts.entries()) {
      at = path.join(at, part);
      if (denied?.(at)) return null;
      const stat = await fs.lstat(at).catch(() => null);
      if (stat == null) return null;
      if (!stat.isSymbolicLink()) continue;
      const link = await fs.readlink(at).catch(() => null);
      if (link == null || isNetworkPath(link)) return null;
      full = path.resolve(path.dirname(at), link, ...parts.slice(i + 1));
      redirected = true;
      break;
    }
    if (redirected) continue;
    const real = await fs.realpath(full).catch(() => null);
    if (real == null || isNetworkPath(real) || denied?.(real)) return null;
    const stat = await fs.lstat(real).catch(() => null);
    if (!stat?.isDirectory()) return null;
    return { real, dev: stat.dev, ino: stat.ino };
  }
  return null;
};

export const stillPinned = async (
  root: string,
  pin: PinnedRoot
): Promise<boolean> => {
  const now = await pinRoot(root);
  return now?.real === pin.real && now.dev === pin.dev && now.ino === pin.ino;
};

export const servedPin = (directory: string): PinnedRoot | undefined =>
  running.get(path.resolve(directory))?.pin;

const send = (
  response: http.ServerResponse,
  status: number,
  body: string | Buffer,
  type: string
): void => {
  response.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
  });
  response.end(body);
};

/** The HTML pages directly inside `directory`, sorted, `index.html` first. */
export const htmlPagesIn = async (directory: string): Promise<string[]> => {
  const entries = await fs
    .readdir(directory, { withFileTypes: true })
    .catch(() => []);
  return entries
    .filter((entry) => entry.isFile() && /\.html?$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) =>
      a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)
    );
};

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * What a directory URL resolves to: its index, else its only page, else a
 * listing of its pages so the user (and the agent reading the preview) can
 * pick one instead of meeting a dead end.
 */
const directoryEntry = async (
  directory: string,
  rawUrl: string
): Promise<string | { listing: string }> => {
  const pages = await htmlPagesIn(directory);
  if (pages[0] === "index.html" || pages.length === 1)
    return path.join(directory, pages[0] ?? "index.html");
  const base = new URL(rawUrl, "http://127.0.0.1").pathname.replace(
    /\/?$/,
    "/"
  );
  const items = pages
    .map(
      (page) =>
        `<li><a href="${escapeHtml(base + encodeURIComponent(page))}">${escapeHtml(page)}</a></li>`
    )
    .join("");
  return {
    listing: `<!doctype html><meta charset="utf-8"><title>${escapeHtml(path.basename(directory))}</title><body style="font:14px system-ui;padding:24px"><h1 style="font-size:16px">${escapeHtml(path.basename(directory))}</h1><ul>${items || "<li>No pages here.</li>"}</ul></body>`,
  };
};

const handle = async (
  directory: string,
  pin: PinnedRoot,
  request: http.IncomingMessage,
  response: http.ServerResponse,
  /** The folder is no longer the one pinned: serving it stops. */
  gone: () => void
): Promise<void> => {
  if (!(await stillPinned(directory, pin))) {
    gone();
    return send(
      response,
      410,
      "This folder changed; serve it again.",
      "text/plain; charset=utf-8"
    );
  }
  const root = pin.real;
  const resolved = resolveRequest(root, request.url ?? "/");

  if (resolved == null)
    return send(response, 403, "Forbidden", "text/plain; charset=utf-8");

  // Where it really is: a link in the folder may lead out of it, and is not
  // followed there.
  const real = await walkInside(directory, root, resolved);
  if (real == null)
    return send(response, 404, "Not found", "text/plain; charset=utf-8");

  // A folder the agent wrote holds `love.html` far more often than
  // `index.html`, and the root URL is what the serve tool hands back.
  const stat = await fs.stat(real).catch(() => null);
  const entry =
    stat?.isDirectory() === true
      ? await directoryEntry(real, request.url ?? "/")
      : real;
  if (typeof entry !== "string")
    return send(response, 200, entry.listing, "text/html; charset=utf-8");
  // The page a folder opens on is held to the folder the same way.
  const file = entry === real ? real : await walkInside(directory, root, entry);
  const contents =
    file == null ? null : await fs.readFile(file).catch(() => null);

  if (file == null || contents == null)
    return send(response, 404, "Not found", "text/plain; charset=utf-8");

  send(
    response,
    200,
    contents,
    // The type of the name asked for (or the page a folder opens on), not of
    // where a link in the folder leads: app.js may point at a build output
    // with no extension.
    MIME[path.extname(entry === real ? resolved : entry).toLowerCase()] ??
      "application/octet-stream"
  );
};

/**
 * Starts a server for `directory`, or returns the one already serving it.
 * `preferredPort` is the port it was served on before: taking it again keeps
 * the URL a chat already holds (and the page's saved state, which is per
 * origin) working; when something else holds it, any free port does.
 */
export const serveDirectory = async (
  directory: string,
  preferredPort?: number,
  expected?: PinnedRoot
): Promise<ServedDirectory> => {
  if (isNetworkPath(directory))
    throw new Error("Cannot serve a network share.");
  const root = path.resolve(directory);
  const existing = running.get(root);

  if (existing != null)
    return { directory: root, url: existing.url, port: existing.port };

  const pending = starting.get(root);

  if (pending != null) return pending;

  const start = startDirectory(root, preferredPort, expected);

  starting.set(root, start);

  try {
    return await start;
  } finally {
    starting.delete(root);
  }
};

/** Listening on `port`, or false when another process holds it. */
const listenOn = async (server: http.Server, port: number): Promise<boolean> =>
  await new Promise<boolean>((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException): void => {
      server.off("listening", onListening);
      if (error.code === "EADDRINUSE") resolve(false);
      else reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve(true);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });

const startDirectory = async (
  root: string,
  preferredPort?: number,
  expected?: PinnedRoot
): Promise<ServedDirectory> => {
  const pin = expected ?? (await pinRoot(root));
  if (pin == null || (expected != null && !(await stillPinned(root, expected))))
    throw new Error(
      `${root} is not a directory on this computer (a network share, or a link to one, is not served).`
    );
  // Read through the pinned folder: a link at the root is judged first.
  const entries = await fs.readdir(pin.real).catch(() => [] as string[]);
  if (entries.length === 0)
    throw new Error(`${root} is empty. There is nothing to serve.`);

  const server = http.createServer((request, response) => {
    void handle(root, pin, request, response, () => {
      if (running.get(root)?.server === server) stopDirectory(root);
    }).catch(() => {
      send(response, 500, "Server error", "text/plain; charset=utf-8");
    });
  });

  let port = preferredPort ?? 0;
  if (port === 0 || !(await listenOn(server, port))) {
    port = await freePort();
    if (!(await listenOn(server, port)))
      throw new Error(`Port ${port} was taken while starting to serve.`);
  }

  const served = { directory: root, url: `http://127.0.0.1:${port}`, port };
  running.set(root, { ...served, server, pin });

  return served;
};

export const stopDirectory = (directory: string): boolean => {
  const root = path.resolve(directory);
  const entry = running.get(root);

  if (entry == null) return false;

  entry.server.close();
  running.delete(root);

  return true;
};

export const listServed = (): ServedDirectory[] =>
  [...running.values()].map(({ directory, url, port }) => ({
    directory,
    url,
    port,
  }));

/**
 * Stop everything. A server outliving the app that started it holds its port
 * with nothing able to reach it.
 */
export const stopAllServed = (): void => {
  // The spread snapshots the keys; the body deletes from the collection.
  // oxlint-disable-next-line unicorn/no-useless-spread
  for (const root of [...running.keys()]) stopDirectory(root);
};
