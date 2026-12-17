import { ORPCError } from "@orpc/client";
import { withEventMeta } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";

import * as b from "../fixtures/builders";
import { golden } from "../fixtures/goldens";
import { FakeRelay } from "../fixtures/relay";
import { createDispatcher } from "./dispatcher";
import { runPump } from "./pump";
import { ThreadSession } from "./session";

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};

describe("admission lifecycle regressions", () => {
  it("a recovery preserves an in-flight admission, retirement prevents reconciliation", async () => {
    const gate = deferred<{ runId: string; status: "started" }>();
    const relay = new FakeRelay({ onSend: () => gate.promise });
    relay.emitAll(b.sessionReady());
    const session = new ThreadSession({
      ai: relay.ai,
      threadId: relay.threadId,
      reconcileDelaysMs: [5, 5],
    });
    try {
      await session.load();
      const admission = session.submit("pending");
      await vi.waitFor(() => expect(relay.stats.send).toHaveLength(1));
      await session.reconnect();
      gate.resolve({ runId: relay.stats.send[0]!.runId, status: "started" });
      await expect(admission).resolves.toEqual({ kind: "started" });
      expect(session.hostStore.state.outbox[0]?.state).toBe("accepted");
    } finally {
      session.retire();
    }

    const late = deferred<{ runId: string; status: "started" }>();
    const secondRelay = new FakeRelay({ onSend: () => late.promise });
    secondRelay.emitAll(b.sessionReady());
    const second = new ThreadSession({
      ai: secondRelay.ai,
      threadId: secondRelay.threadId,
      reconcileDelaysMs: [5, 5],
    });
    await second.load();
    const pending = second.submit("late");
    await vi.waitFor(() => expect(secondRelay.stats.send).toHaveLength(1));
    second.retire();
    late.reject(new ORPCError("TIMEOUT"));
    await expect(pending).resolves.toEqual({ kind: "stale" });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(secondRelay.stats.send).toHaveLength(1);
  });

  it("retry reserves one new run in the outbox and reconciles its lost response", async () => {
    const relay = new FakeRelay({ events: golden("plain-text") });
    relay.faults.send = () => new ORPCError("TIMEOUT");
    const session = new ThreadSession({
      ai: relay.ai,
      threadId: relay.threadId,
      reconcileDelaysMs: [5, 5],
    });
    try {
      await session.load();
      const last = session.hostStore.state.messages.findLast(
        (message) => message.role === "user"
      )!;
      await expect(session.retry()).resolves.toEqual({ kind: "unconfirmed" });
      expect(session.hostStore.state.outbox[0]?.id).toBe(last.id);
      expect(session.stopTarget()).toBe(
        session.hostStore.state.outbox[0]?.runId
      );
      await expect(session.retry()).resolves.toEqual({
        kind: "rejected",
        reason: "busy",
      });
      await vi.waitFor(() => expect(relay.stats.send).toHaveLength(3));
      expect(new Set(relay.stats.send.map((input) => input.runId)).size).toBe(
        1
      );
      expect(session.hostStore.state.outbox[0]?.state).toBe("failed");
    } finally {
      session.retire();
    }
  });

  it("repeated answered joins below the checkpoint exhaust the recovery budget", async () => {
    const events = golden("plain-text");
    const end = events.findIndex((item) => item.event.type === "RUN_FINISHED");
    const relay = new FakeRelay({ events: events.slice(0, end) });
    relay.faults.joinRun = (_call, delivered) =>
      delivered > 0 ? new Error("broken") : null;
    const session = new ThreadSession({
      ai: relay.ai,
      threadId: relay.threadId,
      recoveryDelaysMs: [0, 10, 20],
      readyCapMs: 200,
    });
    try {
      void session.load().catch(() => {});
      await vi.waitFor(() =>
        expect(session.hostStore.state.connection).toBe("error")
      );
      expect(relay.stats.joinRun).toBe(4);
    } finally {
      session.retire();
    }
  });

  it("hook failures are reported and the following event is consumed", async () => {
    const failures: unknown[] = [];
    const dispatcher = createDispatcher({
      pre: () => {
        throw new Error("pre");
      },
      post: () => {
        throw new Error("post");
      },
      error: (error) => failures.push(error),
    });
    const stream = dispatcher.stream();
    dispatcher.push({ seq: 1, event: b.runStarted("a") });
    dispatcher.push({ seq: 2, event: b.runStarted("b") });
    expect((await stream.next()).value).toMatchObject({ runId: "a" });
    expect((await stream.next()).value).toMatchObject({ runId: "b" });
    expect(failures).toHaveLength(3);
    dispatcher.close();
    await stream.next();
    expect(dispatcher.pending).toBe(0);
  });
});

