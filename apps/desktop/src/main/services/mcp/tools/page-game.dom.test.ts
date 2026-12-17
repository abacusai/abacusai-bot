// @vitest-environment jsdom
/**
 * The game checks' page functions, run in a document. jsdom lays nothing
 * out, so every element is given a box.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  countFrames,
  doubleClickDialogs,
  domState,
  gameProbe,
} from "./page-game";

const box = Element.prototype.getBoundingClientRect;

beforeEach(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const big = this.tagName === "CANVAS" || this.classList.contains("overlay");
    const width = big ? 600 : 100;
    const height = big ? 400 : 30;
    return {
      width,
      height,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
    } as DOMRect;
  };
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  Element.prototype.getBoundingClientRect = box;
  document.body.innerHTML = "";
  document.title = "";
});

describe("doubleClickDialogs", () => {
  it("names a button whose double-click opens its dialog twice", async () => {
    document.body.innerHTML = `<button id="open">Settings</button>`;
    document.getElementById("open")!.addEventListener("click", () => {
      const d = document.createElement("div");
      d.setAttribute("role", "dialog");
      d.textContent = "Settings";
      document.body.append(d);
    });
    expect(await doubleClickDialogs(12)).toEqual(["Settings"]);
  });

  it("names a button whose double-click adds two copies of a modal and its backdrop", async () => {
    document.body.innerHTML = `<button id="open">Book a call</button>`;
    document.getElementById("open")!.addEventListener("click", () => {
      const bd = document.createElement("div");
      bd.className = "overlay backdrop";
      bd.style.cssText = "position:fixed;z-index:40";
      const md = document.createElement("div");
      md.setAttribute("role", "dialog");
      md.textContent = "Pick a time";
      document.body.append(bd, md);
    });
    expect(await doubleClickDialogs(12)).toEqual(["Book a call"]);
  });

  it("says nothing for a modal shown with its backdrop, once", async () => {
    document.body.innerHTML = `<button id="open">Book a call</button><div id="bd" class="overlay" style="position:fixed;z-index:40;display:none"></div><div id="md" role="dialog" aria-modal="true" style="display:none">Pick a time</div>`;
    document.getElementById("open")!.addEventListener("click", () => {
      document.getElementById("bd")!.style.display = "block";
      document.getElementById("md")!.style.display = "block";
    });
    expect(await doubleClickDialogs(12)).toEqual([]);
  });

  it("says nothing when a second press is ignored while it is open", async () => {
    document.body.innerHTML = `<button id="open">Settings</button><dialog id="d">Settings</dialog>`;
    const dialog = document.getElementById("d") as HTMLDialogElement;
    dialog.show = function () {
      this.setAttribute("open", "");
    };
    document.getElementById("open")!.addEventListener("click", () => {
      if (!dialog.hasAttribute("open")) dialog.show();
    });
    expect(await doubleClickDialogs(12)).toEqual([]);
  });

  it("says nothing for buttons that open nothing, or toggle", async () => {
    document.body.innerHTML = `<p id="n">0</p><button id="add">Add</button><button id="menu">Menu</button><nav id="m" hidden role="dialog">Menu</nav>`;
    document.getElementById("add")!.addEventListener("click", () => {
      const n = document.getElementById("n")!;
      n.textContent = String(Number(n.textContent) + 1);
    });
    document.getElementById("menu")!.addEventListener("click", () => {
      const m = document.getElementById("m")!;
      m.hidden = !m.hidden;
    });
    expect(await doubleClickDialogs(12)).toEqual([]);
  });
});

describe("gameProbe and countFrames", () => {
  it("finds the game's canvas", () => {
    document.body.innerHTML = `<canvas id="game"></canvas><p>Score: 0</p>`;
    expect(gameProbe().canvas).not.toBeNull();
  });

  it("counts the page's animation frames from then on", async () => {
    document.body.innerHTML = `<canvas></canvas>`;
    countFrames();
    let n = 0;
    await new Promise<void>((resolve) => {
      const loop = () => {
        if (++n < 5) requestAnimationFrame(loop);
        else resolve();
      };
      requestAnimationFrame(loop);
    });
    const check = window as unknown as {
      __pageCheckRaf: number;
      __pageCheckPaint: () => Promise<void>;
    };
    expect(check.__pageCheckRaf).toBe(5);
    await check.__pageCheckPaint();
    expect(check.__pageCheckRaf).toBe(5);
  });
});

describe("domState", () => {
  it("changes when a player made of page elements moves", () => {
    document.body.innerHTML = `<div id="p" style="left: 0px"></div><p>Score 0</p>`;
    const before = domState();
    document.getElementById("p")!.style.left = "10px";
    expect(domState()).not.toBe(before);
  });
});
