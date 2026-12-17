import type { UserTextTags } from "@abacus-ai/contract/agent-types";
import type { TurnFeedbackOutcome } from "@abacus-ai/contract/contracts";
import { feedbackSegmentId } from "@abacus-ai/contract/transcript/feedback-target";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import {
  clearFeedbackStates,
  MessageFeedback,
} from "#renderer/features/bots/chat/feedback";
import {
  draftStore,
  updateDraft,
  clearDraft,
} from "#renderer/lib/continuity/composer-drafts";

import * as b from "../fixtures/builders";
import { FakeRelay } from "../fixtures/relay";
import { renderRelay, settleThumbs } from "../testing";
import { HOVER_INTENT_MS, preferTraySide } from "./message-actions";
import { composeReply } from "./reply";

afterEach(() => {
  vi.useRealTimers();
});

let current: Awaited<ReturnType<typeof renderRelay>> | null = null;
let afterRoot: (() => void) | null = null;
afterEach(async () => {
  await current?.cleanup();
  current = null;
  afterRoot?.();
  afterRoot = null;
  clearDraft("t-1");
  vi.unstubAllGlobals();
});
const original = {
  id: "a",
  role: "assistant" as const,
  parts: [{ type: "text" as const, content: "**Hello** there" }],
};
const second = {
  id: "b",
  role: "assistant" as const,
  parts: [{ type: "text" as const, content: "Second message" }],
};
const host = (id = "a") =>
  document.querySelector<HTMLElement>(`[data-message-target="${id}"]`)!;
/** The affordance: one positioned popup in the body, open while a message holds it. */
const popup = () =>
  document.querySelector<HTMLElement>('[data-slot="message-actions-popup"]');
/** Base UI's positioner wraps the popup; it carries the resolved side/align. */
const affordance = () => popup()?.parentElement ?? null;
const smiley = () => screen.getByRole("button", { name: "Add reaction" });
const chevron = (id = "a") =>
  within(host(id)).getByRole("button", { name: "Message menu" });
const reveal = async (id = "a") => {
  fireEvent.mouseEnter(host(id));
  await waitFor(() => expect(popup()?.hasAttribute("data-open")).toBe(true));
  await waitFor(() => expect(host(id).hasAttribute("data-active")).toBe(true));
};
/** The reaction tray, opened from the smiley. */
const tray = async () => {
  fireEvent.click(smiley());
  return screen.findByRole("toolbar", { name: "Message actions" });
};
/** The message menu, opened from the bubble's chevron. */
const menu = async (id = "a") => {
  fireEvent.click(chevron(id));
  return screen.findByRole("menu");
};
const mount = async (relay = new FakeRelay({ history: [original] })) => {
  relay.emitAll(b.sessionReady());
  current = await renderRelay(relay, "bot");
  await screen.findByText("there", { exact: false });
  return relay;
};
const rect = (top: number, bottom: number, left = 100, right = 500) =>
  ({
    top,
    bottom,
    left,
    right,
    width: right - left,
    height: bottom - top,
  }) as DOMRect;

it("reveals the smiley and the corner chevron on hover and focus, copies from the menu, and hides with Escape", async () => {
  await mount();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  expect(popup()).toBeNull();
  expect(chevron().hasAttribute("data-shown")).toBe(false);
  await reveal();
  // The smiley is positioned in the body, not inside the message.
  expect(host().contains(smiley())).toBe(false);
  expect(chevron().hasAttribute("data-shown")).toBe(true);
  fireEvent.click(
    within(await menu()).getByRole("menuitem", { name: "Copy message" })
  );
  expect(writeText).toHaveBeenCalledWith("**Hello** there");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  fireEvent.keyDown(host(), { key: "Escape" });
  await waitFor(() => expect(popup()).toBeNull());
  expect(chevron().hasAttribute("data-shown")).toBe(false);
  fireEvent.focus(host());
  await waitFor(() => expect(popup()?.hasAttribute("data-open")).toBe(true));
  vi.unstubAllGlobals();
});

it("waits for hover intent, then moves the same affordance to the next message at once", async () => {
  await mount(new FakeRelay({ history: [original, second] }));
  await screen.findByText("Second message");
  // A quick pass: in and out before the intent delay, nothing shows.
  fireEvent.mouseEnter(host());
  fireEvent.mouseLeave(host());
  await new Promise((resolve) => setTimeout(resolve, HOVER_INTENT_MS * 2));
  expect(popup()).toBeNull();
  await reveal();
  const element = affordance()!;
  expect(popup()!.hasAttribute("data-moving")).toBe(false);
  // Shown already: the next message takes it without the delay, and the
  // element is the same node (re-anchored, not remounted).
  fireEvent.mouseLeave(host());
  fireEvent.mouseEnter(host("b"));
  expect(host("b").hasAttribute("data-active")).toBe(true);
  expect(host().hasAttribute("data-active")).toBe(false);
  expect(affordance()).toBe(element);
  expect(popup()!.hasAttribute("data-moving")).toBe(true);
  expect(
    document.querySelectorAll('[data-slot="message-actions-popup"]')
  ).toHaveLength(1);
  // Leaving without entering another message hides it after the grace.
  fireEvent.mouseLeave(host("b"));
  await waitFor(() => expect(popup()).toBeNull());
});

