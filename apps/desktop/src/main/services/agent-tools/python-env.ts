/**
 * Python for the agent's shell on a machine that has no usable one: a private
 * virtualenv under the app's own directory, put first on the shell's PATH, so
 * `python` and `pip` work and removing the app removes everything installed.
 * The app's own tools do not use Python.
 *
 * Its interpreter is a pinned build that uv installs under the app's
 * directory; uv itself is fetched on first need from its pinned release and
 * checked against the digests below. Set up in the background shortly after
 * an agent first starts on a machine that needs it (never at app startup), or
 * by the first shell command that runs Python, whichever comes first; both
 * share one setup.
 */
import { type ChildProcess, execFile } from "child_process";
import { createHash } from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { promisify } from "util";

import { isDiskFull } from "@abacus-ai/agent/atomic-file";
import { childProcessEnv } from "@abacus-ai/agent/child-env";
import extract from "extract-zip";

import { abacusBotHome } from "../../paths";
import { agentProxyEnv } from "../../system-network";

const execFileAsync = promisify(execFile);

/** The uv release used to install Python and packages. */
const UV_VERSION = "0.12.24";

/** Release asset and its published sha256, per `${platform}-${arch}`. */
const UV_BUILDS: Record<string, { asset: string; sha256: string }> = {
  "darwin-arm64": {
    asset: "uv-aarch64-apple-darwin.tar.gz",
    sha256: "0c4346de7abdb49495b393b9ec809fe387aa43e586be20fecb972216c1e71732",
  },
  "darwin-x64": {
    asset: "uv-x86_64-apple-darwin.tar.gz",
    sha256: "4fa82e37cb94767661f532b001e470b67a186c7260e305bd84ddb78fd545c0b6",
  },
  "linux-arm64": {
    asset: "uv-aarch64-unknown-linux-musl.tar.gz",
    sha256: "7f9ab4726d743b6a92e310477a7840c8a8a7b3938cb3c4657d541342fca75011",
  },
  "linux-x64": {
    asset: "uv-x86_64-unknown-linux-musl.tar.gz",
    sha256: "48170bd200a5430298c18f3b264485a1f3a8605f01088277daf6e37633edf0f5",
  },
  "win32-arm64": {
    asset: "uv-aarch64-pc-windows-msvc.zip",
    sha256: "4b783bda5cc44bbae0651a837223873a7acee31152381aef5fc86ef6bef25997",
  },
  "win32-x64": {
    asset: "uv-x86_64-pc-windows-msvc.zip",
    sha256: "7c38608c8a18ee137d748a1773053b07ec8f3a30fab49aebaa6f4e4efeceb019",
  },
};

/** Installed when the machine has no usable Python; uv verifies the download. */
export const MANAGED_PYTHON_VERSION = "3.13.16";

/** The oldest system Python used as is; anything older gets the managed one. */
const PYTHON_FLOOR: readonly [number, number] = [3, 10];

const PROBE_TIMEOUT_MS = 5_000;
const SETUP_TIMEOUT_MS = 600_000;

const isWindows = process.platform === "win32";

/**
 * The shell's environment. Sandboxed commands may write to it (`pip
 * install`), so this process never runs anything from it.
 */
const envDir = (): string => path.join(abacusBotHome(), "shell-python");

/** uv, its cache and the Python builds it installs. */
const runtimeDir = (): string => path.join(abacusBotHome(), "python-runtime");

const binDir = (): string => path.join(envDir(), isWindows ? "Scripts" : "bin");

const exists = async (target: string): Promise<boolean> =>
  await fs
    .stat(target)
    .then(() => true)
    .catch(() => false);

/** The file PATH resolves `name` to, or null. */
const onPath = async (name: string): Promise<string | null> => {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir.length > 0 && (await exists(path.join(dir, name))))
      return path.join(dir, name);
  }
  return null;
};

/**
 * Without the Command Line Tools, macOS's /usr/bin/python3 is a stub that
 * opens an install dialog when run, so it is not probed.
 */
const isMacStub = async (candidate: string): Promise<boolean> => {
  if (process.platform !== "darwin") return false;
  if ((await onPath(candidate)) !== `/usr/bin/${candidate}`) return false;
  return await execFileAsync("xcode-select", ["-p"], {
    timeout: PROBE_TIMEOUT_MS,
  }).then(
    () => false,
    () => true
  );
};

