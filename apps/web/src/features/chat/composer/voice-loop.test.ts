/**
 * Voice mode's loop against a scripted microphone, VAD and speech-to-text:
 * what it sends, cancels, says and shows. The voice is a fake that records
 * what it was asked to say.
 */
import { Store } from "@tanstack/react-store";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Transport } from "#renderer/data/transport";
import { FRAME_SAMPLES } from "#renderer/lib/voice/turn-taking";

import type { ThreadSession } from "../runtime/session";
import { MIC_SETTLE_FRAMES, useVoiceMode, type VoiceSent } from "./voice-mode";

interface FakeSpeaker {
  said: string[];
  stopped: boolean;
  playing: boolean;
  first: number | null;
  voice: unknown;
  idle: () => void;
}

const mocked = vi.hoisted(() => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  return {
    deferred,
    p: 0,
    onFrame: null as ((frame: Float32Array) => void) | null,
    /** What each stretch of speech is written down as, in order; "" when empty. */
    heard: [] as (string | Promise<string>)[],
    asrCalls: 0,
    listenReady: Promise.resolve() as Promise<void>,
    voice: "system" as "system" | "app",
    /** The in-app voice's worker breaking. */
    speakFailed: deferred<Error>(),
    speakers: [] as FakeSpeaker[],
  };
});

vi.mock("#renderer/lib/voice/mic-frames", () => ({
  startMicFrames: async (onFrame: (frame: Float32Array) => void) => {
    mocked.onFrame = onFrame;
    return { stop: () => (mocked.onFrame = null) };
  },
}));
vi.mock("#renderer/lib/voice/model-client", () => ({
  startModelWorker: (task: string) =>
    task === "text-to-speech"
      ? {
          ready: Promise.resolve(),
          failed: mocked.speakFailed.promise,
          asr: vi.fn(),
          tts: vi.fn(async () => ({ audio: new Float32Array(1), rate: 16000 })),
          stop: vi.fn(),
        }
      : {
          ready: mocked.listenReady,
          failed: new Promise(() => {}),
          asr: async () => {
            mocked.asrCalls++;
            return (await mocked.heard.shift()) ?? "";
          },
          tts: vi.fn(),
          stop: vi.fn(),
        },
}));
vi.mock("#renderer/lib/voice/vad", () => ({
  createVad: async () => ({
    probability: async () => mocked.p,
    reset: () => {},
  }),
}));
vi.mock("#renderer/lib/voice/speak", async (original) => ({
  ...(await original<typeof import("#renderer/lib/voice/speak")>()),
  chooseVoice: async () => mocked.voice,
  createSpeaker: (voice: unknown) => {
    const speaker: FakeSpeaker = {
      said: [],
      stopped: false,
      playing: false,
      first: null,
      voice,
      idle: () => {},
    };
    mocked.speakers.push(speaker);
    return {
      say: (text: string) => speaker.said.push(text),
      stop: () => {
        speaker.stopped = true;
        speaker.playing = false;
      },
      hold: () => (speaker.playing = false),
      release: () => {},
      busy: () => speaker.playing,
      sounding: () => speaker.playing,
      firstSoundAt: () => speaker.first,
      heard: () => speaker.said.join(" "),
      onIdle: (callback: () => void) => (speaker.idle = callback),
    };
  },
}));
vi.mock("#renderer/lib/voice/whisper", async (original) => ({
  ...(await original<typeof import("#renderer/lib/voice/whisper")>()),
  configureVoice: () => {},
}));
vi.mock("#renderer/data/queries/notices", () => ({
  followNotices: () => new Promise(() => {}),
}));

const thread = () =>
  new Store({
    runs: {
      active: null as { runId: string } | null,
      outcomes: [] as { runId: string }[],
    },
    permissions: { items: [] as unknown[] },
  });
let threadStore = thread();
let host = new Store({
  store: threadStore,
  messages: [] as unknown[],
  outbox: [] as { id: string; runId: string; state: string }[],
});
const cancelRun = vi.fn(async (_runId: string) => {});
const session = () =>
  ({
    get hostStore() {
      return host;
    },
    cancelRun,
  }) as unknown as ThreadSession;
