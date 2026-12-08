/**
 * A kill by name or pattern that would stop the app itself, or a command
 * that drives the app's own debug port, is refused on every OS; the user's
 * own processes (a dev server, a script on the app's bundled Python) are not.
 */
import { describe, expect, it } from "vitest";

import {
  appProcessesIn,
  installRoot,
  type AppProcesses,
  type ProcessRow,
} from "./app-processes.js";
import { judgeCommand } from "./shell-judge.js";

const LINUX: ProcessRow[] = [
  {
    pid: 100,
    name: "abacusai-bot",
    commandLine: "/opt/AbacusAI Bot/abacusai-bot --no-sandbox",
  },
  {
    pid: 101,
    name: "abacusai-bot",
    commandLine:
      "/opt/AbacusAI Bot/abacusai-bot --type=renderer --remote-debugging-port=9333",
  },
  {
    pid: 102,
    name: "abacusai-bot",
    commandLine:
      "/opt/AbacusAI Bot/abacusai-bot /opt/AbacusAI Bot/resources/agent/main.js",
  },
  {
    pid: 103,
    name: "abacusai-bot",
    commandLine:
      "/opt/AbacusAI Bot/abacusai-bot --type=utility --utility-sub-type=network.mojom.NetworkService --lang=en-US --service-sandbox-type=none",
  },
  {
    pid: 104,
    name: "abacusai-bot",
    commandLine:
      "/opt/AbacusAI Bot/abacusai-bot --type=zygote --no-zygote-sandbox",
  },
  // A script the agent ran on the app's own binary, from its shell; it may
  // outlive that shell (nohup), so whoever its parent is now does not matter.
  {
    pid: 501,
    name: "abacusai-bot",
    commandLine: "/opt/AbacusAI Bot/abacusai-bot /home/me/make-doc.cjs",
  },
  // The agent's own code on its binary: still the app.
  {
    pid: 502,
    name: "abacusai-bot",
    commandLine:
      "/opt/AbacusAI Bot/abacusai-bot /opt/AbacusAI Bot/resources/agent/worker.js",
  },
  {
    pid: 200,
    name: "node",
    commandLine: "node /home/me/site/node_modules/.bin/vite --port 5173",
  },
  {
    pid: 201,
    name: "python3",
    commandLine:
      "/opt/AbacusAI Bot/resources/python/bin/python3 /home/me/report.py",
  },
  {
    pid: 202,
    name: "chrome",
    commandLine: "/opt/google/chrome/chrome --remote-debugging-port=9222",
  },
];

const MAC: ProcessRow[] = [
  {
    pid: 300,
    name: "/Applications/AbacusAI Bot.app/Contents/MacOS/AbacusAI Bot",
    commandLine: "/Applications/AbacusAI Bot.app/Contents/MacOS/AbacusAI Bot",
  },
  {
    pid: 301,
    name: "/Applications/AbacusAI Bot.app/Contents/Frameworks/AbacusAI Bot Helper (Renderer).app/Contents/MacOS/AbacusAI Bot Helper (Renderer)",
    commandLine:
      "/Applications/AbacusAI Bot.app/Contents/Frameworks/AbacusAI Bot Helper (Renderer).app/Contents/MacOS/AbacusAI Bot Helper (Renderer) --type=renderer",
  },
];

const WINDOWS: ProcessRow[] = [
  {
    pid: 400,
    name: "AbacusAI Bot.exe",
    commandLine:
      '"C:\\Users\\me\\AppData\\Local\\Programs\\AbacusAI Bot\\AbacusAI Bot.exe" --type=gpu-process',
  },
  { pid: 401, name: "node.exe", commandLine: "node server.js" },
  {
    pid: 402,
    name: "AbacusAI Bot.exe",
    commandLine:
      '"C:\\Users\\me\\AppData\\Local\\Programs\\AbacusAI Bot\\AbacusAI Bot.exe" C:\\Users\\me\\site\\server.cjs',
  },
];

const linux = appProcessesIn(
  LINUX,
  "/opt/AbacusAI Bot",
  [102],
  {},
  "abacusai-bot"
);
const mac = appProcessesIn(
  MAC,
  installRoot(
    "/Applications/AbacusAI Bot.app/Contents/MacOS/AbacusAI Bot",
    true
  ),
  [],
  {},
  "AbacusAI Bot"
);
const windows = appProcessesIn(
  WINDOWS,
  "C:\\Users\\me\\AppData\\Local\\Programs\\AbacusAI Bot",
  [],
  {},
  "AbacusAI Bot"
);

const judged = (command: string, app: AppProcesses) =>
  judgeCommand(command, {
    cwd: "/home/me",
    home: "/home/me",
    platform: "linux",
    shell: "posix",
    app: () => app,
  });

describe("which processes are the app's", () => {
  it("the binary and its helpers from the install folder, never a program the user runs on it", () => {
    expect([...linux.pids]).toEqual([100, 101, 102, 103, 104, 502]);
    expect([...mac.pids]).toEqual([300, 301]);
    expect([...windows.pids]).toEqual([400]);
    expect([...linux.debugPorts]).toEqual([9333]);
  });

  it("knows no app on a plain Node", () => {
    expect(installRoot("/usr/bin/node", false)).toBeNull();
  });
});

