/**
 * Voice mode's loop against a scripted microphone, VAD, speech-to-text and
 * talker (the voice layer's model): what it says, which actions it runs on
 * the chat, what it never cancels, and what it shows. The voice is a fake
 * that records what it was asked to say.
 */
import type {
  VoiceTalk,
  VoiceTalkInput,
} from "@abacus-ai/contract/contract/voice";
import type { VoiceSessionRecord } from "@abacus-ai/contract/voice-session";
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
  /** Held: what it is given waits for release. */
  held: boolean;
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
    /** Smart Turn's probability that a turn is finished; null: it never loaded. */
    finished: null as number | null,
    echoCancelled: false,
    /** The user's prefs (cloud hearing). */
    prefs: {} as { voiceCloudHearing?: boolean },
    /** Cloud hearing's answer per call, in order; a Promise to hold it. */
    cloud: [] as (string | Promise<string>)[],
    cloudCalls: 0,
    signals: [] as AbortSignal[],
  };
});

vi.mock("#renderer/data/db/prefs", () => ({ usePrefs: () => mocked.prefs }));
vi.mock("#renderer/lib/voice/mic-frames", () => ({
  startMicFrames: async (onFrame: (frame: Float32Array) => void) => {
    mocked.onFrame = onFrame;
    return {
      echoCancelled: mocked.echoCancelled,
      state: () => "live",
      stop: () => (mocked.onFrame = null),
    };
  },
}));
vi.mock("#renderer/lib/voice/model-client", () => ({
  startModelWorker: (task: string) =>
    task === "turn-end"
      ? {
          ready:
            mocked.finished == null
              ? Promise.reject(new Error("no end-of-turn model"))
              : Promise.resolve(),
          failed: new Promise(() => {}),
          turnEnd: async () => mocked.finished!,
          stop: vi.fn(),
        }
      : task === "text-to-speech"
        ? {
            ready: Promise.resolve(),
            failed: mocked.speakFailed.promise,
            asr: vi.fn(),
            tts: vi.fn(async () => ({
              audio: new Float32Array(1),
              rate: 16000,
            })),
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
      held: false,
      first: null,
      voice,
      idle: () => {},
    };
    mocked.speakers.push(speaker);
    let onIdle = () => {};
    // Its words play until the test says they ended (idle).
    speaker.idle = () => {
      speaker.playing = false;
      onIdle();
    };
    return {
      say: (text: string) => {
        speaker.said.push(text);
        speaker.playing = !speaker.held;
      },
      stop: () => {
        speaker.stopped = true;
        speaker.playing = false;
      },
      hold: () => {
        speaker.held = true;
        speaker.playing = false;
      },
      release: () => {
        speaker.held = false;
        speaker.playing = speaker.said.length > 0;
      },
      duck: () => {},
      busy: () => speaker.playing,
      sounding: () => speaker.playing,
      firstSoundAt: () => speaker.first,
      heard: () => speaker.said.join(" "),
      onIdle: (callback: () => void) => (onIdle = callback),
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
      active: null as { runId: string; startedAt: number } | null,
      outcomes: [] as { runId: string; kind: string; endedAt: number }[],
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
let voiceRecords: VoiceSessionRecord[] = [];
const session = () =>
  ({
    get hostStore() {
      return host;
    },
    cancelRun,
    voiceSession: async (record: VoiceSessionRecord) => {
      voiceRecords.push(record);
    },
  }) as unknown as ThreadSession;

/**
 * The talker: each call takes the next scripted reply. A reply given as a
 * promise stays open until it resolves (or the call is aborted).
 */
const talker = {
  replies: [] as (VoiceTalk[] | Promise<VoiceTalk[]>)[],
  calls: [] as VoiceTalkInput[],
  aborted: 0,
};
const say = (text: string): VoiceTalk[] => [
  { type: "text", text },
  { type: "end", credits: 0.04 },
];
const act_ = (name: string, args: Record<string, string> = {}): VoiceTalk[] => [
  { type: "action", id: `${name}-${talker.calls.length}`, name, args },
  { type: "end", credits: 0.04 },
];
const account = vi.fn(async () => ({
  plan: "Pro",
  credits_granted: 20000,
  credits_used: 7650.4,
}));
const transport = {
  client: {
    voice: {
      requestMicrophone: async () => true,
      hear: async (_input: unknown, { signal }: { signal: AbortSignal }) => {
        mocked.signals.push(signal);
        mocked.cloudCalls++;
        return { text: await (mocked.cloud.shift() ?? ""), credits: 0.01 };
      },
      converse: async (
        input: VoiceTalkInput,
        { signal }: { signal: AbortSignal }
      ) => {
        talker.calls.push(structuredClone(input));
        const next = talker.replies.shift() ?? say("Okay.");
        return (async function* () {
          const events = await Promise.race([
            next,
            new Promise<VoiceTalk[]>((resolve) =>
              signal.addEventListener("abort", () => {
                talker.aborted++;
                resolve([]);
              })
            ),
          ]);
          for (const event of events) {
            if (signal.aborted) return;
            yield event;
          }
        })();
      },
    },
    account: { abacus: account },
  },
} as unknown as Transport;

const frames = async (p: number, count: number, level = 0.1) => {
  for (let i = 0; i < count; i++) {
    mocked.p = p;
    mocked.onFrame?.(new Float32Array(FRAME_SAMPLES).fill(level));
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
    for (let tick = 0; tick < 40; tick++) await Promise.resolve();
  });

let sent: string[] = [];
let steered: string[] = [];
let decided: boolean[] = [];
let nextSend: (text: string) => Promise<VoiceSent>;
const mount = async () => {
  const hook = renderHook(
    ({ threadId }) =>
      useVoiceMode({
        session: session(),
        threadId,
        transport,
        send: (text) => {
          sent.push(text);
          return nextSend(text);
        },
        steer: async (text) => {
          steered.push(text);
          return true;
        },
        decide: async (_key, text) => {
          decided.push(!/^deny/i.test(text));
          return true;
        },
      }),
    { initialProps: { threadId: "t1" } }
  );
  await act(async () => hook.result.current.start());
  await settle();
  expect(hook.result.current.state).toBe(
    threadStore.state.permissions.items.length ? "speaking" : "listening"
  );
  // The microphone's first moments are not listened to.
  await frames(0.05, MIC_SETTLE_FRAMES);
  return hook;
};
/** Run `runId` going, as a send that started it makes it. */
const started = (messageId: string, runId: string) => {
  nextSend = async () => {
    threadStore.setState((s) => ({
      ...s,
      runs: { ...s.runs, active: { runId, startedAt: Date.now() } },
    }));
    return { kind: "started", messageId, runId };
  };
};
const ends = (runId: string, kind = "success") =>
  threadStore.setState((s) => ({
    ...s,
    runs: {
      active: null,
      outcomes: [...s.runs.outcomes, { runId, kind, endedAt: Date.now() }],
    },
  }));
/** What the talker's last call was told, as one text. */
const lastCall = () => JSON.stringify(talker.calls.at(-1));

describe("voice mode's loop", () => {
  beforeEach(() => {
    threadStore = thread();
    host = new Store({ store: threadStore, messages: [], outbox: [] });
    cancelRun.mockClear();
    account.mockClear();
    sent = [];
    voiceRecords = [];
    steered = [];
    decided = [];
    talker.replies = [];
    talker.calls = [];
    talker.aborted = 0;
    mocked.heard = [];
    mocked.asrCalls = 0;
    mocked.prefs = {};
    mocked.cloud = [];
    mocked.cloudCalls = 0;
    mocked.signals = [];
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

  it("keeps faint background out and asks locally about borderline speech", async () => {
    mocked.prefs = { voiceCloudHearing: true };
    const hook = await mount();
    await frames(0.99, 10, 0.004);
    await frames(0.05, 14);
    expect(mocked.asrCalls).toBe(0);
    mocked.heard.push("Build a calculator.");
    await frames(0.98, 4, 0.012);
    await frames(0.05, 14);
    await settle();
    expect(mocked.cloudCalls).toBe(0);
    expect(talker.calls).toEqual([]);
    expect(sent).toEqual([]);
    expect(mocked.speakers.at(-1)?.said).toEqual(["Could you repeat that?"]);
    hook.unmount();
  });

  it("accepts a low, stable phrase locally but asks before starting work", async () => {
    mocked.prefs = { voiceCloudHearing: true };
    const hook = await mount();
    const request = "Build a calculator.";
    mocked.heard.push(request, request);
    talker.replies.push(act_("start_task", { instructions: request }));
    await frames(0.998, 14, 0.0085);
    await frames(0.05, 14, 0);
    await settle();
    expect(mocked.cloudCalls).toBe(0);
    expect(sent).toEqual([]);
    expect(lastCall()).toContain(request);
    expect(mocked.speakers.at(-1)?.said).toEqual([
      "Should I go ahead with that request?",
    ]);
    hook.unmount();
  });

  it.each(["Yes.", "Open my old project."])(
    "never promotes a quiet confirmation or changed phrase (%s)",
    async (live) => {
      const hook = await mount();
      mocked.heard.push(live, live === "Yes." ? live : "Open my new project.");
      await frames(0.998, 14, 0.0085);
      await frames(0.05, 14, 0);
      await settle();
      expect(talker.calls).toEqual([]);
      expect(mocked.speakers.at(-1)?.said).toEqual(["Could you repeat that?"]);
      hook.unmount();
    }
  );

  it("discards a single word decoded from sustained level background sound", async () => {
    const hook = await mount();
    mocked.heard.push("Right", "Right", "Right");
    await frames(0.993, 25, 0.03);
    await frames(0.05, 14, 0);
    await settle();
    expect(mocked.asrCalls).toBe(3);
    expect(talker.calls).toEqual([]);
    expect(mocked.speakers).toEqual([]);
    hook.unmount();
  });

  it("compares live digits with spoken numbers and preserves the final transcript", async () => {
    const hook = await mount();
    mocked.heard.push("Room 23 upstairs", "Show me room twenty three.");
    await frames(0.98, 14);
    await frames(0.05, 14, 0);
    await settle();
    expect(lastCall()).toContain("Show me room twenty three.");
    hook.unmount();
  });

  it("lets a short opening fragment continue across a thinking pause", async () => {
    mocked.finished = 0.95;
    try {
      const hook = await mount();
      await speak("Find");
      await settle();
      expect(talker.calls).toHaveLength(0);
      await speak("Find the train schedule.");
      await settle();
      expect(talker.calls).toHaveLength(1);
      expect(lastCall()).toContain("Find the train schedule.");
      hook.unmount();
    } finally {
      mocked.finished = null;
    }
  });

  it("rejects garbled input before a call and checks streamed output before speech, actions and history", async () => {
    const hook = await mount();
    await speak("Blarp flirp zork baz.");
    await settle();
    expect(talker.calls).toEqual([]);
    expect(mocked.speakers.at(-1)?.said).toEqual(["Could you repeat that?"]);
    await idle();
    talker.replies.push([
      { type: "text", text: "Mer" },
      { type: "text", text: "haba, nasıl yardımcı olabilirim? " },
      ...act_("start_task", { instructions: "Hidden work." }),
    ]);
    await speak("What can you do?");
    await settle();
    expect(talker.calls[0]?.language).toBe("English");
    expect(mocked.speakers.at(-1)?.said).toEqual(["Could you repeat that?"]);
    expect(sent).toEqual([]);
    hook.unmount();
    expect(JSON.stringify(voiceRecords)).not.toContain("Merhaba");
  });

  it("starts a clearly named short build without another yes", async () => {
    started("m", "r");
    talker.replies.push(say("Started."));
    const hook = await mount();
    await speak("Build a calculator.");
    await settle();
    expect(sent).toEqual(["Build a calculator."]);
    expect(mocked.speakers.at(-1)?.said.join(" ")).not.toContain("?");
    hook.unmount();
  });

  it("uses the subject given after a build question without asking again", async () => {
    started("m", "r");
    talker.replies.push(say("What kind of app?"), say("Started."));
    const hook = await mount();
    await speak("Build me an app.");
    await idle();
    await speak("A chess app.");
    await settle();
    expect(sent).toEqual(["Build me an app. A chess app."]);
    hook.unmount();
  });

  it("keeps settled local words when a continuation cancels cloud hearing", async () => {
    mocked.prefs = { voiceCloudHearing: true };
    mocked.cloud.push(new Promise<string>(() => {}), "For two people.");
    const hook = await mount();
    await speak("Book a table.");
    await settle();
    await speak("For two people.");
    await settle();
    expect(talker.calls.at(-1)?.messages.at(-1)?.content).toBe(
      "Book a table. For two people."
    );
    hook.unmount();
  });

  it("withdraws once and queues the remaining pauses in order until first playback completes", async () => {
    const reply = mocked.deferred<VoiceTalk[]>();
    talker.replies.push(new Promise(() => {}), reply.promise, say("Okay."));
    const hook = await mount();
    for (const text of [
      "Book a table.",
      "For two people.",
      "For this evening.",
      "At seven.",
      "Near the lake.",
      "By the park.",
    ]) {
      await speak(text);
      await settle();
    }
    expect(talker.calls).toHaveLength(2);
    expect(talker.aborted).toBe(1);
    reply.resolve(say("I'll check."));
    await settle();
    expect(mocked.speakers.at(-1)?.playing).toBe(true);
    await idle();
    expect(
      talker.calls
        .at(-1)
        ?.messages.filter((m) => m.role === "user")
        .map((m) => m.content)
    ).toEqual([
      "Book a table. For two people.",
      "For this evening. At seven. Near the lake. By the park.",
    ]);
    hook.unmount();
  });

  it("a plain question is answered by the talker and said; nothing goes to the chat", async () => {
    talker.replies.push(say("Canberra. It was built as a compromise."));
    const hook = await mount();
    await speak("What's the capital of Australia?");
    await settle();
    expect(talker.calls[0]!.messages).toEqual([
      { role: "user", content: "What's the capital of Australia?" },
    ]);
    expect(mocked.speakers.at(-1)!.said).toEqual([
      "Canberra.",
      "It was built as a compromise.",
    ]);
    expect(sent).toEqual([]);
    hook.unmount();
  });

  it("the words heard stay in the bar, as sent, until the reply speaks", async () => {
    const open = mocked.deferred<VoiceTalk[]>();
    talker.replies.push(open.promise);
    const hook = await mount();
    await speak("What's the capital of Australia?");
    await settle();
    expect(hook.result.current.state).toBe("thinking");
    expect(hook.result.current.words).toBe("What's the capital of Australia?");
    open.resolve([{ type: "text", text: "Canberra. " }]);
    await settle();
    expect(hook.result.current.words).toBeNull();
    hook.unmount();
  });

  it("keeps a thinking pause when the words and intonation both sound unfinished", async () => {
    mocked.finished = 0.1;
    try {
      const hook = await mount();
      await speak("Find a flight from");
      await frames(0.05, 30);
      await settle();
      expect(talker.calls).toHaveLength(0);
      await frames(0.05, 30);
      await settle();
      expect(talker.calls).toHaveLength(1);
      hook.unmount();
    } finally {
      mocked.finished = null;
    }
  });

  it("limits the wait for unfinished intonation and gives a trailing preposition a shorter extension", async () => {
    talker.replies.push(say("Canberra."));
    mocked.finished = 0.1;
    try {
      const hook = await mount();
      // Reads finished, sounds unfinished: it waits.
      await speak("What's the capital of Australia?");
      await settle();
      expect(talker.calls).toHaveLength(0);
      // A complete question uses the ordinary grace period and reuses
      // the local verdict without another recognition pass.
      await frames(0.05, 24);
      await settle();
      expect(talker.calls).toHaveLength(1);
      // A trailing preposition gets a brief extension even with final intonation.
      act(() => mocked.speakers.at(-1)!.idle());
      await settle();
      mocked.finished = 0.9;
      talker.replies.push(say("Sure, for how many?"));
      await speak("I want to book a table for");
      await settle();
      expect(talker.calls).toHaveLength(1);
      await frames(0.05, 10);
      await settle();
      expect(talker.calls).toHaveLength(2);
      hook.unmount();
    } finally {
      mocked.finished = null;
    }
  });

  it("a session that heard the user leaves a started marker and, at its end, the whole transcript in the chat", async () => {
    talker.replies.push(say("Canberra."));
    const hook = await mount();
    expect(voiceRecords).toEqual([]);
    await speak("What's the capital of Australia?");
    await settle();
    expect(voiceRecords.map((record) => record.phase)).toEqual(["started"]);
    act(() => hook.result.current.stop());
    await settle();
    const ended = voiceRecords.at(-1)!;
    expect(ended).toMatchObject({
      phase: "ended",
      sessionId: voiceRecords[0]!.sessionId,
      startedAt: voiceRecords[0]!.at,
      summary: "What's the capital of Australia?",
      entries: [
        { role: "user", text: "What's the capital of Australia?" },
        { role: "assistant", text: "Canberra." },
      ],
    });
    hook.unmount();
  });

  it("a session where nothing was said leaves nothing in the chat", async () => {
    const hook = await mount();
    act(() => hook.result.current.stop());
    await settle();
    expect(voiceRecords).toEqual([]);
    hook.unmount();
  });

  it("keeps speculative fragments local and out of logs and history", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    mocked.prefs = { voiceCloudHearing: true };
    const hook = await mount();
    mocked.heard.push("discardedSecret");
    await frames(0.9, 4);
    await frames(0.05, 6);
    await settle();
    expect(talker.calls).toHaveLength(0);
    expect(mocked.cloudCalls).toBe(0);
    mocked.heard.push("Tell me about cats.", "Tell me about cats.");
    await frames(0.9, 4);
    await frames(0.05, 14);
    await settle();
    hook.unmount();
    expect(mocked.cloudCalls).toBe(1);
    expect(
      JSON.stringify([talker.calls, voiceRecords, log.mock.calls])
    ).not.toContain("discardedSecret");
    expect(JSON.stringify(log.mock.calls)).not.toContain("Tell me about cats");
    log.mockRestore();
  });

  it("cloud hearing: off, no audio leaves; on, its words win when in time, and Moonshine's are kept when it is late", async () => {
    // Off (the default): the turn is Moonshine's, and nothing is sent.
    let hook = await mount();
    await speak("What is the capital of Peru?");
    await settle();
    expect(mocked.cloudCalls).toBe(0);
    expect(talker.calls.at(-1)!.messages.at(-1)).toMatchObject({
      content: "What is the capital of Peru?",
    });
    hook.unmount();
    // On: Gemini's words are the turn's.
    mocked.prefs = { voiceCloudHearing: true };
    talker.calls = [];
    mocked.cloud.push("What is the capital of Austria?");
    hook = await mount();
    await speak("What is the capital of a stray?");
    await settle();
    expect(mocked.cloudCalls).toBe(1);
    expect(talker.calls.at(-1)!.messages.at(-1)).toMatchObject({
      content: "What is the capital of Austria?",
    });
    hook.unmount();
  });

  it.each(["stop", "speech"])(
    "aborts pending cloud hearing on %s",
    async (reason) => {
      mocked.prefs = { voiceCloudHearing: true };
      const late = mocked.deferred<string>();
      mocked.cloud.push(late.promise);
      const hook = await mount();
      await speak("Start a draft about flowers.");
      await settle();
      expect(mocked.signals[0]?.aborted).toBe(false);
      if (reason === "stop") act(() => hook.result.current.stop());
      else await frames(0.9, 4);
      expect(mocked.signals[0]?.aborted).toBe(true);
      late.resolve("lateSecret");
      await settle();
      expect(talker.calls).toEqual([]);
      hook.unmount();
      expect(JSON.stringify(voiceRecords)).not.toContain("lateSecret");
    }
  );

  it("cloud hearing late: after 1.5 s the turn goes on Moonshine's words", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      mocked.prefs = { voiceCloudHearing: true };
      mocked.cloud.push(new Promise<string>(() => {}));
      const hook = await mount();
      await speak("Tell me a joke about cats.");
      await settle();
      await act(async () => {
        vi.advanceTimersByTime(1600);
      });
      await settle();
      expect(mocked.signals[0]?.aborted).toBe(true);
      expect(talker.calls.at(-1)!.messages.at(-1)).toMatchObject({
        content: "Tell me a joke about cats.",
      });
      hook.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it("work from words that may be misheard waits for a yes: a short turn is asked back, and the yes starts it", async () => {
    started("m1", "r1");
    talker.replies.push(
      act_("start_task", {
        instructions:
          "User asked for an app. Internal notes: choose a framework.",
      }),
      say("A small app, is that right?"),
      act_("start_task", { instructions: "Delete something else." }),
      say("On it.")
    );
    const hook = await mount();
    await speak("Build small app.");
    await settle();
    expect(sent).toEqual([]);
    expect(mocked.speakers.at(-1)?.said).toEqual([
      "Should I go ahead with that request?",
    ]);
    act(() => mocked.speakers.at(-1)!.idle());
    await settle();
    await speak("Yes.");
    await settle();
    expect(sent).toEqual(["Build small app."]);
    expect(talker.calls).toHaveLength(1);
    hook.unmount();
  });

  it("a hand-off starts the work, the talker hears the result, and the task's end is always told", async () => {
    started("m1", "r1");
    talker.replies.push(
      act_("start_task", {
        instructions: "Build a landing page for my bakery.",
      }),
      say("Okay, building your bakery page."),
      say("Your bakery page is done. It's open on the right.")
    );
    const hook = await mount();
    await speak("Build me a landing page for my bakery.");
    await settle();
    expect(sent).toEqual(["Build a landing page for my bakery."]);
    expect(lastCall()).toContain("Started.");
    act(() => mocked.speakers.at(-1)!.idle());
    await settle();
    // The work ends: the talker is told, unasked, and says the outcome.
    host.setState((s) => ({
      ...s,
      messages: [
        {
          id: "a1",
          role: "assistant",
          parts: [
            { type: "text", content: "Built the page with a menu and hours." },
          ],
        },
      ],
    }));
    ends("r1");
    await settle();
    expect(talker.calls.at(-1)!.messages.at(-1)).toMatchObject({
      role: "event",
    });
    expect(talker.calls.at(-1)!.status).not.toContain(
      "Built the page with a menu and hours."
    );
    expect(mocked.speakers.at(-1)!.said).toEqual([
      "Your bakery page is done.",
      "It's open on the right.",
    ]);
    hook.unmount();
  });

  it("how many credits: the account is read and the number goes back to the talker", async () => {
    talker.replies.push(
      act_("get_account"),
      say("You have about twelve thousand credits left.")
    );
    const hook = await mount();
    await speak("How many credits do I have left?");
    await settle();
    expect(account).toHaveBeenCalled();
    expect(talker.calls[1]!.messages.at(-1)).toEqual({
      role: "tool",
      actionId: "get_account-0",
      content: "Plan: Pro. Credits left: 12350 of 20000.",
    });
    // The talker called the action without a word: a stock line said at once.
    expect(mocked.speakers.at(-1)!.said).toEqual([
      "Checking your account.",
      "You have about twelve thousand credits left.",
    ]);
    hook.unmount();
  });

  it("cutting in during a handed-off build stops the speech and the talker's call, never the work", async () => {
    started("m1", "r1");
    const open = mocked.deferred<VoiceTalk[]>();
    talker.replies.push(
      act_("start_task", { instructions: "Build the bakery page." }),
      open.promise
    );
    const hook = await mount();
    await speak("Build the bakery page.");
    await settle();
    // The talker starts talking about it, then the user talks over it.
    open.resolve([
      { type: "text", text: "Okay, building it now. It has a menu. " },
    ]);
    await settle();
    const reply = mocked.speakers.at(-1)!;
    reply.playing = true;
    reply.first = performance.now();
    mocked.heard.push("Make it dark green.");
    await frames(0.9, 30);
    await settle();
    expect(reply.stopped).toBe(true);
    expect(cancelRun).not.toHaveBeenCalled();
    expect(threadStore.state.runs.active?.runId).toBe("r1");
    // The cut reply keeps what was heard; the user's words are the next turn and steer.
    talker.replies.push(
      act_("steer_task", { message: "Make it dark green." }),
      say("Got it.")
    );
    mocked.heard.push("Make it dark green.");
    await frames(0.05, 14);
    await settle();
    expect(lastCall()).toContain("cut off here by the user");
    expect(steered).toEqual(["Make it dark green."]);
    expect(cancelRun).not.toHaveBeenCalled();
    hook.unmount();
  });

  it('"stop the build" is the only way talk stops the work', async () => {
    threadStore.setState((s) => ({
      ...s,
      runs: { ...s.runs, active: { runId: "r1", startedAt: Date.now() } },
    }));
    talker.replies.push(act_("stop_task"), say("Stopped."));
    const hook = await mount();
    await speak("Stop the build.");
    await settle();
    expect(cancelRun).toHaveBeenCalledWith("r1");
    hook.unmount();
  });

  const command = (id: string) => ({
    id,
    metadata: {
      abacus: {
        allowed: ["accept", "reject"],
        request: { type: "run_terminal", command: "pwd", cwd: "/work" },
      },
    },
  });
  const cards = (...items: unknown[]) =>
    threadStore.setState((s) => ({ ...s, permissions: { items } }));
  const idle = async () => {
    act(() => mocked.speakers.at(-1)?.idle());
    await settle();
  };

  it.each(["No.", "Archive it.", "Maybe."])(
    "does not confirm a proposal on %s",
    async (text) => {
      talker.replies.push(
        act_("start_task", { instructions: "Delete it." }),
        act_("start_task", { instructions: "Archive it." })
      );
      const hook = await mount();
      await speak("Delete it.");
      await idle();
      await speak(text);
      await settle();
      expect(sent).toEqual([]);
      hook.unmount();
    }
  );

  it("stops safely at the frame backlog limit", async () => {
    const hook = await mount();
    act(() => {
      for (let i = 0; i < 40; i++)
        mocked.onFrame?.(new Float32Array(FRAME_SAMPLES));
    });
    await settle();
    expect(mocked.onFrame).toBeNull();
    expect(hook.result.current.state).toBe("off");
    expect(sent).toEqual([]);
    hook.unmount();
  });

  it("does not arm a proposal interrupted before playback ends", async () => {
    talker.replies.push(
      act_("start_task", { instructions: "Delete it." }),
      act_("start_task", { instructions: "Delete it." })
    );
    const hook = await mount();
    await speak("Delete it.");
    await settle();
    act(() => hook.result.current.interrupt());
    await settle();
    await speak("Yes.");
    await settle();
    expect(sent).toEqual([]);
    hook.unmount();
  });

  it("a changed negation holds even a long task", async () => {
    mocked.prefs = { voiceCloudHearing: true };
    mocked.cloud.push("Do publish the report.");
    talker.replies.push(
      act_("start_task", { instructions: "Publish the report." })
    );
    const hook = await mount();
    await speak("Do not publish the report.");
    await settle();
    expect(sent).toEqual([]);
    hook.unmount();
  });

  it("announces locally and accepts only a fresh, explicit user approval", async () => {
    talker.replies.push(act_("answer_card", { choice: "Allow" }));
    const hook = await mount();
    cards(command("a"));
    await settle();
    expect(mocked.speakers.at(-1)?.said.join(" ")).toContain("pwd in /work");
    await idle();
    for (const text of [
      "Not allowed.",
      "Blue.",
      "Yes?",
      "Decline.",
      "Allow.",
    ]) {
      await speak(text);
      await settle();
      expect(decided).toEqual([]);
      await idle();
    }
    await speak("I approve this command.");
    await settle();
    expect(decided).toEqual([true]);
    expect(talker.calls).toHaveLength(0);
    hook.unmount();
  });

  it("does not approve a replacement or simultaneous cards", async () => {
    const hook = await mount();
    cards(command("a"));
    await idle();
    const late = mocked.deferred<string>();
    await speak(late.promise);
    cards(command("b"));
    late.resolve("I approve this command.");
    await settle();
    expect(decided).toEqual([]);
    cards(command("a"), command("b"));
    await idle();
    await speak("I approve this command.");
    await settle();
    expect(decided).toEqual([]);
    hook.unmount();
  });

  it("asks again when cloud and local permission words disagree", async () => {
    mocked.prefs = { voiceCloudHearing: true };
    mocked.cloud.push("I approve this command.");
    const hook = await mount();
    cards(command("a"));
    await idle();
    await speak("I disapprove this command.");
    await settle();
    expect(decided).toEqual([]);
    expect(mocked.speakers.at(-1)?.said.join(" ")).toContain("confirm again");
    hook.unmount();
  });

  it("a question card is answered with the option said", async () => {
    talker.replies.push(
      act_("answer_card", { choice: "Blue" }),
      say("Blue it is.")
    );
    threadStore.setState((s) => ({
      ...s,
      permissions: {
        items: [
          {
            id: "q1",
            metadata: {
              abacus: {
                allowed: ["question_answers"],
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
    const hook = await mount();
    // The card was waiting before voice mode: it is told first.
    act(() => mocked.speakers.at(-1)?.idle());
    await settle();
    await speak("Blue.");
    await settle();
    expect(sent).toEqual([]);
    expect(decided).toHaveLength(1);
    expect(talker.calls).toHaveLength(0);
    hook.unmount();
  });

  it("a talker that can't be reached: said, the bar says so, and back to listening", async () => {
    talker.replies.push([{ type: "failed", error: "answered 502" }]);
    const hook = await mount();
    await speak("Hello?");
    await settle();
    expect(hook.result.current.error).toBe("not-sent");
    expect(mocked.speakers.at(-1)!.said).toEqual([
      "Sorry, I couldn't reach the voice just now.",
    ]);
    act(() => mocked.speakers.at(-1)!.idle());
    await settle();
    expect(hook.result.current.state).toBe("listening");
    hook.unmount();
  });

  it("going on before the talker made a sound: one turn, its first words not said twice", async () => {
    const open = mocked.deferred<VoiceTalk[]>();
    talker.replies.push(open.promise, say("A table for two, okay."));
    const hook = await mount();
    await speak("Book a table.");
    await settle();
    await speak("For two people.");
    await settle();
    expect(talker.aborted).toBe(1);
    expect(talker.calls.at(-1)!.messages).toEqual([
      { role: "user", content: "Book a table. For two people." },
    ]);
    hook.unmount();
  });

  it('only "stop" over the talker: it stops, nothing is asked, and it listens', async () => {
    talker.replies.push(say("Once upon a time there was a keeper. "));
    const hook = await mount();
    await speak("Tell me a story.");
    await settle();
    const reply = mocked.speakers.at(-1)!;
    reply.playing = true;
    reply.first = performance.now();
    mocked.heard.push("Stop.");
    await frames(0.9, 32);
    await settle();
    expect(reply.stopped).toBe(true);
    mocked.heard.push("Stop.");
    await frames(0.05, 14);
    await settle();
    expect(talker.calls).toHaveLength(1);
    expect(hook.result.current.state).toBe("listening");
    hook.unmount();
  });

  it("another chat, End, or the composer gone ends voice mode, never the work", async () => {
    started("m1", "r1");
    talker.replies.push(
      act_("start_task", { instructions: "Check the build." })
    );
    const hook = await mount();
    await speak("Check the build.");
    await settle();
    hook.rerender({ threadId: "t2" });
    await settle();
    expect(hook.result.current.state).toBe("off");
    hook.unmount();
    const again = await mount();
    act(() => again.result.current.stop());
    expect(cancelRun).not.toHaveBeenCalled();
    again.unmount();
  });

  it("the in-app voice's worker breaking: said once, and nothing claims to be spoken", async () => {
    mocked.voice = "app";
    talker.replies.push(say("It passed. All green."));
    const hook = await mount();
    mocked.speakFailed.resolve(new Error("the speak worker failed"));
    await settle();
    expect(hook.result.current.error).toBe("voice-lost");
    await speak("Did the build pass?");
    await settle();
    expect(hook.result.current.state).not.toBe("speaking");
    expect(mocked.speakers.at(-1)!.said).toEqual([]);
    hook.unmount();
  });

  it("noise written down as no words does not take the floor from the talker", async () => {
    const open = mocked.deferred<VoiceTalk[]>();
    talker.replies.push(open.promise);
    const hook = await mount();
    await speak("Check the build.");
    await settle();
    await speak("—");
    await settle();
    expect(talker.aborted).toBe(0);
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
        steer: async () => false,
        decide: async () => false,
      })
    );
    await act(async () => hook.result.current.start());
    await settle();
    expect(hook.result.current.error).toBe("download-failed");
    hook.unmount();
  });

  it("a cough with a turn in flight, written down after the user spoke again: their new words are still heard", async () => {
    const open = mocked.deferred<VoiceTalk[]>();
    talker.replies.push(open.promise);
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

  it('with echo cancelling, a lone word misheard under the reply ("Stop" as "Start") is the user: the reply stops', async () => {
    mocked.echoCancelled = true;
    try {
      talker.replies.push(
        say("Once upon a time there was a lighthouse keeper.")
      );
      const hook = await mount();
      await speak("Tell me a story.");
      await settle();
      const reply = mocked.speakers.at(-1)!;
      reply.playing = true;
      reply.first = performance.now();
      // A word it just said is still its own.
      mocked.heard.push("lighthouse");
      await frames(0.9, 12);
      await frames(0.05, 14);
      await settle();
      expect(reply.stopped).toBe(false);
      mocked.heard.push("Start");
      await frames(0.9, 12);
      await frames(0.05, 14);
      await settle();
      expect(reply.stopped).toBe(true);
      hook.unmount();
    } finally {
      mocked.echoCancelled = false;
    }
  });

  it("talking over the talker at its own loudness: its voice is never a turn; the user's words stop it", async () => {
    talker.replies.push(
      say(
        "Once upon a time there was a lighthouse keeper. He lived alone by the sea."
      )
    );
    const hook = await mount();
    await speak("Tell me a story.");
    await settle();
    const reply = mocked.speakers.at(-1)!;
    expect(reply.said.length).toBeGreaterThan(0);
    reply.playing = true;
    reply.first = performance.now();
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
    // The user, no louder: stop, and a new question.
    mocked.heard.push("Stop. What is two plus two?");
    await frames(0.9, 30);
    await settle();
    expect(reply.stopped).toBe(true);
    expect(hook.result.current.state).toBe("hearing");
    // Their words, from where they cut in, are the next turn.
    talker.replies.push(say("Four."));
    mocked.heard.push("Stop. What is two plus two?");
    await frames(0.05, 14);
    await settle();
    const messages = talker.calls.at(-1)!.messages;
    expect(messages.at(-1)).toEqual({
      role: "user",
      content: "Stop. What is two plus two?",
    });
    // What was heard of the story is what the talker is told it said.
    expect(messages.at(-2)).toMatchObject({ role: "assistant" });
    expect((messages.at(-2) as { content: string }).content).toContain(
      "cut off here by the user"
    );
    hook.unmount();
  });

  it("the talker failing while it tells a task's end: the outcome is still said, plainly", async () => {
    started("m1", "r1");
    talker.replies.push(
      act_("start_task", { instructions: "Build it." }),
      say("Okay, on it."),
      [{ type: "failed", error: "it stopped answering" }]
    );
    const hook = await mount();
    await speak("Build me a small landing page.");
    await settle();
    act(() => mocked.speakers.at(-1)!.idle());
    await settle();
    ends("r1");
    await settle();
    expect(mocked.speakers.at(-1)!.said).toEqual([
      "That's done. Have a look at the screen.",
    ]);
    // Not an error on the bar: the news got through.
    expect(hook.result.current.error).toBeNull();
    hook.unmount();
  });

  it("a task ending while the user talks waits for their turn, then is told", async () => {
    started("m1", "r1");
    const open = mocked.deferred<VoiceTalk[]>();
    talker.replies.push(
      act_("start_task", { instructions: "Build it." }),
      say("On it."),
      open.promise,
      say("It's done, have a look.")
    );
    const hook = await mount();
    await speak("Build me a small landing page.");
    await settle();
    act(() => mocked.speakers.at(-1)!.idle());
    await settle();
    await speak("What's the capital of Peru?");
    await settle();
    // The work ends mid-turn: nothing is told over it.
    ends("r1");
    await settle();
    expect(
      talker.calls.filter((c) => c.messages.at(-1)?.role === "event")
    ).toHaveLength(0);
    open.resolve(say("Lima.").slice());
    await settle();
    act(() => mocked.speakers.at(-1)!.idle());
    await settle();
    const told = talker.calls.at(-1)!.messages;
    expect(told.at(-1)).toMatchObject({ role: "event" });
    expect(told.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
      "assistant",
      "event",
    ]);
    hook.unmount();
  });
});
