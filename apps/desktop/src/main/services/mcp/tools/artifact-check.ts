import { BrowserWindow, session, type Session } from "electron";

import { listServed } from "../../agent-tools/static-server";

/**
 * A page the `artifact` tool saved, looked at the way a phone shows it: what
 * a person would hit goes back to the model in plain words, as the document
 * tool's print checks do. Nothing found says nothing, and a problem goes back
 * once per page: a page the model could not fix is not sent back forever.
 */

const PHONE_WIDTH = 390;
const LOAD_MS = 5_000;
const CHECK_BUDGET_MS = 12_000;
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\(/i;

/**
 * A fixed background the page's own <style> puts on the whole page (html,
 * body, :root or .page): that page stays light in the dark theme. Chart
 * colours and white text on an accent are fine.
 */
export const fixedPageBackground = (html: string): string | null => {
  const body = html.slice(Math.max(0, html.indexOf("<body")));
  for (const style of body.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi))
    for (const rule of style[1]!.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(^|,)\s*(html|body|:root|\.page)\s*(,|$)/.test(rule[1]!)) continue;
      const bg = /background(?:-color)?\s*:\s*([^;]+)/i.exec(rule[2]!)?.[1];
      if (bg != null && COLOUR.test(bg) && !bg.includes("var("))
        return bg.trim();
    }
  return null;
};

/** In the page: what a phone shows wrongly. Self-contained (Function.prototype.toString). */
function lookAtPhone(width: number) {
  const name = (el: Element): string =>
    el.tagName.toLowerCase() +
    (el.classList.length > 0 ? `.${[...el.classList].join(".")}` : "");
  const all = Array.from(document.body.querySelectorAll("*"));
  // Inside a box that scrolls or clips, it does not move the page.
  const inScrollBox = (el: Element): boolean => {
    for (
      let p = el.parentElement;
      p != null && p !== document.body;
      p = p.parentElement
    )
      if (getComputedStyle(p).overflowX !== "visible") return true;
    return false;
  };
  const overflow: Element[] = [];
  if (document.documentElement.scrollWidth > width + 2) {
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.right <= width + 2 || r.width === 0) continue;
      if (inScrollBox(el)) continue;
      // The outermost one is the one to fix.
      if (overflow.some((o) => o.contains(el))) continue;
      overflow.push(el);
      if (overflow.length >= 3) break;
    }
  }
  // Text that runs to the screen's edge: no side margin (a later padding
  // shorthand zeroed the page's own, Mac menu). Only when nothing overflows.
  // Only a box that scrolls sideways (a row of chips) may run to the edge: a
  // header that clips its overflow still shows its link at 0 px (Windows menu).
  const inSideScroller = (el: Element): boolean => {
    for (
      let p = el.parentElement;
      p != null && p !== document.body;
      p = p.parentElement
    )
      if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return true;
    return false;
  };
  const edge: Element[] = [];
  if (overflow.length === 0) {
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT
    );
    for (
      let node = walker.nextNode();
      node != null && edge.length < 3;
      node = walker.nextNode()
    ) {
      const el = node.parentElement;
      if (el == null || (node.textContent ?? "").trim() === "") continue;
      // Chart labels, and text kept for screen readers (.sr-only, 1px).
      if (el.closest("svg") != null) continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 2 || box.height <= 2) continue;
      if (inSideScroller(el) || edge.some((e) => e.contains(el))) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const touches = Array.from(range.getClientRects()).some(
        (r) =>
          r.width > 0 &&
          r.right > 0 &&
          r.left < width &&
          // A skip link waits above the page until it is focused.
          r.bottom > 0 &&
          (r.left < 6 || r.right > width - 6)
      );
      if (touches) edge.push(el);
    }
    // A logo, an icon or a button at the edge: a picture running the full
    // width is meant to.
    for (const el of all) {
      if (edge.length >= 3) break;
      if (!/^(IMG|SVG|BUTTON|INPUT|SELECT|VIDEO|CANVAS)$/i.test(el.tagName))
        continue;
      if (el.parentElement?.closest("svg") != null) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2 || r.width > width * 0.6) continue;
      if (r.bottom <= 0 || r.right <= 0 || r.left >= width) continue;
      if (inSideScroller(el) || edge.some((e) => e.contains(el))) continue;
      if (r.left < 6 || r.right > width - 6) edge.push(el);
    }
  }
  const hidden: string[] = [];
  for (const el of all) {
    // A table or code scrolling inside its own box is what .table is for.
    if (el.classList.contains("table") || el.tagName === "PRE") continue;
    if (!/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
    if (el.scrollWidth > el.clientWidth * 1.25 && el.clientWidth > 0)
      hidden.push(
        `${name(el)} (${el.scrollWidth}px wide in ${el.clientWidth}px)`
      );
  }
  let empty = 0;
  for (const el of all) {
    if (!/^(DIV|SPAN|I|LI|TD|SECTION)$/.test(el.tagName)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 48 || r.height < 48) continue;
    if ((el.textContent ?? "").trim() !== "") continue;
    if (el.children.length > 0) continue;
    empty += 1;
  }
  // Classes the model made up (no rule names them) show as plain text.
  const styled = new Set<string>();
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule)
        for (const m of rule.selectorText.matchAll(/\.((?:\\.|[\w-])+)/g))
          styled.add(m[1]!.replace(/\\/g, ""));
      if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      // A sheet from another origin cannot be read.
    }
  }
  const scripts = Array.from(document.scripts)
    .map((s) => s.textContent ?? "")
    .join("\n");
  const used = new Set<string>();
  for (const el of all) {
    // Styled in place, or a hook for the page's script.
    if (el.hasAttribute("style")) continue;
    for (const c of Array.from(el.classList))
      if (!scripts.includes(c)) used.add(c);
  }
  const unstyled = [...used].filter((c) => !styled.has(c));
  const shellParts = [
    "stats",
    "stat",
    "card",
    "grid",
    "bars",
    "compare",
    "cols",
  ].filter((c) => all.some((el) => el.classList.contains(c)));
  const shellPart = shellParts.length > 0;
  // The page's own background: a dark-only page needs no dark theme.
  const backdrop = [document.body, document.documentElement]
    .map((el) => getComputedStyle(el).backgroundColor)
    .find((c) => !/^(transparent|rgba\([^)]*,\s*0\))$/.test(c));
  const rgb = (backdrop ?? "rgb(255, 255, 255)").match(/[\d.]+/g)?.map(Number);
  const light =
    rgb == null || 0.299 * rgb[0]! + 0.587 * rgb[1]! + 0.114 * rgb[2]! > 128;
  return {
    overflow: overflow.map(name),
    edge: edge.map(name),
    light,
    hidden,
    empty,
    unstyled:
      !shellPart && unstyled.length >= 3 && unstyled.length * 2 >= used.size
        ? unstyled
        : [],
    // The page's parts with no .page rule left: its stylesheet was cut out.
    lostLook:
      !styled.has("page") &&
      shellParts.filter((c) => !styled.has(c)).length * 2 >=
        shellParts.length &&
      shellPart,
  };
}

