import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

import { withSandboxShim } from "./share-bundle";

// The shim's code as a browser reads it: parsed, not cut out with a pattern.
const SHIM = new JSDOM(withSandboxShim("")).window.document.querySelector(
  "script"
)!.textContent!;

/** A page with the shim run first; `restricted` is the link's frame (storage throws). */
const page = (
  body: string,
  o: { restricted: boolean; nativeSubmit: boolean; url?: string }
): {
  window: Window & typeof globalThis;
  submits: () => number;
  by: () => Array<string | null>;
} => {
  const dom = new JSDOM(`<body>${body}</body>`, {
    runScripts: "outside-only",
    ...(o.url != null ? { url: o.url } : {}),
  });
  const window = dom.window as unknown as Window & typeof globalThis;
  if (o.restricted)
    for (const name of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, name, {
        configurable: true,
        get: () => {
          throw new Error("SecurityError");
        },
      });
  if (!o.nativeSubmit)
    window.HTMLFormElement.prototype.requestSubmit = function () {};
  let count = 0;
  const submitters: Array<string | null> = [];
  window.document.addEventListener("submit", (e) => {
    e.preventDefault();
    count += 1;
    submitters.push((e as SubmitEvent).submitter?.getAttribute("name") ?? null);
  });
  (window as unknown as { eval: (code: string) => void }).eval(SHIM);
  return { window, submits: () => count, by: () => submitters };
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
const FORM = '<form><input name="a"><button>Send</button></form>';

it("submits a form once: where forms work, in the link's frame, and where both fire", async () => {
  for (const o of [
    { restricted: false, nativeSubmit: true },
    { restricted: true, nativeSubmit: false },
    { restricted: true, nativeSubmit: true },
  ]) {
    const { window, submits } = page(FORM, o);
    window.document.querySelector("form")!.requestSubmit();
    await settle();
    expect(submits(), JSON.stringify(o)).toBe(1);
  }
});

it("keeps storage for the visit in the link's frame, and adds no Enter submit a browser would not make", async () => {
  const { window, submits } = page(
    '<form><input name="a"><input name="b"></form>',
    { restricted: true, nativeSubmit: false }
  );
  window.localStorage.setItem("todo", "milk");
  expect(window.localStorage.getItem("todo")).toBe("milk");
  const input = window.document.querySelector("input")!;
  input.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })
  );
  await settle();
  expect(submits()).toBe(0);
});

const enter = (window: Window & typeof globalThis, el: Element): void => {
  el.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })
  );
};
const frame = { restricted: true, nativeSubmit: false };

it("follows the browser's Enter rules: a disabled default button stops it, the default button is the submitter", async () => {
  const off = page(
    '<form><input name="a"><button name="go" disabled>Go</button></form>',
    frame
  );
  enter(off.window, off.window.document.querySelector("input")!);
  await settle();
  expect(off.submits()).toBe(0);

  const two = page(
    '<form><input name="a"><button name="save">Save</button><button name="send">Send</button></form>',
    frame
  );
  enter(two.window, two.window.document.querySelector("input")!);
  await settle();
  expect(two.by()).toEqual(["save"]);
});

it("submits with the latest submitter while one is pending, and not after an invalid field", async () => {
  const two = page(
    '<form><input name="a"><button name="save">Save</button><button name="send">Send</button></form>',
    frame
  );
  enter(two.window, two.window.document.querySelector("input")!);
  const form = two.window.document.querySelector("form")!;
  form.requestSubmit(form.querySelector<HTMLButtonElement>('[name="send"]')!);
  await settle();
  expect(two.by()).toEqual(["send"]);

  const invalid = page(
    '<form><input name="a" required><button name="go">Go</button></form>',
    frame
  );
  invalid.window.document.querySelector("form")!.requestSubmit();
  await settle();
  expect(invalid.submits()).toBe(0);
});

it("adds nothing outside the link's sandboxed frame, even where storage throws", async () => {
  const site = page(FORM, { ...frame, url: "https://example.com/" });
  site.window.document.querySelector("form")!.requestSubmit();
  await settle();
  expect(site.submits()).toBe(0);
});
