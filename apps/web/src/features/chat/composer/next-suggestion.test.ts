import type { UIMessage } from "@tanstack/ai-client";
import { describe, expect, it } from "vitest";

import { suggestionTurn } from "./next-suggestion";

const user = (content: string) =>
  ({ id: "u", role: "user", parts: [{ type: "text", content }] }) as UIMessage;
const reply = (...parts: object[]) =>
  ({ id: "a", role: "assistant", parts }) as UIMessage;
const said = (content: string) => ({ type: "text", content });
const called = (name: string) => ({
  type: "tool-call",
  id: "c",
  name,
  arguments: "{}",
  state: "input-complete",
});

describe("suggestionTurn", () => {
  it("reads the user's message and the reply after the last tool", () => {
    expect(
      suggestionTurn([
        user("Make a bakery site"),
        reply(
          said("Working on it."),
          called("write"),
          said("Done. Add your menu?")
        ),
      ])
    ).toEqual({ ask: "Make a bakery site", reply: "Done. Add your menu?" });
  });

  it("reads a reply whatever cards it has: offers, hand-offs, connectors, deploys", () => {
    for (const card of [
      "suggest_tasks",
      "connect_connector",
      "paid_feature",
      "offer_session",
      "bot_help",
      "hand_off_session",
      "mcp__abacus__suggest_tasks",
    ])
      expect(
        suggestionTurn([
          user("Make a site"),
          reply(said("Working."), called(card), said("Done. Publish it?")),
        ])
      ).toEqual({ ask: "Make a site", reply: "Done. Publish it?" });
  });

  it("reads the reply's last words when a card comes after them", () => {
    expect(
      suggestionTurn([
        user("Make a site"),
        reply(
          said("Working."),
          called("write"),
          said("Done. Want a menu page?"),
          called("suggest_tasks")
        ),
      ])
    ).toEqual({ ask: "Make a site", reply: "Done. Want a menu page?" });
    expect(
      suggestionTurn([
        user("Make a site"),
        reply(said("Done."), called("hand_off_session"), said("  ")),
      ])
    ).toEqual({ ask: "Make a site", reply: "Done." });
  });

  it("never reads narration that work came after", () => {
    expect(
      suggestionTurn([
        user("Fix my config"),
        reply(
          said("Let me look at your config."),
          called("read"),
          called("write")
        ),
      ])
    ).toBeNull();
    expect(
      suggestionTurn([
        user("Fix my config"),
        reply(said("Looking."), called("write"), called("suggest_tasks")),
      ])
    ).toBeNull();
    expect(
      suggestionTurn([
        user("Fix my config"),
        reply(said("Fixed it."), called("suggest_tasks"), called("bash")),
      ])
    ).toBeNull();
  });

  it("is null when the reply or the message has no words", () => {
    expect(
      suggestionTurn([user("Read my mail"), reply(called("connect_connector"))])
    ).toBeNull();
    expect(suggestionTurn([user("Hi"), reply(called("write"))])).toBeNull();
    expect(suggestionTurn([user("   "), reply(said("Hello!"))])).toBeNull();
  });
});
