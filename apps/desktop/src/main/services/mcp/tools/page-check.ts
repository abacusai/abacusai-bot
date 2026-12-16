import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isLoopbackUrl } from "@abacus-ai/agent/deliverable-url";
import { BrowserWindow, session, type Session } from "electron";

import { containedPath, listServed } from "../../agent-tools/static-server";
import { checkGameIn, GAME_NEEDS_NETWORK } from "./page-game";
import {
  addEntries,
  hasDarkSet,
  lookAtPage,
  lookProblems,
  pressControls,
  readingProblems,
  readPage,
  withoutListeners,
  type PageLook,
  type PageProblem,
  type PageReading,
} from "./page-look";
import { safePageFile, type PageAccess } from "./page-rounds";

/**
 * A page the chat made, looked at the way a person meets it before the bot
 * calls it done: at a phone's width and a desktop's, then each visible
 * control pressed once. What a person would hit goes back to the model in
 * plain words. Nothing found says nothing. A check that runs out of time
 * is reported as incomplete.
 */

const WIDTHS = [
  { width: 390, height: 844, name: "a phone" },
  { width: 1280, height: 800, name: "a desktop" },
] as const;
const LOAD_MS = 6_000;
export const PAGE_LOOK_BUDGET_MS = 20_000;
const MAX_CONTROLS = 12;
/**
 * The findings a request that got no answer could cause, by what it was: a
 * script or data the page reads leaves its script failing and its buttons
 * unwired; a stylesheet leaves it unstyled; the page or a frame, anything.
 * Only those are held back: a missing font sheet says nothing of a button.
 */
// A template library that did not arrive leaves its {{name}} showing.
const CODE = [
  "script",
  "press-error",
  "dead",
  "lost",
  "placeholder",
  ...GAME_NEEDS_NETWORK,
];
const STYLE = ["sheet", "unstyled", "contrast", "contrast-dark", "tiny"];
const EXPLAINS: Record<string, readonly string[]> = {
  mainFrame: [...CODE, ...STYLE],
  subFrame: [...CODE, ...STYLE],
  script: CODE,
  xhr: CODE,
  webSocket: CODE,
  object: CODE,
  other: CODE,
  stylesheet: STYLE,
};

/**
 * The findings that stand: none a request that got no answer could explain.
 * `failed`: what each such request was (a resourceType; "xhr" for one the
 * page's console reported failing). A script that did not arrive explains
 * the page's code failing only where the page shows it was needed: its code
 * stopped on an error, or it loads modules, whose missing imports stop them
 * silently. An analytics script offline leaves a dead button dead.
 */
export const heldBack = <P extends { kind: string }>(
  problems: readonly P[],
  failed: ReadonlyMap<string, string>,
  scriptNeeded: boolean
): P[] => {
  const explained = new Set(
    [...failed.values()].flatMap((type) =>
      type === "script" && !scriptNeeded ? [] : (EXPLAINS[type] ?? [])
    )
  );
  return problems.filter((p) => !explained.has(p.kind));
};
/**
 * In the page: of its own files that failed ([URL, type]), those it needed. A
 * script counts where a <script> asks for it and nothing handles its failure
 * (an optional load with onerror does not), or with no element on a page of
 * modules (a static import; a caught import() is the miss left); a sheet where
 * a <link> asks for it that is on, not an alternate, and not for print or
 * speech (a phone-only sheet counts), or where an own sheet @imports it. Also
 * its <base href>, which moves every path.
 */
