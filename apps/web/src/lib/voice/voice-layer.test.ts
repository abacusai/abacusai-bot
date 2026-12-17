import type {
  VoiceTalk,
  VoiceTalkInput,
} from "@abacus-ai/contract/contract/voice";
import { describe, expect, it, vi } from "vitest";

import { CUT_MARK, VoiceLayer } from "./voice-layer";

const scripted = (...replies: VoiceTalk[][]) => {
  const calls: VoiceTalkInput[] = [];
  const talk = vi.fn(async (input: VoiceTalkInput) => {
    calls.push(structuredClone(input));
    const events = replies.shift() ?? [];
    return (async function* () {
      yield* events;
    })();
  });
  return { talk, calls };
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => (resolve = res));
  return { promise, resolve };
};
const tick = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const collect = async (stream: AsyncIterable<string>) => {
  let out = "";
  for await (const words of stream) out += words;
  return out;
};

describe("the voice layer", () => {
  it.each([
    {} as Record<string, string>,
    { choice: "Allow" },
    { choice: "Blue" },
  ])("never dispatches model card choices %j", async (args) => {
    const { talk } = scripted([
      { type: "action", id: "x", name: "answer_card", args },
    ]);
    const run = vi.fn(async () => "");
    const layer = new VoiceLayer(talk, run, () => "");
    await collect(
      layer.reply(
        { role: "user", content: "Not allowed." },
        new AbortController().signal
      )
    );
    expect(run).not.toHaveBeenCalled();
  });
  it.each(["Card waiting", "Task finished"])(
    "ignores all actions on %s",
    async (content) => {
      const { talk, calls } = scripted(
        ["start_task", "steer_task", "stop_task", "answer_card"].map(
          (name) => ({ type: "action", id: name, name, args: {} })
        )
      );
      const run = vi.fn(async () => "");
      const layer = new VoiceLayer(talk, run, () => "");
      await collect(
        layer.reply({ role: "event", content }, new AbortController().signal)
      );
      expect(calls[0]?.final).toBe(true);
      expect(run).not.toHaveBeenCalled();
    }
  );
  it("runs each action, gives its result back, and says what the talker makes of it", async () => {
    const { talk, calls } = scripted(
      [
        { type: "action", id: "a", name: "get_account", args: {} },
        { type: "end", credits: null },
      ],
      [
        { type: "text", text: "You have 120 credits left." },
        { type: "end", credits: null },
      ]
    );
    const run = vi.fn(async () => "Credits left: 120 of 500.");
    const layer = new VoiceLayer(talk, run, () => "No task.");
    expect(
      await collect(
        layer.reply(
          { role: "user", content: "Credits?" },
          new AbortController().signal
        )
      )
    ).toBe("Checking your account. You have 120 credits left. ");
    expect(run).toHaveBeenCalledWith("get_account", {});
    expect(calls[1]!.messages.at(-1)).toEqual({
      role: "tool",
      actionId: "a",
      content: "Credits left: 120 of 500.",
    });
  });

  it("the talker's own stock line with an action is said once, as the action's own; other words are said as they come", async () => {
    const { talk } = scripted(
      [
        { type: "text", text: "Got" },
        { type: "text", text: " it." },
        { type: "action", id: "a", name: "start_task", args: {} },
        { type: "end", credits: null },
      ],
      [{ type: "end", credits: null }],
      [
        { type: "text", text: "Okay" },
        { type: "text", text: ", kar deta hoon." },
        { type: "action", id: "b", name: "start_task", args: {} },
        { type: "end", credits: null },
      ],
      [{ type: "end", credits: null }],
      [
        { type: "text", text: "Okay." },
        { type: "end", credits: null },
      ]
    );
    const layer = new VoiceLayer(
      talk,
      async () => "Started.",
      () => "No task."
    );
    const say = (content: string) =>
      collect(
        layer.reply({ role: "user", content }, new AbortController().signal)
      );
    expect(await say("Make a page.")).toBe("On it. ");
    expect(await say("Ek page bana do.")).toBe("Okay, kar deta hoon. ");
    // No action: the words were the reply.
    expect(await say("Fine?")).toBe("Okay. ");
  });

  it("an action that throws still answers, so nothing is left on a promise", async () => {
    const { talk, calls } = scripted(
      [
        { type: "action", id: "a", name: "stop_task", args: {} },
        { type: "end", credits: null },
      ],
      [
        { type: "text", text: "I couldn't stop it." },
        { type: "end", credits: null },
      ]
    );
    const layer = new VoiceLayer(
      talk,
      async () => {
        throw new Error("offline");
      },
      () => ""
    );
    await collect(
      layer.reply(
        { role: "user", content: "Stop." },
        new AbortController().signal
      )
    );
    expect(calls[1]!.messages.at(-1)).toMatchObject({
      role: "tool",
      content: "That did not work.",
    });
  });

  it("a cut reply keeps only what was heard; going on before a sound retracts it, but never handed-off work", async () => {
    const { talk } = scripted(
      [
        { type: "text", text: "Once upon a time. A keeper lived by the sea." },
        { type: "end", credits: null },
      ],
      [
        { type: "action", id: "a", name: "start_task", args: {} },
        { type: "end", credits: null },
      ]
    );
    const layer = new VoiceLayer(
      talk,
      async () => "Started.",
      () => ""
    );
    await collect(
      layer.reply(
        { role: "user", content: "A story." },
        new AbortController().signal
      )
    );
    layer.cut("Once upon a time.");
    expect(layer.messages.at(-1)).toMatchObject({
      content: `Once upon a time. ${CUT_MARK}`,
    });
    await collect(
      layer.reply(
        { role: "user", content: "Build it." },
        new AbortController().signal
      )
    );
    expect(layer.retract()).toBe(false);
    expect(
      layer.messages.some((m) => m.role === "user" && m.content === "Build it.")
    ).toBe(true);
  });

  it("the transcript for the chat keeps a cut reply whole, with what was heard, and the work it handed off", async () => {
    const { talk } = scripted(
      [
        { type: "text", text: "Once upon a time. A keeper lived by the sea." },
        { type: "end", credits: null },
      ],
      [
        { type: "action", id: "a", name: "start_task", args: {} },
        { type: "end", credits: null },
      ],
      [
        { type: "text", text: "Building it." },
        { type: "end", credits: null },
      ]
    );
    const layer = new VoiceLayer(
      talk,
      async () => "Started.",
      () => ""
    );
    const signal = new AbortController().signal;
    await collect(layer.reply({ role: "user", content: "A story." }, signal));
    layer.cut("Once upon a time.");
    await collect(layer.reply({ role: "user", content: "Build it." }, signal));
    expect(layer.transcript()).toEqual([
      { role: "user", text: "A story." },
      {
        role: "assistant",
        text: "Once upon a time. A keeper lived by the sea.",
        heard: "Once upon a time.",
      },
      { role: "user", text: "Build it." },
      { role: "assistant", text: "On it.", actions: ["start_task"] },
      { role: "assistant", text: "Building it." },
    ]);
  });

  it("a talker that fails throws, and leaves no empty reply behind", async () => {
    const { talk } = scripted([{ type: "failed", error: "answered 502" }]);
    const layer = new VoiceLayer(
      talk,
      async () => "",
      () => ""
    );
    await expect(
      collect(
        layer.reply(
          { role: "user", content: "Hi" },
          new AbortController().signal
        )
      )
    ).rejects.toThrow("answered 502");
    expect(layer.messages).toEqual([{ role: "user", content: "Hi" }]);
  });

  it("at the call limit, the last actions' results are still said: one more call with no actions", async () => {
    const acting: VoiceTalk[] = [
      { type: "action", id: "a", name: "task_status", args: {} },
      { type: "end", credits: null },
    ];
    const { talk, calls } = scripted(acting, acting, acting, acting, [
      { type: "text", text: "It is writing the styles." },
      { type: "end", credits: null },
    ]);
    const layer = new VoiceLayer(
      talk,
      async () => "Writing styles.",
      () => ""
    );
    expect(
      await collect(
        layer.reply(
          { role: "user", content: "Status?" },
          new AbortController().signal
        )
      )
    ).toBe("Let me check. It is writing the styles. ");
    expect(calls).toHaveLength(5);
    expect(calls.at(-1)!.final).toBe(true);
    expect(calls.at(-1)!.messages.at(-1)).toMatchObject({ role: "tool" });
  });

  it("a cut during an action marks the reply as not heard, and the result stays recorded after it", async () => {
    const running = deferred<string>();
    const { talk, calls } = scripted(
      [
        { type: "action", id: "a", name: "get_account", args: {} },
        { type: "end", credits: null },
      ],
      [
        { type: "text", text: "Okay." },
        { type: "end", credits: null },
      ]
    );
    const layer = new VoiceLayer(
      talk,
      () => running.promise,
      () => ""
    );
    const cutting = new AbortController();
    const first = collect(
      layer.reply({ role: "user", content: "Credits?" }, cutting.signal)
    );
    await tick();
    cutting.abort();
    expect(layer.retract()).toBe(false);
    layer.cut("");
    running.resolve("Credits left: 120.");
    await first;
    await collect(
      layer.reply(
        { role: "user", content: "Never mind." },
        new AbortController().signal
      )
    );
    expect(calls.at(-1)!.messages).toEqual([
      { role: "user", content: "Credits?" },
      {
        role: "assistant",
        content: CUT_MARK,
        actions: [{ id: "a", name: "get_account", args: {} }],
      },
      { role: "tool", actionId: "a", content: "Credits left: 120." },
      { role: "user", content: "Never mind." },
    ]);
  });

  it("a cut before the talker's call opened still marks that nothing was heard", async () => {
    const opening = deferred<AsyncIterable<VoiceTalk>>();
    const talk = vi.fn(() => opening.promise);
    const layer = new VoiceLayer(
      talk,
      async () => "",
      () => ""
    );
    const cutting = new AbortController();
    const first = collect(
      layer.reply({ role: "user", content: "Hello" }, cutting.signal)
    );
    await tick();
    cutting.abort();
    layer.cut("");
    opening.resolve((async function* () {})());
    await first;
    expect(layer.messages).toEqual([
      { role: "user", content: "Hello" },
      { role: "assistant", content: CUT_MARK, actions: [] },
    ]);
  });

  it("one reply at a time: a new one waits for the cut one, so nothing interleaves", async () => {
    const running = deferred<string>();
    const { talk, calls } = scripted(
      [
        { type: "action", id: "a", name: "start_task", args: {} },
        { type: "end", credits: null },
      ],
      [
        { type: "text", text: "Green, got it." },
        { type: "end", credits: null },
      ]
    );
    const layer = new VoiceLayer(
      talk,
      () => running.promise,
      () => ""
    );
    const cutting = new AbortController();
    const first = collect(
      layer.reply({ role: "user", content: "Build it." }, cutting.signal)
    );
    await tick();
    cutting.abort();
    layer.cut("");
    const second = collect(
      layer.reply(
        { role: "user", content: "Make it green." },
        new AbortController().signal
      )
    );
    await tick();
    running.resolve("Started.");
    await Promise.all([first, second]);
    expect(calls.at(-1)!.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "user",
    ]);
  });

  it("retract takes back only a user's turn: an event told before it is never dropped", async () => {
    const { talk } = scripted([
      { type: "text", text: "Your page is done." },
      { type: "end", credits: null },
    ]);
    const layer = new VoiceLayer(
      talk,
      async () => "",
      () => ""
    );
    await collect(
      layer.reply(
        { role: "event", content: "The task finished." },
        new AbortController().signal
      )
    );
    expect(layer.retract()).toBe(false);
    expect(layer.messages[0]).toEqual({
      role: "event",
      content: "The task finished.",
    });
  });
});
