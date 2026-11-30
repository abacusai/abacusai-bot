/**
 * An installed app's icon: its initials ("Exam Timer": ET; "Dice": DI), or a
 * name in another script (म, ب, Ж) its first letter, on a colour taken from
 * its name, as a PNG (Linux, macOS) and a PNG-in-ICO (Windows). Drawn in a
 * hidden page with the fonts the app ships (others: the system's); when no
 * font has it or the page fails, a plain circle.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { BrowserWindow, nativeImage } from "electron";

import { resourcePath } from "../../resources";

// Dark enough for white letters, and told apart at a glance.
const COLOURS: Array<[number, number, number]> = [
  [74, 63, 209],
  [31, 107, 58],
  [179, 38, 30],
  [138, 90, 0],
  [0, 110, 140],
  [120, 40, 160],
  [194, 65, 12],
  [15, 118, 110],
  [190, 24, 93],
  [71, 85, 105],
  [77, 124, 15],
  [29, 78, 216],
];

/** The name's colour (FNV-1a): two apps with one initial still look apart. */
const colourOf = (title: string): [number, number, number] => {
  let hash = 2166136261;
  for (const ch of title) hash = Math.imul(hash ^ ch.codePointAt(0)!, 16777619);
  return COLOURS[(hash >>> 0) % COLOURS.length]!;
};

const SIZE = 256;

/** The name's first letter (a whole grapheme: "मे", not "म" alone), or null. */
const firstLetter = (title: string): string | null => {
  for (const { segment } of new Intl.Segmenter(undefined, {
    granularity: "grapheme",
  }).segment(title))
    if (/\p{L}/u.test(segment)) return segment;
  return null;
};

const latin = (letter: string): boolean => /^\p{Script=Latin}/u.test(letter);

/**
 * Two Latin initials: the first letters of the first two words, or the first
 * two letters of a one-word name; else null.
 */
