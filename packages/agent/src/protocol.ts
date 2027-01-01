// The desktop <-> agent wire protocol, kept byte-identical to
// `apps/desktop/src/shared/agent-types.ts` in the app. The agent speaks NDJSON
// on stdio: `DesktopCommand` in on stdin, `DesktopEvent` out on stdout, one
// JSON object per line.

// ============================================================================
// Agent types (from packages/agent/src/agent/types.ts)
// ============================================================================

/** Display-only tags. The prompt sent to the model remains verbatim. */
export interface UserTextTags {
  replyTo?: { messageId: string; role: "user" | "assistant"; excerpt: string };
  /** UTF-16 boundary of the user's own text in a reply. */
  visibleFrom?: number;
  routineFire?: true;
  systemReminder?: true;
  attachments?: Array<{ path: string; name: string; mimeType?: string }>;
  operator?: {
    kind:
      | "kickstart"
      | "mission-updated"
      | "auto-reply-intro"
      | "auto-reply-reminder"
      | "environment-notice"
      | "routine-editor"
      | "user-reaction"
      | "test-repair"
      | "test-repair-limit"
      | "tests-left-alone"
      | "bot-exchange"
      | "bot-task"
      | "handoff";
    /** UTF-16 offset of the human text; absent means the whole turn is hidden. */
    visibleFrom?: number;
    /** For "bot-exchange": what passed between this bot and another. */
    exchange?: BotExchangeTag;
    /** For "bot-task": a task another bot passed on, drawn as a card. */
    task?: BotTaskTag;
    /** For "handoff": the chat that handed this task off, and the brief it wrote. */
    handoff?: HandOffTag;
  };
}

/**
 * A task another of the user's chats handed off to this one (a "handoff"
 * prompt): written by that chat's agent, never the user's own words. The chat
 * draws it as "Handed off from" its source, with the brief underneath.
 */
export interface HandOffTag {
  fromSessionId: string;
  brief: string;
}

/**
 * A task the user gave another bot, passed on to this one (a "bot-task"
 * prompt): the chat draws it as a card in place of the prompt's words.
 */
export interface BotTaskTag {
  askId: string;
  /** The bot that passed it on; for work from a channel, the channel. */
  passerId: string;
  passer: string;
  /**
   * Work taken on in a channel: its id (`passerId` is the same, `passer`
   * the channel's title, `askId` its card's message id).
   */
  channelId?: string;
  /** The task as that bot wrote it. */
  task: string;
  /** The user's own words, verbatim. */
  userWords: string;
}

/**
 * What passed between this bot and another (a "bot-exchange" note): the
 * chat draws it as a row instead of hiding the note.
 */
export interface BotExchangeTag {
  askId: string;
  /** The other bot. */
  botId: string;
  bot: string;
  kind: "ask" | "task";
  /** What was asked or passed on, in a line. */
  request: string;
  outcome: "answered" | "failed" | "follow-up";
  /** Where the exchange lives: the pair chat for an ask; absent for a task (the other bot's own chat). */
  chatSessionId?: string;
  /** For a follow-up: what the user wrote to the other bot. */
  userWords?: string;
}

export enum AgentMode {
  Normal = "DEFAULT",
  AcceptEdits = "ACCEPTEDITS",
  PlanMode = "PLAN",
  /** Bypass with the kernel sandbox: no approval prompts, commands confined. */
  Auto = "AUTO",
  /** Bypass with nothing: no prompts and no sandbox. */
  Yolo = "YOLO",
  /**
   * A routine nobody is watching: never asks, and refuses every tool outside
   * a fixed allowlist. Set at spawn only, and never left.
   */
  Unattended = "UNATTENDED",
}

export enum AgentStatus {
  Idle = "idle",
  Submitted = "submitted",
  Streaming = "streaming",
  ExecutingTool = "executing-tool",
  WaitingForToolPermission = "waiting-for-tool-permission",
  LoadingConversation = "loading-conversation",
}

