import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isLoopbackUrl } from "@abacus-ai/agent/deliverable-url";

import { sessionDefaultWorkspace } from "../../paths";
import { previewDirectory } from "./served-previews";
import { htmlPagesIn } from "./static-server";

const real = (value: string): string => {
  try {
    return fs.realpathSync.native(value);
  } catch {
    return path.resolve(value);
  }
};

/** One site per dedicated folder. A page loose in a shared workspace owns
 * only its file. A URL and the file served there must spend the same slot. */
export async function siteUnit(
  target: string,
  workspace?: string | null,
  kind?: string
): Promise<string | null> {
  let page = target;
  if (isLoopbackUrl(target)) {
    const root = previewDirectory(target);
    if (root == null) return null;
    try {
      page = path.resolve(
        root,
        "." + decodeURIComponent(new URL(target).pathname)
      );
    } catch {
      return null;
    }
    const relative = path.relative(root, page);
    if (
      relative === ".." ||
      relative.startsWith(".." + path.sep) ||
      path.isAbsolute(relative)
    )
      return null;
    if ((await fs.promises.stat(page).catch(() => null))?.isDirectory()) {
      const pages = await htmlPagesIn(page);
      if (!pages.length) return null;
      page = path.join(page, pages[0]!);
    }
  } else if (/^https?:/i.test(target)) return null;
  else if (target.startsWith("file:")) page = fileURLToPath(target);
  if (!/\.html?$/i.test(page)) return null;
  page = real(page);
  const dir = path.dirname(page);
  // The artifact tool writes a versioned index. A document label alone
  // must not exempt an arbitrary HTML page.
  if (
    (kind == null || kind === "document") &&
    path.basename(page) === "index.html" &&
    path.basename(path.dirname(dir)) === "artifacts" &&
    fs.existsSync(path.join(dir, "versions", "v1.html"))
  )
    return null;
  return samePath(dir, real(sessionDefaultWorkspace())) ||
    (workspace && samePath(dir, real(workspace)))
    ? page
    : dir;
}

// Native realpath resolves aliases. Only fold case unconditionally on Windows.
// On macOS, check the inode for case variants on case-insensitive volumes.
function samePath(a: string, b: string): boolean {
  if (a === b) return true;
  if (process.platform !== "win32" && process.platform !== "darwin")
    return false;
  if (a.toLowerCase() !== b.toLowerCase()) return false;
  if (process.platform === "win32") return true;
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

/** Historical presentations predate the limit. Kind is display metadata. */
export const hasPresentedSite = (
  unit: string,
  pages: readonly string[]
): boolean =>
  pages.some((page) => {
    const canonical = real(page);
    return samePath(canonical, unit) || samePath(path.dirname(canonical), unit);
  });