it("anchors through the positioner: inner side of the bubble, centred", async () => {
  await mount(
    new FakeRelay({
      history: [
        original,
        {
          id: "u",
          role: "user" as const,
          parts: [{ type: "text" as const, content: "Hi friend" }],
        },
      ],
    })
  );
  await screen.findByText("Hi friend");
  await reveal();
  expect(affordance()!.dataset.side).toBe("inline-end");
  expect(affordance()!.dataset.align).toBe("center");
  fireEvent.mouseLeave(host());
  fireEvent.mouseEnter(host("u"));
  await waitFor(() => expect(affordance()!.dataset.side).toBe("inline-start"));
  expect(host("u").hasAttribute("data-active")).toBe(true);
});

it("places the tray above, below, or beside so it never covers a bubble", () => {
  const tray = { width: 300, height: 44 };
  const bubble = rect(300, 360);
  expect(preferTraySide(bubble, tray, "assistant")).toBe("top");
  // A centred date pill within the tray's span above: flip below.
  const pill = rect(250, 280, 280, 420);
  expect(preferTraySide(bubble, tray, "assistant", { above: pill })).toBe(
    "bottom"
  );
  // The same pill beside the tray's span: stay above. A user bubble's tray
  // starts at its left edge, an assistant's ends at its right edge.
  expect(
    preferTraySide(bubble, tray, "assistant", {
      above: rect(250, 280, 100, 190),
    })
  ).toBe("top");
  expect(
    preferTraySide(bubble, tray, "user", { above: rect(250, 280, 100, 190) })
  ).toBe("bottom");
  // A bot bubble 8 px under the previous one: below.
  expect(
    preferTraySide(bubble, tray, "assistant", { above: rect(200, 292) })
  ).toBe("bottom");
  // Rows on both sides: beside the smiley, never over either bubble.
  expect(
    preferTraySide(bubble, tray, "assistant", {
      above: pill,
      below: rect(372, 420),
    })
  ).toBe("side");
  // The viewport (less the composer dock) counts as an obstacle too: the
  // last message with no room below stays above; the first with no room
  // above goes below; squeezed between both, beside.
  const viewport = rect(0, 800, 0, 1000);
  expect(preferTraySide(rect(740, 790), tray, "assistant", { viewport })).toBe(
    "top"
  );
  expect(preferTraySide(rect(20, 80), tray, "assistant", { viewport })).toBe(
    "bottom"
  );
  expect(
    preferTraySide(rect(20, 80), tray, "assistant", {
      viewport,
      below: rect(92, 140),
    })
  ).toBe("side");
});

it("opens the tray below a bot bubble that sits 8 px under the previous one", async () => {
  await mount(new FakeRelay({ history: [original, second] }));
  await screen.findByText("Second message");
  const viewport = host().closest<HTMLElement>(
    '[data-slot="message-scroller-viewport"]'
  )!;
  viewport.getBoundingClientRect = () => rect(0, 800, 0, 1000);
  Object.defineProperty(viewport, "clientWidth", { value: 1000 });
  Object.defineProperty(viewport, "clientHeight", { value: 800 });
  const root = document.documentElement;
  const widths = Object.getOwnPropertyDescriptors(root);
  Object.defineProperty(root, "clientWidth", {
    value: 1000,
    configurable: true,
  });
  Object.defineProperty(root, "clientHeight", {
    value: 800,
    configurable: true,
  });
  afterRoot = () => {
    for (const key of ["clientWidth", "clientHeight"] as const)
      if (widths[key]) Object.defineProperty(root, key, widths[key]);
      else delete (root as unknown as Record<string, unknown>)[key];
  };
  host().getBoundingClientRect = () => rect(200, 292, 20, 400);
  host("b").querySelector<HTMLElement>(
    '[data-slot="message-anchor"]'
  )!.getBoundingClientRect = () => rect(300, 400, 20, 400);
  await reveal("b");
  const bar = await tray();
  expect(
    bar.closest<HTMLElement>('[data-slot="reaction-tray"]')!.dataset.prefer
  ).toBe("bottom");
  await waitFor(() =>
    expect(
      document.querySelector<HTMLElement>('[data-slot="reaction-tray"]')
        ?.parentElement?.dataset.side
    ).toBe("bottom")
  );
});

it("opens the tray below the first message of a day in the transcript", async () => {
  await mount(
    new FakeRelay({
      history: [
        {
          ...original,
          metadata: { tanstack: { createdAt: "2026-10-01T10:00:00Z" } },
        },
      ],
    })
  );
  const row = host().closest<HTMLElement>(
    '[data-slot="message-scroller-item"]'
  )!;
  const pill = row.previousElementSibling?.matches(
    '[data-slot="day-separator"]'
  )
    ? (row.previousElementSibling.firstElementChild as HTMLElement)
    : null;
  expect(pill).toBeTruthy();
  const viewport = host().closest<HTMLElement>(
    '[data-slot="message-scroller-viewport"]'
  )!;
  viewport.getBoundingClientRect = () => rect(0, 800, 0, 1000);
  // The positioner clips to the viewport's client box and the window's
  // (jsdom: 0×0, so every side would overflow and the flip picks "top").
  Object.defineProperty(viewport, "clientWidth", { value: 1000 });
  Object.defineProperty(viewport, "clientHeight", { value: 800 });
  const root = document.documentElement;
  const widths = Object.getOwnPropertyDescriptors(root);
  Object.defineProperty(root, "clientWidth", {
    value: 1000,
    configurable: true,
  });
  Object.defineProperty(root, "clientHeight", {
    value: 800,
    configurable: true,
  });
  afterRoot = () => {
    for (const key of ["clientWidth", "clientHeight"] as const)
      if (widths[key]) Object.defineProperty(root, key, widths[key]);
      else delete (root as unknown as Record<string, unknown>)[key];
  };
  // The affordance anchors to the hidden trigger covering the bubble.
  const anchor = host().querySelector<HTMLElement>(
    '[data-slot="message-anchor"]'
  )!;
  anchor.getBoundingClientRect = () => rect(100, 160, 20, 400);
  pill!.getBoundingClientRect = () => rect(60, 84, 180, 280);
  await reveal();
  const bar = await tray();
  // Our rule hands the primitive `side="bottom"`, and it keeps it.
  expect(
    bar.closest<HTMLElement>('[data-slot="reaction-tray"]')!.dataset.prefer
  ).toBe("bottom");
  await waitFor(() =>
    expect(
      document.querySelector<HTMLElement>('[data-slot="reaction-tray"]')
        ?.parentElement?.dataset.side
    ).toBe("bottom")
  );
});

