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
  // The fixed or sticky box an element rides in (null: it moves with the page).
  const layer = (el: Element): Element | null => {
    for (let p: Element | null = el; p != null; p = p.parentElement)
      if (/fixed|sticky/.test(getComputedStyle(p).position)) return p;
    return null;
  };
  // A box painted solid: a background colour nearly opaque, or a picture.
  const solid = (el: Element): boolean => {
    const cs = getComputedStyle(el);
    if (cs.backgroundImage !== "none") return true;
    const alpha = /rgba?\(([^)]*)\)/
      .exec(cs.backgroundColor)?.[1]
      ?.split(/[\s,/]+/)
      .filter(Boolean)[3];
    if (!/rgb/.test(cs.backgroundColor)) return false;
    const a =
      alpha == null
        ? 1
        : alpha.endsWith("%")
          ? Number(alpha.slice(0, -1)) / 100
          : Number(alpha);
    return a >= 0.85 || cs.backdropFilter.includes("blur");
  };
  // `top`'s words sit in a fixed or sticky layer, `under`'s do not share it,
  // and the layer is painted solid between the words and the page.
  const covers = (top: Element, under: Element): boolean => {
    const bar = layer(top);
    if (bar == null || bar.contains(under)) return false;
    for (let p: Element | null = top; p != null; p = p.parentElement) {
      if (solid(p)) return true;
      if (p === bar) return false;
    }
    return false;
  };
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
      // A fixed or sticky bar over the page's text covers it: a header the
      // page scrolls under, an order bar at the bottom. Only a see-through
      // one puts its words over the others.
      if (covers(a.el, b.el) || covers(b.el, a.el)) continue;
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

export interface PageReading {
  /** The page's own pictures that do not show. */
  pictures: string[];
  /** Text under 3:1 against what is behind it, worst first, with its ratio. */
  contrast: string[];
  /** Reading text under 12 px (only asked at a phone's width). */
  tiny: string[];
  /** Template text left in: lorem ipsum, example@email.com, "TODO:", {{name}}. */
  placeholders: string[];
}

/**
 * In the page, once: pictures, how readable its text is, leftover template
 * text. `failed`: addresses of its own pictures the network layer saw fail.
 * Self-contained (Function.prototype.toString).
 */