export interface ToolRequest {
  id: string;
  name: string;
  type: string;
  input: Record<string, unknown>;
  /**
   * The same object as `input`, under the key the renderer's permission prompt
   * reads. Both are always populated until every consumer agrees on one name.
   */
  args?: Record<string, unknown>;
}

export interface ToolResult {
  id?: string;
  content: string;
  old_content?: string;
  displayContent?: string;
  rejected?: boolean;
}

export interface NotificationAction {
  type: string;
  link?: string;
  /** `switch-model` with a target: the card offers this model by name. */
  model?: string;
  label?: string;
  /**
   * `own-key-unavailable` and `fix-key`: the provider id whose key failed;
   * `own-key-unavailable` also names the picked `model` by `label`.
   */
  provider?: string;
  /** `continue-free`: the free sources the turn would go on with, in order. */
  providers?: string[];
  /** `verify-phone` (its page is `link`): the free credits it unlocks, as the server names them. */
  credits?: string;
  /**
   * `own-key-unavailable`: a model Abacus does not serve failed: credit,
   * rate_limit, down, network, gone, no_reply or failed. A `switch-to-abacus`
   * beside it means Abacus credits are left.
   * `upgrade-abacus`: exhausted or expired (absent reads as exhausted).
   * `model-unavailable`: the picked `model` (named by `label`) cannot serve
   * the turn: retired, down (still failing after the retries) or plan (the
   * plan does not include it). Its card leads with `switch-to-abacus` when
   * credits are left, and with `upgrade-abacus` when they are used up.
   * `free-pool-out`: busy when the free models are only rate-limited.
   * `cut-off`: Google cut the reply off on the picked `model` (its
   * `provider`); where the Abacus credits stand: credits, out or signed-out.
   * `switch-to-abacus` (RouteLLM - Open, with Abacus credits left) and
   * `plan-offer` (the plan's whole offer, with them used up) take the place
   * of a bare `switch-model` on a turn off RouteLLM - Open.
   * `continue-free` (keep going on the free models at the credit wall),
   * `continue-same` (pick the cut reply up on the same model), `new-chat`,
   * `fix-key` and `retry` carry nothing else.
   * `background-job`: a job that finished with no turn running: finished,
   * failed or timed-out, with its command as `label`.
   */
  cause?: string;
  /** `cut-off`: part of the reply arrived before the cut and is kept. */
  streamed?: boolean;
  /** `own-key-unavailable`: the picked model is another provider's free one. */
  free?: boolean;
  /** `moved-to-abacus`: where the message ran instead, by name. */
  target?: string;
  /** `retry` on a full disk: the bytes left where the agent writes. */
  bytesFree?: number;
  /**
   * `spend-limit`: the limit a close-out names (`cause`: budget, calls
   * or time) and its size in credits, calls or minutes.
   * `credits-low`: the credits left as reserve began.
   */
  amount?: number;
  /** `switch-model` at the credit wall: the model runs on the user's own key. */
  ownKey?: boolean;
}

export interface StreamingNestedToolCall {
  id: string;
  name: string;
  input: Record<string, unknown>;
  status: "executing" | "success" | "error";
}

export type ConversationSegment =
  | {
      type: "text";
      id: string;
      source: "user" | "bot";
      content: string;
    }
  | {
      type: "thinking";
      id: string;
      content: string;
      title?: string;
      isSpinny: boolean;
    }
  | {
      type: "tool_call";
      id: string;
      toolUseRequest: ToolRequest;
      toolUseResult?: ToolResult;
      toolPhase: string;
      parsedResult?: unknown;
      toolDisplayData?: ToolDisplayData;
    }
  | {
      type: "notification";
      id: string;
      message: string;
      severity: "info" | "warning" | "error" | "success";
      actions?: NotificationAction[];
      /** See the loop event below: notices that overwrite one line. */
      notificationKey?: string;
    }
  | {
      type: "tool_group";
      id: string;
      tools: ConversationSegment[];
      category: string;
      summary: string;
    };

