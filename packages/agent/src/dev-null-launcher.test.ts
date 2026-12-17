import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  devNullLauncherScript,
  devNullShimEnv,
  resetDevNullLaunchersForTesting,
} from "./dev-null-launcher.js";

/**
 * The launcher as busybox runs it on Windows, here under the system `sh`: a
 * stand-in curl.exe prints each argument it gets on its own line, and PATH is
 * ";"-separated as it is there. The launcher itself uses only shell builtins.
 */
describe.skipIf(process.platform === "win32")(
  "curl's /dev/null launcher",
  () => {
    let root: string;
    let launchers: string;
    let native: string;
    let posix: string;

    const standIn = (dir: string) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "curl.exe"),
        '#!/bin/sh\nfor arg do printf "%s\\n" "$arg"; done\nexit 0\n',
        { mode: 0o755 }
      );
    };

    beforeAll(() => {
      root = mkdtempSync(join(tmpdir(), "dev-null-launcher-"));
      launchers = join(root, "launchers");
      native = join(root, "System32");
      posix = join(root, "msys", "usr", "bin");
      mkdirSync(launchers);
      writeFileSync(join(launchers, "curl"), devNullLauncherScript("curl"), {
        mode: 0o755,
      });
      standIn(native);
      standIn(posix);
      writeFileSync(join(posix, "msys-2.0.dll"), "");
    });

    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
    });

    /** The arguments curl.exe got for `command`, with PATH as `dirs`. */
    const run = (command: string, dirs: string[] = [launchers, native]) => {
      // The system sh looks PATH up on ":", so it is handed the launcher by path.
      const child = spawnSync(
        "/bin/sh",
        ["-c", command.replace(/(^|; )curl(?= |$)/g, '$1"$CURL"')],
        {
          env: {
            CURL: join(launchers, "curl"),
            PATH: dirs.join(";"),
          },
          encoding: "utf8",
        }
      );

      return {
        status: child.status,
        args: child.stdout.split("\n").slice(0, -1),
        stderr: child.stderr,
      };
    };

    it.each([
      [
        `curl -s -o /dev/null -w "%{http_code}" http://localhost:3000`,
        ["-s", "-o", "NUL", "-w", "%{http_code}", "http://localhost:3000"],
      ],
      ["curl --output /dev/null http://x", ["--output", "NUL", "http://x"]],
      ["curl -o/dev/null http://x", ["-oNUL", "http://x"]],
      ["curl -so/dev/null http://x", ["-soNUL", "http://x"]],
      [`curl -s -o "/dev/null" 'http://x'`, ["-s", "-o", "NUL", "http://x"]],
      ["curl -s -o '/dev/null' http://x", ["-s", "-o", "NUL", "http://x"]],
      [
        "curl -sS -D /dev/null -o /dev/null http://x",
        ["-sS", "-D", "NUL", "-o", "NUL", "http://x"],
      ],
      ["curl -d @/dev/null http://x", ["-d", "@NUL", "http://x"]],
      [
        "curl -sSc /dev/null -b/dev/null http://x",
        ["-sSc", "NUL", "-bNUL", "http://x"],
      ],
    ])("hands curl.exe NUL for %s", (command, expected) => {
      expect(run(command)).toMatchObject({ status: 0, args: expected });
    });

    it.each([
      ["curl http://localhost/dev/null", ["http://localhost/dev/null"]],
      [
        `curl -w "wrote to /dev/null: %{http_code}" http://x`,
        ["-w", "wrote to /dev/null: %{http_code}", "http://x"],
      ],
      ["curl -o out.html http://x", ["-o", "out.html", "http://x"]],
      ["curl -o ./dev/null http://x", ["-o", "./dev/null", "http://x"]],
      ["curl -o /dev/nullx http://x", ["-o", "/dev/nullx", "http://x"]],
      ["curl --output=/dev/null http://x", ["--output=/dev/null", "http://x"]],
      ["curl -H X:/dev/null http://x", ["-H", "X:/dev/null", "http://x"]],
      ["curl -HX-Path:/dev/null http://x", ["-HX-Path:/dev/null", "http://x"]],
      ["curl -HXPath/dev/null http://x", ["-HXPath/dev/null", "http://x"]],
      [
        "curl -X POST http://x/dev/null?to=/dev/null",
        ["-X", "POST", "http://x/dev/null?to=/dev/null"],
      ],
      [`curl -d "a b" -d '' http://x`, ["-d", "a b", "-d", "", "http://x"]],
      ["curl", []],
    ])("leaves %s as written", (command, expected) => {
      expect(run(command)).toMatchObject({ status: 0, args: expected });
    });

    it("leaves /dev/null in echo text alone", () => {
      expect(
        run('echo "curl -o /dev/null" /dev/null; curl -o /dev/null http://x')
      ).toMatchObject({
        status: 0,
        args: ["curl -o /dev/null /dev/null", "-o", "NUL", "http://x"],
      });
    });

    it("finds a curl.cmd when there is no curl.exe", () => {
      const scripts = join(root, "Scripts");
      mkdirSync(scripts, { recursive: true });
      writeFileSync(
        join(scripts, "curl.cmd"),
        '#!/bin/sh\nfor arg do printf "cmd:%s\\n" "$arg"; done\n',
        { mode: 0o755 }
      );
      expect(
        run("curl -o /dev/null http://x", [launchers, scripts, native])
      ).toMatchObject({
        status: 0,
        args: ["cmd:-o", "cmd:NUL", "cmd:http://x"],
      });
    });

    it("leaves shell redirects to the shell", () => {
      expect(
        run('curl -o /dev/null http://x >/dev/null 2>&1; echo "exit $?"')
      ).toMatchObject({ status: 0, args: ["exit 0"] });
    });

    it("passes curl.exe's exit status through", () => {
      const failing = join(root, "Failing");
      mkdirSync(failing, { recursive: true });
      writeFileSync(join(failing, "curl.exe"), "#!/bin/sh\nexit 7\n", {
        mode: 0o755,
      });
      expect(
        run("curl -o /dev/null http://x", [launchers, failing]).status
      ).toBe(7);
    });

    it("gives a Cygwin or MSYS curl its arguments as written", () => {
      expect(
        run("curl -s -o /dev/null http://x", [launchers, posix, native])
      ).toMatchObject({
        status: 0,
        args: ["-s", "-o", "/dev/null", "http://x"],
      });
    });

    it("says curl is not found when no curl.exe is on PATH", () => {
      expect(run("curl -o /dev/null http://x", [launchers])).toMatchObject({
        status: 127,
        stderr: "curl: not found\n",
      });
    });
  }
);

describe("devNullShimEnv", () => {
  it("puts the launchers first on the Windows PATH", () => {
    resetDevNullLaunchersForTesting();
    const env = devNullShimEnv({ PATH: "C:/Windows/System32;C:/bin", X: "1" });
    const [first, ...rest] = env.PATH!.split(";");
    expect(first).toMatch(/dev-null/);
    expect(rest).toEqual(["C:/Windows/System32", "C:/bin"]);
    expect(env.X).toBe("1");
    expect(
      spawnSync("sh", ["-n", join(first!, "curl")]).status,
      "the launcher parses"
    ).toBe(0);
  });
});