export async function readPage(
  failed: string[],
  phone: boolean
): Promise<PageReading> {
  const name = (el: Element): string => {
    const seen = (el as HTMLElement).innerText ?? el.textContent ?? "";
    const text = seen.trim().replace(/\s+/g, " ");
    const tag =
      el.tagName.toLowerCase() +
      (el.classList.length > 0 ? `.${[...el.classList].join(".")}` : "");
    if (text.length === 0) return tag;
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
  const shown = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) return false;
    if (typeof el.checkVisibility === "function")
      return el.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      });
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  };

  // Pictures of its own (a file beside it, or this server's): one the
  // network refused or that is not a picture at all draws nothing.
  const own = (u: string): boolean => {
    try {
      const at = new URL(u, location.href);
      return (
        /^(file|data|blob):$/.test(at.protocol) || at.origin === location.origin
      );
    } catch {
      return false;
    }
  };
  const fileOf = (src: string): string =>
    src.startsWith("data:")
      ? ""
      : decodeURIComponent(src.split(/[?#]/)[0]!.split("/").pop() ?? "");
  // One address, however it is escaped (spaces, José, imágenes).
  const same = (a: string, b: string): boolean => {
    try {
      return decodeURI(a) === decodeURI(b);
    } catch {
      return a === b;
    }
  };
  const pictures: string[] = [];
  for (const img of Array.from(document.images)) {
    const src = img.currentSrc || img.src;
    if (!src || !own(src)) continue;
    if (typeof img.checkVisibility === "function" && !img.checkVisibility())
      continue;
    if (
      failed.some((f) => same(f, src)) ||
      (img.complete && img.naturalWidth === 0)
    ) {
      const alt = (img.getAttribute("alt") ?? "").trim().slice(0, 40);
      const file = fileOf(src).slice(0, 60);
      pictures.push(`img${alt ? ` "${alt}"` : ""}${file ? ` (${file})` : ""}`);
    }
  }
  if (failed.length > 0)
    for (const el of Array.from(document.querySelectorAll("body *")).slice(
      0,
      3000
    )) {
      const bg = getComputedStyle(el).backgroundImage;
      const urls = Array.from(
        bg.matchAll(/url\("?([^")]+)"?\)/g),
        (m) => m[1]!
      );
      const gone = failed.find((f) => urls.some((u) => same(f, u)));
      if (gone) pictures.push(`${name(el)} (its background ${fileOf(gone)})`);
    }

  // Colours: computed ones are rgb()/rgba(); any other form through a canvas.
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const rgba = (c: string): number[] | null => {
    const m = /^rgba?\(([^)]*)\)$/.exec(c.trim());
    if (m != null) {
      const parts = m[1]!.split(/[\s,/]+/).filter(Boolean);
      const a = parts[3];
      return [
        Number(parts[0]),
        Number(parts[1]),
        Number(parts[2]),
        a == null
          ? 1
          : a.endsWith("%")
            ? Number(a.slice(0, -1)) / 100
            : Number(a),
      ];
    }
    if (ctx == null) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "rgba(0, 0, 0, 0)";
    ctx.fillStyle = c;
    ctx.fillRect(0, 0, 1, 1);
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
  };
  const lum = (c: number[]): number => {
    const f = (v: number) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const over = (top: number[], below: number[]): number[] => {
    const a = top[3]!;
    return [0, 1, 2].map((i) => top[i]! * a + below[i]! * (1 - a)).concat(1);
  };
  // What is drawn behind a point of `el`'s text, from it down: unknown (null)
  // over a picture, a gradient, a video or a blur.
  const MEDIA = /^(img|video|canvas|svg|picture|iframe|object|embed)$/i;
  const behind = (el: Element, x: number, y: number): number[] | null => {
    const stack = document.elementsFromPoint(x, y);
    const at = stack.indexOf(el);
    if (at < 0) return null;
    const layers: number[][] = [];
    for (const below of stack.slice(at)) {
      if (below !== el && MEDIA.test(below.tagName)) return null;
      const cs = getComputedStyle(below);
      if (cs.backgroundImage !== "none") return null;
      const blur = cs.getPropertyValue("backdrop-filter");
      if (blur !== "" && blur !== "none") return null;
      const c = rgba(cs.backgroundColor);
      if (c == null) return null;
      if (c[3]! > 0) {
        layers.push(c);
        if (c[3]! >= 1) break;
      }
    }
    // The canvas under everything: the root's background, or the body's
    // when the root has none (CSS draws it over the whole canvas, also past
    // a body shorter than the page, where no point hits the body).
    if ((layers.at(-1)?.[3] ?? 0) < 1) {
      const root = getComputedStyle(document.documentElement);
      const canvasStyle =
        root.backgroundImage === "none" &&
        (rgba(root.backgroundColor)?.[3] ?? 0) === 0
          ? getComputedStyle(document.body)
          : root;
      if (canvasStyle.backgroundImage !== "none") return null;
      const c = rgba(canvasStyle.backgroundColor);
      if (c != null && c[3]! > 0) layers.push(c);
    }
    let base = [255, 255, 255, 1];
    for (const layer of layers.reverse()) base = over(layer, base);
    return base;
  };
  const owners = new Map<Element, Text>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (
    let node = walker.nextNode();
    node != null && owners.size < 800;
    node = walker.nextNode()
  ) {
    if ((node.textContent ?? "").trim().length < 2) continue;
    const el = node.parentElement;
    if (el == null || owners.has(el)) continue;
    if (
      el.closest(
        "script, style, noscript, template, svg, option, :disabled, [aria-disabled='true'], [aria-hidden='true']"
      ) != null
    )
      continue;
    owners.set(el, node as Text);
  }
  // Reveal animations run as text scrolls into view: scroll through once,
  // and let every animation that ends end, so text is read as it settles.
  const settle = async () => {
    for (const animation of document.getAnimations()) {
      try {
        animation.finish();
      } catch {
        // An endless one (a spinner): left running.
      }
    }
    // A frame, or 50 ms where frames come slowly or not at all (a hidden
    // window paints a few a second, maybe none on some systems).
    const frame = () =>
      new Promise((r) => {
        requestAnimationFrame(() => r(null));
        setTimeout(() => r(null), 50);
      });
    await frame();
    await frame();
  };
  const startY = scrollY;
  const height = document.documentElement.scrollHeight;
  for (
    let y = 0, steps = 0;
    y < height && steps < 12;
    y += innerHeight, steps++
  ) {
    // Instant: a page's smooth scrolling would leave the next look mid-way.
    scrollTo({ left: scrollX, top: y, behavior: "instant" });
    await new Promise((r) => setTimeout(r, 60));
    await settle();
  }
  scrollTo({ left: scrollX, top: startY, behavior: "instant" });
  await settle();

  // The ratio of an element's words against what is behind them; null where
  // it cannot be told (off screen, over a picture, faint on purpose).
  const ratioOf = (el: Element, node: Text): number | null => {
    const cs = getComputedStyle(el);
    if (cs.backgroundClip === "text") return null;
    const color = rgba(cs.color);
    const fill = rgba(cs.getPropertyValue("-webkit-text-fill-color"));
    if (color == null || (fill != null && fill[3] === 0)) return null;
    let opacity = 1;
    for (let p: Element | null = el; p != null; p = p.parentElement)
      opacity *= Number(getComputedStyle(p).opacity);
    // Faint on purpose (a watermark numeral): decoration, not words to read.
    if (color[3]! * opacity < 0.35) return null;
    const range = document.createRange();
    range.selectNodeContents(node);
    let rect = range.getClientRects()[0];
    if (rect == null) return null;
    if (rect.top < 0 || rect.bottom > innerHeight) {
      scrollTo({
        left: scrollX,
        top: scrollY + rect.top - innerHeight / 3,
        behavior: "instant",
      });
      rect = range.getClientRects()[0];
      if (rect == null || rect.top < 0 || rect.bottom > innerHeight)
        return null;
    }
    const x = rect.left + Math.min(rect.width / 2, 8);
    const y = rect.top + rect.height / 2;
    if (x < 0 || x > innerWidth) return null;
    const back = behind(el, x, y);
    if (back == null) return null;
    const text = over(
      [color[0]!, color[1]!, color[2]!, color[3]! * opacity],
      back
    );
    const [a, b] = [lum(text), lum(back)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  // Under 3:1 fails even large text: hard to read for anyone. Between 3
  // and 4.5 (soft grey labels, white on a brand colour) is a design call.
  let low: Array<{ el: Element; node: Text; ratio: number }> = [];
  const tiny: Element[] = [];
  for (const [el, node] of owners) {
    if (!shown(el)) continue;
    const cs = getComputedStyle(el);
    // Reading text: a run of words (or of characters, in a script written
    // without spaces), not a small caps label (a table head, an eyebrow, a
    // badge), which is small on purpose.
    const own = (node.textContent ?? "").trim();
    if (
      phone &&
      parseFloat(cs.fontSize) < 12 &&
      (own.split(/\s+/).length >= 4 ||
        /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]{8,}/u.test(
          own
        )) &&
      cs.textTransform !== "uppercase" &&
      !(/\p{Lu}/u.test(own) && own === own.toUpperCase())
    )
      tiny.push(el);
    const ratio = ratioOf(el, node);
    if (ratio != null && ratio < 3) low.push({ el, node, ratio });
  }
  // Read again once anything still moving has had time to end: only text
  // that fails both times is said.
  if (low.length > 0) {
    await new Promise((r) => setTimeout(r, 600));
    await settle();
    low = low.flatMap((l) => {
      const again = ratioOf(l.el, l.node);
      return again != null && again < 3
        ? [{ ...l, ratio: Math.max(l.ratio, again) }]
        : [];
    });
  }
  scrollTo({ left: scrollX, top: startY, behavior: "instant" });

  // Template text left in, by what a person reads, in any language: the
  // markers templates use everywhere, not words of one language.
  const LEFTOVER: Array<[string, RegExp]> = [
    ["lorem ipsum", /\blorem ipsum\b|\bdolor sit amet\b/i],
    ["example@email.com", /\bexample@(e-?mail|example)\.com\b/i],
    ["TODO", /\b(TODO|FIXME)\s*[:-]/],
    ["{{…}}", /\{\{\s*[\w.]+\s*\}\}/],
    ["[placeholder]", /\[(placeholder|insert [^\]]*)\]/i],
  ];
  const placeholders: string[] = [];
  for (const [el] of owners) {
    // A page that shows template syntax as an example is not a template.
    if (!shown(el) || el.closest("code, pre") != null) continue;
    const words = ((el as HTMLElement).innerText ?? "").trim();
    for (const [phrase, pattern] of LEFTOVER) {
      if (placeholders.some((p) => p.startsWith(`"${phrase}"`))) continue;
      if (pattern.test(words)) placeholders.push(`"${phrase}" in ${name(el)}`);
    }
  }

  const named = (els: Element[]) => [...new Set(els.map(name))].slice(0, 3);
  return {
    pictures: [...new Set(pictures)].slice(0, 4),
    contrast: [
      ...new Set(
        low
          .sort((x, y) => x.ratio - y.ratio)
          .map((l) => `${name(l.el)} (${l.ratio.toFixed(1)}:1)`)
      ),
    ].slice(0, 3),
    tiny: named(tiny),
    placeholders: placeholders.slice(0, 4),
  };
}

/**
 * In the page: two entries added the way a person would (text in a field,
 * then the form's submit or the first control after the field pressed), in
 * any language. Whether the page keeps what people add: it wrote to storage
 * as they were added, or both show (a list that grows; a generator or a
 * thank-you line shows only the last). Null when the page has no such field.
 * A form with a password field (a sign-in) is not tried.
 * Self-contained (Function.prototype.toString).
 */
export async function addEntries(
  tokens: string[]
): Promise<{ label: string; stored: boolean; shown: boolean } | null> {
  const usable = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    return (
      r.width > 2 &&
      r.height > 2 &&
      !(el as HTMLInputElement).disabled &&
      !(el as HTMLInputElement).readOnly &&
      getComputedStyle(el).visibility !== "hidden"
    );
  };
  const CONTROL =
    'button, input[type="submit"], input[type="button"], [role="button"]';
  const set = (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  // Stored: a value written as they were added holds one of them (a theme,
  // a counter or a cleared draft is not keeping entries).
  let stored = false;
  const holds = (value: unknown) => {
    let text = "";
    try {
      text = (typeof value === "string" ? value : JSON.stringify(value)) ?? "";
    } catch {
      return;
    }
    if (tokens.some((t) => text.toLowerCase().includes(t.toLowerCase())))
      stored = true;
  };
  const setItem = Storage.prototype.setItem;
  const idb =
    typeof IDBObjectStore !== "undefined"
      ? { put: IDBObjectStore.prototype.put, add: IDBObjectStore.prototype.add }
      : null;
  try {
    Storage.prototype.setItem = function (key: string, value: string) {
      holds(value);
      return setItem.call(this, key, value);
    };
    if (idb != null)
      for (const method of ["put", "add"] as const)
        IDBObjectStore.prototype[method] = function (
          ...args: Parameters<IDBObjectStore["put"]>
        ) {
          holds(args[0]);
          return idb[method].apply(this, args);
        };
  } catch {
    // Storage that cannot be watched: only a growing list tells.
  }
  try {
    return await tryFields();
  } finally {
    // Whatever runs next on this page sees storage as the page left it.
    Storage.prototype.setItem = setItem;
    if (idb != null) {
      IDBObjectStore.prototype.put = idb.put;
      IDBObjectStore.prototype.add = idb.add;
    }
  }
  async function tryFields(): Promise<{
    label: string;
    stored: boolean;
    shown: boolean;
  } | null> {
    const fields = Array.from(
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        'input:not([type]), input[type="text"], textarea'
      )
    ).filter(usable);
    for (const field of fields) {
      const form = field instanceof HTMLInputElement ? field.form : null;
      let scope: Element | null = form ?? field.parentElement;
      let control: HTMLElement | undefined;
      for (let up = 0; scope != null && up < 4; up++) {
        const controls = Array.from(
          scope.querySelectorAll<HTMLElement>(CONTROL)
        ).filter(usable);
        control =
          form != null
            ? (controls.find(
                (c) => !/^(button|reset)$/i.test(c.getAttribute("type") ?? "")
              ) ?? controls[0])
            : controls.find(
                (c) =>
                  (field.compareDocumentPosition(c) &
                    Node.DOCUMENT_POSITION_FOLLOWING) !==
                  0
              );
        if (control != null || form != null) break;
        scope = scope.parentElement;
      }
      if (control == null || scope == null) continue;
      if (scope.querySelector('input[type="password"]') != null) return null;
      for (const token of tokens) {
        // The form's other fields as a person would fill them.
        for (const other of Array.from(
          scope.querySelectorAll<HTMLInputElement>("input, textarea")
        )) {
          if (other === field || !usable(other) || other.value !== "") continue;
          const type = (other.getAttribute("type") ?? "text").toLowerCase();
          const value =
            type === "number" || type === "range"
              ? "7"
              : type === "date"
                ? "2026-01-15"
                : type === "time"
                  ? "09:30"
                  : type === "email"
                    ? "check@example.com"
                    : type === "tel"
                      ? "5550100"
                      : type === "url"
                        ? "https://example.com"
                        : type === "text" || other.tagName === "TEXTAREA"
                          ? "Check"
                          : null;
          if (value != null) set(other, value);
        }
        set(field, token);
        control.click();
        await new Promise((r) => setTimeout(r, 400));
      }
      const text = document.body.innerText.toLowerCase();
      const label = (
        (control as HTMLInputElement).value ||
        control.textContent ||
        control.getAttribute("aria-label") ||
        "+"
      )
        .trim()
        .replace(/\s+/g, " ")
        .slice(0, 30);
      return {
        label,
        stored,
        shown: tokens.every((t) => text.includes(t.toLowerCase())),
      };
    }
    return null;
  }
}

