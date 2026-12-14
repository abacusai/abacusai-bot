// @vitest-environment jsdom
/**
 * The click test, run in a document: a control is "may do nothing" only when
 * pressing it changed nothing a person could see or get. jsdom lays nothing
 * out, so every element is given a box.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pressControls } from "./page-look";

const box = Element.prototype.getBoundingClientRect;

describe("pressControls", () => {
  beforeEach(() => {
    Element.prototype.getBoundingClientRect = () =>
      ({
        width: 100,
        height: 30,
        top: 0,
        left: 0,
        right: 100,
        bottom: 30,
      }) as DOMRect;
  });
  afterEach(() => {
    Element.prototype.getBoundingClientRect = box;
    document.body.innerHTML = "";
  });

  it("names only the controls that change nothing", async () => {
    document.body.innerHTML = `
      <p id="out">0</p>
      <button id="add">Add</button>
      <button id="dead">Export</button>
      <a href="#">Settings</a>
      <a href="other.html">About</a>
      <form><input required name="n"><button type="submit">Save</button></form>
      <button id="copy">Copy</button>`;
    document.getElementById("add")!.addEventListener("click", () => {
      document.getElementById("out")!.textContent = "1";
    });
    document.getElementById("copy")!.addEventListener("click", () => {
      void navigator.clipboard?.writeText("x");
      window.print();
    });
    const result = await pressControls(12);
    // A link to another page is not pressed; Save submits (or is refused).
    expect(result.dead).toEqual(["Export", "Settings"]);
    expect(result.pressed).toBe(5);
  });

  it("judges none on a page drawn on a large canvas", async () => {
    document.body.innerHTML = `<canvas></canvas><button>Jump</button>`;
    Element.prototype.getBoundingClientRect = () =>
      ({
        width: 2000,
        height: 2000,
        top: 0,
        left: 0,
        right: 2000,
        bottom: 2000,
      }) as DOMRect;
    expect((await pressControls(12)).dead).toEqual([]);
  });

  it("presses no more than it is told", async () => {
    document.body.innerHTML = Array.from(
      { length: 20 },
      (_, i) => `<button>b${i}</button>`
    ).join("");
    expect((await pressControls(12)).pressed).toBe(12);
  });
});