it("hides while the transcript scrolls and returns on the next pointer move", async () => {
  await mount();
  const viewport = host().closest<HTMLElement>(
    '[data-slot="message-scroller-viewport"]'
  )!;
  await reveal();
  fireEvent.scroll(viewport);
  await waitFor(() =>
    expect(popup()?.hasAttribute("data-scrolling")).toBe(true)
  );
  fireEvent.pointerMove(host());
  await waitFor(() =>
    expect(popup()?.hasAttribute("data-scrolling")).toBe(false)
  );
});

it("lifts the hovered quick reaction and eases its neighbours aside, then Escape closes the tray before the affordance", async () => {
  await mount();
  await reveal();
  const bar = await tray();
  const quick = within(bar).getAllByRole("button", { name: /^React / });
  expect(quick).toHaveLength(6);
  fireEvent.pointerEnter(quick[1]!, { pointerType: "mouse" });
  expect(quick[1]!.dataset.lift).toBe("up");
  expect(quick[0]!.dataset.lift).toBe("left");
  expect(quick[2]!.dataset.lift).toBe("right");
  expect(quick[3]!.dataset.lift).toBeUndefined();
  fireEvent.pointerLeave(quick[1]!);
  expect(quick[1]!.dataset.lift).toBeUndefined();
  // Touch does not lift (no false hover on tap).
  fireEvent.pointerEnter(quick[1]!, { pointerType: "touch" });
  expect(quick[1]!.dataset.lift).toBeUndefined();
  fireEvent.keyDown(bar, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
  expect(popup()?.hasAttribute("data-open")).toBe(true);
  fireEvent.keyDown(smiley(), { key: "Escape" });
  await waitFor(() => expect(popup()).toBeNull());
});

it("toggles reactions through the transport and restores them on hydration", async () => {
  const relay = await mount();
  await reveal();
  const bar = await tray();
  fireEvent.click(within(bar).getByRole("button", { name: "React 👍" }));
  const pill = await screen.findByRole("button", {
    name: "Remove 👍 reaction",
  });
  expect(
    pill.closest('[data-slot="bubble-reactions"]')?.getAttribute("data-align")
  ).toBe("end");
  await waitFor(() =>
    expect(
      within(bar)
        .getByRole("button", { name: "React 👍" })
        .getAttribute("aria-pressed")
    ).toBe("true")
  );
  expect(
    (await relay.ai.hydrate({ threadId: relay.threadId })).messages[0]?.metadata
      ?.abacus?.reactions
  ).toEqual(["👍"]);
  fireEvent.click(pill);
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Remove 👍 reaction" })
    ).toBeNull()
  );
  expect(
    (await relay.ai.hydrate({ threadId: relay.threadId })).messages[0]?.metadata
      ?.abacus?.reactions
  ).toEqual([]);
});

it("shows a reaction optimistically and rolls it back when main rejects it", async () => {
  const relay = new FakeRelay({ history: [original] });
  let release!: () => void;
  relay.faults.react = () => null;
  relay.source.react = async (input) => {
    relay.stats.react += 1;
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    if (relay.stats.react === 1) throw new Error("rejected");
    relay.emit({
      type: "CUSTOM",
      name: "message.reactions",
      value: input,
      timestamp: Date.now(),
    } as never);
  };
  await mount(relay);
  await reveal();
  const bar = await tray();
  fireEvent.click(within(bar).getByRole("button", { name: "React 👍" }));
  // The pill and the pressed quick reaction appear before main answers.
  const pill = await screen.findByRole("button", {
    name: "Remove 👍 reaction",
  });
  expect(pill).toBeTruthy();
  expect(
    within(bar)
      .getByRole("button", { name: "React 👍" })
      .getAttribute("aria-pressed")
  ).toBe("true");
  await act(async () => release());
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Remove 👍 reaction" })
    ).toBeNull()
  );
  expect(within(host()).getByRole("alert").textContent).toBe(
    "Could not complete the action"
  );
  expect(
    (await relay.ai.hydrate({ threadId: relay.threadId })).messages[0]?.metadata
      ?.abacus?.reactions ?? []
  ).toEqual([]);
  // The next attempt sticks.
  fireEvent.click(within(bar).getByRole("button", { name: "React 👍" }));
  await screen.findByRole("button", { name: "Remove 👍 reaction" });
  await act(async () => release());
  await waitFor(() =>
    expect((relay.log.at(-1)!.event as { name?: string }).name).toBe(
      "message.reactions"
    )
  );
  expect(
    screen.getByRole("button", { name: "Remove 👍 reaction" })
  ).toBeTruthy();
});

