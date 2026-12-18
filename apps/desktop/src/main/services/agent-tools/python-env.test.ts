/**
 * The agent shell's Python on a machine without one: when it applies, the
 * pinned build uv installs, one setup shared by concurrent callers, a pinned
 * uv that must match its checksum, failures that name what to fix, and an
 * environment this process never runs (sandboxed commands can write to it).
 */
import fs from "fs";
import os from "os";
import path from "path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execFile: vi.fn(),
  /** The pid each run is given, as the real promisified execFile's `child`. */
  nextPid: 1000,
}));

vi.mock("child_process", async () => {
  const { promisify } = await import("util");
  const execFile = Object.assign(
    (...args: unknown[]): unknown => mocks.execFile(...args),
    {
      [promisify.custom]: (...args: unknown[]): Promise<unknown> => {
        const run = new Promise((resolve, reject) => {
          mocks.execFile(...args, (error: Error | null, out?: unknown) =>
            error == null ? resolve(out) : reject(error)
          );
        });
        return Object.assign(run, { child: { pid: (mocks.nextPid += 1) } });
      },
    }
  );
  return { execFile };
});
vi.mock("../../paths", () => ({ abacusBotHome: (): string => home }));
vi.mock("../../system-network", () => ({
  agentProxyEnv: async (): Promise<Record<string, string>> => ({}),
}));

let home: string;

/** Read each time: a test may stand in for another platform. */
const isWindows = (): boolean => process.platform === "win32";
const envDir = (): string => path.join(home, "shell-python");
const envBin = (): string =>
  path.join(envDir(), isWindows() ? "Scripts" : "bin");
const uvPath = (): string =>
  path.join(
    home,
    "python-runtime",
    "uv",
    "0.12.24",
    isWindows() ? "uv.exe" : "uv"
  );
const MANAGED = "/managed/cpython-3.13.16/bin/python3";

type Machine = {
  /** `${major} ${minor}` of the system Python, or null for none. */
  system: string | null;
  /** A uv step fails with this message. */
  uvError?: { step: string; message: string };
  /** `python install` finishes only once this settles. */
  installGate?: Promise<void>;
  /** What `python find` prints: the base interpreter. */
  base?: string;
};

/** Every uv invocation, as its arguments. */
let uvRuns: string[][];

/** An environment on disk whose pyvenv.cfg names `base`. */
const writeEnv = (base: string): void => {
  fs.mkdirSync(envBin(), { recursive: true });
  fs.writeFileSync(
    path.join(envBin(), isWindows() ? "python.exe" : "python"),
    ""
  );
  fs.writeFileSync(path.join(envDir(), "pyvenv.cfg"), `home = ${base}\n`);
};

const machine = (spec: Machine): void => {
  uvRuns = [];
  mocks.execFile.mockImplementation(
    (
      file: string,
      args: string[],
      _opts: unknown,
      callback: (error: Error | null, out?: unknown) => void
    ) => {
      const ok = (stdout = ""): void => callback(null, { stdout, stderr: "" });
      const fail = (message: string): void => callback(new Error(message));

      if (file === uvPath()) {
        uvRuns.push(args);
        const step = args.slice(0, 2).join(" ");
        if (spec.uvError != null && step.startsWith(spec.uvError.step))
          return fail(spec.uvError.message);
        if (args[0] === "venv") {
          writeEnv(home);
          if (isWindows())
            for (const name of [
              "python.exe",
              "pythonw.exe",
              "pip.exe",
              "pip3.exe",
            ])
              fs.writeFileSync(path.join(envBin(), name), "uv trampoline");
          return ok();
        }
        if (step === "python find") return ok(`${spec.base ?? MANAGED}\n`);
        if (step === "python install" && spec.installGate != null)
          return void spec.installGate.then(() => ok());
        return ok();
      }

      if (args[0] === "-c") {
        if (spec.system == null) return fail(`spawn ${file} ENOENT`);
        return ok(`${spec.system} /usr/bin/${file}\n`);
      }

      if (file === "xcode-select") return ok("/Library/Developer\n");

      return fail(`unexpected command: ${file} ${args.join(" ")}`);
    }
  );
};

/** A uv already downloaded, so a test that is not about the download skips it. */
const haveUv = (): void => {
  fs.mkdirSync(path.dirname(uvPath()), { recursive: true });
  fs.writeFileSync(uvPath(), "");
};

