import fs from "node:fs/promises";
import path from "node:path";

/**
 * Artifacts on disk: `artifacts/<slug>/index.html` is the page, and each
 * change also lands in `versions/v<n>.html`. The page carries its own CSP, so
 * the rules hold wherever it opens: the panel, a browser, a shared link.
 */

const ARTIFACTS_DIR = "artifacts";
const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;

const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https://cdnjs.cloudflare.com",
  "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "img-src data: blob:",
  "font-src data: https://fonts.gstatic.com",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join("; ");

/** The looks the model picks from the ask; each sets the palette and the headline face. */
export const ARTIFACT_THEMES = ["ink", "warm", "calm", "bold"] as const;
export type ArtifactTheme = (typeof ARTIFACT_THEMES)[number];

const THEME_FACE: Record<ArtifactTheme, { family: string; css: string }> = {
  ink: {
    family: "Fraunces:opsz,wght@9..144,600",
    css: '"Fraunces",Georgia,serif',
  },
  warm: { family: "Lora:wght@600", css: '"Lora",Georgia,serif' },
  calm: { family: "Manrope:wght@700", css: '"Manrope",system-ui,sans-serif' },
  bold: {
    family: "Space+Grotesk:wght@700",
    css: '"Space Grotesk",system-ui,sans-serif',
  },
};

/**
 * Scripts the Latin faces do not cover: their own Noto face for headline and
 * text, `lang` for the browser, and right to left where it reads so. The page
 * says which by its letters; the model may name the language too.
 */
const SCRIPTS: ReadonlyArray<{
  test: RegExp;
  lang: string;
  font: string;
  rtl?: boolean;
}> = [
  { test: /\p{Script=Devanagari}/gu, lang: "hi", font: "Noto Sans Devanagari" },
  { test: /\p{Script=Bengali}/gu, lang: "bn", font: "Noto Sans Bengali" },
  { test: /\p{Script=Tamil}/gu, lang: "ta", font: "Noto Sans Tamil" },
  { test: /\p{Script=Telugu}/gu, lang: "te", font: "Noto Sans Telugu" },
  { test: /\p{Script=Gujarati}/gu, lang: "gu", font: "Noto Sans Gujarati" },
  { test: /\p{Script=Gurmukhi}/gu, lang: "pa", font: "Noto Sans Gurmukhi" },
  { test: /\p{Script=Kannada}/gu, lang: "kn", font: "Noto Sans Kannada" },
  { test: /\p{Script=Malayalam}/gu, lang: "ml", font: "Noto Sans Malayalam" },
  { test: /\p{Script=Thai}/gu, lang: "th", font: "Noto Sans Thai" },
  {
    test: /\p{Script=Arabic}/gu,
    lang: "ar",
    font: "Noto Sans Arabic",
    rtl: true,
  },
  {
    test: /\p{Script=Hebrew}/gu,
    lang: "he",
    font: "Noto Sans Hebrew",
    rtl: true,
  },
  {
    test: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu,
    lang: "ja",
    font: "Noto Sans JP",
  },
  { test: /\p{Script=Hangul}/gu, lang: "ko", font: "Noto Sans KR" },
  { test: /\p{Script=Han}/gu, lang: "zh", font: "Noto Sans SC" },
  { test: /\p{Script=Cyrillic}/gu, lang: "ru", font: "Noto Sans" },
  { test: /\p{Script=Greek}/gu, lang: "el", font: "Noto Sans" },
];

const RTL_LANGS = new Set(["ar", "fa", "he", "ur", "ps", "sd", "yi"]);

