import type { WebContents } from "electron";

import type { PageProblem } from "./page-look";

/**
 * A game the chat made, played for a few seconds the way a person first
 * tries one: is anything drawn, do the keys (arrows, space, WASD, Enter) and
 * a click on it change anything, does it keep running, does playing make its
 * script fail. And on any page: does a double-click on a button open the same
 * dialog twice. Only pages that look like a game (a large canvas, an
 * animation loop, or keys listened to) are played; any other page gets only
 * the double-click check. No Electron here: the checker drives it through a
 * `GameDriver` (the app's hidden window, or a test browser), and the page
 * functions are self-contained (sent as Function.prototype.toString).
 */

/** A picture of part of the page: `data` is 4 bytes a pixel (RGBA or BGRA). */
export interface Shot {
  width: number;
  height: number;
  data: Uint8Array;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the checker can do to the page. */
export interface GameDriver {
  /** Runs an expression in the page and returns its (JSON) value. */
  eval: <T>(expression: string) => Promise<T>;
  /** The pixels of `rect` (CSS pixels) as drawn on screen. Null when it cannot be taken. */
  shot: (rect: Rect) => Promise<Shot | null>;
  /** A real key press held `ms` (code as in KeyboardEvent.code: "ArrowLeft", "Space", "KeyW", "Enter"). */
  key: (code: string, ms: number) => Promise<void>;
  /** A real click at page coordinates. */
  click: (x: number, y: number) => Promise<void>;
  /** A DevTools protocol command to the page. */
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  /** The page's uncaught errors since the driver was made, first line each. */
  errors: () => string[];
}

/** The keys a person tries first on a game. */
/** How a person names each key pressed. */
const KEY_NAMES: Record<string, string> = {
  Enter: "Enter",
  Space: "Space",
  ArrowLeft: "the left arrow",
  ArrowUp: "the up arrow",
  ArrowRight: "the right arrow",
  ArrowDown: "the down arrow",
  KeyW: "W",
  KeyA: "A",
  KeyS: "S",
  KeyD: "D",
};

export const GAME_KEYS = [
  "Enter",
  "Space",
  "ArrowRight",
  "ArrowUp",
  "ArrowLeft",
  "ArrowDown",
  "KeyD",
  "KeyW",
  "KeyA",
  "KeyS",
] as const;
const KEY_HOLD_MS = 110;
/**
 * requestAnimationFrame calls in a LOOP_WATCH_MS watch that make a running
 * loop. The check window draws offscreen at 60 frames a second, so a loop
 * calls it about 30 times in the watch; an animation that has ended, 0.
 */
export const LOOP_CALLS = 3;
/** How long a loop is watched to be seen running. */
const LOOP_WATCH_MS = 500;
/** The game is judged running or stopped this long after load. */
export const RUNNING_AFTER_MS = 3_000;
const MAX_DOUBLE_CLICKS = 12;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * In the page: counts requestAnimationFrame calls from now on (a running
 * game calls it every frame). Run as the page starts, it counts from load.
 * Self-contained.
 */
export function countFrames(): void {
  const w = window as unknown as {
    __pageCheckRaf?: number;
    __pageCheckPaint?: () => Promise<void>;
    requestAnimationFrame: typeof requestAnimationFrame;
  };
  if (w.__pageCheckRaf == null) {
    w.__pageCheckRaf = 0;
    const raf = w.requestAnimationFrame.bind(window);
    // Let the game draw and the browser present that frame. Use the original
    // scheduler so the check itself never counts as a running game loop.
    w.__pageCheckPaint = () =>
      new Promise<void>((resolve) => {
        // A hidden window can still supply screenshots when frame callbacks
        // stall. Bound the wait, then let the captures decide what changed.
        const timer = setTimeout(resolve, 100);
        raf(() =>
          raf(() => {
            clearTimeout(timer);
            resolve();
          })
        );
      });
    w.requestAnimationFrame = (cb: FrameRequestCallback) => {
      w.__pageCheckRaf = (w.__pageCheckRaf ?? 0) + 1;
      return raf(cb);
    };
  }
}

/** In the page: the largest visible canvas. Self-contained. */
export function gameProbe(): {
  canvas: Rect | null;
  canvases: number;
} {
  let best: Rect | null = null;
  let bestEl: HTMLCanvasElement | null = null;
  const all = Array.from(document.querySelectorAll("canvas"));
  for (const canvas of all) {
    const r = canvas.getBoundingClientRect();
    const style = getComputedStyle(canvas);
    if (style.visibility === "hidden" || style.display === "none") continue;
    // A game's canvas, not a sparkline or an icon.
    if (r.width < 150 || r.height < 100) continue;
    if (bestEl == null || r.width * r.height > best!.width * best!.height) {
      bestEl = canvas;
      best = { x: r.left, y: r.top, width: r.width, height: r.height };
    }
  }
  // On screen, in viewport coordinates (what a click and a picture take).
  if (bestEl != null) {
    bestEl.scrollIntoView({ block: "center", inline: "center" });
    const r = bestEl.getBoundingClientRect();
    const x = Math.max(0, r.left);
    const y = Math.max(0, r.top);
    best = {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(Math.min(r.right, window.innerWidth) - x),
      height: Math.round(Math.min(r.bottom, window.innerHeight) - y),
    };
    if (best.width < 20 || best.height < 20) best = null;
  }
  return { canvas: best, canvases: all.length };
}

/** In the page: requestAnimationFrame calls counted so far (gameProbe started it). */
export function rafCalls(): number {
  return (window as unknown as { __pageCheckRaf?: number }).__pageCheckRaf ?? 0;
}

/**
 * In the page: what a game made of page elements shows, as one string (its
 * text, and every element's tag, class and inline style: a moved player is a
 * changed style). Self-contained.
 */
export function domState(): string {
  const parts: string[] = [];
  const all = document.body?.querySelectorAll("*") ?? [];
  for (let i = 0; i < all.length && i < 3000; i++) {
    const el = all[i]!;
    parts.push(
      `${el.tagName}.${el.getAttribute("class") ?? ""}[${el.getAttribute("style") ?? ""}]`
    );
  }
  return `${document.body?.innerText ?? ""}\u0000${parts.join("|")}`;
}

/**
 * In the page: double-clicks (two clicks, as a quick person does) each
 * visible button that opens a dialog, and names those that open it twice.
 * A dialog is a <dialog open>, an element with a dialog role or aria-modal,
 * or a fixed or absolute layer over much of the screen. Self-contained.
 */
export function doubleClickDialogs(max: number): Promise<string[]> {
  const isShown = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return (
      r.width > 0 &&
      r.height > 0 &&
      s.visibility !== "hidden" &&
      s.display !== "none" &&
      s.opacity !== "0"
    );
  };
  const dialogs = (): Element[] => {
    const out: Element[] = [];
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const role = el.getAttribute("role");
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const layer =
        (s.position === "fixed" || s.position === "absolute") &&
        r.width * r.height >= 0.2 * window.innerWidth * window.innerHeight &&
        Number(s.zIndex || 0) > 0;
      if (
        ((el.tagName === "DIALOG" && el.hasAttribute("open")) ||
          role === "dialog" ||
          role === "alertdialog" ||
          el.getAttribute("aria-modal") === "true" ||
          layer) &&
        isShown(el)
      )
        out.push(el);
    }
    // A dialog inside a dialog is one dialog.
    return out.filter((el) => !out.some((o) => o !== el && o.contains(el)));
  };
  const label = (el: Element): string =>
    (
      (el as HTMLElement).innerText ||
      el.textContent ||
      el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      ""
    )
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 40);
  const settle = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => setTimeout(resolve, 60))
    );
  return (async () => {
    const twice: string[] = [];
    const buttons = Array.from(
      document.querySelectorAll(
        "button, [role=button], input[type=button], input[type=submit]"
      )
    )
      .filter(isShown)
      .filter((el) => !(el as HTMLButtonElement).disabled)
      .filter((el) => label(el) !== "")
      .slice(0, max);
    for (const button of buttons) {
      if (!button.isConnected || !isShown(button)) continue;
      const before = new Set(dialogs());
      // A submit would leave the page: not pressed.
      const form = (button as HTMLButtonElement).form;
      if (form != null && (button as HTMLButtonElement).type === "submit")
        continue;
      (button as HTMLElement).click();
      (button as HTMLElement).click();
      await settle();
      const added = dialogs().filter((d) => !before.has(d));
      // Twice is two copies of one dialog; a modal and its backdrop are one.
      const same = (d: Element) =>
        `${d.tagName}|${d.getAttribute("class") ?? ""}|${d.getAttribute("role") ?? ""}|${(d.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 200)}`;
      const copies = new Map<string, number>();
      for (const d of added)
        copies.set(same(d), (copies.get(same(d)) ?? 0) + 1);
      if ([...copies.values()].some((n) => n >= 2)) twice.push(label(button));
      // Close what it opened, so the next button is pressed on the page.
      for (const d of added) {
        const dialog = d as HTMLDialogElement;
        if (d.tagName === "DIALOG")
          if (typeof dialog.close === "function") dialog.close();
          else d.removeAttribute("open");
        else (d as HTMLElement).style.display = "none";
      }
    }
    return twice.slice(0, 3);
  })();
}