const load = async (): Promise<typeof import("./python-env")> =>
  await import("./python-env");

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "python-env-"));
  vi.resetModules();
});

afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true });
  mocks.execFile.mockReset();
  vi.unstubAllGlobals();
});

describe("when the shell gets the app's own Python", () => {
  it("not when the system has one that meets the floor", async () => {
    machine({ system: "3 12" });
    const { managedPythonEnv } = await load();

    expect(await managedPythonEnv()).toBeNull();
  });

  it.each([
    ["no Python at all", null],
    ["a Python below the floor", "3 8"],
  ])("with %s, installing the pinned build", async (_label, system) => {
    machine({ system });
    haveUv();
    const { ensureShellPython, managedPythonEnv, MANAGED_PYTHON_VERSION } =
      await load();

    expect(await managedPythonEnv()).toEqual({
      envDir: envDir(),
      binDir: envBin(),
    });
    await ensureShellPython();

    expect(uvRuns).toEqual([
      [
        "python",
        "install",
        MANAGED_PYTHON_VERSION,
        "--no-bin",
        "--no-registry",
      ],
      [
        "python",
        "find",
        "--managed-python",
        "--no-project",
        MANAGED_PYTHON_VERSION,
      ],
      ["venv", "--clear", "--seed", "--python", MANAGED, envDir()],
    ]);
  });
});

describe("the environment", () => {
  it("is never run by this process, only read", async () => {
    machine({ system: null });
    writeEnv(home);
    const { ensureShellPython } = await load();

    await ensureShellPython();

    const ran = mocks.execFile.mock.calls.map(([file]) => String(file));
    expect(ran.some((file) => file.startsWith(envDir()))).toBe(false);
    expect(uvRuns).toEqual([]);
  });

  it("is made again when the interpreter it was made from is gone", async () => {
    machine({ system: null });
    haveUv();
    writeEnv(path.join(home, "gone"));
    const { ensureShellPython } = await load();

    await ensureShellPython();

    expect(uvRuns.at(-1)?.slice(0, 3)).toEqual(["venv", "--clear", "--seed"]);
  });

  it("is set up once for concurrent callers", async () => {
    machine({ system: null });
    haveUv();
    const { ensureShellPython } = await load();

    await Promise.all([
      ensureShellPython(),
      ensureShellPython(),
      ensureShellPython(),
    ]);

    expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1);
    expect(
      uvRuns.filter((args) => args.slice(0, 2).join(" ") === "python install")
    ).toHaveLength(1);
  });
});