it("keeps a reply draft, sends the attributed quote and renders only the user's words with a jump card", async () => {
  const relay = await mount(
    new FakeRelay({
      history: [original],
      onSend: (input, r) => {
        const message = input.messages[0]!;
        const text = message.parts
          .flatMap((part) => (part.type === "text" ? [part.content] : []))
          .join("");
        r.emitAll([
          b.runStarted(input.runId),
          ...b.text(message.id, "user", text, { metadata: message.metadata }),
          b.runFinished(input.runId),
        ]);
        return { runId: input.runId, status: "started" };
      },
    })
  );
  await reveal();
  fireEvent.click(
    within(await menu()).getByRole("menuitem", { name: "Reply" })
  );
  expect(draftStore.state[relay.threadId]?.replyTo).toEqual({
    messageId: "a",
    role: "assistant",
    excerpt: "**Hello** there",
  });
  const field = screen.getByRole("textbox", { name: "Message Chief of Staff" });
  await waitFor(() => expect(document.activeElement).toBe(field));
  // The preview lives inside the composer surface, above the text area.
  const preview = document.querySelector('[data-slot="reply-preview"]')!;
  expect(preview.parentElement).toBe(field.parentElement);
  expect(
    preview.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  fireEvent.change(field, { target: { value: "Thanks" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await waitFor(() => expect(relay.stats.send).toHaveLength(1));
  await screen.findByText("Thanks");
  const submitted = relay.stats.send[0]!.messages[0]!;
  expect(submitted.parts).toEqual([
    { type: "text", content: "> Assistant:\n> **Hello** there\n\nThanks" },
  ]);
  expect(
    (submitted.metadata as { abacus: { userText: UserTextTags } }).abacus
      .userText.visibleFrom
  ).toBe(32);
  const scroll = vi.fn();
  host().scrollIntoView = scroll;
  fireEvent.click(
    await screen.findByRole("button", { name: "Go to original message" })
  );
  await waitFor(() =>
    expect(scroll).toHaveBeenCalledWith({
      block: "center",
      behavior: "instant",
    })
  );
  expect(host().hasAttribute("data-highlighted")).toBe(true);
  expect(
    document.querySelector('[data-slot="reply-quote"][data-variant="bubble"]')
  ).toBeTruthy();
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Cancel reply" })).toBeNull()
  );
});

it("cancels replies with Escape from the composer only, and composes attachments after the quote", async () => {
  await mount();
  await reveal();
  fireEvent.click(
    within(await menu()).getByRole("menuitem", { name: "Reply" })
  );
  const field = screen.getByRole("textbox", { name: "Message Chief of Staff" });
  // Escape elsewhere (the message, the document) leaves the reply alone.
  fireEvent.keyDown(host(), { key: "Escape" });
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.getByRole("button", { name: "Cancel reply" })).toBeTruthy();
  fireEvent.keyDown(field, { key: "Escape" });
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Cancel reply" })).toBeNull()
  );
  const replyTo = {
    messageId: "a",
    role: "assistant" as const,
    excerpt: "line one\nline two",
  };
  expect(composeReply("See this\n@/repo/file.txt", replyTo).text).toBe(
    "> Assistant:\n> line one\n> line two\n\nSee this\n@/repo/file.txt"
  );
  await act(async () => {
    updateDraft("t-1", (draft) => ({ ...draft, replyTo }));
  });
  expect(screen.getByRole("button", { name: "Cancel reply" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel reply" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Cancel reply" })).toBeNull()
  );
  expect(document.activeElement).toBe(
    screen.getByRole("textbox", { name: "Message Chief of Staff" })
  );
});

it("reveals on a phone tap and offers the complete reaction grid from the tray", async () => {
  await mount();
  const media = window.matchMedia;
  window.matchMedia = (query) => ({
    ...media(query),
    matches: query === "(max-width: 799px)",
  });
  try {
    fireEvent.click(host());
    await waitFor(() => expect(popup()?.hasAttribute("data-open")).toBe(true));
    const bar = await tray();
    fireEvent.click(
      within(bar).getByRole("button", { name: "More reactions" })
    );
    const cell = await screen.findByRole("button", { name: "React 🤔" });
    expect(cell.closest('[data-slot="message-actions"]')?.className).toContain(
      "grid-cols-8"
    );
    // A second tap puts it away.
    fireEvent.keyDown(cell, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    fireEvent.click(host());
    await waitFor(() => expect(popup()).toBeNull());
  } finally {
    window.matchMedia = media;
  }
});

it("restores a reply preview after navigation and sends an attachment-only reply", async () => {
  const relay = await mount();
  await reveal();
  fireEvent.click(
    within(await menu()).getByRole("menuitem", { name: "Reply" })
  );
  await current!.cleanup();
  current = await renderRelay(relay, "bot");
  expect(
    await screen.findByRole("button", { name: "Cancel reply" })
  ).toBeTruthy();
  await act(async () =>
    updateDraft(relay.threadId, (draft) => ({
      ...draft,
      attachments: [
        {
          id: "file",
          name: "notes.txt",
          path: "/repo/notes.txt",
          state: "done",
        },
      ],
    }))
  );
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(relay.stats.send).toHaveLength(1));
  expect(relay.stats.send[0]?.messages[0]?.parts).toEqual([
    {
      type: "text",
      content: "> Assistant:\n> **Hello** there\n\n@/repo/notes.txt",
    },
  ]);
  expect(
    screen.getByRole("button", { name: "Go to original message" })
  ).toBeTruthy();
});