/** A picture with (almost) nothing on it: one colour, give or take. */
export const isBlank = (shot: Shot): boolean => {
  const px = shot.width * shot.height;
  if (px === 0 || shot.data.length < px * 4) return false;
  // The most common colour, from a sample.
  const counts = new Map<number, number>();
  const step = Math.max(1, Math.floor(px / 4000));
  for (let i = 0; i < px; i += step) {
    const o = i * 4;
    const key =
      ((shot.data[o]! >> 4) << 8) |
      ((shot.data[o + 1]! >> 4) << 4) |
      (shot.data[o + 2]! >> 4);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const sampled = Math.ceil(px / step);
  const top = Math.max(...counts.values());
  return sampled - top <= Math.max(2, sampled * 0.003);
};

/** Two pictures of the same place differ visibly. */
export const changed = (a: Shot, b: Shot): boolean => {
  if (a.width !== b.width || a.height !== b.height) return true;
  const px = a.width * a.height;
  let differ = 0;
  for (let i = 0; i < px; i++) {
    const o = i * 4;
    if (
      Math.abs(a.data[o]! - b.data[o]!) > 24 ||
      Math.abs(a.data[o + 1]! - b.data[o + 1]!) > 24 ||
      Math.abs(a.data[o + 2]! - b.data[o + 2]!) > 24
    )
      differ++;
    if (differ > Math.max(4, px * 0.0005)) return true;
  }
  return false;
};

const KEY_EVENTS = new Set(["keydown", "keyup", "keypress"]);
const POINTER_EVENTS = new Set([
  "click",
  "mousedown",
  "mouseup",
  "mousemove",
  "pointerdown",
  "pointerup",
  "pointermove",
  "touchstart",
  "touchend",
  "touchmove",
]);

/** What listens on the window, the document, the body and each canvas: keys, and presses or pointers. */
/**
 * Whether a key listener may play a game, from its source: one that names a
 * game key (arrows, space, WASD, or their old key codes) or keeps a map of
 * held keys does; one that names only other keys (Escape, Enter, Ctrl or Cmd
 * with a key) or none does not. A source that cannot be read (a bound
 * function) counts.
 */
export const playKeyHandler = (source: string | undefined): boolean => {
  if (source == null || source === "" || source.includes("[native code]"))
    return true;
  if (
    /Arrow|\bSpace\b|["'`] ["'`]|\[\s*[\w.]+\.(?:key|code|keyCode|which)\s*\]/.test(
      source
    ) ||
    // An old-style code: only a game key's (space, arrows, WASD) counts.
    (/keyCode|\.which\b/.test(source) &&
      /(?:===?|case)\s*(?:32|3[7-9]|40|65|68|83|87)\b|\b(?:32|3[7-9]|40|65|68|83|87)\s*===?/.test(
        source
      ))
  )
    return true;
  // A letter with Ctrl or Cmd is a shortcut (save, search), not a move.
  return (
    !/ctrlKey|metaKey/.test(source) &&
    /Key[WASD]\b|["'`][wasdWASD]["'`]/.test(source)
  );
};

export const gameListeners = async (
  send: GameDriver["send"]
): Promise<{ keys: boolean; anyKeys: boolean; pointer: boolean }> => {
  const heard = { keys: false, anyKeys: false, pointer: false };
  type Remote = { result?: { objectId?: string } };
  try {
    const chain = (await send("Runtime.evaluate", {
      expression:
        "[window, document, document.body, ...document.querySelectorAll('canvas, [tabindex]')].filter(Boolean).slice(0, 20)",
      objectGroup: "page-game",
    })) as Remote;
    const id = chain.result?.objectId;
    if (id == null) return heard;
    const props = (await send("Runtime.getProperties", {
      objectId: id,
      ownProperties: true,
    })) as { result?: Array<{ name: string; value?: { objectId?: string } }> };
    for (const prop of props.result ?? []) {
      if (!/^\d+$/.test(prop.name) || prop.value?.objectId == null) continue;
      const found = (await send("DOMDebugger.getEventListeners", {
        objectId: prop.value.objectId,
      })) as {
        listeners?: Array<{ type: string; handler?: { description?: string } }>;
      };
      for (const l of found.listeners ?? []) {
        if (KEY_EVENTS.has(l.type)) {
          heard.anyKeys = true;
          if (playKeyHandler(l.handler?.description)) heard.keys = true;
        }
        if (POINTER_EVENTS.has(l.type)) heard.pointer = true;
      }
    }
  } finally {
    await send("Runtime.releaseObjectGroup", {
      objectGroup: "page-game",
    }).catch(() => undefined);
  }
  return heard;
};

/** What playing showed; `gameProblems` turns it into words. */
export interface GamePlay {
  game: boolean;
  /** It could be watched (pictures or the page's state were read). */
  seen: boolean;
  /** The canvas showed nothing, after load and after playing (null: no canvas, or no picture). */
  blank: boolean | null;
  /** The game changed on its own with no input (an animation, a moving enemy). */
  animating: boolean;
  /** Playing (keys, a click on it) changed what it shows. */
  answered: boolean;
  keys: boolean;
  pointer: boolean;
  /** Its animation loop ran, stopped on its own before RUNNING_AFTER_MS, and playing neither started it again nor changed anything. */
  loopStopped: boolean;
  playErrors: string[];
  /** What was being pressed when they first failed ("Space", "a click on it"). */
  errorPresses: string[];
  doubleDialogs: string[];
  /** The key groups (KEY_GROUP) whose press changed the screen, in the order pressed. */
  moved?: string[];
  /** What started it moving on its own (a key group, "a click on it"): later changes are not the keys'. */
  startedBy?: string;
}

/** How a person names the keys pressed, by group. */
const KEY_GROUP: Record<string, string> = {
  Enter: "Enter",
  Space: "Space",
  ArrowLeft: "the arrow keys",
  ArrowUp: "the arrow keys",
  ArrowRight: "the arrow keys",
  ArrowDown: "the arrow keys",
  KeyW: "W, A, S and D",
  KeyA: "W, A, S and D",
  KeyS: "W, A, S and D",
  KeyD: "W, A, S and D",
};
const GROUPS = ["Enter", "Space", "the arrow keys", "W, A, S and D"];

/** "A, B and C". */
const listOf = (items: string[]): string =>
  items.length <= 1
    ? (items[0] ?? "")
    : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

/** Not played (not a game, or cut short): says nothing about a game. */
const NO_PLAY: GamePlay = {
  game: false,
  seen: false,
  blank: null,
  animating: false,
  answered: false,
  keys: false,
  pointer: false,
  loopStopped: false,
  playErrors: [],
  errorPresses: [],
  doubleDialogs: [],
};

/**
 * Observations for the model to summarize in the conversation language: a game they are handed
 * was played, with which keys and what each did. Null: not played (not a
 * game, not watched, or cut short).
 */
export const gamePlayedLine = (play: GamePlay): string | null => {
  if (!play.game || !play.seen) return null;
  const moved = play.moved ?? [];
  const pressed = `Clicked the game, then pressed ${listOf(GROUPS)}`;
  if (play.animating)
    return `${pressed}. It moves on its own, so the effects of the keys are unclear.`;
  if (play.startedBy != null) {
    const before = GROUPS.slice(0, Math.max(0, GROUPS.indexOf(play.startedBy)));
    const idle = before.length > 0 ? ` (${listOf(before)} did nothing)` : "";
    return `${pressed}. ${play.startedBy === "a click on it" ? "Clicking it" : play.startedBy} started it${idle}, and then it kept moving on its own.`;
  }
  if (moved.length > 0) {
    const idle = GROUPS.filter((g) => !moved.includes(g));
    return `${pressed}. ${listOf(moved)} changed the game${idle.length > 0 ? `; ${listOf(idle)} did nothing` : ""}.`;
  }
  return play.answered
    ? `${pressed}, and the game changed.`
    : `${pressed}, and nothing on screen changed.`;
};

/** What a play means for a person, in the checker's "may…" words. */
export const gameProblems = (play: GamePlay): PageProblem[] => {
  const out: PageProblem[] = [];
  if (play.game && play.seen) {
    if (play.blank === true)
      out.push({
        kind: "game-blank",
        text: "The game's canvas stays blank: nothing is drawn when it loads, or after pressing keys and clicking it. Draw the first frame (a start screen or the level) as soon as the page opens.",
      });
    else if (!play.animating && !play.answered && !play.loopStopped)
      out.push({
        kind: "game-still",
        text: "Pressing the arrow keys, space, WASD and Enter, and clicking the game, may change nothing on screen: the controls may not be wired up, or it needs a visible way to start (say which key starts it).",
      });
  }
  if (play.game) {
    if (play.loopStopped)
      out.push({
        kind: "game-loop",
        text: "The game may be frozen: its animation loop stopped within 3 seconds with nothing pressed, and pressing the arrow keys, space, WASD and Enter and clicking it neither started it again nor changed anything. Keep the loop running, and let a round wait for the player to start it.",
      });
    if (play.playErrors.length > 0)
      out.push({
        kind: "game-error",
        text: `Pressing ${listOf(play.errorPresses.length > 0 ? play.errorPresses : ["its keys"])} made the page's script fail: ${play.playErrors.join(" | ")}`,
      });
  }
  if (play.doubleDialogs.length > 0)
    out.push({
      kind: "double-dialog",
      text: `Double-clicking ${play.doubleDialogs.map((d) => `"${d}"`).join(", ")} opens the same dialog twice. Ignore a second press while it is open.`,
    });
  return out;
};

/**
 * Plays the page through `driver`: probe, wait until RUNNING_AFTER_MS after
 * `loadedAt`, watch with no input, then press the keys and click the game.
 * Whatever is not known in time (a picture that cannot be taken) says nothing.
 */
export const playGame = async (
  driver: GameDriver,
  loadedAt: number,
  signal?: AbortSignal,
  opts: {
    /** Run once it is known whether this is a game, on the page as it was, before any play. */
    between?: () => Promise<void>;
    /** Asked after `between`: false, and the game is not played. */
    mayPlay?: (running: boolean) => boolean;
  } = {}
): Promise<GamePlay> => {
  const play: GamePlay = {
    game: false,
    seen: false,
    blank: null,
    animating: false,
    answered: false,
    keys: false,
    pointer: false,
    loopStopped: false,
    playErrors: [],
    errorPresses: [],
    doubleDialogs: [],
  };
  const look0 = await driver.eval<{ canvas: Rect | null }>(
    `(${gameProbe.toString()})()`
  );
  const heard0 = await gameListeners(driver.send).catch(() => ({
    keys: false,
    anyKeys: false,
    pointer: false,
  }));
  // Is a loop still running RUNNING_AFTER_MS after load (an intro animation,
  // a chart drawing in, has ended by then)? Counted from here, no reload.
  if (look0.canvas != null || heard0.keys) {
    const age = await driver
      .eval<number>("performance.now()")
      .catch(() => Date.now() - loadedAt);
    if (age < RUNNING_AFTER_MS && !signal?.aborted)
      await sleep(RUNNING_AFTER_MS - age);
  }
  const counter = `(${countFrames.toString()})()`;
  await driver.eval(counter).catch(() => undefined);
  const callsAt = await driver
    .eval<number>(`(${rafCalls.toString()})()`)
    .catch(() => 0);
  // A canvas that changes is drawn by a running loop too (an engine that kept
  // its own requestAnimationFrame is not counted by the wrapper).
  const first = look0.canvas != null ? await driver.shot(look0.canvas) : null;
  await sleep(LOOP_WATCH_MS);
  const second =
    look0.canvas != null && first != null
      ? await driver.shot(look0.canvas)
      : null;
  const looping =
    (await driver.eval<number>(`(${rafCalls.toString()})()`).catch(() => 0)) -
      callsAt >=
      LOOP_CALLS ||
    (first != null && second != null && changed(first, second));
  // A game is played on a canvas, with a player: keys a game takes, or any
  // key or pointer on a canvas that keeps moving (an engine reading keys
  // through its own map). A page made of elements is not played: a video's
  // Space, a carousel's arrows and a progress bar look the same as a game
  // made of elements would. A page's shortcuts, an animation that ends, or
  // its words are not a game.
  play.game =
    look0.canvas != null &&
    (heard0.keys || (looping && (heard0.pointer || heard0.anyKeys)));
  await opts.between?.();
  if (!play.game || signal?.aborted) return play;
  if (opts.mayPlay?.(looping) === false) return { ...play, game: false };
  // A game whose loop is still running is played as it is. One that is not
  // is played from its start: reloaded with its animation frames counted
  // from load, so a loop that died in its first second is seen.
  let probe = look0;
  let heard = heard0;
  if (!looping)
    try {
      await driver.send("Page.enable", {});
      await driver.eval("window.__pageCheckOld = true");
      await driver.send("Page.addScriptToEvaluateOnNewDocument", {
        source: counter,
      });
      await driver.send("Page.reload", {});
      for (let i = 0; i < 60; i++) {
        await sleep(100);
        if (
          (await driver
            .eval<string>('window.__pageCheckOld ? "old" : document.readyState')
            .catch(() => "loading")) === "complete"
        )
          break;
      }
      await sleep(300);
    } catch {
      // No reload: count from now.
    }
  if (!looping) {
    await driver.eval(counter).catch(() => undefined);
    probe = await driver.eval<{ canvas: Rect | null }>(
      `(${gameProbe.toString()})()`
    );
    heard = await gameListeners(driver.send).catch(() => heard0);
  }
  play.keys = heard.keys;
  play.pointer = heard.pointer;
  if (!looping) await sleep(500);
  const early = await driver.eval<number>(`(${rafCalls.toString()})()`);
  if (play.game && !signal?.aborted) {
    // Keys a game does not take scroll the page (arrows, space): each look
    // is taken from where the page was, so a scroll is not a change.
    const at = await driver.eval<[number, number]>("[scrollX, scrollY]");
    const snapshot = () =>
      probe.canvas != null
        ? driver.shot(probe.canvas)
        : driver.eval<string>(`(${domState.toString()})()`);
    // Cancel default key scrolling and wait for the next painted frame in
    // one renderer call. The group boundary check below also catches late paints.
    const look = async (): Promise<Shot | string | null> => {
      await driver.eval(
        `(() => { scrollTo({ left: ${at[0]}, top: ${at[1]}, behavior: "instant" }); return window.__pageCheckPaint(); })()`
      );
      return snapshot();
    };
    const differ = (a: Shot | string | null, b: Shot | string | null) =>
      a != null &&
      b != null &&
      (typeof a === "string" || typeof b === "string"
        ? a !== b
        : changed(a, b));
    // From the page's own load: the checker may have reloaded it since `loadedAt`.
    const uptime = await driver
      .eval<number>("performance.now()")
      .catch(() => Date.now() - loadedAt);
    // A page with no frames since reload can be observed during the last
    // part of startup. Give an intro loop the full time to finish first.
    const idleMs = 800;
    const wait = RUNNING_AFTER_MS - uptime - (early === 0 ? idleMs : 0);
    if (wait > 0) await sleep(wait);
    // With nothing pressed: still looping, still changing?
    const errorsIdle = driver.errors().length;
    const c0 = await driver.eval<number>(`(${rafCalls.toString()})()`);
    // Wait for the compositor after reload. An empty capture on either
    // side of the idle interval would suppress the entire observation.
    const idleShot = async () =>
      (await look()) ?? (signal?.aborted ? null : look());
    const a = await idleShot();
    await sleep(idleMs);
    const b = await idleShot();
    const c1 = await driver.eval<number>(`(${rafCalls.toString()})()`);
    play.seen = a != null && b != null;
    play.animating = differ(a, b);
    const stoppedIdle = early >= LOOP_CALLS && c1 - c0 === 0 && !play.animating;
    const blankBefore = b != null && typeof b !== "string" ? isBlank(b) : null;
    // A script failing with nothing pressed (each frame) is not the play's.
    const idle = new Set(driver.errors().slice(errorsIdle));
    // Played: a click on the game (focus, "click to start"), then each key.
    const errorsBefore = driver.errors().length;
    // What each new failure followed, in the words of what was pressed.
    const failedOn = (what: string, from: number) => {
      if (
        driver
          .errors()
          .slice(from)
          .some((e) => !idle.has(e)) &&
        !play.errorPresses.includes(what)
      )
        play.errorPresses.push(what);
    };
    let mark = driver.errors().length;
    // Which presses changed the screen, each against the screen before it,
    // until something starts it moving on its own (then nothing is the keys').
    let prev = b;
    const moved = new Set<string>();
    const pressed = async (what: string, lastInGroup: boolean) => {
      // Once it moves on its own, further pictures cannot tell us which
      // keys work. Still send every key and collect its script errors.
      if (play.animating || play.startedBy != null || signal?.aborted) return;
      if (moved.has(what) && !lastInGroup) return;
      let after = await look();
      // On a slow compositor even the first capture can be stale. Confirm
      // the baseline at group boundaries so the next group gets no credit
      // for a late frame. Within a group only the group result matters.
      if (
        lastInGroup &&
        (moved.has(what) || !differ(prev, after)) &&
        !signal?.aborted
      )
        after = await snapshot();
      if (!differ(prev, after)) return void (prev = after);
      play.answered = true;
      // Started moving on its own? Asked once per group: a game starts on its first.
      if (moved.has(what)) return void (prev = after);
      moved.add(what);
      await sleep(300);
      prev = await look();
      if (differ(after, prev)) play.startedBy = what;
    };
    if (probe.canvas != null) {
      await driver.click(
        probe.canvas.x + probe.canvas.width / 2,
        probe.canvas.y + probe.canvas.height / 2
      );
      await sleep(50);
      failedOn("a click on it", mark);
      await pressed("a click on it", true);
    }
    for (const [i, code] of GAME_KEYS.entries()) {
      if (signal?.aborted) break;
      mark = driver.errors().length;
      await driver.key(code, KEY_HOLD_MS);
      failedOn(KEY_NAMES[code] ?? code, mark);
      const next = GAME_KEYS[i + 1];
      await pressed(
        KEY_GROUP[code] ?? code,
        next == null || KEY_GROUP[next] !== KEY_GROUP[code]
      );
    }
    play.moved = GROUPS.filter((g) => moved.has(g));
    await sleep(150);
    const c = await look();
    // A game that moves by itself changes anyway: keys are judged by what listens.
    if (!play.animating && differ(b, c)) play.answered = true;
    play.blank =
      blankBefore == null || c == null || typeof c === "string"
        ? null
        : blankBefore && isBlank(c);
    // Frozen: the loop stopped on its own and the play neither brought it back
    // nor changed anything. An intro that waits for a key starts again; a
    // turn-based game redraws on a move.
    const c2 = await driver.eval<number>(`(${rafCalls.toString()})()`);
    play.loopStopped = stoppedIdle && c2 - c1 === 0 && !play.answered;
    play.playErrors = [
      ...new Set(
        driver
          .errors()
          .slice(errorsBefore)
          .filter((e) => !idle.has(e))
      ),
    ].slice(0, 3);
  }
  return play;
};

/** Buttons whose double-click opens their dialog twice (any page, not only games). */
export const doubleDialogs = (driver: GameDriver): Promise<string[]> =>
  driver
    .eval<string[]>(`(${doubleClickDialogs.toString()})(${MAX_DOUBLE_CLICKS})`)
    .catch(() => []);

/**
 * The game checks on a page the checker has open: the problems a person
 * would hit. `driver` is made for that page; nothing found says nothing.
 */
export const checkGame = async (
  driver: GameDriver,
  loadedAt: number,
  signal?: AbortSignal
): Promise<PageProblem[]> => {
  // Dialogs before the play (kept if it is cut short), after the page is
  // judged a game or not on the page as it was.
  let dialogs: string[] = [];
  const play = await playGame(driver, loadedAt, signal, {
    between: async () => {
      if (!signal?.aborted) dialogs = await doubleDialogs(driver);
    },
  });
  return gameProblems({ ...play, doubleDialogs: dialogs });
};

/** Kinds a missing answer from the network could cause (a game engine from a CDN that did not arrive). */
export const GAME_NEEDS_NETWORK = [
  "game-blank",
  "game-still",
  "game-loop",
  "game-error",
];

const KEYS: Record<string, { key: string; vk: number; text?: string }> = {
  Enter: { key: "Enter", vk: 13, text: "\r" },
  Space: { key: " ", vk: 32, text: " " },
  ArrowLeft: { key: "ArrowLeft", vk: 37 },
  ArrowUp: { key: "ArrowUp", vk: 38 },
  ArrowRight: { key: "ArrowRight", vk: 39 },
  ArrowDown: { key: "ArrowDown", vk: 40 },
  KeyW: { key: "w", vk: 87, text: "w" },
  KeyA: { key: "a", vk: 65, text: "a" },
  KeyS: { key: "s", vk: 83, text: "s" },
  KeyD: { key: "d", vk: 68, text: "d" },
};

/**
 * A driver for the checker's hidden window: keys and clicks as the browser's
 * own input (DevTools protocol), pictures as painted. `close` detaches.
 */
export const devtoolsGameDriver = (
  send: GameDriver["send"],
  evaluate: GameDriver["eval"],
  shot: GameDriver["shot"],
  errors: () => string[]
): GameDriver => ({
  eval: evaluate,
  shot,
  send,
  errors,
  key: async (code, ms) => {
    const k = KEYS[code] ?? { key: code, vk: 0 };
    const base = {
      code,
      key: k.key,
      windowsVirtualKeyCode: k.vk,
      nativeVirtualKeyCode: k.vk,
    };
    await send("Input.dispatchKeyEvent", {
      type: k.text != null ? "keyDown" : "rawKeyDown",
      ...base,
      ...(k.text != null ? { text: k.text, unmodifiedText: k.text } : {}),
    });
    await sleep(ms);
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  },
  click: async (x, y) => {
    for (const type of ["mousePressed", "mouseReleased"])
      await send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mousePressed" ? 1 : 0,
        clickCount: 1,
      });
  },
});

