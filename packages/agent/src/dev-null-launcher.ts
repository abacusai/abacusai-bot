/**
 * `curl -o /dev/null` on the Windows shell.
 *
 * busybox maps /dev/null for its own redirects and applets, but a Windows
 * program gets the argument as written: curl.exe cannot open "/dev/null",
 * prints the body's status anyway and exits 23, so every health check
 * (`curl -s -o /dev/null -w "%{http_code}" URL`) reads as a failed command. A
 * launcher ahead of curl.exe on PATH hands it NUL instead, in a plain `sh`
 * script with no Node behind it. Only whole arguments are rewritten: a URL or
 * a -w format that merely contains /dev/null is passed through untouched.
 */
import * as path from "node:path";

import { launcherDir, writeLauncher } from "./launchers.js";
import { mergePath } from "./merge-path.js";

/** The Windows programs that get a launcher. */
export const DEV_NULL_PROGRAMS: readonly string[] = ["curl"];

/** What busybox finds on PATH for a bare name, in the order it tries them. */
const WINDOWS_EXTENSIONS = ["exe", "com", "cmd", "bat"];

/**
 * curl's short options that take a file name, so `-o/dev/null` and
 * `-so/dev/null` name /dev/null: output, dump-header, cookie jar, cookies,
 * upload and config.
 */
const FILE_LETTERS = "oDcbTK";

/**
 * One launcher: each argument that names /dev/null (`/dev/null`, `@/dev/null`,
 * `-o/dev/null`, `-so/dev/null`) gets NUL in its place, then the first
 * `name.exe` (or .com, .cmd, .bat) on PATH runs with them. A Cygwin or MSYS
 * build reads /dev/null itself, so it gets the arguments as they were.
 */
export function devNullLauncherScript(name: string): string {
  return [
    "#!/bin/sh",
    "real=; posix=",
    "set -f; saved=$IFS; IFS=';'",
    "for dir in $PATH; do",
    `  for ext in ${WINDOWS_EXTENSIONS.join(" ")}; do`,
    `    if [ -f "$dir/${name}.$ext" ]; then`,
    `      real="$dir/${name}.$ext"`,
    '      { [ -f "$dir/msys-2.0.dll" ] || [ -f "$dir/cygwin1.dll" ]; } && posix=1',
    "      break 2",
    "    fi",
    "  done",
    "done",
    "IFS=$saved; set +f",
    'if [ -z "$real" ]; then',
    `  echo "${name}: not found" >&2`,
    "  exit 127",
    "fi",
    'if [ -z "$posix" ]; then',
    "  for arg do",
    "    shift",
    '    case "$arg" in',
    "      /dev/null) arg=NUL ;;",
    "      @/dev/null) arg=@NUL ;;",
    "      -?*/dev/null)",
    "        head=${arg%/dev/null}",
    '        case "$head" in',
    "          -*[!A-Za-z]*) ;;",
    `          -*[${FILE_LETTERS}]) arg="\${head}NUL" ;;`,
    "        esac ;;",
    "    esac",
    '    set -- "$@" "$arg"',
    "  done",
    "fi",
    'exec "$real" "$@"',
    "",
  ].join("\n");
}

let launchers: string | null | undefined;

/** The launcher directory, written once per build; null when it cannot be. */
function devNullLaunchers(): string | null {
  if (launchers !== undefined) return launchers;
  const scripts = DEV_NULL_PROGRAMS.map(
    (name) => [name, devNullLauncherScript(name)] as const
  );
  const dir = launcherDir(
    "dev-null",
    ...scripts.map(([name, script]) => `${name}\n${script}`)
  );
  try {
    for (const [name, script] of scripts)
      writeLauncher(path.join(dir, name), script);
  } catch (error) {
    process.stderr.write(
      `[dev-null] launchers not written: ${String(error)}\n`
    );
    return (launchers = null);
  }

  return (launchers = dir);
}

/** Test seam: forget the launchers. */
export function resetDevNullLaunchersForTesting(): void {
  launchers = undefined;
}

/**
 * The Windows shell's environment with the launchers first on PATH. Unchanged
 * when they could not be written, so curl then runs as before.
 */
export function devNullShimEnv(
  env: Record<string, string>
): Record<string, string> {
  const dir = devNullLaunchers();
  if (dir == null) return env;

  return { ...env, PATH: mergePath(dir, env.PATH, ";") ?? dir };
}
