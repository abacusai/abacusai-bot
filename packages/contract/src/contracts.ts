import { GATEWAY_SERVER_NAME } from "@abacus-ai/connectors/registry";

import type {
  AgentMode,
  AgentStatus,
  SessionAction,
  SkillMetadata,
  UserTextTags,
} from "./agent-types";
import type {
  ConversationKey,
  ConversationRef,
  DraftConversationRef,
  SessionConversationRef,
} from "./conversation-scope";
import type { BackendId, BackendStatus } from "./exec-backends";
import type { TerminalShellId } from "./terminal-shells";
import type { WhisperDownloadProgress } from "./voice";

// 'deleted' is a tombstone: the workspace was removed by the user but its
// sessions are kept readable. It can't run an agent or accept new sessions.
type WorkspaceItemStatus = "active" | "idle" | "wip" | "deleted";
type UtilityTabId = "explorer" | "terminal" | "agents";
type AgentRunStatus = "queued" | "running" | "completed" | "error" | "idle";

// Reported rather than swallowed: a click that produces nothing visible looks
// like a broken app. `reason` is a code the renderer translates.
export type OpenFilePathResult =
  | { outcome: "opened" }
  /** Shown in the file manager instead: opening it would run it. */
  | { outcome: "revealed"; reason?: "executable" }
  | { outcome: "refused"; reason: "invalid" | "missing" };

export interface WorkspaceListItem {
  id: string;
  label: string;
  description: string;
  status: WorkspaceItemStatus;
  path?: string;
  isRemote?: boolean;
  /** "auto": the app's folder for chats with no project; "routine": one routine's folder, kept out of pickers. */
  kind?: "auto" | "routine" | "bot";
}

export interface FileTreeNode {
  id: string;
  name: string;
  absolutePath: string;
  relativePath: string;
  kind: "file" | "directory";
  hasChildren: boolean;
  gitStatus?: string;
  gitDirtyState?: "dirty";
  children?: FileTreeNode[];
}

export type GitDiffScope = "staged" | "unstaged";
export type GitChangeStatsScope = GitDiffScope | "all";

/**
 * Above this many changes, `gitState` rows carry no fingerprints: hashing
 * every changed file on each refresh is work without end in a folder that
 * is not a project (a drive, a home folder), and no one reviews that many.
 */
export const GIT_FINGERPRINT_CHANGE_LIMIT = 500;

export interface GitChangeItem {
  path: string;
  status: string;
  stagedStatus?: string | null;
  unstagedStatus?: string | null;
  additions?: number | null;
  deletions?: number | null;
  /** A rename's or copy's source (porcelain `R`/`C`). */
  origPath?: string;
  /**
   * Change fingerprints (spec 04 §26.4 b), computed for the new renderer's
   * `gitState` rows: `staged` = hash(HEAD commit, index blob), `unstaged` =
   * hash(index or HEAD blob, worktree bytes). A side without a change has
   * none.
   */
  fingerprints?: { staged?: string; unstaged?: string };
}

/** A checkout reported by `git worktree list`, scoped to one workspace repo. */
export interface WorktreeListItem {
  /** Stable opaque id derived from the canonical checkout path. */
  id: string;
  name: string;
  path: string;
  branch: string | null;
  isCurrent: boolean;
  isManaged: boolean;
}

export interface ListWorktreesRequest {
  workspaceId: string;
}

export interface ListWorktreesResult {
  success: boolean;
  worktrees: WorktreeListItem[];
  error?: string;
}

export interface CreateWorktreeRequest {
  workspaceId: string;
  baseRef: string;
  name?: string;
}

export interface CreateWorktreeResult {
  success: boolean;
  worktree?: WorktreeListItem;
  error?: string;
}

export interface SetSessionWorktreeRequest {
  workspaceId: string;
  sessionId: string;
  worktreeId: string | null;
}

export interface SetSessionWorktreeResult {
  success: boolean;
  session?: AgentSessionListItem;
  error?: string;
}

/** Creates and attaches a worktree as one operation before the first send. */
export interface MaterializeSessionWorktreeRequest extends CreateWorktreeRequest {
  sessionId: string;
  /**
   * The caller's id for this attempt: a repeat with the same one returns the
   * recorded result and creates nothing (spec 04 §26.4 g). The legacy
   * renderer sends none, and every call creates a worktree as before.
   */
  operationId?: string;
}

export interface MaterializeSessionWorktreeResult {
  success: boolean;
  worktree?: WorktreeListItem;
  session?: AgentSessionListItem;
  error?: string;
}

export interface AgentRunSnapshot {
  id: string;
  label: string;
  status: AgentRunStatus;
  progressLabel: string;
  detail: string;
  children?: AgentRunSnapshot[];
}

export interface WorkspaceState {
  workspaces: WorkspaceListItem[];
  activeWorkspaceId: string | null;
  worktrees: WorkspaceListItem[];
  sessions: WorkspaceListItem[];
  chats: WorkspaceListItem[];
  utilityTabs: UtilityTabId[];
  agentRuns: AgentRunSnapshot[];
  fileTree: FileTreeNode[];
  gitChanges: GitChangeItem[];
  gitDiffHunks: string[];
  gitAvailable: boolean;
  gitStatusMessage: string;
  materialIconsBasePath: string | null;
  lastUpdatedAt: string;
}

export interface WorkspaceMetadataSnapshot {
  workspaces: WorkspaceListItem[];
  activeWorkspaceId: string | null;
  materialIconsBasePath: string | null;
  lastUpdatedAt: string;
}

export interface GitStateSnapshot {
  gitChanges: GitChangeItem[];
  gitChangeSections?: GitChangeSectionsSnapshot;
  gitAvailable: boolean;
  gitStatusMessage: string;
  lastUpdatedAt: string;
}

export interface GitChangeStatsSnapshot {
  additions: number | null;
  deletions: number | null;
}

export interface GitChangeSectionsSnapshot {
  staged: GitChangeItem[];
  unstaged: GitChangeItem[];
  merged: GitChangeItem[];
}

export interface FileTreeRootSnapshot {
  fileTree: FileTreeNode[];
  lastUpdatedAt: string;
}

type TerminalSessionStatus = "stopped" | "starting" | "running";

export interface TerminalSessionSnapshot {
  terminalId: string;
  conversationKey: ConversationKey;
  conversation: ConversationRef;
  generation: number;
  workspaceId: string;
  status: TerminalSessionStatus;
  visible: boolean;
  cols: number;
  rows: number;
  /** The shell this terminal is actually running, once one has been spawned. */
  shell?: TerminalShellId;
  exitedAt?: string | null;
  exitCode?: number | null;
}