const initials = (title: string): [string, string] | null => {
  const words = title.match(/\p{L}[\p{L}\p{M}'’-]*/gu) ?? [];
  const pair =
    words.length >= 2
      ? [words[0]![0]!, words[1]![0]!]
      : [...(words[0] ?? "")].slice(0, 2);
  if (pair.length < 2 || !latin(pair[0]!) || !latin(pair[1]!)) return null;
  return [pair[0]!.toUpperCase(), pair[1]!.toUpperCase()];
};

/**
 * The fonts the app ships (decks/fonts), as base64 by family: Inter Tight for
 * Latin, so every OS draws the same letters; Noto Sans for Devanagari and
 * Arabic. Read once; none when the folder is missing (system fonts then).
 */
let iconFonts: Array<[string, string]> | null = null;
const shippedFonts = (): Array<[string, string]> => {
  if (iconFonts) return iconFonts;
  iconFonts = [];
  try {
    const dir = resourcePath("decks", "fonts");
    const names = readdirSync(dir);
    for (const [family, prefix] of [
      ["IconLatin", "font-inter-tight-600-normal-latin-"],
      ["IconLatinExt", "font-inter-tight-600-normal-latin-ext-"],
      ["IconDeva", "font-noto-sans-devanagari-400-"],
      ["IconArab", "font-noto-sans-arabic-400-"],
    ] as const) {
      const name = names.find(
        (n) =>
          n.startsWith(prefix) &&
          n.endsWith(".woff2") &&
          // "latin-" also starts "latin-ext-".
          !(prefix.endsWith("latin-") && n.startsWith(`${prefix}ext-`))
      );
      if (name)
        iconFonts.push([
          family,
          readFileSync(join(dir, name)).toString("base64"),
        ]);
    }
  } catch {
    // No fonts folder: the system's fonts draw it.
  }
  return iconFonts;
};

/**
 * The letter's coverage (one alpha byte per pixel, SIZE x SIZE) as the
 * system's fonts draw it, or null when none has it: drawn the same as a
 * code point no font has (the "missing" box), or not at all.
 */
const systemGlyph = async (letter: string): Promise<Buffer | null> => {
  const page = new BrowserWindow({
    show: false,
    width: SIZE,
    height: SIZE,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      partition: "artifact-app-icon",
    },
  });
  try {
    await page.loadURL("about:blank");
    const drawn = (await Promise.race([
      page.webContents.executeJavaScript(`(async () => {
        for (const [family, data] of ${JSON.stringify(shippedFonts())}) {
          const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
          document.fonts.add(await new FontFace(family, bytes).load());
        }
        await document.fonts.ready;
        const S = ${SIZE};
        const c = document.createElement("canvas");
        c.width = c.height = S;
        const x = c.getContext("2d", { willReadFrequently: true });
        const draw = (text, size) => {
          x.clearRect(0, 0, S, S);
          x.font = "600 " + size + "px IconLatin, IconLatinExt, IconDeva, IconArab, system-ui, sans-serif";
          x.textAlign = "center";
          x.fillStyle = "#fff";
          const m = x.measureText(text);
          const y = S / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
          // Centred on the ink, not the advance width.
          const at = S / 2 + (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2;
          x.fillText(text, at, y);
          // Noto Sans Arabic ships at 400 only: a stroke brings it up to the others.
          if (/\\p{Script=Arabic}/u.test(text)) {
            x.strokeStyle = "#fff";
            x.lineJoin = "round";
            x.lineWidth = size * 0.05;
            x.strokeText(text, at, y);
          }
          const alpha = x.getImageData(0, 0, S, S).data;
          let ink = 0, hash = 0;
          for (let i = 3; i < alpha.length; i += 4) {
            ink += alpha[i];
            hash = (hash * 31 + alpha[i]) | 0;
          }
          return { m, alpha, ink, hash };
        };
        const letter = ${JSON.stringify(letter)};
        const probe = draw(letter, 120);
        const missing = draw("\u{10FFFD}", 120);
        if (probe.ink === 0 || probe.hash === missing.hash) return null;
        const m = probe.m;
        // About 45% of the icon tall, and never wider than 72%.
        const tall = Math.max(m.actualBoundingBoxAscent + m.actualBoundingBoxDescent, 1);
        const wide = Math.max(m.actualBoundingBoxLeft + m.actualBoundingBoxRight, 1);
        const { alpha } = draw(letter, Math.floor(120 * Math.min(S * 0.45 / tall, S * 0.72 / wide)));
        let out = "";
        for (let i = 3; i < alpha.length; i += 4) out += String.fromCharCode(alpha[i]);
        return btoa(out);
      })()`),
      new Promise((resolve) => setTimeout(() => resolve(null), 5000)),
    ])) as string | null;
    return drawn == null ? null : Buffer.from(drawn, "base64");
  } catch {
    return null;
  } finally {
    // Closed and waited for, not destroyed: a page made right after a
    // destroyed one can fail to load.
    if (!page.isDestroyed())
      await new Promise<void>((done) => {
        page.once("closed", () => done());
        page.close();
      });
  }
};

/** The icon as PNG bytes. */
export const appIconPng = async (title: string): Promise<Buffer> => {
  const letters = initials(title);
  const letter = firstLetter(title);
  const text = letters?.join("") ?? letter;
  const drawn = text == null ? null : await systemGlyph(text);
  const [r, g, b] = colourOf(title);
  // BGRA, as nativeImage.createFromBitmap expects.
  const bitmap = Buffer.alloc(SIZE * SIZE * 4);
  const radius = 48;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      // Rounded square: outside the corner circles stays transparent.
      const cx =
        x < radius ? radius : x >= SIZE - radius ? SIZE - radius - 1 : x;
      const cy =
        y < radius ? radius : y >= SIZE - radius ? SIZE - radius - 1 : y;
      if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
      // How much white over the colour, 0..1: the letters, or a circle.
      const ink =
        drawn != null
          ? drawn[y * SIZE + x]! / 255
          : (x - SIZE / 2 + 0.5) ** 2 + (y - SIZE / 2 + 0.5) ** 2 <= 56 ** 2
            ? 1
            : 0;
      const at = (y * SIZE + x) * 4;
      bitmap[at] = Math.round(b + (255 - b) * ink);
      bitmap[at + 1] = Math.round(g + (255 - g) * ink);
      bitmap[at + 2] = Math.round(r + (255 - r) * ink);
      bitmap[at + 3] = 255;
    }
  }
  return nativeImage
    .createFromBitmap(bitmap, { width: SIZE, height: SIZE })
    .toPNG();
};

/** One 256px PNG wrapped in an ICO container (Vista and later read it). */
export const pngToIco = (png: Buffer): Buffer => {
  const header = Buffer.alloc(6 + 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(1, 4); // one image
  header.writeUInt8(0, 6); // 0 = 256 wide
  header.writeUInt8(0, 7); // 0 = 256 high
  header.writeUInt16LE(1, 10); // planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(png.length, 14);
  header.writeUInt32LE(22, 18); // offset
  return Buffer.concat([header, png]);
};

/** One 256px PNG in an ICNS container ('ic08'), for a macOS launcher. */
export const pngToIcns = (png: Buffer): Buffer => {
  const entry = Buffer.alloc(8);
  entry.write("ic08", 0, "ascii");
  entry.writeUInt32BE(8 + png.length, 4);
  const header = Buffer.alloc(8);
  header.write("icns", 0, "ascii");
  header.writeUInt32BE(16 + png.length, 4);
  return Buffer.concat([header, entry, png]);
};
