import crypto from "crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { namesSecretFile } from "@abacus-ai/agent/secret-files";
import {
  isLivePage,
  isShareableFile,
  SHARE_MAX_BYTES,
  SHARE_REFUSALS,
  SHARE_TEXT_EXTENSIONS,
  shareExtension,
  type ArtifactAccess,
  type ArtifactPublished,
  type LivePage,
  type PagePreview,
  type ShareCreated,
  type SharedLink,
  type SharePreview,
  type ShareRefusal,
} from "@abacus-ai/contract/share";

import { hasKey, scrubKeys } from "../diagnostics/scrub";
import { abacusApiCall } from "./abacus-connector-service";
import { bundlePage, forgetsInput, withSandboxShim } from "./share-bundle";
import { keyIn, scrubPageText } from "./share-keys";

/**
 * Public links to files the bot made. The platform renders and hosts them;
 * here a file is checked and cleaned before it leaves the machine. The
 * platform repeats the cleaning: this copy keeps secrets from being sent at
 * all, that one keeps them off a public page whatever a client sends.
 */

const UPLOAD_TIMEOUT_MS = 60_000;
const SOURCE_KEY_CHARS = 32;

interface ShareFile {
  fileName: string;
  contentBase64: string;
  sourceKey: string;
}

type Refused = { ok: false; code: ShareRefusal; where?: string };

type ReadFile = { ok: true; file: ShareFile } | Refused;

/** One key per file, from its real path: the same file finds its link again. */
const sourceKeyOf = (realPath: string): string =>
  crypto
    .createHash("sha256")
    .update(realPath)
    .digest("hex")
    .slice(0, SOURCE_KEY_CHARS);

const refusal = (value: unknown): ShareRefusal =>
  SHARE_REFUSALS.find((code) => code === value) ?? "FAILED";

/** Home folders in a text, down to the file's own name. */
const withoutHome = (text: string): string =>
  text.replace(
    /(?:file:\/+)?(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]+Users[\\/]+)[^\s"'<>`)\]]+/g,
    (found) => found.split(/[\\/]/).filter(Boolean).pop() ?? ""
  );

/** A key found in a file a page carries: the share stops there, and says where. */
export class KeyInPage extends Error {
  constructor(readonly where: string) {
    super(`a key in ${where}`);
  }
}

const isMarkup = (file: string): boolean =>
  [".html", ".htm", ".svg"].includes(path.extname(file).toLowerCase());

/**
 * One file a live page carries, as it goes out: a page's words between tags
 * by the logs' rule, its code (scripts, styles, data) as written, home
 * folders shortened; then read for keys, before it is folded in or encoded.
 */
export const scrubForShare = (text: string, file: string): string => {
  const out = withoutHome(isMarkup(file) ? scrubPageText(text) : text);
  const line = keyIn(out, isMarkup(file) ? "markup" : "code");
  if (line != null) throw new KeyInPage(`${path.basename(file)}, line ${line}`);
  return out;
};

const readShareFile = async (
  filePath: string,
  maxBytes = SHARE_MAX_BYTES
): Promise<ReadFile> => {
  if (!isShareableFile(filePath)) return { ok: false, code: "UNSUPPORTED" };
  try {
    // The real path too: a link must not rename a key file into a report.
    const real = await fs.realpath(filePath);
    if (!isShareableFile(real)) return { ok: false, code: "UNSUPPORTED" };
    if (namesSecretFile(filePath) || namesSecretFile(real))
      return { ok: false, code: "SENSITIVE" };
    const stat = await fs.stat(real);
    if (!stat.isFile()) return { ok: false, code: "UNSUPPORTED" };
    if (stat.size > maxBytes) return { ok: false, code: "TOO_LARGE" };
    const bytes = await fs.readFile(real);
    // A live page is read as code; any other text file as before.
    const raw = SHARE_TEXT_EXTENSIONS.includes(shareExtension(real))
      ? bytes.toString("utf8")
      : null;
    let text: string | null = null;
    if (raw != null && isLivePage(real)) {
      try {
        text = scrubForShare(raw, real);
      } catch (error) {
        if (error instanceof KeyInPage)
          return { ok: false, code: "SENSITIVE", where: error.where };
        throw error;
      }
    } else if (raw != null) {
      text = withoutHome(scrubKeys(raw));
      // A key the scrub could not take out keeps the file private.
      if (hasKey(text)) return { ok: false, code: "SENSITIVE" };
    }
    const content = text == null ? bytes : Buffer.from(text, "utf8");
    return {
      ok: true,
      file: {
        fileName: path.basename(filePath),
        contentBase64: content.toString("base64"),
        sourceKey: sourceKeyOf(real),
      },
    };
  } catch {
    return { ok: false, code: "FAILED" };
  }
};

