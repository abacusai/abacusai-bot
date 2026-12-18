import { spawnSync } from "node:child_process";

import type { BashOperations } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import {
  expandBraces,
  mapTmp,
  windowsShellCommand,
  withWindowsShellWords,
} from "./windows-shell-words.js";

/** The system bash's major version; 0 where there is none (Windows). */
function bashMajor(): number {
  if (process.platform === "win32") return 0;
  const probe = spawnSync("bash", ["-c", "echo ${BASH_VERSINFO[0]}"], {
    encoding: "utf8",
  });
  return Number.parseInt(probe.stdout ?? "", 10) || 0;
}

describe("brace expansion for the Windows shell", () => {
  it.each([
    ["mkdir -p dir/{a,b,c}", "mkdir -p dir/a dir/b dir/c"],
    [
      "mkdir -p app/{src/{core,ui},test} && ls app",
      "mkdir -p app/src/core app/src/ui app/test && ls app",
    ],
    ['mkdir -p "my dir"/{a,b}', 'mkdir -p "my dir"/a "my dir"/b'],
    ['cp "$G/pak."{utoc,ucas} work/', 'cp "$G/pak."utoc "$G/pak."ucas work/'],
    ["cp file{,.bak}", "cp file file.bak"],
    ["mkdir -p 😀/{a,b}", "mkdir -p 😀/a 😀/b"],
    ["for i in {1..3}; do echo $i; done", "for i in 1 2 3; do echo $i; done"],
    ["touch f{01..03}", "touch f01 f02 f03"],
    ["echo {a..c} {5..1..2}", "echo a b c 5 3 1"],
    ["echo {a,b}{1,2}", "echo a1 a2 b1 b2"],
    ["x=$(ls {a,b})", "x=$(ls a b)"],
    [
      "cat > a.txt <<'EOF'\n{x,y}\nEOF\nmkdir {c,d}",
      "cat > a.txt <<'EOF'\n{x,y}\nEOF\nmkdir c d",
    ],
  ])("expands %j", (command, expected) => {
    expect(expandBraces(command)).toBe(expected);
  });

  it.each([
    "echo '{a,b}' \"{a,b}\" \\{a,b\\}",
    "find . -name x -exec rm {} \\;",
    "awk '{print $1}' f",
    'echo "${HOME}" ${x:-y} {a}',
    "x={a,b} env",
    "{ echo a; echo b; }",
    "echo hi # {a,b}",
    "cat <<EOF\n{a,b}\nEOF",
    "echo {a,b",
    "echo 'unclosed {a,b}",
    "seq {1..100000}",
  ])("leaves %j as written", (command) => {
    expect(expandBraces(command)).toBeNull();
  });

  // What bash itself makes of each word, with expansion and without. Only
  // against bash 4 or later: macOS ships 3.2, which has no step ranges or
  // zero padding, and expandBraces follows the bash the model writes for.
  it.skipIf(bashMajor() < 4)("matches bash", () => {
    const words = [
      "dir/{a,b,c}",
      "x/{src/{app,lib},test}/y",
      '"q q"/{a,b}',
      "f{,.bak}",
      "{1..10..3}",
      "{-2..2}",
      "{05..10}",
      "{z..w}",
      "{a,b}{1,2}{x,y}",
      "{a{b,c}",
      "{x{a,b}y}",
      "a{b}c",
      "{a,'b,c'}",
      'pre{a,"b c"}post',
      "{,}",
      "{a..1}",
    ];
    for (const word of words) {
      const command = `printf '%s\\n' ${word}`;
      const expanded = expandBraces(command) ?? command;
      const bash = (script: string) =>
        spawnSync("bash", ["-c", script], { encoding: "utf8" }).stdout;
      expect(bash(`set +B; ${expanded}`), word).toBe(bash(command));
    }
  });
});

const TEMP = "C:\\Users\\ann\\AppData\\Local\\Temp";
const T = "C:/Users/ann/AppData/Local/Temp";
const none = () => false;
const map = (command: string, tempDir = TEMP, cwd = "C:\\work") =>
  mapTmp(command, { cwd, tempDir, exists: none });