const transport = {} as Transport;

const frames = async (p: number, count: number) => {
  for (let i = 0; i < count; i++) {
    mocked.p = p;
    mocked.onFrame?.(new Float32Array(FRAME_SAMPLES).fill(0.1));
    // Each frame's VAD step is async: let it run before the next.
    await act(async () => {
      for (let tick = 0; tick < 4; tick++) await Promise.resolve();
    });
  }
};
/** The user says something that reads finished: speech, then the pause. */
const speak = async (text: string | Promise<string>) => {
  mocked.heard.push(text);
  await frames(0.9, 4);
  await frames(0.05, 14);
};
const settle = () =>
  act(async () => {
    for (let tick = 0; tick < 20; tick++) await Promise.resolve();
  });

let sent: string[] = [];
/** What each send said the user heard of the reply they cut off. */
let cutOffs: (string | undefined)[] = [];
let nextSend: (text: string) => Promise<VoiceSent>;
const mount = async () => {
  const hook = renderHook(
    ({ threadId }) =>
      useVoiceMode({
        session: session(),
        threadId,
        transport,
        send: (text, cutOff) => {
          sent.push(text);
          cutOffs.push(cutOff);
          return nextSend(text);
        },
      }),
    { initialProps: { threadId: "t1" } }
  );
  await act(async () => hook.result.current.start());
  await settle();
  expect(hook.result.current.state).toBe("listening");
  // The microphone's first moments are not listened to.
  await frames(0.05, MIC_SETTLE_FRAMES);
  return hook;
};
/** Run `runId` going, as a send that started it makes it. */
const started = (messageId: string, runId: string) => {
  nextSend = async () => {
    threadStore.setState((s) => ({
      ...s,
      runs: { ...s.runs, active: { runId } },
    }));
    return { kind: "started", messageId, runId };
  };
};
const userMessage = (id: string, text: string) => ({
  id,
  role: "user",
  parts: [{ type: "text", content: text }],
});