// TODO: re-enable with windowing
it.skip("jumps to an unmounted original without exceeding the transcript row budget", async () => {
  const history = Array.from({ length: 150 }, (_, index) => ({
    id: `original-${index}`,
    role: "assistant" as const,
    parts: [{ type: "text" as const, content: `Message ${index}` }],
  }));
  const relay = new FakeRelay({
    history: [
      ...history,
      {
        id: "reply",
        role: "user",
        parts: [{ type: "text", content: "Revisit this" }],
        metadata: {
          abacus: {
            userText: {
              replyTo: {
                messageId: "original-0",
                role: "assistant",
                excerpt: "Message 0",
              },
            },
          },
        },
      },
    ],
  });
  relay.emitAll(b.sessionReady());
  current = await renderRelay(relay, "bot");
  await screen.findByText("Revisit this");
  expect(
    document.querySelector('[data-message-target="original-0"]')
  ).toBeNull();
  const previous = HTMLElement.prototype.scrollIntoView;
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  try {
    fireEvent.click(
      screen.getByRole("button", { name: "Go to original message" })
    );
    await waitFor(() =>
      expect(
        document
          .querySelector('[data-message-target="original-0"]')
          ?.hasAttribute("data-highlighted")
      ).toBe(true)
    );
    expect(scroll).toHaveBeenCalled();
    expect(
      document.querySelectorAll(
        '[data-slot="message-scroller-item"][data-message-id]'
      ).length
    ).toBeLessThanOrEqual(100);
  } finally {
    HTMLElement.prototype.scrollIntoView = previous;
  }
});

it("right-click offers the bot's feedback, sharing its state with the hover menu", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  clearFeedbackStates();
  const send = vi.fn(async (_id: string, _rating: string) => ({
    ok: true as const,
  }));
  const relay = new FakeRelay({ history: [original] });
  relay.emitAll(b.sessionReady());
  current = await renderRelay(
    relay,
    "bot",
    {},
    {
      slots: {
        decorateMessage: (message) =>
          message.id === "a"
            ? { actions: <MessageFeedback id="t-1:a" send={send} /> }
            : null,
      },
    }
  );
  await screen.findByText("there", { exact: false });
  fireEvent.contextMenu(host());
  const context = await screen.findByRole("menu");
  expect(
    within(context)
      .getAllByRole("menuitem")
      .map((item) => item.textContent)
  ).toEqual(["Reply", "Copy message"]);
  const good = within(context).getByRole("button", { name: "Good response" });
  within(context).getByRole("button", { name: "Bad response" });
  expect(good.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(good);
  settleThumbs();
  expect(send).toHaveBeenLastCalledWith("up", undefined);
  await waitFor(() => expect(good.getAttribute("aria-pressed")).toBe("true"));
  // The comment flow opens from the same control.
  await screen.findByRole("textbox", { name: "Tell us more" });
  fireEvent.keyDown(context, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  // The hover menu's footer shows the rating given from the right-click menu.
  await reveal();
  const hover = await menu();
  expect(
    within(hover)
      .getByRole("button", { name: "Good response" })
      .getAttribute("aria-pressed")
  ).toBe("true");
});

it("sessions carry one action row per assistant turn, at its end, with the turn's prose", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const relay = new FakeRelay({
    history: [
      { id: "u1", role: "user", parts: [{ type: "text", content: "first" }] },
      original,
      second,
      { id: "u2", role: "user", parts: [{ type: "text", content: "again" }] },
      {
        id: "c",
        role: "assistant",
        parts: [{ type: "text", content: "Third answer" }],
      },
    ],
  });
  relay.emitAll(b.sessionReady());
  const send = vi.fn(async (_id: string, _rating: string) => ({
    ok: true as const,
  }));
  const decorated: string[] = [];
  current = await renderRelay(
    relay,
    "session",
    {},
    {
      slots: {
        decorateMessage: (message) => {
          decorated.push(message.id);
          return {
            actions: (
              <MessageFeedback
                id={`t-1:${message.id}`}
                send={(rating) => send(message.id, rating) as never}
              />
            ),
          };
        },
      },
    }
  );
  await screen.findByText("Third answer");
  const turns = document.querySelectorAll('[data-slot="turn-actions"]');
  expect(turns).toHaveLength(2);
  // Thumbs are shown once per turn, never per message.
  expect(screen.getAllByRole("button", { name: "Good response" })).toHaveLength(
    2
  );
  const first = turns[0] as HTMLElement;
  // The first turn's row is in flow after "Second message", not floating.
  const row = first.querySelector<HTMLElement>(
    '[data-slot="session-message-actions"]'
  )!;
  expect(row.className).not.toContain("absolute");
  expect(row.className).not.toContain("pointer-events-none");
  expect(
    screen.getByText("Second message").compareDocumentPosition(first) &
      Node.DOCUMENT_POSITION_FOLLOWING
  ).toBeTruthy();
  const writeText = vi.fn(async () => {});
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  fireEvent.click(within(first).getByRole("button", { name: "Copy message" }));
  expect(writeText).toHaveBeenCalledWith("**Hello** there\n\nSecond message");
  // Rating keys on the turn's last assistant message.
  fireEvent.click(within(first).getByRole("button", { name: "Good response" }));
  settleThumbs();
  expect(send).toHaveBeenCalledWith("b", "up");
  // Each user message has its Copy directly under its bubble.
  const userRow = document
    .querySelector('[data-message-target="u1"]')!
    .querySelector('[data-slot="session-message-actions"]')!;
  expect(
    within(userRow as HTMLElement).getByRole("button", { name: "Copy message" })
  ).toBeTruthy();
  expect(
    within(userRow as HTMLElement).queryByRole("button", { name: "Reply" })
  ).toBeNull();
  expect(within(first).queryByRole("button", { name: "Reply" })).toBeNull();
  expect(userRow.className).toContain("[@media(hover:none)]:opacity-100");
  expect(userRow.className).toContain("group-focus-within/message:opacity-100");
  const text = document.querySelector<HTMLElement>("[data-message-text]")!;
  text.focus();
  fireEvent.keyDown(text, { key: "a", metaKey: true });
  const selection = document.getSelection()!;
  const selected = selection.toString();
  expect(selected.length).toBeGreaterThan(0);
  expect(
    fireEvent.mouseDown(
      within(first).getByRole("button", { name: "Copy message" })
    )
  ).toBe(false);
  expect(selection.toString()).toBe(selected);
  vi.unstubAllGlobals();
});