export interface StartTerminalSessionRequest {
  /** Stable identity for one terminal tab within the conversation. */
  terminalId?: string;
  conversationKey: ConversationKey;
  conversation: ConversationRef;
  /** Null attaches to the current generation or creates the first one. */
  generation: number | null;
  cols: number;
  rows: number;
  /**
   * Which shell to spawn. Absent means the stored preference, which is what an
   * automatically opened terminal sends; the `+` menu names one outright.
   */
  shell?: TerminalShellId;
}

export interface StartTerminalSessionResult {
  success: boolean;
  error?: string;
  created: boolean;
  state: TerminalSessionSnapshot;
  initialOutput: string;
}

export interface TerminalRuntimeRequest {
  terminalId?: string;
  conversationKey: ConversationKey;
  generation: number;
  /** Dispose the PTY instead of merely marking its tab hidden. */
  close?: boolean;
}

export interface WriteTerminalInputRequest extends TerminalRuntimeRequest {
  data: string;
}

export interface ResizeTerminalSessionRequest extends TerminalRuntimeRequest {
  cols: number;
  rows: number;
}

export interface PromoteTerminalSessionScopeRequest {
  draftConversationKey: ConversationKey;
  draftConversation: DraftConversationRef;
  sessionConversationKey: ConversationKey;
  sessionConversation: SessionConversationRef;
}

export type AgentSessionStatus =
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "error";

export interface AgentSessionSnapshot {
  workspaceId: string;
  sessionId: string;
  status: AgentSessionStatus;
  pid: number | null;
  startedAt: string | null;
  stoppedAt: string | null;
  exitCode: number | null;
  error: string | null;
  model: string | null;
  mode: AgentMode | null;
  agentStatus: AgentStatus;
}

/** The last message in a bot's chat, as its sidebar row shows it. */
export interface BotChatPreview {
  text: string;
  at: number | null;
}

/** A bot's auto-reply conversation with one remote sender. */
export interface BotSenderChat {
  botId: string;
  workspaceId: string;
  sessionId: string;
  platform: string;
  senderName: string;
  /** The reply target; a group's id for a group. */
  chatId: string | null;
  /** Set only for a one-to-one chat. */
  userId: string | null;
  /** Null when no grant is on file. */
  autoReply: "approved" | "paused" | null;
}

/**
 * `offline`: the run waited out its budget for a network that never came back;
 * `interrupted`: the app closed under it (a quit, a crash, an update, a shutdown).
 */
export type RoutineRunOutcome =
  | "running"
  | "completed"
  | "failed"
  | "offline"
  | "interrupted";

/** One fire of a routine: the session it ran in and how it went. */
export interface RoutineRunItem {
  sessionId: string;
  workspaceId: string;
  startedAt: string;
  updatedAt: string;
  outcome: RoutineRunOutcome;
  trigger: string | null;
}

/** A run's final answer as delivered into a chat (`to`), word for word. */
export interface RunReportStamp {
  /** The chat session it was delivered to. */
  to: string;
  /** ISO time it was delivered. */
  at: string;
  text: string;
}

/** A bot conversation's parentage, stamped on the session at mint. */
export interface SessionOwner {
  kind: "bot";
  botId: string;
  role: "forever" | "sender" | "routine";
  /** The find-or-reuse key (sender/routine id), null for forever. */
  key: string | null;
  platform?: string | null;
  senderName?: string | null;
}

/** How a handed-off chat's last turn ended. */
export type HandOffEnd = "done" | "failed" | "stopped";

export interface AgentSessionListItem {
  id: string;
  workspaceId: string;
  label: string;
  conversationId: string | null;
  createdAt: string;
  updatedAt: string;
  status: AgentSessionStatus;
  agentStatus: AgentStatus;
  model: string | null;
  mode: AgentMode | null;
  worktreeId: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  /**
   * The `operationId` of the materialize that attached the worktree; present
   * only on sessions the new renderer materialized (spec 04 §26.4 g).
   */
  worktreeOperationId?: string;
  /** Set when a routine fire minted this session; such sessions are read-only. */
  routineId: string | null;
  /** Routine runs only: "running" until the turn ends. */
  runOutcome: RoutineRunOutcome | null;
  /** Routine runs only: what fired it. */
  runTrigger: string | null;
  /** Routine runs only: the report the app delivered to a chat, drawn there as a card. */
  report?: RunReportStamp | null;
  /** The chat this one continues, linked both ways in the transcripts. */
  continuedFrom?: string;
  /** Folders the user added to this chat beyond its own, as real paths. Absent: none. */
  folders?: string[];
  /**
   * Why it continues `continuedFrom`: absent for a move to another model (the
   * new chat replaces the old), "handoff" for a task split off into its own
   * chat while the first goes on; the sidebar nests a handoff under its source.
   */
  continuationKind?: "handoff";
  /**
   * This chat owns a checkout a hand-off made (or several, inherited),
   * whichever worktree it is on now: deleting the chat removes each, unless
   * another chat still works in it or it holds work worth keeping.
   * Switching worktrees never does.
   */
  ownsWorktree?: boolean;
  /** Those checkouts' branches (a path for one with none): its own, and any it inherited. */
  ownedWorktreeBranches?: string[];
  /**
   * The project's folder inside `worktreePath`, when the project is a
   * subfolder of its repository: the session works there. Absent: the root.
   */
  worktreeSubdir?: string;
  /** A handed-off chat: how its last turn ended, for its source's card. Absent until one has. */
  handOffEnd?: HandOffEnd;
  /** The routine this session edits, when it is the editor turn behind a routine page. Hidden from lists. */
  editorFor: string | null;
  /** Derived from `owner` (plus legacy stamps); hides the session from the Sessions tree. */
  botOwned: boolean;
  /**
   * Written atomically at mint, so a registry row lost to a race cannot
   * orphan a conversation: the session itself says whose it is.
   */
  owner: SessionOwner | null;
}

export interface StartAgentSessionRequest {
  workspaceId: string;
  sessionId: string;
  startupTimeoutMs?: number;
  /** Passed as --model at spawn, avoiding the set_model race. */
  model?: string | null;
  /** Applied right after 'ready', avoiding the set_mode race. */
  mode?: AgentMode | null;
}

export interface WorkspacePathStatus {
  workspaceId: string;
  path: string | null;
  /** False only when the folder is provably gone or no longer a directory. */
  exists: boolean;
}

export interface RelocateWorkspaceResult {
  success: boolean;
  error?: string;
}

/** Session `error` prefix when the workspace folder is gone: `<marker>:<absPath>`. */
export const WORKSPACE_MISSING_ERROR = "WORKSPACE_FOLDER_MISSING";

export interface StartAgentSessionResult {
  success: boolean;
  created: boolean;
  state: AgentSessionSnapshot;
  error?: string;
}

export interface StopAgentSessionResult {
  success: boolean;
  state: AgentSessionSnapshot;
  error?: string;
}

