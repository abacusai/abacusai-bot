/**
 * The project zip for Abacus AI Agent on the web: a site's folder, without
 * what is never sent (dependencies, build caches, anything that may hold a
 * key), plus the conversation that built it. Made off the main thread's
 * critical path, with progress and a cancel.
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

import { isSecretFileName } from "@abacus-ai/agent/secret-files";
import { visibleUserText } from "@abacus-ai/agent/user-text";
import type { UIMessage } from "@abacus-ai/contract/contract";
import {
  SITE_ZIP_CONVERSATION,
  SITE_ZIP_LIMITS,
  type SitePack,
  type SitePackProgress,
} from "@abacus-ai/contract/site-deploy";

import { abacusBotHome, sessionDefaultWorkspace } from "../../paths";
import { hasKey, scrubKeys } from "../diagnostics/scrub";
import { buildZip, crc32, type ZipFile } from "../diagnostics/zip-write";

const deflateRaw = promisify(zlib.deflateRaw);

/** Folders never sent: dependencies, history, build and tool caches. */
const LEFT_OUT_DIRS = new Set([
  "node_modules",
  ".git",
  ".next",
  ".turbo",
  ".cache",
  ".vercel",
  ".venv",
  "venv",
  "__pycache__",
  ".abacusai-bot",
  ".parcel-cache",
  ".svelte-kit",
]);

/** Files never sent: OS litter. */
const LEFT_OUT_FILES = new Set([".DS_Store", "Thumbs.db"]);

/** Text files read whole for key shapes; larger ones are sent as they are. */
const KEY_SCAN_BYTES = 1024 * 1024;

/** Folders in home that hold a person's things rather than one project, as paths from home. */
const HOME_FOLDER =
  /^(?:onedrive[^/\\]*[/\\])?(?:desktop|documents|downloads|pictures|photos|movies|videos|music|public|favorites|contacts|links|searches|saved games|3d objects|onedrive[^/\\]*|dropbox|google drive|icloud drive)$/i;

/** Apps' own folders in home: nothing under them is a project. */
const HOME_APP_FOLDER = /^(?:library|appdata)(?:[/\\]|$)/i;

/** Temp folders beside os.tmpdir(), which is per-user on macOS and Windows. */
const SYSTEM_TEMP_DIRS = ["/tmp", "/var/tmp", "/dev/shm"];

export class SiteTooBigError extends Error {}

