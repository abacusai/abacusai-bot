/**
 * Apps the agent made in a chat (a served folder, an html file, an `artifact`
 * page). A page presented as a tool or game is kept the moment it is presented:
 * its own copy and its own data store, so what the user enters in the chat
 * preview is safe from the first minute. "Install as app" then only adds the
 * launcher (Start menu, Applications, the app launcher); Uninstall takes it
 * away again. A kept app is listed on the Artifacts page (Open, Install,
 * Delete).
 *
 * Keeping copies the page's folder into the app's own place, so the app
 * keeps working when the chat's folder is cleaned up or its server is gone:
 * the window serves the copy itself (`abacus-app://<id>/`), offline, with the
 * bot's main window closed and nobody signed in. When the agent changes the
 * source folder, a new copy (a version) is made and the window reloads; the
 * last versions are kept for "Undo last change". The data the page saves
 * lives apart from the code (store.ts) and is shared with the chat preview.
 *
 * Under `<profile base>/installed-apps/` (one place for every account here):
 *   registry.json           { [id]: InstalledApp }
 *   shortcuts.txt           Windows: every launcher path, for the uninstaller
 *   <id>/versions/<n>/      copies of the page's folder
 *   <id>/icon.png|ico       the launcher icon
 *   <id>/data/              the saved data (store.ts)
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isLoopbackUrl } from "@abacus-ai/agent/deliverable-url";
import type { DeliverableKind } from "@abacus-ai/contract/deliverables";
import { InvalidInputError } from "@abacus-ai/contract/service-errors";
import { isArtifactPage } from "@abacus-ai/contract/share";
import {
  app,
  BaseWindow,
  dialog,
  Menu,
  net,
  screen,
  session,
  shell,
  webContents,
  WebContentsView,
  type MenuItemConstructorOptions,
  type Rectangle,
  type WebContents,
} from "electron";

import { profileBaseDir } from "../../profile-home";
import {
  portOnlyServed,
  previewDirectory,
  revivePreview,
  servedDirectoryNow,
  servedUrlOf,
} from "../agent-tools/served-previews";
import { htmlPagesIn } from "../agent-tools/static-server";
import { BROWSER_PARTITION } from "../browser/connected-sites";
import { nativeLocaleTag, nativeT } from "../config/native-language";
import { scrubForShare } from "../providers/abacus-share-service";
import { bundlePage } from "../providers/share-bundle";
import { lastEditingSession } from "./agent-runs";
import { serveDialogs } from "./app-dialogs";
import {
  appUserModelId,
  iconFile,
  removeIconFiles,
  removeLaunchers,
  writeLaunchers,
} from "./launchers";
import {
  deleteStore,
  exportCsv,
  exportJson,
  flushAllStores,
  importLocalStorage,
  lastBackupAt,
  markImported,
  serveStore,
  setStoreRoot,
  storeIsEmpty,
  wasImported,
  renameRetrying,
  writeAtomic,
} from "./store";

export { flushAllStores };

export const APP_SCHEME = "abacus-app";

export interface InstalledApp {
  id: string;
  title: string;
  /** The folder the agent made the page in, and the page in it. */
  dir: string;
  entry: string;
  /** Made by the `artifact` tool: its versions folder is not copied. */
  artifact: boolean;
  /**
   * Where its saved data lives: one store per source folder, as the folder's
   * pages share one localStorage when served. Absent: the app's own id.
   */
  dataId?: string;
  /** "page": a page with no files of its own beside it, copied alone. */
  copies?: "page" | "folder";
  /** The chat it was made in, for "Edit in a chat". */
  sessionId: string | null;
  installedAt: string;
  versions: number[];
  current: number;
  /** The source folder as the newest version copied it. */
  sourceSig: string;
  /** The newest version a window showed (for installed_app_edit_seen). */
  seen: number;
  /** When the agent's last change was copied (ms). */
  updatedAt?: number;
  launchers: string[];
  /**
   * It has launchers: the user installed it. False: kept only (the agent
   * presented it as a tool or game). Absent: installed by an earlier build.
   */
  installed?: boolean;
  /** The first open's line that its data is kept here was shown. */
  noticeShown?: boolean;
  /** What the agent said it is when it was last presented (the one source of kind). */
  kind?: DeliverableKind;
  /**
   * The chats that kept, presented or listed it: only their rows show it. A
   * page another chat builds at its path later is a new app (see liveAppAt).
   */
  sessions?: string[];
  /** A newer app took its page's path: kept, listed and opened by id only. */
  detached?: boolean;
  /**
   * Its page went missing (folder moved or deleted): frozen on its own last
   * version until list_my_apps restores it or a chat that knows it presents
   * it again, so a page someone else puts at the path never becomes it.
   */
  sourceGoneAt?: number;
  /** When its own window last opened (the Artifacts page's "Your apps" order). */
  openedAt?: number;
  /** The change being made now: which chat started it, and when (ONE_CHANGE_MS). */
  changeBy?: string | null;
  changeStartedAt?: number;
}

export interface AppsDeps {
  /** The folder a chat works in, or null. */
  workspaceOf(sessionId: string): string | null;
  funnel(step: string, detail?: string): void;
  /** Opens a chat in the main window. */
  openChat(sessionId: string): void;
  /** The last app window closed. */
  onAllClosed(): void;
  /** An app was installed or uninstalled: the main window's buttons follow. */
  changed(): void;
}

let deps: AppsDeps = {
  workspaceOf: () => null,
  funnel: () => undefined,
  openChat: () => undefined,
  onAllClosed: () => undefined,
  changed: () => undefined,
};

const KEEP_VERSIONS = 5;
/** Changes this close together are one change: the agent edits in steps. */
const ONE_CHANGE_MS = 3 * 60 * 1000;
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_FILES = 5000;

const root = (): string => join(profileBaseDir(), "installed-apps");
const registryFile = (): string => join(root(), "registry.json");
const appDir = (id: string): string => join(root(), id);
const versionDir = (id: string, n: number): string =>
  join(appDir(id), "versions", String(n));

const APP_LINK = /^abacusaibot:\/\/app\/?\?id=([a-f0-9]{16})$/i;

/** The app id a launcher link asks for, or null when it is not one. */
export const artifactAppLinkId = (raw: string | null): string | null =>
  raw == null ? null : (APP_LINK.exec(raw.trim())?.[1]?.toLowerCase() ?? null);

export const artifactAppLinkInArgv = (argv: readonly string[]): string | null =>
  argv.map(artifactAppLinkId).find((id) => id != null) ?? null;

const realDir = (dir: string): string => {
  try {
    return realpathSync(resolve(dir));
  } catch {
    // A deleted folder keeps the id of the path it had.
    return resolve(dir);
  }
};

/** `inner` is `outer` or inside it. */
const within = (outer: string, inner: string): boolean => {
  // Windows paths ignore case: C: and c: name one drive.
  const fold = (p: string) =>
    process.platform === "win32" ? p.toLowerCase() : p;
  return (
    fold(inner) === fold(outer) ||
    fold(inner).startsWith(`${fold(outer)}${sep}`)
  );
};

const hash16 = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

const dataOf = (app: InstalledApp): string => app.dataId ?? app.id;

// ---- Registry ----------------------------------------------------------------

let registryCache: Record<string, InstalledApp> | null = null;

/** Set when the registry could not be read: nothing may overwrite it then. */
let registryUnreadable = false;

const readRegistry = (): Record<string, InstalledApp> => {
  if (registryCache) return registryCache;
  const file = registryFile();
  const parse = (from: string) =>
    JSON.parse(readFileSync(from, "utf8")) as Record<string, InstalledApp>;
  try {
    registryCache = parse(file);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") registryCache = {};
    else if (error instanceof SyntaxError) {
      // Damaged: set aside (never written over), the last good copy instead.
      console.warn("[installed-app] registry damaged; restoring its backup");
      try {
        renameSync(file, `${file}.damaged-${Date.now()}`);
      } catch {
        registryUnreadable = true;
      }
      try {
        registryCache = parse(`${file}.bak`);
      } catch {
        registryCache = {};
      }
    } else {
      // Locked or not ours to read: shown empty, and never saved over.
      console.warn("[installed-app] registry unreadable", error);
      registryUnreadable = true;
      registryCache = {};
    }
  }
  return registryCache;
};