export interface SendAgentMessageRequest {
  workspaceId: string;
  sessionId: string;
  message: string;
  userText?: UserTextTags;
  attachments?: Array<{
    id: string;
    name: string;
    mimeType: string;
    size: number;
  }>;
  docIds?: string[];
  conversationId?: string;
  activeSkills?: string[];
  /** The sender's id; the agent's events about this message carry it back. */
  messageId?: string;
}

export interface AgentSessionCommandRequest {
  workspaceId: string;
  sessionId: string;
}

export interface AgentSetModeRequest extends AgentSessionCommandRequest {
  mode: AgentMode;
}

export interface AgentSetModelRequest extends AgentSessionCommandRequest {
  model: string;
}

export interface AgentPermissionResponseRequest extends AgentSessionCommandRequest {
  permissionId: string;
  decision: unknown;
}

export interface AgentActionRequest extends AgentSessionCommandRequest {
  action: SessionAction;
  value?: string;
}

export interface AgentSwitchConversationRequest extends AgentSessionCommandRequest {
  conversationId: string;
}

export interface AgentQueueMessageRequest extends AgentSessionCommandRequest {
  message: string;
  hidden?: boolean;
}

export interface AgentRemoveFromQueueRequest extends AgentSessionCommandRequest {
  index: number;
}

export interface AgentUpdateQueueMessageRequest extends AgentSessionCommandRequest {
  index: number;
  message: string;
}

export type SessionTurnPhase =
  | "idle"
  | "pending"
  | "streaming"
  | "waiting_permission"
  | "error";

export interface SessionTurnStateSnapshot {
  sessionId: string;
  workspaceId: string;
  phase: SessionTurnPhase;
  isBusy: boolean;
  updatedAt: string;
}

// Something a session produced or reached, never merely read: forty opened
// files would bury the three it wrote.
export type SessionArtifactKind = "file" | "image" | "link";

export interface SessionArtifact {
  /** `${sessionId}::${location}`, one row per location per session. */
  id: string;
  workspaceId: string;
  sessionId: string;
  kind: SessionArtifactKind;
  /** Basename for a file, host + path for a link. */
  title: string;
  /** Absolute path on disk, or the URL. */
  location: string;
  toolName: string;
  createdAt: string;
  updatedAt: string;
}

interface IpcEventBase {
  emittedAt: string;
}

export type IpcEvent =
  | ({ type: "metadata-updated" } & IpcEventBase)
  | ({ type: "git-state-updated" } & IpcEventBase)
  | ({ type: "file-tree-root-updated" } & IpcEventBase)
  | ({
      type: "terminal-output";
      terminalId: string;
      conversationKey: ConversationKey;
      conversation: ConversationRef;
      generation: number;
      workspaceId: string;
      data: string;
    } & IpcEventBase)
  | ({
      type: "terminal-exited";
      terminalId: string;
      conversationKey: ConversationKey;
      conversation: ConversationRef;
      generation: number;
      workspaceId: string;
      exitCode: number | null;
      signal: number | null;
    } & IpcEventBase)
  | ({
      type: "terminal-state-updated";
      conversationKey: ConversationKey;
      conversation: ConversationRef;
      generation: number;
      workspaceId: string;
      state: TerminalSessionSnapshot;
    } & IpcEventBase)
  | ({
      type: "local-cli-state-updated";
      workspaceId: string;
      sessionId: string;
      state: AgentSessionSnapshot;
    } & IpcEventBase)
  // The agent stream, verbatim; main performs no translation. `unknown` because
  // the renderer narrows it against the vendored agent types, and the legacy
  // `DesktopEvent` union would mistype it.
  | ({
      type: "local-cli-ndjson";
      workspaceId: string;
      sessionId: string;
      payload: unknown;
    } & IpcEventBase)
  | ({
      type: "local-cli-system-ready";
      workspaceId: string;
      sessionId: string;
    } & IpcEventBase)
  | ({
      type: "local-cli-skills-loaded";
      workspaceId: string;
      sessionId: string;
      skills: SkillMetadata[];
    } & IpcEventBase)
  | ({
      type: "local-cli-session-created";
      workspaceId: string;
      sessionId: string;
      session: AgentSessionListItem;
    } & IpcEventBase)
  | ({
      type: "local-cli-session-removed";
      workspaceId: string;
      sessionId: string;
    } & IpcEventBase)
  | ({
      type: "local-cli-session-updated";
      workspaceId: string;
      sessionId: string;
      label: string;
    } & IpcEventBase)
  | ({
      type: "local-cli-session-conversation-id-updated";
      workspaceId: string;
      sessionId: string;
      conversationId: string | null;
    } & IpcEventBase)
  | ({
      type: "local-cli-session-model-updated";
      workspaceId: string;
      sessionId: string;
      model: string;
    } & IpcEventBase)
  | ({
      type: "session-turn-state-updated";
      workspaceId: string;
      sessionId: string;
      state: SessionTurnStateSnapshot;
    } & IpcEventBase)
  | ({ type: "session-artifacts-updated" } & IpcEventBase)
  | ({
      type: "mcp-open-preview";
      url?: string;
      /** Absent for a caller with no session. */
      conversationKey?: ConversationKey;
    } & IpcEventBase)
  | ({
      type: "browser-runtime-materialized";
      conversationKey: ConversationKey;
      resourceId: string;
      url: string;
    } & IpcEventBase)
  | ({
      type: "preview-open";
      path: string;
      /** The conversation that presented it; the item lands in that pane only. */
      conversationKey?: ConversationKey;
      /** The stored target's id, which the pane acknowledges. */
      id?: string;
    } & IpcEventBase)
  | ({ type: "mcp-cursor-move"; x: number; y: number } & IpcEventBase)
  | ({ type: "mcp-cursor-click" } & IpcEventBase)
  | ({ type: "mcp-cursor-hide" } & IpcEventBase)
  | ({
      type: "browser-permission-request";
      request: BrowserPermissionRequest;
    } & IpcEventBase)
  | ({ type: "connector-request"; request: ConnectorRequest } & IpcEventBase)
  | ({ type: "connector-cleared"; requestId: string } & IpcEventBase)
  // Something changed a connector's status (connected, disconnected, a key
  // stored); the renderer re-reads the statuses once.
  | ({ type: "connector-status-changed" } & IpcEventBase)
  // A connect the user started on the host's page did not finish.
  | ({ type: "connector-connect-failed"; connectorId: string } & IpcEventBase)
  | ({
      type: "browser-permission-cleared";
      requestId: string;
    } & IpcEventBase)
  | ({
      type: "browser-status-updated";
      status: McpBrowserStatus;
    } & IpcEventBase)
  | ({
      type: "browser-runtime-state-updated";
      state: BrowserRuntimeState;
    } & IpcEventBase)
  | ({
      type: "device-status-updated";
      status: DeviceStatus;
    } & IpcEventBase)
  | ({
      type: "device-build-state";
      phase: DeviceBuildPhase;
      error?: string;
    } & IpcEventBase)
  | ({
      type: "mcp-runtime-servers";
      workspaceId: string;
      sessionId: string;
      servers: AgentMcpServer[];
    } & IpcEventBase)
  | ({
      type: "mcp-runtime-status";
      workspaceId: string;
      sessionId: string;
      serverId: string;
      status: AgentMcpStatus;
      error?: string;
      authUrl?: string;
      pid?: number;
      ts: string;
    } & IpcEventBase)
  | ({
      type: "mcp-runtime-log";
      workspaceId: string;
      sessionId: string;
      entry: AgentMcpLogEntry;
    } & IpcEventBase)
  | ({
      type: "mcp-runtime-refresh-failed";
      workspaceId: string;
      sessionId: string;
      error: string;
      ts: string;
    } & IpcEventBase)
  | ({
      type: "mcp-runtime-restart-failed";
      workspaceId: string;
      sessionId: string;
      serverId: string;
      error: string;
      ts: string;
    } & IpcEventBase)
  // Coarse on purpose: the pane refetches its whole snapshot; none are hot paths.
  | ({ type: "messaging-updated" } & IpcEventBase)
  /** The status board changed (status-board.ts): `status.list` reads it. */
  | ({ type: "status-updated" } & IpcEventBase)
  /** The connectivity owner's snapshot changed: `status.connectivity`. */
  | ({ type: "connectivity-updated" } & IpcEventBase)
  | ({ type: "bots-updated" } & IpcEventBase)
  | ({ type: "channels-updated"; channelId: string | null } & IpcEventBase)
  | ({ type: "cronjobs-updated" } & IpcEventBase)
  // The composer echoes the user's own messages; a turn driven from main has
  // nothing to render it, so this is that echo.
  | ({
      type: "messaging-user-message";
      workspaceId: string;
      sessionId: string;
      content: string;
    } & IpcEventBase)
  // The words a messaging turn actually sent. The turn's own text is withheld
  // from a bot transcript, so this is what stands in its place.
  | ({
      type: "messaging-agent-message";
      workspaceId: string;
      sessionId: string;
      content: string;
    } & IpcEventBase)
  // Backend and shell changes invalidate execution settings in every window.
  | ({ type: "exec-backend"; backend: BackendId } & IpcEventBase)
  // A credential was stored or removed by any surface. Onboarding overlays an
  // already-mounted app, so credential-derived state must re-read on this.
  | ({
      type: "credentials-changed";
      provider: string;
      /** Present when main knows whether the provider now has a credential. */
      configured?: boolean;
    } & IpcEventBase)
  | ({
      type: "whisper-download-progress";
      progress: WhisperDownloadProgress;
    } & IpcEventBase)
  // A sign-out stashed every session or a sign-in restored a stash; no
  // per-session event can say so.
  | ({ type: "sessions-reloaded" } & IpcEventBase);