const asLink = (value: unknown): SharedLink | null => {
  if (value == null || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.shareId !== "string" || typeof row.url !== "string")
    return null;
  return {
    shareId: row.shareId,
    url: row.url,
    title: typeof row.title === "string" ? row.title : "",
    sourceKey: typeof row.sourceKey === "string" ? row.sourceKey : "",
    createdAt: typeof row.createdAt === "string" ? row.createdAt : "",
  };
};

export const listShares = async (): Promise<SharedLink[] | null> => {
  const response = await abacusApiCall("_listAbacusaibotShares", "POST", {});
  if (!response.ok || response.result == null) return null;
  const rows = (response.result as { shares?: unknown }).shares;
  if (!Array.isArray(rows)) return null;
  return rows.flatMap((row) => asLink(row) ?? []);
};

const sendFile = async (
  file: ShareFile,
  lang: string,
  preview: boolean
): Promise<
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; code: ShareRefusal }
> => {
  const response = await abacusApiCall(
    "_createAbacusaibotShare",
    "POST",
    { ...file, lang, preview },
    UPLOAD_TIMEOUT_MS
  );
  if (!response.ok || response.result == null)
    return { ok: false, code: "FAILED" };
  const result = response.result as Record<string, unknown>;
  if (result.refused != null)
    return { ok: false, code: refusal(result.refused) };
  return { ok: true, result };
};

export const previewShare = async (
  filePath: string,
  lang: string
): Promise<SharePreview> => {
  const read = await readShareFile(filePath);
  if (read.ok === false) return read;
  const [sent, links] = await Promise.all([
    sendFile(read.file, lang, true),
    listShares(),
  ]);
  if (sent.ok === false) return sent;
  if (typeof sent.result.document !== "string")
    return { ok: false, code: "FAILED" };
  return {
    ok: true,
    title: typeof sent.result.title === "string" ? sent.result.title : "",
    document: sent.result.document,
    existing:
      links?.find((link) => link.sourceKey === read.file.sourceKey) ?? null,
  };
};

export const createShare = async (
  filePath: string,
  lang: string
): Promise<ShareCreated> => {
  const read = await readShareFile(filePath);
  if (read.ok === false) return read;
  const sent = await sendFile(read.file, lang, false);
  if (sent.ok === false) return sent;
  const link = asLink(sent.result.share);
  return link == null ? { ok: false, code: "FAILED" } : { ok: true, link };
};

export const removeShare = async (
  shareId: string
): Promise<{ ok: boolean }> => {
  const response = await abacusApiCall("_deleteAbacusaibotShare", "POST", {
    shareId,
  });
  return { ok: response.ok };
};

/** The page's own name, for the share page's tab. */
const pageTitle = (html: string): string =>
  /<title>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || "Artifact";

/**
 * A page as one file, with the files it loads from its folder folded in,
 * each scrubbed, then checked whole as it will leave the computer. The one
 * path for a link and for an installed app's "Send a copy".
 */