const saveRegistry = (): void => {
  const registry = readRegistry();
  if (registryUnreadable) return;
  const file = registryFile();
  // The last good registry, for the damaged case above.
  try {
    if (existsSync(file)) copyFileSync(file, `${file}.bak`);
  } catch {
    // No backup this time: the save still goes ahead.
  }
  writeAtomic(file, JSON.stringify(registry, null, 2));
  // UTF-16LE with a BOM: the uninstaller reads it with FileReadUTF16LE, so
  // names in any script (a Hindi app's shortcut) are found.
  if (process.platform === "win32")
    writeAtomic(
      join(root(), "shortcuts.txt"),
      Buffer.from(
        `\ufeff${Object.values(registry)
          .flatMap((a) => a.launchers)
          .join("\r\n")}\r\n`,
        "utf16le"
      )
    );
};

export const installedApps = (): InstalledApp[] =>
  Object.values(readRegistry());

const hasLauncher = (entry: InstalledApp): boolean => entry.installed !== false;

/** Kept and installed apps, for the main window's list. */
export const appsList = (): Array<{
  id: string;
  title: string;
  installed: boolean;
  /** The page it was kept from, as presented by path. */
  page: string;
  sessionId: string | null;
  installedAt: string;
  updatedAt: string;
  /** A newer app lives at its page now: listed by id, never matched by path. */
  detached: boolean;
  kind: "app" | "site";
  openedAt: string | null;
}> =>
  installedApps().map((a) => ({
    id: a.id,
    title: a.title,
    installed: hasLauncher(a),
    page: join(a.dir, a.entry),
    sessionId: a.sessionId,
    installedAt: a.installedAt,
    updatedAt: new Date(a.updatedAt ?? Date.parse(a.installedAt)).toISOString(),
    detached: a.detached === true,
    kind: kindOfApp(a),
    openedAt: a.openedAt ? new Date(a.openedAt).toISOString() : null,
  }));

/**
 * Where the agent may change each app: its folder, or its page alone when the
 * app is one page in a shared folder. Both spellings, as the gate compares
 * resolved paths.
 */
export const appFolders = (): string[] => [
  ...new Set(
    installedApps()
      .filter((a) => !a.detached)
      .flatMap((a) => {
        const at = a.copies === "page" ? join(a.dir, a.entry) : a.dir;
        return [resolve(at), realDir(at)];
      })
  ),
];

export interface AgentApp {
  title: string;
  /** "app": a tool or game; "site": a page to read (a site or document). */
  kind: "app" | "site";
  folder: string;
  entry: string;
  installed: boolean;
  changedAt: string;
  /** Its folder was gone: the newest kept version was put back there. */
  restored: boolean;
  /** It could not be put back, in words for the agent. */
  problem?: string;
}

/**
 * The newest kept version back in an app's folder, when the folder (or its
 * page) is gone, e.g. the chat's files were deleted: the agent edits it there
 * and the app updates as before, its data and undo untouched.
 */
const restoreSource = (entry: InstalledApp): void => {
  const from = versionDir(entry.id, entry.current);
  const files = listFiles(
    from,
    false,
    entry.copies === "page" ? entry.entry : null
  );
  for (const file of files) {
    const to = join(entry.dir, file.rel);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(from, file.rel), to);
  }
  entry.sourceSig = signature(
    listFiles(
      entry.dir,
      entry.artifact,
      entry.copies === "page" ? entry.entry : null
    )
  );
  delete entry.sourceGoneAt;
  saveRegistry();
  watchers.get(entry.id)?.close();
  watchers.delete(entry.id);
  watchSource(entry);
};

/**
 * Every kept app, for an agent in any chat that is asked to change one. A
 * missing folder is put back only for the app named by `restore` (its folder
 * or page), the one the agent is about to change.
 */
export const appsForAgent = (
  restore?: string,
  sessionId?: string | null
): AgentApp[] => {
  const list = installedApps()
    .filter((entry) => !entry.detached)
    .map((entry) => {
      // The chat asked to change "my app": its rows show the app from now on.
      addSession(entry, sessionId);
      let restored = false;
      let problem: string | undefined;
      const page = join(entry.dir, entry.entry);
      const named =
        restore != null &&
        [entry.dir, page].some((p) => resolve(p) === resolve(restore));
      if (!existsSync(page))
        if (named)
          try {
            restoreSource(entry);
            restored = true;
          } catch (error) {
            problem = `its folder is gone and its kept copy could not be put back (${(error as Error).message})`;
          }
        else
          problem =
            "its folder is gone; call list_my_apps with restore set to its folder to put its newest version back there first";
      return {
        title: entry.title,
        kind: kindOfApp(entry),
        folder: entry.dir,
        entry: entry.entry,
        installed: hasLauncher(entry),
        changedAt: new Date(
          entry.updatedAt ?? Date.parse(entry.installedAt)
        ).toISOString(),
        restored,
        ...(problem != null && { problem }),
      };
    });
  saveRegistry();
  return list;
};
// ---- What a page is ----------------------------------------------------------

interface Source {
  dir: string;
  entry: string;
  artifact: boolean;
  /** The served URL it was presented as, when it was. */
  url: string | null;
}

const HTML = /\.html?$/i;

/** The page a presented URL or file stands for, or null when none can be installed. */
const sourceOf = async (target: string): Promise<Source | null> => {
  if (isLoopbackUrl(target)) {
    const dir = previewDirectory(target);
    if (dir == null || !existsSync(dir)) return null;
    let entry = decodeURIComponent(new URL(target).pathname).replace(
      /^\/+/,
      ""
    );
    const full = resolve(dir, entry);
    if (full !== dir && !full.startsWith(`${dir}${sep}`)) return null;
    if (
      entry === "" ||
      statSync(full, { throwIfNoEntry: false })?.isDirectory()
    ) {
      const page = (await htmlPagesIn(full))[0];
      if (page == null) return null;
      entry = relative(dir, join(full, page));
    }
    if (!HTML.test(entry) || !existsSync(join(dir, entry))) return null;
    // One identity per page: the file it serves, as if presented by path, so
    // its folder (never the served root above it) is what an app copies.
    const page = join(dir, entry);
    return {
      dir: dirname(page),
      entry: basename(page),
      artifact: false,
      url: target,
    };
  }
  const path = target.startsWith("file:") ? fileURLToPath(target) : target;
  if (!HTML.test(path) || !existsSync(path)) return null;
  return {
    dir: dirname(path),
    entry: basename(path),
    artifact:
      isArtifactPage(path) && existsSync(join(dirname(path), "versions")),
    url: null,
  };
};

/**
 * The installed app a page file belongs to: under the folder of its entry
 * page (the deepest one), never in node_modules. A page nobody installed has
 * no store: a file saved into the same tree later (a fetched page, a repo's
 * docs) must not read the app's data.
 */
const installedAppFor = (path: string): InstalledApp | null => {
  if (/[\\/]node_modules[\\/]/.test(path)) return null;
  const real = join(realDir(dirname(path)), basename(path));
  // A kept page is its own app, with its own store.
  const live = installedApps().filter((app) => !app.detached);
  const own = live.find((app) => pageOf(app) === real);
  if (own) return own;
  // Any other page only belongs to an app copied as a folder (its pages).
  let best: { app: InstalledApp; base: string } | null = null;
  for (const app of live) {
    if (app.copies !== "folder") continue;
    const base = realDir(join(app.dir, dirname(app.entry)));
    if (!real.startsWith(`${base}${sep}`)) continue;
    if (best == null || base.length > best.base.length) best = { app, base };
  }
  return best?.app ?? null;
};

/** The file a served URL shows, for a folder `serve` is serving now. */
const servedFile = (url: string): { dir: string; file: string } | null => {
  const dir = servedDirectoryNow(url);
  if (dir == null) return null;
  const file = resolve(dir, `.${decodeURIComponent(new URL(url).pathname)}`);
  if (file !== dir && !file.startsWith(`${dir}${sep}`)) return null;
  return {
    dir,
    file: statSync(file, { throwIfNoEntry: false })?.isDirectory()
      ? join(file, "index.html")
      : file,
  };
};

/**
 * The store a page shown at `url` keeps its data in, or null when it has
 * none: an installed app's window, or a preview of a page of an installed
 * app (as a file, or from a folder `serve` is serving right now: a port
 * remembered from before may be another program's by now).
 */
export const storeIdForUrl = (url: string): string | null => {
  try {
    if (url.startsWith(`${APP_SCHEME}://`)) {
      const app = readRegistry()[new URL(url).hostname];
      return app ? dataOf(app) : null;
    }
    if (url.startsWith("file:")) {
      const path = fileURLToPath(url.split("#")[0]!.split("?")[0]!);
      const app = HTML.test(path) ? installedAppFor(path) : null;
      return app ? dataOf(app) : null;
    }
    if (isLoopbackUrl(url)) {
      const served = servedFile(url);
      const app = served ? installedAppFor(served.file) : null;
      return app ? dataOf(app) : null;
    }
  } catch {
    // Not a URL we serve.
  }
  return null;
};