/** The script most of the page's letters are in, when it is not Latin. */
const scriptOf = (text: string) => {
  const plain = text.replace(/<[^>]*>/g, " ");
  const letters = (plain.match(/\p{L}/gu) ?? []).length;
  let best: (typeof SCRIPTS)[number] | null = null;
  let most = 0;
  for (const script of SCRIPTS) {
    const n = (plain.match(script.test) ?? []).length;
    if (n > most) [best, most] = [script, n];
  }
  // Han under Japanese kana is Japanese.
  if (
    best?.lang === "zh" &&
    /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(plain)
  )
    best = SCRIPTS.find((s) => s.lang === "ja") ?? best;
  return best != null && most >= Math.max(3, letters * 0.2) ? best : null;
};

const fontsUrl = (theme: ArtifactTheme, script: string | null): string =>
  "https://fonts.googleapis.com/css2?" +
  [
    "family=IBM+Plex+Sans:wght@400;500;600",
    "family=IBM+Plex+Mono:wght@400;500",
    `family=${THEME_FACE[theme].family}`,
    ...(script != null
      ? [`family=${script.replaceAll(" ", "+")}:wght@400;600;700`]
      : []),
  ].join("&") +
  "&display=swap";

const ARTIFACT_STYLE = `
:root{color-scheme:light;--bg:#f6f7fb;--paper:#fff;--ink:#191b2e;--soft:#5d6079;--line:#dfe1ec;--tint:#ecebfc;--accent:#4a3fd1;--good:#1f6b3a;--good-tint:#e3f3e8;--warn:#8a5a00;--warn-tint:#fdf1d8;--bad:#b3261e;--bad-tint:#fbe9e7;--display:"Fraunces",Georgia,serif;--body:"IBM Plex Sans",system-ui,sans-serif;--mono:"IBM Plex Mono",ui-monospace,monospace}
[data-theme=warm]{--bg:#f6f1ea;--paper:#fffdf9;--ink:#2b211a;--soft:#76675b;--line:#e5dacd;--tint:#f4e4d4;--accent:#b0502a}
[data-theme=calm]{--bg:#f2f7f6;--paper:#fff;--ink:#14302c;--soft:#557470;--line:#d6e5e2;--tint:#dff0ec;--accent:#0f766e}
[data-theme=bold]{--bg:#f4f4f2;--paper:#fff;--ink:#121212;--soft:#5e5e5a;--line:#dcdcd6;--tint:#fde5d9;--accent:#d2491f}
@media (prefers-color-scheme:dark){
:root{color-scheme:dark;--bg:#12131f;--paper:#1a1c2c;--ink:#e8e9f4;--soft:#a0a3bd;--line:#2d3047;--tint:#2a2856;--accent:#a39cff;--good:#7fd49b;--good-tint:#17301f;--warn:#f2c063;--warn-tint:#36290f;--bad:#ff8a80;--bad-tint:#3a1d1d}
[data-theme=warm]{--bg:#1b1612;--paper:#251f19;--ink:#f2e9df;--soft:#b5a698;--line:#3b3129;--tint:#3e2b1f;--accent:#f0a274}
[data-theme=calm]{--bg:#0f1918;--paper:#162321;--ink:#e2f1ee;--soft:#93b3ae;--line:#26403c;--tint:#173a35;--accent:#5fd0c2}
[data-theme=bold]{--bg:#121212;--paper:#1b1b1a;--ink:#f2f2ef;--soft:#a9a9a3;--line:#33332f;--tint:#3d2016;--accent:#ff8a5c}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.55 var(--body)}
.page{max-width:940px;margin-inline:auto;padding:32px max(16px,env(safe-area-inset-left,0px)) 64px;display:flex;flex-direction:column;gap:30px;min-width:0}
section{display:flex;flex-direction:column;gap:12px;min-width:0}
h1{font:600 clamp(28px,4vw,38px)/1.15 var(--display);margin:0;text-wrap:balance}
h2{font:600 21px/1.3 var(--display);margin:0;text-wrap:balance}
h3{font:600 15px/1.35 var(--body);margin:0}
p{margin:0;max-width:70ch}
a{color:var(--accent)}
img{max-width:100%;height:auto}
.eyebrow{font:500 12px/1 var(--mono);letter-spacing:.08em;text-transform:uppercase;color:var(--accent)}
.lede{color:var(--ink);font-size:16.5px}
.note{font-size:13.5px;color:var(--soft)}
.card{background:var(--paper);border:1px solid var(--line);border-radius:10px;padding:14px 16px;min-width:0}
.card>*+*{margin-top:8px}
.card.good{border-top:3px solid var(--good)}
.card.warn{border-top:3px solid var(--warn)}
.card.bad{border-top:3px solid var(--bad)}
.card.pick{border:2px solid var(--accent)}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(240px,100%),1fr));gap:12px}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:10px}
.stat{background:var(--paper);border:1px solid var(--line);border-radius:10px;padding:12px 14px;display:flex;flex-direction:column;gap:2px;min-width:0}
.stat b{font:600 24px/1.2 var(--mono);font-variant-numeric:tabular-nums}
.stat span{font-size:13px;color:var(--soft)}
.stat em{font:500 12.5px var(--body);font-style:normal;color:var(--soft)}
.stat em.up{color:var(--good)}
.stat em.down{color:var(--bad)}
.bar{height:6px;background:var(--tint);border-radius:3px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--accent)}
.bars{display:flex;flex-direction:column;gap:8px}
.bars p{display:grid;grid-template-columns:minmax(56px,max-content) 1fr minmax(64px,max-content);align-items:center;gap:10px;max-width:none;font-size:13.5px}
.bars p>span{color:var(--soft)}
.bars i{display:block;height:14px;width:var(--v,0%);min-width:2px;border-radius:3px;background:var(--accent)}
.bars b{font:500 13px var(--mono);font-variant-numeric:tabular-nums;text-align:end}
.compare{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:12px}
.compare dl{display:grid;grid-template-columns:auto 1fr;gap:6px 12px;margin:0;font-size:14px}
.compare dt{color:var(--soft)}
.compare dd{margin:0}
.empty{border:1px dashed var(--line);border-radius:10px;padding:28px 16px;text-align:center;color:var(--soft)}
.source{max-width:none;font-size:12.5px;color:var(--soft);border-top:1px solid var(--line);padding-top:12px}
.table{overflow-x:auto;border:1px solid var(--line);border-radius:10px;background:var(--paper)}
pre{overflow-x:auto;max-width:100%}
figure{margin:0}
img,svg,video,canvas{max-width:100%}
.grid{width:100%;border-collapse:collapse;font-size:14px}
.grid th,.grid td{text-align:start;padding:8px 12px;border-bottom:1px solid var(--line);vertical-align:top}
.grid th{font:500 12px var(--mono);letter-spacing:.04em;text-transform:uppercase;color:var(--soft)}
.grid tr:last-child td{border-bottom:0}
.grid .n{text-align:end;font-family:var(--mono);font-variant-numeric:tabular-nums}
.grid td.n{white-space:nowrap}
.items{display:flex;flex-direction:column}
.item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 16px;padding:10px 0;border-bottom:1px dotted var(--line)}
.item:last-child{border-bottom:0}
.item>b{font-weight:600;min-width:0}
.item>em:last-of-type{grid-column:2;grid-row:1;font-style:normal;white-space:nowrap;font-variant-numeric:tabular-nums;color:var(--accent)}
.item>span{grid-column:1;color:var(--soft);font-size:14px}
.items.when .item{grid-template-columns:minmax(5.5em,max-content) minmax(0,1fr)}
.items.when .item>em:last-of-type{grid-column:1}
.items.when .item>b,.items.when .item>span{grid-column:2}
.pill{display:inline-block;font:500 11.5px/1 var(--mono);padding:4px 7px;border-radius:999px;white-space:nowrap;background:var(--tint);color:var(--accent)}
.pill.good{background:var(--good-tint);color:var(--good)}
.pill.warn{background:var(--warn-tint);color:var(--warn)}
.pill.bad{background:var(--bad-tint);color:var(--bad)}
.chart{display:block;width:100%;height:auto}
.chart text{fill:var(--soft);font:11px var(--mono)}
button,input,select,textarea{font:14px var(--body);color:var(--ink);min-width:0}
button.pill{font-family:var(--body)}
button[aria-pressed=false]{background:var(--paper);color:var(--ink);border:1px solid var(--line)}
input[type=checkbox],input[type=radio]{flex-shrink:0}
:where(:has(>input:not([type=checkbox],[type=radio]),>select,>textarea)){min-width:0}
button{background:var(--accent);color:var(--paper);border:0;border-radius:6px;padding:7px 12px;cursor:pointer}
input,select,textarea{background:var(--paper);border:1px solid var(--line);border-radius:6px;padding:7px 10px;max-width:100%}
input[type=range]{accent-color:var(--accent);width:100%;padding:0}
:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
`;

