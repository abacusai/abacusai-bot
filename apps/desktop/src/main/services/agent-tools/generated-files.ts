/**
 * Where generated media lands.
 *
 * Media is returned to the model as a path, never base64: one image is a
 * megabyte that would evict the conversation from context. Files go under the
 * app's own directory, not the workspace, so no stray PNGs land in a repo.
 */
import fs from "fs";
import path from "path";

import { modelPath } from "@abacus-ai/agent/model-path";

import { abacusBotHome } from "../../paths";

const GENERATED_DIR = (): string => path.join(abacusBotHome(), "generated");

/**
 * Write bytes to a uniquely named file and return its absolute path. The
 * counter guards against two calls in the same millisecond.
 */
let counter = 0;

export const writeGenerated = (
  prefix: string,
  extension: string,
  data: Buffer
): string => {
  const dir = GENERATED_DIR();
  fs.mkdirSync(dir, { recursive: true });

  const file = path.join(
    dir,
    `${prefix}-${Date.now()}-${++counter}.${extension}`
  );
  fs.writeFileSync(file, data);

  return file;
};

/** Refused rather than buffered, so a hostile URL cannot OOM the main process. */
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * Reject URLs that don't resolve to a public https host. The URL comes from a
 * provider response, so a loopback, link-local or private target would make
 * this main-process fetch an SSRF primitive against the desktop's own network.
 */
export const assertPublicHttpsUrl = (raw: string): void => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("The provider returned an invalid asset URL.");
  }

  if (url.protocol !== "https:")
    throw new Error(
      "Refusing to download a generated asset over a non-https URL."
    );

  const host = url.hostname.toLowerCase();
  const isBareIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
  const isPrivate =
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".internal") ||
    /^(127\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(
      host
    ) ||
    host === "0.0.0.0";

  if (isBareIp || isPrivate)
    throw new Error(
      "Refusing to download a generated asset from a private or loopback host."
    );
};

/** Fetch an asset a provider returned by URL, so the result is a local file. */
export const downloadGenerated = async (
  prefix: string,
  extension: string,
  url: string
): Promise<string> => {
  assertPublicHttpsUrl(url);

  const response = await fetch(url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    redirect: "error",
  });

  if (!response.ok) {
    throw new Error(
      `Could not download the generated file: ${response.status} ${response.statusText}`
    );
  }

  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
    throw new Error("The provider returned an oversized generated asset.");
  }

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_DOWNLOAD_BYTES)
    throw new Error("The provider returned an oversized generated asset.");

  return writeGenerated(prefix, extension, bytes);
};

/** The media type a path's extension names; unknown is application/octet-stream. */
export const mediaTypeForPath = (value: string): string => {
  const ext = path.extname(value).slice(1).toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "gif") return "image/gif";
  if (ext === "webp") return "image/webp";
  if (ext === "mp4") return "video/mp4";
  if (ext === "mov") return "video/quicktime";
  if (ext === "webm") return "video/webm";
  return "application/octet-stream";
};

export type MediaFamily = "image" | "video" | "audio" | "pdf";

/** How many leading bytes `mediaFamily` reads. */
export const MEDIA_HEAD_BYTES = 64;

// ISO-BMFF (`ftyp`) carries photos, video and audio alike; the brands say which.
const IMAGE_BRANDS = new Set([
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "mif1",
  "msf1",
  "miaf",
  "avif",
  "avis",
  "crx ",
]);
const AUDIO_BRANDS = new Set(["M4A ", "M4B ", "M4P ", "F4A ", "F4B "]);
const VIDEO_BRANDS = new Set([
  "isom",
  "iso2",
  "iso3",
  "iso4",
  "iso5",
  "iso6",
  "iso8",
  "iso9",
  "mp41",
  "mp42",
  "avc1",
  "qt  ",
  "M4V ",
  "M4VH",
  "M4VP",
  "3gp4",
  "3gp5",
  "3gp6",
  "3gp7",
  "3g2a",
  "3g2b",
  "3g2c",
  "mmp4",
  "dash",
  "MSNV",
  "f4v ",
  "XAVC",
]);