/** The key itself never leaves main. */
export type OpenRouterAuthOutcome =
  | { ok: true }
  | { ok: false; error: string; cancelled?: boolean };
/** Same contract: the key never leaves main. */
/** Which first-screen button started an Abacus.AI sign-in. */
export type AbacusAuthIntent = "signup" | "signin";
export type AbacusAuthOutcome =
  | { ok: true }
  | { ok: false; error: string; cancelled?: boolean };

/** Sessions are stashed, never deleted. */
export interface AbacusSignOutResult {
  stashedSessions: number;
  /** Non-Abacus providers whose keys were deleted (empty when kept). */
  removedProviders: string[];
}

export interface AbacusConnectorInfo {
  /** Platform service key, lowercase, e.g. "gmailuser", "slack". */
  service: string;
  name: string;
}

export interface AbacusConnectorsSnapshot {
  ok: boolean;
  /** "not-signed-in" | "unavailable" | free text; set only when ok is false. */
  error?: string;
  available: AbacusConnectorInfo[];
  /** service key -> platform connector id (needed to disconnect). */
  connected: Record<string, string>;
  /**
   * service key -> "Gmail - ada@example.com": who the connector is connected
   * as, and the only place the account's own address appears.
   */
  accounts: Record<string, string>;
}

export type AbacusConnectorOutcome =
  /** `url`: the connect link a platform connector opens, absolute. */
  | { ok: true; url?: string }
  | {
      ok: false;
      /** A code the app words, or a sentence (`userFacing`), or main's text. */
      error: string;
      cancelled?: boolean;
      /** `error` is the app's own sentence for the user: shown as it is. */
      userFacing?: boolean;
    };

/** Same contract for every connector kind. */
export type ConnectorOutcome = AbacusConnectorOutcome;

/**
 * Where a registry connector stands on this machine. `pending` is attached
 * but not usable yet: a messaging platform awaiting its link, an MCP server
 * awaiting its sign-in. `unavailable` cannot be connected from here at all
 * (signed out of Abacus, or the account does not offer the service).
 */
export type ConnectorState =
  | "connected"
  | "available"
  | "unavailable"
  | "pending";

export interface ConnectorStatus {
  state: ConnectorState;
  /** Who it is connected as, when the platform says ("Gmail - ada@example.com"). */
  account?: string;
  /** Why it is unavailable or pending, for the card and the model. */
  reason?: string;
  /** Abacus could not be read just now: this is the state last read from it. */
  stale?: boolean;
  /**
   * WhatsApp, connected on the web through AbacusAI Bot's own number, which
   * the user linked: the agent reaches only the user there (send_to_whatsapp).
   */
  botNumber?: boolean;
}

/** Keyed by registry connector id. */
export type ConnectorStatuses = Record<string, ConnectorStatus>;

// The one MCP entry behind every platform connector card. The Bearer header is an
// env placeholder expanded at connect time, so the key is never persisted.
export const ABACUS_CONNECTORS_SERVER_NAME = GATEWAY_SERVER_NAME;

export const abacusConnectorsMcpEntry = (mcpUrl: string): McpServerEntry => ({
  url: mcpUrl,
  headers: { Authorization: "Bearer ${ABACUS_API_KEY}" },
  oauth: false,
});

/** MCP configs are namespaced by mode; AbacusAI Bot only has the one. */
export type McpMode = "code";
export const MCP_MODES: readonly McpMode[] = ["code"];

export interface McpOAuthEntry {
  /** Pre-registered client id for providers without dynamic registration; omit to attempt DCR. */
  clientId?: string;
  clientSecret?: string;
  /** Space-separated OAuth scopes. */
  scope?: string;
}

// Fixed, not OS-assigned: providers without dynamic registration need the exact
// redirect URI registered in their console, and the app's own DCR clients are
// only reusable while the URI still matches. Shared because main binds it and
// the connector panel shows it.
export const MCP_OAUTH_CALLBACK_PORT = 33418;

export const mcpOAuthRedirectUri = (): string =>
  `http://127.0.0.1:${MCP_OAUTH_CALLBACK_PORT}/callback`;

