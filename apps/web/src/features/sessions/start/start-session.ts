import type { AgentMode, UserTextTags } from "@abacus-ai/contract/agent-types";
import type {
  SessionContinuation,
  SessionRow,
} from "@abacus-ai/contract/contract/rows";
import {
  conversationRefFromKey,
  type ConversationKey,
  draftConversationKey,
  draftConversationRef,
  sessionConversationKey,
  sessionConversationRef,
} from "@abacus-ai/contract/conversation-scope";
import { Store } from "@tanstack/react-store";

import type { Db } from "#renderer/data/db";
import { isRpcError } from "#renderer/data/query-client";
import { getTransport } from "#renderer/data/transport";
import type { AppClient } from "#renderer/data/transport/types";
import { updateDraft } from "#renderer/lib/continuity/composer-drafts";
import { persistedStore } from "#renderer/lib/continuity/registry";
import type { SubmissionEnvelope } from "#renderer/lib/continuity/submission-envelope";
import { IS_ELECTRON } from "#renderer/lib/platform";

import {
  closeTab,
  draftViewStore,
  panelTabsStore,
  promoteTabs,
} from "../dock/panel-tabs-store";
import {
  disposeConversationViews,
  moveConversationViews,
} from "../terminal/terminal-registry";
import {
  hasDraftContent,
  saveSessionDraft,
  restoreSessionDraft,
  removeSessionDraft,
  sessionDraftsStore,
} from "./session-drafts";
export type { SubmissionEnvelope } from "#renderer/lib/continuity/submission-envelope";
export interface StartDraft {
  id: string;
  workspaceId: string | null;
  worktree:
    | { kind: "current" }
    | { kind: "existing"; id: string }
    | { kind: "new"; baseRef: string };
  worktreeOperationId: string | null;
  stage: "draft" | "created" | "checkout-ready" | "handed-off";
  envelope: SubmissionEnvelope | null;
  submittedAt?: number;
  /** Onboarding's first session: its first runs are on the house. */
  sponsored?: true;
  /** Which suggestions the start page shows; onboarding's Build and GitHub picks open on their own. */
  starters?: "build" | "code";
  /** A first-run sample waits in the box: the page points at Send (openFirstTask). */
  firstTask?: true;
  /** The starter offered first under the box (the tour's sample); one tap fills it. */
  leadStarter?: string;
  /** The chat this one continues, with its summary; see continue-chat.ts. */
  continuation?: SessionContinuation;
}
export const newStartDraft = (): StartDraft => ({
  id: crypto.randomUUID(),
  workspaceId: null,
  worktree: { kind: "current" },
  worktreeOperationId: null,
  stage: "draft",
  envelope: null,
});
export const startDraftStore = persistedStore<StartDraft>(
  "abacusai-bot:abacus.sessions.start",
  newStartDraft
);
const savedActiveId = sessionDraftsStore.state.activeId;
const restored = savedActiveId ? restoreSessionDraft(savedActiveId) : undefined;
if (restored) startDraftStore.setState(() => restored);
else if (savedActiveId) startDraftStore.setState(newStartDraft);
saveSessionDraft(startDraftStore.state, true);
const subscription = startDraftStore.subscribe((draft) =>
  saveSessionDraft(draft, true)
);
import.meta.hot?.dispose(() => subscription.unsubscribe());

/** A draft's terminal tabs, under whichever folder it was shown with. */
const draftTerminals = (draftId: string) =>
  Object.entries(panelTabsStore.state).flatMap(([key, entry]) => {
    const ref = conversationRefFromKey(key as ConversationKey);
    return ref?.kind === "draft" && ref.draftId === draftId
      ? entry.tabs
          .filter((tab) => tab.ref.startsWith("terminal:"))
          .map((tab) => ({ key: key as ConversationKey, ref: tab.ref }))
      : [];
  });
/**
 * Ends a left draft's shells: nothing can show that draft again. By its key,
 * in main, which owns them: a tab whose screen is gone still has its shell.
 */
const closeTerminals = (terminals: { key: ConversationKey; ref: string }[]) => {
  for (const { key, ref } of terminals) closeTab(key, ref);
  for (const key of new Set(terminals.map(({ key }) => key))) {
    disposeConversationViews(key);
    void getTransport()
      .then((transport) =>
        transport.client.terminal.close({ conversationKey: key })
      )
      .catch(() => {});
  }
};

