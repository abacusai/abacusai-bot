import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { describe, expect, it, vi } from "vitest";

import { installStopGate, STOPPED_TOOL_REASON } from "./stop-gate.js";

type Handler = (event: unknown, ctx: unknown) => unknown;

const gate = (stopped: () => boolean) => {
  const handlers = new Map<string, Handler>();
  installStopGate(
    {
      on: (name: string, handler: Handler) => handlers.set(name, handler),
    } as unknown as ExtensionAPI,
    stopped
  );
  return (name: string, event: unknown = {}, ctx: unknown = {}) =>
    handlers.get(name)?.(event, ctx);
};

describe("installStopGate", () => {
  it("lets everything through while the turn is not stopped", () => {
    const on = gate(() => false);
    const abort = vi.fn();

    on("context", {}, { abort });

    expect(abort).not.toHaveBeenCalled();
    expect(on("tool_call")).toBeUndefined();
    expect(on("session_before_compact", { reason: "threshold" })).toBe(
      undefined
    );
  });

  it("aborts a stopped turn's model request before it is sent", () => {
    const on = gate(() => true);
    const abort = vi.fn();

    on("context", {}, { abort });

    expect(abort).toHaveBeenCalledOnce();
  });

  it("runs no tool call of a stopped turn", () => {
    expect(gate(() => true)("tool_call")).toEqual({
      block: true,
      reason: STOPPED_TOOL_REASON,
      terminate: true,
    });
  });

  it("cancels an automatic compaction, never one the user asked for", () => {
    const on = gate(() => true);

    expect(on("session_before_compact", { reason: "overflow" })).toEqual({
      cancel: true,
    });
    expect(on("session_before_compact", { reason: "threshold" })).toEqual({
      cancel: true,
    });
    expect(on("session_before_compact", { reason: "manual" })).toBe(undefined);
  });
});
