import { tmpdir } from "node:os";

import { JSDOM } from "jsdom";
import { beforeAll, expect, it } from "vitest";

import { bundleLivePage, bundlePage } from "./share-bundle";

const live = (html: string) => bundleLivePage(html, tmpdir(), (text) => text);

// The shim's code as a browser reads it: parsed, not cut out with a pattern.
let SHIM = "";
beforeAll(async () => {
  const { html } = await live("<!doctype html><script>run()</script>");
  SHIM = new JSDOM(html).window.document.querySelector("script")!.textContent!;
});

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

it("refuses to be frozen, and stays usable after", () => {
  const store = page(true).localStorage;
  store.setItem("a", "1");
  for (const lock of [Object.preventExtensions, Object.seal, Object.freeze])
    expect(() => lock(store)).toThrow(TypeError);
  expect(Object.keys(store)).toEqual(["a"]);
  expect(JSON.stringify(store)).toBe('{"a":"1"}');
  store.setItem("b", "2");
  store.clear();
  expect(store.length).toBe(0);
});

// Review: a comment before the doctype put the shim in front of it (quirks
// mode); a shim before the page's own <head> dropped its attributes and
// became the first script.
it.each([
  [
    "<!-- build 42 -->\n<!doctype html><html><body><script>x()</script></body></html>",
    "CSS1Compat",
  ],
  ['<!DOCTYPE html>\n<html><body onload="x()">x</body></html>', "CSS1Compat"],
  ["<html><body><script>x()</script></body></html>", "BackCompat"],
  ["<body><script>x()</script></body>", "BackCompat"],
])(
  "goes in after the page's first bytes, its mode kept: %s",
  async (html, mode) => {
    const out = (await live(html)).html;
    expect(out).not.toBe(html);
    expect(out.startsWith(html.slice(0, html.indexOf(">") + 1))).toBe(true);
    expect(new JSDOM(out).window.document.compatMode).toBe(mode);
    expect(
      new JSDOM(out).window.document.querySelector("script")?.textContent
    ).toBe(SHIM);
  }
);

it("keeps the page's own <head> and leaves it the first script, once the shim has run", async () => {
  const html =
    '<!doctype html><html><head id="config" data-theme="dark"><script type="application/json">{"a":1}</script></head><body>x</body></html>';
  const out = (await live(html)).html;
  expect(out.replace(SHIM_TAG(out), "")).toBe(html);
  const { document } = new JSDOM(out, { runScripts: "dangerously" }).window;
  expect(document.head.id).toBe("config");
  expect(document.head.dataset.theme).toBe("dark");
  expect(document.scripts).toHaveLength(1);
  expect(JSON.parse(document.scripts[0]!.textContent!)).toEqual({ a: 1 });
});

// Review: a shim on every file changed what the server takes as a page.
it.each([
  ["plain text named .html", "Quarterly figures: <b>up</b> 4%", false],
  [
    "a standalone SVG",
    '<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>',
    true,
  ],
  [
    "a static page",
    "<!doctype html><html><body><p>Hi</p></body></html>",
    false,
  ],
  [
    "a form only in a comment",
    "<!doctype html><body><!-- <form> --><p>Hi</p></body>",
    false,
  ],
])("leaves %s byte for byte", async (_name, html, interactive) => {
  expect(await live(html)).toEqual({ html, interactive });
});

it("reads handlers and forms from the parsed page", async () => {
  for (const html of [
    '<!doctype html><button/onclick="void 0">Go</button>',
    "<!doctype html><form><input></form>",
  ])
    expect((await live(html)).interactive).toBe(true);
});

const SHIM_TAG = (out: string): string => {
  const at = out.indexOf("<script>(function(){");
  return out.slice(at, out.indexOf("</script>", at) + "</script>".length);
};

it("keeps the form fallback out of a saved copy", async () => {
  const html = "<!doctype html><form><button>Add</button></form>";
  expect(await bundlePage(html, tmpdir(), (text) => text)).toBe(html);
});

it("replaces each submit action once with a cancelable event and its submitter", () => {
  const win = page(true);
  const { document } = win;
  document.body.innerHTML = `
    <button form="todo" id="add"><span>Add</span></button>
    <form id="todo"><input id="task"><textarea></textarea>
      <button type="reset"></button><button type="button"></button>
      <input type="submit" id="send">
    </form>`;
  const form = document.forms[0]!;
  const task = document.querySelector("input")!;
  const send = document.querySelector<HTMLInputElement>("#send")!;
  const events: SubmitEvent[] = [];
  document.addEventListener("submit", (event) => {
    events.push(event);
    event.preventDefault();
  });
  const enter = (el: Element) =>
    el.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
  document.querySelector("span")!.click();
  expect(enter(task)).toBe(false);
  expect(enter(document.querySelector("textarea")!)).toBe(true);
  form.querySelectorAll("button").forEach((button) => button.click());
  send.click();
  form.requestSubmit(send);
  form.requestSubmit();
  form.submit();
  expect(events.map((e) => e.submitter?.id ?? null)).toEqual([
    "add",
    "add",
    "send",
    "send",
    null,
    null,
  ]);
  expect(
    events.every((e) => e.cancelable && e.bubbles && e.defaultPrevented)
  ).toBe(true);
  expect(() => form.requestSubmit(form.querySelector("button")!)).toThrow(
    win.TypeError
  );
  const other = document.createElement("button");
  expect(() => form.requestSubmit(other)).toThrow(/Wrong form/);
});

it("validates before submitting, honors opt-outs and respects canceled actions", () => {
  const win = page(false);
  win.document.body.innerHTML = `<form><input required><button>Send</button>
    <button formnovalidate>Skip</button></form>`;
  const form = win.document.forms[0]!;
  const send = form.querySelector("button")!;
  let invalid = 0;
  let submits = 0;
  form.addEventListener("invalid", () => invalid++, true);
  form.addEventListener("submit", () => {
    submits++;
    form.submit();
  });
  send.click();
  form.requestSubmit();
  form.submit();
  expect([invalid, submits]).toEqual([3, 0]);
  form.querySelector<HTMLButtonElement>("[formnovalidate]")!.click();
  form.noValidate = true;
  send.click();
  send.onclick = (event) => event.preventDefault();
  send.click();
  expect([invalid, submits]).toEqual([3, 2]);
});

it("handles dynamically created forms in open shadow roots and implicit Enter rules", () => {
  const win = page(true);
  const root = win.document.body.attachShadow({ mode: "open" });
  root.innerHTML = "<form><input></form>";
  const form = root.querySelector("form")!;
  const submits: SubmitEvent[] = [];
  form.addEventListener("submit", (event) => submits.push(event));
  const enter = () =>
    form.querySelector("input")!.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "Enter",
        composed: true,
        bubbles: true,
        cancelable: true,
      })
    );
  enter();
  form.append(win.document.createElement("input"));
  enter();
  const button = win.document.createElement("button");
  button.disabled = true;
  form.append(button);
  enter();
  button.disabled = false;
  enter();
  expect(submits.map((event) => event.submitter)).toEqual([null, button]);
});