describe("voice mode's loop", () => {
  beforeEach(() => {
    threadStore = thread();
    host = new Store({ store: threadStore, messages: [], outbox: [] });
    cancelRun.mockClear();
    sent = [];
    cutOffs = [];
    mocked.heard = [];
    mocked.asrCalls = 0;
    mocked.speakers = [];
    mocked.voice = "system";
    mocked.listenReady = Promise.resolve();
    mocked.speakFailed = mocked.deferred<Error>();
    nextSend = async () => ({ kind: "not-sent" });
    vi.stubGlobal(
      "AudioContext",
      class {
        resume = async () => {};
        close = async () => {};
      }
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("another chat, or the composer gone, ends voice mode but not the run it started; End cancels it", async () => {
    started("m1", "r1");
    const hook = await mount();
    await speak("Check the build.");
    await settle();
    expect(sent).toEqual(["Check the build."]);
    hook.rerender({ threadId: "t2" });
    await settle();
    expect(hook.result.current.state).toBe("off");
    expect(cancelRun).not.toHaveBeenCalled();
    hook.unmount();
    expect(cancelRun).not.toHaveBeenCalled();

    // The first run ended; a new voice session's own turn.
    threadStore.setState((s) => ({ ...s, runs: { ...s.runs, active: null } }));
    started("m2", "r2");
    const ended = await mount();
    await speak("Check the build.");
    await settle();
    act(() => ended.result.current.stop());
    expect(cancelRun).toHaveBeenCalledWith("r2");
    ended.unmount();
  });

  it("a question card the reply asks is read out, though only the thread's store changed", async () => {
    started("m1", "r1");
    const hook = await mount();
    await speak("Paint the button.");
    await settle();
    host.setState((s) => ({
      ...s,
      messages: [userMessage("m1", "Paint the button.")],
    }));
    threadStore.setState((s) => ({
      ...s,
      permissions: {
        items: [
          {
            id: "q1",
            metadata: {
              abacus: {
                request: {
                  type: "ask_user_question",
                  questions: [
                    {
                      question: "Which color?",
                      header: "Color",
                      multiSelect: false,
                      options: [
                        { label: "Red", description: "" },
                        { label: "Blue", description: "" },
                      ],
                    },
                  ],
                },
              },
            },
          },
        ],
      },
    }));
    await settle();
    expect(mocked.speakers.at(-1)!.said.join(" ")).toContain("Which color?");
    hook.unmount();
  });

  it("a send not confirmed at first that fails later: not left thinking, it says so", async () => {
    nextSend = async () => {
      host.setState((s) => ({
        ...s,
        outbox: [{ id: "m1", runId: "r1", state: "unconfirmed" }],
      }));
      return { kind: "started", messageId: "m1", runId: "r1" };
    };
    const hook = await mount();
    await speak("Check the build.");
    await settle();
    expect(hook.result.current.state).toBe("thinking");
    host.setState((s) => ({
      ...s,
      outbox: [{ id: "m1", runId: "r1", state: "failed" }],
    }));
    await settle();
    expect(hook.result.current.error).toBe("not-sent");
    expect(mocked.speakers.at(-1)!.said).toEqual([
      "Sorry, I couldn't send that.",
    ]);
    act(() => mocked.speakers.at(-1)!.idle());
    await settle();
    expect(hook.result.current.state).toBe("listening");
    hook.unmount();
  });

  it("the in-app voice's worker breaking: said once, and no reply claims to be spoken", async () => {
    mocked.voice = "app";
    started("m1", "r1");
    const hook = await mount();
    mocked.speakFailed.resolve(new Error("the speak worker failed"));
    await settle();
    expect(hook.result.current.error).toBe("voice-lost");
    await speak("Check the build.");
    await settle();
    host.setState((s) => ({
      ...s,
      messages: [
        userMessage("m1", "Check the build."),
        {
          id: "a1",
          role: "assistant",
          parts: [{ type: "text", content: "It passed. All green." }],
        },
      ],
    }));
    await settle();
    expect(hook.result.current.state).not.toBe("speaking");
    expect(mocked.speakers.at(-1)!.said).toEqual([]);
    hook.unmount();
  });

  it("going on before the reply's first sound: the first words are not sent again", async () => {
    started("m1", "r1");
    const hook = await mount();
    await speak("Book a table.");
    await settle();
    started("m2", "r2");
    threadStore.setState((s) => ({ ...s, runs: { ...s.runs, active: null } }));
    await speak("For two people.");
    await settle();
    expect(cancelRun).toHaveBeenCalledWith("r1");
    expect(sent).toEqual(["Book a table.", "For two people."]);
    hook.unmount();
  });

  it("a run the user typed is not cancelled by voice: the turn waits for it", async () => {
    threadStore.setState((s) => ({
      ...s,
      runs: { ...s.runs, active: { runId: "typed" } },
    }));
    started("m1", "r1");
    const hook = await mount();
    await speak("Check the build.");
    await settle();
    expect(cancelRun).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    threadStore.setState((s) => ({ ...s, runs: { ...s.runs, active: null } }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    await settle();
    expect(sent).toEqual(["Check the build."]);
    hook.unmount();
  });

  it("noise written down as no words does not take the floor from the reply", async () => {
    started("m1", "r1");
    const hook = await mount();
    await speak("Check the build.");
    await settle();
    await speak("—");
    await settle();
    expect(cancelRun).not.toHaveBeenCalled();
    hook.unmount();
  });

  it("a model that could not be downloaded says so, not that recording is unavailable", async () => {
    mocked.listenReady = Promise.reject(new Error("download failed"));
    mocked.listenReady.catch(() => {});
    const hook = renderHook(() =>
      useVoiceMode({
        session: session(),
        threadId: "t1",
        transport,
        send: async () => ({ kind: "not-sent" }),
      })
    );
    await act(async () => hook.result.current.start());
    await settle();
    expect(hook.result.current.error).toBe("download-failed");
    hook.unmount();
  });

  it("a cough with a turn in flight, written down after the user spoke again: their new words are still heard", async () => {
    started("m1", "r1");
    const hook = await mount();
    await speak("Check the build.");
    await settle();
    // A cough: nothing at its pause, nothing at its end, the end written down late.
    const late = mocked.deferred<string>();
    mocked.heard.push("", late.promise);
    await frames(0.9, 4);
    await frames(0.05, 14);
    await settle();
    await frames(0.05, 30);
    await settle();
    const before = mocked.asrCalls;
    // The user speaks again while the cough's end is still being written down.
    await frames(0.9, 4);
    late.resolve("");
    await settle();
    mocked.heard.push("Also the tests.");
    await frames(0.05, 14);
    await settle();
    expect(mocked.asrCalls).toBe(before + 1);
    hook.unmount();
  });
  it("talking over the reply at its own loudness: its voice is never a turn, the user's words stop it and are the next turn", async () => {
    started("m1", "r1");
    const hook = await mount();
    await speak("Tell me a story.");
    await settle();
    host.setState((s) => ({
      ...s,
      messages: [
        userMessage("m1", "Tell me a story."),
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: "text",
              content:
                "Once upon a time there was a lighthouse keeper. He lived alone by the sea.",
            },
          ],
        },
      ],
    }));
    await settle();
    const reply = mocked.speakers.at(-1)!;
    expect(reply.said.length).toBeGreaterThan(0);
    reply.playing = true;
    // Its own voice in the microphone, as loud as anything the user says
    // (no echo cancelling): written down, it is its own words, misheard.
    mocked.heard.push("once upon a time there was a light house keeper");
    await frames(0.9, 40);
    await settle();
    expect(reply.stopped).toBe(false);
    // A lone word of it, misheard, is a fragment of it, not the user.
    mocked.heard.push("Like.", "a lamp lighter");
    await frames(0.9, 64);
    await settle();
    expect(reply.stopped).toBe(false);
    expect(cancelRun).not.toHaveBeenCalled();
    // The user, no louder: stop, and a new question.
    mocked.heard.push("Stop. What is two plus two?");
    await frames(0.9, 30);
    await settle();
    expect(reply.stopped).toBe(true);
    expect(cancelRun).toHaveBeenCalledWith("r1");
    expect(hook.result.current.state).toBe("hearing");
    // Their words, from where they cut in, are the next turn.
    threadStore.setState((s) => ({ ...s, runs: { ...s.runs, active: null } }));
    started("m2", "r2");
    mocked.heard.push("Stop. What is two plus two?");
    await frames(0.05, 14);
    await settle();
    expect(sent).toEqual(["Tell me a story.", "Stop. What is two plus two?"]);
    // The model is told what was heard of the reply it cut off.
    expect(cutOffs).toEqual([
      undefined,
      "Once upon a time there was a lighthouse keeper.",
    ]);
    hook.unmount();
  });
  it('only "stop" over the reply: it stops, its run is cancelled, nothing is sent, and it listens', async () => {
    started("m1", "r1");
    const hook = await mount();
    await speak("Tell me a story.");
    await settle();
    host.setState((s) => ({
      ...s,
      messages: [
        userMessage("m1", "Tell me a story."),
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "text", content: "Once upon a time there was a keeper. " },
          ],
        },
      ],
    }));
    await settle();
    const reply = mocked.speakers.at(-1)!;
    reply.playing = true;
    mocked.heard.push("Stop.");
    await frames(0.9, 32);
    await settle();
    expect(reply.stopped).toBe(true);
    expect(cancelRun).toHaveBeenCalledWith("r1");
    mocked.heard.push("Stop.");
    await frames(0.05, 14);
    await settle();
    expect(sent).toEqual(["Tell me a story."]);
    expect(hook.result.current.state).toBe("listening");
    hook.unmount();
  });
});
