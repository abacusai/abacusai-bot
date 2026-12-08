import path from "path";

import { isDiskFull } from "@abacus-ai/agent/atomic-file";
import {
  parseUnattendedPolicy,
  type UnattendedPolicy,
} from "@abacus-ai/agent/tool-policy";
import { visibleUserText } from "@abacus-ai/agent/user-text";
import type { UserTextTags } from "@abacus-ai/contract/agent-types";
import { AgentStatus, type AgentMode } from "@abacus-ai/contract/agent-types";
import { ConflictError } from "@abacus-ai/contract/conflict";
import type {
  AgentSessionListItem,
  AgentSessionSnapshot,
  HandOffEnd,
  RoutineRunOutcome,
  RunReportStamp,
  SessionOwner,
  WorktreeListItem,
} from "@abacus-ai/contract/contracts";
import { generateSessionTitle } from "@abacus-ai/contract/transcript/session-title";

import {
  clearSessionStash,
  readSessionStash,
  writeSessionStash,
} from "./account-session-stash";
import type { HandOffCheckout } from "./hand-off";
import { workspaceStore } from "./workspace-store";

type SessionRecord = {
  id: string;
  workspaceId: string;
  label: string;
  titleInitialized?: boolean;
  conversationId: string | null;
  createdAt: string;
  updatedAt: string;
  status: AgentSessionSnapshot["status"];
  agentStatus: AgentSessionSnapshot["agentStatus"];
  model: string | null;
  mode: AgentSessionSnapshot["mode"];
  worktreeId?: string | null;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  /**
   * The materialize that attached the current worktree (spec 04 §26.4 g):
   * a repeat with its operation id returns this instead of creating another.
   * Cleared by any other worktree change.
   */
  worktreeOperation?: { operationId: string; worktree: WorktreeListItem };
  /** The routine whose fire minted this session, if any. */
  routineId?: string | null;
  /** For a routine run: how it went. See AgentSessionListItem.runOutcome. */
  runOutcome?: RoutineRunOutcome | null;
  /** For a routine run: what fired it. */
  runTrigger?: string | null;
  /** For a routine run: the report the app delivered into a chat. */
  report?: RunReportStamp | null;
  /** The routine this session edits: the editor turn behind its composer. */
  editorFor?: string | null;
  /** The host lane that keeps this session for good. See laneSession. */
  lane?: string;
  /** Minted by the bot service: a bot chat of some kind, never a session. */
  botOwned?: boolean;
  /** Parentage, stamped at mint. The one authoritative bot<->session link. */
  owner?: SessionOwner | null;
  /** The agent's own session id, and the log it writes. See recordAgentSession. */
  agentSessionId?: string;
  agentSessionFile?: string | null;
  /** Every agent session this one has opened, newest last. See recordAgentSession. */
  agentSessionIds?: string[];
  /**
   * A run nobody is watching: always spawned in the unattended mode, held to
   * this declared reach. Stamped once at mint and never cleared.
   */
  unattended?: UnattendedPolicy;
  /** Until when this session's runs are on the house (onboarding's first session). */
  sponsoredUntil?: number;
  /** The chat this one continues, stamped at mint. See continuationFrom. */
  continuedFrom?: string;
  /** "handoff": a task split off from `continuedFrom`, which goes on beside it. */
  continuationKind?: "handoff";
  /** A handoff's last turn's ending. See AgentSessionListItem.handOffEnd. */
  handOffEnd?: HandOffEnd;
  /**
   * The checkouts hand-offs made that this chat owns: the one its own
   * hand-off made, and any it inherited (a chat on a checkout when its owner
   * was deleted takes it over). Each is owned until the chat is deleted, on it
   * or not (the picker can switch away and back); then each passes to another
   * chat on it, or is released. See ServiceHost.releaseHandOffCheckout.
   */
  handOffCheckouts?: HandOffCheckout[];
  /** Legacy (one checkout per chat): read as `handOffCheckouts`, never written. */
  handOffCheckout?: HandOffCheckout;
  /** Legacy: the subfolder before it moved onto the checkout's `subdir`. */
  worktreeSubdir?: string;
  /** That chat's summary, owed to this one's first message and then dropped. */
  continuationSeed?: string;
  /** Folders the user added to this chat beyond its own, real paths. See addFolder. */
  folders?: string[];
  /** Single files the user attached, real paths: each previews alone. */
  attachedFiles?: string[];
  /**
   * Someone other than the user, writing from a chat app with no bot: never
   * the user's own conversation. Stamped once at mint.
   */
  chatAppSender?: boolean;
};