const ftypFamily = (head: Buffer): MediaFamily | null => {
  const end = Math.min(head.readUInt32BE(0), head.length);
  const brands = [head.toString("latin1", 8, 12)];
  for (let at = 16; at + 4 <= end; at += 4)
    brands.push(head.toString("latin1", at, at + 4));
  if (brands.some((brand) => IMAGE_BRANDS.has(brand))) return "image";
  if (AUDIO_BRANDS.has(brands[0]!)) return "audio";
  if (brands.some((brand) => VIDEO_BRANDS.has(brand))) return "video";
  return null;
};

/** What the leading bytes are, or null when they match no known signature. */
const sniffFamily = (head: Buffer): MediaFamily | null => {
  const ascii = (from: number, to: number): string =>
    head.toString("latin1", from, to);
  const starts = (...bytes: number[]): boolean =>
    bytes.every((byte, index) => head[index] === byte);

  if (head.length < 4) return null;
  if (starts(0x89, 0x50, 0x4e, 0x47) || starts(0xff, 0xd8, 0xff))
    return "image";
  if (ascii(0, 4) === "GIF8" || ascii(0, 2) === "BM") return "image";
  if (ascii(0, 4) === "II*\0" || ascii(0, 4) === "MM\0*") return "image";
  if (starts(0x00, 0x00, 0x01, 0x00)) return "image";
  if (head.length >= 12 && ascii(4, 8) === "ftyp") return ftypFamily(head);
  if (ascii(0, 4) === "RIFF" && head.length >= 12) {
    const form = ascii(8, 12);
    if (form === "WEBP") return "image";
    if (form === "AVI ") return "video";
    if (form === "WAVE") return "audio";
    return null;
  }
  if (ascii(0, 4) === "FORM" && /^AIF[FC]$/.test(ascii(8, 12))) return "audio";
  if (ascii(0, 5) === "%PDF-") return "pdf";
  if (starts(0x1a, 0x45, 0xdf, 0xa3) || ascii(0, 3) === "FLV") return "video";
  if (starts(0x30, 0x26, 0xb2, 0x75) || starts(0x00, 0x00, 0x01, 0xba))
    return "video";
  if (ascii(0, 3) === "ID3" || ascii(0, 4) === "fLaC") return "audio";
  // An MPEG audio or ADTS frame; JPEG's FF D8 was matched above.
  if (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0) return "audio";
  return null;
};

/**
 * Whether a source is an image, video, audio or PDF: its bytes first, since a
 * name or a server's Content-Type can be wrong, then its media type. Null when
 * neither says, so an unrecognised format is never turned away.
 */
export const mediaFamily = (
  mediaType: string,
  head: Buffer
): MediaFamily | null => {
  const sniffed = sniffFamily(head);
  if (sniffed != null) return sniffed;
  const type = mediaType.toLowerCase();
  if (type.startsWith("image/")) return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";
  if (type === "application/pdf") return "pdf";
  return null;
};

/**
 * Read a local path or public https URL as base64 plus a media type, so the
 * model need not care which form a provider wants.
 */
export const readAsBase64 = async (
  source: string
): Promise<{ base64: string; mediaType: string }> => {
  if (/^https?:\/\//i.test(source)) {
    // `source` is a model argument: without the guard this is an SSRF primitive
    // that returns the bytes to the model.
    assertPublicHttpsUrl(source);
    const response = await fetch(source, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      redirect: "error",
    });

    if (!response.ok)
      throw new Error(
        `Could not fetch ${source}: ${response.status} ${response.statusText}`
      );

    const contentType = response.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim();

    return {
      base64: Buffer.from(await response.arrayBuffer()).toString("base64"),
      mediaType:
        contentType != null && contentType.length > 0
          ? contentType
          : mediaTypeForPath(source),
    };
  }

  if (!fs.existsSync(source))
    throw new Error(`No such file: ${modelPath(source)}`);

  return {
    base64: fs.readFileSync(source).toString("base64"),
    mediaType: mediaTypeForPath(source),
  };
};