/**
 * Whether what this origin's own localStorage holds may be read into the
 * store: a loopback origin is every server that ever had its port, so only
 * when `serve` has only ever given that port to this page's folder.
 */
const mayImport = (url: string): boolean => {
  if (!isLoopbackUrl(url)) return true;
  const served = servedFile(url);
  return served != null && portOnlyServed(url, served.dir);
};

/** Whether a <webview> or preview about to load `src` is a page with a store. */
export const isPagePreviewUrl = (src: string): boolean =>
  src.startsWith("file:") && storeIdForUrl(src) != null;

/**
 * Gives a view's page its saved data (store.ts), when the page has one.
 * `agentCanDrive`: the chat's browser, where the agent tests pages too.
 */
export const servePageStore = (
  contents: WebContents,
  agentCanDrive = false
): void => {
  serveStore(contents, storeIdForUrl, mayImport, agentCanDrive);
  serveDialogs(contents);
};

// ---- Copies ----------------------------------------------------------------

/** Worded for the user: the app shows it as it is (rpc/errors.ts). */
export class AppInstallError extends InvalidInputError {}

interface SourceFile {
  rel: string;
  size: number;
  mtimeMs: number;
}

/**
 * Files a page loads from beside it: a src/href, a CSS url(), an import or
 * fetch, or an asset name in a script ("sprite.png"). None: the page is
 * whole on its own, and only it is copied, not the folder it shares. Case
 * matters: `url(` is CSS, `URL(` a script.
 */
const LOCAL_REF =
  /(?:\b(?:src|href|data|poster)\s*=\s*["']|url\(\s*["']?|\bimport\s*\(?\s*(?:[^'"]*\bfrom\s*)?["']|fetch\(\s*["'])(?!https?:|data:|blob:|mailto:|tel:|javascript:|#|\/\/|about:)[^"')\s]+|["'][^"'\s:]+\.(?:png|jpe?g|gif|webp|svg|ico|mp3|wav|ogg|m4a|mp4|webm|json|js|mjs|css|woff2?|ttf|otf|glb|gltf)["']/;

const usesFilesBeside = (page: string): boolean => {
  try {
    return LOCAL_REF.test(readFileSync(page, "utf8"));
  } catch {
    return true;
  }
};

/** The files a copy takes: no dot files, node_modules, or an artifact's versions. */
const listFiles = (
  dir: string,
  artifact: boolean,
  onlyPage: string | null = null
): SourceFile[] => {
  const files: SourceFile[] = [];
  let bytes = 0;
  if (onlyPage != null) {
    const stat = statSync(join(dir, onlyPage));
    return [{ rel: onlyPage, size: stat.size, mtimeMs: stat.mtimeMs }];
  }
  const walk = (at: string): void => {
    for (const item of readdirSync(at, { withFileTypes: true })) {
      if (item.name.startsWith(".") || item.name === "node_modules") continue;
      const full = join(at, item.name);
      const rel = relative(dir, full);
      if (artifact && rel === "versions") continue;
      if (item.isDirectory()) walk(full);
      else if (item.isFile()) {
        const stat = statSync(full);
        bytes += stat.size;
        files.push({ rel, size: stat.size, mtimeMs: stat.mtimeMs });
        if (bytes > MAX_BYTES || files.length > MAX_FILES)
          throw new AppInstallError(nativeT("installedAppTooBig"));
      }
    }
  };
  walk(dir);
  return files;
};

const signature = (files: SourceFile[]): string =>
  createHash("sha256")
    .update(
      files
        .map((f) => `${f.rel}\0${f.size}\0${Math.round(f.mtimeMs)}`)
        .sort()
        .join("\n")
    )
    .digest("hex");

const copyVersion = (
  id: string,
  n: number,
  dir: string,
  files: SourceFile[]
): void => {
  const target = versionDir(id, n);
  const part = `${target}.part`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true });
  for (const file of files) {
    const to = join(part, file.rel);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(dir, file.rel), to);
  }
  // The old copy goes aside first and comes back if the new one cannot
  // take its place: a failed rename never loses a version.
  const old = `${target}.old`;
  rmSync(old, { recursive: true, force: true });
  const hadOld = existsSync(target);
  if (hadOld) renameRetrying(target, old);
  try {
    renameRetrying(part, target);
  } catch (error) {
    if (hadOld) renameRetrying(old, target);
    throw error;
  }
  rmSync(old, { recursive: true, force: true });
};

/** The page's own <title>, else null. */
const pageTitle = (path: string): string | null => {
  let html: string;
  try {
    html = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const text = /<title[^>]*>([^<]{1,2000})<\/title>/i
    .exec(html)?.[1]
    ?.replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
  // A long title is shortened (whole characters), not dropped for the folder's name.
  const chars = [...(text ?? "")];
  return chars.length > 80
    ? `${chars.slice(0, 79).join("").trimEnd()}…`
    : text || null;
};

/** A name no other installed app has: launchers side by side stay apart. */
const uniqueTitle = (wanted: string, id: string): string => {
  const taken = new Set(
    installedApps()
      .filter((a) => a.id !== id)
      .map((a) => a.title.toLocaleLowerCase())
  );
  let title = wanted;
  for (let n = 2; taken.has(title.toLocaleLowerCase()); n++)
    title = `${wanted} (${n})`;
  return title;
};

/**
 * What a served page had kept in its own localStorage (the in-app browser's,
 * per origin), read at its first install; the preview's preload does the same
 * whenever the page is shown there first.
 */
/**
 * Where the chat preview may have kept this page's rows: its served origin
 * (only when that port only ever served this folder) and the file origin.
 */
const previewOrigins = async (source: Source): Promise<string[]> => {
  const origins: string[] = [];
  const page = join(source.dir, source.entry);
  for (const url of [source.url, servedUrlOf(page)])
    if (
      url != null &&
      portOnlyServed(
        url,
        servedDirectoryNow(url) ?? previewDirectory(url) ?? ""
      )
    )
      origins.push(new URL(await revivePreview(url)).origin);
  // A page never served was previewed as a file: the file origin, which
  // every file preview shares.
  if (origins.length === 0) origins.push("file://");
  return [...new Set(origins)];
};

const readOriginStorage = async (
  origin: string
): Promise<Record<string, string> | null> => {
  const view = new WebContentsView({
    webPreferences: {
      partition: BROWSER_PARTITION,
      sandbox: true,
      contextIsolation: true,
    },
  });
  const contents = view.webContents;
  try {
    // A path nothing answers (for files, an empty page of our own): the
    // origin's storage without the page's scripts.
    let blank = `${origin}/.abacus-read-storage`;
    if (origin === "file://") {
      const file = join(root(), "read-storage.html");
      writeAtomic(file, "<!doctype html><title></title>");
      blank = pathToFileURL(file).href;
    }
    await contents.loadURL(blank).catch(() => undefined);
    const text = (await contents.executeJavaScript(
      "JSON.stringify(Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)])))"
    )) as string;
    return JSON.parse(text) as Record<string, string>;
  } finally {
    contents.close();
  }
};

// ---- Install, update, undo, uninstall ---------------------------------------

/**
 * What a page is for people: "app" when it keeps what they enter or is a game
 * (storage, a canvas) in the page or its scripts beside it; else "site", a
 * page to read, where Share stays the main action. Not an animation loop:
 * sites animate as they scroll.
 */
const APP_SIGNS =
  /\b(?:localStorage|sessionStorage|indexedDB)\b|abacus\.store|<canvas\b|getContext\(/;
const pageKind = (dir: string, entry: string): "app" | "site" => {
  const read = (path: string): string => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return "";
    }
  };
  if (APP_SIGNS.test(read(join(dir, entry)))) return "app";
  if (!usesFilesBeside(join(dir, entry))) return "site";
  let bytes = 0;
  const scripts = (at: string, depth: number): boolean => {
    let names: string[] = [];
    try {
      names = readdirSync(at);
    } catch {
      return false;
    }
    for (const name of names) {
      if (name.startsWith(".") || name === "node_modules") continue;
      const full = join(at, name);
      if (/\.(?:m?js)$/.test(name)) {
        const text = read(full);
        bytes += text.length;
        if (APP_SIGNS.test(text)) return true;
        if (bytes > 2_000_000) return false;
      } else if (depth > 0 && !name.includes(".") && scripts(full, depth - 1))
        return true;
    }
    return false;
  };
  return scripts(dir, 2) ? "app" : "site";
};

