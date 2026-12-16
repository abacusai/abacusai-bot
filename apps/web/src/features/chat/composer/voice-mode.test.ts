import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Transport } from "#renderer/data/transport";

import type { ThreadSession } from "../runtime/session";
import { useVoiceMode } from "./voice-mode";

const mocked = vi.hoisted(() => {
  let loaded!: () => void;
  return {
    ready: Promise.resolve(),
    load: () => loaded(),
    reset(this: { ready: Promise<void> }) {
      this.ready = new Promise<void>((resolve) => (loaded = resolve));
    },
    startMicFrames: vi.fn(async () => ({
      echoCancelled: true,
      state: () => "live",
      stop: vi.fn(),
    })),
  };
});
vi.mock("#renderer/data/db/prefs", () => ({ usePrefs: () => ({}) }));
vi.mock("#renderer/lib/voice/mic-frames", () => ({
  startMicFrames: mocked.startMicFrames,
}));
vi.mock("#renderer/lib/voice/model-client", () => ({
  startModelWorker: () => ({
    ready: mocked.ready,
    failed: new Promise(() => {}),
    asr: vi.fn(),
    tts: vi.fn(),
    stop: vi.fn(),
  }),
}));
vi.mock("#renderer/lib/voice/vad", () => ({
  createVad: async () => ({ probability: async () => 0, reset: () => {} }),
}));
vi.mock("#renderer/lib/voice/speak", async (original) => ({
  ...(await original<typeof import("#renderer/lib/voice/speak")>()),
  chooseVoice: async () => "system",
}));
vi.mock("#renderer/lib/voice/whisper", async (original) => ({
  ...(await original<typeof import("#renderer/lib/voice/whisper")>()),
  configureVoice: () => {},
}));
vi.mock("#renderer/data/queries/notices", () => ({
  followNotices: () => new Promise(() => {}),
}));

const subscribable = { subscribe: () => ({ unsubscribe: () => {} }) };
const session = {
  voiceSession: async () => {},
  hostStore: {
    ...subscribable,
    state: {
      messages: [],
      store: {
        ...subscribable,
        state: {
          runs: { active: null, outcomes: [] },
          permissions: { items: [] },
        },
      },
    },
  },
} as unknown as ThreadSession;
const speak = vi.fn();
const permission = vi.fn(async () => true);
const transport = {
  client: { voice: { requestMicrophone: permission, speak } },
} as unknown as Transport;

describe("voice mode starting", () => {
  beforeEach(() => {
    mocked.reset();
    mocked.startMicFrames.mockClear();
    vi.stubGlobal(
      "AudioContext",
      class {
        resume = async () => {};
        close = async () => {};
      }
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("denial spends nothing and never opens the microphone", async () => {
    permission.mockResolvedValueOnce(false);
    const hook = renderHook(() =>
      useVoiceMode({
        session,
        threadId: "denied",
        transport,
        send: vi.fn(),
        steer: vi.fn(),
        decide: vi.fn(),
      })
    );
    await act(async () => hook.result.current.start());
    expect(hook.result.current.error).toBe("permission-denied");
    expect(mocked.startMicFrames).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();
    hook.unmount();
  });
  it("opens the microphone only once the models are ready, as it says Listening", async () => {
    const { result } = renderHook(() =>
      useVoiceMode({
        session,
        threadId: "t1",
        transport,
        send: vi.fn(),
        steer: vi.fn(),
        decide: vi.fn(),
      })
    );
    await act(async () => result.current.start());
    // A first download: the models still load, so no microphone is on yet.
    expect(result.current.state).toBe("starting");
    expect(mocked.startMicFrames).not.toHaveBeenCalled();

    await act(async () => mocked.load());
    expect(mocked.startMicFrames).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe("listening");
    act(() => window.dispatchEvent(new Event("pagehide")));
    expect(result.current.state).toBe("off");
    expect(
      (await mocked.startMicFrames.mock.results[0]!.value).stop
    ).toHaveBeenCalledOnce();
    expect(speak).not.toHaveBeenCalled();
  });
});
