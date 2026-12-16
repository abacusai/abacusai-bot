// @vitest-environment jsdom
/**
 * The click test, run in a document: a control is "may do nothing" only when
 * pressing it changed nothing a person could see or get. jsdom lays nothing
 * out, so every element is given a box.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { lookAtPage, pressControls, withoutListeners } from "./page-look";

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
    expect(result.quiet.map((q) => q.label)).toEqual(["Export", "Settings"]);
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
    expect((await pressControls(12)).quiet).toEqual([]);
  });

  it("presses no more than it is told", async () => {
    document.body.innerHTML = Array.from(
      { length: 20 },
      (_, i) => `<button>b${i}</button>`
    ).join("");
    expect((await pressControls(12)).pressed).toBe(12);
  });
});

describe("withoutListeners", () => {
  it("keeps only the quiet controls nothing listens to, on them or above", async () => {
    // Control 0 has a click listener above it (delegation); control 1 none.
    const send = async (method: string, params?: Record<string, unknown>) => {
      if (method === "Runtime.evaluate") {
        const id = /quiet="(\d)"/.exec(String(params?.expression))![1];
        return { result: { objectId: `chain-${id}` } };
      }
      if (method === "Runtime.getProperties") {
        const id = String(params?.objectId).slice(-1);
        return {
          result: [
            { name: "0", value: { objectId: `el-${id}` } },
            { name: "1", value: { objectId: `parent-${id}` } },
            { name: "length", value: {} },
          ],
        };
      }
      if (method === "DOMDebugger.getEventListeners")
        return {
          listeners:
            params?.objectId === "parent-0"
              ? [{ type: "click" }]
              : [{ type: "scroll" }],
        };
      return {};
    };
    expect(
      await withoutListeners(send, [
        { id: 0, label: "Clear signature" },
        { id: 1, label: "Export" },
      ])
    ).toEqual(["Export"]);
  });
});

describe("lookAtPage", () => {
  afterEach(() => {
    Element.prototype.getBoundingClientRect = box;
    document.body.innerHTML = "";
  });

  it("names a cut-off element by its own words, so two of one class are told apart", () => {
    Element.prototype.getBoundingClientRect = () =>
      ({
        width: 300,
        height: 20,
        top: 0,
        left: 0,
        right: 300,
        bottom: 20,
      }) as DOMRect;
    document.body.innerHTML = `
      <p class="keys" style="opacity: 1">A D move</p>
      <p class="keys" id="cut" style="overflow-x: hidden; opacity: 1">J light, J light, L kick for a starter string</p>`;
    // jsdom lays out no text: nothing is cut by a box above it.
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    const cut = document.getElementById("cut")!;
    Object.defineProperty(cut, "scrollWidth", { value: 420 });
    Object.defineProperty(cut, "clientWidth", { value: 300 });
    expect(lookAtPage().clipped).toEqual([
      'p.keys "J light, J light, L kick for a starter…"',
    ]);
  });
});
