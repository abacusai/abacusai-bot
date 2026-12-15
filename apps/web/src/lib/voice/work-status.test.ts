import type { UIMessage } from "@tanstack/ai-client";
import { describe, expect, it } from "vitest";

import { workStatus } from "./work-status";

const user = (text: string) =>
  ({
    id: "u",
    role: "user",
    parts: [{ type: "text", content: text }],
  }) as unknown as UIMessage;
const assistant = (parts: object[]) =>
  ({ id: "a", role: "assistant", parts }) as unknown as UIMessage;

describe("the work status the talker reads", () => {
  it("names the actual step and how long the task has run, not a vague 'working on it'", () => {
    const status = workStatus(
      {
        messages: [
          user("Build my bakery page."),
          assistant([
            {
              type: "tool-call",
              id: "1",
              name: "write_file",
              arguments: '{"path":"index.html"}',
            },
            { type: "tool-result", toolCallId: "1" },
            {
              type: "tool-call",
              id: "2",
              name: "write_file",
              arguments: '{"path":"styles.css"}',
            },
          ]),
        ],
        active: { runId: "r", startedAt: 0 },
        outcomes: [],
        card: null,
      },
      48_000
    );
    expect(status).toContain("A task is running, for 48 s.");
    expect(status).toContain(
      'Step now: write_file ({"path":"styles.css"}). Steps so far: 2.'
    );
    expect(status).toContain("No card waiting.");
  });

  it("a finished task gives its final words, so the outcome can be said", () => {
    const status = workStatus(
      {
        messages: [
          user("Build it."),
          assistant([
            {
              type: "text",
              content: "The page is built: a menu, hours and a map.",
            },
          ]),
        ],
        active: null,
        outcomes: [{ runId: "r", kind: "success", endedAt: 10_000 }],
        card: { id: "c", question: "Which color?", options: ["Red", "Blue"] },
      },
      30_000
    );
    expect(status).toContain("The last one ended 20 s ago: finished");
    expect(status).toContain('"The page is built: a menu, hours and a map."');
    expect(status).toContain(
      'Waiting on the user: The work agent asks: "Which color?" Options: Red, Blue.'
    );
  });
});
