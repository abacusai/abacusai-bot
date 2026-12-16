import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isLoopbackUrl } from "@abacus-ai/agent/deliverable-url";
import { BrowserWindow, session, type Session } from "electron";

import { listServed } from "../../agent-tools/static-server";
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

/**
 * A page the chat made, looked at the way a person meets it before the bot
 * calls it done: at a phone's width and a desktop's, then each visible
 * control pressed once. What a person would hit goes back to the model in
 * plain words. Nothing found says nothing. A check that runs out of time
 * reports nothing (null), so a slow page never holds up the hand-over.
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
          ? `Its own files do not load: ${list}. Opened as a file, a path that starts with / means the top of the computer. Write each path relative to the page (styles.css, not /styles.css), or hand over the address of the server that serves the page instead of the file.`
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
    const u = new URL(url);
    return (
      u.protocol === "http:" &&
      /^(127\.0\.0\.1|localhost)$/.test(u.hostname) &&
      listServed().some((s) => s.port === Number(u.port))
    );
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
 * A request the check lets through. Looking at a page: its own files, and the
 * web read the way the preview reads it (https GET). Pressing its controls,
 * typing entries and playing it (`acting`): its own files and static files
 * from the CDNs above, nothing else, GET included, since a GET can send a
 * message or call a webhook just as well.
 */
export const pageRequestAllowed = (
  url: string,
  method: string,
  type: string,
  acting: boolean
): boolean => {
  if (/^(file|data|blob|devtools):/.test(url) || servedByUs(url)) return true;
  if (!url.startsWith("https:") || !/^(GET|HEAD)$/.test(method)) return false;
  if (!acting) return true;
  try {
    return STATIC_TYPES.has(type) && ASSET_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
};
/** Sessions whose check is pressing, typing or playing (pageRequestAllowed). */
const acting = new WeakSet<Session>();

/**
 * In-memory sessions, sealed: the requests pageRequestAllowed lets through,
 * no local servers but the chat's own, no permissions, no downloads. Each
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
    const allowed = pageRequestAllowed(
      details.url,
      details.method,
      details.resourceType,
      acting.has(ses)
    );
    if (!allowed && WAITED_ON.has(details.resourceType))
      note(details.url, details.resourceType);
    callback({ cancel: !allowed });
  });
  // Offline, a name that does not resolve, a refused connection: no answer
  // either. The page's own missing file is its own fault and still counts.
  const ownPicture = (url: string, type: string) => {
    if (!(url.startsWith("file:") || servedByUs(url))) return;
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
      !/^(file|data|blob|devtools):/.test(details.url) &&
      !servedByUs(details.url)
    )
      note(details.url, details.resourceType);
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  );
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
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

export interface PageCheck {
  problems: PageProblem[];
  ms: number;
  /** A game on the page was played: what was pressed and what it did (gamePlayedLine). */
  played?: string;
}

/**
 * Looks at `file` (loaded from `url` when one of the chat's servers serves
 * it) at each width, then presses its controls. Null: it could not be
 * opened or ran out of time, so it was not looked at.
 */
export const checkPageLook = async (
  file: string,
  url: string | null,
  signal?: AbortSignal,
  /** The user's own words in this chat: a phrase they wrote is theirs. */
  asked = ""
): Promise<PageCheck | null> => {
  // Shown at another program's server (a dev server): its file alone does
  // not run, and this window may not reach that server. Not looked at.
  if (url != null && isLoopbackUrl(url) && !servedByUs(url)) return null;
  // A project's page built by a tool (package.json beside it): its source
  // file is not what runs (a Vite index.html names /src/main.tsx), from a
  // file or served as it is. A built folder (dist) has none. Not looked at
  // also means a plain page in a folder where npm installed a library is
  // never checked: no findings there is not "checked".
  if (fs.existsSync(path.join(path.dirname(file), "package.json"))) return null;
  const started = Date.now();
  const problems: PageProblem[] = [];
  const ses = freeSessions.pop() ?? sealedSession();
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
  let finished = false;
  // What a game on the page did when played, for the hand-over.
  let played: string | undefined;
  let modules = false;
  const look = async () => {
    await Promise.race([
      (url != null && servedByUs(url)
        ? win.loadURL(url)
        : win.loadFile(file)
      ).catch(() => undefined),
      sleep(LOAD_MS),
    ]);
    await sleep(400);
    modules = (await contents
      .executeJavaScript(`!!document.querySelector('script[type="module"]')`)
      .catch(() => false)) as boolean;
    for (const [i, view] of WIDTHS.entries()) {
      if (signal?.aborted) return;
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
    // From here the check acts as a person would: only static files load.
    acting.add(ses);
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
        await Promise.race([
          new Promise<void>((resolve) => {
            contents.once("did-finish-load", () => resolve());
            contents.reload();
          }),
          sleep(LOAD_MS),
        ]);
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
      look().catch(() => undefined),
      sleep(PAGE_LOOK_BUDGET_MS),
      new Promise<void>((resolve) =>
        signal?.addEventListener("abort", () => resolve(), { once: true })
      ),
    ]);
  } catch {
    // A page that cannot be opened here is still the model's to present.
  } finally {
    if (!win.isDestroyed()) win.destroy();
    acting.delete(ses);
    unanswered.delete(ses);
    missingPictures.delete(ses);
    missingFiles.delete(ses);
    void ses
      .clearStorageData()
      .catch(() => undefined)
      .then(() => freeSessions.push(ses));
  }
  const ms = Date.now() - started;
  if (!finished) {
    console.info(`[page-check] ${ms}ms: not finished`);
    return null;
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
  return { problems: kept, ms, ...(played != null && { played }) };
};
