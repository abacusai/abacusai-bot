import type { ToolDisplayData } from "@abacus-ai/contract/agent-types";
import type {
  AgentStatus,
  BackgroundTask,
  QueueEntry,
  SkillMetadata,
} from "@abacus-ai/contract/agent-types";
import type { AiThreadSnapshot } from "@abacus-ai/contract/contract/ai-thread";
import type {
  AgentState,
  PermissionDescriptor,
  RunOutcomeRecord,
} from "@abacus-ai/contract/contract/ai-thread";
/**
 * The thread store (spec 02 §4.1): one TanStack Store per generation of a
 * thread, holding what the transcript's messages do not: permission
 * descriptors, the host queue, agent state, runs and their outcomes, live
 * tool output and display, activity and notices. Session-scoped slices
 * start from the hydrate snapshot; run-scoped ones are rebuilt from the
 * inclusive replay of the active run (§3.3).
 */
import { Store } from "@tanstack/react-store";

export type {
  AgentState,
  BackgroundTask,
  PermissionDescriptor,
  QueueEntry,
  RunOutcomeRecord,
  SkillMetadata,
  ToolDisplayData,
};

/** `(subagentRunId ?? "", toolCallId)`, agent spec §3.5.4. */
export type ToolKey = `${string}\u0000${string}`;

export const toolKey = (
  subagentRunId: string | null | undefined,
  toolCallId: string
): ToolKey => `${subagentRunId ?? ""}\u0000${toolCallId}`;

interface ActiveRun {
  runId: string;
  /** Epoch ms. */
  startedAt: number;
  serverInitiated: boolean;
}

interface RetryInfo {
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  isNetworkError: boolean;
  /** The turn is paused until the network is back. */
  waitingForConnection: boolean;
}

export interface Notice {
  /** `notificationKey`, or `seq:<n>` when the agent sent none. */
  key: string;
  seq: number;
  name: "agent.notification" | "agent.error" | "abacus.notice";
  value: Record<string, unknown>;
}

export type AnsweringState =
  | { state: "sending"; decision: string; since: number }
  | { state: "error"; message: ResponseProblem; since: number };

/** Why an answer did not land (§6.3), as an i18n key suffix. */
type ResponseProblem =
  | "notPending"
  | "incarnation"
  | "earlierTurn"
  | "invalid"
  | "noResponse";

export interface QueueCommandState {
  state: "pending" | "rejected" | "timeout";
  command: "update" | "remove";
  reason?: "incarnation" | "not_found";
  /** The text the row had when the command went out (for "effect visible"). */
  text?: string;
  since: number;
}

export interface ThreadStoreState {
  /** Session slices skip `seq ≤ sessionCursor` (§3.3). */
  sessionCursor: number;
  subagentTimes: Record<string, { start: number; end?: number }>;
  incarnation: string | null;
  agent: AgentState | null;
  permissions: {
    items: PermissionDescriptor[];
    answering: Record<string, AnsweringState>;
  };
  queue: QueueEntry[];
  queueCommands: Record<string, QueueCommandState>;
  runs: { active: ActiveRun | null; outcomes: RunOutcomeRecord[] };
  tools: {
    output: Record<ToolKey, string>;
    /** When each tool's output last changed, for "no output for 2 min". */
    outputAt: Record<ToolKey, number>;
    display: Record<ToolKey, ToolDisplayData>;
  };
  activity: {
    status: AgentStatus | null;
    runningTools: number;
    retry: RetryInfo | null;
    /**
     * The run's current wait for the network: since when, and its latest
     * retry. Kept across the retries in between, so its clock runs on.
     */
    networkWait?: { since: number; lastAt: number } | null;
    /** Abacus credits the active run has billed so far; null until its first billed request. */
    turnCredits?: number | null;
  };
  notices: Notice[];
  skills: SkillMetadata[];
  /** The project rules files (AGENTS.md / CLAUDE.md) the agent reads. */
  projectRules: string[];
  /** What still runs past its turn: background jobs and served pages. */
  backgroundTasks: BackgroundTask[];
  /** Messages whose first chunk arrived live (not hydrated, not replayed). */
  fresh: Record<string, true>;
}

export const emptyThreadState = (cursor = 0): ThreadStoreState => ({
  sessionCursor: cursor,
  subagentTimes: {},
  incarnation: null,
  agent: null,
  permissions: { items: [], answering: {} },
  queue: [],
  queueCommands: {},
  runs: { active: null, outcomes: [] },
  tools: { output: {}, outputAt: {}, display: {} },
  activity: { status: null, runningTools: 0, retry: null },
  notices: [],
  skills: [],
  projectRules: [],
  backgroundTasks: [],
  fresh: {},
});

const noticeKey = (notice: {
  seq: number;
  value: Record<string, unknown>;
}): string =>
  typeof notice.value.notificationKey === "string"
    ? notice.value.notificationKey
    : `seq:${notice.seq}`;

/** The session-scoped slices from `ai.hydrate`'s snapshot (§3.3 step 4). */
export const stateFromSnapshot = (
  snapshot: AiThreadSnapshot
): ThreadStoreState => {
  const notices = new Map<string, Notice>();
  for (const notice of snapshot.notices)
    notices.set(noticeKey(notice), { ...notice, key: noticeKey(notice) });
  return {
    ...emptyThreadState(snapshot.cursor),
    incarnation: snapshot.incarnation,
    agent: snapshot.agent,
    permissions: {
      items: snapshot.permissions.filter(
        (item) =>
          snapshot.incarnation == null ||
          item.metadata.abacus.lineage.incarnation === snapshot.incarnation
      ),
      answering: {},
    },
    queue: snapshot.queue.filter((entry) => entry.hidden !== true),
    runs: {
      active:
        snapshot.activeRun == null
          ? null
          : {
              runId: snapshot.activeRun.runId,
              startedAt: snapshot.activeRun.startedAt,
              serverInitiated: snapshot.activeRun.serverInitiated,
            },
      outcomes: [...snapshot.runOutcomes],
    },
    activity: {
      status: snapshot.activity.status,
      runningTools: snapshot.activity.runningTools,
      retry: null,
    },
    notices: [...notices.values()],
    skills: snapshot.skills,
    // Optional, as `backgroundTasks` below.
    projectRules: snapshot.projectRules ?? [],
    // Optional: a renderer bundle can update ahead of the main that serves it.
    backgroundTasks: snapshot.backgroundTasks ?? [],
  };
};

export const createThreadStore = (
  initial: ThreadStoreState
): Store<ThreadStoreState> => new Store(initial);

export { noticeKey };
