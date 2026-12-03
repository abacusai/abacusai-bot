import { BrowserWindow } from "electron";

/**
 * A page the `artifact` tool saved, looked at the way a phone shows it: what
 * a person would hit goes back to the model in plain words, as the document
 * tool's print checks do. Nothing found says nothing.
 */

const PHONE_WIDTH = 390;
const CHECK_BUDGET_MS = 12_000;
const COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab|lch)\(\s*[\d.]/gi;

/**
 * Colours the model wrote itself (its own <style>, a style attribute, an SVG
 * fill) stay the same in the dark theme, where the shell's tokens change.
 */
export const fixedColours = (html: string): string[] => {
  const body = html.slice(Math.max(0, html.indexOf("<body")));
  const found = new Set<string>();
  const places = [
    ...body.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi),
    ...body.matchAll(/\sstyle\s*=\s*"([^"]*)"/gi),
    ...body.matchAll(/\s(?:fill|stroke|stop-color|color)\s*=\s*"([^"]*)"/gi),
  ];
  for (const place of places)
    for (const colour of place[1]!.matchAll(COLOUR)) found.add(colour[0]);
  return [...found];
};

/** In the page: what a phone shows wrongly. Self-contained (Function.prototype.toString). */
function lookAtPhone(width: number) {
  const name = (el: Element): string =>
    el.tagName.toLowerCase() +
    (el.classList.length > 0 ? `.${[...el.classList].join(".")}` : "");
  const overflow: string[] = [];
  if (document.documentElement.scrollWidth > width + 2) {
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const r = el.getBoundingClientRect();
      if (r.right <= width + 2 || r.width === 0) continue;
      // The outermost one is the one to fix.
      if (overflow.some((n) => el.parentElement?.closest(n) != null)) continue;
      overflow.push(name(el));
      if (overflow.length >= 3) break;
    }
  }
  const hidden: string[] = [];
  for (const el of Array.from(document.body.querySelectorAll("*"))) {
    const style = getComputedStyle(el);
    if (!/auto|scroll/.test(style.overflowX)) continue;
    if (el.scrollWidth > el.clientWidth * 1.25 && el.clientWidth > 0)
      hidden.push(
        `${name(el)} (${el.scrollWidth}px wide in ${el.clientWidth}px)`
      );
  }
  let empty = 0;
  for (const el of Array.from(
    document.body.querySelectorAll("div,span,i,li,td,section")
  )) {
    const r = el.getBoundingClientRect();
    if (r.width < 48 || r.height < 48) continue;
    if ((el.textContent ?? "").trim() !== "") continue;
    if (
      el.querySelector(
        "img,svg,canvas,video,input,select,textarea,button,iframe"
      ) != null
    )
      continue;
    if (el.children.length > 0) continue;
    empty += 1;
  }
  // Classes the model made up (no rule names them) show as plain text.
  const styled = new Set<string>();
  let tableRule = false;
  const walk = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSStyleRule) {
        for (const m of rule.selectorText.matchAll(/\.([\w-]+)/g))
          styled.add(m[1]!);
        // The page's own table rules (the shell's are on .grid).
        if (
          !rule.selectorText.includes(".grid") &&
          /(^|[\s,>+~])(table|td|th)\b/.test(rule.selectorText)
        )
          tableRule = true;
      }
      if ("cssRules" in rule) walk((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      walk(sheet.cssRules);
    } catch {
      // A font sheet from another origin cannot be read.
    }
  }
  const used = new Set<string>();
  for (const el of Array.from(document.body.querySelectorAll("[class]")))
    for (const c of Array.from(el.classList)) used.add(c);
  const unstyled = [...used].filter((c) => !styled.has(c));
  const bareTables = tableRule
    ? 0
    : Array.from(document.querySelectorAll("table")).filter(
        (t) => !Array.from(t.classList).some((c) => styled.has(c))
      ).length;
  return {
    overflow,
    hidden,
    empty,
    unstyled:
      unstyled.length >= 3 && unstyled.length * 2 >= used.size ? unstyled : [],
    bareTables,
  };
}

export const checkArtifactPage = async (
  htmlPath: string,
  html: string
): Promise<string[]> => {
  const problems: string[] = [];
  const colours = fixedColours(html);
  if (colours.length > 0)
    problems.push(
      `${colours.length} colour${colours.length === 1 ? "" : "s"} written into the page (${colours.slice(0, 4).join(", ")}) stay the same in the dark theme: use the tokens (var(--accent), var(--ink), var(--soft), var(--tint), var(--good)…) instead, also for SVG (style="fill:var(--accent)").`
    );
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width: PHONE_WIDTH,
    height: 844,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  const errors: string[] = [];
  win.webContents.on("console-message", (event) => {
    if (event.level === "error" && errors.length < 3)
      errors.push(event.message.split("\n")[0]!.slice(0, 160));
  });
  const timer = setTimeout(() => {
    if (!win.isDestroyed()) win.destroy();
  }, CHECK_BUDGET_MS);
  try {
    await win.loadFile(htmlPath);
    await win.webContents.executeJavaScript(
      "Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 3000))]).then(() => new Promise((r) => setTimeout(r, 300)))"
    );
    const seen = (await win.webContents.executeJavaScript(
      `(${lookAtPhone.toString()})(${PHONE_WIDTH})`
    )) as ReturnType<typeof lookAtPhone>;
    if (seen.overflow.length > 0)
      problems.push(
        `On a phone the page scrolls sideways: ${seen.overflow.join(", ")} ${seen.overflow.length === 1 ? "is" : "are"} wider than the screen. Let it wrap, use .cols or .compare, or put a table in .table.`
      );
    if (seen.hidden.length > 0)
      problems.push(
        `On a phone, people must scroll sideways inside ${seen.hidden.slice(0, 2).join(", ")} to see all of it. For options side by side use .compare (one card each); otherwise keep the table to the columns that matter.`
      );
    if (seen.empty >= 4)
      problems.push(
        `${seen.empty} large empty boxes show before anything is entered, which reads as broken: show one .empty line saying how to start, and draw the boxes once there is data.`
      );
    if (seen.unstyled.length > 0)
      problems.push(
        `No style names ${seen.unstyled
          .slice(0, 5)
          .map((c) => `.${c}`)
          .join(
            ", "
          )}, so those parts show as plain text: use the page's parts (.stats > .stat with b and span, .bars, .compare, .card, .table > table.grid).`
      );
    if (seen.bareTables > 0)
      problems.push(
        `${seen.bareTables === 1 ? "A table is" : `${seen.bareTables} tables are`} without a style, so it has no lines or spacing: give it class="grid" inside <div class="table">.`
      );
  } catch {
    // A page that cannot be opened here is still the model's to present.
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
  if (errors.length > 0)
    problems.push(`The page's script fails: ${errors.join(" | ")}`);
  return problems;
};