it("sessions show no turn row while the turn is still running", async () => {
  const relay = new FakeRelay({
    history: [
      { id: "u1", role: "user", parts: [{ type: "text", content: "go" }] },
      original,
    ],
  });
  relay.emitAll([...b.sessionReady(), b.runStarted("live")]);
  current = await renderRelay(
    relay,
    "session",
    {},
    {
      slots: {
        decorateMessage: () => ({
          actions: (
            <MessageFeedback id="t-1:live" send={async () => ({ ok: true })} />
          ),
        }),
      },
    }
  );
  await screen.findByText("there", { exact: false });
  expect(document.querySelector('[data-slot="turn-actions"]')).toBeNull();
});

it("sessions render the decoration's before and after around an assistant turn, and anchor it for reply jumps", async () => {
  const relay = new FakeRelay({
    history: [
      { id: "u1", role: "user", parts: [{ type: "text", content: "go" }] },
      original,
    ],
  });
  relay.emitAll(b.sessionReady());
  current = await renderRelay(
    relay,
    "session",
    {},
    {
      slots: {
        decorateMessage: (message) =>
          message.role === "assistant"
            ? {
                before: <div data-testid="deco-before" />,
                after: <div data-testid="deco-after">Files card</div>,
              }
            : null,
      },
    }
  );
  await screen.findByText("Files card");
  expect(screen.getByTestId("deco-before")).toBeTruthy();
  expect(host("a").getAttribute("data-role")).toBe("assistant");
  expect(within(host("a")).getByText("Files card")).toBeTruthy();
});

it("sessions keep one run header through reasoning between calls", async () => {
  const toolCall = (id: string, name: string) => ({
    type: "tool-call" as const,
    id,
    name,
    arguments: "{}",
    state: "input-complete" as const,
  });
  const relay = new FakeRelay({
    history: [
      {
        id: "m1",
        role: "assistant",
        parts: [toolCall("c1", "bash"), { type: "thinking", content: "hm" }],
      },
      {
        id: "m2",
        role: "assistant",
        parts: [{ type: "thinking", content: "next" }, toolCall("c2", "read")],
      },
    ],
  });
  relay.emitAll(b.sessionReady());
  current = await renderRelay(relay, "session");
  await screen.findByText(/Ran 1 command and read 1 file/);
  expect(document.querySelectorAll('[data-slot="tool-group"]')).toHaveLength(1);
});

