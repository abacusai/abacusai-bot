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
  o: { restricted: boolean; nativeSubmit: boolean }
): { window: Window & typeof globalThis; submits: () => number } => {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: "outside-only" });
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
  window.document.addEventListener("submit", (e) => {
    e.preventDefault();
    count += 1;
  });
  (window as unknown as { eval: (code: string) => void }).eval(SHIM);
  return { window, submits: () => count };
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