describe("a repair, asked for when the environment did not start", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The running platform, as the module reads it when it loads. */
  const onPlatform = (platform: NodeJS.Platform): void => {
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
  };

  /** A base interpreter on disk, as uv installs it on Windows. */
  const windowsBase = (): string => {
    const dir = path.join(home, "python-runtime", "pythons", "cpython-3.13");
    fs.mkdirSync(dir, { recursive: true });
    for (const name of [
      "python.exe",
      "pythonw.exe",
      "python3.dll",
      "python313.dll",
      "vcruntime140.dll",
    ])
      fs.writeFileSync(path.join(dir, name), `base ${name}`);
    fs.writeFileSync(path.join(dir, "LICENSE.txt"), "");
    return path.join(dir, "python.exe");
  };

  const read = (name: string): string =>
    fs.readFileSync(path.join(envBin(), name), "utf8");

  it("on Windows, puts the base interpreter in place of uv's launcher, without running it", async () => {
    onPlatform("win32");
    const base = windowsBase();
    machine({ system: null, base });
    haveUv();
    const { ensureShellPython } = await load();

    await ensureShellPython();
    expect(read("python.exe")).toBe("uv trampoline");

    await ensureShellPython({ repair: true });

    expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(2);
    expect(read("python.exe")).toBe("base python.exe");
    expect(read("pythonw.exe")).toBe("base pythonw.exe");
    for (const dll of ["python3.dll", "python313.dll", "vcruntime140.dll"])
      expect(read(dll)).toBe(`base ${dll}`);
    expect(fs.existsSync(path.join(envBin(), "LICENSE.txt"))).toBe(false);
    // pip's launchers are built like uv's; python -m pip is the same pip.
    for (const pip of ["pip", "pip3"]) {
      expect(fs.existsSync(path.join(envBin(), `${pip}.exe`))).toBe(false);
      expect(read(`${pip}.cmd`)).toBe('@"%~dp0python.exe" -m pip %*\r\n');
    }
    expect(fs.readFileSync(path.join(envDir(), "pyvenv.cfg"), "utf8")).toMatch(
      /^home = /
    );
    const ran = mocks.execFile.mock.calls.map(([file]) => String(file));
    expect(ran.some((file) => file.startsWith(envDir()))).toBe(false);
  });

  it("rebuilds once per run of the app, however many commands ask", async () => {
    onPlatform("win32");
    machine({ system: null, base: windowsBase() });
    haveUv();
    const { ensureShellPython } = await load();

    await ensureShellPython();
    await Promise.all([
      ensureShellPython({ repair: true }),
      ensureShellPython({ repair: true }),
    ]);
    await ensureShellPython({ repair: true });
    await ensureShellPython();

    expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(2);
    expect(read("python.exe")).toBe("base python.exe");
  });

  it("keeps a repaired environment when the app starts again", async () => {
    onPlatform("win32");
    machine({ system: null, base: windowsBase() });
    haveUv();
    await (await load()).ensureShellPython({ repair: true });
    vi.resetModules();
    uvRuns.length = 0;

    await (await load()).ensureShellPython();

    expect(uvRuns).toEqual([]);
    expect(read("python.exe")).toBe("base python.exe");
  });

  it.each(["darwin", "linux"] as const)(
    "on %s, makes it again as uv lays it out",
    async (platform) => {
      onPlatform(platform);
      machine({ system: null });
      haveUv();
      writeEnv(home);
      const { ensureShellPython } = await load();

      await ensureShellPython({ repair: true });

      expect(uvRuns.map((args) => args[0])).toEqual([
        "python",
        "python",
        "venv",
      ]);
      expect(fs.readdirSync(envBin())).toEqual(["python"]);
    }
  );
});

describe("uv itself", () => {
  it("refuses a download that does not match the pinned checksum", async () => {
    machine({ system: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3])))
    );
    const { ensureShellPython } = await load();

    await expect(ensureShellPython()).rejects.toThrow(/checksum/);
    expect(fs.existsSync(uvPath())).toBe(false);
  });
});

describe("failures", () => {
  it("says the download did not get through when offline, and the next caller retries", async () => {
    machine({ system: null });
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed", {
        cause: new Error("net::ERR_INTERNET_DISCONNECTED"),
      });
    });
    vi.stubGlobal("fetch", fetch);
    const { ensureShellPython } = await load();

    await expect(ensureShellPython()).rejects.toThrow(
      /^Could not set up Python: the download did not get through/
    );
    await expect(ensureShellPython()).rejects.toThrow(/did not get through/);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("says the disk is full", async () => {
    machine({
      system: null,
      uvError: {
        step: "python install",
        message: "failed to write file: No space left on device (os error 28)",
      },
    });
    haveUv();
    const { ensureShellPython } = await load();

    await expect(ensureShellPython()).rejects.toThrow(/the disk is full/);
  });

  it("says the download did not get through when uv's own request fails", async () => {
    machine({
      system: null,
      uvError: {
        step: "python install",
        message:
          "Failed to install cpython\n  cause: error sending request for url\n  cause: tcp connect error",
      },
    });
    haveUv();
    const { ensureShellPython } = await load();

    await expect(ensureShellPython()).rejects.toThrow(/did not get through/);
  });
});