export const openStartDraft = (id?: string, workspaceId?: string): string => {
  const current = startDraftStore.state;
  const saved = id ? restoreSessionDraft(id) : undefined;
  // Kept in the drafts list (something typed or sent): its terminals stay.
  const kept =
    !!current.envelope ||
    hasDraftContent(
      sessionDraftsStore.state.drafts[current.id]?.composer ?? {
        text: "",
        attachments: [],
      }
    );
  // An empty new chat is reused, but not one with terminals (a new chat
  // starts with none) nor one continuing another chat (a new chat carries no
  // other chat's summary). Left for a new or saved draft, an empty one is
  // pruned, so its shells end (nothing shows it again).
  const terminals = kept || id === current.id ? [] : draftTerminals(current.id);
  if (saved) startDraftStore.setState(() => saved);
  else if (id || kept || terminals.length > 0 || current.continuation != null)
    startDraftStore.setState(() => ({
      ...newStartDraft(),
      workspaceId: workspaceId ?? null,
    }));
  else if (workspaceId)
    startDraftStore.setState((d) => ({ ...d, workspaceId }));
  closeTerminals(terminals);
  draftViewStore.setState(() => "split");
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLTextAreaElement>("[data-slot=composer] textarea")
      ?.focus()
  );
  return startDraftStore.state.id;
};

/** A prompt the start page sends once it can, for one draft: taken once. */
let queuedPrompt: {
  threadId: string;
  text: string;
  resend: boolean;
  userText?: UserTextTags;
} | null = null;
/**
 * `resend`: the user's earlier message, sent again (a retry in a new chat).
 * `userText`: its tags, such as a note of the app's ahead of the words.
 */
export const queueStartPrompt = (
  draftId: string,
  text: string,
  {
    resend = false,
    userText,
  }: { resend?: boolean; userText?: UserTextTags } = {}
): void => {
  queuedPrompt = {
    threadId: `draft:${draftId}`,
    text,
    resend,
    ...(userText != null && { userText }),
  };
};
/** The waiting prompt's tags, without taking it. */
export const startPromptTags = (threadId: string): UserTextTags | undefined =>
  queuedPrompt?.threadId === threadId ? queuedPrompt.userText : undefined;
/** The waiting prompt is the user's earlier message sent again. */
export const startPromptResends = (threadId: string): boolean =>
  queuedPrompt?.threadId === threadId && queuedPrompt.resend;
/** Whether a prompt waits to be sent for this draft, without taking it. */
export const hasStartPrompt = (threadId: string): boolean =>
  queuedPrompt?.threadId === threadId;
export const takeStartPrompt = (threadId: string): string | null => {
  if (queuedPrompt?.threadId !== threadId) return null;
  const { text } = queuedPrompt;
  queuedPrompt = null;
  return text;
};

/**
 * A first-run pick of a task (a build project, or GitHub): a fresh draft on
 * its starters with that task waiting in the box, on the house. Not sent:
 * an auto-sent sample left more people with a result they never asked for, and
 * no more starting. `firstTask` has the page point at Send until the sample is
 * sent, edited or the hint is closed.
 */
export const openFirstTask = (
  starters: NonNullable<StartDraft["starters"]>,
  sponsored: boolean,
  prompt: string
): void => {
  startDraftStore.setState(() => ({
    ...newStartDraft(),
    starters,
    firstTask: true,
    ...(sponsored ? { sponsored: true as const } : {}),
  }));
  updateDraft(`draft:${startDraftStore.state.id}`, (draft) => ({
    ...draft,
    text: prompt,
  }));
};
/**
 * Onboarding's Start building with no project picked, or the tour taken
 * instead of a pick: an empty box for the person's own idea, with the projects
 * under it. A sample they never picked was replaced by most senders; the tour
 * offers it first among the projects (`leadStarter`), one tap away.
 */
export const openBuildIdea = (
  sponsored: boolean,
  leadStarter?: string
): void => {
  startDraftStore.setState(() => ({
    ...newStartDraft(),
    starters: "build",
    ...(sponsored ? { sponsored: true as const } : {}),
    ...(leadStarter != null ? { leadStarter } : {}),
  }));
};
/** The first-run sample was sent, edited or its hint closed: never point at Send again for it. */
export const endFirstTaskHint = (draftId: string): void => {
  if (startDraftStore.state.id !== draftId || !startDraftStore.state.firstTask)
    return;
  startDraftStore.setState(({ firstTask: _, ...draft }) => draft);
};

