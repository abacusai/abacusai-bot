/**
 * Where an installed app shows up in the OS: each entry starts this app with
 * `abacusaibot://app?id=<id>`, which opens only that app's window.
 *   Linux    ~/.local/share/applications/abacusai-bot-app-<id>.desktop
 *   Windows  Start menu "AbacusAI Bot apps\<name>.lnk" and the desktop, each
 *            with its own taskbar identity; every path is also listed in
 *            <root>/shortcuts.txt, which the uninstaller removes
 *            (build/installer.nsh).
 *   macOS    ~/Applications/AbacusAI Bot apps/<name>.app, a small bundle
 *            whose script opens the link.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { app, shell } from "electron";

import { appIconPng, pngToIcns, pngToIco } from "./icon";
import { writeAtomic } from "./store";

export const APPS_FOLDER = "AbacusAI Bot apps";

export interface LauncherApp {
  id: string;
  title: string;
}

export const appLink = (id: string): string => `abacusaibot://app?id=${id}`;

/** Each app its own taskbar identity on Windows. */
export const appUserModelId = (id: string): string => `ai.abacus.bot.app.${id}`;

/** How the OS starts this app: the exe, plus the app folder in a dev run. */
const launchCommand = (): string[] => {
  if (process.env.APPIMAGE) return [process.env.APPIMAGE];
  return process.defaultApp
    ? [process.execPath, app.getAppPath()]
    : [process.execPath];
};

/** A name every OS takes as a file name. */
const fileName = (title: string): string => {
  const name = [
    ...title
      // Control characters are no part of a file name.
      // oxlint-disable-next-line no-control-regex
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    // Whole characters (an emoji is two), and no dot or space at the end.
    .slice(0, 80)
    .join("")
    .replace(/[. ]+$/, "");
  // Windows keeps these names for devices ("CON.lnk" cannot be made).
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)
    ? `${name} app`
    : name || "App";
};

const linuxDesktopFile = (id: string): string =>
  join(
    process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
    "applications",
    `abacusai-bot-app-${id}.desktop`
  );

// The .desktop spec: quote arguments holding spaces; escape `"`, `` ` ``, `$`, `\`.
const desktopQuote = (arg: string): string =>
  /[\s"`$\\]/.test(arg) ? `"${arg.replace(/(["`$\\])/g, "\\$1")}"` : arg;

const plistEscape = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The app's icon file in `dir` ("png" or "ico"), or null. Its name carries a
 * hash of the icon, so a new icon is a new path: Windows caches icons by path
 * and would keep showing the old one.
 */
export const iconFile = (dir: string, ext: "png" | "ico"): string | null => {
  try {
    // The plain name: an app installed by an earlier build.
    const name = readdirSync(dir).find((n) =>
      new RegExp(`^icon(-[0-9a-f]+)?\\.${ext}$`).test(n)
    );
    return name == null ? null : join(dir, name);
  } catch {
    return null;
  }
};

/** Every icon file the app had: the hashed ones and the plain names before. */
export const removeIconFiles = (dir: string): void => {
  try {
    for (const name of readdirSync(dir))
      if (/^icon(-[0-9a-f]+)?\.(png|ico)$/.test(name))
        rmSync(join(dir, name), { force: true });
  } catch {
    // No folder: nothing to remove.
  }
};

/**
 * Writes the app's launcher entries and icons into `dir`; returns every path
 * it made, for removal later.
 */
export const writeLaunchers = async (
  entry: LauncherApp,
  dir: string
): Promise<string[]> => {
  const png = await appIconPng(entry.title);
  const tag = createHash("sha256").update(png).digest("hex").slice(0, 12);
  removeIconFiles(dir);
  const pngFile = join(dir, `icon-${tag}.png`);
  writeAtomic(pngFile, png);
  const link = appLink(entry.id);
  const name = fileName(entry.title);

  if (process.platform === "win32") {
    const ico = join(dir, `icon-${tag}.ico`);
    writeAtomic(ico, pngToIco(png));
    const [target, ...args] = launchCommand();
    const startMenu = join(
      app.getPath("appData"),
      "Microsoft",
      "Windows",
      "Start Menu",
      "Programs",
      APPS_FOLDER
    );
    mkdirSync(startMenu, { recursive: true });
    // A shortcut of the user's own by that name is never written over (the
    // uninstaller would delete it too): "Name (2)" instead.
    const free = (dir: string): string => {
      for (let n = 1; ; n++) {
        const at = join(dir, `${n === 1 ? name : `${name} (${n})`}.lnk`);
        if (!existsSync(at)) return at;
        try {
          if (shell.readShortcutLink(at).args?.includes(link)) return at;
        } catch {
          // Not a shortcut we can read: not ours.
        }
      }
    };
    const paths = [free(startMenu), free(app.getPath("desktop"))];
    for (const at of paths)
      shell.writeShortcutLink(at, "create", {
        target: target!,
        args: [...args.map((a) => `"${a}"`), link].join(" "),
        icon: ico,
        iconIndex: 0,
        appUserModelId: appUserModelId(entry.id),
        description: entry.title,
      });
    return paths;
  }

  if (process.platform === "darwin") {
    const bundle = join(homedir(), "Applications", APPS_FOLDER, `${name}.app`);
    rmSync(bundle, { recursive: true, force: true });
    const contents = join(bundle, "Contents");
    writeAtomic(join(contents, "Resources", "icon.icns"), pngToIcns(png));
    const script = join(contents, "MacOS", "launch");
    writeAtomic(script, `#!/bin/sh\nexec /usr/bin/open "${link}"\n`);
    chmodSync(script, 0o755);
    writeAtomic(
      join(contents, "Info.plist"),
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        "<key>CFBundleExecutable</key><string>launch</string>",
        "<key>CFBundleIconFile</key><string>icon</string>",
        `<key>CFBundleIdentifier</key><string>${appUserModelId(entry.id)}</string>`,
        `<key>CFBundleName</key><string>${plistEscape(entry.title)}</string>`,
        "<key>CFBundlePackageType</key><string>APPL</string>",
        "<key>CFBundleVersion</key><string>1</string>",
        // The window is this app's: no second Dock icon for the launcher.
        "<key>LSUIElement</key><true/>",
        "</dict></plist>",
        "",
      ].join("\n")
    );
    return [bundle];
  }

  const file = linuxDesktopFile(entry.id);
  const exec = [...launchCommand(), link].map(desktopQuote).join(" ");
  writeAtomic(
    file,
    [
      "[Desktop Entry]",
      "Type=Application",
      `Name=${entry.title.replace(/[\r\n]/g, " ")}`,
      `Exec=${exec}`,
      `Icon=${pngFile}`,
      "Terminal=false",
      "Categories=Utility;",
      `StartupWMClass=abacusai-bot-app-${entry.id}`,
      "",
    ].join("\n")
  );
  return [file];
};

export const removeLaunchers = (paths: readonly string[]): void => {
  for (const at of paths) rmSync(at, { recursive: true, force: true });
};