it("sessions never render Copy or feedback for tool-only messages with blank text", async () => {
  const relay = new FakeRelay({
    history: [
      {
        id: "tools-only",
        role: "assistant",
        parts: [
          { type: "text", content: "  \n" },
          {
            type: "tool-call",
            id: "c-only",
            name: "bash",
            arguments: "{}",
            state: "input-complete",
          },
        ],
      },
    ],
  });
  relay.emitAll(b.sessionReady());
  current = await renderRelay(
    relay,
    "session",
    {},
    {
      slots: {
        decorateMessage: () => ({ actions: <button>Feedback</button> }),
      },
    }
  );
  await screen.findByText("Ran 1 command");
  expect(screen.queryByRole("button", { name: "Copy message" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Feedback" })).toBeNull();
  expect(
    document.querySelector('[data-slot="session-message-actions"]')
  ).toBeNull();
});

it("allows selection through the context-menu trigger and preserves it on action mouse-down", async () => {
  await mount();
  const text = host().querySelector<HTMLElement>("[data-message-text]")!;
  const trigger = text.closest('[data-slot="context-menu-trigger"]')!;
  expect(trigger.classList.contains("select-text")).toBe(true);
  expect(trigger.classList.contains("select-none")).toBe(false);
  text.focus();
  fireEvent.keyDown(text, { key: "a", metaKey: true });
  const selection = document.getSelection()!;
  const before = selection.toString();
  expect(before.length).toBeGreaterThan(0);
  await reveal();
  expect(fireEvent.mouseDown(smiley())).toBe(false);
  expect(selection.toString()).toBe(before);
});

it.each(["bot", "session"] as const)(
  "%s: a reply that opens with thinking is rated by its text, through success, failure, retry, switch and clear",
  async (skin) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    clearFeedbackStates();
    const reply = {
      id: "r",
      role: "assistant" as const,
      parts: [
        { type: "thinking" as const, content: "Weighing it" },
        { type: "text" as const, content: "Use the second option." },
      ],
    };
    const relay = new FakeRelay({
      history: [
        { id: "u", role: "user", parts: [{ type: "text", content: "Which?" }] },
        reply,
      ],
    });
    relay.emitAll(b.sessionReady());
    const outcomes: TurnFeedbackOutcome[] = [];
    const send = vi.fn(
      async (_segmentId: string, _rating: string, _comment?: string) =>
        outcomes.shift() ?? { ok: true }
    );
    current = await renderRelay(
      relay,
      skin,
      {},
      {
        slots: {
          decorateMessage: (message, context) => {
            // As the routes do: the stored message, not the shown one.
            const stored = context.messages.find(
              (row) => row.id === message.id
            );
            const segmentId = stored == null ? null : feedbackSegmentId(stored);
            if (segmentId == null) return null;
            const control = (
              <MessageFeedback
                id={`t-1:${segmentId}`}
                send={(rating, comment) => send(segmentId, rating, comment)}
              />
            );
            // As the routes place it: under a bot reply, in a session's row.
            return skin === "bot" ? { after: control } : { actions: control };
          },
        },
      }
    );
    await screen.findByText("Use the second option.");
    const thumb = (name: string) => screen.getByRole("button", { name });
    const status = async (text: string) =>
      waitFor(() =>
        expect(
          screen
            .getAllByRole("status")
            .some((node) => node.textContent === text)
        ).toBe(true)
      );
    // The popover's Send, not the composer's.
    const sendButton = () =>
      within(field().form!).getByRole("button", { name: "Send" });
    const field = () =>
      screen.getByRole("textbox", {
        name: "Tell us more",
      }) as HTMLTextAreaElement;

    fireEvent.click(thumb("Good response"));
    settleThumbs();
    await status("Thanks for the feedback");
    expect(send).toHaveBeenLastCalledWith("r#1", "up", undefined);
    expect(field().placeholder).toBe("What did you like?");

    fireEvent.click(thumb("Bad response"));
    settleThumbs();
    await waitFor(() =>
      expect(thumb("Bad response").getAttribute("aria-pressed")).toBe("true")
    );
    expect(thumb("Good response").getAttribute("aria-pressed")).toBe("false");
    await status("Thanks for the feedback");
    expect(field().placeholder).toBe("What went wrong?");
    fireEvent.change(field(), { target: { value: "Too vague" } });
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(send).toHaveBeenLastCalledWith("r#1", "down", "Too vague")
    );
    await status("Thanks for the feedback");

    // The server refuses: the error shows, the comment and thumb stay.
    outcomes.push({ ok: false, reason: "failed" });
    fireEvent.change(field(), { target: { value: "Too vague, and wrong" } });
    fireEvent.click(sendButton());
    await status("Couldn't send your feedback. Please try again.");
    expect(field().value).toBe("Too vague, and wrong");
    expect(thumb("Bad response").getAttribute("aria-pressed")).toBe("true");
    expect(field().placeholder).toBe("What went wrong?");
    fireEvent.click(sendButton());
    await status("Thanks for the feedback");
    expect(send).toHaveBeenLastCalledWith(
      "r#1",
      "down",
      "Too vague, and wrong"
    );

    // Switch back to up, then withdraw it.
    fireEvent.click(thumb("Good response"));
    settleThumbs();
    await waitFor(() =>
      expect(send).toHaveBeenLastCalledWith("r#1", "up", undefined)
    );
    await status("Thanks for the feedback");
    fireEvent.click(thumb("Good response"));
    settleThumbs();
    await waitFor(() =>
      expect(send).toHaveBeenLastCalledWith("r#1", "clear", undefined)
    );
    await waitFor(() =>
      expect(thumb("Good response").getAttribute("aria-pressed")).toBe("false")
    );
    expect(thumb("Bad response").getAttribute("aria-pressed")).toBe("false");
    expect(send).toHaveBeenCalledTimes(7);
  }
);

it("replies to the text selected in one message, quoting its first 300 characters; offers nothing across two, and hides on scroll", async () => {
  const long = `${"word ".repeat(59)}abcd👍🏽 ${"word ".repeat(10)}there`;
  const relay = await mount(
    new FakeRelay({
      history: [
        { ...original, parts: [{ type: "text" as const, content: long }] },
        second,
      ],
    })
  );
  const text = (id: string) =>
    document.querySelector(`[data-message-id="${id}"] [data-message-text] p`)!
      .firstChild!;
  const select = (from: Node, to: Node) => {
    const range = document.createRange();
    range.setStart(from, 0);
    range.setEnd(to, to.textContent!.length);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  const button = () =>
    document.querySelector<HTMLElement>('[data-slot="selection-reply"]');

  select(text("a"), text("b"));
  await act(async () => {});
  expect(button()).toBeNull();

  select(text("a"), text("a"));
  await waitFor(() => expect(button()?.textContent).toBe("Reply"));
  fireEvent.scroll(document);
  expect(button()).toBeNull();
  // Once the scroll stops, it comes back over the selection still there.
  await waitFor(() => expect(button()?.textContent).toBe("Reply"));

  select(text("a"), text("a"));
  await waitFor(() => expect(button()?.textContent).toBe("Reply"));
  fireEvent.click(button()!);
  expect(draftStore.state[relay.threadId]?.replyTo).toEqual({
    messageId: "a",
    role: "assistant",
    // Cut after the emoji, not inside it.
    excerpt: `${"word ".repeat(59)}abcd👍🏽…`,
  });
  expect(button()).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Message Chief of Staff" })
    )
  );
});