/**
 * The game checks on the checker's open window. Never throws: a page that
 * cannot be played says nothing.
 */
/** Less time than this left: no button is double-clicked. */
export const DIALOGS_MIN_MS = 1500;
/**
 * Less time than this left: a game that has to be reloaded and watched from its
 * start is not played. A play takes about 5 s, up to about 9 s on a slow Mac
 * when the page paints late, so this leaves room for that rather than cut a
 * play short at the deadline.
 */
export const GAME_MIN_MS = 12000;
/** Less time than this left: a game already running (played as it is, no reload) is not played. */
export const GAME_RUNNING_MIN_MS = 5000;

export const checkGameIn = async (
  contents: WebContents,
  loadedAt: number,
  signal?: AbortSignal,
  /** When the page check's own budget runs out: play stops by then, with
   * nothing said about the game, so the rest of the check still counts. */
  deadline = Infinity,
  /** Script failures the page check has already reported: not said again. */
  reported: readonly string[] = [],
  /** Told what a whole play did (gamePlayedLine), for the hand-over. */
  onPlayed?: (line: string) => void
): Promise<PageProblem[]> => {
  if (deadline - Date.now() < DIALOGS_MIN_MS || signal?.aborted) return [];
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer =
    deadline === Infinity
      ? undefined
      : setTimeout(abort, deadline - Date.now());
  const errors: string[] = [];
  const onConsole = (event: { level: string; message: string }) => {
    if (event.level !== "error") return;
    const line = event.message.split("\n")[0]!.slice(0, 160);
    if (line.startsWith("Uncaught") && errors.length < 60) errors.push(line);
  };
  contents.on("console-message", onConsole);
  const debug = contents.debugger;
  try {
    if (!debug.isAttached()) debug.attach("1.3");
    const driver = devtoolsGameDriver(
      (method, params) => debug.sendCommand(method, params),
      (expression) => contents.executeJavaScript(expression),
      async (rect) => {
        const image = await contents.capturePage(rect);
        const size = image.getSize();
        const data = image.toBitmap();
        return image.isEmpty() || data.length < size.width * size.height * 4
          ? null
          : { width: size.width, height: size.height, data };
      },
      () => errors
    );
    const cut = new Promise<null>((resolve) =>
      stop.signal.addEventListener("abort", () => resolve(null), {
        once: true,
      })
    );
    // Dialogs before the play, kept if it is cut short; a play that cannot
    // finish in time is not started.
    let dialogs: string[] = [];
    const started = Date.now();
    let outcome = "not a game";
    const play = await Promise.race([
      playGame(driver, loadedAt, stop.signal, {
        between: async () => {
          if (!stop.signal.aborted) dialogs = await doubleDialogs(driver);
        },
        mayPlay: (running) => {
          const may =
            deadline - Date.now() >=
            (running ? GAME_RUNNING_MIN_MS : GAME_MIN_MS);
          outcome = may ? "played" : "a game, not played: too little time left";
          return may;
        },
      }).catch(() => null),
      cut,
    ]);
    if (stop.signal.aborted && outcome === "played")
      outcome = "a game, cut short at the deadline";
    console.info(`[page-game] ${Date.now() - started}ms: ${outcome}`);
    // Cut short, half a play proves nothing either way.
    const played = play == null || stop.signal.aborted ? NO_PLAY : play;
    const line = gamePlayedLine(played);
    if (line != null) onPlayed?.(line);
    // One finding per failure: what the page check said already is not repeated.
    const fresh = played.playErrors.filter((e) => !reported.includes(e));
    return gameProblems({
      ...played,
      playErrors: fresh,
      errorPresses: fresh.length > 0 ? played.errorPresses : [],
      doubleDialogs: dialogs,
    });
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    contents.off("console-message", onConsole);
    if (debug.isAttached()) debug.detach();
  }
};