/** The interpreter at `file` if it runs and meets the floor, as an absolute path. */
const usablePython = async (file: string): Promise<string | null> => {
  try {
    const { stdout } = await execFileAsync(
      file,
      ["-c", "import sys; print(*sys.version_info[:2], sys.executable)"],
      { timeout: PROBE_TIMEOUT_MS, windowsHide: true }
    );
    const [major, minor, ...rest] = stdout.trim().split(" ");
    const version = [Number(major), Number(minor)];
    const meets =
      version[0] > PYTHON_FLOOR[0] ||
      (version[0] === PYTHON_FLOOR[0] && version[1] >= PYTHON_FLOOR[1]);
    return meets && rest.length > 0 ? rest.join(" ") : null;
  } catch {
    // Missing, a Store alias, or broken.
    return null;
  }
};

let systemProbe: Promise<string | null> | undefined;

/** The first system Python that meets the floor, once per process. */
const systemPython = (): Promise<string | null> =>
  (systemProbe ??= (async () => {
    for (const candidate of ["python3", "python"]) {
      if (await isMacStub(candidate)) continue;
      const found = await usablePython(candidate);
      if (found != null) return found;
    }
    return null;
  })());

/**
 * The shell's environment when it, not the system Python, is what `python`
 * and `pip` should run in the agent's shell; null otherwise.
 */
export const managedPythonEnv = async (): Promise<{
  envDir: string;
  binDir: string;
} | null> =>
  (await systemPython()) == null
    ? { envDir: envDir(), binDir: binDir() }
    : null;

/** uv's environment: app-owned locations only, and the system proxy and certificates. */
const uvEnv = async (): Promise<Record<string, string>> =>
  childProcessEnv(process.env, await agentProxyEnv("https://github.com"), {
    UV_NO_CONFIG: "1",
    UV_CACHE_DIR: path.join(runtimeDir(), "cache"),
    UV_PYTHON_INSTALL_DIR: path.join(runtimeDir(), "pythons"),
    UV_SYSTEM_CERTS: "1",
    UV_NO_PROGRESS: "1",
    // An environment activated around the app must not redirect uv.
    VIRTUAL_ENV: undefined,
    UV_PYTHON: undefined,
  });

/**
 * Whether the setup in flight was started in the background and nothing waits
 * on it yet: on Windows its uv runs at idle priority, so it never competes
 * with the user's own work.
 */
let quiet = false;

/** The uv runs in flight, so a command that starts waiting can speed them up. */
const uvRunning = new Set<ChildProcess>();

/** Best effort: the system may refuse. */
const prioritize = (child: ChildProcess, priority: number): void => {
  if (child.pid == null) return;
  try {
    os.setPriority(child.pid, priority);
  } catch {
    // Left at the priority it has.
  }
};

