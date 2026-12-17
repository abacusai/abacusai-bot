import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";

import { previewPathIn } from "../agent-tools/served-previews";
import { isInsideRoot } from "../browser/local-preview-file";

// Only a refused connection proves that a server is gone. Send no HTTP
// request, credentials or URL path, and never resolve a hostname via DNS.
const refused = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const finish = (dead: boolean) => {
      socket.destroy();
      resolve(dead);
    };
    socket.setTimeout(750, () => finish(false));
    socket.once("connect", () => finish(false));
    socket.once("error", (e: NodeJS.ErrnoException) =>
      finish(e.code === "ECONNREFUSED")
    );
  });

/** Only for a loopback link in the ledger. A resolved path groups cards,
 * never authorizes a read. Undefined keeps an independent link, null hides it. */
export const artifactPreview = async (
  url: string,
  directories: Map<number, string>
): Promise<string | null | undefined> => {
  const { port, hostname, protocol } = new URL(url);
  const number = Number(port || (protocol === "https:" ? 443 : 80));
  const dir = directories.get(number);
  if (dir == null) {
    const hosts =
      hostname === "localhost"
        ? ["127.0.0.1", "::1"]
        : [hostname === "[::1]" ? "::1" : "127.0.0.1"];
    const dead = await Promise.all(hosts.map((host) => refused(host, number)));
    return dead.every(Boolean) ? null : undefined;
  }
  const target = previewPathIn(dir, url);
  if (!target) return undefined;
  try {
    const root = await fs.realpath(dir);
    // Never follow a link named by the URL into a different folder or share.
    // The served root itself can have an alias (for example /tmp on macOS).
    let at = root;
    for (const part of path.relative(dir, target.full).split(path.sep)) {
      if (!part) continue;
      at = path.join(at, part);
      if ((await fs.lstat(at)).isSymbolicLink()) return undefined;
    }
    let file = await fs.realpath(at);
    if (!isInsideRoot(root, file)) return undefined;
    const stat = await fs.stat(file);
    if (stat.isDirectory()) {
      // The static server shows an index, its only HTML file, or a listing.
      const pages = (await fs.readdir(file, { withFileTypes: true })).filter(
        (entry) => entry.isFile() && /\.html?$/i.test(entry.name)
      );
      if (!pages.length) return null;
      const page =
        pages.find((entry) => entry.name === "index.html") ??
        (pages.length === 1 ? pages[0] : undefined);
      if (!page) return undefined;
      file = await fs.realpath(path.join(file, page.name));
    } else if (!stat.isFile()) return undefined;
    return isInsideRoot(root, file) && /\.html?$/i.test(file)
      ? file
      : undefined;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : undefined;
  }
};