/** Labels set in spaced capitals split the words of a script without capitals. */
const scriptStyle = (font: string): string =>
  `:root{--display:"${font}",sans-serif;--body:"${font}","IBM Plex Sans",system-ui,sans-serif;--mono:"IBM Plex Mono","${font}",ui-monospace,monospace}
.eyebrow,.grid th,.pill,.chart text{letter-spacing:0;text-transform:none;font-family:var(--body)}
h1,h2{font-weight:700}`;

const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;");

/**
 * A body with the .page column, a <main>, its own body > header/main/nav
 * rule, or a full-screen canvas or game (a canvas, or a body that hides its
 * overflow) lays itself out.
 */
const hasOwnLayout = (body: string): boolean =>
  /\bclass\s*=\s*["'](?:[^"']*\s)?page(?:\s[^"']*)?["']/.test(body) ||
  /<(?:main|canvas)[\s>]/i.test(body) ||
  /body\s*>\s*(?:header|main|nav)\b/i.test(body) ||
  /\b(?:html|body)\s*\{[^}]*overflow\s*:\s*hidden/i.test(body);

export const artifactDocument = (
  title: string,
  body: string,
  options: { theme?: string; lang?: string } = {}
): string => {
  const theme =
    ARTIFACT_THEMES.find((t) => t === options.theme) ?? ARTIFACT_THEMES[0];
  const script = scriptOf(`${title} ${body}`);
  const named = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(options.lang ?? "")
    ? options.lang!
    : null;
  const lang = named ?? script?.lang ?? "en";
  const rtl =
    RTL_LANGS.has(lang.split("-")[0]!) ||
    (named == null && script?.rtl === true);
  const faceCss =
    theme === "ink" ? "" : `:root{--display:${THEME_FACE[theme].css}}\n`;
  return `<!doctype html>
<html lang="${lang}"${rtl ? ' dir="rtl"' : ""} data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="${fontsUrl(theme, script?.font ?? null)}">
<style>${ARTIFACT_STYLE}${faceCss}${script != null ? scriptStyle(script.font) : ""}</style>
</head>
<body>
${hasOwnLayout(body) ? body : `<main class="page">\n${body}\n</main>`}
</body>
</html>
`;
};

export const artifactSlug = (title: string): string =>
  Array.from(
    title
      // Accents off Latin letters ("café" is "cafe"); other scripts keep
      // their own letters and signs, so a Hindi or Persian title names its
      // own folder instead of every one landing on "artifact".
      .normalize("NFKD")
      .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
      .normalize("NFC")
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
  )
    .slice(0, 60)
    .join("")
    .replace(/-+$/, "") || "artifact";

const pagePath = (root: string, slug: string): string =>
  path.join(root, ARTIFACTS_DIR, slug, "index.html");

const versionsDir = (root: string, slug: string): string =>
  path.join(root, ARTIFACTS_DIR, slug, "versions");

const exists = (target: string): Promise<boolean> =>
  fs.access(target).then(
    () => true,
    () => false
  );

const latestVersion = async (root: string, slug: string): Promise<number> => {
  const names = await fs.readdir(versionsDir(root, slug)).catch(() => []);
  return Math.max(
    0,
    ...names.map((name) => Number(/^v(\d+)\.html$/.exec(name)?.[1] ?? 0))
  );
};

const save = async (
  root: string,
  slug: string,
  html: string
): Promise<ArtifactSaved> => {
  if (Buffer.byteLength(html) > MAX_ARTIFACT_BYTES)
    throw new ArtifactError("The page is over 5 MB. Make it smaller.");
  const version = (await latestVersion(root, slug)) + 1;
  await fs.mkdir(versionsDir(root, slug), { recursive: true });
  await fs.writeFile(pagePath(root, slug), html, "utf8");
  await fs.writeFile(
    path.join(versionsDir(root, slug), `v${version}.html`),
    html,
    "utf8"
  );
  return { path: pagePath(root, slug), slug, version };
};

export interface ArtifactSaved {
  path: string;
  slug: string;
  version: number;
}

/** A mistake the model can fix: its words go back to it as the tool's error. */
export class ArtifactError extends Error {}

export const createArtifact = async (
  root: string,
  title: string,
  body: string,
  options: { theme?: string; lang?: string; slug?: string } = {}
): Promise<ArtifactSaved> => {
  // A whole rewrite of a page (a new look, a big change) is its next version.
  if (options.slug) {
    const same = artifactSlug(options.slug);
    if (!(await exists(pagePath(root, same))))
      throw new ArtifactError(`There is no artifact named ${options.slug}.`);
    return save(root, same, artifactDocument(title, body, options));
  }
  const base = artifactSlug(title);
  let slug = base;
  for (let n = 2; await exists(pagePath(root, slug)); n += 1)
    slug = `${base}-${n}`;
  return save(root, slug, artifactDocument(title, body, options));
};

export const editArtifact = async (
  root: string,
  slug: string,
  edits: ReadonlyArray<{ old: string; new: string }>
): Promise<ArtifactSaved> => {
  const target = pagePath(root, artifactSlug(slug));
  if (!(await exists(target)))
    throw new ArtifactError(`There is no artifact named ${slug}.`);
  let html = await fs.readFile(target, "utf8");
  for (const edit of edits) {
    const found = html.split(edit.old).length - 1;
    if (found !== 1)
      throw new ArtifactError(
        `Each "old" must appear exactly once; this one appears ${found} times: ${edit.old.slice(0, 80)}`
      );
    html = html.replace(edit.old, () => edit.new);
  }
  return save(root, artifactSlug(slug), html);
};

/**
 * A page another tool changed (edit, a bash rewrite) is saved as its next
 * version, so it can be restored like one the artifact tool wrote. Null when
 * the file is not an artifact page.
 */
export const versionIfChanged = async (
  root: string,
  target: string
): Promise<{
  path: string;
  html: string;
  saved: ArtifactSaved | null;
} | null> => {
  const slug = path.basename(path.dirname(target));
  const real = (file: string) => fs.realpath(file).catch(() => null);
  const page = await real(pagePath(root, slug));
  if (page == null || page !== (await real(target))) return null;
  const html = await fs.readFile(page, "utf8");
  const last = await fs
    .readFile(
      path.join(
        versionsDir(root, slug),
        `v${await latestVersion(root, slug)}.html`
      ),
      "utf8"
    )
    .catch(() => null);
  const saved = last === html ? null : await save(root, slug, html);
  return { path: pagePath(root, slug), html, saved };
};

export const restoreArtifact = async (
  root: string,
  slug: string,
  version: number
): Promise<ArtifactSaved> => {
  const safe = artifactSlug(slug);
  const source = path.join(versionsDir(root, safe), `v${version}.html`);
  if (!(await exists(source)))
    throw new ArtifactError(`${slug} has no version ${version}.`);
  return save(root, safe, await fs.readFile(source, "utf8"));
};