// Matches the shape parsed by the agent's `parseMcpConfigFile`. STDIO entries
// use command/args/env; HTTP entries use url/headers.
export interface McpServerEntry {
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  /** OAuth options for http/sse servers. `false` disables OAuth entirely. */
  oauth?: McpOAuthEntry | false;
  disabled?: boolean;
  autoApprove?: string[];
  /** Only these of the server's tools reach the model; every one when unset. */
  tools?: string[];
  /** The CLI orders this server's tools before user-added ones. */
  isBuiltin?: boolean;
}

/** Why a hosted computer won't run local MCP servers or the terminal: a free plan, or a plan it couldn't read. */
export type HostedLocalToolsRefusal = "plan-required" | "plan-unreadable";

export interface McpServerInfo {
  /** The dict key in `mcp.json`; also the CLI's runtime server id, so events join on it. */
  id: string;
  name: string;
  config: McpServerEntry;
  isBuiltin: boolean;
  /** Set when this hosted computer won't run the server (a local command), and why. */
  inactive?: HostedLocalToolsRefusal;
}

export type BrowserApproval = "ask" | "always";

/** Which browser the agent's browser tools drive: the app's own view, or the user's Chrome. */
export type BrowserEngine = "builtin" | "chrome";

/** The user's Chrome, as reached through the Playwright Extension. */
export interface ChromeBrowserStatus {
  /** The browser found on this computer (Chrome, else Edge), or null. */
  browser: string | null;
  extensionInstalled: boolean;
  installUrl: string;
  connecting: boolean;
  connected: boolean;
  /** Tabs in the app's tab group while connected. */
  tabs: number;
  /** A token is saved, so the connection skips the extension's allow page. */
  tokenSet: boolean;
  /** Why the last connection attempt failed, if it did. */
  error: string | null;
}

export interface McpBrowserStatus {
  running: boolean;
  port: number | null;
  enabled: boolean;
  approval: BrowserApproval;
  engine: BrowserEngine;
  chrome: ChromeBrowserStatus;
}

/** Which kernel sandbox this machine has; null means commands run unconfined. */
/**
 * Whether this machine can confine a shell command, probed once. Decides
 * whether Auto is offered at all: a machine that cannot sandbox gets Full
 * access alone, plainly.
 */
export interface SandboxSupport {
  available: boolean;
  /** Why not, in a sentence, when `available` is false. */
  reason: string | null;
}

/**
 * What a session, bot or routine runs in when nothing picks otherwise:
 * Full access, or Auto (the same, inside the sandbox). Chosen on the Profile
 * page.
 */
export type DefaultAgentMode = AgentMode.Yolo | AgentMode.Auto;

/** A local simulator, emulator or device; mirrors main's DeviceInfo. */
export interface LocalDeviceInfo {
  platform: "ios" | "android";
  /** simctl UDID or adb serial (for a not-yet-running AVD, the AVD name). */
  id: string;
  name: string;
  state: "booted" | "shutdown" | "unknown";
  os?: string;
  physical?: boolean;
}

export interface DeviceStatus {
  /** Any mobile toolchain detected on the host. */
  available: boolean;
  ios: boolean;
  android: boolean;
  /** Maestro binary present (enables iOS snapshot + text-input fallback). */
  maestro: boolean;
  /** Native sim-input helper present: iOS taps/swipes without Maestro. */
  iosNativeInput: boolean;
  enabled: boolean;
  approval: BrowserApproval;
}

export interface CaptureDeviceScreenshotRequest {
  platform: "ios" | "android";
  deviceId?: string;
}

export interface CaptureDeviceScreenshotResult {
  dataUrl?: string;
  error?: string;
}

/** Mobile platforms the active workspace targets (from its file layout). */
export interface DeviceProjectInfo {
  ios: boolean;
  android: boolean;
  framework: "flutter" | "react-native" | "native" | null;
}

export interface InteractLocalDeviceRequest {
  platform: "ios" | "android";
  deviceId?: string;
  action: "tap" | "long_press" | "swipe" | "scroll" | "type" | "press_key";
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  direction?: "up" | "down" | "left" | "right";
  amount?: number;
}

export interface InteractLocalDeviceResult {
  success: boolean;
  message?: string;
  error?: string;
}

/** Low-latency touch from the mirror panel; bypasses device re-resolution. */
export interface StreamDeviceTouchRequest {
  platform: "ios" | "android";
  deviceId: string;
  phase: "down" | "move" | "up" | "tap";
  /** Normalized 0..1, top-left origin. */
  x: number;
  y: number;
  /** Android needs device pixels. */
  deviceWidth?: number;
  deviceHeight?: number;
}

export interface StreamDeviceKeyRequest {
  platform: "ios" | "android";
  deviceId: string;
  /** KeyboardEvent.code: the physical key. */
  code: string;
  /** KeyboardEvent.key: the resolved character, used for Android text. */
  key: string;
  shift?: boolean;
  ctrl?: boolean;
  alt?: boolean;
  meta?: boolean;
}

export interface BuildAndRunLocalDeviceRequest {
  platform: "ios" | "android";
  deviceId?: string;
}

export interface BuildAndRunLocalDeviceResult {
  success: boolean;
  appId?: string;
  error?: string;
}

export type DeviceBuildPhase =
  | "booting"
  | "building"
  | "installing"
  | "launching"
  | "done"
  | "error";

export interface StartDeviceStreamRequest {
  /** adb serial or simulator UDID. */
  deviceId: string;
  /** Defaults to 'android' (H.264); 'ios' uses the framebuffer MJPEG helper. */
  platform?: "android" | "ios";
}

export interface StartDeviceStreamResult {
  success: boolean;
  streamId?: number;
  error?: string;
}

export interface DeviceStreamChunk {
  streamId: number;
  data: Uint8Array;
  /** H.264 keyframe flag; always true for MJPEG. */
  isKey: boolean;
  /** Absent means 'h264'. */
  format?: "h264" | "mjpeg";
}

export interface GetSimulatorWindowSourceRequest {
  /** Matched against window titles, e.g. "iPhone 17 Pro Max". */
  deviceName?: string;
}

export interface GetSimulatorWindowSourceResult {
  sourceId?: string;
  error?: string;
  /** macOS Screen Recording; window capture needs 'granted'. */
  screenPermission?:
    | "granted"
    | "denied"
    | "restricted"
    | "not-determined"
    | "unknown";
}

export interface BootLocalDeviceRequest {
  platform: "ios" | "android";
  deviceId?: string;
  /** iOS: foreground the Simulator window instead of opening in the background. */
  focus?: boolean;
}

export interface InstallMaestroResult {
  success: boolean;
  error?: string;
  status: DeviceStatus;
}

export interface BootLocalDeviceResult {
  success: boolean;
  device?: LocalDeviceInfo;
  error?: string;
}

export interface CreateLocalDeviceRequest {
  platform: "ios" | "android";
}