it("quotes the author of the innermost message, leaves screen-reader text out, and takes Tab only from the selected text", async () => {
  const relay = new FakeRelay({
    history: [
      original,
      {
        id: "u",
        role: "user" as const,
        parts: [{ type: "text" as const, content: "Revisit this" }],
        metadata: {
          abacus: {
            userText: {
              replyTo: {
                messageId: "a",
                role: "assistant",
                excerpt: "Quoted words",
              },
            },
          },
        },
      },
    ],
  });
  relay.emitAll(b.sessionReady());
  current = await renderRelay(relay, "bot");
  await screen.findByText("Revisit this");
  const select = (node: Node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  const button = () =>
    document.querySelector<HTMLElement>('[data-slot="selection-reply"]');
  const quote = document.querySelector<HTMLElement>(
    '[data-message-id="u"] [data-slot="reply-quote"]'
  )!;
  const quoted = [...quote.querySelectorAll("span")].find(
    (span) => span.textContent === "Quoted words"
  )!;
  select(quoted);
  await waitFor(() => expect(button()).not.toBeNull());
  fireEvent.click(button()!);
  const draft = Object.values(draftStore.state).find((d) => d?.replyTo != null);
  expect(draft?.replyTo).toEqual({
    messageId: "a",
    role: "assistant",
    excerpt: "Quoted words",
  });

  // From the user's words back into the quote above them, either way: two
  // authors, so no Reply.
  const own = document.querySelector<HTMLElement>(
    '[data-message-id="u"] [data-message-text] p'
  )!.firstChild!;
  for (const [from, to] of [
    [own, quoted.firstChild!],
    [quoted.firstChild!, own],
  ] as const) {
    document.getSelection()!.setBaseAndExtent(from, 1, to, 2);
    document.dispatchEvent(new Event("selectionchange"));
    await act(async () => {});
    expect(button()).toBeNull();
  }

  // Screen-reader-only words are not part of what was selected.
  const paragraph = document.querySelector<HTMLElement>(
    '[data-message-id="u"] [data-message-text] p'
  )!;
  const hidden = document.createElement("span");
  hidden.className = "sr-only";
  hidden.textContent = " (hidden)";
  paragraph.append(hidden);
  paragraph.tabIndex = -1;
  select(paragraph);
  await waitFor(() => expect(button()).not.toBeNull());

  // Tab from a control in the message keeps its own way; from the text it reaches Reply.
  const link = document.createElement("a");
  link.href = "#x";
  link.textContent = "link";
  paragraph.append(link);
  link.focus();
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(link);
  link.remove();
  paragraph.focus();
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(button());
  fireEvent.keyDown(button()!, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(paragraph);
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  fireEvent.click(button()!);
  const all = Object.values(draftStore.state).map((d) => d?.replyTo?.excerpt);
  expect(all).toContain("Revisit this");
});

// Review: Reply showed over the composer for words scrolled under it; a
// drag in a sent quote card could not select; Shift+Tab stayed on Reply.
it("offers Reply only where the transcript shows above the composer, keeps quote cards selectable, and lets Shift+Tab leave", async () => {
  const observed: Element[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(el: Element) {
        observed.push(el);
      }
      unobserve() {}
      disconnect() {}
    }
  );
  const relay = new FakeRelay({
    history: [
      original,
      {
        id: "u",
        role: "user" as const,
        parts: [{ type: "text" as const, content: "Revisit this" }],
        metadata: {
          abacus: {
            userText: {
              replyTo: {
                messageId: "a",
                role: "assistant",
                excerpt: "Quoted words",
              },
            },
          },
        },
      },
    ],
  });
  relay.emitAll(b.sessionReady());
  current = await renderRelay(relay, "bot");
  await screen.findByText("Revisit this");
  const button = () =>
    document.querySelector<HTMLElement>('[data-slot="selection-reply"]');
  const dock = document.querySelector<HTMLElement>(
    '[data-slot="composer-dock"]'
  )!;
  // A composer that grows is watched on its own.
  expect(observed).toContain(dock);
  document.querySelector<HTMLElement>(
    '[data-slot="message-scroller-viewport"]'
  )!.getBoundingClientRect = () => rect(0, 700, 0, 500);
  dock.getBoundingClientRect = () => rect(550, 700, 0, 500);
  let line = rect(620, 640);
  const select = (node: Node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    range.getClientRects = () => [line] as unknown as DOMRectList;
    range.getBoundingClientRect = () => line;
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  };
  const paragraph = document.querySelector<HTMLElement>(
    '[data-message-id="u"] [data-message-text] p'
  )!;
  select(paragraph);
  await act(async () => {});
  expect(button()).toBeNull();
  line = rect(550, 560);
  select(paragraph);
  await act(async () => {});
  // Touching the composer's edge is not on show.
  expect(button()).toBeNull();
  line = rect(100, 120);
  select(paragraph);
  await waitFor(() => expect(button()).not.toBeNull());

  // From focus on the page itself, Tab reaches Reply and Shift+Tab goes back
  // to the message text, which takes focus.
  (document.activeElement as HTMLElement | null)?.blur();
  expect(document.activeElement).toBe(document.body);
  fireEvent.keyDown(document.body, { key: "Tab" });
  expect(document.activeElement).toBe(button());
  fireEvent.keyDown(button()!, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(paragraph.closest("[data-message-text]"));
  // A return target that is gone leaves Shift+Tab to the browser.
  fireEvent.keyDown(document.activeElement!, { key: "Tab" });
  expect(document.activeElement).toBe(button());
  paragraph.closest("[data-message-text]")!.remove();
  expect(fireEvent.keyDown(button()!, { key: "Tab", shiftKey: true })).toBe(
    true
  );

  // The quote card's words are not in a <button> (which the transcript
  // makes unselectable); a click after a drag selected them does not jump,
  // a plain click and Enter do.
  const jump = screen.getByRole("button", { name: "Go to original message" });
  expect(jump.tagName).not.toBe("BUTTON");
  expect(jump.closest("button")).toBeNull();
  const host = document.querySelector<HTMLElement>(
    '[data-message-id="a"] [data-message-target]'
  );
  const scroll = vi.fn();
  if (host) host.scrollIntoView = scroll;
  select(jump);
  fireEvent.click(jump);
  expect(scroll).not.toHaveBeenCalled();
  document.getSelection()!.removeAllRanges();
  fireEvent.keyDown(jump, { key: "Enter" });
  await waitFor(() => expect(scroll).toHaveBeenCalled());
  vi.unstubAllGlobals();
});
