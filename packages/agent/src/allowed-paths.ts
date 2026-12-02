/**
 * Directories the host pre-allows outside the workspace. A routine's run gets
 * its own state folder this way; the containment gate would otherwise ask about
 * every write there with nobody at the keyboard. The rest of home still asks.
 */
import * as path from "node:path";

export const ALLOWED_PATHS_ENV = "ABACUSAI_BOT_ALLOWED_PATHS";

/** Absolute directories, `path.delimiter`-separated; blanks and relatives dropped. */
export const allowedPathsFromEnv = (
  env: NodeJS.ProcessEnv = process.env
): string[] => {
  const raw = env[ALLOWED_PATHS_ENV] ?? "";
  return raw
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && path.isAbsolute(entry))
    .map((entry) => path.resolve(entry));
};

/**
 * The user's kept and installed apps' folders (or the page alone, when the app
 * is one page), so a chat other than the one that made an app can change it:
 * the app updates from its folder. Never `node_modules` or a dot folder in it.
 */
export const APP_FOLDERS_ENV = "ABACUSAI_BOT_APP_FOLDERS";

export const inAppFolder = (
  resolved: string,
  env: NodeJS.ProcessEnv = process.env
): boolean =>
  allowedPathsFromEnv({ [ALLOWED_PATHS_ENV]: env[APP_FOLDERS_ENV] }).some(
    (folder) => {
      const rel = path.relative(folder, resolved);
      if (rel === "") return true;
      if (rel.startsWith("..") || path.isAbsolute(rel)) return false;
      return !rel
        .split(path.sep)
        .some((part) => part === "node_modules" || part.startsWith("."));
    }
  );