export function neededFiles(
  files: [string, string][],
  modules: boolean
): {
  needed: string[];
  base: string | null;
} {
  const bare = (u: string) => u.split("#")[0];
  const needed = files.flatMap(([url, type]) => {
    const need = ((): boolean => {
      for (const el of Array.from(
        document.querySelectorAll<HTMLScriptElement>("script[src]")
      ))
        if (bare(el.src) === bare(url))
          return el.onerror == null && !el.hasAttribute("onerror");
      for (const el of Array.from(
        document.querySelectorAll<HTMLLinkElement>(
          "link[rel~=stylesheet][href]"
        )
      ))
        if (bare(el.href) === bare(url))
          return (
            !el.disabled &&
            !/\balternate\b/i.test(el.rel) &&
            !/^\s*(print|speech)\s*$/i.test(el.media)
          );
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue;
        }
        for (const rule of Array.from(rules))
          if (
            rule instanceof CSSImportRule &&
            bare(new URL(rule.href, sheet.href ?? location.href).href) ===
              bare(url)
          )
            return true;
      }
      return type === "script" && modules;
    })();
    return need ? [url] : [];
  });
  const b = document.querySelector("base[href]");
  return { needed, base: b == null ? null : b.getAttribute("href") };
}

/**
 * The page's own scripts and stylesheets that did not load, in plain words.
 * A path from the top ("/app.js") works only on the server the page was made
 * for: opened as a file it means the top of the computer.
 */