// ---- Presented pages ---------------------------------------------------------

/**
 * Every page the agent presented, by its real path: the kind it said (when it
 * said one) and that it was shown before being kept. The kind is the one
 * answer to "tool or site" for the row and list_my_apps; a page shown before
 * it was kept may hold rows the user typed in the preview.
 */
type Presented = Record<string, { kind?: DeliverableKind; at: number }>;
const presentedFile = (): string => join(root(), "presented.json");
let presentedCache: Presented | null = null;
const readPresented = (): Presented => {
  if (presentedCache) return presentedCache;
  try {
    presentedCache = JSON.parse(
      readFileSync(presentedFile(), "utf8")
    ) as Presented;
  } catch {
    presentedCache = {};
  }
  return presentedCache;
};
const pageKey = (source: Source): string =>
  join(realDir(source.dir), source.entry);

const pageOf = (app: InstalledApp): string =>
  join(realDir(join(app.dir, dirname(app.entry))), basename(app.entry));

/** The kept app living at this page now (never one a newer app replaced). */
const liveAppAt = (source: Source): InstalledApp | null =>
  installedApps().find((a) => !a.detached && pageOf(a) === pageKey(source)) ??
  null;

/** This chat knows this app: it kept, presented or listed it (or no chat is named). */
const knows = (entry: InstalledApp, sessionId: string | null | undefined) =>
  sessionId == null ||
  (entry.sessions ?? []).includes(sessionId) ||
  entry.sessionId === sessionId;

/** Every app at this page that this chat does not know: a new app replaces them. */
const detachOthers = (source: Source, sessionId: string | null): void => {
  for (const entry of installedApps())
    if (
      !entry.detached &&
      pageOf(entry) === pageKey(source) &&
      !knows(entry, sessionId)
    )
      detach(entry);
};

/** The app at this page this chat knows: the live one, else its own older one. */
const knownAppAt = (
  source: Source,
  sessionId: string | null | undefined
): InstalledApp | null => {
  const here = installedApps().filter((a) => pageOf(a) === pageKey(source));
  const known = here.filter((a) => knows(a, sessionId));
  return (
    known.find((a) => !a.detached) ??
    known.sort((a, b) => b.installedAt.localeCompare(a.installedAt))[0] ??
    null
  );
};

/** A chat that knows a frozen app presented it again: it follows its page once more. */
const unfreeze = (entry: InstalledApp): void => {
  if (entry.sourceGoneAt == null) return;
  delete entry.sourceGoneAt;
  saveRegistry();
  updateFromSource(entry.id);
  watchSource(entry);
};

const addSession = (
  entry: InstalledApp,
  sessionId: string | null | undefined
) => {
  if (sessionId == null || entry.sessions?.includes(sessionId)) return;
  entry.sessions = [...(entry.sessions ?? []), sessionId];
};

/**
 * Another chat built a new page where this app's page was (its folder moved
 * aside, or the name reused): the old app keeps its copy, data and row, by
 * id only, and stops watching or claiming the path.
 */
const detach = (entry: InstalledApp): void => {
  entry.detached = true;
  watchers.get(entry.id)?.close();
  watchers.delete(entry.id);
  saveRegistry();
  // The new page starts with no history: nothing of the old one's is read in.
  const presented = readPresented();
  if (presented[pageOf(entry)] != null) {
    delete presented[pageOf(entry)];
    writeAtomic(presentedFile(), JSON.stringify(presented));
  }
};

/** A page was presented (with the agent's kind, if any): noted, and a kept app's kind follows. */
export const notePresented = async (
  target: string,
  kind: DeliverableKind | undefined,
  sessionId?: string | null
): Promise<void> => {
  const source = await sourceOf(target).catch(() => null);
  if (source == null) return;
  const presented = readPresented();
  const key = pageKey(source);
  presented[key] = {
    ...((kind ?? presented[key]?.kind)
      ? { kind: kind ?? presented[key]?.kind }
      : {}),
    at: presented[key]?.at ?? Date.now(),
  };
  // The newest 1,000 pages are enough to remember.
  const keys = Object.keys(presented).sort(
    (a, b) => presented[a]!.at - presented[b]!.at
  );
  for (const old of keys.slice(0, Math.max(0, keys.length - 1000)))
    delete presented[old];
  writeAtomic(presentedFile(), JSON.stringify(presented));
  const entry = liveAppAt(source);
  if (entry && knows(entry, sessionId)) {
    if (kind != null) entry.kind = kind;
    saveRegistry();
  }
};

const asAppKind = (kind: DeliverableKind | undefined): "app" | "site" | null =>
  kind == null ? null : kind === "tool" || kind === "game" ? "app" : "site";

/** The kept app's kind as presented; the page's content only when none was said. */
const kindOfApp = (entry: InstalledApp): "app" | "site" =>
  asAppKind(entry.kind) ??
  (existsSync(join(entry.dir, entry.entry))
    ? pageKind(entry.dir, entry.entry)
    : "app");

export interface AppStatus {
  installable: boolean;
  /** Its app's id when it is kept or installed, else null. */
  appId: string | null;
  /** It has launchers. */
  installed: boolean;
  kind: "app" | "site";
}

export const appStatus = async (
  target: string,
  /** The row's chat: a row from a chat that never knew the app here shows nothing. */
  sessionId?: string | null
): Promise<AppStatus> => {
  const source = await sourceOf(target).catch(() => null);
  if (source == null)
    return { installable: false, appId: null, installed: false, kind: "site" };
  // The app this row's chat knows at this page: the live one, or the chat's
  // own older app a newer one replaced (it opens its own last version).
  const entry = knownAppAt(source, sessionId);
  if (entry == null && liveAppAt(source) != null)
    return { installable: false, appId: null, installed: false, kind: "site" };
  return {
    installable: true,
    appId: entry ? entry.id : null,
    installed: entry != null && hasLauncher(entry),
    kind: entry
      ? kindOfApp(entry)
      : (asAppKind(readPresented()[pageKey(source)]?.kind) ??
        pageKind(source.dir, source.entry)),
  };
};

/**
 * When this build first ran: a page made since is kept from its first
 * presentation, so whatever its own localStorage holds is the agent's testing,
 * never read in. A page from before may hold the user's rows there.
 */
const keptSince = (): number => {
  const marker = join(root(), "kept-since");
  try {
    return Number(readFileSync(marker, "utf8").trim()) || 0;
  } catch {
    const now = Date.now();
    try {
      writeAtomic(marker, String(now));
    } catch {
      // Asked again next time.
    }
    return now;
  }
};

const madeSince = (file: string, since: number): boolean => {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (stat == null) return false;
  const born = stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs;
  return born >= since;
};

/**
 * Keeps a presented tool or game: its copy and its store, no launcher. The
 * same rules as an install (one app per page, the chat's own folder, the size
 * caps); a page that is already kept or installed is left as it is.
 * `created`: this call kept it, so the chat offers to install it this once.
 */
export const keepApp = async (
  target: string,
  sessionId: string | null,
  kind?: DeliverableKind
): Promise<{ id: string; created: boolean } | null> => {
  const source = await sourceOf(target);
  if (source == null) return null;
  const live = liveAppAt(source);
  if (live && knows(live, sessionId)) {
    addSession(live, sessionId);
    saveRegistry();
    unfreeze(live);
    return { id: live.id, created: false };
  }
  detachOthers(source, sessionId);
  // Shown before as something else: the user may have typed rows into it.
  const shownBefore = readPresented()[pageKey(source)] != null;
  const id = await registerApp(source, sessionId, false, shownBefore, kind);
  deps.funnel("installed_app_kept");
  return { id, created: true };
};

/**
 * Gives a kept app its launchers, or keeps the page and gives it launchers in
 * one go (a page from before auto-keep, a site's Install).
 */
export const installApp = async (
  target: string,
  sessionId: string | null,
  /** Who asked: the row's button, or the agent after the user said yes. */
  by: "button" | "agent" = "button"
): Promise<{ id: string; title: string }> => {
  const source = await sourceOf(target);
  if (source == null)
    throw new AppInstallError(nativeT("installedAppCannotInstall"));
  let existing = liveAppAt(source);
  if (existing && !knows(existing, sessionId)) {
    detachOthers(source, sessionId);
    existing = null;
  }
  if (existing) unfreeze(existing);
  if (existing && hasLauncher(existing))
    return { id: existing.id, title: existing.title };
  let id: string;
  if (existing) {
    id = existing.id;
    await addLaunchers(existing);
  }
  // Not kept before: whatever its preview holds is the user's.
  else id = await registerApp(source, sessionId, true, true);
  const entry = readRegistry()[id]!;
  deps.funnel(
    "installed_app_install",
    source.artifact ? "artifact" : source.url != null ? "site" : "file"
  );
  if (by === "agent") deps.funnel("installed_app_agent_install");
  return { id, title: entry.title };
};