const runUv = async (uv: string, args: string[]): Promise<string> => {
  const run = execFileAsync(uv, args, {
    env: await uvEnv(),
    timeout: SETUP_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  const child = (run as { child?: ChildProcess }).child;
  if (child != null) {
    uvRunning.add(child);
    // Only where a command that joins can raise it back: POSIX never lets
    // a process undo a lowered priority, so there it runs at normal.
    if (quiet && isWindows)
      prioritize(child, os.constants.priority.PRIORITY_LOW);
  }
  try {
    return (await run).stdout;
  } finally {
    if (child != null) uvRunning.delete(child);
  }
};

const uvBinary = (): string =>
  path.join(runtimeDir(), "uv", UV_VERSION, isWindows ? "uv.exe" : "uv");

/** The pinned uv, downloaded and verified on first need. */
const ensureUv = async (): Promise<string> => {
  const target = uvBinary();
  if (await exists(target)) return target;

  const build = UV_BUILDS[`${process.platform}-${process.arch}`];
  if (build == null)
    throw new Error(
      `Python cannot be set up on ${process.platform}-${process.arch}.`
    );
  const response = await fetch(
    `https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${build.asset}`
  );
  if (!response.ok) throw new Error(`download failed: HTTP ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(body).digest("hex") !== build.sha256)
    throw new Error(`${build.asset} did not match its checksum`);

  // Unpacked beside the target and renamed in, so a half-written uv never
  // passes the check above.
  await fs.mkdir(runtimeDir(), { recursive: true });
  const scratch = await fs.mkdtemp(path.join(runtimeDir(), "uv-"));
  try {
    const archive = path.join(scratch, build.asset);
    await fs.writeFile(archive, body);
    if (build.asset.endsWith(".zip")) await extract(archive, { dir: scratch });
    else await execFileAsync("tar", ["xzf", archive, "-C", scratch]);
    const unpacked = build.asset.endsWith(".zip")
      ? path.join(scratch, "uv.exe")
      : path.join(scratch, build.asset.replace(/\.tar\.gz$/, ""), "uv");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.rename(unpacked, target);
    if (!isWindows) await fs.chmod(target, 0o755);
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
  return target;
};

/** The managed interpreter, installed if needed (uv resumes or skips). */
const managedPython = async (uv: string): Promise<string> => {
  await runUv(uv, [
    "python",
    "install",
    MANAGED_PYTHON_VERSION,
    // Nothing on the user's own PATH or in the Windows registry.
    "--no-bin",
    "--no-registry",
  ]);
  const found = await runUv(uv, [
    "python",
    "find",
    "--managed-python",
    "--no-project",
    MANAGED_PYTHON_VERSION,
  ]);
  return found.trim();
};

let envReady = false;

/** Judged from its files alone: the interpreter, and the base it was made from. */
const envHealthy = async (): Promise<boolean> => {
  if (!(await exists(path.join(binDir(), isWindows ? "python.exe" : "python"))))
    return false;
  const config = await fs
    .readFile(path.join(envDir(), "pyvenv.cfg"), "utf8")
    .catch(() => "");
  const home = /^home\s*=\s*(.+)$/m.exec(config)?.[1]?.trim();
  return home != null && (await exists(home));
};

/** What a failed step tells the user: the cause they can act on. */
const setupError = (what: string, error: unknown): Error => {
  const detail = [
    (error as Error)?.message ?? String(error),
    (error as { stderr?: string })?.stderr ?? "",
  ].join("\n");
  console.warn(`[python-env] ${what}:`, detail);
  if (isDiskFull(error) || isDiskFull(detail))
    return new Error(
      `${what}: the disk is full. Free some space and try again.`
    );
  if (
    /\bE(PERM|BUSY)\b|Access is denied|os error (5|32)\b|used by another process/i.test(
      detail
    )
  )
    return new Error(
      `${what}: a file in its folder is in use (a Python program still running, or security software). Close it and try again.`
    );
  if (
    /fetch failed|ERR_(INTERNET|NAME|PROXY|CONNECTION|TIMED|ADDRESS|NETWORK)|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|dns|connect|timed out|error sending request|proxy|\b407\b/i.test(
      detail
    )
  )
    return new Error(
      `${what}: the download did not get through. Check the internet connection (or the proxy) and try again.`
    );
  return new Error(`${what}: ${detail.trim().slice(0, 200)}`);
};

let setup: Promise<void> | undefined;

/** One setup at a time; a failed one is tried again by the next caller. */
const sharedSetup = (rebuild = false): Promise<void> =>
  (setup ??= ensureShellPythonNow(rebuild).catch((error: unknown) => {
    setup = undefined;
    throw setupError("Could not set up Python", error);
  }));

/**
 * Set once a command found the environment does not start: from then on
 * Windows builds it around a copy of the base interpreter (useBaseInterpreter).
 */
let standalone = false;

let repair: Promise<void> | undefined;

/**
 * The environment made again after a command found that it does not start,
 * at most once per run of the app: a second rebuild would make the same files.
 */
const sharedRepair = (): Promise<void> =>
  (repair ??= (async () => {
    // A setup in flight finishes first; the rebuild replaces what it made.
    await setup?.catch(() => undefined);
    envReady = false;
    standalone = isWindows;
    setup = undefined;
    await sharedSetup(true);
  })().catch((error: unknown) => {
    repair = undefined;
    throw error;
  }));

/**
 * The shell's environment, set up if it is not there yet. Concurrent callers
 * share one setup, the background one included, which then stops yielding
 * to other work since a command now waits on it. `repair` makes it again,
 * for a command whose smoke run (backends.ts) found that it does not start;
 * this process still never runs it.
 */
export const ensureShellPython = ({
  repair: rebuild = false,
}: { repair?: boolean } = {}): Promise<void> => {
  if (quiet) {
    quiet = false;
    for (const child of uvRunning)
      prioritize(child, os.constants.priority.PRIORITY_NORMAL);
  }
  return rebuild ? sharedRepair() : sharedSetup();
};

/**
 * Windows: the python.exe `uv venv` writes is uv's trampoline, a launcher
 * built for this machine with the base interpreter's path inside it, so no
 * other machine has a file like it. An app control policy (Smart App Control,
 * WDAC) that allows only known files blocks it, while the base interpreter,
 * a published build, runs: the shell then says "Invalid argument" and `python`
 * falls through to the Microsoft Store alias. So the environment gets a copy
 * of the base interpreter and its DLLs instead, which finds the environment
 * by its pyvenv.cfg (the layout uv itself uses for an embedded Python); pip's
 * own launchers, made the same way, become .cmd files that run `python -m pip`.
 */
const useBaseInterpreter = async (base: string): Promise<void> => {
  const home = path.dirname(base);
  const scripts = binDir();
  for (const name of await fs.readdir(scripts)) {
    const target = path.join(scripts, name);
    if (/^pythonw?[\d.]*\.exe$/i.test(name)) {
      const source = path.join(
        home,
        /^pythonw/i.test(name) ? "pythonw.exe" : "python.exe"
      );
      if (await exists(source)) await fs.copyFile(source, target);
      else await fs.rm(target, { force: true });
    } else if (/^pip[\d.]*\.exe$/i.test(name)) {
      await fs.rm(target, { force: true });
      await fs.writeFile(
        target.replace(/\.exe$/i, ".cmd"),
        '@"%~dp0python.exe" -m pip %*\r\n'
      );
    }
  }
  for (const name of await fs.readdir(home))
    if (/\.dll$/i.test(name))
      await fs.copyFile(path.join(home, name), path.join(scripts, name));
};

const ensureShellPythonNow = async (rebuild: boolean): Promise<void> => {
  if (!rebuild && (envReady || (await envHealthy()))) {
    envReady = true;
    return;
  }
  const uv = await ensureUv();
  const base = await managedPython(uv);
  // Removed first: a clear that stopped part way (a file in use) leaves a
  // folder that is no longer an environment, and uv refuses to clear that.
  await fs.rm(envDir(), { recursive: true, force: true, maxRetries: 3 });
  // --seed puts pip in it.
  await runUv(uv, ["venv", "--clear", "--seed", "--python", base, envDir()]);
  if (standalone) await useBaseInterpreter(base);
  envReady = true;
};

/**
 * When the background setup runs: after an agent first starts, then again
 * after each failed or skipped try. Its last entry ends the tries for this
 * run of the app; a command that runs Python still sets it up on demand.
 */
export const WARMUP_DELAYS_MS: readonly number[] = [
  10_000,
  5 * 60_000,
  30 * 60_000,
];

let warming = false;

/** A failure another try in this run of the app would not fix. */
const settledFailure = (error: unknown): boolean =>
  /the disk is full|cannot be set up on/.test(
    error instanceof Error ? error.message : String(error)
  );

/**
 * Sets up the shell's environment in the background, so the first command
 * that runs Python does not wait minutes for it mid-turn. At most once per
 * run of the app (at idle priority on Windows), and only when `canStart`
 * allows (online);
 * a failed or skipped try is retried a few times, further apart, and never
 * blocks or throws. A command that arrives meanwhile shares the setup in
 * flight.
 */
export const warmShellPython = ({
  delays = WARMUP_DELAYS_MS,
  canStart = () => true,
}: {
  delays?: readonly number[];
  canStart?: () => boolean;
} = {}): void => {
  if (warming || delays.length === 0) return;
  warming = true;
  let attempt = 0;
  const retry = (): void => {
    attempt += 1;
    if (attempt < delays.length) schedule();
  };
  const schedule = (): void => {
    const timer = setTimeout(() => {
      if (!canStart()) {
        retry();
        return;
      }
      // Joining a setup a command already started leaves its priority alone.
      if (setup == null) quiet = true;
      sharedSetup().then(
        () => {
          quiet = false;
        },
        (error: unknown) => {
          quiet = false;
          if (!settledFailure(error)) retry();
        }
      );
    }, delays[attempt]);
    // Never what keeps the process alive.
    timer.unref?.();
  };
  schedule();
};
