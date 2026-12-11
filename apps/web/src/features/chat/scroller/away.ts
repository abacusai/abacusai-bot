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

type Row = { id: string; role: string; parts?: readonly unknown[] };

/** Between a mark's message id and the size it had (a mark taken mid-reply). */
const SIZE = "\n";

/** How much a message holds: its parts and their text, enough to tell it grew. */
const sizeOf = (message: Row): number =>
  (message.parts ?? []).reduce<number>((total, part) => {
    const piece = part as { text?: unknown; content?: unknown };
    const text =
      typeof piece.text === "string"
        ? piece.text
        : typeof piece.content === "string"
          ? piece.content
          : "";
    return total + 1 + text.length;
  }, 0);

const parseMark = (mark: string): { id: string; size: number | null } => {
  const at = mark.indexOf(SIZE);
  return at < 0
    ? { id: mark, size: null }
    : { id: mark.slice(0, at), size: Number(mark.slice(at + SIZE.length)) };
};

/**
 * What the user leaves a chat at: its last message, and, when a reply is
 * being written into it, how much of it they saw (the rest is new).
 */
export const markOf = (
  messages: readonly Row[],
  working: boolean
): string | null => {
  const last = messages.at(-1);
  if (last == null) return null;
  return working && last.role === "assistant"
    ? `${last.id}${SIZE}${sizeOf(last)}`
    : last.id;
};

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
 * it (a queued send that went out while the user was away arrived too), or
 * the mark's own message when it was being written and grew since. None
 * when nothing came or the mark is not among the loaded messages.
 */
export const awayDividerAt = (
  messages: readonly Row[],
  mark: string | null
): string | null => {
  if (mark == null) return null;
  const { id, size } = parseMark(mark);
  const from = messages.findIndex((message) => message.id === id);
  if (from < 0) return null;
  if (size != null && sizeOf(messages[from]!) !== size) return id;
  return messages[from + 1]?.id ?? null;
};

/**
 * Whether the New line must be brought back to the top of the view, from
 * where it sits (`offset`, px under the view's top) and where it is held
 * (`margin`). Above the top, always; once brought there (`placed`), when it
 * drifts off that place. A line in view that was never moved stays.
 */
export const lineMisplaced = (
  offset: number,
  margin: number,
  placed: boolean
): boolean => offset < 0 || (placed && Math.abs(offset - margin) > 24);

/** The message a mark names. */
export const markedId = (mark: string): string => parseMark(mark).id;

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
  /** A reply is being written now: what comes into it is new. */
  working = false
): { at: string | null; drawn: boolean } => {
  const shown = useSelector(
    visibleThreadStore,
    (current) => enabled && current === threadId
  );
  const last = markOf(messages, working);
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
    messages.some((message) => message.id === markedId(visit.mark!))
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