/** By its id: the Artifacts page's Install on a kept app. */
export const installKeptApp = async (id: string): Promise<boolean> => {
  const entry = readRegistry()[id];
  if (!entry) return false;
  if (!hasLauncher(entry)) {
    await addLaunchers(entry);
    deps.funnel("installed_app_install", "kept");
  }
  return true;
};

const addLaunchers = async (entry: InstalledApp): Promise<void> => {
  entry.launchers = await writeLaunchers(entry, appDir(entry.id));
  entry.installed = true;
  saveRegistry();
  deps.changed();
};

/** A new app: its first copy, its data, and launchers when `launcher`. */
const registerApp = async (
  source: Source,
  sessionId: string | null,
  launcher: boolean,
  /** The preview may hold rows the user typed: read them in. */
  userRows: boolean,
  kind?: DeliverableKind
): Promise<string> => {
  // A fresh id for every app kept: a new page at a reused path never meets
  // an older app's rows or data. One store per kept page.
  const id = hash16(`${pageKey(source)}\0${Date.now()}\0${Math.random()}`);
  const dataId = id;
  const registry = readRegistry();

  const copies = usesFilesBeside(join(source.dir, source.entry))
    ? "folder"
    : "page";
  // Only what the chat made: never the home folder (or above it) copied
  // whole, nor anything outside the chat's own folder.
  const workspace = sessionId == null ? null : deps.workspaceOf(sessionId);
  const real = realDir(source.dir);
  const home = realDir(homedir());
  if (
    workspace == null ||
    !within(realDir(workspace), real) ||
    (copies === "folder" && (real === parse(real).root || within(real, home)))
  ) {
    deps.funnel(
      "installed_app_refused",
      launcher ? "too_broad" : "keep_too_broad"
    );
    throw new AppInstallError(nativeT("installedAppTooBroad"));
  }
  let files: SourceFile[];
  try {
    files = listFiles(
      source.dir,
      source.artifact,
      copies === "page" ? source.entry : null
    );
  } catch (error) {
    deps.funnel("installed_app_refused", launcher ? "too_big" : "keep_too_big");
    throw error;
  }
  copyVersion(id, 1, source.dir, files);

  // Kept the moment it was first presented, its preview holds only the
  // agent's tests: nothing to read in. Otherwise (installed or kept after
  // being shown as something else, or made before auto-keep) what its
  // preview kept is the user's, read in while the store is still empty.
  const page = join(source.dir, source.entry);
  if (!wasImported(dataId)) {
    if (!userRows && madeSince(page, keptSince())) markImported(dataId);
    else if (storeIsEmpty(dataId))
      try {
        for (const origin of await previewOrigins(source))
          importLocalStorage(dataId, await readOriginStorage(origin), null);
        // Nothing found: the preview's next load may still bring rows in.
        if (!storeIsEmpty(dataId)) markImported(dataId);
      } catch (error) {
        console.warn(
          "[installed-app] could not read the page's old data",
          error
        );
      }
  }

  const entry: InstalledApp = {
    id,
    title: uniqueTitle(
      pageTitle(join(source.dir, source.entry)) ?? basename(source.dir),
      id
    ),
    dir: source.dir,
    entry: source.entry,
    artifact: source.artifact,
    dataId,
    copies,
    sessionId,
    installedAt: new Date().toISOString(),
    versions: [1],
    current: 1,
    sourceSig: signature(files),
    seen: 0,
    launchers: [],
    installed: launcher,
    sessions: sessionId == null ? [] : [sessionId],
    ...((kind ?? readPresented()[pageKey(source)]?.kind)
      ? { kind: kind ?? readPresented()[pageKey(source)]?.kind }
      : {}),
  };
  if (launcher)
    try {
      entry.launchers = await writeLaunchers(entry, appDir(id));
    } catch (error) {
      rmSync(join(appDir(id), "versions"), { recursive: true, force: true });
      throw error;
    }
  registry[id] = entry;
  saveRegistry();
  watchSource(entry);
  // Previews of it open now were loaded without a store: they use it from
  // now on, but never reloaded onto an empty one (their rows would vanish
  // from view); the next load reads them in then.
  if (!storeIsEmpty(dataId))
    for (const contents of webContents.getAllWebContents())
      if (storeIdForUrl(contents.getURL()) === dataId) contents.reload();
  deps.changed();
  return id;
};

/** Copies the source folder again when the agent changed it. True when it did. */
const updateFromSource = (id: string): boolean => {
  const entry = readRegistry()[id];
  if (!entry || entry.detached || entry.sourceGoneAt != null) return false;
  if (!existsSync(join(entry.dir, entry.entry))) {
    // Gone (moved aside or deleted): frozen from now on, never taking a
    // page someone else puts here later as its own.
    entry.sourceGoneAt = Date.now();
    watchers.get(entry.id)?.close();
    watchers.delete(entry.id);
    saveRegistry();
    return false;
  }
  let files: SourceFile[];
  try {
    files = listFiles(
      entry.dir,
      entry.artifact,
      entry.copies === "page" ? entry.entry : null
    );
  } catch (error) {
    console.warn("[installed-app] not updated:", (error as Error).message);
    return false;
  }
  const sig = signature(files);
  if (sig === entry.sourceSig) return false;
  // The agent's steps on one request make one version, so "Undo last change"
  // goes back to before the request, not before its last step.
  // One change: the same chat, within ONE_CHANGE_MS of its first edit (not
  // of its last), and never into a version the user went back to (undo).
  const newest = Math.max(...entry.versions);
  const by = lastEditingSession();
  const sameChange =
    entry.versions.length > 1 &&
    entry.current === newest &&
    by != null &&
    entry.changeBy === by &&
    Date.now() - (entry.changeStartedAt ?? 0) < ONE_CHANGE_MS;
  const n = sameChange ? newest : newest + 1;
  copyVersion(id, n, entry.dir, files);
  if (!sameChange) {
    entry.versions.push(n);
    entry.changeBy = by;
    entry.changeStartedAt = Date.now();
  }
  entry.current = n;
  entry.sourceSig = sig;
  entry.updatedAt = Date.now();
  for (const old of entry.versions.splice(
    0,
    Math.max(0, entry.versions.length - KEEP_VERSIONS)
  ))
    rmSync(versionDir(id, old), { recursive: true, force: true });
  saveRegistry();
  reloadWindow(id);
  return true;
};

/**
 * The chat's folder back to a version's files, so the agent's next edit and a
 * reinstall start from it: its files written over, and files only the undone
 * version had removed. Not a change of the agent's: no new version.
 */
const writeBack = (
  entry: InstalledApp,
  from: number,
  dropped: number
): void => {
  if (!existsSync(entry.dir)) return;
  const kept = new Set(
    listFiles(versionDir(entry.id, from), false).map((f) => f.rel)
  );
  for (const rel of kept) {
    const to = join(entry.dir, rel);
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(versionDir(entry.id, from), rel), to);
  }
  for (const file of listFiles(versionDir(entry.id, dropped), false))
    if (!kept.has(file.rel)) rmSync(join(entry.dir, file.rel), { force: true });
  entry.sourceSig = signature(
    listFiles(
      entry.dir,
      entry.artifact,
      entry.copies === "page" ? entry.entry : null
    )
  );
};

/** Back to the version before the current one; the newer copy goes. */
export const undoLastChange = (id: string): boolean => {
  const entry = readRegistry()[id];
  if (!entry) return false;
  const at = entry.versions.indexOf(entry.current);
  if (at <= 0) return false;
  const dropped = entry.current;
  const back = entry.versions[at - 1]!;
  // The page's own folder first: if that fails, it gets the dropped version
  // again and nothing changes, so Undo is never half done.
  try {
    writeBack(entry, back, dropped);
  } catch (error) {
    console.warn("[installed-app] undo not written back", id, error);
    try {
      writeBack(entry, dropped, back);
    } catch {
      // As it was: the next update reads the folder again.
    }
    return false;
  }
  entry.versions.splice(at, 1);
  entry.current = back;
  entry.seen = entry.current;
  // The agent's next edit starts a new change: it never lands in the version
  // the user went back to.
  entry.changeBy = null;
  entry.changeStartedAt = 0;
  saveRegistry();
  rmSync(versionDir(id, dropped), { recursive: true, force: true });
  reloadWindow(id);
  return true;
};