describe("/tmp for the Windows shell", () => {
  it.each([
    [
      "cat > /tmp/loadtest.lua <<'EOF'\nprint('/tmp/x')\nEOF",
      `cat > ${T}/loadtest.lua <<'EOF'\nprint('/tmp/x')\nEOF`,
    ],
    ["node /tmp/check.cjs", `node ${T}/check.cjs`],
    ["mkdir -p /tmp/mwb && cd /tmp/mwb", `mkdir -p ${T}/mwb && cd ${T}/mwb`],
    ["ls /tmp", `ls ${T}`],
    ["echo hi > /tmp/x.txt 2>/tmp/err", `echo hi > ${T}/x.txt 2>${T}/err`],
    ['cat "/tmp/a b.txt"', `cat "${T}/a b.txt"`],
    ["cat '/tmp/a'", `cat '${T}/a'`],
    ["cat /tmp/$name.txt", `cat ${T}/$name.txt`],
    ["OUT=/tmp/o.txt make", `OUT=${T}/o.txt make`],
    ["tool --out=/tmp/o.txt", `tool --out=${T}/o.txt`],
    ["grep foo /tmp/log", `grep foo ${T}/log`],
    ["grep -e /tmp /tmp/log", `grep -e /tmp ${T}/log`],
    ["grep -rn -A 3 /tmp src", null],
    ["sed '/tmp/d' /tmp/a", `sed '/tmp/d' ${T}/a`],
    ["awk -f /tmp/p.awk f", `awk -f ${T}/p.awk f`],
    ["rm -rf /tmp/mwb", `rm -rf ${T}/mwb`],
    ["find /tmp -name '*.log'", `find ${T} -name '*.log'`],
    ["x=$(cat /tmp/a) && echo $x", `x=$(cat ${T}/a) && echo $x`],
    [
      "cat > /tmp/t.py <<'EOF'\nopen('/tmp/out.txt', 'w').write(\"x\")\nEOF\npython /tmp/t.py",
      `cat > ${T}/t.py <<'EOF'\nopen('${T}/out.txt', 'w').write("x")\nEOF\npython ${T}/t.py`,
    ],
    [
      "python - <<'EOF'\nimport os\nos.makedirs(\"/tmp/d\", exist_ok=True)\nEOF",
      `python - <<'EOF'\nimport os\nos.makedirs("${T}/d", exist_ok=True)\nEOF`,
    ],
    [
      "python -c \"open('/tmp/x.txt','w')\"",
      `python -c "open('${T}/x.txt','w')"`,
    ],
    [
      'node -e \'require("fs").writeFileSync("/tmp/n.json", "{}")\'',
      `node -e 'require("fs").writeFileSync("${T}/n.json", "{}")'`,
    ],
    [
      "cat > /tmp/w/t.cjs <<EOF\nfs.writeFileSync('/tmp/w/o.json', '$x')\nEOF",
      `cat > ${T}/w/t.cjs <<EOF\nfs.writeFileSync('${T}/w/o.json', '$x')\nEOF`,
    ],
    ["cat > /tmp_check.js", `cat > ${T}/tmp_check.js`],
    [
      "python -c \"open('/tmp_game.js','w')\"",
      `python -c "open('${T}/tmp_game.js','w')"`,
    ],
  ])("maps %j", (command, expected) => {
    expect(map(command)).toBe(expected);
  });

  it.each([
    "echo /tmp/x",
    "printf '%s' /tmp",
    "ssh host 'ls /tmp'",
    "ssh host cat /tmp/x",
    "wsl ls /tmp",
    "docker cp box:/tmp/x out",
    "bash -c 'ls /tmp'",
    "rm -rf /tmp",
    "rm -rf /tmp/",
    "rm -rf /tmp/*",
    "find /tmp -name '*.pyc' -delete",
    "ls /tmpfoo /var/tmp C:/tmp/x ./tmp/x tmp/x",
    'cat "$TMPDIR/x"',
    "cat > deploy.sh <<'EOF'\ncd /tmp && ls\nEOF",
    "cat > run.py <<'EOF'\nopen('/tmp/x')\nEOF",
    "python manage.py --help # /tmp/x",
    "grep -rn '/tmp/' src",
    "git grep -n /tmp",
    "case $f in /tmp/*) echo t;; esac",
    "cat '/tmp/x",
  ])("leaves %j as written", (command) => {
    expect(map(command)).toBeNull();
  });

  it("quotes a temp dir with a space where it lands unquoted", () => {
    const dir = "C:\\Users\\Ann Lee\\AppData\\Local\\Temp";
    expect(map("cat /tmp/a > /tmp/b", dir)).toBe(
      "cat 'C:/Users/Ann Lee/AppData/Local/Temp'/a > 'C:/Users/Ann Lee/AppData/Local/Temp'/b"
    );
    expect(map('cat "/tmp/a"', dir)).toBe(
      'cat "C:/Users/Ann Lee/AppData/Local/Temp/a"'
    );
    // In double quotes, $ and ` keep their letter.
    expect(map('cat "/tmp/a"', "C:\\Users\\a$b\\Temp")).toBe(
      'cat "C:/Users/a\\$b/Temp/a"'
    );
  });

  it("leaves /tmp alone while the drive has a real one", () => {
    const seen: string[] = [];
    const exists = (target: string) => {
      seen.push(target);
      return target === "D:\\tmp";
    };
    expect(
      mapTmp("cat /tmp/x", { cwd: "D:\\proj", tempDir: TEMP, exists })
    ).toBeNull();
    expect(seen).toEqual(["D:\\tmp"]);
    expect(
      mapTmp("cat /tmp/x", { cwd: "C:\\proj", tempDir: TEMP, exists })
    ).toBe(`cat ${T}/x`);
  });

  it("leaves a /tmp_x file that is at the drive's root", () => {
    expect(
      mapTmp("cat /tmp_x.txt", {
        cwd: "C:\\proj",
        tempDir: TEMP,
        exists: (target) => target === "C:\\tmp_x.txt",
      })
    ).toBeNull();
  });
});

describe("a command for the bundled Windows shell", () => {
  it("expands braces, then maps /tmp", () => {
    expect(
      windowsShellCommand("mkdir -p /tmp/w/{a,b}", {
        cwd: "C:\\w",
        tempDir: TEMP,
        exists: none,
      })
    ).toBe(`mkdir -p ${T}/w/a ${T}/w/b`);
  });

  it("is what the operations run only under the bundled shell", async () => {
    const ran: string[] = [];
    const inner: BashOperations = {
      exec: async (command) => {
        ran.push(command);
        return { exitCode: 0 };
      },
    };
    const options = { onData: () => {}, env: { TEMP } };
    await withWindowsShellWords(inner, () => true).exec(
      "mkdir {a,b}",
      "C:\\w",
      options
    );
    await withWindowsShellWords(inner, () => false).exec(
      "mkdir {a,b}",
      "C:\\w",
      options
    );
    expect(ran).toEqual(["mkdir a b", "mkdir {a,b}"]);
  });
});
