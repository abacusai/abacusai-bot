/**
 * Stop means stop (KB-266). Once the user stops a turn, nothing of it may
 * reach a model or start a tool, whichever path tries: pi's auto-retry of a
 * call that failed as the Stop landed, pi going on for a message an extension
 * queued as the run ended (a finished job's notice, a budget steer, an
 * output-repair follow-up), an overflow compaction and its retry, or one of
 * the loop's own asks (empty reply, next step, promised work, language,
 * stall, network...). Each of those is checked where it is decided, but they
 * are many and each can race the Stop; every model request and every tool
 * call passes through these handlers, so a path that was missed or lost the
 * race still ends here, before it costs anything.
 *
 * The common path pays one boolean read per request and per tool call.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** The result a stopped turn's tool call gets instead of running. */
export const STOPPED_TOOL_REASON = "Not run: the user stopped this turn.";

/**
 * `stopped` is the session's Stop flag: set by Stop (and a reset), cleared
 * when the user's next message starts a turn.
 */
export function installStopGate(
  pi: ExtensionAPI,
  stopped: () => boolean
): void {
  // Before each model request of a run (pi's transformContext): the run is
  // aborted, so the request ends as aborted before it is sent, which pi
  // neither retries nor follows with tool calls.
  pi.on("context", (_event, ctx) => {
    if (stopped()) ctx.abort();
  });

  // First of the tool_call handlers (the gate's extension loads first): no
  // approval card, no run.
  pi.on("tool_call", () =>
    stopped()
      ? { block: true, reason: STOPPED_TOOL_REASON, terminate: true }
      : undefined
  );

  // A compaction is a model call too. One the user asked for still runs;
  // the next turn compacts if it is still due.
  pi.on("session_before_compact", (event) =>
    stopped() && event.reason !== "manual" ? { cancel: true } : undefined
  );
}
