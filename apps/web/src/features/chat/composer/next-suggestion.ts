/**
 * The chat box's suggested next message (designs: auto-suggest): after a
 * clean reply in a chat that offers it, one short guess at what the user
 * writes next shows faintly in the empty box, after every finished reply,
 * whatever cards sit under it, in any app language. Tab or → puts it in
 * the box (never sends); typing, Esc or a new turn clears it. It stays the
 * chat's while the user is in another chat and shows again on their return.
 */
import type { UIMessage } from "@tanstack/ai-client";
import { useEffect, useRef, useState } from "react";

import { turnLastWords, turnsOf } from "#renderer/lib/bot-turns/turns";
import { draftStore } from "#renderer/lib/continuity/composer-drafts";
import { hiddenUserMessage, userMessageText } from "#renderer/lib/user-message";

import type { ThreadSession } from "../runtime/session";
import { useThreadStore } from "../store/selectors";

/** Each chat's guess, kept while the user is in another chat: chat → its run and text. */
const kept = new Map<string, { runId: string; text: string }>();
/** Chats whose guess is kept: the most recent ones. */
const KEPT_CHATS = 50;
const keep = (threadId: string, runId: string, text: string): void => {
  kept.delete(threadId);
  kept.set(threadId, { runId, text });
  for (const old of kept.keys()) {
    if (kept.size <= KEPT_CHATS) break;
    kept.delete(old);
  }
};
/** Guesses counted shown: each once, however often its chat is opened again. */
const counted = new Set<string>();
/** True the first time `key` (a guess's `key`) is on screen. */
export const firstShown = (key: string): boolean => {
  if (counted.has(key)) return false;
  counted.add(key);
  if (counted.size > 500) counted.delete(counted.values().next().value!);
  return true;
};

/** A moment for a queued message or a note main holds to land before the call. */
const SETTLE_MS = 400;

/**
 * What crosses to main: the guess reads the ask's start and the reply's end,
 * so a pasted page or a long reply never goes over whole (nor past the
 * contract's caps, which would refuse the call).
 */
const ASK_SENT = 2_000;
const REPLY_SENT = 8_000;

/** The user's message and the reply the guess reads, or null when either has no words. */
export const suggestionTurn = (
  messages: readonly UIMessage[]
): { ask: string; reply: string } | null => {
  const turn = turnsOf(messages).at(-1);
  if (turn == null || turn.userIndex < 0) return null;
  const user = messages[turn.userIndex]!;
  if (hiddenUserMessage(user)) return null;
  const replies = turn.assistantIndices.map((index) => messages[index]!);
  const ask = userMessageText(user).trim().slice(0, ASK_SENT);
  const reply = turnLastWords(replies).trim().slice(-REPLY_SENT);
  return ask === "" || reply === "" ? null : { ask, reply };
};

export interface NextSuggestion {
  text: string | null;
  /** The chat and turn it answers, to count it shown once. */
  key: string | null;
  clear(): void;
}

export const useNextSuggestion = ({
  session,
  threadId,
  suggest,
  blocked,
}: {
  session: ThreadSession;
  threadId: string;
  suggest:
    | ((turn: { ask: string; reply: string }) => Promise<string | null>)
    | undefined;
  /** The box could not show it now (queued, read-only, offline). */
  blocked: boolean;
}): NextSuggestion => {
  const outcome = useThreadStore(session, (state) =>
    state.runs.outcomes.at(-1)
  );
  const runId = outcome?.runId ?? null;
  const [shown, setShown] = useState<{
    threadId: string;
    runId: string;
    text: string;
  } | null>(null);
  // Taken away (a routine's chat, a web build): no call, nothing shown.
  const suggestNow = useRef(suggest);
  // Queued, read-only or offline by now: read when the call goes and returns.
  const blockedNow = useRef(blocked);
  useEffect(() => {
    suggestNow.current = suggest;
    blockedNow.current = blocked;
  }, [suggest, blocked]);
  // Only a turn that ends while this chat is open: never one from before.
  const seen = useRef({ threadId, runId });
  // The run the user typed after: a box emptied again during the call is
  // still theirs, never filled with a guess.
  const typedAfter = useRef<string | null>(null);
  // The short wait before the call: a chat left before it ends asks nothing.
  const settle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(settle.current), []);
  useEffect(() => {
    clearTimeout(settle.current);
  }, [threadId]);
  useEffect(() => {
    const before = seen.current;
    seen.current = { threadId, runId };
    if (
      suggest == null ||
      outcome == null ||
      before.threadId !== threadId ||
      before.runId === outcome.runId ||
      outcome.kind !== "success" ||
      // On the free models after the credit wall: no credits for the guess.
      outcome.freeLane != null ||
      blocked
    )
      return;
    const turn = suggestionTurn(session.hostStore.state.messages);
    const empty = () => (draftStore.state[threadId]?.text ?? "") === "";
    // Another turn already under way or waiting (a queued message, a note
    // main holds for this chat): the guess would answer a stale reply.
    const running = () =>
      blockedNow.current ||
      session.hostStore.state.store.state.runs.active != null ||
      session.hostStore.state.outbox.length > 0;
    if (turn == null || !empty()) return;
    const ended = outcome.runId;
    clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      // Typed in by now: no call at all.
      if (
        suggestNow.current == null ||
        seen.current.runId !== ended ||
        typedAfter.current === ended ||
        !empty() ||
        running()
      )
        return;
      void suggest(turn)
        .then((text) => {
          const now = seen.current;
          if (
            text == null ||
            suggestNow.current == null ||
            now.threadId !== threadId ||
            now.runId !== ended ||
            typedAfter.current === ended ||
            !empty() ||
            running()
          )
            return;
          keep(threadId, ended, text);
          setShown({ threadId, runId: ended, text });
        })
        .catch(() => undefined);
    }, SETTLE_MS);
  }, [outcome, runId, suggest, session, threadId, blocked]);
  // Any text in the box ends it, however it got there (typing, a retry that
  // fills the box, a restored draft): it never comes back when emptied.
  useEffect(() => {
    const drafts = draftStore.subscribe(() => {
      if ((draftStore.state[threadId]?.text ?? "") === "") return;
      typedAfter.current = seen.current.runId;
      kept.delete(threadId);
      setShown(null);
    });
    return () => drafts.unsubscribe();
  }, [threadId]);
  // This chat's guess: the one just shown, or the one kept while the user
  // was elsewhere. A new turn leaves it behind.
  const mine =
    shown != null && shown.threadId === threadId ? shown : kept.get(threadId);
  const live =
    mine != null &&
    suggest != null &&
    mine.runId === runId &&
    (draftStore.state[threadId]?.text ?? "") === "";
  return {
    text: live ? mine.text : null,
    key: live ? `${threadId}:${mine.runId}` : null,
    clear: () => {
      kept.delete(threadId);
      setShown(null);
    },
  };
};