/**
 * The chat a new one continues: a summary its first message carries (a move
 * to another model), or a handoff, whose first message is the task itself.
 */
export type SessionContinuedFrom =
  | { sessionId: string; summary: string }
  | { sessionId: string; kind: "handoff" };

// Persisted, so the old name stays. See workspace-store.ts.
const SESSIONS_STORAGE_KEY = "localCode.agentSessions";

/** Attached files a chat remembers for preview; the oldest go first. */
const ATTACHED_FILES_KEPT = 50;

const isWithinFolder = (child: string, parent: string): boolean => {
  const relative = path.relative(parent, child);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

/** How often a session list a full disk refused tries to save again. */
const SESSIONS_DISK_FULL_RETRY_MS = 30_000;

/** The hand-off checkouts a record owns, its legacy single one included. */
const ownedCheckouts = (record: SessionRecord): HandOffCheckout[] =>
  record.handOffCheckouts ??
  (record.handOffCheckout != null ? [record.handOffCheckout] : []);

/** Sets what a record owns, dropping the legacy field. */
const setOwned = (record: SessionRecord, owned: HandOffCheckout[]): void => {
  delete record.handOffCheckout;
  if (owned.length > 0) record.handOffCheckouts = owned;
  else delete record.handOffCheckouts;
};

/** The project's subfolder in the worktree the session is on: only a hand-off checkout it owns has one. */
const worktreeSubdirOf = (
  record: SessionRecord
): { worktreeSubdir?: string } => {
  const checkout = ownedCheckouts(record).find(
    (owned) => owned.path === record.worktreePath
  );
  if (checkout == null) return {};
  const subdir = checkout.subdir ?? record.worktreeSubdir;
  return subdir != null && subdir !== "" ? { worktreeSubdir: subdir } : {};
};

const toListItem = (record: SessionRecord): AgentSessionListItem => ({
  id: record.id,
  workspaceId: record.workspaceId,
  label: record.label,
  conversationId: record.conversationId ?? null,
  createdAt: record.createdAt,
  updatedAt: record.updatedAt,
  status: record.status,
  agentStatus: record.agentStatus,
  model: record.model,
  mode: record.mode,
  worktreeId: record.worktreeId ?? null,
  worktreePath: record.worktreePath ?? null,
  worktreeBranch: record.worktreeBranch ?? null,
  ...(record.worktreeOperation != null && {
    worktreeOperationId: record.worktreeOperation.operationId,
  }),
  routineId: record.routineId ?? null,
  runOutcome: record.runOutcome ?? null,
  runTrigger: record.runTrigger ?? null,
  ...(record.report != null ? { report: record.report } : {}),
  ...(record.continuedFrom != null
    ? { continuedFrom: record.continuedFrom }
    : {}),
  ...(record.folders != null && record.folders.length > 0
    ? { folders: [...record.folders] }
    : {}),
  ...(record.continuationKind != null
    ? { continuationKind: record.continuationKind }
    : {}),
  ...(record.handOffEnd != null ? { handOffEnd: record.handOffEnd } : {}),
  ...(ownedCheckouts(record).length > 0
    ? {
        ownsWorktree: true,
        ownedWorktreeBranches: ownedCheckouts(record).map(
          (owned) => owned.branch ?? owned.path
        ),
      }
    : {}),
  ...worktreeSubdirOf(record),
  editorFor: record.editorFor ?? null,
  botOwned: record.botOwned === true || record.owner != null,
  owner: record.owner ?? null,
});

const working = (status: AgentStatus | null | undefined): boolean =>
  status === AgentStatus.Submitted ||
  status === AgentStatus.Streaming ||
  status === AgentStatus.ExecutingTool ||
  status === AgentStatus.WaitingForToolPermission;

export class AgentSessionManagerService {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly workspaceSessionIds = new Map<string, string[]>();
  private readonly store = workspaceStore;
  // Records whose workspace wasn't in the registry at startup. Hidden from
  // lists but written back by persist(): a momentarily wrong registry must
  // not erase sessions for good. They re-attach when the id reappears.
  private orphanedRecords: SessionRecord[] = [];
  private readonly changeListeners = new Set<() => void>();

  /**
   * Called on every change to the records, persisted now or debounced: the
   * sessions table's direct hook (spec 00 B.2), which covers writes that emit
   * no event (run outcomes, rehoming, worktrees).
   */
  onChanged(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private changed(): void {
    for (const listener of Array.from(this.changeListeners)) {
      try {
        listener();
      } catch (error) {
        console.error("[sessions] change listener threw", error);
      }
    }
  }

  initialize(allowedWorkspaceIds: string[]): void {
    const allowed = new Set(allowedWorkspaceIds);
    const stored = this.store.get(SESSIONS_STORAGE_KEY);
    const records: SessionRecord[] = Array.isArray(stored)
      ? stored.filter((r): r is SessionRecord => {
          if (typeof r !== "object" || r == null) return false;
          const rec = r as Record<string, unknown>;
          return (
            typeof rec.id === "string" && typeof rec.workspaceId === "string"
          );
        })
      : [];

    this.orphanedRecords = records.filter(
      (record) => !allowed.has(record.workspaceId)
    );

    for (const record of records) {
      if (!allowed.has(record.workspaceId)) continue;
      // Restore as stopped. A routine run caught mid-flight is over too: the
      // app closed under it, which is not the routine's failure.
      const restored: SessionRecord = {
        ...record,
        status: "stopped",
        // An agent that went mid-turn is not mid-turn now: left working, the
        // next start would read as a use (updateFromCliState).
        agentStatus: AgentStatus.Idle,
        ...(record.runOutcome === "running"
          ? { runOutcome: "interrupted" }
          : {}),
      };
      this.sessions.set(record.id, restored);
      const ids = this.workspaceSessionIds.get(record.workspaceId) ?? [];
      this.workspaceSessionIds.set(record.workspaceId, [...ids, record.id]);
    }
  }

  create(
    workspaceId: string,
    routineId: string | null = null,
    owner: SessionOwner | null = null,
    runTrigger: string | null = null,
    /** The caller's own id (an optimistic insert); a taken one is refused. */
    id?: string,
    /** The model and mode to start on (spec 04 §26.4 d), persisted now. */
    initial: {
      model?: string | null;
      mode?: AgentMode | null;
      sponsoredUntil?: number;
      continuedFrom?: SessionContinuedFrom;
      chatAppSender?: boolean;
    } = {}
  ): AgentSessionListItem {
    if (
      id != null &&
      (this.sessions.has(id) ||
        this.orphanedRecords.some((record) => record.id === id))
    )
      throw new ConflictError(`A session with id "${id}" already exists.`);
    const now = new Date().toISOString();
    const sessionId = id ?? crypto.randomUUID();
    const record: SessionRecord = {
      id: sessionId,
      workspaceId,
      routineId,
      // A routine's run is running from the moment it exists.
      runOutcome: routineId != null ? "running" : null,
      runTrigger: routineId != null ? runTrigger : null,
      owner,
      botOwned: owner != null,
      label: "Untitled",
      conversationId: null,
      createdAt: now,
      updatedAt: now,
      status: "stopped",
      agentStatus: AgentStatus.Idle,
      model: initial.model ?? null,
      mode: initial.mode ?? null,
      worktreeId: null,
      worktreePath: null,
      worktreeBranch: null,
      ...(initial.sponsoredUntil != null
        ? { sponsoredUntil: initial.sponsoredUntil }
        : {}),
      ...this.continuationFrom(workspaceId, routineId, owner, initial),
      ...(initial.chatAppSender === true ? { chatAppSender: true } : {}),
    };
    this.sessions.set(sessionId, record);
    const workspaceSessionIds = this.workspaceSessionIds.get(workspaceId) ?? [];
    this.workspaceSessionIds.set(workspaceId, [
      ...workspaceSessionIds,
      sessionId,
    ]);
    this.persist();
    return toListItem(record);
  }

  /**
   * A chat continued from another (a top model offered on a stuck task, or
   * the composer's top-model line): only a listed chat into a listed chat of
   * the same workspace. Anything else is minted as a plain chat.
   */
  private continuationFrom(
    workspaceId: string,
    routineId: string | null,
    owner: SessionOwner | null,
    initial: { continuedFrom?: SessionContinuedFrom }
  ): Pick<
    SessionRecord,
    | "continuedFrom"
    | "continuationSeed"
    | "continuationKind"
    | "folders"
    | "attachedFiles"
  > {
    const from = initial.continuedFrom;
    if (from == null || routineId != null || owner != null) return {};
    const source = this.sessions.get(from.sessionId);
    if (
      source == null ||
      source.workspaceId !== workspaceId ||
      source.routineId != null ||
      source.editorFor != null ||
      source.botOwned === true ||
      source.owner != null ||
      source.lane != null
    )
      return {};
    // The work goes on in the same folders.
    return {
      continuedFrom: source.id,
      ...("kind" in from
        ? { continuationKind: from.kind }
        : { continuationSeed: from.summary }),
      ...(source.folders != null ? { folders: [...source.folders] } : {}),
      ...(source.attachedFiles != null
        ? { attachedFiles: [...source.attachedFiles] }
        : {}),
    };
  }

  /** The folders added to the chat, beyond its own; empty for an unknown one. */
  folders(sessionId: string): string[] {
    return [...(this.sessions.get(sessionId)?.folders ?? [])];
  }

  /** The files the user attached to the chat. */
  attachedFiles(sessionId: string): string[] {
    return [...(this.sessions.get(sessionId)?.attachedFiles ?? [])];
  }

  /**
   * Adds a checked, real folder; one inside a folder already there adds
   * nothing, and one holding folders already there replaces them. True when
   * the list changed.
   */
  addFolder(sessionId: string, folder: string): boolean {
    const record = this.sessions.get(sessionId);
    if (record == null) return false;
    const current = record.folders ?? [];
    if (current.some((entry) => isWithinFolder(folder, entry))) return false;
    record.folders = [
      ...current.filter((entry) => !isWithinFolder(entry, folder)),
      folder,
    ];
    this.persist();
    return true;
  }

  /** True when the folder was in the list. */
  removeFolder(sessionId: string, folder: string): boolean {
    const record = this.sessions.get(sessionId);
    if (record?.folders == null || !record.folders.includes(folder))
      return false;
    record.folders = record.folders.filter((entry) => entry !== folder);
    this.persist();
    return true;
  }

  /** Remembers an attached file, newest last, up to ATTACHED_FILES_KEPT. */
  addAttachedFile(sessionId: string, file: string): void {
    const record = this.sessions.get(sessionId);
    if (record == null || record.attachedFiles?.at(-1) === file) return;
    record.attachedFiles = [
      ...(record.attachedFiles ?? []).filter((entry) => entry !== file),
      file,
    ].slice(-ATTACHED_FILES_KEPT);
    this.persist();
  }

  /** The summary owed to the chat's first message, until it is taken. */
  continuationSeed(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.continuationSeed ?? null;
  }

  /** The first message carried the summary: it is not sent again. */
  takeContinuationSeed(sessionId: string): void {
    const record = this.sessions.get(sessionId);
    if (record?.continuationSeed == null) return;
    delete record.continuationSeed;
    this.persist();
  }

  /**
   * The editor session for a routine, minted on first use and reused so the
   * model sees what it last changed. Never listed anywhere.
   */
  editorFor(routineId: string, workspaceId: string): AgentSessionListItem {
    const existing = [...this.sessions.values()].find(
      (record) => record.editorFor === routineId
    );
    if (existing != null) return toListItem(existing);
    const created = this.create(workspaceId);
    const record = this.sessions.get(created.id)!;
    record.editorFor = routineId;
    record.label = "Routine editor";
    this.persist();
    return toListItem(record);
  }

  /**
   * The one session a host lane (the hosted phone loop) keeps, minted on
   * first use and reused. Never listed, like a bot's chats.
   */
  /** The host lane that keeps this session, if one does. */
  laneOf(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.lane ?? null;
  }

  laneSession(
    lane: string,
    workspaceId: string,
    mode: AgentMode
  ): AgentSessionListItem {
    const existing = [...this.sessions.values()].find(
      (record) => record.lane === lane
    );
    if (existing != null) return toListItem(existing);
    const created = this.create(workspaceId, null, null, null, undefined, {
      mode,
    });
    const record = this.sessions.get(created.id)!;
    record.lane = lane;
    record.botOwned = true;
    record.label = lane;
    this.persist();
    return toListItem(record);
  }

  /** A routine's runs, newest first: every fire that minted a session. */
  listByRoutine(routineId: string): AgentSessionListItem[] {
    // Insertion order is creation order, even within one millisecond.
    return [...this.sessions.values()]
      .filter((record) => record.routineId === routineId)
      .reverse()
      .map(toListItem);
  }

  /**
   * Settle a routine run. Only ever moves forward: a run that failed stays
   * failed even if a trailing idle arrives after the error. True when the
   * outcome changed.
   */
  setRunOutcome(sessionId: string, outcome: RoutineRunOutcome): boolean {
    const session = this.sessions.get(sessionId);
    if (session == null || session.routineId == null) return false;
    if (
      (session.runOutcome === "failed" || session.runOutcome === "offline") &&
      outcome === "completed"
    )
      return false;
    if (session.runOutcome === outcome) return false;
    session.runOutcome = outcome;
    session.updatedAt = new Date().toISOString();
    this.persist();
    return true;
  }

  /**
   * The checkout a hand-off made for this chat, on the worktree attached to
   * it, and the project's subfolder inside it. Only a handed-off chat on
   * that very worktree takes it.
   */
  setHandOffCheckout(
    sessionId: string,
    checkout: HandOffCheckout,
    subdir: string | null
  ): boolean {
    const session = this.sessions.get(sessionId);
    if (
      session?.continuationKind !== "handoff" ||
      session.worktreePath !== checkout.path
    )
      return false;
    setOwned(session, [
      ...ownedCheckouts(session).filter(
        (owned) => owned.path !== checkout.path
      ),
      subdir != null && subdir !== "" ? { ...checkout, subdir } : checkout,
    ]);
    delete session.worktreeSubdir;
    this.persist();
    return true;
  }

  /** The checkouts hand-offs made that this chat owns, whichever worktree it is on now. */
  handOffCheckouts(sessionId: string): HandOffCheckout[] {
    const session = this.sessions.get(sessionId);
    return session == null ? [] : [...ownedCheckouts(session)];
  }

  /**
   * The checkouts this chat owns, now that the chat goes. Another chat still
   * on one (a continuation on another model, a chat that picked it) takes it
   * over, adding it to whatever it already owns, so the last chat on a
   * checkout is the one whose removal takes it away. Those no chat is on are
   * returned, for the caller to remove. Read before `remove`.
   */
  leaveHandOffCheckouts(sessionId: string): HandOffCheckout[] {
    const owner = this.sessions.get(sessionId);
    if (owner == null) return [];
    const owned = ownedCheckouts(owner);
    if (owned.length === 0) return [];
    setOwned(owner, []);
    const orphaned: HandOffCheckout[] = [];
    for (const checkout of owned) {
      const heir = [...this.sessions.values(), ...this.orphanedRecords].find(
        (record) =>
          record.id !== sessionId && record.worktreePath === checkout.path
      );
      if (heir == null) orphaned.push(checkout);
      else
        setOwned(heir, [
          ...ownedCheckouts(heir).filter(
            (inherited) => inherited.path !== checkout.path
          ),
          checkout,
        ]);
    }
    this.persist();
    return orphaned;
  }

  /**
   * The checkouts hand-offs made in a workspace whose chats are all going,
   * once each: none of them can pass to a chat that stays.
   */
  handOffCheckoutsIn(
    workspaceId: string
  ): Array<{ checkout: HandOffCheckout; label: string }> {
    const found = new Map<
      string,
      { checkout: HandOffCheckout; label: string }
    >();
    for (const id of this.workspaceSessionIds.get(workspaceId) ?? []) {
      const label = this.sessions.get(id)?.label ?? "";
      for (const checkout of this.handOffCheckouts(id))
        found.set(checkout.path, { checkout, label });
    }
    return [...found.values()];
  }

  /** A handed-off chat's turn ended: its source's card shows how. True when it changed. */
  setHandOffEnd(sessionId: string, end: HandOffEnd): boolean {
    const session = this.sessions.get(sessionId);
    if (session?.continuationKind !== "handoff" || session.handOffEnd === end)
      return false;
    session.handOffEnd = end;
    this.persist();
    return true;
  }

  /** A routine run's report was delivered into a chat: that chat draws it. */
  setRunReport(sessionId: string, report: RunReportStamp): boolean {
    const session = this.sessions.get(sessionId);
    if (session == null || session.routineId == null) return false;
    session.report = report;
    this.persist();
    return true;
  }

  /** The sessions a bot owns, straight off the records, with no registry. */
  listOwnedBy(botId: string): AgentSessionListItem[] {
    return [...this.sessions.values()]
      .filter((record) => record.owner?.botId === botId)
      .map((record) => toListItem(record));
  }

  /** Bot-owned records parked as orphans. Their workspace is gone. */
  ownedOrphans(): AgentSessionListItem[] {
    return this.orphanedRecords
      .filter((record) => record.owner != null)
      .map((record) => toListItem(record));
  }

  /**
   * Move a session into a workspace that exists, from a dead id or the
   * orphan pool. A bot chat whose workspace vanished belonged to an earlier
   * registration of the same folder; transcripts are keyed by session id.
   */
  rehome(sessionId: string, workspaceId: string): boolean {
    const orphanIndex = this.orphanedRecords.findIndex(
      (record) => record.id === sessionId
    );
    const record =
      orphanIndex >= 0
        ? this.orphanedRecords[orphanIndex]
        : this.sessions.get(sessionId);
    if (record == null || record.workspaceId === workspaceId) return false;

    if (orphanIndex >= 0) this.orphanedRecords.splice(orphanIndex, 1);
    else {
      const previous = this.workspaceSessionIds.get(record.workspaceId) ?? [];
      this.workspaceSessionIds.set(
        record.workspaceId,
        previous.filter((id) => id !== sessionId)
      );
    }

    const moved: SessionRecord = {
      ...record,
      workspaceId,
      status: "stopped",
    };
    this.sessions.set(sessionId, moved);
    this.workspaceSessionIds.set(workspaceId, [
      ...(this.workspaceSessionIds.get(workspaceId) ?? []),
      sessionId,
    ]);
    this.persist();
    return true;
  }

  ownerOf(sessionId: string): SessionOwner | null {
    return this.sessions.get(sessionId)?.owner ?? null;
  }

  /**
   * Hold a session to the unattended mode with this reach, for good: every
   * later spawn of it is unattended. Only a session with no agent yet.
   */
  holdUnattended(sessionId: string, policy: UnattendedPolicy): boolean {
    const record = this.sessions.get(sessionId);
    if (record == null || record.unattended != null) return false;
    // Stored as it will be spawned with: read back through the one parser.
    const held = parseUnattendedPolicy(policy);
    if (held == null) return false;
    record.unattended = held;
    this.persist();
    return true;
  }

  /** The reach an unattended session is held to; null for any other. */
  unattendedPolicy(sessionId: string): UnattendedPolicy | null {
    return this.sessions.get(sessionId)?.unattended ?? null;
  }

  /** A bot's session (its loop, or a chat with someone it serves), not one the user started. */
  isBotSession(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.botOwned === true;
  }

  /** A session that exists to run a routine: minted by a fire, or a bot's routine chat. */
  /** Someone else's chat from a chat app with no bot (see SessionRecord.chatAppSender). */
  isChatAppSender(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.chatAppSender === true;
  }

  isRoutineSession(sessionId: string): boolean {
    const record = this.sessions.get(sessionId);
    return record?.routineId != null || record?.owner?.role === "routine";
  }

  /** Find a bot conversation by its find-or-reuse key, without the registry. */
  findOwned(
    botId: string,
    role: SessionOwner["role"],
    key: string | null
  ): AgentSessionListItem | null {
    // Orphans included: a bot chat whose workspace left is still the bot's.
    for (const record of [...this.sessions.values(), ...this.orphanedRecords]) {
      const owner = record.owner;
      if (
        owner != null &&
        owner.botId === botId &&
        owner.role === role &&
        owner.key === key
      )
        return toListItem(record);
    }
    return null;
  }

  /** Backfill parentage onto a session minted before owners existed. */
  adoptOwner(sessionId: string, owner: SessionOwner): void {
    const record = this.sessions.get(sessionId);
    if (record == null || record.owner != null) return;
    record.owner = owner;
    record.botOwned = true;
    this.persist();
  }

  list(workspaceId: string): AgentSessionListItem[] {
    const sessionIds = this.workspaceSessionIds.get(workspaceId) ?? [];
    return sessionIds
      .map((sessionId) => this.sessions.get(sessionId))
      .filter((session): session is SessionRecord => session != null)
      .map((session) => toListItem(session))
      .sort(
        (left, right) => left.updatedAt.localeCompare(right.updatedAt) * -1
      );
  }

  // initialize() filtered to allowedWorkspaceIds and removeAllForWorkspace()
  // prunes on delete, so orphans do not leak here.
  listAll(): AgentSessionListItem[] {
    return Array.from(this.sessions.values())
      .map(toListItem)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** Label and agent-log pointers for one session, for the log dump only. */
  getDiagnosticInfo(sessionId: string): {
    label: string;
    agentSessionId: string | null;
    agentSessionFile: string | null;
  } | null {
    const session = this.sessions.get(sessionId);
    if (session == null) return null;
    return {
      label: session.label,
      agentSessionId: session.agentSessionId ?? null,
      agentSessionFile: session.agentSessionFile ?? null,
    };
  }

  remove(workspaceId: string, sessionId: string): boolean {
    const existing = this.sessions.get(sessionId);
    if (existing == null || existing.workspaceId !== workspaceId) {
      return false;
    }
    this.sessions.delete(sessionId);
    const sessionIds = this.workspaceSessionIds.get(workspaceId) ?? [];
    this.workspaceSessionIds.set(
      workspaceId,
      sessionIds.filter((id) => id !== sessionId)
    );
    this.persist();
    return true;
  }

  removeAllForWorkspace(workspaceId: string): string[] {
    const sessionIds = this.workspaceSessionIds.get(workspaceId) ?? [];
    for (const sessionId of sessionIds) {
      this.sessions.delete(sessionId);
    }
    this.workspaceSessionIds.delete(workspaceId);
    if (sessionIds.length > 0) this.persist();
    return sessionIds;
  }

  sponsoredUntil(sessionId: string): number | null {
    return this.sessions.get(sessionId)?.sponsoredUntil ?? null;
  }

  get(sessionId: string): AgentSessionListItem | null {
    const session = this.sessions.get(sessionId);
    if (session == null) {
      return null;
    }
    return toListItem(session);
  }

  getConversationId(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.conversationId ?? null;
  }

  updateConversationId(
    sessionId: string,
    conversationId: string | null
  ): boolean {
    const session = this.sessions.get(sessionId);
    if (session == null) return false;
    session.conversationId = conversationId;
    this.persist();
    return true;
  }

  updateWorktree(
    workspaceId: string,
    sessionId: string,
    worktree: {
      id: string;
      path: string;
      branch: string | null;
    } | null,
    /**
     * The materialize that attached `worktree`, recorded in the same
     * persist (spec 04 §26.4 g). Any change without one clears the record.
     */
    operation?: { operationId: string; worktree: WorktreeListItem }
  ): boolean {
    const session = this.sessions.get(sessionId);
    if (session == null || session.workspaceId !== workspaceId) return false;
    session.worktreeId = worktree?.id ?? null;
    session.worktreePath = worktree?.path ?? null;
    session.worktreeBranch = worktree?.branch ?? null;
    if (operation != null) session.worktreeOperation = operation;
    else delete session.worktreeOperation;
    session.updatedAt = new Date().toISOString();
    this.persist();
    return true;
  }

  /** The materialize recorded on the session, if any (spec 04 §26.4 g). */
  worktreeOperation(
    sessionId: string
  ): { operationId: string; worktree: WorktreeListItem } | null {
    return this.sessions.get(sessionId)?.worktreeOperation ?? null;
  }

  /**
   * Pin the model this session runs on. A stopped session has no CLI state
   * to report, so without this a reopen would spawn on whatever the composer
   * last showed rather than the model the chat was using.
   */
  updateModel(sessionId: string, model: string | null): boolean {
    const session = this.sessions.get(sessionId);
    if (session == null) return false;
    if (session.model === model) return true;
    session.model = model;
    this.persist();
    return true;
  }

  /** Name a personal session once, from the first accepted human message. */
  nameFromMessage(
    sessionId: string,
    message: string,
    tags?: UserTextTags
  ): string | null {
    const session = this.sessions.get(sessionId);
    if (
      session == null ||
      session.titleInitialized ||
      session.botOwned ||
      session.owner != null ||
      session.routineId != null ||
      session.editorFor != null ||
      session.lane != null ||
      (session.label.trim() !== "" && session.label !== "Untitled")
    )
      return null;
    const title = generateSessionTitle(visibleUserText(message, tags));
    if (!title) return null;
    this.updateLabel(session.workspaceId, sessionId, title);
    return title;
  }

  updateLabel(workspaceId: string, sessionId: string, label: string): boolean {
    const session = this.sessions.get(sessionId);
    if (session == null || session.workspaceId !== workspaceId) {
      return false;
    }
    session.label = label;
    session.titleInitialized = true;
    session.updatedAt = new Date().toISOString();
    this.persist();
    return true;
  }

  /**
   * Record which agent log belongs to this session; the two ids are unrelated
   * UUIDs. Written on every ready, since each spawn opens a new log, and
   * `agentSessionIds` keeps them all: `session_search` reads that list to tell
   * an app log from a terminal one (packages/agent/src/session-search.ts).
   */
  recordAgentSession(
    sessionId: string,
    agentSessionId: string,
    agentSessionFile: string | null
  ): void {
    const session = this.sessions.get(sessionId);
    if (session == null) {
      return;
    }
    session.agentSessionId = agentSessionId;
    session.agentSessionFile = agentSessionFile;
    const seen = session.agentSessionIds ?? [];
    // Re-recorded on every ready, and a ready can repeat without a new log.
    if (!seen.includes(agentSessionId)) {
      session.agentSessionIds = [...seen, agentSessionId];
    }
    this.persist();
  }

  updateFromCliState(state: AgentSessionSnapshot): void {
    const session = this.sessions.get(state.sessionId);
    if (session == null) {
      return;
    }
    // The chat's time is its last use: a turn working, or the one ending.
    // An agent starting, getting ready or stopping (opening the chat, the
    // idle reaper, a quit) is not a use.
    if (working(state.agentStatus) || working(session.agentStatus))
      session.updatedAt = new Date().toISOString();
    session.status = state.status;
    session.agentStatus = state.agentStatus;
    session.model = state.model;
    session.mode = state.mode;
    // Debounced: this fires on every CLI state change, many per second while
    // streaming, but a crash must not lose the latest status entirely.
    this.schedulePersist();
  }

  /**
   * Move every session record into the account's stash file. Merges by id:
   * a stash that survived a failed restore must not be overwritten. Callers
   * stop live CLIs first.
   */
  stashAll(accountKey: string): number {
    const records = [...this.sessions.values(), ...this.orphanedRecords];
    if (records.length === 0) return 0;

    const existing = readSessionStash(accountKey) as SessionRecord[];
    const byId = new Map(existing.map((record) => [record.id, record]));
    for (const record of records)
      byId.set(record.id, {
        ...record,
        status: "stopped",
        // A routine run stopped by the sign-out is over; left "running" it
        // would block that routine's next fire until the reaper.
        ...(record.runOutcome === "running" ? { runOutcome: "failed" } : {}),
      });
    writeSessionStash(accountKey, [...byId.values()]);

    this.sessions.clear();
    this.workspaceSessionIds.clear();
    this.orphanedRecords = [];
    this.persist();

    return records.length;
  }

  /**
   * Bring an account's stashed sessions back. Unknown workspaces park as
   * orphans, live ids are skipped, and the stash is removed only after persist.
   */
  restoreFromStash(accountKey: string, allowedWorkspaceIds: string[]): number {
    const stashed = readSessionStash(accountKey).filter(
      (r): r is SessionRecord => {
        if (typeof r !== "object" || r == null) return false;
        const rec = r as Record<string, unknown>;
        return (
          typeof rec.id === "string" && typeof rec.workspaceId === "string"
        );
      }
    );
    if (stashed.length === 0) return 0;

    const allowed = new Set(allowedWorkspaceIds);
    let restored = 0;
    for (const record of stashed) {
      if (
        this.sessions.has(record.id) ||
        this.orphanedRecords.some((orphan) => orphan.id === record.id)
      )
        continue;
      restored += 1;
      if (!allowed.has(record.workspaceId)) {
        this.orphanedRecords.push(record);
        continue;
      }
      this.sessions.set(record.id, {
        ...record,
        status: "stopped",
        agentStatus: AgentStatus.Idle,
      });
      const ids = this.workspaceSessionIds.get(record.workspaceId) ?? [];
      this.workspaceSessionIds.set(record.workspaceId, [...ids, record.id]);
    }
    this.persist();
    clearSessionStash(accountKey);

    return restored;
  }

  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  private schedulePersist(): void {
    this.changed();
    if (this.persistTimer == null) this.persistLater(500);
  }

  /** The debounced save. A full disk keeps the list in memory and tries again until it lands. */
  private persistLater(delayMs: number): void {
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      try {
        this.persist();
      } catch (error) {
        if (!isDiskFull(error)) throw error;
        this.persistLater(SESSIONS_DISK_FULL_RETRY_MS);
      }
    }, delayMs);
  }

  private persist(): void {
    if (this.persistTimer != null) {
      // An immediate persist supersedes a pending debounced one.
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.store.set(SESSIONS_STORAGE_KEY, [
      ...this.sessions.values(),
      ...this.orphanedRecords,
    ]);
    this.changed();
  }
}