export interface CreateLocalDeviceResult {
  success: boolean;
  device?: LocalDeviceInfo;
  /** On failure this is user-facing setup guidance, not a stack trace. */
  error?: string;
}

/** Both on unless the user says otherwise. */
export interface NotificationSettings {
  /** An OS notification when a turn ends or a tool needs approval. */
  enabled: boolean;
  sound: boolean;
}

/** Per-tool permission request from a built-in MCP server. */
export interface BrowserPermissionRequest {
  requestId: string;
  tool: string;
  /** Human-friendly, e.g. "Navigate to https://...". */
  summary: string;
  /** Absent means the built-in browser. */
  server?: "browser" | "device";
  /** The prompt shows in this conversation and nowhere else. */
  conversationKey: ConversationKey;
  /**
   * Set when the ask is to use the user's sign-in on this site (a connected
   * site whose rule is "ask first"): "always" then allows the site for good.
   */
  site?: string;
  /** "Let the agent work on <remoteServer> in this chat?" (server_* tools). */
  remoteServer?: string;
  /** The chat that asks, named on the card: approving answers only its ask. */
  remoteChat?: string;
  /** The server's saved host key (SHA256), shown on the card. */
  remoteHostKey?: string;
  /** server_add's form: the user types the server and its secret here. */
  serverForm?: { name?: string; host?: string; user?: string; port?: number };
}

// Structurally a `ConversationSegment`, kept opaque so the IPC layer has no
// opinion about the renderer's segment shapes.
export type TranscriptSegment = Record<string, unknown>;

/** A thumbs up/down on one assistant turn; `clear` withdraws it. */
export interface TurnFeedbackInput {
  sessionId: string;
  /** The rated bot text segment. */
  segmentId: string;
  rating: "up" | "down" | "clear";
  /** The note, or its first `USER_TEXT_INLINE_MAX` characters past that (main cuts the rest). */
  comment?: string;
  /**
   * `comment` saved as a pasted-text file where the composer saves a paste,
   * when it is past `USER_TEXT_INLINE_MAX`: the bot reads this file, the
   * team gets `comment`.
   */
  commentFile?: string;
  model?: string | null;
}

/** The chat's rating line (rating-prompt.ts), on its latest reply. */
export interface ChatRatingInput {
  sessionId: string;
  /** The reply the line sat under, as a thumb names it. */
  segmentId: string;
  /** Made by the line; a comment or a changed score sends it again. */
  ratingId: string;
  rating: "bad" | "okay" | "good" | "great";
  comment?: string;
  taskType:
    | "chat"
    | "site"
    | "files"
    | "email"
    | "research"
    | "media"
    | "routine"
    | "connector";
  /** The user's own messages in the chat. */
  turns: number;
  /** The app's language. */
  locale?: string;
}

export interface TurnFeedbackOutcome {
  ok: boolean;
  reason?: string;
  /** Not taken, but worth sending again later (busy, a server error, no network). */
  retryable?: boolean;
}

/** A project in memory: a folder, a bot, a routine or a named topic, bound by its card. */
export interface MemoryProjectView {
  slug: string;
  name: string;
  kind: "folder" | "bot" | "routine" | "topic";
  /** The folder's path, the bot's id, the routine's id or `topic:<slug>`. */
  key: string;
  path: string | null;
}

/** One entry of the memory history, newest first on the Memory page. */
export interface MemoryChangeView {
  /** `${at}|${path}` */
  id: string;
  at: string;
  by: "you" | "chat" | "routine" | "bot" | "contact" | "app";
  model: string | null;
  scope: "you" | "project" | "contact";
  project: string | null;
  /** The note's name; null for a journal line. */
  name: string | null;
  action: "saved" | "changed" | "forgot" | "noted";
  /** The note's description, or the journal line. */
  summary: string;
  /** The file is still as this change left it. */
  undoable: boolean;
}

/** An old entry the move into the memory folder left behind as a likely secret. */
export interface MemoryWithheldView {
  from: string;
  /** Masked: the first few characters only. */
  preview: string;
}

/** `session`: approved for the rest of this app run, forgotten on quit. */
export type BrowserPermissionDecision = "allow" | "deny" | "session" | "always";

// A connector the agent needs and cannot reach, offered as a button. The turn
// is suspended until the user connects it or says no.
export interface ConnectorRequest {
  requestId: string;
  /** Registry connector id, e.g. "abacus-slack", "github", "messaging-whatsapp". */
  connectorId: string;
  /** Button text, e.g. "Slack". */
  label: string;
  /** Why the agent needs it, in its own words. */
  reason?: string;
  /** When the link behind the card stops working (ms), when the server said. */
  expiresAt?: number;
  /** Its link expired unconnected: the card offers a new one. */
  expired?: boolean;
  /**
   * Where the button appears. Never null: a caller with no conversation is
   * refused, since a card shown "wherever the user is" lands in the wrong chat.
   */
  conversationKey: ConversationKey;
}

export interface RespondConnectorRequest {
  requestId: string;
  /** Must be the conversation the ask was filed under. */
  conversationKey: ConversationKey;
  outcome: "connected" | "declined" | "failed";
  error?: string;
}

export interface RespondBrowserPermissionRequest {
  requestId: string;
  /** Must be the conversation the ask was filed under. */
  conversationKey: ConversationKey;
  decision: BrowserPermissionDecision;
}

export interface ClearBrowserDataRequest {
  /** Optional partition; if omitted, clears the default preview partition. */
  partition?: string;
}

export interface ClearBrowserDataResult {
  success: boolean;
  error?: string;
}

/** Whether bots may use the user's sign-in on a site: ask each chat first, go ahead, or never. */
export type ConnectedSitePolicy = "ask" | "allowed" | "blocked";

/** A site the bot's browser is signed in to (Settings → Browser → Connected sites). */
export interface ConnectedSite {
  /** The registrable domain, e.g. `goindigo.in`. */
  site: string;
  policy: ConnectedSitePolicy;
  addedAt: number;
  /** When a bot last used the sign-in. */
  lastUsedAt?: number;
}

export interface ListMcpServersRequest {
  mode: McpMode;
}

export interface AddMcpServerRequest {
  mode: McpMode;
  name: string;
  config: McpServerEntry;
}

export interface UpdateMcpServerRequest {
  mode: McpMode;
  name: string;
  config: Partial<McpServerEntry>;
}

export interface McpOAuthSignInRequest {
  mode: McpMode;
  /** The server's id in mcp.json. */
  name: string;
}

export interface McpOAuthSignInResult {
  success: boolean;
  error?: string;
  /** The user closed the browser flow; not a failure to report loudly. */
  cancelled?: boolean;
}

export interface RemoveMcpServerRequest {
  mode: McpMode;
  name: string;
}

export interface SetMcpServerDisabledRequest {
  mode: McpMode;
  name: string;
  disabled: boolean;
}