export const missingProblem = (
  missing: ReadonlyMap<string, string>,
  file: string,
  base: string | null = null,
  pageUrl: string | null = null
): PageProblem | null => {
  if (missing.size === 0) return null;
  const pageDir = path.dirname(path.resolve(file));
  let served: string | null = null;
  try {
    if (pageUrl != null && /^https?:/.test(pageUrl))
      served = new URL(".", pageUrl).href;
  } catch {
    // A file page.
  }
  const shown: string[] = [];
  let fromTop = false;
  for (const url of missing.keys()) {
    let at = url;
    try {
      const u = new URL(url);
      at = decodeURIComponent(u.pathname);
      if (served != null && url.startsWith(served))
        at = decodeURIComponent(url.slice(served.length).split(/[?#]/)[0]!);
      if (u.protocol === "file:") {
        // fileURLToPath, not the pathname: on Windows that is /C:/...
        const local = fileURLToPath(u);
        if (local.startsWith(pageDir + path.sep))
          at = path.relative(pageDir, local).split(path.sep).join("/");
        else fromTop = true;
      }
    } catch {
      // Shown as it is.
    }
    shown.push(at);
  }
  const list = shown.slice(0, 4).join(", ");
  return {
    kind: "missing",
    text:
      fromTop && base != null
        ? `Its own files do not load: ${list}. Its <base href="${base}"> sends every relative path there, and opened as a file that is the top of the computer. Remove the <base> element, or hand over the address of the server that serves the page instead of the file.`
        : fromTop
          ? `Its own files do not load: ${list}. They are outside the page's folder: opened as a file, a path that starts with / means the top of the computer, and served, nothing outside the folder is reachable. Write each path relative to the page, to a file in its folder (styles.css, not /styles.css or ../styles.css), or hand over the address of the server that serves the page instead of the file.`
          : `Its own files do not load: ${list}. Check each path (relative to the page) and that the file is there.`,
  };
};

/** A script error that is a request failing, not the page's own code. */
const NETWORK_ERROR =
  /Failed to fetch|NetworkError|Load failed|blocked by CORS|Fetch API cannot load|URL scheme "?file"? is not supported|net::ERR_(?!FILE_NOT_FOUND)/i;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A URL on one of the chat's own static servers (loopback, its port). */
const servedByUs = (url: string): boolean => {
  try {
    const origin = new URL(url).origin;
    return listServed().some((s) => s.url === origin);
  } catch {
    return false;
  }
};

/** What a page loads from a CDN that changes nothing anywhere: code, styles, fonts, pictures. */
const STATIC_TYPES = new Set(["script", "stylesheet", "font", "image"]);
/** The CDNs pages load libraries and fonts from. */
const ASSET_HOSTS = new Set([
  "cdnjs.cloudflare.com",
  "cdn.jsdelivr.net",
  "unpkg.com",
  "esm.sh",
  "cdn.tailwindcss.com",
  "code.jquery.com",
  "ajax.googleapis.com",
  "fonts.googleapis.com",
  "fonts.gstatic.com",
]);
/**
 * What one check may reach: its page's folder (null for a page another
 * program's server shows), and the one server showing it (null for a file
 * page). `refused`: what it was refused, which stays refused.
 */
export interface PageScope {
  root: string | null;
  /** The exact origin of the one server showing the page (scheme, host, port); null for a file. */
  origin: string | null;
  refused?: Set<string>;
  denied?: (file: string) => boolean;
  outside?: boolean;
}
/** Per session: the scope of the check running in it. */
const scopes = new WeakMap<Session, PageScope>();

/** The path a file URL names on this computer; null for a network share. */
const localFile = (url: string): string | null => {
  try {
    const u = new URL(url);
    if (u.protocol !== "file:" || u.host !== "") return null;
    const file = fileURLToPath(u);
    return /^(\\\\|\/\/)/.test(file) ? null : path.resolve(file);
  } catch {
    return null;
  }
};
/**
 * A file URL the page may read: on this computer (never a network share),
 * inside its folder, judged on the path alone (no `..`, no other drive). What
 * its markup names beside the folder (a `../theme.css`, a `/style.css`) is
 * refused and reported as incomplete coverage.
 */
const ownFile = (url: string, root: string | null): boolean => {
  const file = localFile(url);
  if (file == null || root == null) return false;
  const rel = path.relative(root, file);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
  );
};
/**
 * A URL on the one server showing the page: its exact origin, so localhost and
 * 127.0.0.1 are not taken for each other, and [::1] or https://localhost are
 * its own when the page is shown there.
 */
const onItsServer = (url: string, origin: string | null): boolean => {
  if (origin == null) return false;
  try {
    const u = new URL(url);
    return isLoopbackUrl(u.origin) && u.origin === origin;
  } catch {
    return false;
  }
};
/** The page's own: a file it may read (ownFile), or its server. */
const ownUrl = (url: string, scope: PageScope | undefined): boolean =>
  scope != null &&
  (url.startsWith("file:")
    ? ownFile(url, scope.root)
    : onItsServer(url, scope.origin));

/**
 * A request the check lets through, from the first load to the last key:
 * reads only (GET, HEAD) of the page's own files (ownFile, its one server)
 * and of static files (code, styles, fonts, pictures) from the CDNs above.
 * Nothing else, GET included: a GET on load or on a press can send a message,
 * call a webhook or count a visit. A page that needs live data from the web
 * is not judged on it (heldBack, and the hand-over says so).
 */
export const pageRequestAllowed = (
  url: string,
  method: string,
  type: string,
  scope: PageScope | undefined
): boolean => {
  if (/^(data|blob|devtools):/.test(url)) return true;
  if (!/^(GET|HEAD)$/.test(method)) return false;
  if (ownUrl(url, scope)) return true;
  if (!url.startsWith("https:")) return false;
  try {
    return STATIC_TYPES.has(type) && ASSET_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
};

/**
 * pageRequestAllowed, then for a file where it really is: a link in the
 * folder that leads out of it (to another folder, a drive, a share) is
 * refused before it is followed (containedPath). Whatever was refused stays
 * refused for the rest of the check.
 */
export const pageRequestPasses = async (
  url: string,
  method: string,
  type: string,
  scope: PageScope | undefined
): Promise<boolean> => {
  if (scope?.refused?.has(url) === true) return false;
  let pass = pageRequestAllowed(url, method, type, scope);
  if (
    scope?.root != null &&
    (url.startsWith("file:") || onItsServer(url, scope.origin))
  ) {
    let missing = false;
    const file = url.startsWith("file:")
      ? localFile(url)
      : path.resolve(
          scope.root,
          "." + decodeURIComponent(new URL(url).pathname)
        );
    if (pass && file != null) {
      const real = await containedPath(scope.root, file, scope.denied, () => {
        missing = true;
      });
      pass = real != null || (missing && !url.startsWith("file:"));
    }
    if (!pass && !missing && (method === "GET" || method === "HEAD"))
      scope.outside = true;
  }
  if (!pass) scope?.refused?.add(url);
  return pass;
};

/**
 * What one page loaded from `url` may reach (pageRequestPasses): the folder a
 * chat's server serves it from, or nothing on disk for another program's
 * server; that server's port either way.
 */
export const servedScope = (url: string): PageScope => {
  let port: number | null = null;
  let origin: string | null = null;
  try {
    const u = new URL(url);
    port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    origin = u.origin;
  } catch {
    // Not a URL: nothing of its own.
  }
  // Our own servers listen on 127.0.0.1 only.
  const served = origin?.startsWith("http://127.0.0.1:")
    ? listServed().find((s) => s.port === port)
    : undefined;
  return {
    root: served == null ? null : path.resolve(served.directory),
    origin,
    refused: new Set(),
  };
};

/**
 * What a checked page may never do, in any session it is loaded in: ask for a
 * permission (camera, microphone, location, notifications, devices), have one
 * granted on a check, or start a download. Set before the first navigation.
 */
export const sealPermissions = (ses: Session): void => {
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  );
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
};

/**
 * Holds `ses` to what the page at `url` may reach (pageRequestPasses), before
 * anything loads in it: the proof that a served page runs loads it before the
 * page check does, under the same rules. Says whether it refused anything:
 * an error the page threw may then be that refusal's.
 */
export const holdToPage = (ses: Session, url: string): (() => boolean) => {
  const scope = servedScope(url);
  // The first proof's own session: the same denials as the page look's.
  sealPermissions(ses);
  ses.webRequest.onBeforeRequest((details, callback) => {
    void pageRequestPasses(
      details.url,
      details.method,
      details.resourceType,
      scope
    ).then(
      (pass) => callback({ cancel: !pass }),
      () => callback({ cancel: true })
    );
  });
  return () => (scope.refused?.size ?? 0) > 0;
};

/**
 * In-memory sessions, sealed: only the requests pageRequestPasses lets
 * through, no permissions, no downloads. Each
 * records the requests it refused or that failed, for the check running in
 * it. One per check running at once; kept for reuse, since Electron never
 * frees a session.
 */
const freeSessions: Session[] = [];
/**
 * What a page's code waits on: a script, a stylesheet, data it fetches, a
 * socket, a frame. A font, an image or a beacon that did not arrive leaves
 * no script failing and no button unwired.
 */
const WAITED_ON = new Set([
  "mainFrame",
  "subFrame",
  "script",
  "stylesheet",
  "xhr",
  "webSocket",
  "object",
  "other",
]);
/** Errors that are no failure to answer: a load the page itself dropped, a cache miss retried. */
const NOT_UNANSWERED = /^net::ERR_(ABORTED|CACHE_MISS)$/;
/** Per session: each request that got no answer (its URL) and what it was. */
const unanswered = new WeakMap<Session, Map<string, string>>();
/** Per session: the page's own pictures (a file, our server) that failed. */
const missingPictures = new WeakMap<Session, Set<string>>();
/** Per session: the page's own scripts and stylesheets that failed (URL → type). */
const missingFiles = new WeakMap<Session, Map<string, string>>();
let sessionsMade = 0;
const sealedSession = (): Session => {
  const ses = session.fromPartition(`page-look-${++sessionsMade}`);
  // Once per URL: a refused request also errors (ERR_BLOCKED_BY_CLIENT).
  const note = (url: string, type: string) => {
    const list = unanswered.get(ses);
    if (list != null && list.size < 20) list.set(url.slice(0, 120), type);
  };
  ses.webRequest.onBeforeRequest((details, callback) => {
    void pageRequestPasses(
      details.url,
      details.method,
      details.resourceType,
      scopes.get(ses)
    )
      .catch(() => false)
      .then((allowed) => {
        if (!allowed && WAITED_ON.has(details.resourceType))
          note(details.url, details.resourceType);
        callback({ cancel: !allowed });
      });
  });
  // Offline, a name that does not resolve, a refused connection: no answer
  // either. A file outside the authorized folder makes the look incomplete.
  const ownPicture = (url: string, type: string) => {
    const scope = scopes.get(ses);
    if (!ownUrl(url, scope) && !(scope?.root != null && localFile(url) != null))
      return;
    if (type === "script" || type === "stylesheet") {
      const files = missingFiles.get(ses);
      if (files != null && files.size < 20) files.set(url, type);
      return;
    }
    if (type !== "image") return;
    const set = missingPictures.get(ses);
    if (set != null && set.size < 20) set.add(url);
  };
  ses.webRequest.onCompleted((details) => {
    if (details.statusCode >= 400)
      ownPicture(details.url, details.resourceType);
  });
  ses.webRequest.onErrorOccurred((details) => {
    if (!NOT_UNANSWERED.test(details.error))
      ownPicture(details.url, details.resourceType);
    if (
      WAITED_ON.has(details.resourceType) &&
      !NOT_UNANSWERED.test(details.error) &&
      !/^(data|blob|devtools):/.test(details.url) &&
      !ownUrl(details.url, scopes.get(ses))
    )
      note(details.url, details.resourceType);
  });
  sealPermissions(ses);
  return ses;
};

/** The window a page is checked in: hidden, sealed, and drawn offscreen at a
 * full frame rate. A plain hidden window gets about 2 animation frames a
 * second on Linux once a page draws a canvas, so a game loop or a settle that
 * waits on frames would crawl; offscreen it gets 60, and capturePage still
 * works. */
export const checkWindow = (ses: Session) => {
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: WIDTHS[0].width,
    height: WIDTHS[0].height,
    webPreferences: {
      session: ses,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      disableDialogs: true,
      backgroundThrottling: false,
      offscreen: true,
    },
  });
  win.webContents.setFrameRate(60);
  return win;
};

