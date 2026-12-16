import { JSDOM } from "jsdom";
import { expect, it } from "vitest";

import { withSandboxShim } from "./share-bundle";

// The shim's code as a browser reads it: parsed, not cut out with a pattern.
const SHIM = new JSDOM(withSandboxShim("")).window.document.querySelector(
  "script"
)!.textContent!;

/** A page with the shim run first, in the link's frame (storage throws) or not. */
const page = (body: string, restricted: boolean) => {
  const dom = new JSDOM(`<body>${body}</body>`, { runScripts: "outside-only" });
  const window = dom.window as unknown as Window & typeof globalThis;
  if (restricted)
    for (const name of ["localStorage", "sessionStorage"])
      Object.defineProperty(window, name, {
        configurable: true,
        get: () => {
          throw new Error("SecurityError");
        },
      });
  let submits = 0;
  window.document.addEventListener("submit", (e) => {
    e.preventDefault();
    submits += 1;
  });
  (window as unknown as { eval: (code: string) => void }).eval(SHIM);
  return { window, submits: () => submits };
};

// Review: a named property and the methods disagreed (an item set as a
// property read back null; a clear left it readable).
it("keeps storage for the visit, the same entries however the page reads them", () => {
  const { window } = page("", true);
  for (const store of [window.localStorage, window.sessionStorage]) {
    (store as unknown as Record<string, string>).todo = "milk";
    expect(store.getItem("todo")).toBe("milk");
    expect(store.length).toBe(1);
    expect(store.key(0)).toBe("todo");
    expect(Object.keys(store)).toEqual(["todo"]);
    store.setItem("done", "2");
    expect((store as unknown as Record<string, string>).done).toBe("2");
    expect("done" in store).toBe(true);
    delete (store as unknown as Record<string, string>).done;
    expect(store.getItem("done")).toBeNull();
    store.clear();
    expect((store as unknown as Record<string, string>).todo).toBeUndefined();
    expect(store.length).toBe(0);
    expect(store.key(0)).toBeNull();
  }
});

it("submits nothing on a form's behalf, in the link's frame or out of it", async () => {
  for (const restricted of [true, false]) {
    const { window, submits } = page(
      '<form><input name="a"><button>Send</button></form>',
      restricted
    );
    window.HTMLFormElement.prototype.requestSubmit = function () {};
    window.document.querySelector("form")!.requestSubmit();
    window.document
      .querySelector("input")!
      .dispatchEvent(
        new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(submits()).toBe(0);
  }
});