describe("a kill that would stop the app", () => {
  it.each([
    ["pkill -f abacusai", linux],
    ["pkill -f 'remote-debugging-port=9333'", linux],
    ["pkill -f resources/agent", linux],
    ["pkill abacusai-bot", linux],
    ["pkill -i ABACUSAI", linux],
    ["killall abacusai-bot", linux],
    ["kill 102", linux],
    ["kill 103", linux],
    ["kill 502", linux],
    ["pkill -f zygote", linux],
    ["pkill -f resources/agent/main.js", linux],
    ["kill -9 100 4242", linux],
    ["pgrep -f 'AbacusAI Bot' | xargs kill", linux],
    ["pkill -f 'AbacusAI Bot Helper'", mac],
    ['taskkill /F /IM "AbacusAI Bot.exe"', windows],
    ["taskkill /IM abacus* /F", windows],
    ["taskkill /PID 400", windows],
    ["pkill AbacusAI", mac],
    ["pkill -x 'AbacusAI Bot'", mac],
    ['taskkill //F //IM "AbacusAI Bot.exe"', windows],
    ["taskkill //PID 400 //F", windows],
    ["powershell -Command \"kill -Name 'AbacusAI Bot' -Force\"", windows],
    ["powershell -Command \"Stop-Process -n 'AbacusAI Bot'\"", windows],
    ['powershell -Command "Stop-Process 400"', windows],
    [
      "powershell -Command \"Stop-Process -Name 'AbacusAI Bot' -Force\"",
      windows,
    ],
    ['powershell -Command "Get-Process AbacusAI* | Stop-Process"', windows],
  ])("refuses %s", (command, app) => {
    const judgement = judged(command, app);
    expect(judgement.verdict).toBe("never");
    expect(judgement.findings.map((f) => f.rule)).toContain("appProcess");
  });

  it.each([
    ["pkill -f vite", linux],
    // The user's script on the app's binary, started from the agent's shell.
    ["kill 501", linux],
    ["pkill -f make-doc", linux],
    // Words only Chromium's helpers carry in their flags.
    ["pkill -f network", linux],
    ["pkill -f utility", linux],
    ["pkill -f NetworkService", linux],
    ["pkill -f report.py", linux],
    ["pkill chrome", linux],
    ["kill 200", linux],
    ["killall node", linux],
    ["pgrep -f abacusai", linux],
    ["pkill abacusai", mac],
    ['powershell -Command "Stop-Process 401"', windows],
    ["taskkill /F /IM node.exe", windows],
    ["taskkill /PID 402 /F", windows],
    ['powershell -Command "Stop-Process -Id 401"', windows],
  ])("lets %s run", (command, app) => {
    expect(judged(command, app).findings.map((f) => f.rule)).not.toContain(
      "appProcess"
    );
  });
});

describe("a long filter", () => {
  it("is judged at once, however many tabs it has", () => {
    const tabs = "\t".repeat(50_000);
    const started = performance.now();
    judged(`taskkill /FI "IMAGENAME eq${tabs}"`, windows);
    judged(`taskkill /IM ${"*".repeat(5_000)}x`, windows);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("still reads IMAGENAME eq <name>", () => {
    expect(
      judged(
        'taskkill /F /FI "IMAGENAME eq AbacusAI Bot.exe"',
        windows
      ).findings.map((f) => f.rule)
    ).toContain("appProcess");
  });
});

describe("the app's own debug ports", () => {
  it.each([
    "curl http://127.0.0.1:9333/json/version",
    "python3 -c \"import websocket; websocket.create_connection('ws://localhost:9333/devtools/browser')\"",
    "npx playwright connect http://[::1]:9333",
  ])("refuses %s", (command) => {
    expect(judged(command, linux).findings.map((f) => f.rule)).toContain(
      "appDebugPort"
    );
  });

  it.each(["curl http://localhost:5173/", "curl http://127.0.0.1:9222/json"])(
    "lets %s run: not the app's",
    (command) => {
      expect(judged(command, linux).findings.map((f) => f.rule)).not.toContain(
        "appDebugPort"
      );
    }
  );
});

describe("the refusal for a command that is never run", () => {
  it.each(["rm -rf ~", "rm -rf /", ":(){ :|:& };:", "pkill abacusai-bot"])(
    "for %s, says it can't be done and why, and hands nobody the command",
    async (command) => {
      const { neverMessage } = await import("./shell-judge.js");
      // The home as this machine spells it: the judge resolves paths by the
      // host's rules, so a POSIX home never matches on a Windows runner.
      const windowsHost = process.platform === "win32";
      const home = windowsHost ? "C:\\Users\\me" : "/home/me";
      const judgement = judgeCommand(command, {
        cwd: home,
        home,
        platform: windowsHost ? "win32" : "linux",
        shell: "posix",
        app: () => linux,
      });
      expect(judgement.verdict).toBe("never");
      const text = neverMessage(judgement);
      expect(text).toMatch(/^Refused: this command .+\. That is never run/);
      expect(text).toContain("can't be done here and why");
      expect(text).toContain("never give them the command");
      expect(text).not.toMatch(/run it themselves|exact command/);
    }
  );
});

describe("the refusal for stopping the app", () => {
  it("says how to stop the user's own processes, not to hand the user the command", async () => {
    const { neverMessage } = await import("./shell-judge.js");
    const text = neverMessage(judged("pkill abacusai-bot", linux));
    expect(text).toContain("pgrep -fl <pattern>");
    expect(text).not.toContain("run it themselves");
  });
});
