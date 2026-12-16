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
 * last versions are kept for the Versions menu. The data the page saves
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
  lstatSync,
  statSync,
  watch,
  writeFileSync,
  type FSWatcher,
} from "node:fs";
import { access, lstat, readlink, realpath, stat } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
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
  previewDirectory,
  revivePreview,
  servedDirectoryNow,
  servedUrlOf,
} from "../agent-tools/served-previews";
import {
  type PageProblem,
  SiteTooBigError,
  siteDirTooBroad,
  walkPage,
} from "../agent-tools/site-pack";
import { htmlPagesIn } from "../agent-tools/static-server";
import { BROWSER_PARTITION } from "../browser/connected-sites";
import { nativeLocaleTag, nativeT } from "../config/native-language";
import { scrubForShare } from "../providers/abacus-share-service";
import { bundlePage } from "../providers/share-bundle";
import { canonicalPath } from "../session/canonical-path";
import { editingTurn, onTurnEnding } from "./agent-runs";
import { serveDialogs, showBox } from "./app-dialogs";
import {
  appUserModelId,
  iconFile,
  removeIconFiles,
  removeLaunchers,
  safeFileName,
  writeLaunchers,
} from "./launchers";
import { serverNeed } from "./needs-server";
import {
  type Refusal,
  type RefusalCause,
  notKeptLine,
  refusalDetail,
  refusalTold,
  walkCause,
} from "./refusal";
import {
  deleteStore,
  exportCsv,
  exportJson,
  flushAllStores,
  importLocalStorage,
  lastBackupAt,
  serveStore,
  setStoreRoot,
  storeIsEmpty,
  renameRetrying,
  writeAtomic,
} from "./store";

export { flushAllStores };

export const APP_SCHEME = "abacus-app";

export interface InstalledApp {
  id: string;
  title: string;
  dir: string;
  entry: string;
  /** Made by the `artifact` tool: its versions folder is not copied. */
  artifact: boolean;
  /** "page": a page with no files of its own beside it, copied alone. */
  copies?: "page" | "folder";
  /**
   * A page in a folder too broad to copy (home, a shared workspace): the
   * files it uses, copied with it, as paths from its folder.
   */
  pageFiles?: string[];
  /**
   * The site's other pages the page links, and what they use, as paths from
   * its folder: copied into its versions, so the app's links open, but never
   * written back to the folder nor opened to other chats (they may be
   * another chat's, or the user's).
   */
  linkedFiles?: string[];
  sessionId: string | null;
  installedAt: string;
  versions: number[];
  current: number;
  /** When each version was made or last changed (ms); an older entry's fall back to its folder's time. */
  times?: Record<number, number>;
  /** The source folder as the newest version copied it. */
  sourceSig: string;
  /** The newest version a window showed (for installed_app_edit_seen). */
  seen: number;
  /** When the agent's last change was copied (ms). */
  updatedAt?: number;
  launchers: string[];
  /** It has launchers (the user installed it); false: kept only. */
  installed: boolean;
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
  /** The chat turn that made the newest version: that turn's edits merge into it. */
  changeTurn?: string | null;
}

export interface AppsDeps {
  workspaceOf(sessionId: string): string | null;
  funnel(step: string, detail?: string): void;
  openChat(sessionId: string): void;
  /** A new chat in the main window, in `dir`, with `draft` in its box (not sent). */
  newChat(dir: string, draft: string): void;
  /** macOS: the menu bar's "App" menu for the focused app window, or null for the bot's own. */
  appMenu(items: MenuItemConstructorOptions[] | null): void;
  onAllClosed(): void;
  /** An app was installed or uninstalled: the main window's buttons follow. */
  changed(): void;
  /** Whether `sessionId` made `page` as a new file (service-host chatMade). */
  chatMade?(sessionId: string, page: string): Promise<boolean>;
  /** Every file `sessionId`'s ledger rows name, deleted since or not. */
  chatFiles?(sessionId: string): readonly string[];
}

let deps: AppsDeps = {
  workspaceOf: () => null,
  funnel: () => undefined,
  openChat: () => undefined,
  newChat: () => undefined,
  appMenu: () => undefined,
  onAllClosed: () => undefined,
  changed: () => undefined,
};

const KEEP_VERSIONS = 5;
const MAX_BYTES = 100 * 1024 * 1024;
const MAX_FILES = 5000;

const root = (): string => join(profileBaseDir(), "installed-apps");
const registryFile = (): string => join(root(), "registry.json");
const appDir = (id: string): string => join(root(), id);
const versionDir = (id: string, n: number): string =>
  join(appDir(id), "versions", String(n));

const APP_LINK = /^abacusaibot:\/\/app\/?\?id=([a-f0-9]{16})$/i;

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

const within = (outer: string, inner: string): boolean => {
  // Windows paths ignore case: C: and c: name one drive.
  const fold = (p: string) =>
    process.platform === "win32" ? p.toLowerCase() : p;
  return (
    fold(inner) === fold(outer) ||
    fold(inner).startsWith(`${fold(outer)}${sep}`)
  );
};

/**
 * Whether `at`, links resolved, is still in `dir`: a folder of the page may
 * since have become a link out of it. A link to nowhere is never in it.
 */
const staysIn = (dir: string, at: string): boolean => {
  let probe = at;
  while (!existsSync(probe)) {
    if (lstatSync(probe, { throwIfNoEntry: false }) != null) return false;
    if (dirname(probe) === probe) return false;
    probe = dirname(probe);
  }
  return within(realDir(dir), realDir(probe));
};

const hash16 = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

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

const hasLauncher = (entry: InstalledApp): boolean => entry.installed;

export const appsList = async (): Promise<
  Array<{
    id: string;
    title: string;
    installed: boolean;
    page: string;
    sessionId: string | null;
    installedAt: string;
    updatedAt: string;
    detached: boolean;
    kind: "app" | "site";
    openedAt: string | null;
    gone: boolean;
    copy: string;
  }>
> =>
  mapLimit(installedApps(), PATH_CHECKS_AT_ONCE, async (a) => ({
    id: a.id,
    title: a.title,
    installed: hasLauncher(a),
    page: join(a.dir, a.entry),
    // Its page deleted (a replaced one's path holds another's page): what it
    // is now is its kept copy. A page that does not answer is not gone.
    gone:
      a.sourceGoneAt != null ||
      (!a.detached && (await pathState(join(a.dir, a.entry))) === "gone"),
    copy: join(versionDir(a.id, a.current), a.entry),
    sessionId: a.sessionId,
    installedAt: a.installedAt,
    updatedAt: new Date(a.updatedAt ?? Date.parse(a.installedAt)).toISOString(),
    detached: a.detached === true,
    kind: kindOfApp(a),
    openedAt: a.openedAt ? new Date(a.openedAt).toISOString() : null,
  }));

/** How many path checks run at once: each may wait on a drive that does not answer. */
export const PATH_CHECKS_AT_ONCE = 4;
/** How long a path may take to say whether it is there (an offline mapped drive or share can take many seconds). */
const PATH_CHECK_MS = 1_500;

