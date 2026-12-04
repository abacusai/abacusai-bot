// Writes resources/skills-shipped.json: the sha256 of every version of each
// bundled skill file that a release shipped (tags v1.*) or this checkout
// ships, so a copy the user never edited follows the bundle on launch
// (refreshSeededSkills in skills-service.ts). After changing a skill, run
// pnpm run skills:fingerprints.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const desktop = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const skills = path.join(desktop, "resources", "skills");
const git = (...args) =>
  execFileSync("git", args, {
    cwd: desktop,
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
const lf = (text) => text.replace(/\r\n/g, "\n");
const sha = (text) => createHash("sha256").update(lf(text)).digest("hex");

// Migration 010 folded a one-line description holding ": " in seeded copies.
const BROKEN = /^description:[ \t]+(?!["'>|])(.*(?:: | #).*)$/m;
const folded = (text) => {
  const head = lf(text).match(/^---\n[\s\S]*?\n---[ \t]*(?:\n|$)/)?.[0];
  const match = head?.match(BROKEN);
  if (match == null) return null;
  const line = `description: >-\n  ${match[1].trimEnd()}`;
  return head.replace(BROKEN, () => line) + lf(text).slice(head.length);
};

const shipped = {};
const add = (file, text) => {
  const [id, ...rest] = file.split("/");
  const versions = ((shipped[id] ??= {})[rest.join("/")] ??= new Set());
  for (const version of [text, folded(text)])
    if (version != null) versions.add(sha(version));
};

const prefix = "apps/desktop/resources/skills/";
const tags = git("tag", "-l", "v1.*").split("\n").filter(Boolean);
// A clone without the release tags would forget every version users have.
if (tags.length === 0) throw new Error("no v1.* tags: fetch them first");
for (const tag of tags)
  for (const file of git("ls-tree", "-r", "--full-name", "--name-only", tag)
    .split("\n")
    .filter((name) => name.startsWith(prefix)))
    add(file.slice(prefix.length), git("show", `${tag}:${file}`));
for (const file of fs.readdirSync(skills, { recursive: true }))
  if (fs.statSync(path.join(skills, file)).isFile() && file.includes(path.sep))
    add(
      file.split(path.sep).join("/"),
      fs.readFileSync(path.join(skills, file), "utf8")
    );

const sorted = Object.fromEntries(
  Object.keys(shipped)
    .sort()
    .map((id) => [
      id,
      Object.fromEntries(
        Object.keys(shipped[id])
          .sort()
          .map((file) => [file, [...shipped[id][file]].sort()])
      ),
    ])
);
fs.writeFileSync(
  path.join(desktop, "resources", "skills-shipped.json"),
  `${JSON.stringify(sorted, null, 2)}\n`
);
