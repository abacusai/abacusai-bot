import type { ChannelCapabilities } from "@abacus-ai/agent/channel";
import type { MessagingPlatformId } from "@abacus-ai/contract/messaging";
import type { PaidFeature } from "@abacus-ai/contract/toolsets";

import type { McpAgentToolsServer } from "../mcp-agent-tools-server";
import type { McpToolResult } from "../mcp-http-server";

/** The SDK's result type; see McpToolResult. */
export type ToolResult = McpToolResult;

/**
 * The server's handlers a definition may call. A `Pick` of the server rather
 * than a second interface, so a handler's signature is written once.
 */
export type ToolHost = Pick<
  McpAgentToolsServer,
  | "skillsList"
  | "skillView"
  | "skillManage"
  | "todo"
  | "cronjob"
  | "analyze"
  | "imageGenerate"
  | "textToSpeech"
  | "deckExportPdf"
  | "pdf"
  | "serve"
  | "presentDeliverable"
  | "artifact"
  | "installApp"
  | "listMyApps"
  | "pollVideoJob"
  | "submitVideoJob"
  | "xSearch"
  | "sendChatMessage"
  | "sendToWhatsApp"
  | "connectConnectorOutcome"
  | "disconnectConnectorOutcome"
  | "myActivity"
  | "askBot"
  | "giveTaskToBot"
  | "checkBotAnswers"
  | "cancelBotAsk"
  | "listChats"
  | "readChatMessages"
  | "autoReply"
  | "takeChatAppMessages"
  | "homeAssistant"
  | "paidFeature"
  | "botHelp"
  | "routineOfferClosed"
  | "planCardFor"
  | "githubFix"
  | "servers"
  | "handOffSession"
  | "ok"
  | "err"
>;

/**
 * One tool, fully described: what the model sees, which Capabilities toggle
 * governs it, who may see it, and what runs. Listing and dispatch are derived
 * from this and nothing else (see ./index.ts).
 */
/** What this app's host offers, beside the chat's own capabilities, when tools are listed. */
export interface HostCapabilities {
  /** Routines can be kept on the server (the hosted computer only). */
  hostedRoutines: boolean;
  /** Every routine is kept on the server: a "local" ask is made hosted. */
  hostedOnly: boolean;
  /** The server runs routines with full access: they name no reach. */
  routinesFullAccess: boolean;
  /** Paid-plan capabilities with none of their tools listed for this account. */
  withheldFeatures: readonly PaidFeature[];
  /** This install gets the next step after a result (next-step.ts). */
  nextStep: boolean;
  /** The app delivers local routine runs' answers (not on the hosted computer). */
  routineDelivery?: boolean;
  /** The user allowed fixes of what the GitHub watcher found from their chats. */
  githubFix?: boolean;
  /** The account is on the free plan: billing_plan takes its free-or-cheaper `ask`. */
  freePlan?: boolean;
  /** The server_* tools are listed (the desktop app, not the hosted computer). */
  servers?: boolean;
}

export interface ToolDefinition {
  name: string;
  /**
   * What the model reads. A function where the words depend on the chat
   * (a pane to open, a phone to send to), rendered for each caller's channel
   * when the tools are listed.
   */
  description:
    | string
    | ((channel: ChannelCapabilities, host: HostCapabilities) => string);
  inputSchema:
    | Record<string, unknown>
    | ((
        channel: ChannelCapabilities,
        host: HostCapabilities
      ) => Record<string, unknown>);
  /**
   * The Capabilities toggles that turn it on; any one on is enough, which
   * keeps `bfl_flux3_get_result` reachable beside every submitter that polls
   * it. `"always"` ignores the toggles: those are how the agent shows what
   * `write` or `bash` produced, and gating them left deliverables the user
   * found by path.
   */
  toolsets: readonly string[] | "always";
  /**
   * A bot gets it whatever the toggles say. `cronjob` defaults off for
   * sessions because unattended runs are reach nobody signed up for; a bot's
   * routines are asked for in its chat and listed under Routines.
   */
  botAlways?: boolean;
  /**
   * Only a bot may call it. Enforced by leaving it out of a session's tool
   * list rather than only refusing the call, so a session's model never sees
   * a tool it cannot use.
   */
  botsOnly?: boolean;
  /**
   * Also a plain session's when this holds, past `botsOnly`, `appBotChatOnly`
   * and the Capabilities toggles: never a run nobody is watching.
   */
  sessionsWhen?: (host: HostCapabilities) => boolean;
  /**
   * Only a plain chat in the app with someone watching: never a bot's chat,
   * a chat app's, a routine's run or editor. Left out of their tool lists.
   */
  appChatOnly?: boolean;
  /**
   * Only a bot's own chat in the app, where a card can be clicked: never a
   * bot that lives in a chat app, a sender's chat or a routine's run.
   */
  appBotChatOnly?: boolean;
  /**
   * Never shown to the model: the cross-platform originals the per-platform
   * tools delegate to. Callable still, but one platform's contacts and
   * messages must never appear beside another's in one result.
   */
  hidden?: boolean;
  /** Listed only while this platform's connector runs. */
  platform?: MessagingPlatformId;
  /** Listed only while the user's WhatsApp is linked to AbacusAI Bot's own number (the hosted computer). */
  botNumber?: boolean;
  /**
   * Whether the third-party credential it needs is set. Consulted only when
   * listing, so a toolset can be on by default and cost no prompt budget
   * until it works. `tools/call` does not check: a model holding an older
   * list should get the setup hint, not "unknown tool".
   */
  ready?: () => boolean;
  /** Listed only when this holds for what the host offers the caller. */
  offered?: (host: HostCapabilities) => boolean;
  /** Listed only to a chat whose channel this holds for (the app's own pane). */
  offeredTo?: (channel: ChannelCapabilities) => boolean;
  run: (
    host: ToolHost,
    args: Record<string, unknown>,
    callerSession?: string,
    /** Aborts when the caller stops waiting (Stop, or the call is cancelled). */
    signal?: AbortSignal
  ) => ToolResult | Promise<ToolResult>;
}