export interface ToolDisplayData {
  originalContent?: string;
  newContent?: string;
  finalContent?: string;
  streamingOutput?: string;
  isPlanFile?: boolean;
  isNewFile?: boolean;
  additions?: number;
  deletions?: number;
  toolCallCount?: number;
  nestedToolCalls?: StreamingNestedToolCall[];
  /** Authoritative line count for a file read, after offset/limit slicing. */
  lineCount?: number;
}

/** How a turn ended, as the agent that ran it saw it. */
export interface TurnOutcome {
  /**
   * A turn whose last call answered with no text and no tool call is
   * `failed` with the empty-reply cause (`empty`), like the error it reported.
   */
  kind: "reply" | "failed" | "stopped";
  /** For `failed`: the reported error's cause (turn-outcome.ts) or code. */
  cause?: string;
  /**
   * The agent judged the user's opening message: true when it says the last
   * change did not work. Absent when not judged (older agents too).
   */
  complained?: boolean;
}

export type AgentEvent =
  | { type: "status_changed"; status: AgentStatus }
  // `messageId` groups the deltas of one logical assistant message; a change
  // of id is a hard boundary, or glued messages read as one run-on paragraph.
  | { type: "text_delta"; content: string; messageId?: string }
  | { type: "thinking_delta"; content: string; title?: string }
  | { type: "thinking_complete" }
  | { type: "tool_call_start"; toolCallId: string; toolName: string }
  | { type: "tool_call_delta"; toolCallId: string; argumentsDelta: string }
  | {
      type: "tool_call_stop";
      toolCallId: string;
      toolName: string;
      arguments: string;
    }
  | { type: "tool_requested"; tool: ToolRequest }
  | { type: "tool_execution_start"; tool: ToolRequest }
  | { type: "tool_execution_complete"; tool: ToolRequest; result: ToolResult }
  | { type: "permission_needed"; tool: ToolRequest; permissionId: string }
  // Retire an approval prompt no one answered (expired, or abandoned on an
  // interrupt); otherwise the card outlives its call and clicks do nothing.
  | { type: "permission_cleared"; permissionId: string }
  | { type: "tool_display_data"; toolCallId: string; data: ToolDisplayData }
  | { type: "tool_output_update"; toolCallId: string; output: string }
  | { type: "tool_user_message"; toolCallId: string; message: string }
  | {
      type: "mode_changed";
      mode: AgentMode;
      /**
       * Who moved it. "startup" echoes what the spawn was told; "user" acks a
       * change the UI asked for; "approval" is the agent moving itself, the
       * one case a UI must follow. "bot" is any of those inside a bot
       * conversation, whose mode is pinned and must never read as a user
       * preference.
       */
      source: "startup" | "user" | "approval" | "bot";
    }
  | {
      /**
       * How long the chat was at a request's end, as the provider counted it
       * (fresh input, cache reads and writes): the ring's figure mid-reply.
       * `cap` is the summary point it is a share of, for `model`.
       */
      type: "context_used";
      tokens: number;
      cap?: number;
      model?: string;
      at: number;
    }
  | {
      type: "model_changed";
      model: string;
      /**
       * A failed model's message went on here by itself (moved-to-abacus):
       * this is the chat's model from now on, not a switch anyone asked for.
       */
      moved?: true;
    }
  // Whether this session's shell commands run under a kernel sandbox, sent
  // once at startup; `reason` says why not.
  | {
      type: "turn_complete";
      /**
       * How the user-visible turn ended. Only on the turn_complete that closes
       * a turn a send started, which comes after any error that turn reported
       * and right before its idle; absent from older agents.
       */
      outcome?: TurnOutcome;
      /**
       * What the provider charged for the turn's last request. Cached tokens
       * falling to zero mid-session is a prompt prefix that changed.
       */
      usage?: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        requests: number;
        model: string | null;
        /** Every request of the turn added up: what it billed. */
        total?: {
          input: number;
          output: number;
          cacheRead: number;
          cacheWrite: number;
        };
        /** The turn ran on the free models the user chose at the credit wall. */
        lane?: "free";
        /** The free lane's provider that answered. */
        provider?: string;
        /** The Abacus credits the turn's requests billed; null when one's charge is unknown. */
        credits?: number | null;
      };
    }
  // Brackets around a delegated sub-agent's work: text between them belongs to
  // the sub-agent's card, not the main thread. `kind` and `status` are optional
  // so a renderer that predates them keeps working; absent `status` means
  // 'completed'.
  | { type: "subtask_start"; id: string; description?: string; kind?: string }
  | {
      type: "subtask_end";
      id: string;
      status?: "completed" | "failed";
      /**
       * Why a finished run is not a plain success: it stopped for the user,
       * ran out of turns or time, or was refused for budget. The card shows
       * the word; the parent's tool result carries the detail.
       */
      outcome?: "needs-user" | "limit" | "budget";
    }
  | { type: "user_message_dequeued"; content: string; messageId?: string }
  /**
   * A message sent mid-turn reached the model as a user message at a step
   * boundary; the desktop shows it in the transcript at that point.
   */
  | {
      type: "user_message_steered";
      content: string;
      userText?: UserTextTags;
      messageId?: string;
    }
  /**
   * A reply ended on a promise of more work with no tool call, and the model
   * was told to do it (promised-work.ts). `model` is what it ran on.
   */
  | {
      type: "promised_work_recovery";
      model: string;
    }
  /**
   * The user-visible end of one turn whose `send` or steers carried an id,
   * after any error it reported: its final assistant message (empty when it wrote none), and
   * the ids of the messages it answers (the send's own and those steered in).
   */
  | {
      type: "turn_reply";
      messageIds: string[];
      text: string;
      failed: boolean;
      /** For `failed`: the reported error's cause (a FailureCause, turn-outcome.ts), when it named one. */
      cause?: string;
    }
  /**
   * An answer a turn finished before a steered message reopened it, for the
   * messages named: `turn_reply` says only what the turn wrote after it.
   */
  | {
      type: "turn_answer";
      messageIds: string[];
      text: string;
      /** The turn's own reply, sent before it closes: nothing more is owed unless the turn adds to it. */
      settled?: true;
    }
  | {
      type: "error";
      // The error payload is inconsistent across models: text may be at
      // `message`, only at `segmentData.message`, or absent. Read defensively.
      error: {
        message?: string;
        code?: string;
        name?: string;
        /** `message` is the app's own sentence for the user: shown as it is. */
        userFacing?: boolean;
        segmentData?: { message?: string; type?: string; [k: string]: unknown };
        /**
         * What the provider itself said, when `message` is the app's reading
         * of it. For the log, never the screen: a report of "the model
         * provider had a problem (400)" is undiagnosable without the sentence
         * the provider actually sent.
         */
        detail?: string;
        /** Why the turn did not finish: a FailureCause (turn-outcome.ts). */
        cause?: string;
        /**
         * `upgrade-abacus` renders the upgrade card instead of the error;
         * `own-key-unavailable` the Abacus offer for a user's own key.
         */
        actions?: NotificationAction[];
      };
    }
  | {
      type: "notification";
      message: string;
      severity: "info" | "warning" | "error" | "success";
      actions?: NotificationAction[];
      /**
       * A notification carrying a key overwrites the last one with the same
       * key instead of appending, so rate-limited model fallbacks read as one
       * line.
       */
      notificationKey?: string;
      [key: string]: unknown;
    }
  | {
      type: "conversation_loaded";
      conversationId: string;
      title?: string;
      segments: ConversationSegment[];
    }
  | { type: "segment_updated"; segment: ConversationSegment }
  | { type: "segments_cleared" }
  | {
      type: "retry";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      isNetworkError: boolean;
      /** The turn is paused until the network is back, not retrying a model. */
      waitingForConnection?: boolean;
    }
  | { type: "network_status"; online: boolean }
  /** What the user's turn has billed so far in Abacus credits, after each request that billed. */
  | { type: "turn_credits"; credits: number }
  | {
      type: "credits";
      creditsUsed: number;
      counter?: number;
      messageId?: string;
    };