/** Bundlers and frameworks whose page source is not what runs. */
const BUILD_TOOLS =
  /^(vite|webpack|parcel|next|react-scripts|@angular\/cli|astro|nuxt|@sveltejs\/kit|svelte|rollup|esbuild|turbopack|gatsby|vue-cli-service|@vue\/cli-service)$/;

/**
 * A page a build tool makes (a project's source, not what runs): a
 * package.json beside it that runs or depends on a bundler, or a page whose
 * scripts name source files (.ts, .tsx, .jsx, /src/). Read off the main
 * thread; an unreadable file counts as none.
 */
const builtByTool = async (
  file: string,
  access: PageAccess
): Promise<boolean> => {
  // Only a package.json really in the page's folder, and a small one: a link
  // leading out of it is never followed.
  const dir = path.dirname(path.resolve(file));
  const manifest = await containedPath(
    dir,
    path.join(dir, "package.json"),
    access.denied
  );
  const stat =
    manifest == null
      ? null
      : await fs.promises.stat(manifest).catch(() => null);
  const pkg =
    manifest == null || !stat?.isFile() || stat.size > 256 * 1024
      ? null
      : await fs.promises
          .readFile(manifest, "utf8")
          .then((text) => JSON.parse(text) as Record<string, unknown>)
          .catch(() => null);

  const names = ["dependencies", "devDependencies"].flatMap((k) =>
    Object.keys((pkg?.[k] as Record<string, unknown> | undefined) ?? {})
  );
  const scripts = Object.values(
    (pkg?.scripts as Record<string, unknown> | undefined) ?? {}
  ).join(" ");
  if (
    names.some((n) => BUILD_TOOLS.test(n)) ||
    /\b(vite|webpack|parcel|next|react-scripts|ng|astro|nuxt|rollup|esbuild|gatsby)\b/.test(
      scripts
    )
  )
    return true;
  const page = await safePageFile(file, access);
  const html =
    page == null
      ? ""
      : await fs.promises.readFile(page, "utf8").catch(() => "");
  return /<script[^>]+src=["'][^"']*(\.(tsx?|jsx)|\/src\/)[^"']*["']/i.test(
    html
  );
};

