import { describe, expect, it } from "vitest";

import { forgetsInput, withSandboxShim } from "./share-bundle";

describe("withSandboxShim", () => {
  it("runs before the page's own scripts and keeps the doctype first", () => {
    const page =
      '<!DOCTYPE html><html><head><script>localStorage.getItem("a")</script></head><body></body></html>';
    const out = withSandboxShim(page);
    expect(out.startsWith("<!DOCTYPE html><script>")).toBe(true);
    expect(out.indexOf("requestSubmit")).toBeLessThan(
      out.indexOf('localStorage.getItem("a")')
    );
    expect(out.endsWith(page.slice("<!DOCTYPE html>".length))).toBe(true);
  });

  it("goes first in a page with no doctype", () => {
    const page = "<p>hi</p>";
    const out = withSandboxShim(page);
    expect(out.startsWith("<script>")).toBe(true);
    expect(out.endsWith("</script><p>hi</p>")).toBe(true);
  });
});

// Mac run: a shared to-do list lost its items on reload; the dialog says so.
it("tells a page that keeps what people type, or sends a form, from one that does neither", () => {
  expect(forgetsInput('<script>localStorage.setItem("todo", x)</script>')).toBe(
    true
  );
  expect(forgetsInput('<form id="contact"><input></form>')).toBe(true);
  expect(forgetsInput('<script>document.createElement("form")</script>')).toBe(
    true
  );
  expect(forgetsInput('<button onclick="count++">+</button>')).toBe(false);
  expect(forgetsInput(withSandboxShim("<p>hi</p>"))).toBe(true);
});