// ============================================================================
// Permission types (from packages/agent/src/providers/types.ts)
// ============================================================================

export type PermissionDecision =
  | "accept"
  | "reject"
  | "background"
  | "allowAlways"
  | "allowYolo"
  | { type: "accept_with_message"; message: string }
  | { type: "reject_with_message"; message: string }
  | { type: "question_answers"; answers: Record<string, string> }
  | { type: "allow_always_with_rule"; rule: string }
  | { type: "allow_always_with_rules"; rules: string[] };

/** A shell action that needs the user's yes in every mode; lifted per chat by rule. */
export type GuardRule =
  | "privileged"
  | "systemDelete"
  | "disk"
  | "power"
  | "forcePush"
  | "killAll"
  | "install";

interface PermissionRequestBase {
  tool: ToolRequest;
  displayName: string;
}

export type PermissionRequest =
  | (PermissionRequestBase & {
      type: "edit_file";
      filePath: string;
      originalContent: string;
      newContent: string;
      diffContent?: string;
      diffShownInEditor?: boolean;
    })
  | (PermissionRequestBase & {
      type: "write_file";
      filePath: string;
      originalContent: string;
      content: string;
      isNewFile: boolean;
      diffShownInEditor?: boolean;
    })
  | (PermissionRequestBase & {
      type: "delete";
      filePath: string;
    })
  | (PermissionRequestBase & {
      type: "run_terminal";
      command: string;
      cwd: string;
      background: boolean;
      unmatchedPatterns?: string[];
      /** Hidden credential stores the command names; approving unhides them. */
      credentialPaths?: string[];
      /** What the shell judge found that needs a yes even under Full access. */
      guard?: { rules: GuardRule[] };
    })
  | (PermissionRequestBase & {
      type: "browser_action";
      action: string;
      url?: string;
      description: string;
    })
  | (PermissionRequestBase & {
      // Egress: the model picks the whole URL and a query string can carry
      // anything the agent has read, so the card shows the URL in full.
      type: "fetch_url";
      url: string;
      origin: string;
    })
  | (PermissionRequestBase & {
      // A confined command reached for a host nobody listed; the connection
      // waits on the answer.
      type: "network_host";
      host: string;
      port: number;
    })
  | (PermissionRequestBase & {
      // The sandbox refused what a command tried; allowing runs it again.
      type: "sandbox_denied";
      command: string;
      denials: Array<
        | { kind: "read"; path: string }
        | { kind: "write"; path: string }
        | { kind: "host"; host: string; port: number }
      >;
      /** What the command's own text said it would do outside the workspace. */
      note?: string;
    })
  | (PermissionRequestBase & {
      type: "generic";
      toolName: string;
      inputSummary: string;
    })
  | (PermissionRequestBase & {
      // hand_off_session: another chat's agent starts on this brief.
      type: "hand_off";
      title: string;
      brief: string;
      /** In a git project the new chat gets a checkout of its own; else it shares this folder. */
      ownCheckout: boolean;
    })
  | (PermissionRequestBase & {
      type: "exit_plan_mode";
      planFilePath: string;
      planContent: string;
    })
  | (PermissionRequestBase & {
      type: "ask_user_question";
      questions: Array<{
        question: string;
        header: string;
        options: Array<{ label: string; description: string }>;
        multiSelect: boolean;
      }>;
    })
  | (PermissionRequestBase & {
      type: "read_outside_directory";
      filePath: string;
      resolvedPath: string;
      deducedDirectory: string;
    })
  | (PermissionRequestBase & {
      type: "write_outside_directory";
      filePath: string;
      resolvedPath: string;
      deducedDirectory: string;
      isNewFile: boolean;
    })
  | (PermissionRequestBase & {
      type: "edit_outside_directory";
      filePath: string;
      resolvedPath: string;
      deducedDirectory: string;
    })
  | (PermissionRequestBase & {
      type: "notebook_edit_outside_directory";
      filePath: string;
      resolvedPath: string;
      deducedDirectory: string;
    })
  | (PermissionRequestBase & {
      type: "notebook_edit";
      notebookPath: string;
      cellId?: string;
      editMode: "replace" | "insert" | "delete";
      cellType?: "code" | "markdown";
      originalContent: string;
      newContent: string;
    });