export interface PageCheck {
  problems: PageProblem[];
  ms: number;
  /** Why the page was not looked at, or not to the end: the hand-over says so rather than call it checked. */
  unchecked?: string;
  /** Live data from the web the page reads, which the check does not load: what it needs it was not judged on. */
  partial?: boolean;
  /** A game on the page was played: what was pressed and what it did (gamePlayedLine). */
  played?: string;
}

/**
 * Looks at `file` (loaded from `url` when one of the chat's servers serves
 * it) at each width, then presses its controls. `unchecked` says why it was
 * not looked at, or not to the end; null only when stopped.
 */
export const checkPageLook = async (
  file: string,
  url: string | null,
  signal?: AbortSignal,
  /** The user's own words in this chat: a phrase they wrote is theirs. */
  asked = "",
  access?: PageAccess
): Promise<PageCheck | null> => {
  if (signal?.aborted) return null;
  const budget = new AbortController();
  const stop =
    signal == null ? budget.signal : AbortSignal.any([signal, budget.signal]);
  const timer = setTimeout(() => budget.abort(), PAGE_LOOK_BUDGET_MS);
  try {
    const result = await Promise.race([
      inspectPage(file, url, stop, asked, access),
      new Promise<null>((resolve) =>
        stop.addEventListener("abort", () => resolve(null), { once: true })
      ),
    ]);
    return budget.signal.aborted && !signal?.aborted
      ? {
          problems: [],
          ms: PAGE_LOOK_BUDGET_MS,
          unchecked: "the check ran out of time",
        }
      : result;
  } finally {
    clearTimeout(timer);
  }
};

