/**
 * The thread state `ai.hydrate` returns beside the transcript (spec 02
 * §14.1, §14.7), and the durable run outcome main persists per terminal.
 * Types only. The agent's wire types come from `@abacus-ai/agent`'s root,
 * which exports them type-only (agent spec §6.3).
 */
import type {
  AgentErrorPayload,
  AgentState,
  PermissionDescriptor,
} from "@abacus-ai/agent";

import type {
  AgentStatus,
  BackgroundTask,
  QueueEntry,
  SkillMetadata,
} from "../agent-types";

export type { AgentErrorPayload, AgentState, PermissionDescriptor };

/** `@ag-ui/core`'s `TokenUsage` as the agent fills it (agent spec §3.3.8). */
export interface RunTokenUsage {
  model?: string;
  inputTokens?: number;
  cachedInputTokens?: number;
  cacheWriteInputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

/** One run's outcome, persisted independently of its messages (spec 02 §14.7). */
export interface RunOutcomeRecord {
  runId: string;
  kind: "success" | "cancelled" | "error";
  /** Epoch ms. */
  startedAt: number;
  endedAt: number;
  /** The run's parent tool calls (children count inside their card). */
  steps: number;
  usage?: RunTokenUsage;
  /** The run answered on the free models chosen at the credit wall. */
  freeLane?: { provider: string | null };
  /** The Abacus credits the run's requests billed; absent when none went to Abacus or a charge is unknown. */
  credits?: number;
  /** A request cut short (a Stop, a failed stream) billed an amount never reported: `credits` is a floor. */
  creditsPartial?: true;
  /** Tokens the run's last request sent: how long the chat was by then. */
  contextTokens?: number;
  /** Where the chat is summarised (the agent's cap) at that run's end: the ring's 100%. */
  contextCap?: number;
  /** The model that cap is for (`provider/id`, as the agent's state names it). */
  contextModel?: string;
  /** Time the run spent waiting for the user's internet; absent when none. */
  networkWaitMs?: number;
  /** Time it waited while the internet worked and AbacusAI did not answer. */
  abacusWaitMs?: number;
  /**
   * The agent judged the user's message that opened the run: true when it
   * says the last change did not work. Absent when not judged.
   */
  complained?: boolean;
  error?: AgentErrorPayload & { code?: string };
  /** The last transcript message at the terminal; null for an empty thread. */
  afterMessageId: string | null;
}

/**
 * Whether a finished run answered on the free lane, read off its terminal's
 * `metadata.abacus.turnUsage` (the agent's TurnUsage), for every place that
 * folds terminals into outcomes.
 */
export const freeLaneOf = (
  metadata: unknown
): RunOutcomeRecord["freeLane"] | undefined => {
  const usage = (
    metadata as
      | { abacus?: { turnUsage?: { lane?: unknown; provider?: unknown } } }
      | null
      | undefined
  )?.abacus?.turnUsage;
  if (usage?.lane !== "free") return undefined;
  return {
    provider: typeof usage.provider === "string" ? usage.provider : null,
  };
};

/**
 * The Abacus credits a finished run billed, read off its terminal's
 * `metadata.abacus.turnUsage.credits`; undefined when it has no known sum.
 */
export const creditsOf = (metadata: unknown): number | undefined => {
  const credits = (
    metadata as
      | { abacus?: { turnUsage?: { credits?: unknown } } }
      | null
      | undefined
  )?.abacus?.turnUsage?.credits;
  return typeof credits === "number" && Number.isFinite(credits) && credits >= 0
    ? credits
    : undefined;
};

/** Whether that sum is a floor (`turnUsage.creditsPartial`): a request of the run was cut short. */
export const creditsPartialOf = (metadata: unknown): boolean =>
  (
    metadata as
      | { abacus?: { turnUsage?: { creditsPartial?: unknown } } }
      | null
      | undefined
  )?.abacus?.turnUsage?.creditsPartial === true;

/**
 * The agent's verdict on the run's opening message, read off its terminal's
 * `metadata.abacus.complained`; undefined when it did not judge one.
 */
export const complainedOf = (metadata: unknown): boolean | undefined => {
  const complained = (
    metadata as { abacus?: { complained?: unknown } } | null | undefined
  )?.abacus?.complained;
  return typeof complained === "boolean" ? complained : undefined;
};

/**
 * How long a finished run waited, read off its terminal's
 * `metadata.abacus.turnUsage`: for the user's internet (`networkWaitMs`) and
 * for AbacusAI while the internet worked (`abacusWaitMs`); absent when none.
 */
export const networkWaitOf = (
  metadata: unknown
): Pick<RunOutcomeRecord, "networkWaitMs" | "abacusWaitMs"> => {
  const usage = (
    metadata as
      | {
          abacus?: {
            turnUsage?: { networkWaitMs?: unknown; abacusWaitMs?: unknown };
          };
        }
      | null
      | undefined
  )?.abacus?.turnUsage;
  const ms = (value: unknown): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value > 0
      ? value
      : undefined;
  const networkWaitMs = ms(usage?.networkWaitMs);
  const abacusWaitMs = ms(usage?.abacusWaitMs);
  return {
    ...(networkWaitMs != null ? { networkWaitMs } : {}),
    ...(abacusWaitMs != null ? { abacusWaitMs } : {}),
  };
};

/** The run in flight at the checkpoint. */
export interface AiActiveRun {
  runId: string;
  /** The relay seq of its `RUN_STARTED`: replay is `[startSeq, …]`. */
  startSeq: number;
  /** Epoch ms. */
  startedAt: number;
  serverInitiated: boolean;
}

/**
 * A live `agent.notification`, a non-terminal `agent.error`, or main's own
 * `abacus.notice` about the thread (a history too large to read: `value`
 * `{ kind: "too-large", size, limit, path, notificationKey: "abacus.history" }`;
 * a thread file a newer build wrote: `{ kind: "foreign", notificationKey }`;
 * a save the full disk refused: `{ kind: "unsaved", notificationKey:
 * "abacus.unsaved" }`). A keyed notice with `cleared: true` takes its key's
 * notice back.
 */
export interface AiNotice {
  /** The relay seq it arrived at. */
  seq: number;
  name: "agent.notification" | "agent.error" | "abacus.notice";
  value: Record<string, unknown> & {
    /** Absolute file path for the history notice's Show in folder action. */
    path?: string;
  };
}

export interface AiThreadSnapshot {
  /** The relay seq `N` of the checkpoint; session slices skip `seq ≤ N`. */
  cursor: number;
  /** The relay's lifetime; an event id from another epoch means resync. */
  epoch: string;
  /** The live agent process, from `wire.hello` / `session.ready`. */
  incarnation: string | null;
  activeRun: AiActiveRun | null;
  /** Latest `permission.pending`, live incarnation only. */
  permissions: PermissionDescriptor[];
  /** Latest `queue.updated`, hidden entries left out. */
  queue: QueueEntry[];
  agent: AgentState | null;
  skills: SkillMetadata[];
  /**
   * Latest `project_rules.loaded`: the AGENTS.md / CLAUDE.md files the agent
   * reads for this chat's folder. Absent from a main older than its renderer.
   */
  projectRules?: string[];
  /** Latest `background.tasks`: what still runs past its turn. */
  backgroundTasks: BackgroundTask[];
  activity: { status: AgentStatus; runningTools: number };
  notices: AiNotice[];
  /** For the returned message window (`page` applies to both). */
  runOutcomes: RunOutcomeRecord[];
}

/**
 * How long the chat was at a finished run's last request: everything that
 * request sent (fresh input, cache reads, cache writes), read off its
 * terminal's `metadata.abacus.turnUsage`. Undefined when unknown or zero.
 */
export const contextTokensOf = (metadata: unknown): number | undefined => {
  const usage = (
    metadata as
      | {
          abacus?: {
            turnUsage?: {
              input?: unknown;
              cacheRead?: unknown;
              cacheWrite?: unknown;
            };
          };
        }
      | null
      | undefined
  )?.abacus?.turnUsage;
  if (usage == null) return undefined;
  // The agent's own figure (after any summary at the turn's end) comes first.
  const figure = (usage as { contextTokens?: unknown }).contextTokens;
  if (typeof figure === "number" && Number.isFinite(figure) && figure > 0)
    return figure;
  const parts = [usage.input, usage.cacheRead, usage.cacheWrite].map((part) =>
    typeof part === "number" && Number.isFinite(part) && part > 0 ? part : 0
  );
  const total = parts.reduce((sum, part) => sum + part, 0);
  return total > 0 ? total : undefined;
};

/** The model the run's cap is for (`turnUsage.contextModel`); undefined when unknown. */
export const contextModelOf = (metadata: unknown): string | undefined => {
  const model = (
    metadata as { abacus?: { turnUsage?: { contextModel?: unknown } } } | null
  )?.abacus?.turnUsage?.contextModel;
  return typeof model === "string" && model !== "" ? model : undefined;
};

/** The agent's cap at a finished run's end (`turnUsage.contextCap`); undefined when unknown. */
export const contextCapOf = (metadata: unknown): number | undefined => {
  const cap = (
    metadata as { abacus?: { turnUsage?: { contextCap?: unknown } } } | null
  )?.abacus?.turnUsage?.contextCap;
  return typeof cap === "number" && Number.isFinite(cap) && cap > 0
    ? cap
    : undefined;
};
