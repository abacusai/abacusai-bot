/**
 * The SSRF guard on generated-asset downloads, and what a file's bytes say it
 * is (images, which vision_analyze takes, against video, audio and PDF).
 *
 * The URL comes back in a provider response, so it is attacker-influenceable,
 * and this fetch runs in the main process. A permissive check turns it into a
 * probe against the desktop's own network: localhost services, the LAN, and
 * 169.254.169.254 for cloud instance credentials.
 *
 * The guard is correct because `new URL()` normalises before it is consulted:
 * 2130706433, 0177.0.0.1, 0x7f.0.0.1 and 127.1 all become 127.0.0.1. That is
 * the property worth pinning. It is invisible in the source, and anyone
 * replacing the parser with hand-rolled string work would silently reopen every
 * one of these.
 */
import { describe, expect, it } from "vitest";

import {
  assertPublicHttpsUrl,
  mediaFamily,
  mediaTypeForPath,
} from "./generated-files";

const rejects = (url: string): boolean => {
  try {
    assertPublicHttpsUrl(url);

    return false;
  } catch {
    return true;
  }
};

describe("what it allows", () => {
  it("allows an ordinary public https CDN url", () => {
    expect(rejects("https://cdn.example.com/asset.png")).toBe(false);
    expect(rejects("https://files.provider.co.uk/a/b/c.mp4?sig=abc")).toBe(
      false
    );
  });
});

describe("what it refuses outright", () => {
  it("refuses anything that is not https", () => {
    // Downgrading to http would make the fetch interceptable as well as
    // pointing it anywhere.
    expect(rejects("http://cdn.example.com/a.png")).toBe(true);
    expect(rejects("file:///etc/passwd")).toBe(true);
    expect(rejects("ftp://cdn.example.com/a")).toBe(true);
  });

  it("refuses a url it cannot parse", () => {
    expect(rejects("not a url")).toBe(true);
    expect(rejects("")).toBe(true);
  });

  it("refuses loopback and private hosts by name", () => {
    for (const url of [
      "https://localhost/a",
      "https://api.localhost/a",
      "https://svc.internal/a",
    ]) {
      expect(rejects(url), url).toBe(true);
    }
  });

  it("refuses the private ranges and the metadata address", () => {
    for (const url of [
      "https://127.0.0.1/a",
      "https://10.0.0.5/a",
      "https://192.168.1.1/a",
      "https://172.16.0.1/a",
      "https://172.31.255.255/a",
      "https://169.254.169.254/latest/meta-data", // cloud instance credentials
      "https://0.0.0.0/a",
    ]) {
      expect(rejects(url), url).toBe(true);
    }
  });

  it("refuses bare IPs and IPv6, public ones included", () => {
    // Every provider CDN is a hostname, so refusing all literals costs nothing
    // and removes a whole class of argument about which ranges are private.
    expect(rejects("https://8.8.8.8/a")).toBe(true);
    expect(rejects("https://[::1]/a")).toBe(true);
    expect(rejects("https://[fd00::1]/a")).toBe(true);
  });
});

describe("loopback wearing a different encoding", () => {
  it("refuses every alternate spelling of 127.0.0.1", () => {
    // These are the classic SSRF filter bypasses. They are caught because
    // `new URL()` normalises the host before the guard reads it, not because
    // the guard enumerates them. Replace the parser and these all come back.
    for (const url of [
      "https://2130706433/a", // decimal
      "https://0177.0.0.1/a", // octal
      "https://0x7f.0.0.1/a", // hex
      "https://127.1/a", // short form
    ]) {
      expect(rejects(url), url).toBe(true);
    }
  });

  it("is case-insensitive about the host", () => {
    expect(rejects("https://LOCALHOST/a")).toBe(true);
    expect(rejects("https://API.LocalHost/a")).toBe(true);
  });
});

const bytes = (...parts: Array<string | number[]>): Buffer =>
  Buffer.concat(
    parts.map((part) =>
      typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part)
    )
  );