// ============================================================================
// Skill types
// ============================================================================

export interface SkillMetadata {
  id: string;
  name: string;
  description: string;
  location: string;
}

// ============================================================================
// NDJSON Protocol types (ndjson IPC host <-> desktop app)
// ============================================================================

/**
 * A message the user sent while a turn was running, and what it is waiting
 * for: `step` lands at pi's next step boundary, `permission` is parked until
 * the pending prompt is answered, `turn` runs as the next turn.
 */
export interface QueueEntry {
  id: string;
  message: string;
  hidden?: true;
  waitingFor: "step" | "permission" | "turn";
  userText?: UserTextTags;
  /** The sender's id, from `send`. */
  messageId?: string;
}

/** Commands sent from main process to ndjson IPC host (stdin) */
/** What `/compact`, `/context`, `/effort`, `/autocompact`, `/export` and `/tasks` ask of a running agent. */
export type SessionAction =
  | "compact"
  | "context"
  | "effort"
  | "autocompact"
  | "export"
  | "tasks"
  | "handoff";

/** Work still running past its turn, as the user sees it above the chat box. */
export interface BackgroundTask {
  /** `bg-n` for a job, `serve:<port>` for a served page; what `task.stop` takes. */
  id: string;
  kind: "job" | "serve";
  /** What it does, in the user's words; null when none was given. */
  label: string | null;
  /** The command, or a served page's address. */
  command: string;
  startedAt: number | null;
  /** When it last printed anything. */
  lastOutputAt: number | null;
  lastLine: string;
  /** 0 to 100 when its output says how far it has got. */
  progress: number | null;
  /** Set once a job has ended (the last few stay listed); absent while it runs. */
  outcome?: "finished" | "failed" | "stopped" | "timedOut";
  /** When it ended (epoch ms); with `outcome`. */
  endedAt?: number;
  /** A job that said where it listens (a local address or port): that address. */
  serves?: string | null;
}