const askKeepData = async (
  entry: InstalledApp,
  parent: BaseWindow | undefined,
  words: { action: string; question: string; detail: string }
): Promise<{ yes: boolean; deleteData: boolean }> => {
  const options: Electron.MessageBoxOptions = {
    type: "question",
    buttons: [nativeT(words.action), nativeT("installedAppCancel")],
    defaultId: 0,
    cancelId: 1,
    message: nativeT(words.question, { name: entry.title }),
    detail: nativeT(words.detail),
    checkboxLabel: nativeT("installedAppDeleteData"),
    checkboxChecked: false,
  };
  const answer = await (parent
    ? dialog.showMessageBox(parent, options)
    : dialog.showMessageBox(options));
  return { yes: answer.response === 0, deleteData: answer.checkboxChecked };
};

/** The app gone from this computer: window, launchers, code; its data when asked. */
const removeApp = (entry: InstalledApp, deleteData: boolean): void => {
  const id = entry.id;
  windows.get(id)?.close();
  watchers.get(id)?.close();
  watchers.delete(id);
  removeLaunchers(entry.launchers);
  delete readRegistry()[id];
  removeIconFiles(appDir(id));
  for (const name of ["versions", "window.json"])
    rmSync(join(appDir(id), name), { recursive: true, force: true });
  // Its folder's data, unless another app of that folder uses it.
  const dataId = dataOf(entry);
  if (
    deleteData &&
    !installedApps().some((other) => dataOf(other) === dataId)
  ) {
    deleteStore(dataId);
    rmSync(appDir(dataId), { recursive: true, force: true });
  }
  // A folder left with nothing in it goes too.
  try {
    rmdirSync(appDir(id));
  } catch {
    // Its data is still there.
  }
  saveRegistry();
  deps.changed();
};

/**
 * Asks, then removes the app's launchers: it stays kept (the Artifacts page),
 * with its data. Ticking "Also delete its data" removes the app as Delete does.
 * False when they cancelled.
 */
export const uninstallApp = async (
  id: string,
  parent?: BaseWindow
): Promise<boolean> => {
  const entry = readRegistry()[id];
  if (!entry || !hasLauncher(entry)) return false;
  const answer = await askKeepData(entry, parent, {
    action: "installedAppUninstall",
    question: "installedAppUninstallQuestion",
    detail: "installedAppUninstallDetail",
  });
  if (!answer.yes) return false;
  if (answer.deleteData) removeApp(entry, true);
  else {
    windows.get(id)?.close();
    removeLaunchers(entry.launchers);
    entry.launchers = [];
    entry.installed = false;
    saveRegistry();
    deps.changed();
  }
  deps.funnel(
    "installed_app_uninstall",
    answer.deleteData ? "delete_data" : "keep_data"
  );
  return true;
};

/** Asks, then removes a kept or installed app; its data too when ticked. */
export const deleteApp = async (
  id: string,
  parent?: BaseWindow
): Promise<boolean> => {
  const entry = readRegistry()[id];
  if (!entry) return false;
  const answer = await askKeepData(entry, parent, {
    action: "installedAppDelete",
    question: "installedAppDeleteQuestion",
    detail: "installedAppDeleteDetail",
  });
  if (!answer.yes) return false;
  removeApp(entry, answer.deleteData);
  deps.funnel(
    "installed_app_delete",
    answer.deleteData ? "delete_data" : "keep_data"
  );
  return true;
};

/** Over this, a copy is refused: a file people mail or message. */
const COPY_MAX_BYTES = 25 * 1024 * 1024;

const safeFileName = (title: string): string =>
  title
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "App";

/**
 * "Send a copy": the page as one html file (what Share would publish, the
 * files beside it folded in), saved where the user picks. Code only: the
 * data the user saved in it is never in the file. False when cancelled.
 */
const saveCopy = async (
  dir: string,
  entry: string,
  title: string,
  parent: BaseWindow | undefined
): Promise<boolean> => {
  const page = join(dir, entry);
  let html: string;
  try {
    html = await bundlePage(
      readFileSync(page, "utf8"),
      realDir(dirname(page)),
      scrubForShare
    );
  } catch {
    throw new AppInstallError(nativeT("installedAppCopyFailed"));
  }
  if (Buffer.byteLength(html, "utf8") > COPY_MAX_BYTES)
    throw new AppInstallError(nativeT("installedAppCopyTooBig"));
  const options: Electron.SaveDialogOptions = {
    title: nativeT("installedAppCopyTitle"),
    message: nativeT("installedAppCopyTitle"),
    defaultPath: join(app.getPath("documents"), `${safeFileName(title)}.html`),
    filters: [{ name: "HTML", extensions: ["html"] }],
  };
  const { canceled, filePath } = await (parent
    ? dialog.showSaveDialog(parent, options)
    : dialog.showSaveDialog(options));
  if (canceled || !filePath) return false;
  writeFileSync(filePath, html);
  deps.funnel("installed_app_copy");
  return true;
};

/** A presented page (URL or path), or an app's current copy by its id. */
export const sendCopy = async (
  target: { page: string } | { id: string },
  parent?: BaseWindow
): Promise<boolean> => {
  if ("id" in target) {
    const entry = readRegistry()[target.id];
    if (!entry) return false;
    return saveCopy(
      versionDir(entry.id, entry.current),
      entry.entry,
      entry.title,
      parent
    );
  }
  const source = await sourceOf(target.page);
  if (source == null)
    throw new AppInstallError(nativeT("installedAppCannotInstall"));
  return saveCopy(
    source.dir,
    source.entry,
    pageTitle(join(source.dir, source.entry)) ?? parse(source.entry).name,
    parent
  );
};

/** Saves the app's data where the user picks, as a CSV table or JSON. */
const exportData = async (id: string, parent: BaseWindow): Promise<void> => {
  const entry = readRegistry()[id];
  if (!entry) return;
  const name = entry.title.replace(/[<>:"/\\|?*]/g, " ").trim() || "App";
  const { canceled, filePath } = await dialog.showSaveDialog(parent, {
    title: nativeT("installedAppExportTitle"),
    defaultPath: `${nativeT("installedAppExportFile", { name })}.csv`,
    filters: [
      { name: nativeT("installedAppExportCsv"), extensions: ["csv"] },
      { name: "JSON", extensions: ["json"] },
    ],
  });
  if (canceled || !filePath) return;
  const json = /\.json$/i.test(filePath);
  writeFileSync(
    filePath,
    json ? exportJson(dataOf(entry)) : exportCsv(dataOf(entry))
  );
  deps.funnel("installed_app_export", json ? "json" : "csv");
};

// ---- Watching the source ----------------------------------------------------

const watchers = new Map<string, FSWatcher>();

const watchSource = (entry: InstalledApp): void => {
  if (watchers.has(entry.id) || !existsSync(entry.dir)) return;
  let timer: NodeJS.Timeout | undefined;
  const changed = (_event: string, name: string | Buffer | null): void => {
    const file = String(name ?? "");
    if (/(^|[\\/])(\.|node_modules([\\/]|$))/.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        updateFromSource(entry.id);
      } catch (error) {
        console.warn("[installed-app] update failed", entry.id, error);
      }
    }, 1000);
  };
  try {
    const watcher = watch(entry.dir, { recursive: true }, changed);
    watcher.on("error", () => {
      watcher.close();
      watchers.delete(entry.id);
    });
    watchers.set(entry.id, watcher);
  } catch (error) {
    console.warn("[installed-app] cannot watch", entry.dir, error);
  }
};

/** At start: catch up on edits made while the app was closed, then watch. */
const warnedFull = new Set<string>();

export const startInstalledApps = (appDeps: AppsDeps): void => {
  deps = appDeps;
  setStoreRoot(
    root(),
    (dataId) => {
      const entry = installedApps().find((a) => dataOf(a) === dataId);
      console.warn("[installed-app] data over 5 MB not saved", dataId);
      if (warnedFull.has(dataId)) return;
      warnedFull.add(dataId);
      void dialog.showMessageBox({
        type: "warning",
        message: nativeT("installedAppDataFull", { name: entry?.title ?? "" }),
      });
    },
    reloadKeepingTyped
  );
  // Written at this build's first start, before any page is kept.
  keptSince();
  // An earlier build wrote the uninstaller's list as UTF-8: written again now.
  if (process.platform === "win32" && installedApps().length > 0)
    saveRegistry();
  for (const entry of installedApps()) {
    if (entry.detached) continue;
    try {
      updateFromSource(entry.id);
    } catch (error) {
      console.warn("[installed-app] update failed", entry.id, error);
    }
    watchSource(entry);
  }
  void restoreLaunchers();
};