/** Presses up to four visible buttons or checkboxes, as a first visit would (print does nothing); their names. */
const PRESS_FIRST_CONTROLS = `(async () => {
  window.print = () => {};
  window.close = () => {};
  const names = [];
  const controls = Array.from(document.querySelectorAll("button, [role=button], input[type=checkbox]"))
    .filter((el) => el.getClientRects().length > 0 && !el.disabled)
    .slice(0, 4);
  for (const el of controls) {
    names.push((el.textContent || el.getAttribute("aria-label") || el.type || "").trim().slice(0, 30));
    el.click();
    await new Promise((r) => setTimeout(r, 150));
  }
  return names;
})()`;

/** Problems already sent back, by page: each goes back once. */
const reported = new Map<string, Set<string>>();

const once = (htmlPath: string, problems: [string, string][]): string[] => {
  const seen = reported.get(htmlPath) ?? new Set<string>();
  const fresh = problems.filter(([kind]) => !seen.has(kind));
  for (const [kind] of fresh) seen.add(kind);
  reported.delete(htmlPath);
  reported.set(htmlPath, seen);
  if (reported.size > 200) reported.delete(reported.keys().next().value!);
  return fresh.map(([, text]) => text);
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pages whose library (cdnjs) failed to load: their script errors say nothing. */
const failedLibraries = new Set<number>();

/**
 * One in-memory session for every check, sealed once: no remote loads but
 * the libraries a page may use (cdnjs), no permissions, no downloads.
 */
let sealed: Session | null = null;
/** A URL on one of the chat's own static servers (localhost, its port). */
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

const checkSession = (): Session => {
  if (sealed != null) return sealed;
  const ses = session.fromPartition("artifact-check");
  const LIBRARY = /^https:\/\/cdnjs\.cloudflare\.com\//;
  ses.webRequest.onBeforeRequest((details, callback) => {
    // A page the chat serves loads from its own server on this computer.
    const local =
      /^(file|data|blob):/.test(details.url) || servedByUs(details.url);
    callback({ cancel: !local && !LIBRARY.test(details.url) });
  });
  const failed = (id: number | undefined) => {
    if (id == null) return;
    failedLibraries.add(id);
    if (failedLibraries.size > 50)
      failedLibraries.delete(failedLibraries.values().next().value!);
  };
  ses.webRequest.onErrorOccurred(
    { urls: ["https://cdnjs.cloudflare.com/*"] },
    (d) => failed(d.webContentsId)
  );
  ses.webRequest.onCompleted(
    { urls: ["https://cdnjs.cloudflare.com/*"] },
    (d) => {
      if (d.statusCode >= 400) failed(d.webContentsId);
    }
  );
  ses.setPermissionRequestHandler((_wc, _permission, callback) =>
    callback(false)
  );
  ses.setPermissionCheckHandler(() => false);
  ses.on("will-download", (event) => event.preventDefault());
  sealed = ses;
  return ses;
};

/**
 * A page with no dark theme of its own: one the bot wrote whole (write and
 * serve) instead of through the artifact shell, which has one. The Mac menu
 * stayed cream in dark mode.
 */
export const noDarkTheme = (html: string): boolean =>
  !/prefers-color-scheme/i.test(html) &&
  !/data-(?:bs-)?theme|\.dark\b|\bdark:|["']dark["']/i.test(html) &&
  !/<link[^>]+stylesheet/i.test(html) &&
  !/<canvas\b/i.test(html) &&
  !/color-scheme\s*:[^;}"]*\bdark\b/i.test(html) &&
  !/<meta[^>]+name=["']color-scheme["'][^>]+dark/i.test(html);

/**
 * A page that loads only from its own file: no network, no root-absolute
 * paths, no module scripts or fetch. Only such a page looks the same opened
 * here from disk as when it is served (a CDN's styles would be missing).
 */
export const selfContained = (html: string, served = false): boolean =>
  // Web fonts change little of the layout; any other remote file can.
  !/\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\/(?!fonts\.(?:googleapis|gstatic)\.com\/)/i.test(
    html
  ) &&
  // Loaded from its own server, a page has its root paths, modules and
  // fetches as it does served; from disk it has none of them.
  (served ||
    (!/<script[^>]*type\s*=\s*["']?module/i.test(html) &&
      !/\b(?:src|href)\s*=\s*["']?\/(?!\/)/i.test(html) &&
      !/@import\b|\bfetch\s*\(|XMLHttpRequest|\bimport\s*\(/i.test(html)));

/**
 * `made`: the artifact tool made it, in the shell (its parts and palette).
 * Otherwise a page the bot wrote whole and presented: the same look at a
 * phone, in words that do not name the shell's parts.
 */
export const checkArtifactPage = async (
  htmlPath: string,
  html: string,
  made = true,
  // The dark-theme note: only for a page this chat made, never the user's.
  ownPage = false,
  /** The page as its own local server serves it: loaded from there. */
  servedUrl: string | null = null
): Promise<string[]> => {
  const started = Date.now();
  const problems: [string, string][] = [];
  // A page written whole is looked at only when it looks here as it does
  // served (no CDN styles missing); its scripts are the served check's.
  if (!made && !selfContained(html, servedUrl != null)) return [];
  const bg = made ? fixedPageBackground(html) : null;
  if (bg != null)
    problems.push([
      "background",
      `The page's own style gives it a fixed background (${bg}), so it stays light in the dark theme: use var(--bg) or var(--paper), and the tokens for its colours.`,
    ]);
  const ses = checkSession();
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: PHONE_WIDTH,
    height: 844,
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
  const contentsId = contents.id;
  contents.setAudioMuted(true);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event) => event.preventDefault());
  contents.on("will-redirect", (event) => event.preventDefault());
  const errors: string[] = [];
  let loaded = 0;
  let pressed: string[] = [];
  contents.on("console-message", (event) => {
    if (
      event.level === "error" &&
      event.message.startsWith("Uncaught") &&
      errors.length < 3
    )
      errors.push(event.message.split("\n")[0]!.slice(0, 160));
  });
  const look = async () => {
    await Promise.race([
      (servedUrl != null && servedByUs(servedUrl)
        ? win.loadURL(servedUrl)
        : win.loadFile(htmlPath)
      ).catch(() => undefined),
      sleep(LOAD_MS),
    ]);
    await sleep(300);
    const seen = (await contents.executeJavaScript(
      `(${lookAtPhone.toString()})(${PHONE_WIDTH})`
    )) as ReturnType<typeof lookAtPhone>;
    // A light page with no dark theme of its own (a dark-only page is fine).
    if (!made && ownPage && seen.light && noDarkTheme(html))
      problems.push([
        "dark",
        "The page has no dark theme, so it stays light when the computer is in dark mode. If you made this page, keep its colours in variables and give them dark values in @media (prefers-color-scheme: dark).",
      ]);
    if (seen.overflow.length > 0)
      problems.push([
        "overflow",
        `On a phone the page scrolls sideways: ${seen.overflow.join(", ")} ${seen.overflow.length === 1 ? "is" : "are"} wider than the screen. Let it wrap${made ? ", use .cols or .compare, or put a table in .table" : ""}; a flex or grid item holding an input needs min-width: 0 to shrink.`,
      ]);
    if (seen.edge.length > 0)
      problems.push([
        "edge",
        `On a phone, ${seen.edge.join(", ")} ${seen.edge.length === 1 ? "runs" : "run"} to the edge of the screen with no margin: give the page's content side padding (at least 16px), and check that a later padding rule does not set it back to 0.`,
      ]);
    if (seen.hidden.length > 0)
      problems.push([
        "hidden",
        `On a phone, people must scroll sideways inside ${seen.hidden.slice(0, 2).join(", ")} to see all of it. For options side by side use .compare (one card each); a table goes in .table.`,
      ]);
    if (seen.empty >= 4)
      problems.push([
        "empty",
        `${seen.empty} large empty boxes show before anything is entered, which reads as broken: show one .empty line saying how to start, and draw the boxes once there is data.`,
      ]);
    if (made && seen.unstyled.length > 0)
      problems.push([
        "unstyled",
        `No style names ${seen.unstyled
          .slice(0, 5)
          .map((c) => `.${c}`)
          .join(
            ", "
          )}, so those parts show as plain text: use the page's parts (.stats > .stat with b and span, .bars, .compare, .card, .table > table.grid).`,
      ]);
    if (made && seen.lostLook)
      problems.push([
        "lost-look",
        "The page's stylesheet is gone (the <style> in its head was removed), so every part shows as plain text. Restore the last version that looked right (artifact restore with its version number), then make the change with artifact edit.",
      ]);
    // A tool's first taps: what a person does first must not throw. Not on
    // a page written whole: it may be the user's own site.
    loaded = errors.length;
    if (!made) return;
    pressed = (await contents.executeJavaScript(
      PRESS_FIRST_CONTROLS
    )) as string[];
    await sleep(300);
  };
  try {
    // A page that blocks its renderer never answers: the budget ends the check.
    await Promise.race([look(), sleep(CHECK_BUDGET_MS)]);
  } catch {
    // A page that cannot be opened here is still the model's to present.
  } finally {
    if (pressed.length === 0) loaded = errors.length;
    if (!win.isDestroyed()) win.destroy();
    void ses.clearStorageData().catch(() => undefined);
  }
  const libraryFailed = failedLibraries.delete(contentsId);
  if (made && loaded > 0 && !libraryFailed)
    problems.push([
      "script",
      `The page's script fails: ${errors.slice(0, loaded).join(" | ")}`,
    ]);
  if (made && errors.length > loaded && !libraryFailed)
    problems.push([
      "press",
      `Pressing ${pressed.map((name) => `"${name}"`).join(", ")} makes the page's script fail: ${errors.slice(loaded).join(" | ")}`,
    ]);
  const sent = once(htmlPath, problems);
  console.info(
    `[artifact-check] ${Date.now() - started}ms: ${problems.map(([kind]) => kind).join(",") || "nothing"} found, ${sent.length} sent`
  );
  return sent;
};
