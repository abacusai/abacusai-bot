import { BrowserWindow, session, type Session } from "electron";

import { listServed } from "../../agent-tools/static-server";
import {
  lookAtPage,
  lookProblems,
  pressControls,
  withoutListeners,
  type PageLook,
  type PageProblem,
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
 * Findings a missing answer from the network could cause: a library or API
 * the page reads that did not arrive leaves its script failing and its
 * buttons unwired. They are not evidence the page is broken when any of its
 * requests was refused here or failed.
 */
const NEEDS_NETWORK = new Set([
  "script",
  "press-error",
  "dead",
  "sheet",
  "unstyled",
]);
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

/**
 * In-memory sessions, sealed: the page's own files, and the web read the way
 * the preview reads it (https GET), nothing that could change anything
 * elsewhere (no other method, no local servers but the chat's own), no
 * permissions, no downloads. Each records the requests it refused or that
 * failed, for the check running in it. One per check running at once; kept
 * for reuse, since Electron never frees a session.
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
const unanswered = new WeakMap<Session, string[]>();
let sessionsMade = 0;
const sealedSession = (): Session => {
  const ses = session.fromPartition(`page-look-${++sessionsMade}`);
  const note = (url: string) => {
    const list = unanswered.get(ses);
    if (list != null && list.length < 20) list.push(url.slice(0, 120));
  };
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed =
      /^(file|data|blob|devtools):/.test(details.url) ||
      servedByUs(details.url) ||
      (details.url.startsWith("https:") && /^(GET|HEAD)$/.test(details.method));
    if (!allowed && WAITED_ON.has(details.resourceType)) note(details.url);
    callback({ cancel: !allowed });
  });
  // Offline, a name that does not resolve, a refused connection: no answer
  // either. The page's own missing file is its own fault and still counts.
  ses.webRequest.onErrorOccurred((details) => {
    if (
      WAITED_ON.has(details.resourceType) &&
      !NOT_UNANSWERED.test(details.error) &&
      !/^(file|data|blob|devtools):/.test(details.url) &&
      !servedByUs(details.url)
    )
      note(details.url);
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  );
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  return ses;
};

export interface PageCheck {
  problems: PageProblem[];
  ms: number;
}

/**
 * Looks at `file` (loaded from `url` when one of the chat's servers serves
 * it) at each width, then presses its controls. Null: it could not be
 * opened or ran out of time, so it was not looked at.
 */
export const checkPageLook = async (
  file: string,
  url: string | null,
  signal?: AbortSignal
): Promise<PageCheck | null> => {
  const started = Date.now();
  const problems: PageProblem[] = [];
  const ses = freeSessions.pop() ?? sealedSession();
  const failed: string[] = [];
  unanswered.set(ses, failed);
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
    },
  });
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
    // A request the page made that got no answer (a file page's fetch, CORS).
    if (NETWORK_ERROR.test(line)) failed.push(line);
    else if (line.startsWith("Uncaught") && errors.length < 6)
      errors.push(line);
  });
  let finished = false;
  const look = async () => {
    await Promise.race([
      (url != null && servedByUs(url)
        ? win.loadURL(url)
        : win.loadFile(file)
      ).catch(() => undefined),
      sleep(LOAD_MS),
    ]);
    await sleep(400);
    for (const [i, view] of WIDTHS.entries()) {
      if (signal?.aborted) return;
      if (i > 0) {
        win.setContentSize(view.width, view.height);
        await sleep(400);
      }
      const seen = (await contents.executeJavaScript(
        `(${lookAtPage.toString()})()`
      )) as PageLook;
      for (const problem of lookProblems(seen, view.name))
        // Stylesheet findings are the same at every width: once.
        if (!problems.some((p) => p.kind === problem.kind))
          problems.push(problem);
    }
    const loadErrors = errors.length;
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
    unanswered.delete(ses);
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
  // No finding without evidence the page itself is at fault.
  const kept =
    failed.length > 0
      ? problems.filter((p) => !NEEDS_NETWORK.has(p.kind))
      : problems;
  console.info(
    `[page-check] ${ms}ms: ${kept.map((p) => p.kind).join(",") || "nothing"} found${
      kept.length < problems.length
        ? ` (not said, ${failed.length} request(s) unanswered: ${problems
            .filter((p) => !kept.includes(p))
            .map((p) => p.kind)
            .join(",")})`
        : ""
    }`
  );
  return { problems: kept, ms };
};