export const optimisticSession = (
  draft: StartDraft,
  /** The picks for a chat made with no first message. */
  empty?: StartSessionDeps["empty"]
): SessionRow => {
  const now = new Date().toISOString();
  const picks = draft.envelope?.forwardedProps ?? empty;
  return {
    id: draft.id,
    workspaceId: draft.workspaceId!,
    label: "",
    conversationId: null,
    createdAt: now,
    updatedAt: now,
    status: "stopped",
    agentStatus: "idle" as SessionRow["agentStatus"],
    model: (picks?.model as string | null) ?? null,
    mode: (picks?.mode as AgentMode | null) ?? null,
    worktreeId: null,
    worktreePath: null,
    worktreeBranch: null,
    worktreeOperationId: null,
    routineId: null,
    runOutcome: null,
    runTrigger: null,
    editorFor: null,
    botOwned: false,
    owner: null,
    turn: null,
    ...(draft.sponsored ? { sponsoredFirstRun: true } : {}),
    ...(draft.continuation != null
      ? {
          continuation: draft.continuation,
          continuedFrom: draft.continuation.sessionId,
        }
      : {}),
  };
};
export interface StartSessionDeps {
  db: Db;
  client: AppClient;
  store?: Store<StartDraft>;
  handoff(id: string, envelope: SubmissionEnvelope): Promise<void> | void;
  navigate(id: string): Promise<unknown> | void;
  /**
   * Made with no first message (a new chat's voice button): nothing is handed
   * off, and the chat takes the mode and model picked for it from here.
   */
  empty?: { mode?: AgentMode | null; model?: string | null };
}
const sendingDrafts = new Map<string, Store<StartDraft>>();
export const rejectStartSubmission = (id: string): void => {
  const store = sendingDrafts.get(id);
  if (store) store.setState((d) => ({ ...d, envelope: null }));
  else if (startDraftStore.state.id === id)
    startDraftStore.setState((d) => ({ ...d, envelope: null }));
};
const running = new WeakMap<Store<StartDraft>, Promise<void>>();
const navigating = new WeakMap<Store<StartDraft>, number>();
export const prepareStartDraft = (db: Db, workspaceId: string | null): void => {
  const draft = startDraftStore.state;
  if (!draft.envelope) return;
  const row = db.collections.sessions.get(draft.id);
  const workspace = draft.workspaceId
    ? db.collections.workspaces.get(draft.workspaceId)
    : null;
  const submittedAt = draft.submittedAt ?? null;
  const obsolete =
    !workspace ||
    workspace.status === "deleted" ||
    (draft.stage !== "draft" && !row) ||
    submittedAt === null ||
    Date.now() - submittedAt > 24 * 60 * 60 * 1000;
  const next = obsolete ? { ...newStartDraft(), workspaceId } : draft;
  const text = draft.envelope.parts
    .filter((p) => p.type === "text")
    .map((p) => p.content)
    .join("\n");
  updateDraft(`draft:${next.id}`, (current) => ({ ...current, text }));
  if (obsolete) startDraftStore.setState(() => next);
};
export const startSession = async (
  deps: StartSessionDeps,
  envelope?: SubmissionEnvelope
): Promise<void> => {
  const managed = deps.store === undefined;
  const id = startDraftStore.state.id;
  const store =
    deps.store ?? sendingDrafts.get(id) ?? new Store(startDraftStore.state);
  if (managed && !sendingDrafts.has(id)) {
    sendingDrafts.set(id, store);
    store.subscribe((draft) => {
      saveSessionDraft(draft);
      if (startDraftStore.state.id === draft.id)
        startDraftStore.setState(() => draft);
    });
  }
  const sessionId = store.state.id;
  let task = running.get(store);
  if (!task) {
    task = runStartSession({ ...deps, store }, envelope).finally(() =>
      running.delete(store)
    );
    running.set(store, task);
  }
  navigating.set(store, (navigating.get(store) ?? 0) + 1);
  try {
    try {
      await task;
    } finally {
      // The dock's tabs follow the shells to the chat as the app switches to
      // it: moved earlier, a slow handoff leaves the new-chat page empty.
      const { workspaceId, stage } = store.state;
      if (
        workspaceId &&
        (stage === "checkout-ready" || stage === "handed-off")
      ) {
        const from = draftConversationKey(workspaceId, sessionId);
        const to = sessionConversationKey(workspaceId, sessionId);
        promoteTabs(from, to);
        moveConversationViews(from, to);
      }
    }
    if (!managed || startDraftStore.state.id === sessionId)
      await deps.navigate(sessionId);
    if (navigating.get(store) === 1) {
      if (managed) {
        removeSessionDraft(sessionId);
        sendingDrafts.delete(sessionId);
        if (startDraftStore.state.id === sessionId)
          startDraftStore.setState(newStartDraft);
      } else if (store.state.id === sessionId) store.setState(newStartDraft);
    }
  } finally {
    const remaining = (navigating.get(store) ?? 1) - 1;
    if (remaining) navigating.set(store, remaining);
    else navigating.delete(store);
  }
};