/** One part of what a chat's next request carries (the ring's breakdown). */
export interface ContextPart {
  kind: "conversation" | "results" | "summary" | "memory" | "tools" | "app";
  tokens: number;
}

export type SessionActionResult =
  | {
      ok: true;
      /**
       * `context`: how full the chat is, as a share of the point where it is
       * summarised; null until the next reply measures it.
       */
      percent?: number | null;
      /** `context`: its size, that point, and what fills it. */
      tokens?: number;
      cap?: number;
      parts?: ContextPart[];
      /** `context`: whether Compact would cut anything. */
      canShorten?: boolean;
      /** `effort`: the level now in force. */
      level?: string;
      /** `export`: the file written. */
      path?: string;
      /** `tasks`: work still running past the turn. */
      live?: number;
      /** `handoff`: what a new chat needs to carry on from this one. */
      summary?: string;
    }
  | {
      ok: false;
      reason: "not-running" | "busy" | "invalid" | "too-small" | "failed";
    };

export type DesktopCommand =
  | {
      type: "message.react";
      messageId: string;
      emoji: string;
      selected: boolean;
      excerpt: string;
    }
  | {
      /** What the user wrote in a reply's thumbs box: their reply to it. */
      type: "message.feedback";
      messageId: string;
      rating: "up" | "down";
      excerpt: string;
      comment: string;
    }
  | {
      type: "send";
      message: string;
      conversationId?: string;
      activeSkills?: string[];
      userText?: UserTextTags;
      /** The sender's id for this message; every event about it carries it back. */
      messageId?: string;
    }
  | { type: "stop" }
  | { type: "set_mode"; mode: string }
  | { type: "set_model"; model: string }
  | {
      type: "permission_response";
      permissionId: string;
      decision: PermissionDecision;
    }
  | { type: "switch_conversation"; conversationId: string }
  | { type: "reset_conversation" }
  | { type: "list_skills" }
  | {
      type: "enqueue";
      userText?: UserTextTags;
      message: string;
      hidden: boolean;
    }
  | { type: "dequeue" }
  | { type: "get_queue" }
  | { type: "clear_queue" }
  | { type: "remove_from_queue"; index: number }
  | { type: "update_queue_item"; index: number; message: string }
  | { type: "mcp_list_servers" }
  /** Re-read stored API keys and provider catalogs without restarting. */
  | { type: "refresh_providers" }
  /** The desktop's connectivity owner changed its mind, or the machine woke. */
  | { type: "connectivity"; state: string; resumed?: boolean }
  /** The machine is going to sleep (`to` null) or woke from it; see connectivity.ts. */
  | { type: "power"; from: number; to: number | null }
  /** The Abacus balance as the desktop last read it; see credit-balance.ts. */
  | {
      type: "credit_balance";
      remaining: number;
      granted: number;
      at: number;
      planCredits?: number;
      paid?: boolean;
    }
  /** The account's credit wall as the desktop holds it; see credit-wall.ts. */
  | {
      type: "credit_wall";
      exhaustedAt: number | null;
      freeLaneChosenAt: number | null;
    }
  /** The account's Abacus AI plan as the desktop last read it; see account-plan.ts. */
  | {
      type: "account_plan";
      tier: "free" | "basic" | "paid" | "unknown";
      name: string | null;
      experiments?: Record<string, "treatment" | "control">;
    }
  /** The folders the user added to this chat; see workspace-folders.ts. */
  | { type: "workspace_folders"; folders: string[] }
  /**
   * Reconnect every MCP server. With `requestId`, the agent answers
   * `mcp_refreshed` (or `mcp_refresh_failed`) carrying it once done.
   */
  | { type: "mcp_refresh"; requestId?: string }
  | {
      type: "session_action";
      requestId: string;
      action: SessionAction;
      value?: string;
    }
  | { type: "mcp_restart_server"; serverId: string }
  | {
      type: "host_service_response";
      requestId: string;
      ok: boolean;
      result?: unknown;
      error?: string;
    }
  | { type: "mcp_get_server_logs"; serverId: string };

