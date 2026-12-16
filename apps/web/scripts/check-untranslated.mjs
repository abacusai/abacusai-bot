#!/usr/bin/env node

/**
 * Every locale translates every en-US string.
 *
 * `sync-locales.js` fills a key a locale lacks with its en-US text, so a new
 * string reaches all 13 languages in English and `--check` stays green: that
 * is how a Spanish sidebar came to read "Rutinas", "Artefactos", "Library",
 * "Settings" (PI-35215). This check fails on any locale string that is still
 * byte-identical to en-US, unless it is listed in untranslated-allowlist.json
 * for that locale: brand and product names (Docker, WhatsApp), URLs and
 * placeholders, and words a language really spells like English ("Workflow"
 * in German).
 *
 * Usage:
 *   node scripts/check-untranslated.mjs          # exit 1 on untranslated strings
 *   node scripts/check-untranslated.mjs --write  # rewrite the allowlist to today's state
 *
 * Only run --write after translating: it accepts every identical string as
 * intended.
 */

import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const LOCALE_DIR = path.join(ROOT, "src/locales");
const ALLOWLIST = path.join(import.meta.dirname, "untranslated-allowlist.json");
const BASE = "en-US.json";

const flatten = (tree, prefix = "", out = new Map()) => {
  for (const [key, value] of Object.entries(tree)) {
    const full = prefix === "" ? key : `${prefix}.${key}`;
    if (typeof value === "string") out.set(full, value);
    else if (value && typeof value === "object") flatten(value, full, out);
  }
  return out;
};

// Placeholders, tags and $t() references are not words; a value with no word
// of three Latin letters outside them ("{{count}}", "—", "OK") has nothing to
// translate. One scan: each token is consumed whole, so its letters never count.
const TOKEN_OR_WORD =
  /\{\{[^}]*\}\}|<\/?\w+\s*\/?>|\$t\([^)]*\)|([A-Za-z]{3})/g;
const hasWords = (value) =>
  [...value.matchAll(TOKEN_OR_WORD)].some((match) => match[1] !== undefined);

export function untranslated(base, locale) {
  const keys = [];
  for (const [key, value] of base) {
    if (hasWords(value) && locale.get(key) === value) keys.push(key);
  }
  return keys;
}

function main() {
  const base = flatten(
    JSON.parse(fs.readFileSync(path.join(LOCALE_DIR, BASE), "utf8"))
  );
  const files = fs
    .readdirSync(LOCALE_DIR)
    .filter((f) => f.endsWith(".json") && f !== BASE)
    .sort();
  const found = {};
  for (const file of files) {
    const locale = flatten(
      JSON.parse(fs.readFileSync(path.join(LOCALE_DIR, file), "utf8"))
    );
    found[file.replace(/\.json$/, "")] = untranslated(base, locale);
  }

  if (process.argv.includes("--write")) {
    fs.writeFileSync(ALLOWLIST, `${JSON.stringify(found, null, 2)}\n`);
    console.log(`[check-untranslated] Wrote ${path.relative(ROOT, ALLOWLIST)}`);
    return;
  }

  const allowed = fs.existsSync(ALLOWLIST)
    ? JSON.parse(fs.readFileSync(ALLOWLIST, "utf8"))
    : {};
  const problems = [];
  for (const [locale, keys] of Object.entries(found)) {
    const ok = new Set(allowed[locale] ?? []);
    for (const key of keys) {
      if (!ok.has(key))
        problems.push(`${locale}: ${key} = ${JSON.stringify(base.get(key))}`);
    }
  }
  if (problems.length > 0) {
    console.error(
      `\n[check-untranslated] ${problems.length} string(s) still in English. Translate them in src/locales/<locale>.json` +
        ` (or, for a brand name or a word the language spells like English, add the key under that locale in scripts/untranslated-allowlist.json):`
    );
    for (const problem of problems.slice(0, 200)) console.error(`  ${problem}`);
    if (problems.length > 200)
      console.error(`  … and ${problems.length - 200} more`);
    process.exit(1);
  }
  console.log(
    "[check-untranslated] Every locale translates every en-US string."
  );
}

if (import.meta.url === `file://${process.argv[1]}`) main();
