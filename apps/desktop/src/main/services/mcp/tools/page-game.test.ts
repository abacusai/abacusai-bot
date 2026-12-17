/**
 * The game checks' judgement, with a page faked behind the driver: what is
 * drawn, what keys do, whether the loop runs, what fails. The page functions
 * themselves run in page-game.dom.test.ts and, in a real window, in
 * page-game.electron.test.ts.
 */
import { describe, expect, it } from "vitest";

import {
  changed,
  checkGame,
  isBlank,
  playGame,
  playKeyHandler,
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
  /** A key starts a stopped loop again (an intro waiting for the player). */
  keyRestarts?: boolean;
  /** A key press throws in the page. */
  throwsOnKey?: boolean;
  /** Buttons whose double-click opens two dialogs. */
  doubleDialogs?: string[];
  /** Pictures cannot be taken. */
  noShots?: boolean;
  /** The key listener's source. */
  keySource?: string;
  /** The script fails on every frame, pressed or not. */
  failsEachFrame?: boolean;
}

const fake = (g: FakeGame): GameDriver => {
  let tick = 0;
  let moved = 0;
  let raf = 0;
  let probes = 0;
  let restarted = false;
  const errors: string[] = [];
  const frameError = () => {
    if (g.failsEachFrame)
      errors.push("Uncaught ReferenceError: drawHud is not defined");
  };
  return {
    eval: async <T>(expression: string): Promise<T> => {
      const name = /function (\w+)/.exec(expression)?.[1];
      if (name === "gameProbe")
        return {
          canvas: g.canvas ? { x: 0, y: 0, width: W, height: H } : null,
          canvases: g.canvas ? 1 : 0,
        } as T;
      if (name === "rafCalls") {
        probes++;
        // "stops": counted until the first watch, then never again.
        if (
          g.loop === "runs" ||
          (g.loop === "stops" && probes <= 1) ||
          (g.keyRestarts && restarted)
        )
          raf += 30;
        return raf as T;
      }
      if (name === "domState") {
        frameError();
        return `state ${moved} ${g.animates ? tick++ : 0}` as T;
      }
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
      frameError();
      if (g.noShots) return null;
      if (g.blank) return picture();
      return picture(
        (g.animates || (g.keyRestarts && restarted) ? tick++ * 37 : 0) +
          moved * 101,
        60
      );
    },
    key: async () => {
      restarted = true;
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
            ...(g.keys
              ? [
                  {
                    type: "keydown",
                    handler: {
                      description:
                        g.keySource ??
                        "(e) => { if (e.key === 'ArrowLeft') p.x--; }",
                    },
                  },
                ]
              : []),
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

describe("playKeyHandler", () => {
  it("counts arrows, space, WASD, their key codes, held-key maps, and a source it cannot read", () => {
    for (const src of [
      "(e) => { if (e.key === 'ArrowUp') jump(); }",
      "e => { if (e.code === 'Space') fire(); }",
      "function (e) { keys[e.code] = true; }",
      "e => { if (e.key === 'w') up(); }",
      "e => { if (e.keyCode === 37) left(); }",
      "function (e) { switch (e.which) { case 38: up(); } }",
      "e => { held[e.keyCode] = true; }",
      "function () { [native code] }",
      undefined,
    ])
      expect(playKeyHandler(src)).toBe(true);
  });
  it("does not count other keys, shortcuts, or a handler that names no key", () => {
    for (const src of [
      "(e) => { if (e.key === 'Escape') close(); }",
      "e => { if ((e.ctrlKey || e.metaKey) && e.key === 'k') palette(); }",
      "e => { if ((e.ctrlKey || e.metaKey) && e.key === 's') save(); }",
      "e => { if (e.key === 'Enter') send(); }",
      "document.onkeydown = function (e) { if (e.keyCode == 27) m.hidden = true; }",
      "e => onKey(e)",
    ])
      expect(playKeyHandler(src)).toBe(false);
  });
});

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

  it("a still game after a transient empty idle capture", async () => {
    const driver = fake({ canvas: true, keys: true, loop: "runs" });
    let shots = 0;
    // The first two pictures watch for a running loop. The first idle
    // picture is unavailable, but the next capture succeeds.
    driver.shot = async () => (++shots === 3 ? null : picture(0, 60));
    expect((await checkGame(driver, LOADED)).map((p) => p.kind)).toEqual([
      "game-still",
    ]);
  });

  it("a game whose engine reads keys through its own map, drawing nothing", async () => {
    expect(
      await kinds({
        canvas: true,
        keys: true,
        blank: true,
        loop: "runs",
        keySource:
          "(e) => { const act = keyMap.get(e.key); if (act) held.add(act); }",
      })
    ).toEqual(["game-blank"]);
  });

  it("a loop that stops on its own, which playing neither restarts nor changes", async () => {
    expect(await kinds({ canvas: true, keys: true, loop: "stops" })).toEqual([
      "game-loop",
    ]);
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
    expect(problems[0]!.text).toContain(
      "Pressing Enter made the page's script fail"
    );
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

  it("on a turn-based game: its loop drew it in and stopped, and a move redraws it", async () => {
    expect(
      await kinds({ canvas: true, keys: true, answers: true, loop: "stops" })
    ).toEqual([]);
  });

  it("on an intro that stops its loop until a key starts it again", async () => {
    expect(
      await kinds({
        canvas: true,
        keys: true,
        loop: "stops",
        keyRestarts: true,
      })
    ).toEqual([]);
  });

  it("on a page whose only key listener is a shortcut (Escape closes help)", async () => {
    expect(
      await kinds({
        keys: true,
        loop: "runs",
        keySource: "(e) => { if (e.key === 'Escape') help.hidden = true; }",
      })
    ).toEqual([]);
  });

  it("on an animated canvas that nothing listens to (it could be a background)", async () => {
    expect(
      await kinds({ canvas: true, words: true, animates: true, loop: "runs" })
    ).toEqual([]);
  });

  it("on a page made of elements with a running loop and game keys (a video's Space, a carousel)", async () => {
    expect(await kinds({ keys: true, loop: "runs" })).toEqual([]);
  });

  it("on a page with keys and game words but no canvas and no running loop", async () => {
    expect(await kinds({ words: true, keys: true })).toEqual([]);
  });

  it("about a script failing on every frame, pressed or not, as the play's", async () => {
    expect(
      await kinds({
        canvas: true,
        keys: true,
        answers: true,
        loop: "runs",
        failsEachFrame: true,
      })
    ).toEqual([]);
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

describe("the hand-over of a played game", () => {
  it("does not credit WASD with a late paint from the last arrow", async () => {
    const driver = fake({ canvas: true, keys: true, loop: "runs" });
    let position = 0;
    let painted = 0;
    driver.key = async (code) => {
      if (code === "ArrowRight" || code === "ArrowLeft") painted = ++position;
      if (code === "ArrowDown") position++;
    };
    driver.shot = async () => {
      const frame = picture(painted * 101, 60);
      // The first capture after ArrowDown still shows the preceding frame.
      painted = position;
      return frame;
    };
    const play = await playGame(driver, LOADED);
    expect(play.moved).toEqual(["the arrow keys"]);
    expect(play.startedBy).toBeUndefined();
  });

  it("hands over one line for the user, said whatever was found", async () => {
    const { pageLookLines } = await import("./page-rounds");
    const played =
      "Clicked the game, then pressed Enter, Space, the arrow keys and W, A, S and D. Space and the arrow keys changed the game; Enter and W, A, S and D did nothing.";
    const state = { hash: "", sent: new Set<string>(), rounds: 0 };
    expect(pageLookLines("Snake", [], state, played)).toEqual([
      "",
      `Snake: Game observations: ${played} Summarize the keys tried and their effects in the conversation language.`,
    ]);
    const lines = pageLookLines(
      "Snake",
      [{ kind: "dead", text: 'Pressing "Pause" may do nothing.' }],
      state,
      played
    );
    expect(lines[1]).toContain("in the conversation language");
    expect(lines).toContain('- Pressing "Pause" may do nothing.');
    expect(pageLookLines("Snake", [], state)).toEqual([]);
  });

  it("counts its two rounds per turn: a new turn's first look starts again", async () => {
    const { pageLookLines, startPageLookTurn } = await import("./page-rounds");
    const state = { hash: "", sent: new Set<string>(), rounds: 0 };
    const cut = [{ kind: "cut", text: "The title is cut off." }];
    startPageLookTurn(state, "t1");
    pageLookLines("Page", cut, state);
    pageLookLines("Page", cut, state);
    startPageLookTurn(state, "t1");
    expect(pageLookLines("Page", cut, state).join("\n")).toContain(
      "still not right after two rounds"
    );
    startPageLookTurn(state, "t2");
    const next = pageLookLines("Page", cut, state).join("\n");
    expect(next).toContain("has problems a person would hit");
    expect(next).not.toContain("still");
  });

  it("says which keys changed the game, and what started it moving", async () => {
    const { gamePlayedLine } = await import("./page-game");
    const play = {
      game: true,
      seen: true,
      blank: false,
      animating: false,
      answered: true,
      keys: true,
      pointer: false,
      loopStopped: false,
      playErrors: [],
      errorPresses: [],
      doubleDialogs: [],
    };
    expect(
      gamePlayedLine({ ...play, moved: ["Space", "the arrow keys"] })
    ).toMatch(
      /\. Space and the arrow keys changed the game; Enter and W, A, S and D did nothing\.$/
    );
    expect(
      gamePlayedLine({ ...play, moved: ["Space"], startedBy: "Space" })
    ).toMatch(
      /\. Space started it \(Enter did nothing\), and then it kept moving on its own\.$/
    );
    expect(gamePlayedLine({ ...play, answered: false, moved: [] })).toMatch(
      /, and nothing on screen changed\.$/
    );
    expect(gamePlayedLine({ ...play, game: false })).toBeNull();
  });
});
