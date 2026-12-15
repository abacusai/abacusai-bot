/**
 * The game checks' judgement, with a page faked behind the driver: what is
 * drawn, what keys do, whether the loop runs, what fails. The page functions
 * themselves run in page-game.dom.test.ts and, in a real browser, in the
 * side-by-side driver (bot-work/tools/page-game-proof.mjs).
 */
import { describe, expect, it } from "vitest";

import {
  changed,
  checkGame,
  isBlank,
  type GameDriver,
  type Shot,
} from "./page-game";

const W = 40;
const H = 30;
/** A picture: one colour, with `spots` pixels of another at `at`. */
const picture = (at = 0, spots = 0, bg = 20): Shot => {
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([bg, bg, bg + 10, 255], i * 4);
  for (let i = 0; i < spots; i++)
    data.set([250, 200, 30, 255], ((at + i) % (W * H)) * 4);
  return { width: W, height: H, data };
};

interface FakeGame {
  canvas?: boolean;
  words?: boolean;
  keys?: boolean;
  pointer?: boolean;
  /** Frames change by themselves. */
  animates?: boolean;
  /** A key moves the player. */
  answers?: boolean;
  /** Nothing is ever drawn. */
  blank?: boolean;
  /** rAF calls: running at first, then stop. */
  loop?: "runs" | "stops" | "none";
  /** A key press throws in the page. */
  throwsOnKey?: boolean;
  /** Buttons whose double-click opens two dialogs. */
  doubleDialogs?: string[];
  /** Pictures cannot be taken. */
  noShots?: boolean;
}

const fake = (g: FakeGame): GameDriver => {
  let tick = 0;
  let moved = 0;
  let raf = 0;
  let probes = 0;
  const errors: string[] = [];
  return {
    eval: async <T>(expression: string): Promise<T> => {
      const name = /function (\w+)/.exec(expression)?.[1];
      if (name === "gameProbe")
        return {
          canvas: g.canvas ? { x: 0, y: 0, width: W, height: H } : null,
          canvases: g.canvas ? 1 : 0,
          words: g.words ?? false,
        } as T;
      if (name === "rafCalls") {
        probes++;
        // "stops": counted until the first watch, then never again.
        if (g.loop === "runs" || (g.loop === "stops" && probes <= 1)) raf += 30;
        return raf as T;
      }
      if (name === "domState")
        return `state ${moved} ${g.animates ? tick++ : 0}` as T;
      if (name === "doubleClickDialogs") return (g.doubleDialogs ?? []) as T;
      if (expression === "[scrollX, scrollY]") return [0, 0] as T;
      if (expression === "performance.now()") return 10_000 as T;
      if (expression.includes("document.readyState")) return "complete" as T;
      if (expression === "window.__pageCheckOld = true") return true as T;
      if (name === "countFrames") return undefined as T;
      if (expression.includes("scrollTo(")) return undefined as T;
      throw new Error(`unexpected ${expression.slice(0, 40)}`);
    },
    shot: async () => {
      if (g.noShots) return null;
      if (g.blank) return picture();
      return picture((g.animates ? tick++ * 37 : 0) + moved * 101, 60);
    },
    key: async () => {
      if (g.throwsOnKey && errors.length === 0)
        errors.push(
          "Uncaught TypeError: Cannot read properties of undefined (reading 'x')"
        );
      if (g.answers) moved++;
    },
    click: async () => undefined,
    send: async (method) => {
      if (method === "Runtime.evaluate")
        return { result: { objectId: "list" } };
      if (method === "Runtime.getProperties")
        return { result: [{ name: "0", value: { objectId: "window" } }] };
      if (method === "DOMDebugger.getEventListeners")
        return {
          listeners: [
            ...(g.keys ? [{ type: "keydown" }] : []),
            ...(g.pointer ? [{ type: "pointerdown" }] : []),
          ],
        };
      return {};
    },
    errors: () => errors,
  };
};

/** Load was long enough ago: no wait for RUNNING_AFTER_MS. */
const LOADED = 0;
const kinds = async (g: FakeGame) =>
  (await checkGame(fake(g), LOADED)).map((p) => p.kind);

describe("pictures", () => {
  it("one colour is blank; a few drawn pixels are not", () => {
    expect(isBlank(picture())).toBe(true);
    expect(isBlank(picture(0, 60))).toBe(false);
  });
  it("a moved sprite is a change; the same frame is not", () => {
    expect(changed(picture(0, 60), picture(0, 60))).toBe(false);
    expect(changed(picture(0, 60), picture(101, 60))).toBe(true);
  });
});

describe("checkGame finds", () => {
  it("a canvas that stays blank", async () => {
    expect(
      await kinds({
        canvas: true,
        words: true,
        keys: true,
        blank: true,
        loop: "runs",
      })
    ).toEqual(["game-blank"]);
  });

  it("a game that keys and a click do not change", async () => {
    expect(
      await kinds({ canvas: true, words: true, keys: true, loop: "runs" })
    ).toEqual(["game-still"]);
  });

  it("a game made of page elements that keys do not change", async () => {
    expect(await kinds({ words: true, keys: true })).toEqual(["game-still"]);
  });

  it("a game that moves on its own with nothing listening to the player", async () => {
    expect(
      await kinds({ canvas: true, words: true, animates: true, loop: "runs" })
    ).toEqual(["game-keys"]);
  });

  it("a loop that stops within 3 seconds with nothing pressed", async () => {
    expect(
      await kinds({
        canvas: true,
        words: true,
        keys: true,
        answers: true,
        loop: "stops",
      })
    ).toEqual(["game-loop"]);
  });

  it("a script that fails while playing", async () => {
    const problems = await checkGame(
      fake({
        canvas: true,
        words: true,
        keys: true,
        answers: true,
        loop: "runs",
        throwsOnKey: true,
      }),
      LOADED
    );
    expect(problems.map((p) => p.kind)).toEqual(["game-error"]);
    expect(problems[0]!.text).toContain("Cannot read properties");
  });

  it("a button whose double-click opens two dialogs, on any page", async () => {
    const problems = await checkGame(
      fake({ doubleDialogs: ["Settings"] }),
      LOADED
    );
    expect(problems.map((p) => p.kind)).toEqual(["double-dialog"]);
    expect(problems[0]!.text).toContain('"Settings"');
  });
});

describe("checkGame says nothing", () => {
  it("on a game that waits for a key and then moves", async () => {
    expect(
      await kinds({
        canvas: true,
        words: true,
        keys: true,
        answers: true,
        loop: "runs",
      })
    ).toEqual([]);
  });

  it("on a game that animates and listens to keys", async () => {
    expect(
      await kinds({
        canvas: true,
        words: true,
        keys: true,
        animates: true,
        answers: true,
        loop: "runs",
      })
    ).toEqual([]);
  });

  it("on a game played with the mouse only", async () => {
    expect(
      await kinds({
        canvas: true,
        words: true,
        pointer: true,
        animates: true,
        loop: "runs",
      })
    ).toEqual([]);
  });

  it("on a page with a moving canvas background and no game words", async () => {
    expect(await kinds({ canvas: true, animates: true, loop: "runs" })).toEqual(
      []
    );
  });

  it("on a page with no canvas, loop or keys", async () => {
    expect(await kinds({ words: true })).toEqual([]);
  });

  it("when no picture can be taken", async () => {
    expect(
      await kinds({
        canvas: true,
        words: true,
        keys: true,
        loop: "runs",
        noShots: true,
      })
    ).toEqual([]);
  });
});