describe("r2 generation regressions", () => {
  it("keeps RUN_ERROR and following events in the installed client's stream", async () => {
    const relay = new FakeRelay();
    relay.emitAll(b.sessionReady());
    const consumed: number[] = [];
    const session = new ThreadSession({
      ai: relay.ai,
      threadId: relay.threadId,
      onConsumed: (seq) => consumed.push(seq),
    });
    try {
      await session.load();
      relay.emitAll([
        b.runStarted("failed"),
        ...b.text("answer", "assistant", "partial"),
      ]);
      await vi.waitFor(() =>
        expect(session.store.state.runs.active?.runId).toBe("failed")
      );
      await session.cancel();
      relay.emitAll([
        b.runError("failed", { message: "ordinary failure" }),
        b.custom("agent.status", { status: "idle" }),
      ]);
      await vi.waitFor(() => expect(consumed.at(-1)).toBe(relay.lastSeq));
      expect(session.gen).toBe(1);
      expect(session.store.state.runs.outcomes).toHaveLength(1);
      expect(session.store.state.runs.outcomes[0]).toMatchObject({
        runId: "failed",
        live: true,
      });
      expect(session.hostStore.state.cancelling).toBe(false);
    } finally {
      session.retire();
    }
  });

  it.each(["success", "failure"])(
    "late hydration %s cannot revive a capped generation",
    async (settlement) => {
      const relay = new FakeRelay();
      const gate = deferred<void>();
      relay.faults.hydrate = () => gate.promise;
      const session = new ThreadSession({
        ai: relay.ai,
        threadId: relay.threadId,
        readyCapMs: 5,
      });
      try {
        await expect(session.load()).rejects.toThrow("hydration timed out");
        if (settlement === "success") gate.resolve();
        else gate.reject(new Error("late"));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(session.ready).toBe(false);
        expect(session.hostStore.state.phase).toBe("error");
        expect(session.hostStore.state.error).toMatchObject({
          message: "chat: hydration timed out",
        });
        expect(relay.stats.subscribe).toBe(0);
      } finally {
        session.retire();
      }
    }
  );
});

describe("r2 progress and recovery", () => {
  it("duplicate then disconnect exhausts the pump budget without live progress", async () => {
    const relay = new FakeRelay();
    const live = vi.fn();
    const states: string[] = [];
    let calls = 0;
    const ai = {
      ...relay.ai,
      hydrate: relay.ai.hydrate,
      subscribe: async function* () {
        calls++;
        if (calls > 6) return;
        yield withEventMeta(b.runStarted("duplicate"), { id: "1" });
        throw new Error("disconnect");
      },
    };
    await runPump({
      ai: ai as unknown as typeof relay.ai,
      threadId: relay.threadId,
      activeRunId: null,
      positions: { checkpoint: 1, receivedSeq: 1, epoch: null },
      signal: new AbortController().signal,
      push: vi.fn(),
      onLive: live,
      onConnection: (state) => states.push(state),
      onRecover: vi.fn(),
      onNotFound: vi.fn(),
      retryDelaysMs: [0, 0],
      sleep: async () => {},
    });
    expect(calls).toBe(3);
    expect(live).not.toHaveBeenCalled();
    expect(states.at(-1)).toBe("error");
  });

  it("duplicate then resync exhausts generation recovery", async () => {
    const relay = new FakeRelay();
    relay.emitAll(b.sessionReady());
    let calls = 0;
    const ai = {
      ...relay.ai,
      hydrate: relay.ai.hydrate,
      subscribe: async function* () {
        calls++;
        if (calls > 6) return;
        yield withEventMeta(b.custom("agent.status", { status: "idle" }), {
          id: "1",
        });
        yield b.custom("abacus.resync", {});
      },
    };
    const session = new ThreadSession({
      ai: ai as unknown as typeof relay.ai,
      threadId: relay.threadId,
      recoveryDelaysMs: [0, 0],
    });
    try {
      await session.load();
      await vi.waitFor(() =>
        expect(session.hostStore.state.connection).toBe("error")
      );
      expect(calls).toBe(3);
      expect(session.gen).toBe(3);
    } finally {
      session.retire();
    }
  });

  it("recovery clears an unanswered cancellation and permits another Stop", async () => {
    const relay = new FakeRelay();
    relay.emitAll([...b.sessionReady(), b.runStarted("running")]);
    const session = new ThreadSession({
      ai: relay.ai,
      threadId: relay.threadId,
    });
    try {
      await session.load();
      await session.cancel();
      expect(session.hostStore.state.cancelling).toBe(true);
      relay.setEpoch("replacement");
      relay.dropSubscriptions();
      await vi.waitFor(() => expect(session.gen).toBe(2));
      await session.load();
      expect(session.hostStore.state.cancelling).toBe(false);
      await session.cancel();
      expect(relay.stats.cancel).toHaveLength(2);
    } finally {
      session.retire();
    }
  });

  it.each(["run retry", "outbox retry", "reconciliation"])(
    "%s marks a deleted thread gone",
    async (path) => {
      const relay = new FakeRelay({ events: golden("plain-text") });
      const session = new ThreadSession({
        ai: relay.ai,
        threadId: relay.threadId,
        reconcileDelaysMs: path === "reconciliation" ? [20] : [],
      });
      try {
        await session.load();
        if (path !== "run retry") {
          relay.faults.send = () => new ORPCError("TIMEOUT");
          await session.submit("pending");
        }
        relay.faults.send = () => new ORPCError("NOT_FOUND");
        if (path === "run retry")
          await expect(session.retry()).rejects.toThrow();
        if (path === "outbox retry")
          await expect(
            session.retryOutbox(session.hostStore.state.outbox[0]!.id)
          ).rejects.toThrow();
        await vi.waitFor(() =>
          expect(session.hostStore.state.notFound).toBe(true)
        );
        expect(session.hostStore.state.outbox).toHaveLength(0);
      } finally {
        session.retire();
      }
    }
  );
});