describe("the background setup", () => {
  /**
   * Fake timers and real file I/O: time moves on in steps until `check`
   * holds, then well past the last delay, so a try beyond it would show.
   */
  const runUntil = async (check: () => void): Promise<void> => {
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(100);
      check();
    });
    for (let step = 0; step < 20; step += 1)
      await vi.advanceTimersByTimeAsync(100);
    await new Promise((resolve) => setImmediate(resolve));
  };

  /** Only the delays: file I/O and its callbacks run for real. */
  const fakeTimers = (): void => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does nothing until its delay, then sets up once however often it is asked", async () => {
    fakeTimers();
    machine({ system: null });
    haveUv();
    const { warmShellPython } = await load();

    warmShellPython({ delays: [1_000] });
    warmShellPython({ delays: [1_000] });
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(uvRuns).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() =>
      expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1)
    );
    warmShellPython({ delays: [1_000] });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1);
  });

  it("is shared by a command that needs Python while it runs", async () => {
    fakeTimers();
    machine({ system: null });
    haveUv();
    const { ensureShellPython, warmShellPython } = await load();

    warmShellPython({ delays: [0] });
    await vi.advanceTimersByTimeAsync(0);
    await ensureShellPython();

    expect(
      uvRuns.filter((args) => args.slice(0, 2).join(" ") === "python install")
    ).toHaveLength(1);
    expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1);
  });

  it("retries a failed try a bounded number of times, never throwing", async () => {
    fakeTimers();
    machine({ system: null });
    const fetch = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    vi.stubGlobal("fetch", fetch);
    const { warmShellPython } = await load();

    warmShellPython({ delays: [0, 100, 200] });
    await runUntil(() => expect(fetch).toHaveBeenCalledTimes(3));

    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("stops at a failure another try would not fix", async () => {
    fakeTimers();
    machine({
      system: null,
      uvError: {
        step: "python install",
        message: "failed to write file: No space left on device (os error 28)",
      },
    });
    haveUv();
    const { warmShellPython } = await load();

    warmShellPython({ delays: [0, 100, 200] });
    await runUntil(() =>
      expect(
        uvRuns.filter((args) => args.slice(0, 2).join(" ") === "python install")
      ).toHaveLength(1)
    );

    expect(
      uvRuns.filter((args) => args.slice(0, 2).join(" ") === "python install")
    ).toHaveLength(1);
  });

  it("does not start while offline, and tries again later", async () => {
    fakeTimers();
    machine({ system: null });
    haveUv();
    const { warmShellPython } = await load();
    let online = false;

    warmShellPython({ delays: [0, 1_000], canStart: () => online });
    await vi.advanceTimersByTimeAsync(0);
    expect(uvRuns).toEqual([]);

    online = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.waitFor(() =>
      expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1)
    );
  });

  /** The running platform, as the module reads it when it loads. */
  const onPlatform = (platform: NodeJS.Platform): void => {
    vi.spyOn(process, "platform", "get").mockReturnValue(platform);
  };

  it("on Windows, runs uv at idle priority until a command waits on it", async () => {
    fakeTimers();
    onPlatform("win32");
    let release = (): void => {};
    machine({
      system: null,
      installGate: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    haveUv();
    const setPriority = vi.spyOn(os, "setPriority").mockImplementation(() => {
      // Recorded only.
    });
    const { ensureShellPython, warmShellPython } = await load();

    warmShellPython({ delays: [0] });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() =>
      expect(setPriority).toHaveBeenCalledWith(
        mocks.nextPid,
        os.constants.priority.PRIORITY_LOW
      )
    );
    const installPid = mocks.nextPid;

    const command = ensureShellPython();
    expect(setPriority).toHaveBeenLastCalledWith(
      installPid,
      os.constants.priority.PRIORITY_NORMAL
    );
    release();
    await command;

    // What runs after a command joined is left at normal priority.
    expect(
      setPriority.mock.calls.filter(
        ([, priority]) => priority === os.constants.priority.PRIORITY_LOW
      )
    ).toHaveLength(1);
    expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1);
  });

  it.each(["darwin", "linux"] as const)(
    "on %s, never lowers uv's priority, which could not be raised back",
    async (platform) => {
      fakeTimers();
      onPlatform(platform);
      machine({ system: null });
      haveUv();
      const setPriority = vi.spyOn(os, "setPriority");
      const { warmShellPython } = await load();

      warmShellPython({ delays: [0] });
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() =>
        expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1)
      );

      expect(setPriority).not.toHaveBeenCalled();
    }
  );

  it("leaves a command free to set up after the tries ran out", async () => {
    fakeTimers();
    machine({ system: null });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      })
    );
    const { ensureShellPython, warmShellPython } = await load();
    const fetch = vi.mocked(globalThis.fetch);

    warmShellPython({ delays: [0] });
    await runUntil(() => expect(fetch).toHaveBeenCalledTimes(1));
    haveUv();

    await expect(ensureShellPython()).resolves.toBeUndefined();
    expect(uvRuns.filter((args) => args[0] === "venv")).toHaveLength(1);
  });
});