/**
 * The first run after this app was installed or updated: launchers missing
 * for installed apps are made again (uninstalling the bot removed them, and a
 * reinstall keeps the apps and their data). Only then, so a shortcut the user
 * deleted on purpose is not brought back at every start. The uninstaller
 * deletes the marker (build/installer.nsh).
 */
const restoreLaunchers = async (): Promise<void> => {
  const marker = join(root(), "launchers-version");
  let seen = "";
  try {
    seen = readFileSync(marker, "utf8").trim();
  } catch {
    // Never run, or the bot was uninstalled since.
  }
  const version = app.getVersion();
  if (seen === version) return;
  let changed = false;
  for (const entry of installedApps()) {
    if (!hasLauncher(entry)) continue;
    if (entry.launchers.length > 0 && entry.launchers.every(existsSync))
      continue;
    try {
      entry.launchers = await writeLaunchers(entry, appDir(entry.id));
      changed = true;
    } catch (error) {
      console.warn("[installed-app] launcher not restored", entry.id, error);
    }
  }
  if (changed) saveRegistry();
  try {
    writeAtomic(marker, version);
  } catch {
    // Checked again next start.
  }
};

// ---- The window --------------------------------------------------------------

const windows = new Map<string, BaseWindow>();
const askingDownloads = new WeakSet<Electron.Session>();
const views = new Map<string, WebContents>();

/**
 * What the user was typing (text fields and text areas with an id or name;
 * never a password, file or hidden field) and which had focus: carried over
 * a reload in memory only, so a change from the chat does not lose it.
 */
const TYPED_FIELDS = `(() => {
  const text = (e) => e.tagName === "TEXTAREA" || (e.tagName === "INPUT" && /^(text|search|email|url|tel|number)$/.test(e.type));
  const key = (e) => (e.id ? "#" + e.id : e.name ? "@" + e.name : null);
  const fields = [];
  for (const e of document.querySelectorAll("input, textarea"))
    if (text(e) && key(e) && e.value) fields.push([key(e), e.value]);
  const a = document.activeElement;
  return { fields, focus: a && text(a) ? key(a) : null };
})()`;
const putTyped = (typed: unknown): string => `((t) => {
  const text = (e) => e && (e.tagName === "TEXTAREA" || (e.tagName === "INPUT" && /^(text|search|email|url|tel|number)$/.test(e.type)));
  const find = (k) => (k[0] === "#" ? document.getElementById(k.slice(1)) : document.getElementsByName(k.slice(1))[0]);
  for (const [k, v] of t.fields) {
    const e = find(k);
    if (!text(e) || e.value) continue;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), "value").set.call(e, v);
    e.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const f = t.focus && find(t.focus);
  if (text(f)) f.focus();
})(${JSON.stringify(typed)})`;

/** Reloads a view's page, putting back what the user was typing. */
const reloadKeepingTyped = (contents: WebContents): void => {
  if (contents.isDestroyed()) return;
  void contents
    .executeJavaScript(TYPED_FIELDS)
    .catch(() => null)
    .then((typed: { fields?: unknown[] } | null) => {
      if (contents.isDestroyed()) return;
      if (typed?.fields?.length)
        contents.once("did-finish-load", () => {
          contents.executeJavaScript(putTyped(typed)).catch(() => {});
        });
      contents.reload();
    });
};

const reloadWindow = (id: string): void => {
  const contents = views.get(id);
  if (contents) reloadKeepingTyped(contents);
  refreshMenu(id);
};

