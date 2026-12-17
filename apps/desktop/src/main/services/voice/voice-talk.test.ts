import type { VoiceTalk } from "@abacus-ai/contract/contract/voice";
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getVersion: () => "1.0.0" } }));

const { VOICE_TALK_FALLBACK_MODEL, VOICE_TALK_MODEL, voiceTalk } =
  await import("./voice-talk");

const sse = (chunks: object[]): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(
            new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`)
          );
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
        controller.close();
      },
    })
  );

const collect = async (stream: AsyncGenerator<VoiceTalk>) => {
  const out: VoiceTalk[] = [];
  for await (const event of stream) out.push(event);
  return out;
};

describe("voiceTalk", () => {
  it("events omit tools and discard unsolicited tool calls", async () => {
    const fetchImpl = vi.fn(async () =>
      sse([
        {
          choices: [
            {
              delta: {
                content: "Done.",
                tool_calls: [
                  {
                    index: 0,
                    id: "x",
                    function: { name: "start_task", arguments: "{}" },
                  },
                ],
              },
            },
          ],
        },
      ])
    );
    const events = await collect(
      voiceTalk(
        {
          messages: [{ role: "event", content: "Finished" }],
          language: "Turkish",
          status: "",
        },
        "key",
        fetchImpl as unknown as typeof fetch
      )
    );
    const init = (
      fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    )[1];
    expect(JSON.parse(String(init.body)).tools).toBeUndefined();
    expect(JSON.parse(String(init.body)).messages[0].content).toContain(
      "Speak only English"
    );
    expect(events.map((e) => e.type)).toEqual(["text", "end"]);
  });
  it("streams the words, then each action whole, and sends the session as the model reads it", async () => {
    const fetchImpl = vi.fn(async () =>
      sse([
        { choices: [{ delta: { content: "Got it" } }] },
        { choices: [{ delta: { content: "." } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "call-1",
                    function: { name: "steer_task", arguments: '{"mess' },
                  },
                ],
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: { arguments: 'age":"make it green"}' },
                  },
                ],
              },
            },
          ],
        },
        { choices: [], usage: { credits_used: 0.04 } },
      ])
    );
    const events = await collect(
      voiceTalk(
        {
          messages: [
            { role: "user", content: "Build my bakery page." },
            {
              role: "assistant",
              content: "",
              actions: [
                {
                  id: "a",
                  name: "start_task",
                  args: { instructions: "Bakery page" },
                },
              ],
            },
            { role: "tool", actionId: "a", content: "Started." },
            { role: "event", content: "A card waits." },
            { role: "user", content: "Make it green." },
          ],
          status: "Running 40 s.",
        },
        "key",
        fetchImpl as unknown as typeof fetch
      )
    );
    expect(events).toEqual([
      { type: "text", text: "Got it" },
      { type: "text", text: "." },
      {
        type: "action",
        id: "call-1",
        name: "steer_task",
        args: { message: "make it green" },
      },
      { type: "end", credits: 0.04 },
    ]);
    const body = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string
    );
    expect(body.model).toBe(VOICE_TALK_MODEL);
    expect(body.messages[0].content).not.toContain("Running 40 s.");
    expect(body.messages[1].content).toContain("Running 40 s.");
    expect(body.messages.slice(2)).toEqual([
      { role: "user", content: "Build my bakery page." },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "a",
            type: "function",
            function: {
              name: "start_task",
              arguments: '{"instructions":"Bakery page"}',
            },
          },
        ],
      },
      { role: "tool", tool_call_id: "a", content: "Started." },
      { role: "user", content: "[Work update, not the user] A card waits." },
      { role: "user", content: "Make it green." },
    ]);
  });

  it("fails with a reason when nothing comes back", async () => {
    const fetchImpl = vi.fn(async () => new Response("no", { status: 502 }));
    expect(
      await collect(
        voiceTalk(
          { messages: [{ role: "user", content: "Hi" }], status: "No task." },
          "key",
          fetchImpl as unknown as typeof fetch
        )
      )
    ).toEqual([{ type: "failed", error: "answered 502: no" }]);
    expect(
      await collect(
        voiceTalk(
          { messages: [], status: "" },
          "",
          fetchImpl as unknown as typeof fetch
        )
      )
    ).toEqual([{ type: "failed", error: "no Abacus key" }]);
  });

  it("a stall after the first chunk ends the reply as failed, not hanging the turn", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(
        async (_url: string, init: RequestInit) =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    `data: ${JSON.stringify({ choices: [{ delta: { content: "Okay" } }] })}\n\n`
                  )
                );
                // Then nothing, ever, until the call is given up on.
                init.signal?.addEventListener("abort", () =>
                  controller.error(new Error("aborted"))
                );
              },
            })
          )
      );
      const events = collect(
        voiceTalk(
          { messages: [{ role: "user", content: "Hi" }], status: "" },
          "key",
          fetchImpl as unknown as typeof fetch
        )
      );
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await events).toEqual([
        { type: "text", text: "Okay" },
        { type: "failed", error: "it stopped answering" },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an error after a half-sent action: no action runs, and the reply is a failure", async () => {
    const fetchImpl = vi.fn(async () =>
      sse([
        { choices: [{ delta: { content: "Starting it." } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "c",
                    function: { name: "start_task", arguments: '{"instr' },
                  },
                ],
              },
            },
          ],
        },
        { error: { message: "upstream reset" } },
      ])
    );
    expect(
      await collect(
        voiceTalk(
          { messages: [{ role: "user", content: "Build it" }], status: "" },
          "key",
          fetchImpl as unknown as typeof fetch
        )
      )
    ).toEqual([
      { type: "text", text: "Starting it." },
      { type: "failed", error: "upstream reset" },
    ]);
  });

  it("an action whose arguments are not whole JSON is never run", async () => {
    const fetchImpl = vi.fn(async () =>
      sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: "c",
                    function: { name: "start_task", arguments: '{"instr' },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      ])
    );
    expect(
      await collect(
        voiceTalk(
          { messages: [{ role: "user", content: "Build it" }], status: "" },
          "key",
          fetchImpl as unknown as typeof fetch
        )
      )
    ).toEqual([{ type: "failed", error: "an action came in broken" }]);
  });

  it("does not hedge a tool call whose arguments are still streaming", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                const send = (args: string) =>
                  controller.enqueue(
                    new TextEncoder().encode(
                      "data: " +
                        JSON.stringify({
                          choices: [
                            {
                              delta: {
                                tool_calls: [
                                  {
                                    index: 0,
                                    id: "x",
                                    function: {
                                      name: args === "{" ? "task_status" : "",
                                      arguments: args,
                                    },
                                  },
                                ],
                              },
                            },
                          ],
                        }) +
                        "\n\n"
                    )
                  );
                send("{");
                setTimeout(() => {
                  send("}");
                  controller.close();
                }, 1200);
              },
            })
          )
      );
      const result = collect(
        voiceTalk(
          {
            messages: [{ role: "user", content: "How is it going?" }],
            status: "",
          },
          "key",
          fetchImpl
        )
      );
      await vi.advanceTimersByTimeAsync(1300);
      expect((await result)[0]).toMatchObject({
        type: "action",
        name: "task_status",
      });
      expect(fetchImpl).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("no first token in time: the fallback model is asked too, and the first to answer is the reply", async () => {
    vi.useFakeTimers();
    try {
      const models: string[] = [];
      const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
        const { model } = JSON.parse(init.body as string) as { model: string };
        models.push(model);
        if (model === VOICE_TALK_FALLBACK_MODEL)
          return sse([{ choices: [{ delta: { content: "Hi there." } }] }]);
        // The first model never answers until the call is given up on.
        return await new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new Error("aborted"))
          )
        );
      });
      const events = collect(
        voiceTalk(
          { messages: [{ role: "user", content: "Hi" }], status: "" },
          "key",
          fetchImpl as unknown as typeof fetch
        )
      );
      await vi.advanceTimersByTimeAsync(799);
      expect(models).toEqual([VOICE_TALK_MODEL]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await events).toEqual([
        { type: "text", text: "Hi there." },
        { type: "end", credits: null },
      ]);
      expect(models).toEqual([VOICE_TALK_MODEL, VOICE_TALK_FALLBACK_MODEL]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a fallback that answers nothing does not end the turn: the talker, late, still answers it", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
        const { model } = JSON.parse(init.body as string) as { model: string };
        if (model === VOICE_TALK_FALLBACK_MODEL) return sse([]);
        // The talker answers, late: past the hedge, before its own limit.
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        return sse([{ choices: [{ delta: { content: "Vienna." } }] }]);
      });
      const events = collect(
        voiceTalk(
          {
            messages: [{ role: "user", content: "Capital of Austria?" }],
            status: "",
          },
          "key",
          fetchImpl as unknown as typeof fetch
        )
      );
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await events).toEqual([
        { type: "text", text: "Vienna." },
        { type: "end", credits: null },
      ]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the last call says what was done: no actions offered", async () => {
    const fetchImpl = vi.fn(async () =>
      sse([{ choices: [{ delta: { content: "Done." } }] }])
    );
    await collect(
      voiceTalk(
        {
          messages: [{ role: "user", content: "Hi" }],
          status: "",
          final: true,
        },
        "key",
        fetchImpl as unknown as typeof fetch
      )
    );
    const body = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string
    );
    expect(body.tools).toBeUndefined();
  });
});
