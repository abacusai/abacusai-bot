/** The "New" line in the real kit: leave the chat, the agent goes on, come back. */
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { visibleThreadStore } from "#renderer/lib/navigation/visible-thread";

import * as b from "../fixtures/builders";
import { FakeRelay } from "../fixtures/relay";
import { renderRelay } from "../testing";
import { forgetLeft, peekLeft } from "./away";

let current: Awaited<ReturnType<typeof renderRelay>> | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
  visibleThreadStore.setState(() => null);
});

const opened = async (
  relay: FakeRelay,
  skin: "bot" | "session" = "session"
) => {
  relay.emitAll([
    ...b.sessionReady(),
    b.runStarted("r1"),
    ...b.text("u1", "user", "hello"),
    ...b.text("a1", "assistant", "old reply"),
  ]);
  current = await renderRelay(relay, skin);
  act(() => visibleThreadStore.setState(() => relay.threadId));
  await screen.findByText("old reply");
};
const leave = () => act(() => visibleThreadStore.setState(() => "another"));
const back = (relay: FakeRelay) =>
  act(() => visibleThreadStore.setState(() => relay.threadId));
const line = () => document.querySelector('[data-slot="away-divider"]');
const before = (a: Element, text: string) =>
  (a.compareDocumentPosition(screen.getByText(text)) &
    Node.DOCUMENT_POSITION_FOLLOWING) !==
  0;

describe("the New line", () => {
  it("marks what came after the user left, and goes when they send", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    leave();
    act(() => relay.emitAll(b.text("a2", "assistant", "came while away")));
    await screen.findByText("came while away");
    back(relay);
    await waitFor(() => expect(line()).not.toBeNull());
    expect(line()!.getAttribute("role")).toBe("separator");
    expect(line()!.getAttribute("aria-label")).toBe("New messages");
    expect(before(line()!, "came while away")).toBe(true);
    expect(before(line()!, "old reply")).toBe(false);
    act(() => relay.emitAll(b.text("u2", "user", "thanks")));
    await waitFor(() => expect(line()).toBeNull());
  });

  it("is drawn in a bot's chat too", async () => {
    const relay = new FakeRelay();
    await opened(relay, "bot");
    leave();
    act(() => relay.emitAll(b.text("a2", "assistant", "the bot went on")));
    await screen.findByText("the bot went on");
    back(relay);
    await waitFor(() => expect(line()).not.toBeNull());
    expect(before(line()!, "the bot went on")).toBe(true);
  });

  it("notes the chat on screen when the window closes, for a line after reopening", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    act(() => {
      globalThis.dispatchEvent(new Event("pagehide"));
    });
    expect(peekLeft(relay.threadId)).toBe("a1");
    forgetLeft(relay.threadId);
  });

  it("is not drawn for a chat the user stayed in", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    act(() => relay.emitAll(b.text("a2", "assistant", "came while here")));
    await screen.findByText("came while here");
    expect(line()).toBeNull();
  });

  it("is not drawn when nothing came while they were away", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    leave();
    back(relay);
    await screen.findByText("old reply");
    expect(line()).toBeNull();
  });

  it("splits a group of steps at the line, so the seen step stays above", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    act(() =>
      relay.emitAll([
        b.textStart("s1", "assistant"),
        b.textEnd("s1"),
        ...b.toolCall("c1", "bash", "s1", { command: "ls" }),
        b.toolResult("c1", { text: "a.txt" }),
      ])
    );
    await waitFor(() =>
      expect(document.body.textContent).toContain("Ran 1 command")
    );
    leave();
    act(() =>
      relay.emitAll([
        b.textStart("s2", "assistant"),
        b.textEnd("s2"),
        ...b.toolCall("c2", "bash", "s2", { command: "pwd" }),
        b.toolResult("c2", { text: "/repo" }),
      ])
    );
    await waitFor(() =>
      expect(document.body.textContent).toContain("Ran 2 commands")
    );
    back(relay);
    await waitFor(() => expect(line()).not.toBeNull());
    const rows = [
      ...document.querySelectorAll(
        '[data-slot="message-scroller-content"] > *'
      ),
    ];
    const at = rows.indexOf(line()!);
    // One step above the line, one under it: not "Ran 2 commands" below.
    expect(rows[at - 1]?.textContent).toContain("Ran 1 command");
    expect(rows[at + 1]?.textContent).toContain("Ran 1 command");
    expect(document.body.textContent).not.toContain("Ran 2 commands");
  });

  it("draws no line for a reply that arrives while the user watches", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    leave();
    back(relay);
    await screen.findByText("old reply");
    act(() => relay.emitAll(b.text("u2", "user", "and now?")));
    act(() => relay.emitAll(b.text("a2", "assistant", "answered here")));
    await screen.findByText("answered here");
    expect(line()).toBeNull();
  });

  it("draws no line when the user left while waiting and the reply came after they were back", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    act(() => relay.emitAll(b.text("u2", "user", "a question")));
    await screen.findByText("a question");
    leave();
    back(relay);
    act(() => relay.emitAll(b.text("a2", "assistant", "answer while back")));
    await screen.findByText("answer while back");
    expect(line()).toBeNull();
  });

  it("draws no line, even after many messages, in a chat the user watched the whole time; nor when they come back to it", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    for (const n of [2, 3, 4, 5])
      act(() =>
        relay.emitAll(b.text(`a${n}`, "assistant", `watched reply ${n}`))
      );
    await screen.findByText("watched reply 5");
    expect(line()).toBeNull();
    leave();
    back(relay);
    await screen.findByText("watched reply 5");
    expect(line()).toBeNull();
  });
});