/** An ISO-BMFF `ftyp` box with these brands, then the start of the next box. */
const ftyp = (major: string, ...compatible: string[]): Buffer =>
  bytes(
    [0, 0, 0, 16 + compatible.length * 4],
    "ftyp",
    major,
    [0, 0, 0, 0],
    compatible.join(""),
    [0, 0, 0, 8],
    "free"
  );

const OCTET = "application/octet-stream";

describe("mediaFamily", () => {
  it.each([
    ["png", bytes([0x89], "PNG\r\n\x1a\n")],
    ["jpeg", bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10], "JFIF")],
    ["gif", bytes("GIF89a", [1, 0, 1, 0])],
    ["webp", bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ")],
    ["heic", ftyp("heic", "mif1", "heic")],
    ["avif", ftyp("avif", "avif", "mif1", "miaf")],
    ["heic sequence naming only mp42", ftyp("msf1", "mp42")],
    ["canon cr3", ftyp("crx ", "crx ", "isom")],
    ["bmp", bytes("BM", [0x36, 0, 0, 0])],
    ["tiff", bytes("II*\0", [8, 0, 0, 0])],
  ])("reads %s as an image, whatever its name says", (_name, head) => {
    expect(mediaFamily("video/mp4", head)).toBe("image");
    expect(mediaFamily(OCTET, head)).toBe("image");
  });

  it.each([
    ["mp4", ftyp("isom", "isom", "iso2", "avc1", "mp41")],
    ["mov", ftyp("qt  ", "qt  ")],
    ["3gp", ftyp("3gp5", "3gp5", "isom")],
    ["webm or mkv", bytes([0x1a, 0x45, 0xdf, 0xa3, 0x9f])],
    ["avi", bytes("RIFF", [0, 0, 0, 0], "AVI LIST")],
  ])("reads %s as video, even named .png", (_name, head) => {
    expect(mediaFamily("image/png", head)).toBe("video");
  });

  it.each([
    ["m4a", ftyp("M4A ", "M4A ", "mp42", "isom")],
    ["mp3 with a tag", bytes("ID3", [4, 0, 0])],
    ["bare mp3 frame", bytes([0xff, 0xfb, 0x90, 0x64])],
    ["wav", bytes("RIFF", [0, 0, 0, 0], "WAVEfmt ")],
    ["flac", bytes("fLaC", [0, 0, 0, 0x22])],
  ])("reads %s as audio", (_name, head) => {
    expect(mediaFamily(OCTET, head)).toBe("audio");
  });

  it("reads a PDF", () => {
    expect(mediaFamily(OCTET, bytes("%PDF-1.7\n"))).toBe("pdf");
  });

  it("falls back to the media type when the bytes match nothing it knows", () => {
    const unknown = bytes("<svg xmlns=");
    expect(mediaFamily("video/mp4", unknown)).toBe("video");
    expect(mediaFamily("audio/mpeg", unknown)).toBe("audio");
    expect(mediaFamily("application/pdf", unknown)).toBe("pdf");
    expect(mediaFamily("image/svg+xml", unknown)).toBe("image");
    expect(mediaFamily(OCTET, unknown)).toBeNull();
    expect(mediaFamily(OCTET, Buffer.alloc(0))).toBeNull();
    expect(mediaFamily(OCTET, ftyp("zzzz", "zzzz"))).toBeNull();
  });
});

describe("mediaTypeForPath", () => {
  it("maps the extensions it knows, any case, and nothing else", () => {
    expect(mediaTypeForPath("/a/B.JPG")).toBe("image/jpeg");
    expect(mediaTypeForPath("a.png")).toBe("image/png");
    expect(mediaTypeForPath("a.webp")).toBe("image/webp");
    expect(mediaTypeForPath("teaser.mp4")).toBe("video/mp4");
    expect(mediaTypeForPath("a.heic")).toBe(OCTET);
  });
});
