import fs from "node:fs/promises";
import path from "node:path";

import { namesSecretFile } from "@abacus-ai/agent/secret-files";
import { parse, type DefaultTreeAdapterMap } from "parse5";

/**
 * A web page shared live is one file, so the files it loads from beside it
 * (stylesheets, scripts, images, fonts, media) are folded into it: the link
 * then shows what the app showed. Only files inside the page's own folder are
 * read, never a key file; anything else is left as written.
 */

type Element = DefaultTreeAdapterMap["element"];
type Node = DefaultTreeAdapterMap["node"];
type Scrub = (text: string) => string;

interface Edit {
  start: number;
  end: number;
  text: string;
}

const MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  bmp: "image/bmp",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  mp4: "video/mp4",
  webm: "video/webm",
};

/** Attributes that point at a file to embed, by element. */
const EMBEDDED_ATTRIBUTES: Record<string, readonly string[]> = {
  img: ["src"],
  source: ["src"],
  video: ["src", "poster"],
  audio: ["src"],
  track: ["src"],
  input: ["src"],
  image: ["href", "xlink:href"],
};

const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
const CSS_IMPORT_RE = /@import\s+(['"])([^'"]+)\1\s*;/gi;

const isLocalReference = (ref: string): boolean => {
  const value = ref.trim();
  return (
    value !== "" &&
    !value.startsWith("#") &&
    !value.startsWith("//") &&
    !/^[a-z][a-z0-9+.-]*:/i.test(value)
  );
};

const escapeAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

const attributes = (element: Element, skip: string): string =>
  element.attrs
    .filter((attr) => attr.name !== skip)
    .map((attr) => ` ${attr.name}="${escapeAttribute(attr.value)}"`)
    .join("");

class PageBundler {
  private readonly root: string;
  private readonly scrub: Scrub;

  constructor(root: string, scrub: Scrub) {
    this.root = root;
    this.scrub = scrub;
  }

  /** The file a reference names, when it lies inside the page's folder and is not a key file. */
  private async resolve(ref: string, from: string): Promise<string | null> {
    const clean = decodeURI(ref.trim().split(/[?#]/)[0] ?? "");
    if (clean === "") return null;
    // A leading slash means the folder the page is served from.
    const lexical = clean.startsWith("/")
      ? path.join(this.root, clean)
      : path.resolve(from, clean);
    try {
      const real = await fs.realpath(lexical);
      const relative = path.relative(this.root, real);
      if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
      if (namesSecretFile(relative) || namesSecretFile(real)) return null;
      return (await fs.stat(real)).isFile() ? real : null;
    } catch {
      return null;
    }
  }

  private async readText(
    ref: string,
    from: string
  ): Promise<{ file: string; text: string } | null> {
    const file = await this.resolve(ref, from);
    if (file == null) return null;
    return { file, text: this.scrub(await fs.readFile(file, "utf8")) };
  }

  private async dataUri(ref: string, from: string): Promise<string | null> {
    const file = await this.resolve(ref, from);
    if (file == null) return null;
    const mime = MIME_TYPES[path.extname(file).slice(1).toLowerCase()];
    if (mime == null) return null;
    const bytes =
      mime === "image/svg+xml"
        ? Buffer.from(this.scrub(await fs.readFile(file, "utf8")), "utf8")
        : await fs.readFile(file);
    return `data:${mime};base64,${bytes.toString("base64")}`;
  }

  /** A stylesheet with its local url()s embedded and local @imports folded in. */
  private async inlineCss(
    css: string,
    from: string,
    depth = 0
  ): Promise<string> {
    let out = css;
    if (depth < 3) {
      const imports = [...out.matchAll(CSS_IMPORT_RE)];
      for (const match of imports.reverse()) {
        const ref = match[2] ?? "";
        if (!isLocalReference(ref)) continue;
        const sheet = await this.readText(ref, from);
        if (sheet == null) continue;
        const folded = await this.inlineCss(
          sheet.text,
          path.dirname(sheet.file),
          depth + 1
        );
        const at = match.index ?? 0;
        out = out.slice(0, at) + folded + out.slice(at + match[0].length);
      }
    }
    const urls = [...out.matchAll(CSS_URL_RE)];
    for (const match of urls.reverse()) {
      const ref = match[2] ?? "";
      if (!isLocalReference(ref)) continue;
      const uri = await this.dataUri(ref, from);
      if (uri == null) continue;
      const at = match.index ?? 0;
      out = `${out.slice(0, at)}url(${uri})${out.slice(at + match[0].length)}`;
    }
    return out;
  }

  private async elementEdits(element: Element, html: string): Promise<Edit[]> {
    const location = element.sourceCodeLocation;
    if (location == null) return [];
    const attr = new Map(element.attrs.map(({ name, value }) => [name, value]));
    const tag = element.tagName;
    const rel = (attr.get("rel") ?? "").toLowerCase().split(/\s+/);

    if (
      tag === "link" &&
      rel.includes("stylesheet") &&
      isLocalReference(attr.get("href") ?? "")
    ) {
      const sheet = await this.readText(attr.get("href") ?? "", this.root);
      if (sheet == null) return [];
      const css = await this.inlineCss(sheet.text, path.dirname(sheet.file));
      const media = attr.get("media");
      return [
        {
          start: location.startOffset,
          end: location.endOffset,
          text: `<style${media != null ? ` media="${escapeAttribute(media)}"` : ""}>${css.replace(/<\/style/gi, "<\\/style")}</style>`,
        },
      ];
    }

    if (tag === "script" && isLocalReference(attr.get("src") ?? "")) {
      const script = await this.readText(attr.get("src") ?? "", this.root);
      if (script == null) return [];
      return [
        {
          start: location.startOffset,
          end: location.endOffset,
          text: `<script${attributes(element, "src")}>${script.text.replace(/<\/script/gi, "<\\/script")}</script>`,
        },
      ];
    }

    const edits: Edit[] = [];
    const embedded = [...(EMBEDDED_ATTRIBUTES[tag] ?? [])];
    if (
      tag === "link" &&
      rel.some((value) => value === "icon" || value === "apple-touch-icon")
    )
      embedded.push("href");
    for (const name of embedded) {
      const ref = attr.get(name);
      const at = location.attrs?.[name];
      if (ref == null || at == null || !isLocalReference(ref)) continue;
      const uri = await this.dataUri(ref, this.root);
      if (uri != null)
        edits.push({
          start: at.startOffset,
          end: at.endOffset,
          text: `${name}="${uri}"`,
        });
    }
    const style = attr.get("style");
    const styleAt = location.attrs?.style;
    if (style != null && styleAt != null && CSS_URL_RE.test(style)) {
      CSS_URL_RE.lastIndex = 0;
      const css = await this.inlineCss(style, this.root);
      if (css !== style)
        edits.push({
          start: styleAt.startOffset,
          end: styleAt.endOffset,
          text: `style="${escapeAttribute(css)}"`,
        });
    }
    if (tag === "style") {
      const text = element.childNodes.find(
        (child) => child.nodeName === "#text"
      );
      const textAt = text?.sourceCodeLocation;
      if (text != null && textAt != null) {
        const original = html.slice(textAt.startOffset, textAt.endOffset);
        const css = await this.inlineCss(original, this.root);
        if (css !== original)
          edits.push({
            start: textAt.startOffset,
            end: textAt.endOffset,
            text: css.replace(/<\/style/gi, "<\\/style"),
          });
      }
    }
    return edits;
  }

  /**
   * The page with its files folded in. With a `shim`, from the same parse:
   * whether the page is interactive (a script, a form, an `on…` attribute)
   * and, for a real HTML page that is, the shim spliced in before its own
   * code, everything else byte for byte.
   */
  async bundle(
    html: string,
    shim?: string
  ): Promise<{ html: string; interactive: boolean }> {
    const doc = parse(html, { sourceCodeLocationInfo: true });
    const edits: Edit[] = [];
    let interactive = false;
    const walk = async (node: Node): Promise<void> => {
      if ("tagName" in node) {
        if (
          node.tagName === "script" ||
          node.tagName === "form" ||
          node.attrs.some((attr) => /^on/i.test(attr.name))
        )
          interactive = true;
        edits.push(...(await this.elementEdits(node, html)));
      }
      const children = "childNodes" in node ? node.childNodes : [];
      for (const child of children) await walk(child);
      if ("content" in node && node.content != null)
        await walk(node.content as unknown as Node);
    };
    await walk(doc as unknown as Node);
    const at = shim != null && interactive ? shimOffset(doc) : null;
    if (at != null) edits.push({ start: at, end: at, text: shim! });
    let out = html;
    // From the end; at one offset, the insert goes in last, so it lands first.
    for (const edit of edits.sort((a, b) => b.start - a.start || b.end - a.end))
      out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    return { html: out, interactive };
  }
}

/**
 * Where a shim goes so it runs before the page's own code and changes
 * nothing else: first inside the page's own <head>, else after its doctype,
 * else after its <html> tag, else after its <body> tag. Null for what is not an HTML page (plain text
 * or an SVG under an .html name), which is left exactly as it is.
 */
const shimOffset = (doc: DefaultTreeAdapterMap["document"]): number | null => {
  const html = doc.childNodes.find(
    (node): node is Element => "tagName" in node && node.tagName === "html"
  );
  const part = (tag: string): Element | undefined =>
    html?.childNodes.find(
      (node): node is Element => "tagName" in node && node.tagName === tag
    );
  const head = part("head")?.sourceCodeLocation?.startTag;
  const doctype = doc.childNodes.find(
    (node) => node.nodeName === "#documentType"
  )?.sourceCodeLocation;
  const htmlTag = html?.sourceCodeLocation?.startTag;
  const body = part("body")?.sourceCodeLocation?.startTag;
  // Always after the page's first bytes, so what it starts with (and how
  // the server reads it) does not change.
  return (
    head?.endOffset ??
    doctype?.endOffset ??
    htmlTag?.endOffset ??
    body?.endOffset ??
    null
  );
};

/**
 * Without allow-forms Chromium can block the default action before it emits
 * submit. Replace that action, even in viewers that would emit it, so the
 * page receives exactly one event and the browser never sends the form.
 * Listen after the page's controls have had a chance to cancel the action.
 */
const FORM_SHIM = String.raw`
var forms = HTMLFormElement.prototype;
var submitting = new WeakSet();
function submitButton(el) {
  return (el instanceof HTMLButtonElement && el.type === "submit") ||
    (el instanceof HTMLInputElement && (el.type === "submit" || el.type === "image"));
}
function localSubmit(form, button) {
  if (submitting.has(form)) return;
  submitting.add(form);
  try {
    if (!forms.hasAttribute.call(form, "novalidate") && !(button && button.formNoValidate) &&
        !forms.reportValidity.call(form)) return;
    forms.dispatchEvent.call(form, new SubmitEvent("submit", {
      bubbles: true, cancelable: true, submitter: button || null
    }));
  } finally {
    submitting.delete(form);
  }
}
forms.requestSubmit = function(button) {
  if (button != null) {
    if (!submitButton(button)) throw new TypeError("Expected a submit button");
    if (button.form !== this) throw new DOMException("Wrong form", "NotFoundError");
  }
  localSubmit(this, button);
};
forms.submit = function() { localSubmit(this, null); };
window.addEventListener("click", function(event) {
  if (event.defaultPrevented || !event.cancelable) return;
  var button = event.composedPath().find(submitButton);
  if (!button || !button.form || button.matches(":disabled")) return;
  event.preventDefault();
  localSubmit(button.form, button);
});
function textField(el) {
  return el instanceof HTMLInputElement &&
    /^(text|search|url|tel|email|password|date|month|week|time|datetime-local|number)$/.test(el.type);
}
window.addEventListener("keydown", function(event) {
  if (event.key !== "Enter" || event.isComposing || event.defaultPrevented || !event.cancelable) return;
  var field = event.composedPath()[0];
  if (!textField(field) || !field.form || field.matches(":disabled")) return;
  var form = field.form;
  event.preventDefault();
  // The default button is first in tree order, including form="..." controls.
  // A disabled default suppresses implicit submission. With no button, only a
  // single text field submits implicitly.
  var controls = field.getRootNode().querySelectorAll("button,input");
  var fields = 0;
  for (var el of controls) {
    if (el.form !== form) continue;
    if (submitButton(el)) {
      if (!el.matches(":disabled")) el.click();
      return;
    }
    if (textField(el)) fields++;
  }
  if (fields === 1) localSubmit(form, null);
});
`;

/**
 * Run first on a shared page: the link shows it in a sandboxed frame with
 * scripts but without same-origin, where browser storage throws. Storage that
 * throws is replaced by one in memory for the visit, shaped like the
 * browser's: the methods and `length` on its prototype, entries in one Map,
 * and named properties (`localStorage.todo = "milk"`) reading and writing the
 * same entries. As in the browser, any name can be stored (even "getItem" or
 * "length"); a name the prototype has never hides it and is not enumerated.
 */
const SANDBOX_SHIM = `<script>(function(){
var entries=new WeakMap();
function MemoryStorage(){}
MemoryStorage.prototype={
constructor:MemoryStorage,
getItem:function(k){var d=entries.get(this);k=String(k);return d.has(k)?d.get(k):null},
setItem:function(k,v){entries.get(this).set(String(k),String(v))},
removeItem:function(k){entries.get(this).delete(String(k))},
clear:function(){entries.get(this).clear()},
key:function(i){var k=Array.from(entries.get(this).keys())[i];return k===undefined?null:k},
get length(){return entries.get(this).size}
};
var proto=MemoryStorage.prototype;
var shown=function(d,p){return typeof p==="string"&&d.has(p)&&!(p in proto)};
["localStorage","sessionStorage"].forEach(function(name){
try{window[name].getItem("");return}catch(e){}
var d=new Map();
var target=Object.create(proto);
var store=new Proxy(target,{
get:function(t,p,r){if(typeof p!=="string")return Reflect.get(t,p,r);if(p in proto)return Reflect.get(proto,p,r);return d.has(p)?d.get(p):undefined},
set:function(t,p,v,r){if(typeof p!=="string")return Reflect.set(t,p,v,r);d.set(p,String(v));return true},
deleteProperty:function(t,p){if(typeof p!=="string")return Reflect.deleteProperty(t,p);if(shown(d,p))d.delete(p);return true},
has:function(t,p){return typeof p==="string"?p in proto||d.has(p):Reflect.has(t,p)},
ownKeys:function(t){return Array.from(d.keys()).filter(function(k){return !(k in proto)}).concat(Reflect.ownKeys(t).filter(function(k){return typeof k!=="string"}))},
getOwnPropertyDescriptor:function(t,p){if(typeof p!=="string")return Reflect.getOwnPropertyDescriptor(t,p);return shown(d,p)?{value:d.get(p),writable:true,enumerable:true,configurable:true}:undefined},
preventExtensions:function(){return false},
defineProperty:function(t,p,desc){if(typeof p!=="string")return Reflect.defineProperty(t,p,desc);if(!("value" in desc)||desc.configurable===false)return false;d.set(p,String(desc.value));return true}
});
entries.set(store,d);
try{Object.defineProperty(window,name,{value:store,configurable:true})}catch(e){}
});
${FORM_SHIM}
var self=document.currentScript;if(self&&self.parentNode)self.parentNode.removeChild(self);
})();</script>`;

/** The page with the files beside it folded in; `root` is the page's folder. */
export const bundlePage = (
  html: string,
  root: string,
  scrub: Scrub
): Promise<string> =>
  new PageBundler(root, scrub).bundle(html).then((page) => page.html);

/**
 * A page as its live link shows it: folded in like `bundlePage`, and for a
 * real HTML page with code, a form or a handler, with the storage and form shim run
 * first. `interactive` drives the dialog's note.
 */
export const bundleLivePage = (
  html: string,
  root: string,
  scrub: Scrub
): Promise<{ html: string; interactive: boolean }> =>
  new PageBundler(root, scrub).bundle(html, SANDBOX_SHIM);
