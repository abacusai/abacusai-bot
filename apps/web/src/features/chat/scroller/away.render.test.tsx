/** The "New" line in the real kit: leave the chat, the agent goes on, come back. */
import { act, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { visibleThreadStore } from "#renderer/lib/navigation/visible-thread";

import * as b from "../fixtures/builders";
import { FakeRelay } from "../fixtures/relay";
import { renderRelay } from "../testing";

const jumped = vi.hoisted(() => vi.fn());
vi.mock("@shadcn/react/message-scroller", async (importOriginal) => {
  const real =
    await importOriginal<typeof import("@shadcn/react/message-scroller")>();
  return {
    ...real,
    useMessageScroller: () => ({
      ...real.useMessageScroller(),
      scrollToMessage: (id: string, options?: unknown) => {
        jumped(id, options);
        return true;
      },
    }),
  };
});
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
    b.runFinished("r1"),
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

  it("puts the line above a reply the user left while it was being written", async () => {
    const relay = new FakeRelay();
    await opened(relay);
    act(() =>
      relay.emitAll([
        b.runStarted("r2"),
        ...b.text("u2", "user", "count"),
        b.textStart("a2", "assistant"),
        b.textDelta("a2", "1 2 3 "),
      ])
    );
    await screen.findByText(/1 2 3/);
    leave();
    act(() =>
      relay.emitAll([
        b.textDelta("a2", "4 5 6 to 80"),
        b.textEnd("a2"),
        b.runFinished("r2"),
      ])
    );
    await screen.findByText(/to 80/);
    back(relay);
    await waitFor(() => expect(line()).not.toBeNull());
    expect(before(line()!, "count")).toBe(false);
    expect(before(line()!, "1 2 3 4 5 6 to 80")).toBe(true);
  });

  it("opens at the line on return when it is above the view, once, through the scroller", async () => {
    jumped.mockReset();
    const relay = new FakeRelay();
    await opened(relay);
    leave();
    act(() => relay.emitAll(b.text("a2", "assistant", "came while away")));
    await screen.findByText("came while away");
    const rect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const top =
          this.getAttribute("data-slot") === "away-divider" ? -400 : 0;
        return { top, bottom: top + 10, height: 10 } as DOMRect;
      });
    try {
      back(relay);
      await waitFor(() =>
        expect(jumped).toHaveBeenCalledWith(
          "a2",
          expect.objectContaining({ align: "start" })
        )
      );
      const calls = jumped.mock.calls.length;
      act(() => relay.emitAll(b.text("a3", "assistant", "and more")));
      await screen.findByText("and more");
      // The next message does not start a second jump.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(jumped.mock.calls.slice(calls).every(([id]) => id === "a2")).toBe(
        true
      );
    } finally {
      rect.mockRestore();
    }
  });

  it("lets the reader go to the end at once: the arrow ends the hold on the line", async () => {
    jumped.mockReset();
    const relay = new FakeRelay();
    await opened(relay);
    leave();
    act(() => relay.emitAll(b.text("a2", "assistant", "came while away")));
    await screen.findByText("came while away");
    const rect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const top =
          this.getAttribute("data-slot") === "away-divider" ? -400 : 0;
        return { top, bottom: top + 10, height: 10 } as DOMRect;
      });
    try {
      back(relay);
      await waitFor(() => expect(jumped).toHaveBeenCalled());
      const arrow = document.querySelector(
        '[data-slot="message-scroller-button"]'
      )!;
      act(() => {
        arrow.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      });
      const after = jumped.mock.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(jumped.mock.calls.length).toBe(after);
    } finally {
      rect.mockRestore();
    }
  });

  it("leaves a line already in view where it is", async () => {
    jumped.mockReset();
    const relay = new FakeRelay();
    await opened(relay);
    leave();
    act(() => relay.emitAll(b.text("a2", "assistant", "came while away")));
    await screen.findByText("came while away");
    back(relay);
    await waitFor(() => expect(line()).not.toBeNull());
    expect(jumped).not.toHaveBeenCalled();
  });

  it("stays at the end when nothing came", async () => {
    jumped.mockReset();
    const relay = new FakeRelay();
    await opened(relay);
    leave();
    back(relay);
    await screen.findByText("old reply");
    expect(jumped).not.toHaveBeenCalled();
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
    // (The finished first run's "Done" row may sit between.)
    const above = rows
      .slice(0, at)
      .reverse()
      .find((row) => !(row.textContent ?? "").startsWith("Done in"));
    expect(above?.textContent).toContain("Ran 1 command");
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
