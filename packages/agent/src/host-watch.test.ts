import { afterEach, describe, expect, it, vi } from "vitest";

import { HOST_PID_ENV, processAlive, watchHost } from "./host-watch.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("watchHost", () => {
  it("ends the agent once the app's process is gone, not before", () => {
    vi.useFakeTimers();
    let alive = true;
    const onGone = vi.fn();
    watchHost({
      env: { [HOST_PID_ENV]: "4242" },
      intervalMs: 1000,
      alive: () => alive,
      onGone,
    });

    vi.advanceTimersByTime(5000);
    expect(onGone).not.toHaveBeenCalled();

    alive = false;
    vi.advanceTimersByTime(1000);
    vi.advanceTimersByTime(5000);
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it("does nothing when the desktop named no process", () => {
    vi.useFakeTimers();
    for (const value of [undefined, "", "abc", "0", String(process.pid)]) {
      const alive = vi.fn(() => false);
      const onGone = vi.fn();
      watchHost({
        env: value == null ? {} : { [HOST_PID_ENV]: value },
        intervalMs: 1000,
        alive,
        onGone,
      });
      vi.advanceTimersByTime(5000);
      expect(alive).not.toHaveBeenCalled();
      expect(onGone).not.toHaveBeenCalled();
    }
  });
});

describe("processAlive", () => {
  it("knows this process and not a pid nothing holds", () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(processAlive(2 ** 22 + 12345)).toBe(false);
  });
});