const inspectPage = async (
  file: string,
  url: string | null,
  signal: AbortSignal,
  asked: string,
  authorized?: PageAccess
): Promise<PageCheck | null> => {
  const started = Date.now();
  const unchecked = (why: string): PageCheck => ({
    problems: [],
    ms: Date.now() - started,
    unchecked: why,
  });
  // Shown at another program's server (a dev server): its file alone does
  // not run, and this window may not reach that server.
  if (url != null && !servedByUs(url))
    return unchecked("it is shown by another program's server");
  const served =
    url == null
      ? undefined
      : listServed().find((s) => s.url === new URL(url).origin);
  if (url != null && served == null) return unchecked("no matching server");
  const access = {
    ...authorized,
    root: path.resolve(
      served?.directory ?? authorized?.root ?? path.dirname(file)
    ),
  };
  if ((await safePageFile(file, access)) == null)
    return unchecked(
      "the page is not a file in its own folder on this computer"
    );
  // A project's page built by a tool: its source file is not what runs (a
  // Vite index.html names /src/main.tsx). A plain page beside a package.json
  // that only installs a library is still looked at.
  if (signal.aborted) return null;
  if (await builtByTool(file, access))
    return unchecked("a build tool makes the page that runs");
  if (signal.aborted) return null;
  const problems: PageProblem[] = [];
  const ses = freeSessions.pop() ?? sealedSession();
  const scope: PageScope = {
    ...access,
    origin: served == null || url == null ? null : new URL(url).origin,
    refused: new Set(),
  };
  scopes.set(ses, scope);
  const failed = new Map<string, string>();
  unanswered.set(ses, failed);
  const pictures = new Set<string>();
  missingPictures.set(ses, pictures);
  const ownMissing = new Map<string, string>();
  missingFiles.set(ses, ownMissing);
  let base: string | null = null;
  const win = checkWindow(ses);
  const contents = win.webContents;
  contents.setAudioMuted(true);
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  const errors: string[] = [];
  contents.on("console-message", (event) => {
    if (event.level !== "error") return;
    const line = event.message.split("\n")[0]!.slice(0, 160);
    // A request the page's code made that got no answer (a file page's
    // fetch, CORS). Chromium's own line for any failed resource (a picture, a
    // font) is not one: the requests themselves are noted by what they were.
    if (line.startsWith("Failed to load resource")) return;
    if (NETWORK_ERROR.test(line)) failed.set(line, "xhr");
    else if (line.startsWith("Uncaught") && errors.length < 6)
      errors.push(line);
  });
  let navigationFailed = false;
  contents.on("did-navigate", (_event, _url, status) => {
    if (status >= 400) navigationFailed = true;
  });
  let finished = false;
  // What a game on the page did when played, for the hand-over.
  let played: string | undefined;
  let modules = false;
  const look = async () => {
    const loaded = await Promise.race([
      (url == null ? win.loadFile(file) : win.loadURL(url)).then(() => true),
      sleep(LOAD_MS).then(() => false),
    ]);
    if (!loaded || navigationFailed || signal.aborted) return;
    await sleep(400);
    modules = (await contents
      .executeJavaScript(`!!document.querySelector('script[type="module"]')`)
      .catch(() => false)) as boolean;
    for (const [i, view] of WIDTHS.entries()) {
      if (signal.aborted) return;
      if (i > 0) {
        win.setContentSize(view.width, view.height);
        await sleep(400);
      }
      const seen = (await contents.executeJavaScript(
        `(${lookAtPage.toString()})()`
      )) as PageLook;
      const found = lookProblems(seen, view.name);
      if (i === 0) {
        const reading = (await contents.executeJavaScript(
          `(${readPage.toString()})(${JSON.stringify([...pictures])}, true)`
        )) as PageReading;
        found.push(...readingProblems(reading, asked));
        // A page with a dark set is read again as a dark system shows it:
        // dark text on a dark card reaches everyone in dark mode.
        const dark = (await contents
          .executeJavaScript(`(${hasDarkSet.toString()})()`)
          .catch(() => false)) as boolean;
        if (dark && !signal?.aborted) {
          const debug = contents.debugger;
          try {
            debug.attach("1.3");
            await debug.sendCommand("Emulation.setEmulatedMedia", {
              features: [{ name: "prefers-color-scheme", value: "dark" }],
            });
            const inDark = (await contents.executeJavaScript(
              `(${readPage.toString()})([], false)`
            )) as PageReading;
            if (inDark.contrast.length > 0)
              found.push({
                kind: "contrast-dark",
                text: `In dark mode some text is hard to read against what is behind it: ${inDark.contrast.join(", ")}, under 3:1 where reading text needs 4.5:1. Fix the dark colours (the prefers-color-scheme: dark set).`,
              });
            await debug.sendCommand("Emulation.setEmulatedMedia", {
              features: [],
            });
          } catch {
            // No dark rendering here: the light reading stands alone.
          } finally {
            if (debug.isAttached()) debug.detach();
          }
        }
      }
      for (const problem of found)
        // Stylesheet findings are the same at every width: once.
        if (!problems.some((p) => p.kind === problem.kind))
          problems.push(problem);
    }
    const loadErrors = errors.length;
    // Two entries added as a person would, then the page reloaded: a page
    // that keeps entries (it stored them, or listed both) and shows none
    // after a reload loses people's entries.
    const n = Math.floor(Math.random() * 9000 + 1000);
    const tokens = [`pagecheck${n}a`, `pagecheck${n}b`];
    const has = `${JSON.stringify(tokens)}.some((t) => document.body.innerText.toLowerCase().includes(t))`;
    const entry = (await contents
      .executeJavaScript(
        `(${addEntries.toString()})(${JSON.stringify(tokens)})`
      )
      .catch(() => null)) as {
      label: string;
      stored: boolean;
      shown: boolean;
    } | null;
    if (entry != null && !signal?.aborted) {
      await sleep(300);
      const keeps =
        entry.stored ||
        (entry.shown &&
          (await contents
            .executeJavaScript(
              `${JSON.stringify(tokens)}.every((t) => document.body.innerText.toLowerCase().includes(t))`
            )
            .catch(() => false)) === true);
      if (
        keeps &&
        (await contents.executeJavaScript(has).catch(() => false)) === true
      ) {
        const atReload = errors.length;
        const reloaded = await Promise.race([
          new Promise<boolean>((resolve) => {
            contents.once("did-finish-load", () => resolve(true));
            contents.once(
              "did-fail-load",
              (_event, _code, _message, _url, main) => {
                if (main) resolve(false);
              }
            );
            contents.reload();
          }),
          sleep(LOAD_MS).then(() => false),
        ]);
        if (!reloaded || navigationFailed || signal.aborted) return;
        await sleep(800);
        // The page's load errors again: already said.
        errors.length = atReload;
        if ((await contents.executeJavaScript(has).catch(() => true)) === false)
          problems.push({
            kind: "lost",
            text: `Entries may be lost when the page is reloaded: two added with "${entry.label}" were gone after a reload. Save entries (localStorage) on every change and read them back on load.`,
          });
      }
    }
    const pressed = (await contents.executeJavaScript(
      `(${pressControls.toString()})(${MAX_CONTROLS})`
    )) as { pressed: number; quiet: Array<{ id: number; label: string }> };
    await sleep(300);
    let dead: string[] = [];
    if (pressed.quiet.length > 0) {
      const debug = contents.debugger;
      try {
        debug.attach("1.3");
        dead = await withoutListeners(
          (method, params) => debug.sendCommand(method, params),
          pressed.quiet
        );
      } catch {
        // No way to ask what listens: say nothing rather than guess.
      } finally {
        if (debug.isAttached()) debug.detach();
      }
    }
    if (loadErrors > 0)
      problems.push({
        kind: "script",
        text: `The page's script fails as it loads: ${errors.slice(0, loadErrors).join(" | ")}`,
      });
    if (errors.length > loadErrors)
      problems.push({
        kind: "press-error",
        text: `Pressing its controls makes the page's script fail: ${errors.slice(loadErrors).join(" | ")}`,
      });
    if (dead.length > 0)
      problems.push({
        kind: "dead",
        text: `Pressing ${dead.map((d) => `"${d}"`).join(", ")} may do nothing: nothing listens to it, and the page did not change, scroll or open anything. Wire it up, or remove it if it is not needed.`,
      });
    // Of its own files that failed, only those it needed.
    if (ownMissing.size > 0) {
      const need = (await contents
        .executeJavaScript(
          `(${neededFiles.toString()})(${JSON.stringify([...ownMissing])}, ${modules})`
        )
        .catch(() => null)) as { needed: string[]; base: string | null } | null;
      if (need != null) {
        for (const u of ownMissing.keys())
          if (!need.needed.includes(u)) ownMissing.delete(u);
        base = need.base;
      }
    }
    problems.push(
      ...(await checkGameIn(
        contents,
        started,
        signal,
        started + PAGE_LOOK_BUDGET_MS - 1500,
        [...errors],
        (line) => {
          played = line;
        }
      ))
    );
    finished = true;
  };
  try {
    if (signal?.aborted) return null;
    await Promise.race([
      // Past the budget or a Stop the window is gone under it: its end is moot.
      look(),
      new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true })
      ),
    ]);
  } catch {
    // A page that cannot be opened here is still the model's to present.
  } finally {
    if (!win.isDestroyed()) win.destroy();
    scopes.delete(ses);
    unanswered.delete(ses);
    missingPictures.delete(ses);
    missingFiles.delete(ses);
    void ses
      .clearStorageData()
      .catch(() => undefined)
      .then(() => freeSessions.push(ses));
  }
  const ms = Date.now() - started;
  if (scope.outside)
    return unchecked("a resource was outside the authorized preview folder");
  if (!finished) {
    console.info(`[page-check] ${ms}ms: not finished`);
    if (signal?.aborted) return null;
    return unchecked(
      "the check ran out of time or the page could not be opened"
    );
  }
  // No finding without evidence the page itself is at fault. The page's own
  // missing script or sheet is that evidence, and explains what it left
  // undone, so it is said instead.
  const kept = heldBack(
    heldBack(problems, failed, errors.length > 0 || modules),
    ownMissing,
    true
  );
  const missing = missingProblem(ownMissing, file, base, url);
  if (missing != null) kept.unshift(missing);
  console.info(
    `[page-check] ${ms}ms: ${kept.map((p) => p.kind).join(",") || "nothing"} found${
      kept.length < problems.length
        ? ` (not said, ${failed.size} request(s) unanswered: ${problems
            .filter((p) => !kept.includes(p))
            .map((p) => p.kind)
            .join(",")})`
        : ""
    }`
  );
  // Live data it asked the web for and was refused: not judged on it.
  const partial = [...failed].some(
    ([u, type]) => /^https?:/.test(u) && !servedByUs(u) && type !== "stylesheet"
  );
  return {
    problems: kept,
    ms,
    ...(played != null && { played }),
    ...(partial && { partial }),
  };
};
