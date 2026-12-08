/**
 * The "New" line: when the user leaves a chat for another one and the chat
 * keeps going, what it received meanwhile sits under the line when they come
 * back. Only the primary pane's chat counts as being in
 * it (lib/navigation/visible-thread.ts). The marks are kept across a quit
 * (this window's storage), so what came after the app closed on a chat, or
 * while the user was in another, still has its line; with nothing new after
 * the mark there is none.
 */
import { useSelector } from "@tanstack/react-store";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { visibleThreadStore } from "#renderer/lib/navigation/visible-thread";

type Row = { id: string; role: string };

const STORED = "chat.awayMarks";

/** Storage can be missing or refuse (a private window): the marks then live in memory only. */
const readStored = (): Map<string, string> => {
  try {
    const raw = globalThis.localStorage?.getItem(STORED);
    const parsed: unknown = raw == null ? null : JSON.parse(raw);
    return new Map(
      Array.isArray(parsed)
        ? parsed.filter(
            (entry): entry is [string, string] =>
              Array.isArray(entry) &&
              typeof entry[0] === "string" &&
              typeof entry[1] === "string"
          )
        : []
    );
  } catch {
    return new Map();
  }
};

/** The last message each chat showed when the user left it. */
const leftAt = readStored();

const store = (): void => {
  try {
    globalThis.localStorage?.setItem(STORED, JSON.stringify([...leftAt]));
  } catch {
    /* kept in memory */
  }
};

export const noteLeft = (threadId: string, lastId: string | null): void => {
  if (lastId == null) return;
  leftAt.delete(threadId);
  leftAt.set(threadId, lastId);
  if (leftAt.size > 500) leftAt.delete(leftAt.keys().next().value!);
  store();
};

/** The mark left for `threadId`, if the user left it. */
export const peekLeft = (threadId: string): string | null =>
  leftAt.get(threadId) ?? null;

/** The visit that came back has read the mark. */
export const forgetLeft = (threadId: string): void => {
  if (leftAt.delete(threadId)) store();
};

/**
 * The message the line goes before: the first one after `mark`, whoever sent
 * it (a queued send that went out while the user was away arrived too). None
 * when nothing came or the mark is not among the loaded messages.
 */
export const awayDividerAt = (
  messages: readonly Row[],
  mark: string | null
): string | null => {
  if (mark == null) return null;
  const from = messages.findIndex((message) => message.id === mark);
  return from < 0 ? null : (messages[from + 1]?.id ?? null);
};

/**
 * Whether the user sent something after `settled`, the last message when the
 * visit's line was placed. By id, not by count: older messages loaded above
 * (scrolling up on return) or trimmed off the top must not move it. Gone from
 * the list, 300 messages came since: the line's own message is gone too.
 */
export const sentSince = (
  messages: readonly Row[],
  settled: string | null
): boolean => {
  if (settled == null) return false;
  const from = messages.findIndex((message) => message.id === settled);
  return (
    from < 0 ||
    messages.slice(from + 1).some((message) => message.role === "user")
  );
};

/**
 * The last message the user has read: the last one, unless a reply is being
 * written into it, whose rest comes after they leave (the line goes above it).
 */
export const lastSeen = (
  messages: readonly Row[],
  working: boolean
): string | null =>
  working && messages.at(-1)?.role === "assistant"
    ? (messages.at(-2)?.id ?? null)
    : (messages.at(-1)?.id ?? null);

type Visit = {
  shown: boolean;
  mark: string | null;
  /** Worked out once, from what had arrived when the visit began. */
  at: string | null;
  /** The last message then; later ones came while watching. */
  settled: string | null;
};

/**
 * The line for this chat. Leaving it (another chat opens in the main pane,
 * or this view goes) notes its last message; coming back works out the line
 * once for the visit. `at` stays for the visit (the transcript splits its
 * rows there); `drawn` turns off once the user sends a message.
 */
export const useAwayDivider = (
  threadId: string,
  messages: readonly Row[],
  enabled: boolean,
  /** A reply is being written now: its message is not read yet. */
  working = false
): { at: string | null; drawn: boolean } => {
  const shown = useSelector(
    visibleThreadStore,
    (current) => enabled && current === threadId
  );
  const last = lastSeen(messages, working);
  const lastRef = useRef(last);
  useLayoutEffect(() => {
    lastRef.current = last;
  }, [last]);
  // Derived when `shown` turns on and when the mark's message is loaded, not
  // set from an effect; content arriving while the user watches never moves
  // or adds the line.
  const [visit, setVisit] = useState<Visit>({
    shown: false,
    mark: null,
    at: null,
    settled: null,
  });
  if (visit.shown !== shown)
    setVisit({
      shown,
      mark: shown ? peekLeft(threadId) : null,
      at: null,
      settled: null,
    });
  else if (
    shown &&
    visit.settled == null &&
    visit.mark != null &&
    messages.some((message) => message.id === visit.mark)
  )
    setVisit({
      ...visit,
      at: awayDividerAt(messages, visit.mark),
      settled: messages.at(-1)?.id ?? null,
    });
  useEffect(() => {
    if (!shown) return;
    forgetLeft(threadId);
    // Quitting closes the window without unmounting: the chat on screen is
    // left then too.
    const closing = () => noteLeft(threadId, lastRef.current);
    globalThis.addEventListener("pagehide", closing);
    return () => {
      globalThis.removeEventListener("pagehide", closing);
      noteLeft(threadId, lastRef.current);
    };
  }, [shown, threadId]);
  return {
    at: visit.at,
    drawn: visit.at != null && !sentSince(messages, visit.settled),
  };
};
