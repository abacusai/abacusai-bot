/**
 * What a page shows a person wrongly, measured in the page itself: no
 * Electron here, so the same functions run in the app's hidden window, in a
 * DOM test and in the side-by-side test's browser. The page functions are
 * self-contained (sent as Function.prototype.toString).
 */

export interface PageLook {
  /** Outermost elements wider than the screen, page scrolls sideways. */
  sideways: string[];
  /** Boxes people must scroll sideways inside to see all of. */
  innerScroll: string[];
  /** Boxes that cut their own text off. */
  clipped: string[];
  /** Short button labels that wrap onto a second line. */
  wrapped: string[];
  /** Stylesheets that did not load. */
  brokenSheets: string[];
  /** No styles at all: the browser's own defaults show. */
  unstyled: boolean;
}

/** In the page: what this width shows wrongly. Self-contained (Function.prototype.toString). */
export function lookAtPage(): PageLook {
  const width = document.documentElement.clientWidth || innerWidth;
  const name = (el: Element): string => {
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    const tag =
      el.tagName.toLowerCase() +
      (el.classList.length > 0 ? `.${[...el.classList].join(".")}` : "");
    return text.length > 0 && text.length <= 30 ? `${tag} "${text}"` : tag;
  };
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };
  const all = Array.from(document.body?.querySelectorAll("*") ?? []).filter(
    (el) => el.closest("svg") == null || el.tagName.toLowerCase() === "svg"
  );
  const inScrollBox = (el: Element): boolean => {
    for (
      let p = el.parentElement;
      p != null && p !== document.body;
      p = p.parentElement
    )
      if (getComputedStyle(p).overflowX !== "visible") return true;
    return false;
  };
  const sideways: Element[] = [];
  if (document.documentElement.scrollWidth > width + 2)
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.right <= width + 2 || r.width === 0 || inScrollBox(el)) continue;
      if (sideways.some((o) => o.contains(el))) continue;
      sideways.push(el);
      if (sideways.length >= 3) break;
    }
  const innerScroll: string[] = [];
  const clipped: Element[] = [];
  for (const el of all) {
    if (!visible(el)) continue;
    const cs = getComputedStyle(el);
    // A table or code scrolling in its own box is meant to.
    if (
      /auto|scroll/.test(cs.overflowX) &&
      !/^(TABLE|PRE|CODE)$/.test(el.tagName) &&
      el.querySelector("table, pre") == null &&
      el.scrollWidth > el.clientWidth * 1.25 &&
      el.clientWidth > 0 &&
      innerScroll.length < 2
    )
      innerScroll.push(
        `${name(el)} (${el.scrollWidth}px in ${el.clientWidth}px)`
      );
    // Text of its own, cut off by its own box.
    const ownText = Array.from(el.childNodes).some(
      (n) => n.nodeType === 3 && (n.textContent ?? "").trim() !== ""
    );
    if (!ownText || clipped.length >= 3) continue;
    const clipsX =
      /hidden|clip/.test(cs.overflowX) || cs.textOverflow === "ellipsis";
    const clipsY = /hidden|clip/.test(cs.overflowY);
    if (
      (clipsX && el.scrollWidth > el.clientWidth + 2) ||
      (clipsY && el.scrollHeight > el.clientHeight + 4)
    )
      if (!clipped.some((c) => c.contains(el))) clipped.push(el);
  }
  const wrapped: Element[] = [];
  for (const el of document.querySelectorAll(
    'button, [role="button"], input[type="submit"], input[type="button"], a[class*="btn"], a[class*="button"]'
  )) {
    if (wrapped.length >= 3 || !visible(el)) continue;
    const label = (el.textContent ?? "").trim();
    if (label.length === 0 || label.length > 40 || el.querySelector("br"))
      continue;
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = new Set(
      Array.from(range.getClientRects())
        .filter((r) => r.width > 1)
        .map((r) => Math.round(r.top / 4))
    );
    if (tops.size > 1) wrapped.push(el);
  }
  const links = Array.from(
    document.querySelectorAll('link[rel~="stylesheet"]')
  ) as HTMLLinkElement[];
  // Only the page's own files: a remote one may be refused by this check.
  const own = (l: HTMLLinkElement): boolean => {
    try {
      const u = new URL(l.href, location.href);
      return u.protocol === "file:" || u.origin === location.origin;
    } catch {
      return false;
    }
  };
  const brokenSheets = links
    .filter((l) => l.sheet == null && own(l))
    .map((l) => l.getAttribute("href") ?? "")
    .slice(0, 2);
  let rules = 0;
  for (const sheet of Array.from(document.styleSheets))
    try {
      rules += sheet.cssRules.length;
    } catch {
      rules += 1;
    }
  // Styles from a script (Tailwind's) or a remote sheet may be refused here.
  const unstyled =
    rules === 0 &&
    links.length === 0 &&
    document.querySelector("script[src]") == null &&
    document.querySelectorAll("[style]").length === 0 &&
    (document.body?.innerText ?? "").trim().length > 0;
  return {
    sideways: sideways.map(name),
    innerScroll,
    clipped: clipped.map(name),
    wrapped: wrapped.map(name),
    brokenSheets,
    unstyled,
  };
}