type CliMcpStatus =
  | "connecting"
  | "connected"
  | "error"
  | "auth-required"
  | "disconnected";

type CliMcpLogLevel =
  | "raw"
  | "debug"
  | "info"
  | "notice"
  | "warning"
  | "error"
  | "critical"
  | "alert"
  | "emergency";

export interface CliMcpServerSnapshot {
  id: string;
  name: string;
  transport: string;
  status: CliMcpStatus;
  error?: string;
  authUrl?: string;
  pid?: number;
  connectedAt?: string;
  updatedAt?: string;
  toolCount: number;
}

export interface CliMcpLogEntry {
  serverId: string;
  source: "notification" | "stderr" | "transport";
  level: CliMcpLogLevel;
  logger?: string;
  line: string;
  ts: string;
}

export interface CliMcpStatusEvent {
  serverId: string;
  status: CliMcpStatus;
  error?: string;
  authUrl?: string;
  pid?: number;
  ts: string;
}

/**
 * Services the desktop process performs on behalf of the agent process. A
 * closed list: each needs Electron or the desktop's account, not a general
 * escape hatch.
 * The `render_*` services own the markup, stylesheet and page geometry, so a
 * caller supplies content and choices and cannot produce a document, design or
 * deck that fails to lay out; the catalog services (`document_templates`,
 * `design_catalog`, `deck_templates`, `deck_slots`) describe what is available
 * without ever exposing the markup.
 */
export type HostService =
  | "render_document"
  | "document_templates"
  | "design_catalog"
  | "render_design"
  | "deck_templates"
  | "deck_slots"
  | "render_deck"
  /** The design system's guide, and its print (docs-system-task.ts). */
  | "docs_guide"
  | "render_docs"
  /** Re-read the Abacus account; answers with its credit snapshot or null. */
  | "credit_balance"
  /**
   * Set up the app's own Python environment if it is not there yet; with
   * `{ repair: true }`, make it again because it did not start.
   */
  | "python_env"
  /** Move one absolute path to the OS Recycle Bin / Trash. */
  | "trash_item";