type McpImportSource =
  | "cursor"
  | "claude"
  | "abacusai-bot"
  | "deepagent"
  | "file"
  | "json";

export interface ImportMcpServersRequest {
  mode: McpMode;
  source: McpImportSource;
  /** Required when source is 'json'. */
  json?: string;
}

// Live status inside one CLI session; `McpServerInfo` is only what is on disk.
export type AgentMcpStatus =
  | "connecting"
  | "connected"
  | "error"
  | "auth-required"
  | "disconnected";

type AgentMcpLogLevel =
  | "raw"
  | "debug"
  | "info"
  | "notice"
  | "warning"
  | "error"
  | "critical"
  | "alert"
  | "emergency";

export interface AgentMcpServer {
  id: string;
  name: string;
  transport: string;
  status: AgentMcpStatus;
  error?: string;
  authUrl?: string;
  pid?: number;
  connectedAt?: string;
  updatedAt?: string;
  toolCount: number;
}

export interface AgentMcpLogEntry {
  serverId: string;
  source: "notification" | "stderr" | "transport";
  level: AgentMcpLogLevel;
  logger?: string;
  line: string;
  ts: string;
}

export interface RefreshMcpServersRequest {
  workspaceId: string;
  sessionId: string;
}

export interface RestartMcpServerRequest {
  workspaceId: string;
  sessionId: string;
  serverId: string;
}

export interface GetMcpRuntimeServersRequest {
  workspaceId: string;
  sessionId: string;
}

export interface GetMcpServerLogsRequest {
  workspaceId: string;
  sessionId: string;
  serverId: string;
}

export interface McpRuntimeRequestResult {
  /** True when the command was queued for the live CLI process. */
  success: boolean;
  /** Populated when the live CLI process is not running. */
  error?: string;
}

export interface ImportMcpServersResult {
  success: boolean;
  error?: string;
  imported?: number;
  skipped?: string[];
  /** Present when the source contained a single bare server entry (no wrapper key). Frontend should open the add-form pre-filled. */
  singleEntry?: McpServerEntry;
}

export interface AddWorkspaceResult {
  success: boolean;
  error?: string;
  workspaceId?: string;
}

export interface SwitchWorkspaceResult {
  success: boolean;
  error?: string;
}

export interface InitGitResult {
  success: boolean;
  error?: string;
}

interface GitBranchSummary {
  name: string;
  isCurrent: boolean;
}

export interface GetGitBranchesResult {
  success: boolean;
  branches: GitBranchSummary[];
  currentBranch: string | null;
  error?: string;
}

/** Explicit repository context for conversation-scoped Git operations. */
export interface WorkspaceGitContext {
  workspaceId: string;
  sessionId?: string;
}

export interface SwitchGitBranchResult {
  success: boolean;
  currentBranch: string | null;
  error?: string;
}

export interface GetGitCurrentBranchResult {
  success: boolean;
  currentBranch: string | null;
  error?: string;
}

// The PR indicator and the CI / diff / approval breakdown its tooltip renders.
export type PrReviewState =
  | "approved"
  | "pending"
  | "changes_requested"
  | "draft"
  | "merged"
  | "closed";

export type PrCiStatus = "success" | "failure" | "pending";

export interface PrCheck {
  name: string;
  status: PrCiStatus;
  url: string | null;
}

export interface PrInfo {
  number: number;
  url: string;
  title: string;
  reviewState: PrReviewState;
  additions: number;
  deletions: number;
  ciStatus: PrCiStatus | null;
  checks: PrCheck[];
  approvedCount: number;
  changesRequestedCount: number;
  reviewRequestedCount: number;
}

export interface CreateGitBranchResult {
  success: boolean;
  currentBranch: string | null;
  error?: string;
}

export interface WorkspaceMetadataRequest {
  workspace?: string;
}

export interface BrowserProfileInfo {
  id: string;
  browserName: string;
  browserKey: string;
  profileName: string;
  profileDir: string;
  profileDataPath: string;
  avatarIcon?: string;
}

export interface BrowserRuntimeLease {
  conversationKey: ConversationKey;
  resourceId: string;
  generation: number;
}

export interface BrowserRuntimeBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserRuntimeState {
  lease: BrowserRuntimeLease;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  focused: boolean;
  crashed: boolean;
  error?: string;
  devToolsOpen: boolean;
  zoomFactor: number;
}

export interface BrowserRuntimeCapture {
  dataUrl: string;
}

export interface MaterializeBrowserRuntimeRequest {
  conversationKey: ConversationKey;
  resourceId: string;
  /** An imported browser profile id. Main derives its private partition name. */
  profileId?: string;
  url?: string;
}

export interface PresentBrowserRuntimeRequest {
  lease: BrowserRuntimeLease;
  /** Identifies the renderer surface that currently owns native presentation. */
  presentationId: string;
  bounds: BrowserRuntimeBounds;
  url?: string;
}

export interface HideBrowserRuntimeRequest {
  lease: BrowserRuntimeLease;
  presentationId: string;
}

export type BrowserRuntimeNavigation =
  | { action: "url"; url: string }
  | {
      action:
        | "back"
        | "forward"
        | "reload"
        | "hard-reload"
        | "stop"
        | "focus"
        | "open-devtools"
        | "zoom-in"
        | "zoom-out"
        | "zoom-reset"
        | "clear-site-data";
    };

export interface NavigateBrowserRuntimeRequest {
  lease: BrowserRuntimeLease;
  navigation: BrowserRuntimeNavigation;
}

export interface PromoteBrowserRuntimeScopeRequest {
  draftConversationKey: ConversationKey;
  sessionConversationKey: ConversationKey;
}

export interface ImportBrowserProfileResult {
  success: boolean;
  partition: string;
  cookiesImported?: number;
  error?: string;
}

// Usage. Mirrors the shapes `@abacus-ai/agent/usage` produces; the renderer
// only imports from #shared. Sourced from local session logs, nothing leaves
// the machine.

/** One window's worth of totals: a day, a model, or the whole span. */
export interface UsageTotals {
  /** Assistant turns, including the ones that failed. */
  requests: number;
  /** Turns that ended in a provider error. */
  errors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Dollars actually billed; free and unpriced rows contribute nothing. */
  cost: number;
}

/** `unknown`: tokens moved at no recorded price; "$0" would misreport as free. */
export type UsageBilling = "billed" | "free" | "unknown";

export interface ModelUsageStats extends UsageTotals {
  /** Canonical `provider/model-id`. */
  id: string;
  provider: string;
  modelId: string;
  /** Member of OpenLLM's pool, judged by name. */
  pool: boolean;
  billing: UsageBilling;
  today: UsageTotals;
  /** Epoch ms of the most recent turn. */
  lastUsed: number;
}

export interface UsageDay {
  /** Local calendar date, `YYYY-MM-DD`. */
  date: string;
  requests: number;
  errors: number;
  tokens: number;
  cost: number;
}