const within = (child: string, parent: string): boolean => {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

/** Where a path really is, so a link cannot stand in for a refused folder. */
const realDir = (dir: string): string => {
  try {
    return realpathSync.native(dir);
  } catch {
    return path.resolve(dir);
  }
};

/**
 * Not a site's own folder: the file system root, the home folder or above
 * it, home's standard folders, a temp folder, the app's own folder, or the
 * root of a workspace the app made for itself (the auto workspace, a bot's),
 * which holds other chats' files too. A file left in any of these has no
 * folder of its own.
 */
export const siteDirTooBroad = (
  siteDir: string,
  workspaceRoot: string | null,
  homeDir = os.homedir(),
  botHomeDir = abacusBotHome()
): boolean => {
  const dir = realDir(siteDir);
  const home = realDir(homeDir);
  const botHome = realDir(botHomeDir);
  if (dir === path.parse(dir).root) return true;
  if (within(home, dir) || within(botHome, dir)) return true;
  const fromHome = path.relative(home, dir);
  if (HOME_FOLDER.test(fromHome) || HOME_APP_FOLDER.test(fromHome)) return true;
  // Both spellings: macOS's /tmp is really /private/tmp, and a folder not made yet has no real path.
  const named = [os.tmpdir(), ...SYSTEM_TEMP_DIRS];
  const temps = [...named, ...named.map(realDir)];
  if (temps.some((temp) => within(temp, dir))) return true;
  if (!within(dir, home) && temps.some((temp) => within(dir, temp)))
    return true;
  if (dir === realDir(sessionDefaultWorkspace())) return true;
  if (workspaceRoot == null) return false;
  const workspace = realDir(workspaceRoot);
  return within(workspace, botHome) && workspace === dir;
};

/** The chat as a readable file: what was asked and answered, in order. */
export const conversationMarkdown = (
  title: string,
  messages: readonly UIMessage[]
): string => {
  const blocks = [`# ${title}`];
  for (const message of messages) {
    const text = message.parts
      .flatMap((part) => (part.type === "text" ? [part.content] : []))
      .join("\n\n");
    const words = message.role === "user" ? visibleUserText(text) : text.trim();
    if (words.length === 0) continue;
    blocks.push(
      `## ${message.role === "user" ? "User" : "Assistant"}\n\n${words}`
    );
  }
  return `${blocks.join("\n\n")}\n`;
};

/**
 * One reference in a page or its CSS, read as a path from the referring
 * file's folder: `local` (forward slashes, no `.` or `..` left), `skip` for
 * what is not a file of the site (a remote URL, data:, an in-page anchor, the
 * folder itself), or `outside` for what leaves the folder (`..` past it, an
 * absolute path, a drive letter, file:) and so cannot be sent alone.
 * Backslashes count as slashes: a browser on Windows reads them so.
 */
export type PageReference =
  | { kind: "local"; path: string }
  | { kind: "skip" }
  | { kind: "outside" };

export const pageReference = (reference: string, from = ""): PageReference => {
  let ref = reference.trim().replace(/\\/g, "/");
  if (ref === "" || ref.startsWith("#")) return { kind: "skip" };
  if (/^[a-z]:/i.test(ref)) return { kind: "outside" };
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(ref)?.[1];
  if (scheme != null)
    return scheme.toLowerCase() === "file"
      ? { kind: "outside" }
      : { kind: "skip" };
  if (ref.startsWith("//")) return { kind: "skip" };
  if (ref.startsWith("/")) return { kind: "outside" };
  ref = ref.replace(/[?#].*$/s, "");
  try {
    ref = decodeURIComponent(ref);
  } catch {
    return { kind: "outside" };
  }
  // Decoding can spell a slash, a drive or a NUL again.
  ref = ref.replace(/\\/g, "/");
  if (ref.includes("\0") || ref.startsWith("/") || /^[a-z]:/i.test(ref))
    return { kind: "outside" };
  const parts: string[] = [];
  for (const part of [...from.split("/"), ...ref.split("/")]) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return { kind: "outside" };
      parts.pop();
    } else parts.push(part);
  }
  if (parts.length === 0 || ref.endsWith("/")) return { kind: "skip" };
  return { kind: "local", path: parts.join("/") };
};

const ATTRIBUTE =
  /<[a-z][^\s/>]*((?:\s+[^\s=>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/?>/gi;
const NAMED = /([^\s=>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const URL_ATTRIBUTES = new Set(["src", "href", "xlink:href", "poster", "data"]);
const SRCSET_ATTRIBUTES = new Set(["srcset", "imagesrcset"]);

/** A numeric entity's character; one past Unicode reads as U+FFFD, as a browser reads it. */
const codePoint = (code: number): string =>
  Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : "\uFFFD";

const decodeEntities = (value: string): string =>
  value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      codePoint(Number.parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      codePoint(Number.parseInt(dec, 10))
    )
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** What a stylesheet uses: url(…) and @import, as written. */
export const cssReferences = (css: string): string[] => {
  const out: string[] = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of text.matchAll(
    /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi
  ))
    out.push(match[1] ?? match[2] ?? match[3] ?? "");
  for (const match of text.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi))
    out.push(match[1] ?? match[2] ?? "");
  // image-set() also takes bare strings.
  for (const set of text.matchAll(/image-set\(([^;{}]*)\)/gi))
    for (const match of (set[1] ?? "").matchAll(/"([^"]*)"|'([^']*)'/g))
      out.push(match[1] ?? match[2] ?? "");
  return out.filter((ref) => ref.trim().length > 0);
};

/** A srcset's URLs: a candidate's URL runs to whitespace, so a data: URL keeps its comma. */
export const srcsetUrls = (srcset: string): string[] => {
  const out: string[] = [];
  let at = 0;
  while (at < srcset.length) {
    while (at < srcset.length && /[\s,]/.test(srcset[at]!)) at += 1;
    const start = at;
    while (at < srcset.length && !/\s/.test(srcset[at]!)) at += 1;
    let url = srcset.slice(start, at);
    if (url.endsWith(",")) url = url.replace(/,+$/, "");
    else while (at < srcset.length && srcset[at] !== ",") at += 1; // descriptors
    if (url.length > 0) out.push(url);
  }
  return out;
};

/**
 * What a script may load, as written: quoted relative paths that end in a
 * file type a page loads (fetch("data.json"), import "./util.js", "img/a.png").
 * A guess, so a miss is left alone rather than refused.
 */
export const scriptReferences = (script: string): string[] =>
  [
    ...script.matchAll(
      /(["'`])((?:\.{1,2}\/)?[\w\-./]+\.(?:json|m?js|css|png|jpe?g|gif|svg|webp|avif|ico|mp3|mp4|webm|ogg|wav|woff2?|ttf|otf|csv|txt|xml|glb|gltf|html?))\1/gi
    ),
  ].map((match) => match[2] ?? "");

/**
 * The page without its comments, read as a browser reads them: "<!-->" and
 * "<!--->" close at once, and one left open runs to the end.
 */
const withoutComments = (html: string): string => {
  let out = "";
  let at = 0;
  for (;;) {
    const start = html.indexOf("<!--", at);
    if (start < 0) return out + html.slice(at);
    out += html.slice(at, start);
    const end = html.indexOf("-->", start + 2);
    if (end < 0) return out;
    at = end + 3;
  }
};

/**
 * What a page uses, as written: src, href, poster and data, every srcset
 * candidate, and url(…) and @import in its style blocks and style attributes.
 * `base` is true when the page sets <base>, which moves every reference.
 */
export const htmlReferences = (
  html: string
): {
  refs: string[];
  base: boolean;
  /** Hrefs of <link rel="stylesheet">: read as CSS whatever their extension. */
  stylesheets: string[];
  /** The page's own <script> blocks, for scriptReferences. */
  scripts: string[];
  /**
   * Refs that only lead somewhere (an <a> or <area> href, a <link> that is
   * not a stylesheet or preload: an icon, a canonical URL): the page shows
   * without them. Also in `refs`.
   */
  navigation: string[];
} => {
  const text = withoutComments(html);
  const refs: string[] = [];
  const stylesheets: string[] = [];
  const navigation: string[] = [];
  /** Refs the page shows with somewhere (an <img>, a <script>, a stylesheet). */
  const used = new Set<string>();
  let base = false;
  for (const tag of text.matchAll(ATTRIBUTE)) {
    if (/^<base[\s/>]/i.test(tag[0])) base = true;
    const start = refs.length;
    const values = new Map<string, string>();
    for (const attribute of (tag[1] ?? "").matchAll(NAMED)) {
      const key = (attribute[1] ?? "").toLowerCase();
      const raw = attribute[2] ?? attribute[3] ?? attribute[4];
      if (raw == null) continue;
      const value = decodeEntities(raw);
      values.set(key, value);
      if (URL_ATTRIBUTES.has(key)) refs.push(value);
      else if (SRCSET_ATTRIBUTES.has(key)) refs.push(...srcsetUrls(value));
      else if (key === "style") refs.push(...cssReferences(value));
    }
    const shown = (from: number) => {
      for (const ref of refs.slice(from)) used.add(ref);
    };
    const href = values.get("href");
    if (
      href != null &&
      (/^<(?:a|area)[\s/>]/i.test(tag[0]) ||
        (/^<link[\s/>]/i.test(tag[0]) &&
          !/(?:^|\s)(?:stylesheet|preload|modulepreload)(?:\s|$)/i.test(
            values.get("rel") ?? ""
          )))
    )
      navigation.push(href);
    else shown(start);
    if (
      /^<link[\s/>]/i.test(tag[0]) &&
      /(?:^|\s)stylesheet(?:\s|$)/i.test(values.get("rel") ?? "") &&
      values.has("href")
    )
      stylesheets.push(values.get("href")!);
  }
  for (const block of text.matchAll(/<style[^>]*>([\s\S]*?)<\/style\b[^>]*>/gi))
    refs.push(...cssReferences(block[1] ?? ""));
  const scripts = [
    ...text.matchAll(/<script[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi),
  ]
    .map((block) => block[1] ?? "")
    .filter((script) => script.trim().length > 0);
  return {
    refs: refs.filter((ref) => ref.trim().length > 0),
    base,
    stylesheets,
    scripts,
    // A link that also points at something the page shows ("<a href=x><img
    // src=x>") is that thing, not only a way somewhere.
    navigation: navigation.filter((ref) => !used.has(ref)),
  };
};

const LEFT_OUT_LOWER = new Set(
  [...LEFT_OUT_DIRS, ...LEFT_OUT_FILES].map((name) => name.toLowerCase())
);

/**
 * A name Windows would read as another: a trailing dot or space (dropped, so
 * ".env." opens ".env"), an 8.3 short name ("ENV~1"), a stream (":"), a
 * device (CON, NUL, COM1…).
 */
const WINDOWS_ALIAS =
  /[. ]$|~\d|[\\:]|^(?:con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])(?:\.|$)/i;

/**
 * Where `relative` (a `local` reference) is under `folder`, or null when it
 * may not be sent: a name that holds keys or is never sent (.git,
 * node_modules…), or a place inside another chat's folder (`others`). `p`
 * is the path flavour, so Windows' drive letters, backslashes and case are
 * read as Windows reads them.
 */
export const referencedPath = (
  folder: string,
  relative: string,
  others: readonly string[],
  p: typeof path.posix = path
): string | null => {
  const parts = relative.split("/");
  if (
    parts.some(
      (part) =>
        isSecretFileName(part) ||
        isSecretFileName(part.toLowerCase()) ||
        LEFT_OUT_LOWER.has(part.toLowerCase()) ||
        WINDOWS_ALIAS.test(part)
    )
  )
    return null;
  const file = p.join(folder, ...parts);
  const inside = (child: string, parent: string): boolean => {
    const between = p.relative(parent, child);
    return (
      between === "" || (!between.startsWith("..") && !p.isAbsolute(between))
    );
  };
  if (!inside(file, folder) || file === p.resolve(folder)) return null;
  if (
    others.some(
      (other) =>
        inside(other, folder) && !inside(folder, other) && inside(file, other)
    )
  )
    return null;
  return file;
};

const PAGE_FILE = /\.html?$/i;

/**
 * The page a preview link of a served folder opens: its path under `dir`,
 * index.html for a folder. Null for anything but an HTML page in `dir`.
 */
export const servedPage = (
  url: string,
  dir: string,
  p: typeof path.posix = path
): string | null => {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  if (pathname.endsWith("/")) pathname += "index.html";
  const reference = pageReference(`.${pathname}`);
  if (reference.kind !== "local" || !PAGE_FILE.test(reference.path))
    return null;
  return referencedPath(dir, reference.path, [], p);
};

/** File times are coarse on some disks (2 s on FAT). */
const CHANGED_SLACK_MS = 2000;

/** Tools whose `path` argument is a file the chat wrote. */
const WRITE_TOOLS = new Set(["write", "edit", "batch_edit", "artifact"]);

/**
 * The files a chat wrote with its file tools, read off its saved messages:
 * each tool call's `path` (or `file_path`), from `cwd` when relative. Files
 * written through a shell are not known.
 */
export const chatWrites = (
  messages: readonly UIMessage[],
  cwd: string,
  p: typeof path.posix = path
): string[] => [
  ...new Set(chatWriteCalls(messages, cwd, p).map((call) => call.file)),
];

/** Each write a chat's file tools made, in order: the file and the tool ("write", "edit"). */
export const chatWriteCalls = (
  messages: readonly UIMessage[],
  cwd: string,
  p: typeof path.posix = path
): { file: string; tool: string }[] => {
  type Part = {
    type: string;
    id?: string;
    name?: string;
    arguments?: string;
    state?: string;
    approval?: { approved?: boolean };
    toolCallId?: string;
    error?: string;
  };
  const parts = messages.flatMap((message) => message.parts as readonly Part[]);
  // A write that failed or was refused wrote nothing.
  const failed = new Set(
    parts.flatMap((part) =>
      part.type === "tool-result" &&
      part.error != null &&
      part.toolCallId != null
        ? [part.toolCallId]
        : []
    )
  );
  const out: { file: string; tool: string }[] = [];
  for (const part of parts) {
    if (part.type !== "tool-call" || !WRITE_TOOLS.has(part.name ?? ""))
      continue;
    if (
      part.state === "error" ||
      part.approval?.approved === false ||
      (part.id != null && failed.has(part.id))
    )
      continue;
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(part.arguments ?? "{}") as Record<string, unknown>;
    } catch {
      continue;
    }
    const file = args.path ?? args.file_path;
    if (typeof file === "string" && file.trim().length > 0)
      out.push({ file: p.resolve(cwd, file.trim()), tool: part.name! });
  }
  return out;
};

/** Why one page could not go alone, and the file, as the page spells it. */
export type PageProblem = NonNullable<
  Extract<SitePack, { state: "too-broad" }>["problem"]
>;

export interface PageWalk {
  walked: Walked;
  /** Files found through the page's references, and through the chat's own writes. */
  fromReferences: number;
  fromWrites: number;
}

/**
 * A site handed over as one page in a folder too broad to send whole: the
 * page and the local files it uses (its CSS read for theirs, its scripts for
 * what they load), each as the page spells it, then the files this chat
 * wrote (`writes`) beside the page or below it that the references missed.
 * A problem when the page uses a file that is missing, outside its folder,
 * another chat's (`others`), changed since the page was handed over, or not
 * to be sent (a key file, a link, a page this chat did not write).
 */
export const walkPage = async (
  page: string,
  others: readonly string[],
  writes: readonly string[],
  handedOverAt: number,
  signal: AbortSignal,
  progress: (files: number) => void,
  /**
   * False (a page kept as an app): only a file outside the folder stops it;
   * any other file in trouble is left out, and the other pages it links go
   * too, whoever wrote them, with what they use: the app is the whole site.
   */
  strict = true
): Promise<PageWalk | { problem: PageProblem }> => {
  const folder = realDir(path.dirname(page));
  const elsewhere = others.map(realDir);
  const own = path.basename(page);
  const out: Walked = { files: [], leftOut: new Set(), heldBack: [] };
  const seen = new Set<string>();
  // This chat's writes in the page's folder, as paths from it.
  const written = new Set(
    writes.flatMap((file) => {
      const relative = path.relative(folder, realDir(file));
      return relative === "" ||
        relative.startsWith("..") ||
        path.isAbsolute(relative)
        ? []
        : [relative.split(path.sep).join("/")];
    })
  );
  let total = 0;
  const add = async (
    relative: string,
    others: readonly string[],
    /** One of the chat's own files: over the limits, it is left out, not the whole zip. */
    optional = false,
    viaPage = false
  ): Promise<string | PageProblem["kind"]> => {
    if (referencedPath(folder, relative, []) == null) return "not-sent";
    const absolute = referencedPath(folder, relative, others);
    if (absolute == null) return "other-chat";
    const stat = await fs.lstat(absolute).catch(() => null);
    if (stat == null) return "missing";
    if (!stat.isFile()) return "not-sent";
    // Changed since the chat handed the page over: another chat (or anyone) wrote it since.
    if (stat.mtimeMs > handedOverAt + CHANGED_SLACK_MS) return "changed";
    // Where it really is: inside the folder, and not in another chat's through a linked folder.
    const real = realDir(absolute);
    if (!within(real, folder)) return "outside";
    if (
      others.some(
        (other) =>
          within(other, folder) && !within(folder, other) && within(real, other)
      )
    )
      return "other-chat";
    if (
      stat.size > SITE_ZIP_LIMITS.fileBytes ||
      total + stat.size > SITE_ZIP_LIMITS.totalBytes ||
      out.files.length >= SITE_ZIP_LIMITS.files
    ) {
      if (optional) return "not-sent";
      throw new SiteTooBigError();
    }
    total += stat.size;
    out.files.push({
      relative,
      absolute,
      size: stat.size,
      modified: stat.mtime,
      ...(viaPage && { viaPage }),
    });
    progress(out.files.length);
    return absolute;
  };
  const problem = (kind: PageProblem["kind"], file: string) => ({
    problem: { kind, file },
  });
  // The page is this chat's, even when another chat wrote the same name since.
  const pageFile = await add(own, []);
  if (!path.isAbsolute(pageFile))
    return problem(pageFile as PageProblem["kind"], own);
  seen.add(own);
  const html = await fs.readFile(pageFile, "utf8");
  const { refs, base, stylesheets, scripts, navigation } = htmlReferences(html);
  const leadsOnly = new Set(navigation);
  if (base && strict) return problem("not-sent", own);
  const css = new Set(
    stylesheets.flatMap((ref) => {
      const reference = pageReference(ref);
      return reference.kind === "local" ? [reference.path] : [];
    })
  );
  // `guess`: read out of a script, so a miss is left alone, never refused.
  /** `viaPage`: reached through another page, so left out over the limits (not strict). */
  const queue: {
    ref: string;
    from: string;
    guess: boolean;
    viaPage?: boolean;
  }[] = [
    ...refs.map((ref) => ({ ref, from: "", guess: false })),
    ...scripts
      .flatMap(scriptReferences)
      .map((ref) => ({ ref, from: "", guess: true })),
  ];
  const folderOf = (relative: string): string => {
    const dir = path.posix.dirname(relative);
    return dir === "." ? "" : dir;
  };
  // What the page itself needs before any guess, so a file both reach is
  // checked as the page's.
  const take = () => {
    const sure = queue.findIndex((item) => !item.guess);
    return queue.splice(sure === -1 ? 0 : sure, 1)[0];
  };
  for (let next = take(); next != null; next = take()) {
    signal.throwIfAborted();
    // Not strict, as an app serves the page: a link to a folder ("blog/")
    // opens its index.html, and the page's folder is the root, so
    // "/style.css" is the folder's own style.css (a zip keeps it as written).
    const raw = next.ref.trim();
    const asFolder =
      !strict && /^[^?#]*\/(?:[?#].*)?$/s.test(raw)
        ? raw.replace(/\/(?:[?#].*)?$/s, "/index.html")
        : next.ref;
    const rooted =
      !strict && /^\/(?!\/)/.test(asFolder.trim())
        ? asFolder.trim().replace(/^\/+/, "")
        : null;
    const reference =
      rooted != null
        ? pageReference(rooted, "")
        : pageReference(asFolder, next.from);
    if (reference.kind === "skip") continue;
    if (reference.kind === "outside") {
      // A link that only leads somewhere (home, another site, an icon) is
      // not part of the app: an app skips it; only what the page shows with
      // (a picture, a script, a stylesheet, a font) stops it.
      if (next.guess || (!strict && leadsOnly.has(next.ref))) continue;
      return problem("outside", next.ref.trim());
    }
    if (reference.path === own) continue;
    if (seen.has(reference.path)) continue;
    // For a zip, another page goes only when this chat wrote it.
    if (
      strict &&
      PAGE_FILE.test(reference.path) &&
      !written.has(reference.path)
    ) {
      if (next.guess) continue;
      return problem("not-sent", reference.path);
    }
    // Not strict: another page, and all it uses, comes as a part of the
    // site: left out over the limits, never the reason the page can't go.
    const viaPage =
      !strict && (next.viaPage === true || PAGE_FILE.test(reference.path));
    const file = await add(
      reference.path,
      elsewhere,
      next.guess || viaPage,
      viaPage
    );
    if (!path.isAbsolute(file)) {
      if (next.guess || (!strict && file !== "outside")) continue;
      return problem(file as PageProblem["kind"], reference.path);
    }
    seen.add(reference.path);
    // Another page that went: what it links to goes too, as a guess (a miss
    // there is left alone, as the chat's own files were before).
    if (PAGE_FILE.test(reference.path)) {
      const linked = htmlReferences(await fs.readFile(file, "utf8"));
      const from = folderOf(reference.path);
      for (const ref of [
        ...linked.refs,
        ...linked.scripts.flatMap(scriptReferences),
      ])
        queue.push({ ref, from, guess: true, viaPage });
    }
    if (/\.css$/i.test(reference.path) || css.has(reference.path))
      for (const ref of cssReferences(await fs.readFile(file, "utf8")))
        // A guessed sheet's own refs are guesses too: a miss there is left alone.
        queue.push({
          ref,
          from: folderOf(reference.path),
          guess: next.guess,
          viaPage,
        });
    if (/\.m?js$/i.test(reference.path))
      for (const ref of scriptReferences(await fs.readFile(file, "utf8")))
        // An import is the module's; a fetch is the page's: either may be meant.
        queue.push(
          { ref, from: folderOf(reference.path), guess: true, viaPage },
          { ref, from: "", guess: true, viaPage }
        );
  }
  const fromReferences = out.files.length;
  // What the references missed: this chat's own files beside the page or below it.
  // Not its other pages: one the site does not link to is another thing it made.
  for (const relative of [...written].sort()) {
    signal.throwIfAborted();
    if (seen.has(relative) || PAGE_FILE.test(relative)) continue;
    seen.add(relative);
    await add(relative, elsewhere, true);
  }
  return {
    walked: out,
    fromReferences,
    fromWrites: out.files.length - fromReferences,
  };
};

/** A name for one page's zip: its <title> in letters, digits and dashes, else its file's. */
const pageName = async (page: string): Promise<string> => {
  const html = await fs.readFile(page, "utf8").catch(() => "");
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const stem = path.basename(page).replace(PAGE_FILE, "");
  for (const candidate of [
    decodeEntities(title),
    /^index$/i.test(stem) ? "" : stem,
  ]) {
    const name = zipName(candidate.slice(0, 60)).replace(/^[.-]+|[.-]+$/g, "");
    if (/[A-Za-z0-9]/.test(name))
      return WINDOWS_ALIAS.test(name) ? `site-${name}` : name;
  }
  return "site";
};

interface Walked {
  files: {
    relative: string;
    absolute: string;
    size: number;
    modified: Date;
    /** Not strict: reached through another page (that page, or what it uses). */
    viaPage?: boolean;
  }[];
  leftOut: Set<string>;
  heldBack: string[];
}

const walk = async (
  root: string,
  signal: AbortSignal,
  progress: (files: number) => void
): Promise<Walked> => {
  const out: Walked = { files: [], leftOut: new Set(), heldBack: [] };
  let total = 0;
  const visit = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      signal.throwIfAborted();
      const absolute = path.join(dir, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join("/");
      // A link could point anywhere: never followed, never sent.
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (LEFT_OUT_DIRS.has(entry.name)) out.leftOut.add(entry.name);
        else if (isSecretFileName(entry.name))
          out.heldBack.push(`${relative}/`);
        else await visit(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
      if (LEFT_OUT_FILES.has(entry.name)) continue;
      if (isSecretFileName(entry.name)) {
        out.heldBack.push(relative);
        continue;
      }
      const stat = await fs.stat(absolute);
      total += stat.size;
      if (
        stat.size > SITE_ZIP_LIMITS.fileBytes ||
        total > SITE_ZIP_LIMITS.totalBytes ||
        out.files.length >= SITE_ZIP_LIMITS.files
      )
        throw new SiteTooBigError();
      out.files.push({
        relative,
        absolute,
        size: stat.size,
        modified: stat.mtime,
      });
      progress(out.files.length);
    }
  };
  await visit(root);
  return out;
};

/** A real key in a small text file: the file is held back whole, never edited. */
const holdsKey = (content: Buffer): boolean =>
  content.length <= KEY_SCAN_BYTES &&
  !content.includes(0) &&
  hasKey(content.toString("utf8"));

/** Letters with no accent to drop, as their plain Latin form. */
const LATIN: Record<string, string> = {
  ı: "i",
  ł: "l",
  Ł: "L",
  ø: "o",
  Ø: "O",
  đ: "d",
  Đ: "D",
  ß: "ss",
  æ: "ae",
  Æ: "AE",
  œ: "oe",
  Œ: "OE",
};

/** A file name from the folder's: letters, digits and dashes ("Kırtasiye Ñu" → "Kirtasiye-Nu"). */
const zipName = (name: string): string =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[ıłŁøØđĐßæÆœŒ]/g, (letter) => LATIN[letter] ?? letter)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "site";

export interface PackSiteOptions {
  siteDir: string;
  /**
   * Set when `siteDir` is too broad to send whole: the one page to send
   * instead, with the files it uses. `others` are other chats' folders,
   * never sent from; a file changed after `handedOverAt` (the mark's time)
   * is no longer what the chat handed over.
   */
  page?: {
    file: string;
    others: readonly string[];
    handedOverAt: number;
    /** The chat's folder, for the relative paths its file tools wrote. */
    cwd: string;
  };
  /** The chat that built it, written into the zip. */
  messages: readonly UIMessage[];
  /** Where the zip is written. */
  outDir: string;
  signal: AbortSignal;
  onProgress: (progress: SitePackProgress) => void;
}

/** Packs `siteDir`; never throws for an expected outcome, only says which it was. */
export const packSite = async (options: PackSiteOptions): Promise<SitePack> => {
  const root = path.resolve(options.siteDir);
  const { signal, page } = options;
  let name = path.basename(root);
  try {
    const stat = await fs.stat(root).catch(() => null);
    if (stat?.isDirectory() !== true) return { state: "none" };
    let bytes = 0;
    const progress = (files: number) => options.onProgress({ files, bytes });
    let walked: Walked;
    if (page == null) walked = await walk(root, signal, progress);
    else {
      const file = path.resolve(page.file);
      if (realDir(path.dirname(file)) !== realDir(root))
        return { state: "too-broad" };
      const alone = await walkPage(
        file,
        page.others,
        chatWrites(options.messages, page.cwd),
        page.handedOverAt,
        signal,
        progress
      );
      if ("problem" in alone)
        return { state: "too-broad", problem: alone.problem };
      walked = alone.walked;
      console.log(
        `[site-pack] one page: ${alone.fromReferences} files from its references, ${alone.fromWrites} from the chat's own writes`
      );
      name = await pageName(file);
    }
    const entries: ZipFile[] = [];
    let zipped = 0;
    for (const file of walked.files) {
      signal.throwIfAborted();
      const content = await fs.readFile(file.absolute);
      if (holdsKey(content)) {
        walked.heldBack.push(file.relative);
        continue;
      }
      const data = await deflateRaw(content);
      zipped += data.length;
      if (zipped > SITE_ZIP_LIMITS.zipBytes) throw new SiteTooBigError();
      entries.push({
        name: `${name}/${file.relative}`,
        content,
        modified: file.modified,
        deflated: { data, crc: crc32(content) },
      });
      bytes += content.length;
      options.onProgress({ files: entries.length, bytes });
    }
    if (entries.length === 0) return { state: "none" };
    const conversation = Buffer.from(
      scrubKeys(conversationMarkdown(name, options.messages))
    );
    entries.push({ name: SITE_ZIP_CONVERSATION, content: conversation });
    signal.throwIfAborted();
    const zip = buildZip(entries);
    if (zip.length > SITE_ZIP_LIMITS.zipBytes)
      return { state: "too-big", name };
    await fs.mkdir(options.outDir, { recursive: true });
    const file = zipName(name);
    const target = path.join(
      options.outDir,
      `${WINDOWS_ALIAS.test(file) ? `site-${file}` : file}.zip`
    );
    await fs.writeFile(target, zip);
    return {
      state: "ready",
      path: target,
      name,
      files: entries.length - 1,
      bytes: zip.length,
      leftOut: [...walked.leftOut].sort(),
      heldBack: walked.heldBack.sort(),
    };
  } catch (error) {
    if (error instanceof SiteTooBigError) return { state: "too-big", name };
    if (signal.aborted) return { state: "cancelled" };
    console.warn(
      `[site-pack] could not pack the site: ${(error as Error).message}`
    );
    return { state: "failed" };
  }
};

/** Where project zips are written; a drag or a reveal may only name a file in here. */
export const siteExportsDir = (): string =>
  path.join(abacusBotHome(), "exports");

/** One chat's zips: two chats' sites can share a folder name, never a zip. */
export const siteExportDir = (sessionId: string): string =>
  path.join(
    siteExportsDir(),
    createHash("sha256").update(sessionId).digest("hex").slice(0, 16)
  );

export const isSiteExport = (file: string): boolean =>
  within(path.resolve(file), siteExportsDir()) &&
  path.resolve(file) !== siteExportsDir();

/** One pack at a time per id, readable while it runs and cancellable. */
export class SitePacker {
  private readonly running = new Map<
    string,
    { controller: AbortController; progress: SitePackProgress }
  >();

  async pack(
    packId: string,
    options: Omit<PackSiteOptions, "signal" | "onProgress">
  ): Promise<SitePack> {
    this.cancel(packId);
    const job = {
      controller: new AbortController(),
      progress: { files: 0, bytes: 0 },
    };
    this.running.set(packId, job);
    try {
      return await packSite({
        ...options,
        signal: job.controller.signal,
        onProgress: (progress) => {
          job.progress = progress;
        },
      });
    } finally {
      if (this.running.get(packId) === job) this.running.delete(packId);
    }
  }

  progress(packId: string): SitePackProgress | null {
    return this.running.get(packId)?.progress ?? null;
  }

  cancel(packId: string): void {
    this.running.get(packId)?.controller.abort();
  }
}
