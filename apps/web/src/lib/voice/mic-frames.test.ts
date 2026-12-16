import { afterEach, expect, it, vi } from "vitest";

import { startMicFrames } from "./mic-frames";

afterEach(() => vi.unstubAllGlobals());
const setup = (fail = false) => {
  const stop = vi.fn();
  const close = vi.fn(async () => {});
  const track = Object.assign(new EventTarget(), {
    stop,
    enabled: true,
    getSettings: () => ({}),
  });
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  vi.stubGlobal("navigator", {
    mediaDevices: { getUserMedia: async () => stream },
  });
  class Context extends EventTarget {
    state = "running";
    close = close;
    createMediaStreamSource() {
      if (fail) throw new Error("setup failed");
      return { connect: vi.fn() };
    }
    createScriptProcessor() {
      return { connect: () => ({ connect: vi.fn() }) };
    }
    createGain() {
      return { gain: { value: 1 } };
    }
  }
  vi.stubGlobal("AudioContext", Context);
  return { stop, close, track };
};
it("closes tracks and context on graph setup failure", async () => {
  const { stop, close } = setup(true);
  await expect(
    startMicFrames(vi.fn(), vi.fn(), new AbortController().signal)
  ).rejects.toThrow("setup failed");
  expect(stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
it.each(["mute", "ended"])(
  "releases the input on %s without another frame",
  async (event) => {
    const { stop, close, track } = setup();
    const lost = vi.fn();
    const mic = await startMicFrames(
      vi.fn(),
      lost,
      new AbortController().signal
    );
    track.dispatchEvent(new Event(event));
    mic.stop();
    expect(lost).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  }
);