const runStartSession = async (
  deps: StartSessionDeps,
  envelope?: SubmissionEnvelope
): Promise<void> => {
  const store = deps.store ?? startDraftStore;
  const patch = (value: Partial<StartDraft>) =>
    store.setState((s) => ({ ...s, ...value }));
  if (envelope)
    patch({
      envelope: store.state.envelope
        ? {
            ...envelope,
            runId: store.state.envelope.runId,
            messageId: store.state.envelope.messageId,
          }
        : envelope,
      submittedAt: store.state.submittedAt ?? Date.now(),
    });
  let draft = store.state;
  if (!draft.workspaceId || (!draft.envelope && deps.empty == null))
    throw new Error("Missing workspace or submission");
  const workspaceId = draft.workspaceId;
  const sessionId = draft.id;
  if (draft.stage === "draft") {
    await deps.db.collections.sessions.preload();
    const existing = deps.db.collections.sessions.get(sessionId);
    if (existing && existing.workspaceId !== workspaceId)
      throw new Error("Session identity belongs to another workspace");
    if (!existing) {
      try {
        await deps.db.collections.sessions.insert(
          optimisticSession(draft, deps.empty)
        ).isPersisted.promise;
      } catch (error) {
        if (!isRpcError(error) || error.code !== "CONFLICT") throw error;
        await deps.db.collections.sessions.utils.resync();
        if (
          deps.db.collections.sessions.get(sessionId)?.workspaceId !==
          workspaceId
        )
          throw error;
      }
    }
    patch({ stage: "created" });
  }
  draft = store.state;
  if (draft.stage === "created") {
    const row = deps.db.collections.sessions.get(sessionId);
    const ctx = { workspaceId, sessionId };
    if (draft.worktree.kind === "new") {
      if (!draft.worktreeOperationId)
        patch({ worktreeOperationId: crypto.randomUUID() });
      if (row?.worktreeOperationId !== store.state.worktreeOperationId) {
        const result = await deps.client.git.worktrees.materialize({
          ...ctx,
          baseRef: draft.worktree.baseRef,
          operationId: store.state.worktreeOperationId!,
        });
        if (!result.success)
          throw new Error(result.error ?? "Couldn't create worktree");
      }
    } else {
      const desired =
        draft.worktree.kind === "existing" ? draft.worktree.id : null;
      if (row?.worktreeId !== desired || desired === null) {
        const result = await deps.client.git.worktrees.setForSession({
          ...ctx,
          worktreeId: desired,
        });
        if (!result.success)
          throw new Error(result.error ?? "Couldn't attach checkout");
      }
    }
    const from = draftConversationKey(workspaceId, sessionId);
    const to = sessionConversationKey(workspaceId, sessionId);
    const promotions = await Promise.allSettled([
      deps.client.terminal.promoteScope({
        draftConversationKey: from,
        draftConversation: draftConversationRef(workspaceId, sessionId),
        sessionConversationKey: to,
        sessionConversation: sessionConversationRef(workspaceId, sessionId),
      }),
      IS_ELECTRON
        ? deps.client.browser.runtime.promoteScope({
            draftConversationKey: from,
            sessionConversationKey: to,
          })
        : Promise.resolve(),
    ]);
    for (const result of promotions)
      if (result.status === "rejected")
        console.warn("Scope promotion failed", result.reason);
    patch({ stage: "checkout-ready" });
  }
  const first = store.state.envelope;
  // Made empty: the chat opens with nothing sent yet.
  if (first == null) return;
  await deps.handoff(sessionId, first);
  patch({ stage: "handed-off" });
};
