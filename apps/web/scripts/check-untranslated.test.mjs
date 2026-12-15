import assert from "node:assert/strict";
import { test } from "node:test";

import { untranslated } from "./check-untranslated.mjs";

const map = (entries) => new Map(Object.entries(entries));

test("flags a locale string left identical to en-US", () => {
  const base = map({ "nav.library": "Library", "nav.settings": "Settings" });
  const es = map({ "nav.library": "Library", "nav.settings": "Ajustes" });
  assert.deepEqual(untranslated(base, es), ["nav.library"]);
});

test("ignores values with no words to translate", () => {
  const base = map({
    count: "{{count}}",
    ok: "OK",
    dash: "—",
    tag: "<b>{{n}}</b>",
  });
  assert.deepEqual(untranslated(base, base), []);
});

test("does not count a key the locale lacks (sync-locales owns that)", () => {
  assert.deepEqual(untranslated(map({ a: "Library" }), map({})), []);
});