it("retries the last visible user with its full prompt and display tags", async () => {
  const content = "rules\n\n[Ada] hello";
  const userText = {
    operator: { kind: "auto-reply-intro" as const, visibleFrom: 7 },
  };
  const events = golden("plain-text").map((chunk) => {
    if (
      chunk.event.type === "TEXT_MESSAGE_START" &&
      (chunk.event as { role?: string }).role === "user"
    )
      return {
        ...chunk,
        event: { ...chunk.event, metadata: { abacus: { userText } } },
      };
    if (
      chunk.event.type === "TEXT_MESSAGE_CONTENT" &&
      (chunk.event as { messageId?: string }).messageId === "u-1"
    )
      return { ...chunk, event: { ...chunk.event, delta: content } };
    return chunk;
  });
  const relay = new FakeRelay({ events });
  const session = new ThreadSession({ ai: relay.ai, threadId: relay.threadId });
  try {
    await session.load();
    // A later machine-only turn must not be retried as the user's request.
    session.hostStore.setState((state) => ({
      ...state,
      messages: [
        ...state.messages,
        {
          id: "operator",
          role: "user",
          parts: [{ type: "text", content: "mission instructions" }],
          metadata: {
            abacus: { userText: { operator: { kind: "mission-updated" } } },
          },
        },
      ],
    }));
    await session.retry();
    expect(relay.stats.send[0]?.messages[0]).toMatchObject({
      id: "u-1",
      parts: [{ type: "text", content }],
      metadata: { abacus: { userText } },
    });
    // The agent had it: a resend, not a new message for the usage count.
    expect(relay.stats.send[0]?.forwardedProps).toMatchObject({
      intent: "resend",
    });
  } finally {
    session.retire();
  }
});

it("a retry of a message whose first try never reached the agent goes as a send, so it counts once", async () => {
  const relay = new FakeRelay({ events: [] });
  const session = new ThreadSession({ ai: relay.ai, threadId: relay.threadId });
  try {
    await session.load();
    session.hostStore.setState((state) => ({
      ...state,
      messages: [
        {
          id: "u-9",
          role: "user",
          parts: [{ type: "text", content: "make the poster" }],
        },
      ],
    }));
    await session.retry();
    expect(relay.stats.send[0]?.messages[0]).toMatchObject({ id: "u-9" });
    expect(relay.stats.send[0]?.forwardedProps?.intent).toBeUndefined();
  } finally {
    session.retire();
  }
});

it("a retry is not a voice turn: the voice tag of the message it retries is dropped", async () => {
  const userText = { voice: true as const };
  const events = golden("plain-text").map((chunk) =>
    chunk.event.type === "TEXT_MESSAGE_START" &&
    (chunk.event as { role?: string }).role === "user"
      ? {
          ...chunk,
          event: { ...chunk.event, metadata: { abacus: { userText } } },
        }
      : chunk
  );
  const relay = new FakeRelay({ events });
  const session = new ThreadSession({ ai: relay.ai, threadId: relay.threadId });
  try {
    await session.load();
    await session.retry();
    const sent = relay.stats.send[0]?.messages[0] as {
      id: string;
      metadata?: { abacus?: { userText?: { voice?: true } } };
    };
    expect(sent.id).toBe("u-1");
    expect(sent.metadata?.abacus?.userText?.voice).toBeUndefined();
  } finally {
    session.retire();
  }
});
