import type { QuitGuardWork } from "@abacus-ai/contract/contract/system";
import { describe, expect, it, vi } from "vitest";

import { createQuitGuard } from "./quit-guard";

const helper: QuitGuardWork = {
  sessionId: "helper-1",
  label: "Research prices",
};

const setup = (work: QuitGuardWork[] = []) => {
  const running = { work };
  const quit = vi.fn();
  const published: string[] = [];
  const guard = createQuitGuard({
    work: () => running.work,
    publish: (state) => published.push(state.phase),
    reveal: vi.fn(),
    askNatively: vi.fn(async () => "cancel" as const),
    quit,
    log: () => undefined,
    shownTimeoutMs: 60_000,
    pollMs: 60_000,
  });
  return { guard, quit, published, running };
};

describe("quit guard: every quit while a turn runs", () => {
  it("holds a quit from outside the menu (macOS Dock, AppleScript, Cmd+Q) and asks the same question", () => {
    const t = setup([helper]);
    expect(t.guard.holdQuit()).toBe(true);
    expect(t.guard.state()).toEqual({ phase: "asking", work: [helper] });
    // A second quit while asking: still held, still the one question.
    expect(t.guard.holdQuit()).toBe(true);
    expect(t.published.filter((p) => p === "asking")).toHaveLength(1);
  });

  it("counts a helper chat's turn like any other: the work is what the app reports", () => {
    const t = setup([{ sessionId: "visible", label: "My chat" }, helper]);
    expect(t.guard.holdQuit()).toBe(true);
    expect(t.guard.state()).toMatchObject({ work: [{}, helper] });
  });

  it("lets it go with nothing running, or once Quit anyway was chosen", () => {
    expect(setup().guard.holdQuit()).toBe(false);
    const t = setup([helper]);
    expect(t.guard.holdQuit()).toBe(true);
    t.guard.answer("quit");
    expect(t.quit).toHaveBeenCalledOnce();
    // The quit it let through reaches before-quit again: not held.
    expect(t.guard.holdQuit()).toBe(false);
  });

  it("the menu's Quit asks the same, and a quit it let through is not asked twice", () => {
    const t = setup([helper]);
    t.guard.request();
    expect(t.guard.state().phase).toBe("asking");
    t.guard.answer("quit");
    expect(t.guard.holdQuit()).toBe(false);
    const idle = setup();
    idle.guard.request();
    expect(idle.quit).toHaveBeenCalledOnce();
    expect(idle.guard.holdQuit()).toBe(false);
  });

  it("never holds the OS going down, a signal, or the app's own quit", () => {
    const down = setup([helper]);
    down.guard.release("system shutdown");
    expect(down.guard.holdQuit()).toBe(false);
    const own = setup([helper]);
    own.guard.allow("the renderer crashed");
    expect(own.guard.holdQuit()).toBe(false);
  });

  it("Cancel keeps the app open, and the next quit asks again", () => {
    const t = setup([helper]);
    expect(t.guard.holdQuit()).toBe(true);
    t.guard.answer("cancel");
    expect(t.quit).not.toHaveBeenCalled();
    expect(t.guard.holdQuit()).toBe(true);
  });

  it("a quit let through and then called off (a relaunch stopped it): the next one asks again", () => {
    const t = setup([helper]);
    t.guard.allow("update on quit");
    expect(t.guard.holdQuit()).toBe(false);
    t.guard.calledOff();
    expect(t.guard.holdQuit()).toBe(true);
  });

  it("the OS going down while it asks (or waits): the held quit goes through", () => {
    const asking = setup([helper]);
    expect(asking.guard.holdQuit()).toBe(true);
    asking.guard.release("windows session end");
    expect(asking.quit).toHaveBeenCalledOnce();
    const waiting = setup([helper]);
    waiting.guard.request();
    waiting.guard.answer("wait");
    waiting.guard.release("system shutdown");
    expect(waiting.quit).toHaveBeenCalledOnce();
    // Nothing held: releasing quits nothing by itself.
    const idle = setup([helper]);
    idle.guard.release("system shutdown");
    expect(idle.quit).not.toHaveBeenCalled();
  });
});
