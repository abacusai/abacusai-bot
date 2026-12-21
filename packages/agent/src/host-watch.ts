/**
 * The agent outlives a crashed app otherwise. Its stdin closes when the app
 * dies, but EOF waits for the turn in flight (agui/queue.ts), and a long build
 * keeps running with no one to show it to. On Windows the agent and every
 * `node` it starts run as the app's own executable, so the installer then
 * finds the app still running and cannot close it. The desktop names its pid
 * at spawn; when that process is gone, this process and everything it
 * started end.
 */
import { execFileSync } from "node:child_process";

import { markHostGone } from "./connectivity.js";

/** Set by the desktop at spawn: the pid of the app's main process. */
export const HOST_PID_ENV = "ABACUSAI_BOT_HOST_PID";

const CHECK_MS = 2_000;

/** Whether `pid` still names a process (EPERM: it exists, owned by someone else). */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** End this process and its descendants: taskkill /T on Windows, which kill() does not reach. */
export function exitWithTree(
  platform: NodeJS.Platform = process.platform
): void {
  if (platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(process.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
      });
    } catch {
      // Fall through to a plain exit.
    }
  }
  process.exit(1);
}

export interface HostWatchOptions {
  env?: NodeJS.ProcessEnv;
  intervalMs?: number;
  alive?: (pid: number) => boolean;
  onGone?: () => void;
}

/** Watch the app's process; a no-op when the desktop named none. Returns a stop function. */
export function watchHost(options: HostWatchOptions = {}): () => void {
  const raw = (options.env ?? process.env)[HOST_PID_ENV];
  const pid = raw != null ? Number(raw) : NaN;
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid)
    return () => {};

  const alive = options.alive ?? processAlive;
  const onGone =
    options.onGone ??
    ((): void => {
      process.stderr.write(
        `[abacusai-bot-agent] app process ${pid} is gone; stopping\n`
      );
      markHostGone();
      exitWithTree();
    });

  const timer = setInterval(() => {
    if (alive(pid)) return;
    clearInterval(timer);
    onGone();
  }, options.intervalMs ?? CHECK_MS);
  // Never keeps the agent alive on its own.
  timer.unref();

  return () => clearInterval(timer);
}