/** `fn` over `items`, at most `limit` at a time, in order. */
export const mapLimit = async <T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> => {
  const out: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker)
  );
  return out;
};

/**
 * Whether `path` is there, asked off the main thread: "unknown" when it did
 * not answer in PATH_CHECK_MS (an offline network drive) or could not be
 * asked, which is never taken for gone.
 */
export const pathState = async (
  path: string
): Promise<"there" | "gone" | "unknown"> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"unknown">((done) => {
    timer = setTimeout(() => done("unknown"), PATH_CHECK_MS);
  });
  try {
    return await Promise.race([
      access(path).then(
        () => "there" as const,
        (error: NodeJS.ErrnoException) =>
          error?.code === "ENOENT" || error?.code === "ENOTDIR"
            ? ("gone" as const)
            : ("unknown" as const)
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** The file a target names on this computer (a path, a file: URL), or null. */
const localPathOf = (target: string): string | null => {
  if (target.startsWith("file:")) {
    try {
      return fileURLToPath(target);
    } catch {
      return null;
    }
  }
  return isAbsolute(target) ? target : null;
};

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
        const at =
          a.copies === "page"
            ? [a.entry, ...(a.pageFiles ?? [])].map((f) => join(a.dir, f))
            : [a.dir];
        return at.flatMap((p) => [resolve(p), realDir(p)]);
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
  // The page and its own files: the linked pages stay as they are.
  const files = listFiles(
    from,
    false,
    entry.copies === "page" ? entry.entry : null,
    entry.pageFiles
  );
  // A deleted folder first, so its files check against it, not its parent.
  mkdirSync(entry.dir, { recursive: true });
  for (const file of files) {
    const to = join(entry.dir, file.rel);
    if (!staysIn(entry.dir, to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(from, file.rel), to);
  }
  entry.sourceSig = signature(sourceFiles(entry));
  delete entry.sourceGoneAt;
  saveRegistry();
  stopWatching(entry.id);
  watchSource(entry);
};

/**
 * Every kept app, for an agent in any chat that is asked to change one. A
 * missing folder is put back only for the app named by `restore` (its folder
 * or page), the one the agent is about to change.
 */
export const appsForAgent = (restore?: string): AgentApp[] => {
  const list = installedApps()
    .filter((entry) => !entry.detached)
    .map((entry) => {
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
  url: string | null;
}

const HTML = /\.html?$/i;

/**
 * The file an address this app served names in its folder, judged before any
 * file-system call: null for another server's address, a bad escape, or a
 * path that names anything but a file below that folder (absolute, a drive,
 * a network share, a backslash, `..`). A refused address stays refused.
 */
export const servedPathOf = (
  target: string
): { dir: string; entry: string; full: string } | null => {
  const dir = previewDirectory(target);
  if (dir == null) return null;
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
  const full = resolve(dir, entry);
  if (full !== dir && !full.startsWith(`${dir}${sep}`)) return null;
  return { dir, entry, full };
};

/** Whether `path` is a folder: null when it is not there or does not answer in time. */
const folderAnswer = async (path: string): Promise<boolean | null> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      stat(path).then(
        (found) => found.isDirectory(),
        () => null
      ),
      new Promise<null>((done) => {
        timer = setTimeout(() => done(null), PATH_CHECK_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const sourceOf = async (target: string): Promise<Source | null> => {
  if (isLoopbackUrl(target)) {
    const served = servedPathOf(target);
    if (served == null) return null;
    const { dir, full } = served;
    let { entry } = served;
    if ((await folderAnswer(dir)) !== true) return null;
    if (entry === "" || (await folderAnswer(full)) === true) {
      const page = (await htmlPagesIn(full))[0];
      if (page == null) return null;
      entry = relative(dir, join(full, page));
    }
    if (!HTML.test(entry) || (await pathState(join(dir, entry))) !== "there")
      return null;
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
  if (!HTML.test(path) || (await pathState(path)) !== "there") return null;
  return {
    dir: dirname(path),
    entry: basename(path),
    artifact:
      isArtifactPage(path) &&
      (await pathState(join(dirname(path), "versions"))) === "there",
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
      return app ? app.id : null;
    }
    if (url.startsWith("file:")) {
      const path = fileURLToPath(url.split("#")[0]!.split("?")[0]!);
      const app = HTML.test(path) ? installedAppFor(path) : null;
      return app ? app.id : null;
    }
    if (isLoopbackUrl(url)) {
      const served = servedFile(url);
      const app = served ? installedAppFor(served.file) : null;
      return app ? app.id : null;
    }
  } catch {}
  return null;
};

export const isPagePreviewUrl = (src: string): boolean =>
  src.startsWith("file:") && storeIdForUrl(src) != null;

/**
 * `agentCanDrive`: the chat's browser, where the agent tests pages too.
 */
export const servePageStore = (
  contents: WebContents,
  agentCanDrive = false
): void => {
  serveStore(contents, storeIdForUrl, agentCanDrive);
  serveDialogs(contents);
};

// ---- Copies ----------------------------------------------------------------

/** Worded for the user: the app shows it as it is (rpc/errors.ts). */
export class AppInstallError extends InvalidInputError {
  /** Why it was refused, for the agent and the funnel; absent for other failures. */
  refusal?: Refusal;
}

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

const sourceFiles = (entry: InstalledApp): SourceFile[] =>
  listFiles(
    entry.dir,
    entry.artifact,
    entry.copies === "page" ? entry.entry : null,
    entry.pageFiles,
    false,
    entry.linkedFiles
  );

/** The files a page uses: its own, and the linked pages' (with what they use). */
interface PageUse {
  own: string[];
  linked: string[];
}

/**
 * The files a page uses, for a page whose folder is too broad to copy:
 * deploy's walk (site-pack.ts), where only a file outside the folder stops
 * it; a file missing or never sent is left out. The other pages it links
 * come too, with what they use, as far as the app's limits allow.
 */
const filesOfPage = async (
  dir: string,
  entry: string
): Promise<PageUse | PageProblem | "too_big"> => {
  try {
    const walked = await walkPage(
      join(dir, entry),
      [],
      [],
      Infinity,
      new AbortController().signal,
      () => undefined,
      false
    );
    if ("problem" in walked) return walked.problem;
    const files = walked.walked.files.filter((f) => f.relative !== entry);
    const own = files.filter((f) => f.viaPage !== true);
    let bytes = own.reduce((sum, f) => sum + f.size, 0);
    let count = own.length + 1;
    const linked: string[] = [];
    for (const file of files)
      if (
        file.viaPage === true &&
        bytes + file.size <= MAX_BYTES &&
        count < MAX_FILES
      ) {
        bytes += file.size;
        count += 1;
        linked.push(file.relative);
      }
    return { own: own.map((f) => f.relative), linked };
  } catch (error) {
    if (error instanceof SiteTooBigError) return "too_big";
    throw error;
  }
};

/** The page itself is a link out of its folder: never read in. */
class PageLinkedOutError extends Error {}

const listFiles = (
  dir: string,
  artifact: boolean,
  onlyPage: string | null = null,
  /** With `onlyPage`: the files it uses, those still there. */
  pageFiles: readonly string[] = [],
  /** A kept version: every file in it, hidden ones a page uses too. */
  all = false,
  /** With `onlyPage`: the linked pages' files, those still there and within the limits. */
  linkedFiles: readonly string[] = []
): SourceFile[] => {
  const files: SourceFile[] = [];
  let bytes = 0;
  if (onlyPage != null)
    for (const rel of [onlyPage, ...pageFiles, ...linkedFiles]) {
      const at = join(dir, rel);
      // The page must be there; a file it uses may have gone, and a link
      // put in its place is never followed.
      const stat =
        rel === onlyPage
          ? statSync(at)
          : lstatSync(at, { throwIfNoEntry: false });
      if (!staysIn(dir, at)) {
        // The page itself a link out: never read in, like a missing page.
        if (rel === onlyPage)
          throw new PageLinkedOutError("The page is outside its folder");
        continue;
      }
      if (!stat?.isFile()) continue;
      const linked = rel !== onlyPage && !pageFiles.includes(rel);
      // A linked page's file past the limits is left out, never the app.
      if (
        linked &&
        (bytes + stat.size > MAX_BYTES || files.length + 1 > MAX_FILES)
      )
        continue;
      bytes += stat.size;
      files.push({ rel, size: stat.size, mtimeMs: stat.mtimeMs });
      if (bytes > MAX_BYTES || files.length > MAX_FILES)
        throw new AppInstallError(nativeT("installedAppTooBig"));
    }
  if (onlyPage != null) return files;
  const walk = (at: string): void => {
    for (const item of readdirSync(at, { withFileTypes: true })) {
      if (!all && (item.name.startsWith(".") || item.name === "node_modules"))
        continue;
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
 * Where the chat preview may have kept this page's rows: its served origins,
 * else the file origin every file preview shares.
 */
const previewOrigins = async (source: Source): Promise<string[]> => {
  // A loopback origin keeps one localStorage for every server that ever had
  // its port: only an origin known to be this page's (served for its folder
  // now, or where it was presented in this run), never another app's rows.
  const origins: string[] = [];
  const now = servedUrlOf(join(source.dir, source.entry));
  const servedDir = now == null ? null : servedDirectoryNow(now);
  if (servedDir != null && realDir(servedDir) === realDir(source.dir))
    origins.push(new URL(now!).origin);
  for (const origin of presentedOrigins.get(pageKey(source)) ?? [])
    if (new URL(await revivePreview(`${origin}/`)).origin === origin)
      origins.push(origin);
  return origins.length > 0 ? [...new Set(origins)] : ["file://"];
};

/** The origins each page was presented at in this run (in memory only). */
const presentedOrigins = new Map<string, Set<string>>();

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

// ---- Presented pages ---------------------------------------------------------

/**
 * Every page the agent presented, by its real path: the kind it said (when it
 * said one) and that it was shown before being kept. The kind is the one
 * answer to "tool or site" for the row and list_my_apps; a page shown before
 * it was kept may hold rows the user typed in the preview.
 */
type Presented = Record<
  string,
  {
    kind?: DeliverableKind;
    at: number;
    /** Last shown with this local server's address: a front end of that server. */
    server?: string;
  }
>;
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

/**
 * A live app is its folder: whoever edits it edits that app. Only when its
 * page went missing (folder moved aside or deleted) is a page another chat
 * puts at that path a new app.
 */
const takenOver = (
  entry: InstalledApp,
  sessionId: string | null | undefined
): boolean => entry.sourceGoneAt != null && !knows(entry, sessionId);

/** Every app at this page another chat's new page replaces. */
const detachOthers = (source: Source, sessionId: string | null): void => {
  for (const entry of installedApps())
    if (
      !entry.detached &&
      pageOf(entry) === pageKey(source) &&
      takenOver(entry, sessionId)
    )
      detach(entry);
};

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
  runUpdate(entry.id);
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
  stopWatching(entry.id);
  saveRegistry();
  // The new page starts with no history: nothing of the old one's is read in.
  const presented = readPresented();
  if (presented[pageOf(entry)] != null) {
    delete presented[pageOf(entry)];
    writeAtomic(presentedFile(), JSON.stringify(presented));
  }
};

const asAppKind = (kind: DeliverableKind | undefined): "app" | "site" | null =>
  kind == null ? null : kind === "tool" || kind === "game" ? "app" : "site";

/**
 * The kept app's kind as presented. None said: an app, as only a tool or game
 * (or the user's own Install) keeps a page.
 */
const kindOfApp = (entry: InstalledApp): "app" | "site" =>
  asAppKind(entry.kind) ?? "app";

export interface AppStatus {
  installable: boolean;
  appId: string | null;
  installed: boolean;
  kind: "app" | "site";
  /** False: no kind was ever said for this page (made before kinds were recorded). */
  kindSaid: boolean;
  /** Not installable: why, in one plain line for the user (the install's own refusal). */
  why?: string;
  /** The page file it is (a served address's own page), so one page is one card. */
  page?: string;
  /** An address this app served whose file is gone: nothing to open or draw. */
  gone?: boolean;
}

/** A row asks on every change; the checks walk the page's files. */
const KEEP_CHECK_MS = 10_000;
const keepChecks = new Map<
  string,
  { at: number; why: Promise<string | null> }
>();

/** Why keeping this page would be refused, or null: the install's own checks, nothing written. */
const keepRefusal = (
  source: Source,
  sessionId: string | null
): Promise<string | null> => {
  // The page's own time in the key: a page fixed and shown again is asked anew.
  let changed = 0;
  try {
    changed = statSync(join(source.dir, source.entry)).mtimeMs;
  } catch {
    /* gone: the check says so */
  }
  const key = `${pageKey(source)}\0${sessionId ?? ""}\0${changed}`;
  const cached = keepChecks.get(key);
  if (cached != null && Date.now() - cached.at < KEEP_CHECK_MS)
    return cached.why;
  // One walk for the rows that ask at once.
  const why = planKeep(source, sessionId, () =>
    madeInChat(source, sessionId)
  ).then(
    () => null,
    (error: unknown) => {
      if (!(error instanceof AppInstallError)) throw error;
      return error.message;
    }
  );
  // As many as the ledger holds, the oldest dropped first: a page of cards
  // asked again finds every answer still here.
  if (keepChecks.size >= 2000)
    keepChecks.delete(keepChecks.keys().next().value!);
  keepChecks.set(key, { at: Date.now(), why });
  return why;
};

/**
 * Whether `target`'s file is gone from this computer: a file named by its
 * path (or file: URL) that is not there, or an address this app served whose
 * folder or the file the address names in it is not (any kind of file).
 * Another server's address is not ours to judge, nor a bad escape.
 */
const targetGone = async (target: string): Promise<boolean> => {
  const local = localPathOf(target);
  if (local != null) return (await pathState(local)) === "gone";
  if (target.startsWith("file:")) return false;
  const served = servedPathOf(target);
  return served != null && (await pathState(served.full)) === "gone";
};

/**
 * The page file another program's server on this computer serves at `url`,
 * when the chat that handed the address over wrote it: the one file of that
 * chat's whose path ends in the address's path (a folder's index.html).
 * Two such files, or none: not known.
 */
export const chatPageFor = (
  url: string,
  files: readonly string[]
): string | null => {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname).replace(/^\/+/, "");
  } catch {
    return null;
  }
  const named = HTML.test(path)
    ? path
    : `${path}${path === "" || path.endsWith("/") ? "" : "/"}index.html`;
  // Windows and macOS name files without regard to case.
  const fold = (text: string) =>
    process.platform === "win32" || process.platform === "darwin"
      ? text.toLowerCase()
      : text;
  const tail = fold(named).split("/").filter(Boolean);
  const matches = [...new Set(files)].filter((file) => {
    const parts = fold(file).split(/[\\/]/);
    return (
      parts.length > tail.length &&
      tail.every((part, i) => parts[parts.length - tail.length + i] === part)
    );
  });
  return matches.length === 1 ? matches[0]! : null;
};

const foreignPage = (
  target: string,
  sessionId: string | null | undefined
): string | null =>
  sessionId != null &&
  deps.chatFiles != null &&
  isLoopbackUrl(target) &&
  previewDirectory(target) == null
    ? chatPageFor(target, deps.chatFiles(sessionId))
    : null;

/** `promise`'s value, or `late` when it takes longer than PATH_CHECK_MS. */
const inTime = async <T, L>(promise: Promise<T>, late: L): Promise<T | L> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<L>((done) => {
        timer = setTimeout(() => done(late), PATH_CHECK_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** `rel` (from relative) names the folder itself or a path inside it. */
const insideRel = (rel: string): boolean =>
  rel === "" ||
  (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));

/**
 * Where `rel` below `root` really is, each link read and judged before it is
 * followed: a link out of the folder (another folder, a drive, a network
 * share) is never opened. "gone" when a part of it is not there; null when
 * it leads out or a part does not answer in time.
 */
export const containedIn = async (
  root: string,
  rel: string
): Promise<string | "gone" | null> => {
  const realRoot = await inTime(
    realpath(root).catch(() => null),
    null
  );
  if (realRoot == null) return null;
  const parts = rel
    .split(/[\\/]/)
    .filter((part) => part !== "" && part !== ".");
  let at = realRoot;
  let links = 0;
  while (parts.length > 0) {
    const part = parts.shift()!;
    if (part === "..") return null;
    const next = join(at, part);
    const found = await inTime(
      lstat(next).then(
        (stat) => stat,
        (error: NodeJS.ErrnoException) =>
          error.code === "ENOENT" || error.code === "ENOTDIR"
            ? ("gone" as const)
            : null
      ),
      null
    );
    if (found == null || found === "gone") return found;
    if (!found.isSymbolicLink()) {
      at = next;
      continue;
    }
    const link = await inTime(
      readlink(next).catch(() => null),
      null
    );
    if (link == null || ++links > 40 || /^(\\\\|\/\/)/.test(link)) return null;
    const back = relative(realRoot, resolve(at, link));
    if (!insideRel(back)) return null;
    parts.unshift(...back.split(sep).filter(Boolean));
    at = realRoot;
  }
  return at;
};

/**
 * The page an address this app served names, inside its folder for real (see
 * containedIn): a folder's address is its index.html, else its one page.
 * "gone" when that file is not there any more; null when it is not known.
 */
const servedPage = async (target: string): Promise<string | "gone" | null> => {
  const served = servedPathOf(target);
  if (served == null) return null;
  const at = await containedIn(served.dir, served.entry);
  if (at == null || at === "gone") return at;
  const stat = await inTime(
    lstat(at).catch(() => null),
    null
  );
  if (stat == null) return null;
  if (stat.isFile()) return HTML.test(at) ? at : null;
  if (!stat.isDirectory()) return null;
  // A folder: the page the server opens on when there is one to pick.
  const pages = await inTime(htmlPagesIn(at), null);
  if (pages == null) return null;
  if (pages.length === 0) return "gone";
  if (pages[0] !== "index.html" && pages.length > 1) return null;
  const page = await containedIn(at, pages[0]!);
  return page === "gone" ? "gone" : page;
};

/** Kept apps by the real path of their page, refreshed in the background. */
let appIndex: { at: number; pages: Map<InstalledApp, string> } | null = null;
let indexing: Promise<void> | null = null;
const APP_INDEX_MS = 30_000;

const refreshAppIndex = (): Promise<void> =>
  (indexing ??= (async () => {
    try {
      const apps = installedApps();
      const real = await mapLimit(apps, PATH_CHECKS_AT_ONCE, (app) =>
        inTime(
          realpath(join(app.dir, app.entry)).catch(() =>
            resolve(app.dir, app.entry)
          ),
          resolve(app.dir, app.entry)
        )
      );
      appIndex = {
        at: Date.now(),
        pages: new Map(apps.map((app, i) => [app, real[i]!])),
      };
    } finally {
      indexing = null;
    }
  })());

/** The kept app this chat knows at `page` (a real path): the live one, else its latest. */
const appAtPage = async (
  page: string,
  sessionId: string | null | undefined
): Promise<InstalledApp | null> => {
  if (appIndex == null) await refreshAppIndex();
  else if (Date.now() - appIndex.at > APP_INDEX_MS) void refreshAppIndex();
  const fold = (p: string) =>
    process.platform === "win32" || process.platform === "darwin"
      ? p.toLowerCase()
      : p;
  const here = [...(appIndex?.pages ?? [])]
    .filter(([app, at]) => fold(at) === fold(page) && knows(app, sessionId))
    .map(([app]) => app);
  return (
    here.find((a) => !a.detached) ??
    here.sort((a, b) => b.installedAt.localeCompare(a.installedAt))[0] ??
    null
  );
};

/**
 * A card's status, for the gallery: whether its file is gone, the page an
 * address names, and the kept app its chat knows there. No install checks
 * (Install is offered where a file opens, not on a card) and no file read
 * that waits on a drive: each answer is asynchronous with a time limit, and a
 * part that does not answer leaves the card as a plain one.
 */
export const cardStatus = async (
  target: string,
  sessionId: string | null | undefined
): Promise<{
  installable: false;
  appId: string | null;
  installed: boolean;
  kind: "app" | "site";
  kindSaid: boolean;
  gone?: true;
  page?: string;
}> => {
  const none = {
    installable: false as const,
    appId: null,
    installed: false,
    kind: "site" as const,
    kindSaid: false,
  };
  let page: string | null;
  const local = localPathOf(target);
  if (local != null) {
    const state = await pathState(local);
    if (state !== "there")
      return { ...none, ...(state === "gone" && { gone: true as const }) };
    if (!HTML.test(local)) return none;
    page = await inTime(
      realpath(local).catch(() => null),
      null
    );
  } else if (isLoopbackUrl(target) && previewDirectory(target) != null) {
    const served = await servedPage(target);
    if (served === "gone") return { ...none, gone: true };
    page = served;
  } else {
    // Another program's server: its page is the chat's own file, when the
    // chat wrote one by that name.
    const foreign = foreignPage(target, sessionId);
    if (foreign == null) return none;
    const state = await pathState(foreign);
    return state === "there"
      ? { ...none, page: foreign }
      : { ...none, ...(state === "gone" && { gone: true as const }) };
  }
  if (page == null) return none;
  const app = await appAtPage(page, sessionId);
  return app == null
    ? { ...none, page }
    : {
        ...none,
        appId: app.id,
        installed: hasLauncher(app),
        kind: kindOfApp(app),
        kindSaid: true,
        page,
      };
};

export const appStatus = async (
  target: string,
  /** The row's chat: a row from a chat that never knew the app here shows nothing. */
  sessionId?: string | null
): Promise<AppStatus> => {
  // A file is asked first, off the main thread: one on a drive that does not
  // answer (an offline share) is looked at no further, as what follows reads
  // it synchronously; one that is gone has nothing more to say.
  const local = localPathOf(target);
  if (local != null) {
    const state = await pathState(local);
    if (state !== "there")
      return {
        installable: false,
        appId: null,
        installed: false,
        kind: "site",
        kindSaid: false,
        ...(state === "gone" && { gone: true }),
      };
  }
  const source = await sourceOf(target).catch(() => null);
  // Another program's server: its page is the chat's own file, when the
  // chat wrote one by that name.
  const foreign = source == null ? foreignPage(target, sessionId) : null;
  if (source == null)
    return {
      installable: false,
      appId: null,
      installed: false,
      kind: "site",
      kindSaid: false,
      ...(foreign != null && { page: foreign }),
      // Its file deleted since (a page's, the one an address served here
      // names, or the chat's own page another server serves); another
      // server's address is not otherwise ours to judge.
      ...((foreign != null
        ? (await pathState(foreign)) === "gone"
        : await targetGone(target)) && { gone: true }),
    };
  // The ledger's own spelling of the file, so its rows and this answer match.
  const page = canonicalPath(join(source.dir, source.entry));
  // The app this row's chat knows at this page: the live one, or the chat's
  // own older app a newer one replaced (it opens its own last version).
  const entry = knownAppAt(source, sessionId);
  if (entry == null && liveAppAt(source) != null)
    return {
      installable: false,
      appId: null,
      installed: false,
      kind: "site",
      kindSaid: false,
      page,
    };
  const said = entry ? null : asAppKind(readPresented()[pageKey(source)]?.kind);
  // Not kept yet: Install is offered only where it would work, the same
  // checks an install runs, so a click is never the first to hear no.
  const why =
    entry == null
      ? await keepRefusal(source, sessionId ?? null).catch(() => null)
      : null;
  if (why != null)
    return {
      installable: false,
      appId: null,
      installed: false,
      kind: said ?? "site",
      kindSaid: said != null,
      why,
      page,
    };
  return {
    installable: true,
    appId: entry ? entry.id : null,
    installed: entry != null && hasLauncher(entry),
    kind: entry ? kindOfApp(entry) : (said ?? "site"),
    kindSaid: entry != null || said != null,
    page,
  };
};

/**
 * A page the agent presented, with the kind it said: noted (the one answer to
 * "tool or site", and that it was shown), a known app's kind follows, and a
 * tool or game is kept (its copy and store, no launcher) when `keep`. The
 * same rules as an install: one app per page, the chat's own folder, the size
 * caps. `created`: this call kept it, so the chat offers to install it once.
 */
export const presentPage = async (
  target: string,
  kind: DeliverableKind | undefined,
  sessionId: string | null,
  keep: boolean,
  /** Presented with the address of a local server not ours (an app's). */
  withServer: string | null = null
): Promise<{ created: boolean; notKept?: string }> => {
  const source = await sourceOf(target).catch(() => null);
  if (source == null)
    // A tool or game shown only at a local server's address (not one this
    // app serves): what it shows lives in that server, so it is not kept,
    // and the user hears why.
    return keep &&
      (kind === "tool" || kind === "game") &&
      isLoopbackUrl(target) &&
      previewDirectory(target) == null
      ? {
          created: false,
          notKept: notKeptLine({ cause: "needs_server", file: target }),
        }
      : { created: false };
  const presented = readPresented();
  const key = pageKey(source);
  if (source.url != null)
    presentedOrigins.set(
      key,
      (presentedOrigins.get(key) ?? new Set()).add(new URL(source.url).origin)
    );
  // Shown before as something else: the user may have typed rows into it.
  const shownBefore = presented[key] != null;
  presented[key] = {
    ...((kind ?? presented[key]?.kind)
      ? { kind: kind ?? presented[key]?.kind }
      : {}),
    at: presented[key]?.at ?? Date.now(),
    // As last shown: shown again alone, it is judged on its own.
    ...(withServer != null && { server: withServer }),
  };
  const keys = Object.keys(presented).sort(
    (a, b) => presented[a]!.at - presented[b]!.at
  );
  for (const old of keys.slice(0, Math.max(0, keys.length - 1000)))
    delete presented[old];
  writeAtomic(presentedFile(), JSON.stringify(presented));
  const live = liveAppAt(source);
  if (live && !takenOver(live, sessionId)) {
    if (kind != null) live.kind = kind;
    addSession(live, sessionId);
    saveRegistry();
    unfreeze(live);
    return { created: false };
  }
  // Only a tool or a game is kept by itself. A page shown with no kind is
  // not; its row offers Install where the install's checks pass.
  if (!keep || (kind !== "tool" && kind !== "game")) return { created: false };
  detachOthers(source, sessionId);
  try {
    await registerApp(source, sessionId, false, shownBefore, kind, () =>
      madeInChat(source, sessionId)
    );
  } catch (error) {
    // Said to the agent, which tells the user in one line why.
    if (error instanceof AppInstallError && error.refusal != null)
      return refusalTold(false, error.refusal.cause)
        ? { created: false, notKept: notKeptLine(error.refusal) }
        : { created: false };
    throw error;
  }
  deps.funnel("installed_app_kept");
  return { created: true };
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
  if (existing && takenOver(existing, sessionId)) {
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
  else
    id = await registerApp(source, sessionId, true, true, undefined, () =>
      madeInChat(source, sessionId)
    );
  const entry = readRegistry()[id]!;
  deps.funnel(
    "installed_app_install",
    source.artifact ? "artifact" : source.url != null ? "site" : "file"
  );
  if (by === "agent") deps.funnel("installed_app_agent_install");
  return { id, title: entry.title };
};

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

/**
 * Whether `sessionId` made the page as a new file (or copied one it made):
 * it may keep it wherever it sits. A page of the user's own project it only
 * edited or showed is not its.
 */
const madeInChat = async (
  source: Source,
  sessionId: string | null
): Promise<boolean> =>
  sessionId != null &&
  ((await deps
    .chatMade?.(sessionId, join(source.dir, source.entry))
    .catch(() => false)) ??
    false);

/** Scripts read for a server they need: the page and these, each this big at most. */
const SERVER_SCAN = { files: 30, bytes: 1024 * 1024 };

/**
 * What the page asks of a local server, if anything (needs-server.ts): shown
 * with one's address, or one written into the page or the scripts it copies.
 */
const pageServerNeed = (
  source: Source,
  /** What the page's walk reached: its own scripts, never a test beside it. */
  reached: readonly string[]
): string | null => {
  const shownWith = readPresented()[pageKey(source)]?.server;
  if (shownWith != null) return shownWith;
  // The page and the scripts it loads (a library's bundle is not its code).
  // A script's requests go from the page, so its folder is what they name.
  const scanned = [
    source.entry,
    ...reached.filter(
      (rel) =>
        /\.m?js$/i.test(rel) &&
        !/(?:^|[\\/])(?:node_modules|vendor|libs?)[\\/]|\.min\.m?js$/i.test(rel)
    ),
  ].slice(0, SERVER_SCAN.files);
  for (const rel of scanned) {
    const path = join(source.dir, rel);
    let text: string;
    try {
      if (statSync(path).size > SERVER_SCAN.bytes) continue;
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const need = serverNeed(
      text,
      (asked) => existsSync(join(source.dir, ...asked.split("/"))),
      /\.html?$/i.test(rel)
    );
    if (need != null) return need;
  }
  return null;
};

/** What keeping a page copies, once every check that can refuse it passed. */
interface KeepPlan {
  copies: "page" | "folder";
  files: SourceFile[];
  pageFiles?: string[];
  linkedFiles?: string[];
}

/**
 * Every check that can refuse keeping a page, run before anything is written:
 * an install, a keep, and whether a row offers Install at all ask the same.
 * Throws an AppInstallError with its refusal; nothing is counted here.
 */
const planKeep = async (
  source: Source,
  sessionId: string | null,
  /** The chat made the page as a new file: kept wherever it sits (asked only for a page outside its folder). */
  madeHere: boolean | (() => Promise<boolean>) = false
): Promise<KeepPlan> => {
  let copies: "page" | "folder" = usesFilesBeside(
    join(source.dir, source.entry)
  )
    ? "folder"
    : "page";
  // The message says what was found, not a guess at it.
  const refuse = (
    _reason: "too_broad" | "too_big",
    key: string,
    values?: Record<string, string>,
    cause?: RefusalCause
  ): never => {
    const error = new AppInstallError(nativeT(key, values));
    error.refusal = {
      cause: cause ?? "too_big",
      ...(values?.file != null && { file: values.file }),
    };
    throw error;
  };
  const linkedOut = (error: unknown): void => {
    if (error instanceof PageLinkedOutError)
      refuse("too_broad", "installedAppPageLinked", undefined, "page_link");
  };
  // Only what the chat made: its own folder, or a page it made as a new file
  // anywhere (the Desktop, Downloads), copied with just its own files.
  const workspace = sessionId == null ? null : deps.workspaceOf(sessionId);
  const inside =
    workspace != null && within(realDir(workspace), realDir(source.dir));
  if (
    !inside &&
    !(typeof madeHere === "function" ? await madeHere() : madeHere)
  )
    refuse("too_broad", "installedAppOutsideChat", undefined, "outside_chat");
  // Its folder whole when it is the page's own and not too big; else (home,
  // a shared workspace, a full folder) the page and the files it uses.
  let files: SourceFile[] | null = null;
  try {
    if (
      copies === "page" ||
      // Only a folder of its own in the chat's folder is copied whole. One
      // elsewhere (the Desktop, Downloads, a project): the page and what it
      // uses, below, never the rest of that folder.
      (inside && !siteDirTooBroad(source.dir, workspace))
    )
      files = listFiles(
        source.dir,
        source.artifact,
        copies === "page" ? source.entry : null
      );
  } catch (error) {
    linkedOut(error);
    // Too big to copy whole: the page and its files, below.
    if (!(error instanceof AppInstallError)) throw error;
  }
  let pageFiles: string[] | undefined;
  let linkedFiles: string[] | undefined;
  if (files == null) {
    copies = "page";
    const used = await filesOfPage(source.dir, source.entry);
    // Only the page's own check is strict: a link (not a file) or gone.
    if (used === "too_big" || "kind" in used)
      return used === "too_big"
        ? refuse("too_big", "installedAppTooBig")
        : refuse(
            "too_broad",
            used.kind === "outside"
              ? "installedAppUsesOutside"
              : used.kind === "not-sent"
                ? "installedAppPageLinked"
                : "installedAppCannotInstall",
            { file: used.file },
            walkCause(used.kind)
          );
    pageFiles = used.own;
    linkedFiles = used.linked;
    try {
      files = listFiles(
        source.dir,
        source.artifact,
        source.entry,
        pageFiles,
        false,
        linkedFiles
      );
    } catch (error) {
      linkedOut(error);
      if (error instanceof AppInstallError)
        refuse("too_big", "installedAppTooBig");
      throw error;
    }
  }
  // A front end of a server is no app: it opens with no server behind it.
  // Only what the page loads is read: a folder copied whole also holds the
  // agent's own test scripts (one that opens http://localhost:8000). A page
  // it links to asks from its own folder: its own files only.
  const reached =
    pageFiles ??
    (await filesOfPage(source.dir, source.entry).then((used) =>
      typeof used === "object" && "own" in used ? used.own : []
    ));
  const server = pageServerNeed(source, reached);
  if (server != null)
    refuse(
      "too_broad",
      "installedAppNeedsServer",
      { file: server },
      "needs_server"
    );
  return {
    copies,
    files: files!,
    ...(pageFiles != null && { pageFiles }),
    ...(linkedFiles != null && { linkedFiles }),
  };
};

const registerApp = async (
  source: Source,
  sessionId: string | null,
  launcher: boolean,
  /** The preview may hold rows the user typed: read them in. */
  userRows: boolean,
  kind?: DeliverableKind,
  /** The chat made the page as a new file: kept wherever it sits (asked only for a page outside its folder). */
  madeHere: boolean | (() => Promise<boolean>) = false
): Promise<string> => {
  // A fresh id for every app kept: a new page at a reused path never meets
  // an older app's rows or data. One store per kept page.
  const id = hash16(`${pageKey(source)}\0${Date.now()}\0${Math.random()}`);
  const registry = readRegistry();
  let plan: KeepPlan;
  try {
    plan = await planKeep(source, sessionId, madeHere);
  } catch (error) {
    // Counted here, not in the check: a row asking whether to offer Install
    // refuses nothing.
    if (error instanceof AppInstallError && error.refusal != null) {
      const { cause } = error.refusal;
      if (refusalTold(launcher, cause))
        deps.funnel(
          "installed_app_refused",
          cause === "too_big"
            ? refusalDetail(launcher, "too_big")
            : refusalDetail(launcher, "too_broad", cause)
        );
    }
    throw error;
  }
  const { copies, files, pageFiles, linkedFiles } = plan;
  copyVersion(id, 1, source.dir, files);

  // Shown before as something else (or installed from a page): what its
  // preview kept is the user's, read in now, once. Kept at its first
  // presentation, the preview held only the agent's tests.
  if (userRows && storeIsEmpty(id))
    try {
      for (const origin of await previewOrigins(source))
        importLocalStorage(id, await readOriginStorage(origin));
    } catch (error) {
      console.warn("[installed-app] could not read the page's old data", error);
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
    copies,
    ...(pageFiles != null && { pageFiles }),
    ...(linkedFiles != null && linkedFiles.length > 0 && { linkedFiles }),
    sessionId,
    installedAt: new Date().toISOString(),
    versions: [1],
    current: 1,
    times: { 1: Date.now() },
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
  if (!storeIsEmpty(id))
    for (const contents of webContents.getAllWebContents())
      if (storeIdForUrl(contents.getURL()) === id) contents.reload();
  deps.changed();
  return id;
};

const updateFromSource = (
  id: string,
  /** The turn the change was made in, when read before a wait. */
  turn = editingTurn()
): boolean => {
  const entry = readRegistry()[id];
  if (!entry || entry.detached || entry.sourceGoneAt != null) return false;
  if (!existsSync(join(entry.dir, entry.entry))) {
    // Gone (moved aside or deleted): frozen from now on, never taking a
    // page someone else puts here later as its own.
    entry.sourceGoneAt = Date.now();
    stopWatching(entry.id);
    saveRegistry();
    return false;
  }
  let files: SourceFile[];
  try {
    files = sourceFiles(entry);
  } catch (error) {
    console.warn("[installed-app] not updated:", (error as Error).message);
    return false;
  }
  const sig = signature(files);
  if (sig === entry.sourceSig) return false;
  // The agent's steps on one request make one version (one line under
  // Versions). One change: the same chat turn, and only while the newest is
  // current: after switching to another version an edit makes a new newest.
  const newest = Math.max(...entry.versions);
  const sameChange =
    entry.versions.length > 1 &&
    entry.current === newest &&
    turn != null &&
    entry.changeTurn === turn;
  const n = sameChange ? newest : newest + 1;
  copyVersion(id, n, entry.dir, files);
  if (!sameChange) {
    entry.versions.push(n);
    entry.changeTurn = turn;
  }
  entry.current = n;
  entry.times = { ...entry.times, [n]: Date.now() };
  entry.sourceSig = sig;
  entry.updatedAt = Date.now();
  // The oldest go; the current one is n here, the newest.
  for (const old of entry.versions.splice(
    0,
    Math.max(0, entry.versions.length - KEEP_VERSIONS)
  )) {
    rmSync(versionDir(id, old), { recursive: true, force: true });
    delete entry.times[old];
  }
  saveRegistry();
  reloadWindow(id);
  return true;
};

/**
 * The chat's folder back to a version's files, so the agent's next edit and a
 * reinstall start from it: its files written over, and files only the undone
 * version had removed. Not a change of the agent's: no new version.
 */
/** Each app's version switches: a page walk begun before one is out of date. */
const switches = new Map<string, number>();

const writeBack = (
  entry: InstalledApp,
  from: number,
  dropped: number
): void => {
  if (!existsSync(entry.dir)) return;
  switches.set(entry.id, (switches.get(entry.id) ?? 0) + 1);
  const kept = new Set(
    listFiles(versionDir(entry.id, from), false, null, [], true).map(
      (f) => f.rel
    )
  );
  // The linked pages and their files are copied for the app's links only:
  // never written back over what another chat or the user has there now.
  const linked = new Set(
    (entry.linkedFiles ?? []).map((rel) =>
      sep === "\\" ? rel.replaceAll("/", "\\") : rel
    )
  );
  for (const rel of kept) {
    if (linked.has(rel)) continue;
    const to = join(entry.dir, rel);
    // Never through a folder that has become a link out of the page's.
    if (!staysIn(entry.dir, to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(versionDir(entry.id, from), rel), to);
  }
  // A page copied with its files: those may be the user's own (a photo the
  // page shows), never removed. It uses that version's files again, so the
  // folder reads as that version and no new one is made from it. In the
  // page walk's form: "/" between folders, on Windows too.
  if (entry.pageFiles != null)
    entry.pageFiles = [...kept]
      .filter((rel) => !linked.has(rel))
      .map((rel) => (sep === "\\" ? rel.replaceAll("\\", "/") : rel))
      .filter((rel) => rel !== entry.entry);
  else
    for (const file of listFiles(
      versionDir(entry.id, dropped),
      false,
      null,
      [],
      true
    ))
      if (!kept.has(file.rel))
        if (staysIn(entry.dir, join(entry.dir, file.rel)))
          rmSync(join(entry.dir, file.rel), { force: true });
  entry.sourceSig = signature(sourceFiles(entry));
};

/** The app switched to one of its kept versions; nothing is deleted. */
export const switchVersion = (id: string, to: number): boolean => {
  const entry = readRegistry()[id];
  if (!entry || to === entry.current || !entry.versions.includes(to))
    return false;
  const from = entry.current;
  // The page's own folder first: if that fails, it gets the current version
  // again and nothing changes, so a switch is never half done.
  try {
    writeBack(entry, to, from);
  } catch (error) {
    console.warn("[installed-app] switch not written back", id, error);
    try {
      writeBack(entry, from, to);
    } catch {
      // As it was: the next update reads the folder again.
    }
    return false;
  }
  entry.current = to;
  entry.seen = Math.max(entry.seen, to);
  // The agent's next edit starts a new change.
  entry.changeTurn = null;
  saveRegistry();
  reloadWindow(id);
  return true;
};

/**
 * "Change this app…": a new chat in the app's folder. A folder that is gone
 * gets the current version back first (a fresh one when it cannot), so the
 * chat edits the live app as any edit of its folder does.
 */
const changeInChat = (id: string): void => {
  const entry = readRegistry()[id];
  if (!entry) return;
  const page = join(entry.dir, entry.entry);
  // Its path holds another app's page now: never written over.
  const taken =
    entry.detached === true || (entry.sourceGoneAt != null && existsSync(page));
  if (taken || !existsSync(page)) {
    try {
      if (taken) throw new Error("its path is another app's now");
      restoreSource(entry);
    } catch {
      entry.dir = join(
        app.getPath("documents"),
        "AbacusAI Bot apps",
        `${safeFileName(entry.title)}-${id.slice(0, 6)}`
      );
      delete entry.detached;
      restoreSource(entry);
    }
  }
  deps.newChat(
    entry.dir,
    nativeT("installedAppChangeDraft", { name: entry.title })
  );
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
  const answer = await showBox(parent, options);
  return { yes: answer.response === 0, deleteData: answer.checkboxChecked };
};

const removeApp = (entry: InstalledApp, deleteData: boolean): void => {
  const id = entry.id;
  windows.get(id)?.close();
  stopWatching(id);
  removeLaunchers(entry.launchers);
  delete readRegistry()[id];
  removeIconFiles(appDir(id));
  for (const name of ["versions", "window.json"])
    rmSync(join(appDir(id), name), { recursive: true, force: true });
  if (deleteData) {
    deleteStore(id);
    rmSync(appDir(id), { recursive: true, force: true });
  }
  try {
    rmdirSync(appDir(id));
  } catch {}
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

const exportData = async (id: string, parent: BaseWindow): Promise<void> => {
  const entry = readRegistry()[id];
  if (!entry) return;
  const name = safeFileName(entry.title);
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
  writeFileSync(filePath, json ? exportJson(entry.id) : exportCsv(entry.id));
  deps.funnel("installed_app_export", json ? "json" : "csv");
};

// ---- Watching the source ----------------------------------------------------

const watchers = new Map<string, { close(): void }>();

/** Source changes waiting out a burst of writes, by app id. */
const pendingUpdates = new Map<string, NodeJS.Timeout>();

const runUpdate = (id: string): void => {
  clearTimeout(pendingUpdates.get(id));
  pendingUpdates.delete(id);
  // A page kept by itself: the files it uses now, first. Also one kept
  // when it used none yet: a stylesheet or a picture it links later comes
  // with it, or the app would show the page bare.
  const entry = readRegistry()[id];
  const turn = editingTurn();
  if (entry?.copies === "page" && !entry.detached) {
    const began = switches.get(id);
    void filesOfPage(entry.dir, entry.entry)
      .then((used) => {
        if (used === "too_big" || "kind" in used)
          console.warn("[installed-app] its page's files not read:", id, used);
        else if (began === switches.get(id)) {
          entry.pageFiles = used.own;
          if (used.linked.length > 0) entry.linkedFiles = used.linked;
          else delete entry.linkedFiles;
          // Watched by its files' folders (a broad folder): a new folder
          // its page now uses is watched too.
          stopWatching(id);
          watchSource(entry);
        }
      })
      .catch(() => undefined)
      .finally(() => updateNow(id, turn));
    return;
  }
  updateNow(id, turn);
};

const updateNow = (id: string, turn: string | null): void => {
  try {
    updateFromSource(id, turn);
  } catch (error) {
    console.warn("[installed-app] update failed", id, error);
  }
};

const stopWatching = (id: string): void => {
  watchers.get(id)?.close();
  watchers.delete(id);
};

const watchSource = (entry: InstalledApp): void => {
  if (watchers.has(entry.id) || !existsSync(entry.dir)) return;
  const changed = (_event: string, name: string | Buffer | null): void => {
    const file = String(name ?? "");
    if (/(^|[\\/])(\.|node_modules([\\/]|$))/.test(file)) return;
    clearTimeout(pendingUpdates.get(entry.id));
    pendingUpdates.set(
      entry.id,
      setTimeout(() => runUpdate(entry.id), 1000)
    );
  };
  // A page kept by itself watches only the folders its files are in, never
  // the tree below: a page in a project (D:\\Projects, ~/code/repo) would
  // watch node_modules and every build. A file it starts to use is watched
  // once the page's change re-reads them (runUpdate).
  const broad = entry.copies === "page";
  const folders = broad
    ? [
        ...new Set(
          [
            entry.entry,
            ...(entry.pageFiles ?? []),
            ...(entry.linkedFiles ?? []),
          ].map((rel) => dirname(join(entry.dir, rel)))
        ),
      ].filter((folder) => existsSync(folder))
    : [entry.dir];
  const open: FSWatcher[] = [];
  const closeAll = (): void => {
    for (const each of open) each.close();
    watchers.delete(entry.id);
  };
  try {
    for (const folder of folders) {
      const watcher = watch(folder, { recursive: !broad }, changed);
      watcher.on("error", closeAll);
      open.push(watcher);
    }
    watchers.set(entry.id, {
      close: () => open.forEach((each) => each.close()),
    });
  } catch (error) {
    for (const each of open) each.close();
    console.warn("[installed-app] cannot watch", entry.dir, error);
  }
};

const warnedFull = new Set<string>();

/** At start: catch up on edits made while the app was closed, then watch. */
export const startInstalledApps = (appDeps: AppsDeps): void => {
  deps = appDeps;
  // A turn's last edits land in its own version, before the turn closes.
  onTurnEnding(() => {
    for (const id of pendingUpdates.keys()) runUpdate(id);
  });
  setStoreRoot(
    root(),
    (id) => {
      const entry = readRegistry()[id];
      console.warn("[installed-app] data over 5 MB not saved", id);
      if (warnedFull.has(id)) return;
      warnedFull.add(id);
      void dialog.showMessageBox({
        type: "warning",
        message: nativeT("installedAppDataFull", { name: entry?.title ?? "" }),
      });
    },
    reloadKeepingTyped
  );
  for (const entry of installedApps()) {
    if (entry.detached) continue;
    // Changes made while the app was closed, with the files its page uses now.
    runUpdate(entry.id);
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
  } catch {}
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

const formatTime = (
  at: Date,
  timeStyle: "short" | "medium" = "short"
): string => {
  try {
    return new Intl.DateTimeFormat(nativeLocaleTag(), {
      dateStyle: "medium",
      timeStyle,
    }).format(at);
  } catch {
    return at.toLocaleString();
  }
};

const backupLine = (entry: InstalledApp): string => {
  const at = lastBackupAt(entry.id);
  if (at == null) return nativeT("installedAppNoBackupYet");
  return nativeT("installedAppLastBackup", { time: formatTime(at) });
};

const versionTime = (entry: InstalledApp, n: number): Date => {
  const at = entry.times?.[n];
  if (at != null) return new Date(at);
  try {
    return statSync(versionDir(entry.id, n)).mtime;
  } catch {
    return new Date(Date.parse(entry.installedAt));
  }
};

const menuItems = (id: string): MenuItemConstructorOptions[] => {
  const entry = readRegistry()[id];
  const window = windows.get(id);
  if (!entry || !window) return [];
  return [
    {
      label: nativeT("installedAppChange"),
      click: () => changeInChat(id),
    },
    {
      label: nativeT("installedAppVersions"),
      // Newest first, the current one ticked.
      submenu: [...entry.versions].reverse().map((n) => ({
        // With seconds: two changes a minute apart still read apart.
        label: formatTime(versionTime(entry, n), "medium"),
        type: "checkbox" as const,
        checked: n === entry.current,
        click: () => {
          if (switchVersion(id, n)) deps.funnel("installed_app_undo");
          else refreshMenu(id);
        },
      })),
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
  if (!window || window.isDestroyed()) return;
  // macOS has one menu bar: its "App" menu follows the focused app window.
  if (process.platform === "darwin") {
    if (window.isFocused()) deps.appMenu(menuItems(id));
    return;
  }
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

export const relabelAppWindows = (): void => {
  for (const id of windows.keys()) refreshMenu(id);
};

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
  } catch {}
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
  } catch {}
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
  // Opens on the current version; reloads when an update lands.
  runUpdate(id);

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
  if (process.platform === "darwin") {
    window.on("focus", () => refreshMenu(id));
    window.on("blur", () => deps.appMenu(null));
  }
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
  // Also when only the content area changes: the menu bar coming back
  // after a page's full screen does not resize the window.
  window.contentView.on("bounds-changed", fit);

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
  // A page's full screen is Electron's own (it needs only the permission
  // above): setting it here as well hid the menu bar for good on leaving.
  // A browser's keys (the Mac menu has them): F11, reload, close, zoom.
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
  // The page closed itself (window.close()): its window goes too, else it
  // stays empty and opening the app again shows that blank window.
  contents.once("destroyed", () => {
    if (!window.isDestroyed()) window.close();
  });
  return true;
};