/** Events sent from ndjson IPC host to main process (stdout) */
export type DesktopEvent =
  // `agentSessionId` and `agentSessionFile` identify the log pi writes for this
  // conversation; without them nothing on disk connects the desktop's session
  // to the turn-by-turn record.
  | {
      type: "ready";
      model: string;
      mode: string;
      agentSessionId?: string;
      agentSessionFile?: string;
    }
  | { type: "event"; event: AgentEvent }
  // Proof the agent is alive while a tool runs or the model writes: the
  // desktop times a turn out when nothing arrives, and a quiet build is
  // indistinguishable from a wedged agent. Out-of-band rather than an
  // AgentEvent because it is liveness for the host, not something the
  // transcript should show. `tool`: the newest call running; none is the model.
  | { type: "heartbeat"; runningTools: number; tool?: string }
  // How many things this process keeps running between turns (background
  // jobs, served pages), sent when that changes. They die with the process, so
  // the desktop never stops an idle agent that holds one. An older agent build
  // never sends it.
  | { type: "background_activity"; live: number }
  // The chat was just summarized to make room: by the user (/compact) or
  // automatically, and which group of model it runs on (model-group.ts).
  // Counted by the desktop; an older agent build never sends it, or no group.
  | {
      type: "context_summarized";
      by: "auto" | "user";
      group?: "router" | "opus_gpt" | "deepseek" | "other";
    }
  // A new message the user sent from the desktop chat (their own words, not
  // a retry), with the group of the model it goes to; and, for the same
  // message, that it complains about the result or asks what this app
  // spends. Each message on its own; counted by the desktop. An older agent
  // build never sends them.
  | {
      type: "credit_closing";
      outcome: "done" | "half" | "undone";
    }
  | {
      type: "turn_sent" | "user_complaint" | "credit_question";
      category?:
        | "site"
        | "document"
        | "research"
        | "coding"
        | "automation"
        | "data"
        | "writing"
        | "media"
        | "other";
      group: "router" | "opus_gpt" | "deepseek" | "other";
    }
  // A service only the desktop app can perform, requested by a tool in this
  // process and answered with `host_service_response` carrying the same
  // `requestId`: how a component reaches Chromium without living behind an MCP
  // hop. Same correlated request/reply pattern as `permission_needed`.
  | {
      type: "host_service_request";
      requestId: string;
      service: HostService;
      payload: unknown;
    }
  | {
      type: "permission_needed";
      permissionId: string;
      request: PermissionRequest;
    }
  | { type: "skills_loaded"; skills: SkillMetadata[] }
  // The project rules files (AGENTS.md / CLAUDE.md) pi read for this chat's
  // folder and its parents, in load order. Empty when none, or unattended.
  | { type: "project_rules_loaded"; files: string[] }
  | {
      type: "queue_updated";
      messages: QueueEntry[];
      dequeued?: string | null;
    }
  | { type: "mcp_servers"; servers: CliMcpServerSnapshot[] }
  | ({ type: "mcp_server_status" } & CliMcpStatusEvent)
  | ({ type: "mcp_server_log" } & CliMcpLogEntry)
  | { type: "mcp_server_logs"; serverId: string; entries: CliMcpLogEntry[] }
  /** A refresh finished: the servers are reconnected and the tools reconciled. */
  | { type: "mcp_refreshed"; requestId: string | null }
  | {
      type: "session_action_done";
      requestId: string;
      result: SessionActionResult;
    }
  | { type: "mcp_refresh_failed"; error: string; requestId?: string | null }
  | { type: "mcp_restart_failed"; serverId: string; error: string };

/** Where an `error` came from; only `turn` ends a run (spec §3.2). */
export type ErrorOrigin = "turn" | "command" | "startup" | "host";
