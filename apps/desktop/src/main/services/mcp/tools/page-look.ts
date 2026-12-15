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
  /** Text drawn over other text. */
  overlap: string[];
  /** Stylesheets that did not load. */
  brokenSheets: string[];
  /** No styles at all: the browser's own defaults show. */
  unstyled: boolean;
}

/** In the page: what this width shows wrongly. Self-contained (Function.prototype.toString). */
export function lookAtPage(): PageLook {
  const width = document.documentElement.clientWidth || innerWidth;
  // Named by its own words too (their start, when long): a class two
  // elements share ("p.keys") says which one only with them.
  const name = (el: Element): string => {
    // The words a person sees: not a style's or script's text, nor what is
    // hidden inside it (innerText; textContent where there is no layout).
    const seen = (el as HTMLElement).innerText ?? el.textContent ?? "";
    const text = seen.trim().replace(/\s+/g, " ");
    const tag =
      el.tagName.toLowerCase() +
      (el.classList.length > 0 ? `.${[...el.classList].join(".")}` : "");
    if (text.length === 0) return tag;
    // Cut by characters, never inside an emoji's pair.
    const chars = Array.from(text);
    const words =
      chars.length <= 40
        ? text
        : `${chars
            .slice(0, 40)
            .join("")
            .replace(/\s+\S*$/, "")}…`;
    return `${tag} "${words}"`;
  };
  const visible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) return false;
    // Also hidden by an ancestor: closed <details>, opacity 0 (a stacked
    // slide that is not showing), content-visibility.
    if (typeof el.checkVisibility === "function")
      return el.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      });
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };
  // Faint text is decoration (a watermark numeral), not words to read.
  const faint = (cs: CSSStyleDeclaration): boolean => {
    const alpha =
      /rgba?\(\s*[\d.]+[\s,]+[\d.]+[\s,]+[\d.]+\s*[,/]\s*([\d.]+%?)\s*\)/.exec(
        cs.color
      )?.[1];
    const a =
      alpha == null
        ? 1
        : alpha.endsWith("%")
          ? Number(alpha.slice(0, -1)) / 100
          : Number(alpha);
    return a < 0.35 || Number(cs.opacity) < 0.3;
  };
  // The boxes an element's own words take, one per line piece.
  const textRects = (el: Element): DOMRect[] => {
    const out: DOMRect[] = [];
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType !== 3 || (n.textContent ?? "").trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of Array.from(range.getClientRects()))
        if (r.width > 1 && r.height > 1) out.push(r);
    }
    return out;
  };
  // The part of those boxes a person sees: cut to every box above that
  // hides or scrolls what spills (an ellipsis label shows only its start).
  const seenRects = (el: Element): DOMRect[] => {
    let rects = textRects(el);
    for (
      let p: Element | null = el;
      p != null && p !== document.body && rects.length > 0;
      p = p.parentElement
    ) {
      const ps = getComputedStyle(p);
      if (ps.overflowX === "visible" && ps.overflowY === "visible") continue;
      const b = p.getBoundingClientRect();
      rects = rects
        .map(
          (r) =>
            new DOMRect(
              Math.max(r.left, b.left),
              Math.max(r.top, b.top),
              Math.min(r.right, b.right) - Math.max(r.left, b.left),
              Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top)
            )
        )
        .filter((r) => r.width > 1 && r.height > 1);
    }
    return rects;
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
    if (!ownText || clipped.length >= 3 || faint(cs)) continue;
    const clipsX =
      /hidden|clip/.test(cs.overflowX) || cs.textOverflow === "ellipsis";
    const clipsY = /hidden|clip/.test(cs.overflowY);
    let cut =
      (clipsX && el.scrollWidth > el.clientWidth + 2) ||
      (clipsY && el.scrollHeight > el.clientHeight + 4);
    // Or cut by a box above it that hides what spills: only an element
    // partly inside it counts (wholly outside is a slide or panel kept off
    // screen).
    if (!cut) {
      const rects = textRects(el);
      const own = el.getBoundingClientRect();
      for (
        let p = el.parentElement;
        p != null && p !== document.body && !cut && rects.length > 0;
        p = p.parentElement
      ) {
        const ps = getComputedStyle(p);
        // Inside a box people can scroll, the rest is a scroll away.
        if (/auto|scroll/.test(ps.overflowX + ps.overflowY)) break;
        const hidesX = /hidden|clip/.test(ps.overflowX);
        const hidesY = /hidden|clip/.test(ps.overflowY);
        if (!hidesX && !hidesY) continue;
        const b = p.getBoundingClientRect();
        if (b.width <= 2 || b.height <= 2) break;
        const inside =
          own.right > b.left + 1 &&
          own.left < b.right - 1 &&
          own.bottom > b.top + 1 &&
          own.top < b.bottom - 1;
        cut =
          inside &&
          rects.some(
            (r) =>
              (hidesX && (r.right > b.right + 2 || r.left < b.left - 2)) ||
              (hidesY && (r.bottom > b.bottom + 4 || r.top < b.top - 4))
          );
      }
    }
    if (cut && !clipped.some((c) => c.contains(el))) clipped.push(el);
  }
  const wrapped: Element[] = [];
  for (const el of document.querySelectorAll(
    'button, [role="button"], input[type="submit"], input[type="button"], a[class*="btn"], a[class*="button"]'
  )) {
    if (wrapped.length >= 3 || !visible(el)) continue;
    const label = (el.textContent ?? "").trim();
    if (label.length === 0 || label.length > 40 || el.querySelector("br"))
      continue;
    // Lines of words only, per block inside the button: an icon or a
    // second line laid out as its own block is a design, not a wrap.
    const lines = new Map<Element, Set<number>>();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n != null; n = walker.nextNode()) {
      if ((n.textContent ?? "").trim() === "") continue;
      let block = n.parentElement ?? el;
      while (
        block !== el &&
        getComputedStyle(block).display.startsWith("inline")
      )
        block = block.parentElement ?? el;
      const range = document.createRange();
      range.selectNodeContents(n);
      const tops = lines.get(block) ?? new Set<number>();
      for (const r of Array.from(range.getClientRects()))
        if (r.width > 1) tops.add(Math.round(r.top / 4));
      lines.set(block, tops);
    }
    if ([...lines.values()].some((tops) => tops.size > 1)) wrapped.push(el);
  }
  // Words drawn over other words (neither inside the other): a badge over a
  // label, two lines of a header on top of each other.
  const overlap: string[] = [];
  const texts = all
    .filter((el) => visible(el) && !faint(getComputedStyle(el)))
    .slice(0, 1500)
    .flatMap((el) => seenRects(el).map((r) => ({ el, r })))
    .sort((a, b) => a.r.top - b.r.top);
  for (let i = 0; i < texts.length && overlap.length < 3; i++) {
    const a = texts[i];
    for (let j = i + 1; j < texts.length; j++) {
      const b = texts[j];
      if (b.r.top >= a.r.bottom) break;
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w <= 0 || h <= 0) continue;
      const small = Math.min(a.r.width * a.r.height, b.r.width * b.r.height);
      if (w * h < small * 0.25) continue;
      const pair = `${name(a.el)} and ${name(b.el)}`;
      if (!overlap.includes(pair)) overlap.push(pair);
      if (overlap.length >= 3) break;
    }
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
    overlap,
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
      text: `On ${at} text is cut off in ${list(look.clipped)}: the words do not fit the box that holds them. Let the box grow or the text wrap instead of hiding it.`,
    });
  if (look.wrapped.length > 0)
    out.push({
      kind: `wrapped@${at}`,
      text: `On ${at} the label of ${list(look.wrapped)} wraps onto two lines. Give the button room, a shorter label, or white-space: nowrap with a smaller font.`,
    });
  if (look.overlap.length > 0)
    out.push({
      kind: `overlap@${at}`,
      text: `On ${at} text is drawn over other text: ${list(look.overlap)}. Give each its own room (a positioned badge or label needs space kept for it).`,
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