/**
 * In the page: whether it has colours of its own for a dark system (a
 * prefers-color-scheme: dark rule in a stylesheet it can read).
 * Self-contained (Function.prototype.toString).
 */
export function hasDarkSet(): boolean {
  const darkIn = (rules: CSSRuleList): boolean =>
    Array.from(rules).some(
      (rule) =>
        (rule instanceof CSSMediaRule &&
          /prefers-color-scheme:\s*dark/.test(rule.conditionText)) ||
        ("cssRules" in rule &&
          rule.cssRules instanceof CSSRuleList &&
          darkIn(rule.cssRules))
    );
  return Array.from(document.styleSheets).some((sheet) => {
    try {
      return darkIn(sheet.cssRules);
    } catch {
      return false;
    }
  });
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

/** What one reading means for a person. `asked`: the user's own words, whose phrases are theirs. */
export const readingProblems = (
  reading: PageReading,
  asked: string
): PageProblem[] => {
  const out: PageProblem[] = [];
  if (reading.pictures.length > 0)
    out.push({
      kind: "picture",
      text: `Its own pictures do not show: ${list(reading.pictures)}. Check each path (relative to the page) and that the file is a picture.`,
    });
  if (reading.contrast.length > 0)
    out.push({
      kind: "contrast",
      text: `Some text is hard to read against what is behind it: ${list(reading.contrast)}, under 3:1 where reading text needs 4.5:1. Darken the text or change what is behind it.`,
    });
  if (reading.tiny.length > 0)
    out.push({
      kind: "tiny",
      text: `On a phone some reading text is smaller than 12 px: ${list(reading.tiny)}. Make it at least 12 px.`,
    });
  const said = asked.toLowerCase();
  const leftover = reading.placeholders.filter(
    (p) => !said.includes(/^"([^"]+)"/.exec(p)![1]!.toLowerCase())
  );
  if (leftover.length > 0)
    out.push({
      kind: "placeholder",
      text: `It still shows template text: ${list(leftover)}. Put in real content from the ask; a detail only the user knows stays a clear blank you mention in your reply.`,
    });
  return out;
};
