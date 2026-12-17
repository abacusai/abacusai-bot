/**
 * A long silent turn through the real session loop and the default shell
 * backend: a scripted model and real bash, each slow scan killed at a
 * one-second deadline. Each kill tells the model to try a faster way and say
 * so, a hidden reminder asks for a line while the user hears nothing, and
 * both ride at the tail: the system prompt and every earlier message stay
 * byte-identical, so the cached prefix holds.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  conversationOf,
  FakeProvider,
  fakeProviderConfig,
  type Reply,
} from "@abacus-ai/test-support/fake-provider";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { resetBackgroundJobs } from "./background-processes.js";
import type { DesktopEvent } from "./protocol.js";
import { AbacusBotSession } from "./session.js";

const REMINDER = "heard nothing from you for";
/** The first reminder of a turn whose reply has said nothing yet. */
const FIRST_REMINDER = "has seen nothing from you since their message";
const FASTER = "Do not run it again with a larger `timeout`";

let provider: FakeProvider;
let home: string;

beforeAll(async () => {
  provider = await FakeProvider.start();
  home = fs.mkdtempSync(path.join(os.tmpdir(), "progress-updates-home-"));
  process.env.ABACUSAI_BOT_HOME = home;
  process.env.ABACUSAI_BOT_AUDIENCE = "owner";
  fs.writeFileSync(
    path.join(home, "config.json"),
    fakeProviderConfig(provider)
  );
});

afterAll(async () => {
  delete process.env.ABACUSAI_BOT_AUDIENCE;
  resetBackgroundJobs();
  await provider.close();
  fs.rmSync(home, { recursive: true, force: true });
});

/** A scan that outlives its one-second budget, as a whole-home `du` did. */
const slowScan = (seconds: number) => ({
  name: "bash",
  args: { command: `sleep ${seconds}`, timeout: 1 },
});

describe("a long silent turn", () => {
  it("gets the faster-way advice and capped reminders at the tail, with the prefix untouched", async () => {
    // Only the clock is faked: each model call "takes" five minutes of work.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const replies: Reply[] = [
        { call: slowScan(30) },
        { call: slowScan(31) },
        { call: slowScan(32) },
        { call: { name: "bash", args: { command: "echo listed" } } },
        { say: "The biggest files are in Videos." },
      ];
      provider.script((_call, index) => {
        vi.setSystemTime(Date.now() + 5 * 60_000);
        return replies[Math.min(index, replies.length - 1)]!;
      });
      const events: DesktopEvent[] = [];
      const session = new AbacusBotSession({
        cwd: fs.mkdtempSync(path.join(os.tmpdir(), "progress-updates-cwd-")),
        mode: "yolo",
        hostServices: false,
        emit: (event: DesktopEvent) => events.push(event),
      } as never);
      await session.start();
      await session.send("show my 5 biggest files");
      await session.stop();

      const calls = provider.calls;
      expect(calls).toHaveLength(5);
      const text = (call: (typeof calls)[number]) => conversationOf(call);
      const count = (call: (typeof calls)[number], needle: string) =>
        text(call).split(needle).length - 1;

      // Every kill carries the faster-way advice, never "re-run larger".
      expect(count(calls[3]!, FASTER)).toBe(3);
      expect(text(calls[3]!)).not.toContain("Re-run it with a larger");
      // A reminder after each silent round: two unanswered slow them to one
      // every 5 working minutes, never stop them, and each call here takes 5.
      expect(
        calls.map((call) => count(call, FIRST_REMINDER) + count(call, REMINDER))
      ).toEqual([0, 1, 2, 3, 4]);
      expect(count(calls[1]!, FIRST_REMINDER)).toBe(1);
      // Each reminder is the request's last message: appended, never inserted.
      for (const index of [1, 2, 3, 4]) {
        const messages = calls[index]!.body.messages as unknown[];
        expect(JSON.stringify(messages.at(-1))).toContain(
          index === 1 ? FIRST_REMINDER : REMINDER
        );
      }

      // The system prompt is byte-identical in every request, and each
      // request's messages are the next one's prefix.
      const system = (call: (typeof calls)[number]) =>
        JSON.stringify(
          (call.body.messages as Array<{ role: string }>).filter(
            (message) =>
              message.role === "system" || message.role === "developer"
          )
        );
      expect(system(calls[0]!)).toContain("keep the user posted");
      for (const call of calls) expect(system(call)).toBe(system(calls[0]!));
      for (let i = 1; i < calls.length; i++) {
        const before = calls[i - 1]!.body.messages as unknown[];
        const after = calls[i]!.body.messages as unknown[];
        expect(JSON.stringify(after.slice(0, before.length))).toBe(
          JSON.stringify(before)
        );
      }
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);
});