const pageUrl = (entry: InstalledApp): string =>
  `${APP_SCHEME}://${entry.id}/${entry.entry
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;

/** Serves the current copy of app `id` on its own partition. */
const handleScheme = (appSession: Electron.Session, id: string): void => {
  if (appSession.protocol.isProtocolHandled(APP_SCHEME)) return;
  appSession.protocol.handle(APP_SCHEME, (request) => {
    const url = new URL(request.url);
    const entry = readRegistry()[url.hostname];
    if (url.hostname !== id || !entry)
      return new Response("Not found", { status: 404 });
    const base = versionDir(id, entry.current);
    let file: string;
    try {
      file = resolve(base, `.${decodeURIComponent(url.pathname)}`);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    if (!file.startsWith(`${base}${sep}`))
      return new Response("Not found", { status: 404 });
    if (statSync(file, { throwIfNoEntry: false })?.isDirectory())
      file = join(file, "index.html");
    if (!existsSync(file)) return new Response("Not found", { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
};

const NOTICE_HEIGHT = 30;
const NOTICE_MS = 10_000;

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const noticeHtml = (text: string): string =>
  [
    "<!doctype html><meta charset=utf-8><style>",
    ":root{color-scheme:light dark;--bg:#f4f4f5;--fg:#3f3f46;--line:#e4e4e7}",
    "@media (prefers-color-scheme:dark){:root{--bg:#1c1c1f;--fg:#d4d4d8;--line:#2e2e33}}",
    "html,body{margin:0;height:100%;background:var(--bg);color:var(--fg)}",
    "body{display:flex;align-items:center;justify-content:center;gap:6px;",
    "font:12px system-ui,sans-serif;border-top:1px solid var(--line);box-sizing:border-box}",
    "</style><body><span aria-hidden=true>✓</span><span>",
    escapeHtml(text),
    "</span></body>",
  ].join("");

/** "Last backup: <when>", or that there is none yet. */
const backupLine = (entry: InstalledApp): string => {
  const at = lastBackupAt(dataOf(entry));
  if (at == null) return nativeT("installedAppNoBackupYet");
  let when: string;
  try {
    when = new Intl.DateTimeFormat(nativeLocaleTag(), {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(at);
  } catch {
    when = at.toLocaleString();
  }
  return nativeT("installedAppLastBackup", { time: when });
};

const menuItems = (id: string): MenuItemConstructorOptions[] => {
  const entry = readRegistry()[id];
  const window = windows.get(id);
  if (!entry || !window) return [];
  return [
    {
      label: nativeT("installedAppEditInChat"),
      enabled: entry.sessionId != null,
      click: () => {
        if (entry.sessionId) deps.openChat(entry.sessionId);
      },
    },
    {
      label: nativeT("installedAppUndo"),
      enabled: entry.versions.indexOf(entry.current) > 0,
      click: () => {
        if (undoLastChange(id)) deps.funnel("installed_app_undo");
      },
    },
    { type: "separator" },
    {
      label: nativeT("installedAppExport"),
      click: () => void exportData(id, window),
    },
    { label: backupLine(entry), enabled: false },
    {
      label: nativeT("installedAppCopyMenu"),
      click: () =>
        void sendCopy({ id }, window).catch((error: unknown) =>
          dialog.showMessageBox(window, {
            type: "warning",
            message: (error as Error).message,
          })
        ),
    },
    { label: nativeT("installedAppReload"), click: () => reloadWindow(id) },
    { type: "separator" },
    hasLauncher(entry)
      ? {
          label: nativeT("installedAppUninstallMenu"),
          click: () => void uninstallApp(id, window),
        }
      : {
          label: nativeT("installedAppDeleteMenu"),
          click: () => void deleteApp(id, window),
        },
  ];
};

const refreshMenu = (id: string): void => {
  const window = windows.get(id);
  if (!window || window.isDestroyed() || process.platform === "darwin") return;
  window.setMenu(
    Menu.buildFromTemplate([
      { label: nativeT("installedAppMenu"), submenu: menuItems(id) },
    ])
  );
};

const missingPage = (title: string): string =>
  `data:text/html;charset=utf-8,${encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><title>${title.replace(/</g, "&lt;")}</title>` +
      `<body style="font:15px system-ui;padding:32px">${nativeT("installedAppMissing").replace(/</g, "&lt;")}</body>`
  )}`;

/** The app windows' menus, again in the language just loaded. */
export const relabelAppWindows = (): void => {
  for (const id of windows.keys()) refreshMenu(id);
};

/** Opens (or focuses) the window of an installed app. False when unknown. */
/** Where each app's window was last; none saved: a step down from the others. */
const windowBounds = (id: string): Partial<Rectangle> => {
  try {
    const saved = JSON.parse(
      readFileSync(join(appDir(id), "window.json"), "utf8")
    ) as Rectangle;
    const area = screen.getDisplayMatching(saved).workArea;
    const onScreen =
      saved.x < area.x + area.width - 80 &&
      saved.x + saved.width > area.x + 80 &&
      saved.y >= area.y - 20 &&
      saved.y < area.y + area.height - 80;
    if (onScreen && saved.width >= 360 && saved.height >= 300) return saved;
  } catch {
    // Never opened, or the file is unreadable: the default spot.
  }
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(1040, area.width);
  const height = Math.min(760, area.height);
  const step = 32 * (windows.size % 8);
  return {
    width,
    height,
    x: area.x + Math.max(0, Math.round((area.width - width) / 2) + step - 112),
    y:
      area.y + Math.max(0, Math.round((area.height - height) / 2) + step - 112),
  };
};
const saveWindowBounds = (id: string, bounds: Rectangle): void => {
  try {
    writeFileSync(join(appDir(id), "window.json"), JSON.stringify(bounds));
  } catch {
    // Not kept: the next open uses the default spot.
  }
};

export const openInstalledAppWindow = (
  id: string,
  source: "launcher" | "chat" | "list"
): boolean => {
  const entry = readRegistry()[id];
  if (!entry) return false;
  deps.funnel("installed_app_open", source);
  entry.openedAt = Date.now();
  saveRegistry();
  deps.changed();
  const open = windows.get(id);
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.show();
    open.focus();
    return true;
  }
  try {
    updateFromSource(id);
  } catch (error) {
    console.warn("[installed-app] update failed", id, error);
  }

  const partition = `persist:artifact-app-${id}`;
  const appSession = session.fromPartition(partition);
  // No powers in v1 (camera, notifications, reading the clipboard, ...)
  // beyond what a plain page does: full screen, pointer lock (games) and
  // writing to the clipboard (a Copy button).
  const allowed = new Set([
    "fullscreen",
    "pointerLock",
    "clipboard-sanitized-write",
  ]);
  appSession.setPermissionRequestHandler(
    (_wc, permission, callback, details) => {
      // A mailto: or tel: link asks this: the user's mail or phone app opens,
      // as a web link does (openOutside: right after a click, rate-limited).
      if (permission === "openExternal" && "externalURL" in details)
        openOutside(details.externalURL ?? "");
      callback(allowed.has(permission));
    }
  );
  appSession.setPermissionCheckHandler((_wc, permission) =>
    allowed.has(permission)
  );
  // A download asks where to save it, starting in Downloads (one listener
  // per app's session, however often its window opens).
  if (!askingDownloads.has(appSession)) {
    askingDownloads.add(appSession);
    appSession.on("will-download", (_event, item) =>
      item.setSaveDialogOptions({
        title: readRegistry()[id]?.title ?? "",
        defaultPath: join(app.getPath("downloads"), item.getFilename()),
      })
    );
  }
  handleScheme(appSession, id);

  const window = new BaseWindow({
    ...windowBounds(id),
    minWidth: 360,
    minHeight: 300,
    title: entry.title,
    icon: iconFile(appDir(id), "png") ?? undefined,
    show: false,
  });
  if (process.platform === "win32")
    window.setAppDetails({
      appId: appUserModelId(id),
      appIconPath: iconFile(appDir(id), "ico") ?? "",
    });
  windows.set(id, window);
  refreshMenu(id);
  const view = new WebContentsView({
    webPreferences: {
      partition,
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      additionalArguments: ["--abacus-window=artifact-app"],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  window.contentView.addChildView(view);
  // The first open: a line under the page (never in it) that its data is
  // kept on this computer, gone after a few seconds.
  let notice: WebContentsView | null = null;
  const fit = (): void => {
    // The content view's own size: on Linux the window's content bounds
    // count the menu bar, which put the line below the visible area.
    const { width, height } = window.contentView.getBounds();
    const strip = notice == null ? 0 : NOTICE_HEIGHT;
    view.setBounds({ x: 0, y: 0, width, height: height - strip });
    notice?.setBounds({ x: 0, y: height - strip, width, height: strip });
  };
  if (entry.noticeShown !== true) {
    const shown = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        javascript: false,
        partition: "artifact-app-notice",
      },
    });
    notice = shown;
    void shown.webContents.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(
        noticeHtml(
          `${nativeT("installedAppSavedNotice")} · ${nativeT("installedAppChangesNotice")}`
        )
      )}`
    );
    window.contentView.addChildView(shown);
    setTimeout(() => {
      if (window.isDestroyed() || notice !== shown) return;
      window.contentView.removeChildView(shown);
      shown.webContents.close();
      notice = null;
      fit();
    }, NOTICE_MS);
    entry.noticeShown = true;
    saveRegistry();
  }
  fit();
  window.on("resize", fit);
  window.on("show", fit);

  const contents = view.webContents;
  views.set(id, contents);
  servePageStore(contents);
  const origin = `${APP_SCHEME}://${id}`;
  // The app's own pages only; web links go to the user's browser, but only
  // right after a click or key press, and not more than one every 2 seconds:
  // a page cannot open tabs (with its data in the URL) on its own.
  // Pages keep the network (CDN libraries, fonts): a v1 choice.
  let lastInput = 0;
  let lastOpened = 0;
  contents.on("input-event", (_event, input) => {
    if (/^(mouseDown|keyDown|rawKeyDown|gestureTap)$/.test(input.type))
      lastInput = Date.now();
  });
  const openOutside = (url: string): void => {
    const now = Date.now();
    if (!/^(https?:\/\/|mailto:|tel:)/.test(url) || now - lastInput > 1500)
      return;
    if (now - lastOpened < 2000) return;
    lastOpened = now;
    void shell.openExternal(url);
  };
  contents.on("will-navigate", (event, url) => {
    if (url.startsWith(`${origin}/`)) return;
    event.preventDefault();
    openOutside(url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: "deny" };
  });
  // A page's full screen fills the window's screen (a view in a BaseWindow
  // gets none by itself); F11 toggles it as in a browser, Esc leaves it.
  contents.on("enter-html-full-screen", () => window.setFullScreen(true));
  contents.on("leave-html-full-screen", () => window.setFullScreen(false));
  // A browser's keys (the Mac menu has them): reload, close, zoom.
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const ctrl = input.control && !input.alt && !input.meta;
    const key = input.key.toLowerCase();
    const zoom = (by: number | null): void => {
      contents.setZoomLevel(
        by == null ? 0 : Math.max(-3, Math.min(5, contents.getZoomLevel() + by))
      );
    };
    if (input.key === "F11") window.setFullScreen(!window.isFullScreen());
    else if (process.platform === "darwin") return;
    else if (input.key === "F5" || (ctrl && key === "r")) contents.reload();
    else if (ctrl && key === "w") window.close();
    else if (ctrl && (key === "=" || key === "+")) zoom(0.5);
    else if (ctrl && key === "-") zoom(-0.5);
    else if (ctrl && key === "0") zoom(null);
    else return;
    event.preventDefault();
  });
  contents.on("page-title-updated", (event) => {
    event.preventDefault();
    window.setTitle(entry.title);
  });
  contents.on("context-menu", (_event, params) => {
    const edit: MenuItemConstructorOptions[] = params.isEditable
      ? [
          { role: "cut" },
          { role: "copy" },
          { role: "paste" },
          { type: "separator" },
        ]
      : params.selectionText
        ? [{ role: "copy" }, { type: "separator" }]
        : [];
    Menu.buildFromTemplate([...edit, ...menuItems(id)]).popup();
  });
  contents.on("did-finish-load", () => {
    const now = readRegistry()[id];
    if (!now || now.current <= now.seen) return;
    if (now.seen > 0) deps.funnel("installed_app_edit_seen");
    now.seen = now.current;
    saveRegistry();
  });

  if (existsSync(join(versionDir(id, entry.current), entry.entry)))
    void contents.loadURL(pageUrl(entry));
  else void contents.loadURL(missingPage(entry.title));
  contents.once("did-finish-load", () => window.show());

  // Kept as it moves, not only on close: a quit can skip the close.
  let boundsTimer: ReturnType<typeof setTimeout> | undefined;
  const keepBounds = (): void => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!window.isDestroyed()) saveWindowBounds(id, window.getNormalBounds());
    }, 500);
  };
  window.on("move", keepBounds);
  window.on("resize", keepBounds);
  window.on("close", () => {
    clearTimeout(boundsTimer);
    saveWindowBounds(id, window.getNormalBounds());
  });
  window.on("closed", () => {
    if (!contents.isDestroyed()) contents.close();
    if (notice != null && !notice.webContents.isDestroyed())
      notice.webContents.close();
    windows.delete(id);
    views.delete(id);
    flushAllStores();
    if (windows.size === 0) deps.onAllClosed();
  });
  return true;
};