/**
 * In the page: presses each visible control once and says which did
 * nothing a person could see: no change to the page, no scroll, no address,
 * dialog, print, copy, submit or validation message. Links to another page
 * and downloads are not pressed. A control that changed nothing may still
 * be fine (Clear on an empty form): `withoutListeners` keeps only those
 * nothing listens to. A page drawn on a large
 * canvas answers on the canvas, which this cannot see: none are judged.
 */
export function pressControls(max: number): Promise<{
  pressed: number;
  /** Changed nothing when pressed, marked data-page-check-quiet="<id>". */
  quiet: Array<{ id: number; label: string }>;
}> {
  const canvas = Array.from(document.querySelectorAll("canvas")).some((c) => {
    const r = c.getBoundingClientRect();
    return r.width * r.height >= 0.25 * innerWidth * innerHeight;
  });
  let effects = 0;
  const note = () => {
    effects++;
  };
  window.print = note;
  window.open = () => {
    note();
    return null;
  };
  window.alert = note;
  window.confirm = () => {
    note();
    return false;
  };
  window.prompt = () => {
    note();
    return null;
  };
  try {
    const clip = navigator.clipboard;
    if (clip != null) {
      clip.writeText = async () => note();
      clip.write = async () => note();
    }
  } catch {
    /* no clipboard here */
  }
  if (typeof document.execCommand === "function") {
    const exec = document.execCommand.bind(document);
    document.execCommand = (...args: Parameters<Document["execCommand"]>) => {
      note();
      return exec(...args);
    };
  }
  for (const type of ["submit", "invalid", "reset", "toggle"])
    document.addEventListener(
      type,
      (event) => {
        note();
        if (type === "submit") event.preventDefault();
      },
      true
    );
  const observer = new MutationObserver((records) => {
    effects += records.length;
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  // A link to another page or a download does its work by leaving or saving.
  const pageLink = (el: Element): boolean => {
    if (el.tagName !== "A") return false;
    const href = (el.getAttribute("href") ?? "").trim();
    return (
      el.getAttribute("download") != null ||
      (href !== "" && href !== "#" && !/^javascript:/i.test(href))
    );
  };
  const controls = Array.from(
    document.querySelectorAll(
      'button, [role="button"], a, input[type="button"], input[type="submit"], summary'
    )
  ).filter((el) => {
    const r = el.getBoundingClientRect();
    return (
      r.width > 2 &&
      r.height > 2 &&
      !(el as HTMLButtonElement).disabled &&
      getComputedStyle(el).visibility !== "hidden" &&
      !pageLink(el)
    );
  });
  const label = (el: Element): string =>
    (
      el.textContent?.trim() ||
      el.getAttribute("aria-label") ||
      el.getAttribute("title") ||
      el.tagName.toLowerCase()
    )
      .replace(/\s+/g, " ")
      .slice(0, 30);
  return (async () => {
    const quiet: Element[] = [];
    let pressed = 0;
    for (const el of controls.slice(0, max)) {
      if (!el.isConnected) continue;
      // A bare "#" added to the address is no change a person sees.
      const href = () => location.href.replace(/#$/, "");
      const before = { effects, x: scrollX, y: scrollY, href: href() };
      (el as HTMLElement).click();
      pressed++;
      await new Promise((r) => setTimeout(r, 250));
      const did =
        effects !== before.effects ||
        scrollX !== before.x ||
        scrollY !== before.y ||
        href() !== before.href;
      if (!did && !canvas) quiet.push(el);
    }
    observer.disconnect();
    return {
      pressed,
      quiet: quiet.slice(0, 6).map((el, id) => {
        el.setAttribute("data-page-check-quiet", String(id));
        return { id, label: label(el) };
      }),
    };
  })();
}

export interface PageProblem {
  kind: string;
  text: string;
}

const list = (items: string[]): string => items.join(", ");

/** What one width's look means for a person, in words the model can act on. */
export const lookProblems = (look: PageLook, at: string): PageProblem[] => {
  const out: PageProblem[] = [];
  if (look.sideways.length > 0)
    out.push({
      kind: `sideways@${at}`,
      text: `On ${at} the page scrolls sideways: ${list(look.sideways)} ${look.sideways.length === 1 ? "is" : "are"} wider than the screen. Let it wrap or shrink; a flex or grid item holding an input needs min-width: 0.`,
    });
  if (look.innerScroll.length > 0)
    out.push({
      kind: `inner-scroll@${at}`,
      text: `On ${at} people must scroll sideways inside ${list(look.innerScroll)} to see all of it. Let it wrap, or stack its parts on a narrow screen.`,
    });
  if (look.clipped.length > 0)
    out.push({
      kind: `clipped@${at}`,
      text: `On ${at} text is cut off in ${list(look.clipped)}: its box is too small for its words. Let the box grow or the text wrap instead of hiding it.`,
    });
  if (look.wrapped.length > 0)
    out.push({
      kind: `wrapped@${at}`,
      text: `On ${at} the label of ${list(look.wrapped)} wraps onto two lines. Give the button room, a shorter label, or white-space: nowrap with a smaller font.`,
    });
  if (look.brokenSheets.length > 0)
    out.push({
      kind: "sheet",
      text: `Its stylesheet did not load (${list(look.brokenSheets)}), so the page shows without its look. Check the path, or put the styles in the page.`,
    });
  else if (look.unstyled)
    out.push({
      kind: "unstyled",
      text: "The page has no styles at all, so it shows in the browser's plain default look. Give it its design back.",
    });
  return out;
};

/** Events a press is heard by. */
const PRESS_EVENTS = new Set([
  "click",
  "mousedown",
  "mouseup",
  "pointerdown",
  "pointerup",
  "touchstart",
  "touchend",
  "keydown",
]);

/**
 * Of the quiet controls, the ones no press listener is attached to, on the
 * control or anything above it up to the window (event delegation counts):
 * only those may truly do nothing. `send` is a DevTools protocol command
 * sender for the page (Electron's debugger, or a test browser's).
 */
export const withoutListeners = async (
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
  quiet: ReadonlyArray<{ id: number; label: string }>
): Promise<string[]> => {
  const dead: string[] = [];
  type Remote = { result?: { objectId?: string } };
  try {
    for (const control of quiet) {
      const chain = (await send("Runtime.evaluate", {
        expression: `(() => { const el = document.querySelector('[data-page-check-quiet="${control.id}"]'); if (el == null) return null; const up = []; for (let p = el; p != null; p = p.parentElement) up.push(p); up.push(document, window); return up; })()`,
        objectGroup: "page-check",
      })) as Remote;
      const id = chain.result?.objectId;
      if (id == null) continue;
      const props = (await send("Runtime.getProperties", {
        objectId: id,
        ownProperties: true,
      })) as {
        result?: Array<{ name: string; value?: { objectId?: string } }>;
      };
      let heard = false;
      for (const prop of props.result ?? []) {
        if (!/^\d+$/.test(prop.name) || prop.value?.objectId == null) continue;
        const found = (await send("DOMDebugger.getEventListeners", {
          objectId: prop.value.objectId,
        })) as { listeners?: Array<{ type: string }> };
        if ((found.listeners ?? []).some((l) => PRESS_EVENTS.has(l.type))) {
          heard = true;
          break;
        }
      }
      if (!heard) dead.push(control.label);
    }
  } finally {
    await send("Runtime.releaseObjectGroup", {
      objectGroup: "page-check",
    }).catch(() => undefined);
  }
  return dead.slice(0, 4);
};
