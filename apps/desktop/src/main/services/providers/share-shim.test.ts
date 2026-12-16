import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

import { withSandboxShim } from "./share-bundle";

// The shim's code as a browser reads it: parsed, not cut out with a pattern.
const SHIM = new JSDOM(withSandboxShim("")).window.document.querySelector(
  "script"
)!.textContent!;

/** A page with the shim run first: in the link's frame (storage throws) or with the browser's own. */
const page = (restricted: boolean) => {
  const dom = new JSDOM("<body></body>", {
    url: "https://page.test/",
    runScripts: "outside-only",
  });
  const window = dom.window as unknown as Window & typeof globalThis;
  if (restricted)
    for (const name of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, name, {
        configurable: true,
        get: () => {
          throw new Error("SecurityError");
        },
      });
  (window as unknown as { eval: (code: string) => void }).eval(SHIM);
  return window;
};

/** What a page sees doing the same things to a store, mixed and odd names included. */
const trace = (store: Storage): unknown[] => {
  const named = store as unknown as Record<string, unknown>;
  const out: unknown[] = [];
  named.todo = "milk";
  out.push(
    store.getItem("todo"),
    store.length,
    store.key(0),
    Object.keys(store)
  );
  store.setItem("done", "2");
  out.push(named.done, "done" in store);
  delete named.done;
  out.push(store.getItem("done"));
  // Names the prototype has are stored, never shadow it, and are not listed.
  for (const name of ["constructor", "getItem", "length", "key"]) {
    named[name] = "v";
    out.push(store.getItem(name));
  }
  store.setItem("length", "val");
  out.push(
    typeof store.getItem,
    typeof store.key,
    store.length,
    Object.keys(store),
    JSON.stringify(store)
  );
  Object.defineProperty(store, "defined", {
    value: "d",
    configurable: true,
    enumerable: true,
    writable: true,
  });
  out.push(store.getItem("defined"), Object.keys(store));
  store.clear();
  out.push(named.todo, store.length, store.key(0), Object.keys(store));
  return out;
};

it("keeps storage for the visit, behaving as the browser's own however the page uses it", () => {
  const native = page(false);
  const shimmed = page(true);
  expect(shimmed.localStorage).not.toBe(native.localStorage);
  for (const name of ["localStorage", "sessionStorage"] as const) {
    native[name].clear();
    expect(trace(shimmed[name])).toEqual(trace(native[name]));
  }
});

it("never breaks enumeration, even after a definition it cannot keep", () => {
  const store = page(true).localStorage;
  store.setItem("a", "1");
  expect(() =>
    Object.defineProperty(store, "fixed", { value: "x", configurable: false })
  ).toThrow(TypeError);
  expect(Object.keys(store)).toEqual(["a"]);
});

// Review: a comment before the doctype put the shim in front of it, and the
// page fell into quirks mode.
it.each([
  [
    "<!-- build 42 -->\n<!doctype html><html><body>x</body></html>",
    "CSS1Compat",
  ],
  ["<!DOCTYPE html>\n<html><body>x</body></html>", "CSS1Compat"],
  ["<html><body>x</body></html>", "BackCompat"],
])("keeps the page's document mode: %s", (html, mode) => {
  expect(new JSDOM(html).window.document.compatMode).toBe(mode);
  const shimmed = new JSDOM(withSandboxShim(html)).window.document;
  expect(shimmed.compatMode).toBe(mode);
  expect(shimmed.querySelector("script")?.textContent).toBe(SHIM);
});