/** The one number the local logs cannot carry. */
export interface OpenRouterKeyStatus {
  /** Dollars of credit spent on this key, lifetime. */
  usage: number;
  /** Null for none. */
  limit: number | null;
  isFreeTier: boolean;
}

/** From GET /v1/account. */
export interface AbacusAccountInfo {
  /** Stable identity, preferred over mutable email. */
  user_id: string | null;
  /** One user in two organizations has two profiles. */
  organization_id: string | null;
  name: string | null;
  email: string | null;
  /** Fetched by the main process and safe for the renderer. */
  picture: string | null;
  organization: string | null;
  org_user_count: number | null;
  /** Display plan: "Free", "Basic", "Pro", "Max", "Enterprise", … */
  plan: string | null;
  subscription_tier: string | null;
  credits_used: number | null;
  credits_granted: number | null;
  /** The plan's monthly credits, without what was bought on top; absent on a free plan and from older servers. */
  plan_credits?: number;
  /** When a paid plan's monthly credits renew (ISO time); absent on a free plan and from older servers. */
  credits_reset_at?: string;
  /** When a free plan's one-time credits expire (ISO time); absent when they do not, and from older servers. */
  free_tier_expires_at?: string;
  /** The account was created on the website, before the app was installed. */
  web_signup?: boolean;
  /** The account signs in with Google: the app opens Google's consent after sign-in. */
  google_sign_in?: boolean;
  /**
   * The free credits are on hold until the account verifies a phone; the
   * counters still read as the grant. Absent from older servers: never held.
   */
  free_credits_held?: boolean;
  /** Where the user mostly works, from the platform's nightly read of their turns. */
  focus?: AbacusAccountFocus | null;
  /**
   * Onboarding ends on the plan offer beside "Start free": the platform offers
   * it to this new free account. Absent from older servers: never.
   */
  onboarding_offer?: boolean;
  /** Share on the files card: the platform takes public links. Absent from older servers: never. */
  share_artifact?: boolean;
  /**
   * The feature whose intro to show this user now ("install_app"), until it
   * was shown once; null when none. Absent from older servers: none.
   */
  feature_intro?: string | null;
  /** The daily streak of a new free account; absent or null when the platform offers none today. */
  streak?: AbacusStreak | null;
  /**
   * What the person typed on the website before signing up, until the app
   * takes it (contract website-prompt.ts). Absent when there is none, and
   * from older servers.
   */
  website_prompt?: string;
  /**
   * The platform's coin-toss arms the app enforces on its own side, by toss
   * name (`basic_turn_guard`: a per-turn credit budget and the usual context
   * ceiling in the treatment arm). Absent from older servers: none.
   */
  experiments?: Record<string, ExperimentArm>;
}

/** Which side of a platform coin toss this account is on. */
export type ExperimentArm = "treatment" | "control";

/** One day of the streak's week, as the platform reads it in the user's time zone. */
export type AbacusStreakDay = "done" | "missed" | "today" | "later";

/** The daily streak: extra credits each day, and a bonus for a full week of days. */
export interface AbacusStreak {
  /** 1..7: which day of the week this is. */
  day: number;
  /** Days in a row the user sent a message, today included once it counts. */
  streak: number;
  best: number;
  /** Today already counts. */
  today_done: boolean;
  week: AbacusStreakDay[];
  daily_credits: number;
  /** What is left of today's extra credits; they are used before the others. */
  today_credits_left: number;
  bonus_credits: number;
  /** pending: still possible; added: in the balance; missed: a day was missed. */
  bonus_state: "pending" | "added" | "missed";
  /** Days until the bonus while pending, else null. */
  bonus_in_days: number | null;
  /** When today's extra credits end, ISO. */
  day_ends_at: string;
}

/**
 * Why the platform's payment gate refuses a signed-in account: the 402's
 * `reason`. `unconfirmed` is a payment made and held (a failed charge, a
 * hold); `not_subscribed` is an account that never paid, with a plan to choose.
 */
export const ABACUS_PAYMENT_REASONS = [
  "unconfirmed",
  "not_subscribed",
  "trial_ended",
  "lapsed",
] as const;
export type AbacusPaymentReason = (typeof ABACUS_PAYMENT_REASONS)[number];

/** A signed-in account the platform will not serve until it pays; null reason from a server that sends none or one this build does not know. */
export interface AbacusPaymentRequired {
  reason: AbacusPaymentReason | null;
}

export const ABACUS_ACCOUNT_FOCI = [
  "sessions",
  "bots",
  "mixed",
  "new",
] as const;
export type AbacusAccountFocus = (typeof ABACUS_ACCOUNT_FOCI)[number];

/** The invite-friends loop as the platform reports it for this account. */
export interface ReferralSummary {
  /** The link a friend follows to install the app; signing in from it credits this user. */
  inviteLink: string;
  /** People invited so far, every channel, distinct per recipient. */
  invitesSent: number;
  /** Invites that unlock the one-time credit grant. */
  milestoneInvites: number;
  /** Credits the grant is worth. */
  milestoneCredits: number;
  milestoneGranted: boolean;
  /** Invited friends who joined, and what each one earned. */
  friendsJoined: number;
  creditsPerFriend: number;
  /** Whether invites can go out from the user's own Gmail. */
  gmailConnected: boolean;
}

export interface ReferralGmailContact {
  email: string;
  name: string | null;
}

export interface ReferralWhatsappContact {
  /** What a send addresses; on WhatsApp the contact's name. */
  chatId: string;
  name: string;
}

export interface ReferralInviteOutcome {
  ok: boolean;
  /** Recipients this call invited. */
  sent: number;
  /** Recipients skipped: already on the platform, or invited before. */
  skipped: number;
  /** Recipients the send failed for. */
  failed: number;
  /** The running total after this call, or null when the platform did not say. */
  invitesSent: number | null;
  /** Credits granted by this call when it crossed the milestone. */
  milestoneCreditsGranted: number;
  /** Safe to show; never platform text. */
  error:
    | "not-signed-in"
    | "gmail-not-connected"
    | "whatsapp-not-connected"
    | "unavailable"
    | null;
}

export interface UsageSnapshot {
  generatedAt: number;
  /** The window the totals cover, today inclusive. */
  days: number;
  totals: UsageTotals;
  today: UsageTotals;
  /** Largest spender first. */
  models: ModelUsageStats[];
  /** Oldest first; days with no use are absent. */
  daily: UsageDay[];
  /** Some row moved tokens at an unknown price, so `totals.cost` is a floor. */
  unpriced: boolean;
  openrouter: OpenRouterKeyStatus | null;
}

/** Chosen vs. actually in effect, and why the others are not. */
export interface ExecBackendState {
  selected: BackendId;
  effective: BackendId;
  statuses: BackendStatus[];
}