export const packPage = async (
  filePath: string,
  maxBytes = SHARE_MAX_BYTES
): Promise<{ ok: true; html: string; sourceKey: string } | Refused> => {
  if (!isLivePage(filePath)) return { ok: false, code: "UNSUPPORTED" };
  const read = await readShareFile(filePath, maxBytes);
  if (read.ok === false) return read;
  let html: string;
  try {
    html = await bundlePage(
      Buffer.from(read.file.contentBase64, "base64").toString("utf8"),
      path.dirname(await fs.realpath(filePath)),
      scrubForShare
    );
  } catch (error) {
    return error instanceof KeyInPage
      ? { ok: false, code: "SENSITIVE", where: error.where }
      : { ok: false, code: "FAILED" };
  }
  // The whole page as it will leave, its parts folded in.
  const line = keyIn(html, "markup");
  if (line != null)
    return {
      ok: false,
      code: "SENSITIVE",
      where: `${path.basename(filePath)}, line ${line}`,
    };
  return { ok: true, html, sourceKey: read.file.sourceKey };
};

/** What the link will show: the packed page with the viewer's shim. */
const bundledPage = async (
  filePath: string
): Promise<
  { ok: true; content: string; forgets: boolean; sourceKey: string } | Refused
> => {
  const page = await packPage(filePath);
  if (page.ok === false) return page;
  const content = withSandboxShim(page.html);
  if (Buffer.byteLength(content, "utf8") > SHARE_MAX_BYTES)
    return { ok: false, code: "TOO_LARGE" };
  return {
    ok: true,
    content,
    forgets: forgetsInput(page.html),
    sourceKey: page.sourceKey,
  };
};

export const previewPage = async (filePath: string): Promise<PagePreview> => {
  const page = await bundledPage(filePath);
  return page.ok === false
    ? page
    : { ok: true, document: page.content, forgets: page.forgets };
};

export const publishArtifact = async (
  filePath: string,
  access: ArtifactAccess
): Promise<ArtifactPublished> => {
  const page = await bundledPage(filePath);
  if (page.ok === false) return page;
  const { content } = page;
  const response = await abacusApiCall(
    "_publishAbacusaibotArtifact",
    "POST",
    {
      identifier: page.sourceKey,
      title: pageTitle(content),
      content,
      access,
    },
    UPLOAD_TIMEOUT_MS
  );
  if (!response.ok || response.result == null)
    return { ok: false, code: "FAILED" };
  const result = response.result as Record<string, unknown>;
  if (result.refused != null)
    return { ok: false, code: refusal(result.refused) };
  if (typeof result.shareUrl !== "string") return { ok: false, code: "FAILED" };
  return {
    ok: true,
    url: result.shareUrl,
    access,
    updated: result.updated === true,
    identifier: page.sourceKey,
  };
};

export const unpublishArtifact = async (
  identifier: string
): Promise<{ ok: boolean }> => {
  const response = await abacusApiCall(
    "_unpublishAbacusaibotArtifact",
    "POST",
    { identifier }
  );
  return { ok: response.ok };
};

const asPage = (value: unknown): LivePage | null => {
  if (value == null || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (typeof row.identifier !== "string" || typeof row.shareUrl !== "string")
    return null;
  return {
    identifier: row.identifier,
    url: row.shareUrl,
    title: typeof row.title === "string" ? row.title : "",
    access: row.access === "public" ? "public" : "private",
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : "",
  };
};

export const listPages = async (): Promise<LivePage[] | null> => {
  const response = await abacusApiCall("_listAbacusaibotArtifacts", "POST", {});
  if (!response.ok || response.result == null) return null;
  const rows = (response.result as { artifacts?: unknown }).artifacts;
  if (!Array.isArray(rows)) return null;
  return rows.flatMap((row) => asPage(row) ?? []);
};

export const pageFor = async (filePath: string): Promise<LivePage | null> => {
  let identifier: string;
  try {
    identifier = sourceKeyOf(await fs.realpath(filePath));
  } catch {
    return null;
  }
  return (
    (await listPages())?.find((page) => page.identifier === identifier) ?? null
  );
};
