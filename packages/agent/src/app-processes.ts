/**
 * This app's own processes, as the shell guard needs them: a kill by name or
 * pattern that would stop the app itself, or a command that drives one of
 * its debug ports, is refused. The app is every process started from its
 * install folder (the window, its helpers, the agent, which runs on the
 * app's own binary) plus the agent itself. Read from the process list when a
 * command needs it, and kept for a few seconds; a list that cannot be read
 * leaves the guard with nothing to say.
 */
import { execFileSync } from "node:child_process";
import * as path from "node:path";

export interface AppProcesses {
  pids: ReadonlySet<number>;
  /** Process names as the system shows them, without `.exe`. */
  names: ReadonlySet<string>;
  /**
   * Full command lines, as `pkill -f` matches them: the window, the agent and
   * its renderers. Chromium's other helpers (GPU, network, utilities) are left
   * out: their flags hold ordinary words, and Chromium starts them again.
   */
  commandLines: readonly string[];
  /** Ports the app's processes were started to debug on (CDP, inspector). */
  debugPorts: ReadonlySet<number>;
}

export interface ProcessRow {
  pid: number;
  name: string;
  commandLine: string;
}

const EMPTY: AppProcesses = {
  pids: new Set(),
  names: new Set(),
  commandLines: [],
  debugPorts: new Set(),
};

const KEEP_MS = 10_000;

const DEBUG_PORT =
  /--(?:remote-debugging-port|inspect(?:-brk|-port)?)=(?:[^\s:=]*:)?(\d+)/g;

/**
 * The folder the app runs from: the `.app` bundle on macOS (its helpers live
 * inside it), else the binary's folder. Null when the agent runs on a plain
 * Node, whose folder (`/usr/bin`) holds everything else too.
 */
export function installRoot(
  execPath: string = process.execPath,
  electron: boolean = process.versions.electron != null ||
    process.env.ELECTRON_RUN_AS_NODE === "1"
): string | null {
  if (!electron) return null;
  const bundle = /^(.*?\.app)[\\/]/.exec(execPath);
  return bundle?.[1] ?? path.dirname(execPath);
}

const nameOf = (value: string): string =>
  (value.split(/[\\/]/).at(-1) ?? value).replace(/\.exe$/i, "");

/**
 * Whether a command line runs the app's binary or one of its helpers from
 * `root` (not just any program shipped in it, which may run the user's
 * own script): the executable's part names the app.
 */
const runsApp = (commandLine: string, root: string, app: string): boolean => {
  const line = commandLine.replace(/^"/, "").toLowerCase();
  if (!line.startsWith(root)) return false;
  const rest = line.slice(root.length);
  const at = rest.search(/ (?:-|\/|"|[a-z]:\\)|$/);
  if (!rest.slice(0, at).includes(app)) return false;
  // The binary running a script from outside the app ("$ABACUSAI_BOT_NODE"
  // /home/me/make-doc.cjs, or server.cjs from the agent's shell) is the
  // user's work, whoever its parent is now; the window, Chromium's helpers
  // and the agent (resources/agent/main.js) are the app's.
  const script = rest
    .slice(at)
    .replace(/^(?:\s+-\S*)+/, "")
    .trim()
    .replace(/^"/, "");
  return !(
    /^\S.*?\.(?:[cm]?js|ts|py)(?:"|\s|$)/.test(script) &&
    !script.startsWith(root)
  );
};

/** The app's processes among `rows`: its binary and helpers from `root`, or the agent itself. */
export function appProcessesIn(
  rows: readonly ProcessRow[],
  root: string | null,
  self: readonly number[],
  env: NodeJS.ProcessEnv = process.env,
  app: string = nameOf(process.execPath)
): AppProcesses {
  const lower = root?.toLowerCase();
  const own = rows.filter(
    (row) =>
      self.includes(row.pid) ||
      (lower != null && runsApp(row.commandLine, lower, app.toLowerCase()))
  );
  const debugPorts = new Set<number>();
  for (const row of own)
    for (const match of row.commandLine.matchAll(DEBUG_PORT)) {
      const port = Number(match[1]);
      if (port > 0) debugPorts.add(port);
    }
  const fromEnv = Number(env.ABACUSAI_BOT_DEBUG_PORT);
  if (Number.isInteger(fromEnv) && fromEnv > 0) debugPorts.add(fromEnv);
  return {
    pids: new Set(own.map((row) => row.pid)),
    names: new Set(own.map((row) => nameOf(row.name)).filter(Boolean)),
    commandLines: own
      .map((row) => row.commandLine)
      // Renderers are the window's pages; the zygote forks them.
      .filter((line) => !/ --type=(?!renderer\b|zygote\b)/.test(line)),
    debugPorts,
  };
}

/** Every process on this machine: pid, name and command line. */
function processRows(): ProcessRow[] {
  if (process.platform === "win32") {
    const out = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId)`t$($_.Name)`t$($_.CommandLine)" }',
      ],
      { encoding: "utf8", timeout: 8_000, windowsHide: true, maxBuffer: 32e6 }
    );
    return out
      .split(/\r?\n/)
      .map((line) => line.split("\t"))
      .filter((parts) => /^\d+$/.test(parts[0] ?? ""))
      .map(([pid, name, commandLine]) => ({
        pid: Number(pid),
        name: name ?? "",
        commandLine: commandLine ?? "",
      }));
  }
  const read = (field: string): Map<number, string> => {
    const out = execFileSync("ps", ["-axww", "-o", `pid=,${field}=`], {
      encoding: "utf8",
      timeout: 5_000,
      maxBuffer: 32e6,
    });
    const rows = new Map<number, string>();
    for (const line of out.split("\n")) {
      const match = /^\s*(\d+)\s(.*)$/.exec(line);
      if (match != null) rows.set(Number(match[1]), match[2]!.trim());
    }
    return rows;
  };
  const names = read("comm");
  return [...read("args")].map(([pid, commandLine]) => ({
    pid,
    name: names.get(pid) ?? "",
    commandLine,
  }));
}

let kept: { until: number; value: AppProcesses } | null = null;

/** A list that could not be read is not tried again for this long. */
const FAILED_KEEP_MS = 120_000;

/** The app's processes now (or a few seconds ago). */
export function appProcesses(): AppProcesses {
  const now = Date.now();
  if (kept != null && now < kept.until) return kept.value;
  const root = installRoot();
  // On a plain Node (a test, a script) there is no app to protect.
  if (root == null) return EMPTY;
  const self = [process.pid, process.ppid];
  try {
    kept = {
      until: now + KEEP_MS,
      value: appProcessesIn(processRows(), root, self),
    };
  } catch {
    // No process list: the agent and the window it runs under, by pid.
    kept = {
      until: now + FAILED_KEEP_MS,
      value: { ...appProcessesIn([], root, self), pids: new Set(self) },
    };
  }
  return kept.value;
}

/**
 * The app's debug ports without listing processes where that is slow: on
 * Windows only the one the app was told to open (development builds).
 */
export function appDebugPorts(): ReadonlySet<number> {
  if (process.platform !== "win32") return appProcesses().debugPorts;
  return appProcessesIn([], installRoot(), []).debugPorts;
}
