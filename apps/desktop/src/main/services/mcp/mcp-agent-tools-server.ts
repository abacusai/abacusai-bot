import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";

/**
 * The agent-tools MCP server: skills, task planning, the web, and
 * more. One server rather than one per toolset, since all are small and
 * in-process; each toolset toggles on its own, so `tools/list` filters by the
 * enabled set and a disabled toolset's tools are never advertised.
 */
import {
  APP_CHANNEL,
  type ChannelCapabilities,
  WHATSAPP_CHANNEL,
} from "@abacus-ai/agent/channel";
import { checkLocalUrl, isLoopbackUrl } from "@abacus-ai/agent/deliverable-url";
import { modelPath } from "@abacus-ai/agent/model-path";
import {
  checkDeliverableFile,
  deliverableProblemLines,
} from "@abacus-ai/agent/office-check";
import { isWithin, resolveSecretPaths } from "@abacus-ai/agent/secret-paths";
import {
  DOCUMENT_MAX_BYTES,
  MEDIA_MAX_BYTES,
  mediaLine,
  parseSendMedia,
  type ResolvedMedia,
  takesDocument,
} from "@abacus-ai/agent/send-media";
import { UNATTENDED_TOOLS } from "@abacus-ai/agent/tool-policy";
import {
  CONNECTORS,
  resolveConnector,
  type Connector,
} from "@abacus-ai/connectors/registry";
import { type BotHelpBot, botHelpRequest } from "@abacus-ai/contract/bot-help";
import {
  HOME_CHANNEL_NAMES,
  HOME_CHANNELS,
  type HomeChannel,
} from "@abacus-ai/contract/bots";
import { CHECK_IN_PROMPT } from "@abacus-ai/contract/bots/check-in";
import { capabilityNote } from "@abacus-ai/contract/capabilities";
import type {
  ConnectorStatus,
  ConnectorStatuses,
} from "@abacus-ai/contract/contracts";
import type { ConversationKey } from "@abacus-ai/contract/conversation-scope";
import {
  artifactPathLine,
  NOTHING_PRESENTED,
} from "@abacus-ai/contract/deliverables";
import type { FunnelStep } from "@abacus-ai/contract/funnel";
import {
  isMessagingPlatformId,
  type MessagingPlatformId,
  describePlatformForAgent,
  isOwnChatTarget,
  isSelfName,
  selfLaneOf,
  SELF_LANE_FOR_APP,
} from "@abacus-ai/contract/messaging";
import {
  isCostlyModel,
  type AbacusPlanTier,
  type ModelAvailability,
} from "@abacus-ai/contract/models";
import type {
  Routine,
  RoutineCreateInput,
  RoutineListItem,
  RoutineRunner,
} from "@abacus-ai/contract/routines";
import {
  findSameRoutine,
  type RoutineFacts,
} from "@abacus-ai/contract/routines/same-routine";
import {
  PAID_FEATURE_TOOL,
  PAID_FEATURES,
  PHONE_HANDOFF_FEATURES,
} from "@abacus-ai/contract/toolsets";

import { emitHostEvent } from "#main/rpc/emit";

import { abacusBotHome, WORKSPACE_DIR_NAME } from "../../paths";
import {
  createJob,
  describeJob,
  getJob,
  listJobs,
  removeJob,
  updateJob,
  type RoutineRunStart,
} from "../agent-tools/cron-store";
import { exportDeckPdf } from "../agent-tools/deck-pdf";
import {
  HostedRoutineRefusal,
  HostedRoutineUnconfirmed,
  isHostedRoutineId,
  type HostedRoutines,
} from "../agent-tools/hosted-routines";
import {
  haCallService,
  haGetState,
  haListEntities,
  haListServices,
  homeAssistantReady,
  homeAssistantSetupHint,
  xSearch,
  xSearchReady,
  xSearchSetupHint,
} from "../agent-tools/integrations";
import {
  generateImage,
  generateSpeech,
  pollVideo,
  submitVideo,
} from "../agent-tools/media-generation";
import { analyze } from "../agent-tools/model-analysis";
import { reprintPdf } from "../agent-tools/pdf-agent";
import { agentRunWarning } from "../agent-tools/routine-guards";
import { RoutineSendLedger } from "../agent-tools/routine-send-ledger";
import {
  readRoutineTiming,
  type RoutineTiming,
} from "../agent-tools/routine-timing";
import {
  previewDirectory,
  revivePreview,
  servePreview,
  stopPreview,
} from "../agent-tools/served-previews";
import {
  containedPath,
  htmlPagesIn,
  listServed,
  pinRoot,
  servedPin,
  stillPinned,
} from "../agent-tools/static-server";
import { renderTodos, readTodos, setTodos } from "../agent-tools/todo-store";
import type { AgentApp } from "../artifact-apps/artifact-apps";
import {
  askLogLine,
  askStartedText,
  taskStartedText,
  MAX_BOT_REQUEST_CHARS,
  requestGist,
  resolveBotByName,
  wrapBotAnswer,
} from "../bots/bot-ask";
import {
  type BotAskRecord,
  type BotAskService,
  isOpenAsk,
} from "../bots/bot-ask-service";
import {
  PAGE_CHECK_BUDGET_MS,
  type ServedPageCheck,
} from "../browser/page-errors";
import { hasCredential } from "../config/settings";
import type { BotNumberOutcome } from "../messaging/bot-number";
import { LinkDownError, MAX_ATTACHMENT_BYTES } from "../messaging/connector";
import {
  resolveSender,
  type SenderCandidate,
} from "../messaging/sender-resolution";
import {
  fetchBillingPlan,
  WHATSAPP_UPGRADE_SRC,
} from "../providers/abacus-upgrade";
import type {
  PreviewOutcome,
  PreviewTargets,
} from "../session/preview-targets";
import { locateHostFile } from "../workspace/host-path";
import type { SkillsService } from "../workspace/skills-service";
import { McpHttpServer, type McpToolListing } from "./mcp-http-server";
import { agentTool, AGENT_TOOL_NAMES, AGENT_TOOLS } from "./tools";
import {
  ArtifactError,
  createArtifact,
  editArtifact,
  restoreArtifact,
  type ArtifactSaved,
} from "./tools/artifact-files";
import { withUpgradeNudge } from "./tools/billing";
import { botHelpResult, modelProviders } from "./tools/bot-help";
import type {
  ConnectOutcome,
  DisconnectOutcome,
} from "./tools/connect-outcome";
import {
  alwaysOnNote,
  CHECK_IN_PROMPT_NOTE,
  existingRoutineNote,
  HOSTED_CREATE_UNCONFIRMED_NOTE,
  FREE_PHONE_ROUTINES,
  FREE_PHONE_ROUTINES_NEXT,
  FREE_PHONE_ROUTINES_NOTE,
} from "./tools/cronjob";
import {
  describeHostedRoutine,
  hostedCreatedNote,
  hostedRunStartedNote,
  hostedCreateInput,
  hostedRefusalNote,
  requestedInstruction,
  requestedReads,
  requestedRunner,
  requestedSources,
} from "./tools/cronjob-hosted";
import type {
  HostCapabilities,
  ToolDefinition,
  ToolResult,
} from "./tools/definition";
import type { PageCheck } from "./tools/page-check";
import {
  pageHash,
  safePageFile,
  pageLookLines,
  startPageLookTurn,
  type PageLookState,
  type PageAccess,
} from "./tools/page-rounds";
import {
  type PaidFeatureReply,
  paidFeaturePlace,
  paidFeatureResult,
  phoneHandoffResult,
  withheldFeatures,
} from "./tools/paid-features";
import {
  NOT_YET_PHONE_OWNED,
  PHONE_AGENT_TOOLS,
  phoneAgentTool,
} from "./tools/phone";
import type { PhoneToolDefinition } from "./tools/phone/definition";
import { readTranscriptTail } from "./transcript-tail";

const SERVER_NAME = "agent-tools";
const SERVER_VERSION = "1.0.0";

/** Chats an "everything unread" read opens before pointing at the list. */
const UNREAD_CHATS_READ_CAP = 10;
/** A handed-off chat's title, as the sidebar shows it. */
const HAND_OFF_TITLE_MAX = 80;
/** Messages per chat in an unread read when the caller gives no limit. */
const UNREAD_PER_CHAT_DEFAULT = 50;
/** For a chat marked unread by hand, which has no count to go by. */
const UNREAD_MARKED_PEEK = 5;
/** The server takes this much text in one WhatsApp message from AbacusAI Bot. */
const MAX_BOT_NUMBER_TEXT = 4_000;
/** How long `present_deliverable` waits to hear the pane showed it. */
const PANE_ACK_MS = 1_000;

type UnreadFetch =
  | {
      ok: true;
      rows: Array<{ chatId: string; name: string; unreadCount: number }>;
    }
  | { ok: false; result: ToolResult };

/** WhatsApp's counter in words: negative is "marked unread", not a number. */
const describeUnread = (count: number): string =>
  count < 0 ? "marked unread" : `${count} unread`;

type ChatMedia = NonNullable<
  ReturnType<NonNullable<McpAgentToolsServerOptions["chatMedia"]>>
>;

/** Text for a result line: one line, whatever it held. */
const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** The origin of a loopback http(s) URL; null for any other. */
const loopbackOrigin = (url: string): string | null => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
    return ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
};

/** Files that go to a chat as pictures. */
const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;

/** A file the chat cannot carry at all (its type, or past the size limit), not one that needs fixing first. */
type KeptFile = { id: string } | { reason: string; unfit?: true };

/**
 * What the session hears once for files the chat cannot carry. Repackaging
 * cannot get them through, so it says what can: the content in a form the
 * chat takes, and the file itself where it lives.
 */
export function unfitNote(
  labels: string[],
  hosted = import.meta.env.ABACUS_WEB_HOST === true
): string {
  const cannot = `WhatsApp cannot carry ${labels.join(", ")}, and a zip or renamed copy is refused too, so do not try.`;
  // The hosted computer's chat is WhatsApp alone: the file reaches the user
  // only through the ChatLLM app, where their request is made again.
  if (hosted)
    return (
      `${cannot} Never promise the file, a link to it, or another way to get it here. ` +
      "Call paid_feature with feature project_files and their request in their words, and answer from what it says; " +
      "readable parts can still go as documents (code, txt, md, PDF) when they ask for them."
    );
  return (
    `${cannot} Tell the user once, in their language, and give them what fits this chat instead: the readable ` +
    "content as a txt, md or PDF document, a short summary, or a `page`. " +
    "The file itself is saved on their computer: tell them where it is."
  );
}

/** A tool as some caller sees it: the app's definition, or the phone's own. */
type ListedTool = ToolDefinition | PhoneToolDefinition;

const toolsetsFor = (definition: ListedTool): readonly string[] =>
  definition.toolsets === "always" ? [] : definition.toolsets;

const isToolEnabled = (definition: ListedTool, enabled: Set<string>): boolean =>
  definition.toolsets === "always" ||
  definition.toolsets.some((toolset) => enabled.has(toolset));

/**
 * A `file://` URL the chat's markdown renderer will linkify. pathToFileURL,
 * not interpolation: it escapes what the renderer decodes back and handles
 * Windows paths, where a raw `C:` parses as the URL's authority.
 */
const fileUrl = (absolutePath: string): string =>
  pathToFileURL(absolutePath).href;

/** Follow-up tools offered only once a bot has made a request to another bot. */
const BOT_REQUEST_FOLLOW_UPS = new Set(["check_bot_answers", "cancel_bot_ask"]);

/** A routine as `create` compares it, and how `list` would show it. */
type RoutineOnFile = RoutineFacts & {
  id: string;
  enabled: boolean;
  description: string;
};

export interface McpAgentToolsServerOptions {
  skillsService: SkillsService;
  /** Routines can be kept on the server (the hosted computer): the cronjob tool offers it. */
  hostedRoutines?: () => boolean;
  /** The server runs routines with full access. */
  routinesFullAccess?: () => boolean;
  /** Re-read per request so toggles take effect live. */
  enabledToolsets: () => Set<string>;
  /** The account's plan as last read; absent or unknown, no plan-locked capability is offered. */
  planTier?: () => AbacusPlanTier;
  /** The plan's name as last read, for bot_help; null before the first read. */
  planName?: () => string | null;
  /** The model catalog with what runs now, for bot_help. */
  models?: () => Promise<ModelAvailability[]>;
  /** The user's bots, for bot_help. */
  bots?: () => BotHelpBot[];
  /**
   * The directory a session's relative paths mean: the calling session's own
   * (its worktree or workspace, the agent's cwd), else the active workspace.
   */
  workspacePath: (sessionId?: string) => string | null;
  /** The project a chat is in, for a routine it makes: null when it is in none. */
  workspaceId?: (sessionId?: string) => string | null;
  /** `trigger` lets the run log tell the first fire at creation from the agent's own run. */
  runCronJob?: (
    jobId: string,
    trigger?: "manual" | "create" | "agent"
  ) => Promise<RoutineRunStart>;
  /**
   * The fire a routine run's session answers (its routine and scheduled
   * moment), or null for any other session: its sends reach each recipient once.
   */
  routineFireForSession?: (sessionId: string) => string | null;
  /** A routine's run sent, or tried to send, through this chat app. */
  noteRoutinePlatform?: (sessionId: string, platform: string) => void;
  /** What those fires have sent, kept by the host across restarts; in memory without one. */
  routineSends?: RoutineSendLedger;
  /**
   * The bot whose chat this UI session is, or null. A bot scheduling its own
   * routine gets the fires delivered back into its chat.
   */
  botIdForSession?: (sessionId: string) => string | null;
  /** This bot's mission or check-in was edited just now. */
  missionJustEdited?: (botId: string) => boolean;
  /** Count something that happened (see `FUNNEL_STEPS`). */
  funnel?: (step: FunnelStep, detail?: string) => void;
  /** The session is a bot's own chat in the app (no chat app behind it), where a card can be clicked. */
  isAppBotChat?: (sessionId: string) => boolean;
  /** This install gets the next step after a result. */
  nextStep?: () => boolean;
  /** The app delivers local routine runs' answers (not on the hosted computer). */
  routineDelivery?: () => boolean;
  /** Phone fixes of what the GitHub watcher found are on (`github_fix` is listed). */
  githubFixOffered?: () => boolean;
  /** The server_* tools are listed: on in the desktop app, off on the hosted computer. */
  serversEnabled?: (sessionId: string) => boolean;
  /**
   * Installs a page (path or local URL) as an app and opens its window, as
   * the row's button does; throws the reason, in the user's words.
   */
  installApp?: (
    target: string,
    sessionId: string | null
  ) => Promise<{ title: string }>;
  /**
   * A page was presented with this kind: noted (the one answer to tool or site
   * for its row and list_my_apps), and a tool or game kept when `keep`.
   * `created` when this call kept it: the install offer comes then, once per
   * app. `notKept`: the line the agent tells the user on why a keep was refused.
   * `withServer`: shown with the address of a local server not `serve`'s,
   * so the page is that server's front end, never an app.
   */
  presentPage?: (
    target: string,
    kind: string | undefined,
    sessionId: string | null,
    keep: boolean,
    withServer: string | null
  ) => Promise<{ created: boolean; notKept?: string }>;
  /**
   * Every kept app; `restore` puts back the folder of the one about to change.
   * The asking chat may change any of them: its rows show them from now on.
   */
  listApps?: (restore?: string) => AgentApp[];
  /** The server_* tools (services/servers): the result text, or a refusal. */
  servers?: (
    tool: string,
    args: Record<string, unknown>,
    callerSession: string | undefined
  ) => Promise<string>;
  /** Start the fix of a watcher event; `ok: false` is a refusal the model words. */
  githubFix?: (
    eventId: string | null,
    callerSession: string | undefined
  ) => Promise<{ ok: boolean; text: string }>;
  /**
   * The app delivers this routine run's answer to the user's own chat on
   * `platform`'s lane: the run's own send there is skipped, not doubled.
   */
  routineDeliversToSelf?: (sessionId: string, platform: string) => boolean;
  /** A free grant is nearly used: `suggest_tasks` offers no routine. */
  routineOfferClosed?: () => boolean;
  /** The plan's card will show under this chat's reply when it reads the plan with its links (success-pitch.ts). */
  planCard?: (sessionId: string) => boolean;
  /**
   * The conversation a deliverable from this session belongs to, so the
   * renderer opens it in that pane and no other. Null for an unknown session.
   */
  conversationKeyForSession?: (sessionId: string) => ConversationKey | null;
  /** The chat a session's work shows in (a bot's helper: its bot's thread). */
  threadIdForSession?: (sessionId: string) => string | null;
  /** This computer has no internet: chat apps cannot send, and their links are fine. */
  internetDown?: () => boolean;
  /**
   * Ask the connectivity owner again now: a chat app that is not up may be
   * the internet's doing, and that is checked before anything else is said.
   */
  refreshConnectivity?: () => Promise<void>;
  /**
   * Where `present_deliverable` keeps "show this" for the conversation's
   * pane, and hears whether a pane showed it.
   */
  previewTargets?: Pick<PreviewTargets, "record" | "outcome">;
  /**
   * What the session's chat can do where a host lane says (the hosted
   * WhatsApp lane); null for every other session and bot, which are app
   * chats. Tool descriptions and results are rendered for it.
   */
  channelForSession?: (sessionId: string) => ChannelCapabilities | null;
  /**
   * True where a caller must name a live session (the hosted computer): one
   * with none, or with one `knownSession` does not know, is listed nothing
   * and refused, never served as an app chat.
   */
  requireSession?: () => boolean;
  knownSession?: (sessionId: string) => boolean;
  /**
   * Where `present_deliverable` puts what goes to a chat that takes media,
   * under the session's id; null where no chat does.
   */
  chatMedia?: () => {
    /** A file, as an image or a document, by its bytes and name. */
    keep: (
      sessionId: string,
      data: Buffer,
      filename: string
    ) => { id: string } | { reason: string };
    /** A screenshot of a page served at `origin`, with secret fields hidden. */
    screenshot: (
      url: string,
      origin: string,
      sessionId: string
    ) => Promise<{ id: string } | { reason: string }>;
  } | null;
  /**
   * Loads a local URL in a hidden browser tab and reports what its page threw
   * as it loaded; null where no browser is available to ask. It stops, and
   * closes what it opened, once `signal` aborts.
   */
  checkServedPage?: (
    url: string,
    sessionId: string,
    signal: AbortSignal
  ) => Promise<ServedPageCheck | null>;
  /** Authorized preview folders, resolved once within the page look deadline. */
  pageRoots?: (
    sessionId: string
  ) => readonly string[] | Promise<readonly string[]>;
  /**
   * Looks at a page file (loaded from `url` when the chat serves it) at a
   * phone's and a desktop's width and presses its controls; null where it
   * could not be looked at in time.
   */
  checkPageLook?: (
    file: string,
    url: string | null,
    signal: AbortSignal,
    sessionId: string,
    access: PageAccess
  ) => Promise<PageCheck | null>;
  /** When the chat began (ms): only a page made since is the bot's to fix. */
  chatStartedAt?: (sessionId: string) => number | null;
  /** The chat's open turn (TurnLedger.openTurnId): a page's rounds count per turn. */
  turnOf?: (sessionId: string) => string | null;
  /** Set for the turn behind a routine page's composer; it sees only cron. */
  routineEditorFor?: (sessionId: string) => string | null;
  /** ServiceHost.handOffSession: a new chat, beside this one, on the task. */
  handOffSession?: (
    fromSessionId: string,
    task: { title: string; prompt: string }
  ) => Promise<
    { sessionId: string; sharedFolder: boolean } | { error: string }
  >;
  /** ServiceHost.mayHandOff: the user's own app chat, not one handed off itself. For `appChatOnly` tools. */
  mayHandOff?: (sessionId: string) => boolean;
  /** A run nobody is watching: it gets only the unattended allowlist. */
  isUnattended?: (sessionId: string) => boolean;
  /** What a bot-owned session is to its bot: its own chat, or one with someone else. */
  sessionRole?: (sessionId: string) => "forever" | "sender" | "routine" | null;
  /**
   * Routines beyond this computer's own: the one create path both runners
   * share, and the server's hosted routines. Absent, every routine is local.
   */
  routines?: {
    /** The runner a create that names none gets here. */
    defaultRunner: () => RoutineRunner;
    /** Every routine here runs on the server (the hosted bot): a local ask is made hosted. */
    hostedOnly?: () => boolean;
    /** ServiceHost.createRoutine: local or hosted by `input.runner`. */
    create: (
      input: RoutineCreateInput,
      options?: {
        byAgent?: boolean;
        runAtText?: string | null;
        /** The chat asking: a local routine starts on its model. */
        fromSession?: string;
      }
    ) => Promise<Routine>;
    hosted: HostedRoutines;
    /**
     * The once-per-user word on 24/7 routines, claimed by this create in
     * `sessionId`: the plan to speak to, or null (already told, the plan is
     * unknown, or the chat's "keep it running" card will say it).
     */
    alwaysOnNote?: (sessionId?: string) => Promise<"free" | "paid" | null>;
  };
  /** Every conversation a bot owns, with its agent log; for my_activity. */
  ownActivity?: (botId: string) => Array<{
    sessionId: string;
    label: string;
    role: "forever" | "sender" | "routine";
    file: string | null;
    /** A conversation answering this bot's name: the other bot's requests. */
    askedBy?: string;
  }>;
  /**
   * One bot asking another, or passing it the user's task (ask_bot,
   * give_task_to_bot, check_bot_answers, cancel_bot_ask). Absent, the tools
   * say the app cannot do it here. No chains: the asked bot answers in a
   * sender chat, which is held to UNATTENDED_TOOLS, so it is never offered
   * ask_bot.
   */
  botAsks?: {
    /** The user's bots as asking needs them. */
    bots: () => Array<{
      id: string;
      name: string;
      title: string;
      model?: string | null;
    }>;
    asks: Pick<BotAskService, "list" | "received" | "get" | "cancel"> & {
      /** The bot's own question to another bot. */
      ask: (
        askerId: string,
        askerSession: string,
        targetId: string,
        request: string
      ) => ReturnType<BotAskService["ask"]>;
      /** A task the user gave, passed on; refused without the user's words. */
      give: (
        askerId: string,
        askerSession: string,
        targetId: string,
        task: string
      ) => ReturnType<BotAskService["ask"]>;
      /**
       * The asker read a finished answer whole (check_bot_answers): its note,
       * still held for that chat, then says so, or the bot tells it twice.
       */
      answerRead?: (askerSession: string, id: string) => void;
    };
  };
  onCronChanged?: () => void;
  /** Optional: a headless construction has none, and the tools withhold. */
  messaging?: {
    /** Platforms with a connector object; weaker than `livePlatforms`. */
    runningPlatforms: () => MessagingPlatformId[];
    /** Platforms whose connection is up, not merely started. */
    livePlatforms?: () => MessagingPlatformId[];
    /** Linked before the internet went: paused, not lost. */
    wasLinked?: (platform: MessagingPlatformId) => boolean;
    /** Keep a send while offline; it goes once when the connection is back. */
    queueSend?: (
      platform: MessagingPlatformId,
      to: string,
      text: string,
      threadId: string | null
    ) => string;
    /** The chat id meaning "me" on each platform. */
    selfChats?: () => Array<{ platform: MessagingPlatformId; chatId: string }>;
    startingPlatforms?: () => MessagingPlatformId[];
    /** Bounded. */
    awaitReady?: (platform?: MessagingPlatformId) => Promise<void>;
    disablePlatform?: (id: MessagingPlatformId) => Promise<void>;
    /** A bot asked to connect this platform: it is the default home bot if the app's own chat links. */
    claimSelfLane?: (platform: MessagingPlatformId, botId: string) => void;
    /** Make the bot the chat app's home bot (the one setter behind it). */
    setHomeBot?: (app: HomeChannel, botId: string) => void;
    /** Capped. */
    listChats: (
      query?: string,
      platform?: MessagingPlatformId
    ) => Array<{
      platform: MessagingPlatformId;
      chatId: string;
      name: string;
      status: "pending" | "approved" | "paused";
    }>;
    /** Preferred: also says how many rows the cap hid per platform. */
    listChatsDetailed?: (
      query?: string,
      platform?: MessagingPlatformId
    ) => {
      rows: Array<{
        platform: MessagingPlatformId;
        chatId: string;
        name: string;
        status: "pending" | "approved" | "paused";
      }>;
      hidden: Partial<Record<MessagingPlatformId, number>>;
    };
    send: (
      platform: MessagingPlatformId,
      chatId: string,
      text: string,
      /** The calling bot, named on what it sends to the user's own chat. */
      fromBotId?: string
    ) => Promise<{
      platform: MessagingPlatformId;
      /** The app asked for, when it went to another app's own chat. */
      downApp: string | null;
      /** No path to the user was up: it goes, once, when one is back. */
      queued: boolean;
      /** The app asked for waits for the user's first message to its bot. */
      firstMessageApp?: string;
    } | void>;
    /** Throws where unsupported. */
    sendFile?: (
      platform: MessagingPlatformId,
      chatId: string,
      filePath: string,
      caption?: string
    ) => Promise<void>;
    /** Oldest first. */
    readMessages: (filter?: {
      platform?: MessagingPlatformId;
      chatId?: string;
      limit?: number;
    }) => Promise<
      Array<{
        platform: MessagingPlatformId;
        chatId: string;
        userId: string;
        userName: string | null;
        text: string;
        direction: "in" | "out";
        at: string;
      }>
    >;
    /** Null when the platform cannot say at all; throws when it cannot now. */
    unreadChats?: (platform: MessagingPlatformId) => Promise<Array<{
      chatId: string;
      name: string;
      unreadCount: number;
    }> | null>;
    autoReply?: {
      status: () => {
        respondToInbound: boolean;
        botId: string | null;
        answerPrivateChats: boolean;
        approved: Array<{
          platform: MessagingPlatformId;
          userId: string;
          name: string;
          isGroup: boolean;
        }>;
        pending: Array<{
          platform: MessagingPlatformId;
          userId: string;
          name: string;
          isGroup: boolean;
        }>;
        reapprove: Array<{
          platform: MessagingPlatformId;
          userId: string;
          name: string;
          isGroup: boolean;
        }>;
      };
      enable: (botId: string) => void;
      disable: () => void;
      /** Also answer anyone writing one to one; never a group. */
      setAnswerPrivateChats: (on: boolean) => void;
      senderCandidates: (platform?: MessagingPlatformId) => SenderCandidate[];
      /** The calling bot becomes the one that answers this sender. */
      allowSender: (candidate: SenderCandidate, botId?: string) => void;
      removeSender: (candidate: SenderCandidate) => void;
    };
  };
  /**
   * The user's WhatsApp link to AbacusAI Bot's own number, on the hosted
   * computer; null elsewhere, where send_to_whatsapp is never listed.
   */
  botNumber?: () => {
    linked: () => boolean;
    notify: (
      text: string,
      media: Extract<ResolvedMedia, { ok: true }> | null
    ) => Promise<BotNumberOutcome>;
    /** A media id, as bytes, for the session that holds it. */
    resolveMedia: (ref: string, sessionId: string) => ResolvedMedia;
  } | null;
  /** Optional: headless has no account, and the tool reports unconfigured. */
  connectors?: {
    /** Every registry connector's status on this machine, by connector id. */
    list: () => Promise<ConnectorStatuses>;
    /**
     * A one-tap link for a platform connector, and every connector it attaches
     * (one Google consent covers Gmail, Drive and Calendar, less the members
     * already connected, which `connectedIds` names), or the web host's
     * connect route for an MCP server. `requestId` lets the watch read the
     * link's own outcome, `expiresAt` (ms) when it stops working. `sessionId`
     * is the asking chat, which the link's completion reports back to. Null
     * signed out, or with no link to give.
     */
    link: (
      connectorId: string,
      sessionId: string | null
    ) => Promise<{
      url: string;
      connectorIds: string[];
      connectedIds?: string[];
      requestId?: string;
      expiresAt?: number;
    } | null>;
    /** A Connect card in the conversation that asked; nothing waits on it. */
    show: (input: {
      connectorId: string;
      label: string;
      reason?: string;
      expiresAt?: number;
      conversationKey: ConversationKey;
    }) => void;
    /** Follow these until they connect: tools refresh, cards clear, the asking chat is told. */
    watch: (input: {
      connectorIds: string[];
      sessionId: string | null;
      requestId?: string;
      url?: string;
      expiresAt?: number;
      /** A reconnect: judged by the link's completion alone. */
      byLinkOnly?: boolean;
    }) => void;
    /** Resolves to null or an error sentence. */
    disconnect?: (connectorId: string) => Promise<string | null>;
  };
}

/** A tool result with notes after it: what was read differently from how it was asked. */
const withNotes = (result: ToolResult, notes: readonly string[]): ToolResult =>
  notes.length === 0 || result.isError === true
    ? result
    : {
        ...result,
        content: [
          ...result.content,
          {
            type: "text",
            text: notes.map((note) => `Note: ${note}`).join("\n"),
          },
        ],
      };

/** The ask's args with its timing as read: run_at exact, no in_minutes. */
const timedArgs = (
  args: Record<string, unknown>,
  timing: RoutineTiming
): Record<string, unknown> => {
  const {
    in_minutes: _minutes,
    run_at: _runAt,
    schedule: _schedule,
    ...rest
  } = args;
  return {
    ...rest,
    ...(timing.schedule != null ? { schedule: timing.schedule } : {}),
    ...(timing.runAtText != null ? { run_at: timing.runAtText } : {}),
  };
};

/** The hosted computer (bot.abacus.ai). The build defines a boolean; a test's stubbed env reads as "true". */
const onWebHost = (): boolean =>
  String(import.meta.env.ABACUS_WEB_HOST) === "true";

/**
 * The routine editor changes its one routine, and answers what the routine
 * can do from the app's facts: its prompt sends those to bot_help and billing_plan.
 */
const ROUTINE_EDITOR_TOOLS: ReadonlySet<string> = new Set([
  "cronjob",
  "bot_help",
  "billing_plan",
]);

/**
 * Not read from the platform catalog: that carries i18n keys and the main
 * process has no translator.
 */
/** A request checked within this long of going out was only just sent. */
const JUST_SENT_MS = 60_000;

/** A chat-app send kept while this computer is offline. */
const QUEUED_OFFLINE =
  "This computer's internet connection is down, so it was not sent yet; it goes out on its own once when the connection is back (it is queued). " +
  "Tell the user that in one short line; do not ask them to reconnect or scan anything. Do not send it again.";

/** A send cut off by the internet going: it may have landed. */
const MAYBE_SENT_OFFLINE =
  "This computer's internet connection dropped while it was sending, so it may not have gone through. " +
  "Do not send it again. Tell the user in one short line that it may not have gone through because their internet dropped, " +
  "and that they can check the chat once they are back online. Do not ask them to reconnect or scan anything.";

/** A chat app that cannot be linked or used until the internet is back. */
const offlineChatApp = (platform: string): string =>
  `This computer's internet connection is down, so ${platform} cannot be reached and nothing was sent. ` +
  `Tell the user that in one short line: the internet dropped, not ${platform} or the app. ` +
  "Do not put up a Connect card or ask them to scan anything now.";

/**
 * The PDF a file is the source of, when it is the source of a deck or document
 * the app printed: ppt's <name>-deck/deck.html, or the design system's
 * <name>-source/<name>.html (or .print.html), beside <name>.pdf.
 */
const printedSourceOf = async (file: string): Promise<string | null> => {
  const dir = path.dirname(file);
  const base = path.basename(file);
  const folder = path.basename(dir);
  const pdf =
    base === "deck.html" && folder.endsWith("-deck")
      ? `${dir.slice(0, -"-deck".length)}.pdf`
      : folder.endsWith("-source") &&
          (base === `${folder.slice(0, -"-source".length)}.html` ||
            base === `${folder.slice(0, -"-source".length)}.print.html`)
        ? path.join(
            path.dirname(dir),
            `${folder.slice(0, -"-source".length)}.pdf`
          )
        : null;
  if (pdf == null) return null;
  return (await fs.promises
    .stat(pdf)
    .then((stat) => stat.isFile())
    .catch(() => false))
    ? pdf
    : null;
};

/** One cap on every page check of a single hand-over. */
const PAGE_LOOKS_TOTAL_MS = 45_000;

const isPageItem = (item: { target: string; isUrl: boolean }): boolean =>
  item.isUrl ? isLoopbackUrl(item.target) : /\.html?$/i.test(item.target);

export class McpAgentToolsServer extends McpHttpServer {
  constructor(private readonly options: McpAgentToolsServerOptions) {
    // listChanged: a platform's tools appear the moment it connects, and
    // service-host calls notifyToolListChanged when they do.
    super({ name: SERVER_NAME, version: SERVER_VERSION, listChanged: true });
    this.routineSends = options.routineSends ?? new RoutineSendLedger();
  }

  /** The loopback origins `serve` returned to each session. */
  private readonly servedOrigins = new Map<string, Set<string>>();
  /** The problems each set of files was last presented with: a fix round that changed nothing shows. */
  private readonly lastDeliverableProblems = new Map<string, string>();
  /** Per chat and page: the content last looked at, what went back, how many rounds. */
  private readonly pageLooks = new Map<string, PageLookState>();

  private readonly routineSends: RoutineSendLedger;

  /** The always-on tools guarantee this. */
  hasEnabledTools(): boolean {
    const enabled = this.options.enabledToolsets();

    return AGENT_TOOLS.some((definition) => isToolEnabled(definition, enabled));
  }

  protected listTools(callerSession?: string): McpToolListing[] {
    const enabled = this.options.enabledToolsets();
    const forBot = this.isBotCaller(callerSession);
    const forEditor = this.isRoutineEditor(callerSession);
    const channel = this.channelFor(callerSession);
    const host = this.hostCapabilities(callerSession);
    // A run nobody is watching is offered only what it may call.
    const held = this.isHeld(callerSession);

    return this.toolsFor(callerSession)
      .filter((definition) =>
        held && !Object.hasOwn(UNATTENDED_TOOLS, definition.name)
          ? false
          : forEditor
            ? ROUTINE_EDITOR_TOOLS.has(definition.name)
            : this.isListedTool(definition, enabled, forBot, callerSession) &&
              this.reachesCaller(definition, callerSession) &&
              (!("offeredTo" in definition) ||
                definition.offeredTo?.(channel) !== false) &&
              // Only a bot with requests to follow up gets the follow-up
              // tools: every listed tool costs every turn.
              (!BOT_REQUEST_FOLLOW_UPS.has(definition.name) ||
                this.hasRecentBotRequests(callerSession))
      )
      .map((definition) => ({
        name: definition.name,
        description:
          typeof definition.description === "string"
            ? definition.description
            : definition.description(channel, host),
        inputSchema:
          typeof definition.inputSchema === "function"
            ? definition.inputSchema(channel, host)
            : definition.inputSchema,
      }));
  }

  private hostCapabilities(callerSession?: string): HostCapabilities {
    const enabled = this.options.enabledToolsets();
    return {
      hostedRoutines: this.options.hostedRoutines?.() === true,
      routinesFullAccess: this.options.routinesFullAccess?.() === true,
      hostedOnly: this.options.routines?.hostedOnly?.() === true,
      withheldFeatures: withheldFeatures(this.planTier(), (feature) =>
        this.featureListed(feature.toolsets, enabled, callerSession)
      ),
      nextStep: this.options.nextStep?.() === true,
      routineDelivery: this.options.routineDelivery?.() === true,
      githubFix: this.options.githubFixOffered?.() === true,
      freePlan: this.planTier() === "free",
      servers:
        callerSession != null &&
        this.options.serversEnabled?.(callerSession) === true,
    };
  }

  private planTier(): AbacusPlanTier {
    return this.options.planTier?.() ?? "unknown";
  }

  private isPhoneFreePlan(callerSession?: string): boolean {
    return this.isPhoneCaller(callerSession) && this.planTier() === "free";
  }

  /**
   * Whether any tool of these toolsets reaches this caller: switched on, with
   * what it needs set, and served to its lane (the phone and a routine nobody
   * watches make no media).
   */
  private featureListed(
    toolsets: readonly string[],
    enabled: Set<string>,
    callerSession?: string
  ): boolean {
    const held = this.isHeld(callerSession);
    return AGENT_TOOLS.some(
      (definition) =>
        definition.toolsets !== "always" &&
        definition.toolsets.some((toolset) => toolsets.includes(toolset)) &&
        isToolEnabled(definition, enabled) &&
        this.isToolConfigured(definition) &&
        this.toolFor(definition.name, callerSession) != null &&
        !(held && !Object.hasOwn(UNATTENDED_TOOLS, definition.name))
    );
  }

  /**
   * The phone lane's session: it is served only phone definitions
   * (tools/phone), never an app tool's words.
   */
  private isPhoneCaller(callerSession?: string): boolean {
    return this.channelFor(callerSession) === WHATSAPP_CHANNEL;
  }

  /** On the hosted computer, a caller that names no live session gets nothing. */
  private refusesCaller(callerSession?: string): boolean {
    if (this.options.requireSession?.() !== true) return false;
    return (
      callerSession == null ||
      this.options.knownSession?.(callerSession) !== true
    );
  }

  /** The definition `name` has for this caller, or none: a phone caller never falls back to the app's. */
  private toolFor(
    name: string,
    callerSession?: string
  ): ListedTool | undefined {
    if (this.refusesCaller(callerSession)) return undefined;
    if (!this.isPhoneCaller(callerSession)) return agentTool(name);
    return (
      phoneAgentTool(name) ??
      (NOT_YET_PHONE_OWNED.includes(name) ? agentTool(name) : undefined)
    );
  }

  /** Every definition this caller may be listed, in the app's order. */
  private toolsFor(callerSession?: string): ListedTool[] {
    if (this.refusesCaller(callerSession)) return [];
    if (!this.isPhoneCaller(callerSession)) return [...AGENT_TOOLS];
    const names = [
      ...AGENT_TOOL_NAMES,
      ...PHONE_AGENT_TOOLS.map((definition) => definition.name).filter(
        (name) => !AGENT_TOOL_NAMES.includes(name)
      ),
    ];
    return names
      .map((name) => this.toolFor(name, callerSession))
      .filter((definition) => definition != null);
  }

  /**
   * What the caller's chat can do: its lane's channel (the hosted phone),
   * else an app chat's, which is what every other session and bot sees.
   */
  channelFor(callerSession?: string): ChannelCapabilities {
    if (callerSession == null) return APP_CHANNEL;
    return this.options.channelForSession?.(callerSession) ?? APP_CHANNEL;
  }

  /** A run nobody is watching, held to the unattended allowlist. */
  private isHeld(callerSession?: string): boolean {
    return (
      callerSession != null &&
      this.options.isUnattended?.(callerSession) === true
    );
  }

  /** The editor turn behind a routine page's composer. */
  private isRoutineEditor(callerSession?: string): boolean {
    if (callerSession == null) return false;
    return this.options.routineEditorFor?.(callerSession) != null;
  }

  /**
   * Is the caller a bot's chat rather than a session? An absent session
   * counts as a session: the restricted answer is the safe one.
   */
  /**
   * A tool for a bot's own app chat reaches no other caller; one for a plain
   * app chat (`appChatOnly`) reaches no bot, chat app, routine or held run.
   */
  private reachesCaller(
    definition: ListedTool,
    callerSession?: string
  ): boolean {
    if ("appChatOnly" in definition && definition.appChatOnly === true)
      return (
        callerSession != null &&
        !this.isBotCaller(callerSession) &&
        !this.isHeld(callerSession) &&
        !this.isRoutineEditor(callerSession) &&
        !this.isPhoneCaller(callerSession) &&
        this.options.channelForSession?.(callerSession) == null &&
        this.options.mayHandOff?.(callerSession) === true
      );
    if (!("appBotChatOnly" in definition) || definition.appBotChatOnly !== true)
      return true;
    return (
      this.isSessionTool(definition, callerSession) ||
      (callerSession != null &&
        this.options.isAppBotChat?.(callerSession) === true)
    );
  }

  /** A tool `sessionsWhen` gives this caller: a plain session, someone watching. */
  private isSessionTool(
    definition: ListedTool,
    callerSession?: string
  ): boolean {
    return (
      "sessionsWhen" in definition &&
      callerSession != null &&
      !this.isBotCaller(callerSession) &&
      !this.isHeld(callerSession) &&
      definition.sessionsWhen?.(this.hostCapabilities(callerSession)) === true
    );
  }

  private isBotCaller(callerSession?: string): boolean {
    if (callerSession == null) return false;

    return this.options.botIdForSession?.(callerSession) != null;
  }

  /**
   * `tools/call`, gated the same way `tools/list` is (re-checked here), so a
   * toolset switched off mid-session stops working even while the model
   * holds an older tool list. Public for the tests that call tools directly.
   */
  async executeTool(
    name: string,
    args: Record<string, unknown>,
    callerSession?: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    if (this.refusesCaller(callerSession))
      return this.err("This call names no session here, so no tool runs.");
    const definition = this.toolFor(name, callerSession);

    if (definition == null) return this.err(`Unknown tool: ${name}`);

    // The agent's gate refuses these first; this holds even if it did not.
    if (this.isHeld(callerSession) && !Object.hasOwn(UNATTENDED_TOOLS, name))
      return this.err(
        `${name} is not available in a routine that runs on its own.`
      );

    const forEditor = this.isRoutineEditor(callerSession);
    if (forEditor && !ROUTINE_EDITOR_TOOLS.has(name))
      return this.err("This session can only change its routine.");
    if (
      !forEditor &&
      !isToolEnabled(definition, this.options.enabledToolsets()) &&
      !(
        "botAlways" in definition &&
        definition.botAlways === true &&
        this.isBotCaller(callerSession)
      ) &&
      !this.isSessionTool(definition, callerSession)
    ) {
      return this.err(
        `The ${toolsetsFor(definition).join("/")} toolset is switched off in Capabilities.`
      );
    }

    if (
      "botsOnly" in definition &&
      definition.botsOnly === true &&
      !this.isBotCaller(callerSession) &&
      !this.isSessionTool(definition, callerSession)
    ) {
      return this.err(
        `${name} is only available in a bot's chat. Carry on and use your best judgement.`
      );
    }

    if (!this.reachesCaller(definition, callerSession)) {
      return this.err(
        "appChatOnly" in definition && definition.appChatOnly === true
          ? `${name} is only available in a chat in the app. Do the work here.`
          : `${name} is only available in a bot's chat in the app. Carry on and use your best judgement.`
      );
    }

    try {
      return await definition.run(this, args, callerSession, signal);
    } catch (error) {
      return this.err(
        withUpgradeNudge(error instanceof Error ? error.message : String(error))
      );
    }
  }

  // ── Skills ───────────────────────────────────────────────────────────────

  async skillsList(): Promise<ToolResult> {
    const workspacePath = this.options.workspacePath();
    const { skills } = await this.options.skillsService.listInstalled(
      workspacePath != null ? { workspacePath } : {}
    );

    if (skills.length === 0) return this.ok("No skills are installed.");

    return this.ok(
      skills
        .map(
          (skill) =>
            `${skill.id} [${skill.source}]: ${skill.description ?? "no description"}`
        )
        .join("\n")
    );
  }

  private async findSkill(
    id: string
  ): Promise<{ path: string; name: string } | null> {
    const workspacePath = this.options.workspacePath();
    const { skills } = await this.options.skillsService.listInstalled(
      workspacePath != null ? { workspacePath } : {}
    );
    const match = skills.find((skill) => skill.id === id);

    return match != null ? { path: match.path, name: match.name } : null;
  }

  async skillView(id: string): Promise<ToolResult> {
    if (id.trim().length === 0) return this.err("A skill id is required.");

    const skill = await this.findSkill(id);

    if (skill == null)
      return this.err(
        `No skill with id "${id}". Run skills_list to see what is available.`
      );

    const fs = await import("fs");
    const target = fs.statSync(skill.path).isDirectory()
      ? path.join(skill.path, "SKILL.md")
      : skill.path;

    return this.ok(fs.readFileSync(target, "utf8"));
  }

  async skillManage(id: string): Promise<ToolResult> {
    if (id.trim().length === 0) return this.err("A skill id is required.");

    const skill = await this.findSkill(id);

    if (skill == null) {
      // Creating a skill is a file write the agent can already do.
      const workspacePath = this.options.workspacePath();
      const suggestion =
        workspacePath != null
          ? modelPath(
              path.join(
                workspacePath,
                WORKSPACE_DIR_NAME,
                "skills",
                `${id}`,
                "SKILL.md"
              )
            )
          : `<workspace>/${WORKSPACE_DIR_NAME}/skills/${id}/SKILL.md`;

      return this.ok(
        `No skill "${id}" exists yet. To create one, write a SKILL.md at:\n${suggestion}`
      );
    }

    const fs = await import("fs");
    const target = fs.statSync(skill.path).isDirectory()
      ? path.join(skill.path, "SKILL.md")
      : skill.path;

    return this.ok(
      `${skill.name} lives at:\n${modelPath(target)}\n\nEdit it with the file tools.`
    );
  }

  // ── Task planning ────────────────────────────────────────────────────────

  todo(args: Record<string, unknown>): ToolResult {
    const action = String(args.action ?? "");

    if (action === "list") return this.ok(renderTodos(readTodos()));

    if (action !== "set") return this.err('action must be "set" or "list".');

    const result = setTodos(args.todos);

    return result.ok
      ? this.ok(`${result.message}\n\n${renderTodos(result.items)}`)
      : this.err(result.message);
  }

  // ── Cron jobs ────────────────────────────────────────────────────────────

  /** What a create adds when every run will be on a costly model: said, never silent. */
  private async costlyModelNote(
    id: string | null | undefined
  ): Promise<string> {
    if (id == null) return "";
    const model = (await this.options.models?.().catch(() => []))?.find(
      (entry) => entry.id === id
    );
    return model != null && isCostlyModel(model)
      ? ` Every run uses ${model.label}, a costly model, so each spends far more credits than a run on the plan's router: tell the user so in your confirmation, and that they can change the model on the routine's page.`
      : "";
  }

  /**
   * The first fire of a freshly created interval routine. Failure is
   * swallowed: the routine is saved, so this is a missed run, not a failed
   * create. The run log carries the reason.
   */
  private async fireOnCreate(jobId: string): Promise<RoutineRunStart> {
    try {
      return (await this.options.runCronJob?.(jobId, "create")) ?? "started";
    } catch {
      return "failed";
    }
  }

  async cronjob(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const action = String(args.action ?? "");
    const id = typeof args.id === "string" ? args.id.trim() : "";

    // A routine runs as the user: a chat with someone else neither sees nor
    // touches any, before any runner is chosen (a hosted-only host's too).
    if (this.isSenderChat(callerSession))
      return this.err(
        "Routines are set up by the user, not from a chat with someone else."
      );

    // One reading of when it fires, for a local routine and a hosted one:
    // never refused, and what was read differently is said with the result.
    if (action === "create" || action === "update") {
      const timing = readRoutineTiming(args, Date.now());
      // The WhatsApp chat's free plan sets up no reminder or routine: they
      // come with the paid plan, here or in the ChatLLM app.
      if (action === "create" && this.isPhoneFreePlan(callerSession))
        return this.err(
          `${FREE_PHONE_ROUTINES}: nothing was created. ${FREE_PHONE_ROUTINES_NEXT}`
        );
      const act = (): Promise<ToolResult> =>
        this.cronjobAction(
          action,
          id,
          timedArgs(args, timing),
          timing,
          callerSession
        );
      return withNotes(
        await (action === "create" ? this.oneCreateAtATime(act) : act()),
        timing.warnings
      );
    }
    const result = await this.cronjobAction(
      action,
      id,
      args,
      null,
      callerSession
    );
    return action === "list" && this.isPhoneFreePlan(callerSession)
      ? withNotes(result, [FREE_PHONE_ROUTINES_NOTE])
      : result;
  }

  /** The create before this one, finished or not. */
  private lastCreate: Promise<unknown> = Promise.resolve();

  /**
   * Creates run in turn: two calls in one model step would otherwise each
   * look before either saved, and both find nothing.
   */
  private oneCreateAtATime(
    act: () => Promise<ToolResult>
  ): Promise<ToolResult> {
    const turn = this.lastCreate.then(act, act);
    this.lastCreate = turn.catch(() => undefined);
    return turn;
  }

  /** Every routine a create by this caller is compared with, in its own words. */
  private async ownRoutines(
    hostedCreate: boolean,
    callerSession?: string
  ): Promise<RoutineOnFile[]> {
    // A create that timed out can land after the list was read.
    if (hostedCreate) await this.options.routines?.hosted.refresh();
    return [
      ...listJobs()
        .filter((job) => job.serverId == null)
        .map((job) => ({
          ...job,
          webhook: job.webhookToken != null,
          timezone: null,
          watchUrl: null,
          description: describeJob(job),
        })),
      ...this.visibleHosted(callerSession).map((routine) => ({
        ...routine,
        webhook: routine.webhookUrl != null,
        timezone: routine.hosted?.timezone ?? null,
        watchUrl: routine.hosted?.watchUrl ?? null,
        description: describeHostedRoutine(routine),
      })),
      // A one-time routine that has run is a record, not a job still to do.
    ].filter((routine) => routine.enabled || routine.runAt == null);
  }

  /** The note for a create whose routine already exists; null when it is new. */
  private async alreadyThere(
    args: Record<string, unknown>,
    timing: RoutineTiming | null,
    hostedCreate: boolean,
    callerSession?: string
  ): Promise<ToolResult | null> {
    const botId = this.callerBot(callerSession);
    const distinctFrom =
      typeof args.distinct_from === "string" ? args.distinct_from.trim() : "";
    const routines = await this.ownRoutines(hostedCreate, callerSession);
    const found = findSameRoutine(
      {
        name: typeof args.name === "string" ? args.name : "",
        prompt: requestedInstruction(args),
        schedule:
          typeof args.schedule === "string" && args.schedule.trim().length > 0
            ? args.schedule
            : null,
        runAt: timing?.runAt ?? null,
        botId,
        webhook: args.webhook === true,
        timezone: typeof args.timezone === "string" ? args.timezone : null,
        watchUrl: typeof args.watch_url === "string" ? args.watch_url : null,
      },
      routines,
      {
        missionEdited:
          botId != null && this.options.missionJustEdited?.(botId) === true,
      }
    );
    // The maker read this one and says the new job is another: only words
    // that differ can be, and the same words are never a separate job.
    if (
      found == null ||
      (found.match === "alike" && found.routine.id === distinctFrom)
    )
      return null;
    const checkIn = found.routine.prompt === CHECK_IN_PROMPT;
    this.options.funnel?.(
      "routine_duplicate_avoided",
      `${checkIn ? "check-in" : found.match}-${hostedCreate ? "hosted" : "local"}`
    );
    return this.ok(
      existingRoutineNote({
        id: found.routine.id,
        match: found.match,
        checkIn,
        enabled: found.routine.enabled,
        description: found.routine.description,
      })
    );
  }

  private async cronjobAction(
    action: string,
    id: string,
    args: Record<string, unknown>,
    timing: RoutineTiming | null,
    callerSession?: string
  ): Promise<ToolResult> {
    try {
      if (action === "list") {
        const jobs = listJobs();
        // A bot sees its own routines, not the machine's, or it adopts the
        // user's unrelated schedules as its own backlog. The count says
        // others exist. In its owner's chat it sees them all, said to be
        // theirs: the owner may ask it to change any of them.
        const callerBot = this.routineScope(callerSession);
        const ownBot = this.callerBot(callerSession);
        const visible =
          callerBot == null
            ? jobs
            : jobs.filter((job) => job.botId === callerBot);
        const others = jobs.length - visible.length;
        const notOwn =
          ownBot == null
            ? 0
            : jobs.filter((job) => job.botId !== ownBot).length;
        const suffix =
          callerBot != null && others > 0
            ? `\n\n(${others} other routine${others === 1 ? "" : "s"} belong to the user or other bots, not yours to run.)`
            : callerBot == null && notOwn > 0
              ? `\n\n(${notOwn} of these belong to the user or other bots: change them only when the user asks.)`
              : "";

        const none =
          callerBot == null ? "No routines yet." : "No routines of yours yet.";
        // Hosted routines are the account's, listed beside this computer's;
        // a bot sees its own, and a chat with someone else sees none.
        const hosted = this.visibleHosted(callerSession).map(
          describeHostedRoutine
        );
        const local = visible
          .filter((job) => job.serverId == null)
          .map(describeJob);

        return this.ok(
          local.length + hosted.length === 0
            ? `${none}${suffix}`
            : [...local, ...hosted].join("\n\n") + suffix
        );
      }

      if (action === "create") {
        const runner =
          requestedRunner(args) ??
          this.options.routines?.defaultRunner() ??
          "local";
        // On a hosted-only bot a "local" ask is made hosted too, through the
        // same input (time zone, kind, reminder text), never a bare local one.
        const hostedCreate =
          (runner === "hosted" ||
            this.options.routines?.hostedOnly?.() === true) &&
          this.options.routines != null;
        const existing = await this.alreadyThere(
          args,
          timing,
          hostedCreate,
          callerSession
        );
        if (existing != null) return existing;
        if (hostedCreate)
          return await this.createHostedRoutine(args, callerSession);

        const schedule = typeof args.schedule === "string" ? args.schedule : "";
        const prompt = typeof args.prompt === "string" ? args.prompt : "";
        const webhook = args.webhook === true;
        const runAt = timing?.runAt ?? null;

        if (schedule.trim().length === 0 && !webhook && runAt == null)
          return this.err(
            "A schedule, a one-time run_at or in_minutes, or webhook: true is required."
          );

        // A bot scheduling from its own chat is the maker: the routine lists
        // as its own and runs in its voice, in a fresh session like any other.
        const botId =
          callerSession != null
            ? (this.options.botIdForSession?.(callerSession) ?? null)
            : null;

        const input = {
          schedule: schedule.trim().length > 0 ? schedule : null,
          runAt,
          until: typeof args.until === "string" ? args.until : null,
          webhook,
          prompt,
          name: typeof args.name === "string" ? args.name : undefined,
          workspaceId: this.options.workspaceId?.(callerSession) ?? null,
          botId,
        };
        // The one create path, local here; without a host, the store itself.
        const job =
          this.options.routines != null
            ? await this.options.routines.create(
                { ...input, runner: "local" },
                { byAgent: true, fromSession: callerSession }
              )
            : createJob(input);
        this.options.onCronChanged?.();

        // Every routine runs once the moment it is set up: waiting for the
        // first tick leaves no way to tell one that works from one that
        // quietly does not. Unless the caller has just done that pass itself.
        const fire =
          job.enabled &&
          job.schedule != null &&
          args.firstRun !== false &&
          this.options.runCronJob != null
            ? await this.fireOnCreate(job.id)
            : null;
        const firedNow = fire === "started";
        const once =
          job.runAt != null
            ? ` It runs once, at ${new Date(job.runAt).toLocaleString()}, and is then done.`
            : "";

        const delivery =
          "It lives under Routines in the sidebar; each fire runs in a fresh session of its own, listed there with its outcome." +
          " It keeps its own model, named below: a pick in any chat does not move it, and the user changes it on the routine's page." +
          (botId != null
            ? " It speaks in your voice and counts as one of yours."
            : "");
        // The double-send guard: the fire is the demonstration, and the
        // creating agent must not also perform the task "to confirm it works".
        // The fire is the demonstration and the double-send guard, but only a
        // fire that started: told "it is running now" about a run that was
        // skipped, the model confirmed the setup and the task was never done.
        const first = firedNow
          ? " The first one is running now, without waiting for the next tick: " +
            "it performs the routine's task itself, so do NOT also do that " +
            "task (send the message, gather the summary) here: that would " +
            "reach the user twice. Just confirm the setup in a sentence."
          : fire != null
            ? " Its first run could not start right now (see the Routines " +
              "panel for why), so nothing has been done yet: do this pass " +
              "yourself here if the user is waiting on it, and the routine " +
              "takes over from its next tick."
            : "";
        const hook =
          job.webhookToken != null
            ? `\nIt can also be fired by POST to the webhook shown in the Routines panel.`
            : "";

        const where =
          " It runs on this computer, only while the computer is on and AbacusAI Bot is open;" +
          " routines here are unlimited on every plan, though each run spends credits like a chat turn." +
          " Its runs have full access, like this conversation.";
        const note = alwaysOnNote(
          (await this.options.routines?.alwaysOnNote?.(callerSession)) ?? null
        );
        const costly = await this.costlyModelNote(job.model);
        return this.ok(
          `Created. ${delivery}${once}${where}${first}${hook}${costly}${note}\n\n${describeJob(job)}`
        );
      }

      if (id.length === 0)
        return this.err(
          `"${action}" needs an id. Use action "list" to see them.`
        );

      // The bot's form finds its check-in by this text: rewritten, the next
      // edit there would make a second one.
      if (
        action === "update" &&
        typeof args.prompt === "string" &&
        args.prompt.trim() !== CHECK_IN_PROMPT &&
        (await this.ownRoutines(false, callerSession)).some(
          (routine) =>
            routine.id === id &&
            routine.botId != null &&
            routine.botId === this.callerBot(callerSession) &&
            routine.prompt === CHECK_IN_PROMPT
        )
      )
        return this.ok(CHECK_IN_PROMPT_NOTE);

      if (isHostedRoutineId(id) && this.options.routines != null) {
        // Only what this caller may see may be touched: a bot its own, or
        // any in its owner's chat; a chat with someone else nothing.
        if (
          !this.visibleHosted(callerSession).some(
            (routine) => routine.id === id
          )
        )
          return this.err(
            `Routine ${id} is not yours to ${action}, or does not exist.`
          );
        return await this.hostedRoutineAction(
          action,
          id,
          args,
          this.routineScope(callerSession),
          !this.channelFor(callerSession).pane
        );
      }

      // A bot may change or fire only its own routines, outside its owner's
      // chat: `list` hides the rest, but an id read off the Routines panel or
      // an earlier turn must not reach them either.
      const callerBot = this.routineScope(callerSession);
      if (callerBot != null) {
        const job = listJobs().find((entry) => entry.id === id);
        if (job == null) return this.err(`No job with id "${id}".`);
        if (job.botId !== callerBot)
          return this.err(
            `Routine ${id} is not yours to ${action}; it belongs to the user or another bot.`
          );
      }

      if (action === "remove") {
        removeJob(id);
        this.options.onCronChanged?.();

        return this.ok(`Removed ${id}.`);
      }

      if (action === "pause" || action === "resume") {
        const job = updateJob(id, { enabled: action === "resume" });
        this.options.onCronChanged?.();

        return this.ok(describeJob(job));
      }

      if (action === "update") {
        const changes: {
          schedule?: string;
          runAt?: number;
          until?: string | null;
          prompt?: string;
          enabled?: boolean;
          name?: string;
        } = {};
        if (timing?.runAt != null) changes.runAt = timing.runAt;

        if (
          typeof args.schedule === "string" &&
          args.schedule.trim().length > 0
        )
          changes.schedule = args.schedule;
        if (typeof args.prompt === "string" && args.prompt.trim().length > 0)
          changes.prompt = args.prompt;
        if (typeof args.enabled === "boolean") changes.enabled = args.enabled;
        if (typeof args.until === "string") changes.until = args.until;
        // A repurposed routine must be renameable, or the model sees the
        // mismatch in every list it reads back and can do nothing about it.
        if (typeof args.name === "string" && args.name.trim().length > 0)
          changes.name = args.name;

        if (Object.keys(changes).length === 0)
          return this.err(
            "Nothing to update: give a schedule, run_at or in_minutes, until, a prompt, a name, or enabled."
          );

        const job = updateJob(id, changes);
        this.options.onCronChanged?.();

        return this.ok(describeJob(job));
      }

      if (action === "run") {
        const job = listJobs().find((entry) => entry.id === id);

        if (job == null) return this.err(`No job with id "${id}".`);

        if (this.options.runCronJob == null)
          return this.err(
            "Nothing is attached that can start a scheduled run."
          );

        // Never refused: a run soon after another, or past a few a day,
        // starts with a note on what running it again costs.
        const warning = agentRunWarning(job.runs, Date.now());
        const start =
          (await this.options.runCronJob(job.id, "agent")) ?? "started";
        // What happened, never "started" for a run that did not (one still
        // going is a status, not a failure).
        if (start !== "started")
          return this.ok(
            `Not started: ${getJob(job.id)?.runs[0]?.result ?? start}.`
          );

        return withNotes(
          this.ok(
            job.botId != null
              ? `Started ${id} now in a fresh run, listed under Routines and written in your voice.`
              : `Started ${id} now in a fresh run, listed under Routines.`
          ),
          warning != null ? [warning] : []
        );
      }

      return this.err(`Unknown action "${action}".`);
    } catch (error) {
      if (error instanceof HostedRoutineRefusal)
        return this.ok(hostedRefusalNote(error, action));
      return this.err(error instanceof Error ? error.message : String(error));
    }
  }

  /** The bot behind a session, or null for the user's own. */
  private callerBot(callerSession?: string): string | null {
    return callerSession != null
      ? (this.options.botIdForSession?.(callerSession) ?? null)
      : null;
  }

  /**
   * The bot whose routines alone this caller may touch, or null for all of
   * them: the owner's own chat with a bot is the owner asking.
   */
  private routineScope(callerSession?: string): string | null {
    return callerSession != null &&
      this.options.sessionRole?.(callerSession) === "forever"
      ? null
      : this.callerBot(callerSession);
  }

  /** A bot's chat with someone other than the user: never near the user's routines. */
  private isSenderChat(callerSession?: string): boolean {
    return (
      callerSession != null &&
      this.options.sessionRole?.(callerSession) === "sender"
    );
  }

  /** The hosted routines a caller may see: a bot its own, the user all, in any chat of theirs. */
  private visibleHosted(callerSession?: string): RoutineListItem[] {
    if (this.isSenderChat(callerSession)) return [];
    const bot = this.routineScope(callerSession);
    const all = this.options.routines?.hosted.list() ?? [];
    return bot == null ? all : all.filter((routine) => routine.botId === bot);
  }

  /** A hosted create: the server's answer, or its refusal, said to the model. */
  private async createHostedRoutine(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    // A routine runs as the user; nobody else's chat may set one up.
    if (this.isSenderChat(callerSession))
      return this.err(
        "Routines that run on their own are set up by the user, not from a chat with someone else."
      );
    // A bot's own chat makes the bot's routine, and only that.
    const botId = this.callerBot(callerSession);
    const { input, runAtText } = hostedCreateInput(args, botId);
    if (
      (input.prompt ?? "").trim().length === 0 ||
      ((input.schedule ?? "").length === 0 &&
        runAtText == null &&
        input.webhook !== true)
    )
      return this.err(
        "A prompt (or reminder_text), and a schedule, run_at or webhook: true, are required."
      );
    try {
      const routine = await this.options.routines!.create(input, {
        byAgent: true,
        runAtText,
      });
      this.options.onCronChanged?.();
      const row = this.options.routines!.hosted.find(routine.id);
      return this.ok(
        row != null
          ? hostedCreatedNote(row, !this.channelFor(callerSession).pane)
          : `Created ${routine.id}.`
      );
    } catch (error) {
      if (error instanceof HostedRoutineRefusal)
        return this.ok(hostedRefusalNote(error));
      if (error instanceof HostedRoutineUnconfirmed)
        return this.ok(HOSTED_CREATE_UNCONFIRMED_NOTE);
      throw error;
    }
  }

  /** pause, resume, remove, update or run on a hosted routine, by its id. */
  private async hostedRoutineAction(
    action: string,
    id: string,
    args: Record<string, unknown>,
    /** The calling bot: the server refuses it another bot's routine too. */
    botId: string | null,
    /** The WhatsApp chat (no pane), where results arrive in that chat. */
    inPhoneChat: boolean
  ): Promise<ToolResult> {
    const hosted = this.options.routines!.hosted;
    try {
      if (action === "remove") {
        await hosted.remove(id, botId);
        this.options.onCronChanged?.();
        return this.ok(`Removed ${id}.`);
      }
      if (action === "pause" || action === "resume") {
        const routine = await hosted.setEnabled(id, action === "resume", botId);
        this.options.onCronChanged?.();
        return this.ok(
          routine != null ? describeHostedRoutine(routine) : `${action}d ${id}.`
        );
      }
      if (action === "run") {
        await hosted.runNow(id, botId);
        return this.ok(hostedRunStartedNote(id, inPhoneChat));
      }
      if (action === "update") {
        // The user's words for a moment go as written (args are already read).
        const when = args.run_at;
        const runAt =
          typeof when === "string" && when.trim().length > 0
            ? when.trim()
            : null;
        const sources = requestedSources(args);
        const reads = requestedReads(args);
        const changes = {
          ...(typeof args.name === "string" && args.name.trim().length > 0
            ? { name: args.name.trim() }
            : {}),
          ...(typeof args.prompt === "string" && args.prompt.trim().length > 0
            ? { prompt: args.prompt.trim() }
            : {}),
          ...(typeof args.schedule === "string" &&
          args.schedule.trim().length > 0
            ? { cron: args.schedule.trim() }
            : {}),
          ...(runAt != null ? { at: runAt } : {}),
          ...(sources.length > 0 ? { sources } : {}),
          ...(reads.length > 0 ? { reads } : {}),
          ...(typeof args.watch_url === "string" &&
          args.watch_url.trim().length > 0
            ? { watchUrl: args.watch_url.trim() }
            : {}),
          ...(typeof args.timezone === "string" &&
          args.timezone.trim().length > 0
            ? { timezone: args.timezone.trim() }
            : {}),
        };
        const enabled =
          typeof args.enabled === "boolean" ? args.enabled : undefined;
        if (Object.keys(changes).length === 0 && enabled == null)
          return this.err(
            "Nothing to update: give a schedule, run_at, timezone, a prompt, a name, or enabled."
          );
        let routine =
          Object.keys(changes).length > 0
            ? await hosted.update(id, changes, botId)
            : null;
        if (enabled != null)
          routine = await hosted.setEnabled(id, enabled, botId);
        this.options.onCronChanged?.();
        return this.ok(
          routine != null ? describeHostedRoutine(routine) : `Updated ${id}.`
        );
      }
      return this.err(`Unknown action "${action}".`);
    } catch (error) {
      if (error instanceof HostedRoutineRefusal)
        return this.ok(hostedRefusalNote(error, action));
      throw error;
    }
  }

  // ── Vision and video analysis ────────────────────────────────────────────

  async analyze(
    args: Record<string, unknown>,
    kind: "image" | "video",
    callerSession?: string
  ): Promise<ToolResult> {
    const source = String(args.source ?? "").trim();

    if (source.length === 0)
      return this.err("A source path or URL is required.");

    const prompt =
      String(args.prompt ?? "").trim() ||
      (kind === "image"
        ? "Describe this image in detail."
        : "Describe what happens in this video.");

    const { provider, answer } = await analyze(source, prompt, kind, () => {
      const listed = new Set(
        this.listTools(callerSession).map((tool) => tool.name)
      );
      return {
        listed,
        videoOnPaidPlan:
          listed.has(PAID_FEATURE_TOOL) &&
          this.hostCapabilities(callerSession).withheldFeatures.some(
            (feature) => feature.feature === "video"
          ),
      };
    });

    // No provider means guidance (setup, or another tool), not an answer; flag it as an error.
    if (provider == null) return this.err(answer);

    return this.ok(`${answer}\n\n(via ${provider})`);
  }

  // ── Components ───────────────────────────────────────────────────────────

  /**
   * A caller-supplied path made absolute against the caller's workspace, the
   * directory the agent's own file tools resolve it against. Downstream
   * `path.resolve` uses the main process's cwd, `/` in a packaged app; the
   * active workspace is another session's when the user switched, so a file
   * the agent just wrote would read as missing.
   */
  private resolveOutputPath(raw: string, callerSession?: string): string {
    if (raw.length === 0) return raw;
    if (path.isAbsolute(raw)) return raw;
    const workspacePath = this.options.workspacePath(callerSession);
    return workspacePath != null
      ? path.resolve(workspacePath, raw)
      : path.resolve(raw);
  }

  // ── Media generation ─────────────────────────────────────────────────────

  async imageGenerate(args: Record<string, unknown>): Promise<ToolResult> {
    const prompt = String(args.prompt ?? "").trim();

    if (prompt.length === 0) return this.err("A prompt is required.");

    const size = typeof args.size === "string" ? args.size : undefined;
    const file = await generateImage(prompt, size);

    // Hand back markdown that renders inline, so showing the image is the
    // easy path rather than "here is the file".
    const alt = prompt
      .replace(/[\r\n[\]]/g, " ")
      .trim()
      .slice(0, 80);

    return this.ok(
      `Saved to ${modelPath(file)}\n\nShow it to the user with: ![${alt}](${fileUrl(file)})\n${artifactPathLine(file)}`
    );
  }

  async textToSpeech(args: Record<string, unknown>): Promise<ToolResult> {
    const text = String(args.text ?? "").trim();

    if (text.length === 0) return this.err("There is no text to speak.");

    const voice = typeof args.voice === "string" ? args.voice : undefined;
    const file = await generateSpeech(text, voice);

    return this.ok(`Saved to ${modelPath(file)}\n${artifactPathLine(file)}`);
  }

  async pdf(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const action = String(args.action ?? "").trim();
    const str = (key: string): string => String(args[key] ?? "").trim();

    try {
      if (action === "reprint") {
        // `path` is accepted too: the other actions all name their file so.
        const source =
          str("html_path").length > 0 ? str("html_path") : str("path");

        if (source.length === 0)
          return this.err(
            "reprint needs html_path: the document's HTML source."
          );

        const printed = await reprintPdf({
          htmlPath: this.resolveOutputPath(source, callerSession),
          ...(str("output_path").length > 0
            ? {
                outputPath: this.resolveOutputPath(
                  str("output_path"),
                  callerSession
                ),
              }
            : {}),
        });

        return this.ok(
          [
            `Printed ${modelPath(printed.htmlPath)} (${printed.pages} pages in ${printed.seconds}s): ${modelPath(printed.pdfPath)}`,
            ...(printed.previewPath != null
              ? [`Rendered page, as a PNG: ${modelPath(printed.previewPath)}`]
              : []),
            "",
            `Hand it over: present_deliverable with ${modelPath(printed.pdfPath)}`,
          ].join("\n")
        );
      }

      // Arguments are assembled rather than passed through so the tool
      // surface stays a fixed shape; paths are made absolute first because
      // the script runs with the app's cwd.
      const at = (key: string): string =>
        this.resolveOutputPath(str(key), callerSession);
      const byAction: Record<string, string[]> = {
        info: [at("path")],
        read: [at("path"), ...(str("pages") ? ["--pages", str("pages")] : [])],
        tables: [
          at("path"),
          ...(str("pages") ? ["--pages", str("pages")] : []),
        ],
        merge: [
          at("output_path"),
          ...(Array.isArray(args.inputs)
            ? args.inputs.map((input) =>
                this.resolveOutputPath(String(input).trim(), callerSession)
              )
            : []),
        ],
        split: [
          at("path"),
          at("output_dir"),
          ...(str("ranges") ? ["--ranges", str("ranges")] : []),
        ],
        rotate: [
          at("path"),
          at("output_path"),
          "--degrees",
          String(typeof args.degrees === "number" ? args.degrees : 90),
          ...(str("pages") ? ["--pages", str("pages")] : []),
        ],
        stamp: [at("path"), at("output_path"), "--text", str("text")],
        forms: [at("path")],
        // `data` may arrive as a JSON string; the script needs one encoding.
        fill: [
          at("path"),
          at("output_path"),
          "--data",
          JSON.stringify(
            typeof args.data === "string"
              ? (() => {
                  try {
                    return JSON.parse(args.data as string);
                  } catch {
                    return args.data;
                  }
                })()
              : (args.data ?? {})
          ),
        ],
      };

      const scriptArgs = byAction[action];
      if (scriptArgs == null) return this.err(`Unknown action "${action}".`);
      if (scriptArgs.some((value) => value.length === 0)) {
        return this.err(
          `The "${action}" action is missing a required path or value.`
        );
      }

      // Loaded on first use: pdf.js is too large to parse at startup.
      const { runPdfOperation } = await import("../agent-tools/pdf-ops");
      const result = await runPdfOperation([action, ...scriptArgs]);
      if (result.ok !== true)
        return this.err(String(result.error ?? "The operation failed."));

      const rendered = JSON.stringify(result, null, 2);

      return this.ok(
        rendered.length > 60_000
          ? `${rendered.slice(0, 60_000)}\n[output truncated]`
          : rendered
      );
    } catch (error) {
      return this.err(
        `The PDF operation failed: ${(error as Error)?.message ?? "unknown error"}`
      );
    }
  }

  private fileExists(candidate: string): boolean {
    try {
      return fs.existsSync(candidate);
    } catch {
      return false;
    }
  }

  /**
   * Show a path or URL in the pane of the conversation that produced it,
   * not whatever chat is on screen. Main stores it until a pane of that
   * conversation takes it, and waits up to `PANE_ACK_MS` to hear one did;
   * "sent" when there is no conversation to store it under.
   */
  private async openInPane(
    target: string,
    callerSession?: string
  ): Promise<PreviewOutcome | "sent"> {
    const conversationKey =
      callerSession == null
        ? null
        : (this.options.conversationKeyForSession?.(callerSession) ?? null);
    const targets = this.options.previewTargets;
    const id =
      conversationKey == null || targets == null
        ? null
        : targets.record(conversationKey, target);
    // Listening before the event goes, so no answer can come first.
    const outcome = id == null ? null : targets!.outcome(id, PANE_ACK_MS);
    emitHostEvent({
      type: "preview-open",
      path: target,
      ...(conversationKey == null ? {} : { conversationKey }),
      ...(id == null ? {} : { id }),
      emittedAt: new Date().toISOString(),
    });
    return outcome ?? "sent";
  }

  /** `install_app`: only in the app's own chat, after the user said yes. */
  async installApp(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const target = String(args.target ?? "").trim();
    if (target.length === 0)
      return this.err("target is required: the page's html path or its URL.");
    if (
      this.options.installApp == null ||
      this.options.requireSession?.() === true ||
      !this.channelFor(callerSession).pane
    )
      return this.err(
        "Installing works only in a chat in the desktop app, where the page's row has Install."
      );
    try {
      const { title } = await this.options.installApp(
        /^https?:\/\//i.test(target)
          ? target
          : this.resolveOutputPath(target, callerSession),
        callerSession ?? null
      );
      return this.ok(
        `Installed "${title}": it is open in its own window and in the computer's apps (Start menu, Applications, the app launcher). It opens without the bot, and its data stays on this computer. Tell the user in one line, in their language.`
      );
    } catch (error) {
      return this.err(
        `Not installed: ${(error as Error)?.message || "it could not be installed."} Tell the user this in their language.`
      );
    }
  }

  listMyApps(
    args: Record<string, unknown>,
    callerSession?: string
  ): ToolResult {
    if (this.options.listApps == null || !this.channelFor(callerSession).pane)
      return this.err("The user's apps are listed only in the desktop app.");
    const restore = String(args.restore ?? "").trim();
    const apps = this.options.listApps(
      restore.length > 0 ? restore : undefined
    );
    if (apps.length === 0)
      return this.ok("The user keeps no apps on this computer yet.");
    return this.ok(
      [
        ...apps.map((app) =>
          [
            `- ${app.title} (${app.kind === "app" ? "tool or game" : "site or document"}${app.installed ? ", installed" : ", kept, not installed"}; last changed ${app.changedAt})`,
            `  folder: ${app.folder}`,
            `  page: ${app.entry}`,
            ...(app.restored
              ? [
                  "  Its folder was gone: the app's newest version was put back there.",
                ]
              : []),
            ...(app.problem != null
              ? [`  Cannot be changed: ${app.problem}.`]
              : []),
          ].join("\n")
        ),
        `Where the user finds them: an installed app has its own icon (${
          process.platform === "win32"
            ? "Start menu, folder AbacusAI Bot apps, and the desktop"
            : process.platform === "darwin"
              ? "Applications, folder AbacusAI Bot apps; Spotlight finds it"
              : "the system's app menu"
        }) and opens without the bot. Every app, installed or not, is on the bot's Artifacts page, whose ... menu has Open, Install or Uninstall, and Delete; an open app's window has the same in its right-click menu. Clearing this chat or the app's folder does not remove it: the bot keeps its code. Install is for this computer only: for a phone or another person, Share on the page in this chat gives a link that opens anywhere, and Send a copy (in those menus) one file; neither carries the user's saved data. Say only these places.`,
        "If the user's words fit more than one of these, ask which one, in their language, and change nothing until they answer.",
        "Change an app by editing its files in place. The bot keeps every version itself and Versions in its menu switches back, so make no backup or copy of its files.",
      ].join("\n")
    );
  }

  async serve(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const action = String(args.action ?? "").trim();
    const directory = String(args.directory ?? "").trim();

    try {
      if (action === "list") {
        const served = listServed();

        return this.ok(
          served.length === 0
            ? "Nothing is being served."
            : JSON.stringify(served, null, 2)
        );
      }

      if (directory.length === 0) return this.err("A directory is required.");

      if (action === "stop") {
        const before = listServed();
        const stopped = stopPreview(
          this.resolveOutputPath(directory, callerSession)
        );
        // Its port is free again: no session may screenshot whatever takes it.
        const still = new Set(listServed().map((entry) => entry.url));
        for (const entry of before) {
          const origin = loopbackOrigin(entry.url);
          if (still.has(entry.url) || origin == null) continue;
          for (const origins of this.servedOrigins.values())
            origins.delete(origin);
        }
        return this.ok(
          stopped ? "Stopped." : "That directory was not being served."
        );
      }

      if (action === "start") {
        const served = await servePreview(
          this.resolveOutputPath(directory, callerSession)
        );
        if (callerSession != null) {
          const origin = loopbackOrigin(served.url);
          if (origin != null)
            this.servedOrigins.set(
              callerSession,
              (this.servedOrigins.get(callerSession) ?? new Set()).add(origin)
            );
        }
        // The page, not the folder, unless the folder has an index; a root
        // URL for a folder holding only `love.html` opens onto "Not found".
        const pages = await htmlPagesIn(served.directory);
        const entry =
          pages[0] === "index.html" || pages.length === 0
            ? served.url
            : pages.length === 1
              ? `${served.url}/${encodeURIComponent(pages[0]!)}`
              : null;

        const channel = this.channelFor(callerSession);
        return this.ok(
          [
            `Serving ${modelPath(served.directory)} at ${served.url}`,
            "",
            ...(channel.pane
              ? []
              : [
                  "This URL opens on this computer only: the user cannot open it from their phone." +
                    (channel.media
                      ? " present_deliverable sends them a screenshot of the page instead."
                      : ""),
                  "",
                ]),
            entry != null
              ? `Hand it over: present_deliverable with ${entry}`
              : `No index.html; the pages are ${pages
                  .map((page) => `${served.url}/${encodeURIComponent(page)}`)
                  .join(", ")}. Hand the right one to present_deliverable.`,
          ].join("\n")
        );
      }

      return this.err(`Unknown action "${action}".`);
    } catch (error) {
      return this.err(
        `Could not serve that directory: ${(error as Error)?.message ?? "unknown error"}`
      );
    }
  }

  async artifact(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const root = this.options.workspacePath(callerSession);
    if (root == null) return this.err("This chat has no workspace.");
    const text = (key: string) => String(args[key] ?? "").trim();
    try {
      let saved: ArtifactSaved;
      if (args.action === "create") {
        if (text("title") === "" || text("body") === "")
          return this.err("create needs a title and a body.");
        saved = await createArtifact(root, text("title"), String(args.body));
      } else if (args.action === "edit") {
        if (!Array.isArray(args.edits) || args.edits.length === 0)
          return this.err("edit needs edits.");
        saved = await editArtifact(
          root,
          text("slug"),
          args.edits as Array<{ old: string; new: string }>
        );
      } else if (args.action === "restore")
        saved = await restoreArtifact(root, text("slug"), Number(args.version));
      else return this.err('action must be "create", "edit" or "restore".');
      return this.ok(
        `Saved ${saved.slug} as version ${saved.version} at ${saved.path}. Hand this path to present_deliverable to show it.`
      );
    } catch (error) {
      if (error instanceof ArtifactError) return this.err(error.message);
      throw error;
    }
  }

  /**
   * The end-of-turn handover, as a markdown list so each deliverable is
   * clickable; the only record of a file written by `bash`. Missing files are
   * named and an empty result is an error: a success with nothing behind it
   * is worse than a failure the model can correct.
   */
  async presentDeliverable(
    args: Record<string, unknown>,
    callerSession?: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const rawItems = Array.isArray(args.items) ? args.items : [];

    if (rawItems.length === 0)
      return this.err(
        "At least one item is required, each with a path or an http(s) URL."
      );

    let valid: Array<{
      label: string;
      target: string;
      isUrl: boolean;
      kind?: string;
    }> = [];
    const missing: string[] = [];
    const unanswered: string[] = [];
    const checked: string[] = [];
    const sources: string[] = [];
    const translatedFrom = new Map<string, string>();

    for (const entry of rawItems) {
      const item = (
        typeof entry === "object" && entry != null ? entry : {}
      ) as Record<string, unknown>;
      const raw = String(item.path ?? "").trim();

      if (raw.length === 0) continue;

      const isUrl = /^https?:\/\//i.test(raw);
      // A URL is asked, so one that does not answer never reports as shown; a
      // path is located on disk, by how its name reads if need be, so the
      // item carries the file's real name and a bad path never reports as
      // shown.
      let target: string | null;
      if (isUrl && isLoopbackUrl(raw)) {
        const verified = await this.verifyLocalUrl(raw, callerSession);
        if ("reason" in verified) {
          unanswered.push(`${raw}: ${verified.reason}`);
          continue;
        }
        checked.push(verified.line);
        target = verified.url;
      } else
        target = isUrl
          ? raw
          : await locateHostFile(this.resolveOutputPath(raw, callerSession));
      if (target == null) {
        missing.push(this.resolveOutputPath(raw, callerSession));
        continue;
      }
      // The source of a printed deck or document is not the deliverable: the
      // bot handed over a hand-edited 18-slide deck.html in place of the
      // checked PDF and .pptx (hard asks, 20 Nov).
      const printed = isUrl ? null : await printedSourceOf(target);
      if (printed != null) {
        sources.push(`${modelPath(target)}: hand over ${modelPath(printed)}`);
        continue;
      }
      const from = String(item.translatedFrom ?? "").trim();
      if (!isUrl && from.length > 0)
        translatedFrom.set(target, this.resolveOutputPath(from, callerSession));

      const label = String(item.label ?? "").trim();
      valid.push({
        label:
          label.length > 0 ? label : isUrl ? target : path.basename(target),
        target,
        isUrl,
        ...(["tool", "game", "site", "document"].includes(String(item.kind))
          ? { kind: String(item.kind) }
          : {}),
      });
    }

    if (sources.length > 0)
      return this.err(
        [
          "Not handed over: these are the source of a printed deck or document, not the file the app checked and printed:",
          ...sources.map((line) => `  ${line}`),
          "Hand over the printed PDF (and .pptx). To change it, call ppt or document again with the change; an edited source skips every check.",
        ].join("\n")
      );

    if (valid.length === 0) {
      const detail = [...missing, ...unanswered];
      return this.err(
        `${NOTHING_PRESENTED}: none of those exist or answer. Check the paths, and get the app running before you present it.${detail.length > 0 ? `\n\n${detail.join("\n")}` : ""}`
      );
    }

    const channel = this.channelFor(callerSession);
    const chatMedia = this.options.chatMedia?.() ?? null;
    if (
      (channel.media || channel.documents) &&
      chatMedia != null &&
      callerSession != null
    )
      return this.sendToChat(
        valid,
        missing,
        unanswered,
        args,
        chatMedia,
        callerSession
      );

    // A file is opened the way a viewer would before it is handed over. Only
    // here, where the pane opens it anyway: the chat path has its own checks
    // on what may leave the computer.
    const fileProblems: string[] = [];
    const secrets = resolveSecretPaths({
      workspaceRoot: this.options.workspacePath() ?? process.cwd(),
    }).denied;
    const unopened = new Set<string>();
    for (const item of valid) {
      if (item.isUrl || secrets.some((secret) => isWithin(item.target, secret)))
        continue;
      const check = await checkDeliverableFile(
        item.target,
        translatedFrom.get(item.target) ?? null
      );
      if (check.refused != null) {
        unopened.add(item.target);
        unanswered.push(`${path.basename(item.target)}: ${check.refused}`);
        continue;
      }
      checked.push(...check.notes);
      fileProblems.push(...check.problems);
    }
    valid = valid.filter((item) => !unopened.has(item.target));
    if (valid.length === 0)
      return this.err(
        `${NOTHING_PRESENTED}: none of those exist, answer or open.\n\n${[...missing, ...unanswered].join("\n")}`
      );
    const presented = valid.map((item) => item.target).join("\n");
    const signature = fileProblems.join("\n");
    const problemLines = deliverableProblemLines(
      fileProblems,
      signature.length > 0 &&
        this.lastDeliverableProblems.get(presented) === signature
    );
    this.lastDeliverableProblems.set(presented, signature);

    const lookLines = await this.lookAtPages(valid, callerSession, signal);

    const first = valid[0]!;
    // Only the first item goes to the preview pane; the rest are rows of the
    // files card. A bot's turn opens nothing: a document jumping open over
    // the user's unrelated work reads as the app misbehaving.
    const forBot = this.isBotCaller(callerSession);
    // A tool or game is kept now, before the pane shows it: what the user
    // enters in the preview is saved with the app from the first row.
    let keptNow = false;
    const notKept: string[] = [];
    // A server the agent runs itself (not `serve`'s), shown with the pages:
    // they are its front end.
    const withServer =
      valid.find(
        (item) =>
          isPageItem(item) &&
          item.isUrl &&
          previewDirectory(item.target) == null
      )?.target ?? null;
    if (!forBot && channel.pane && this.options.presentPage != null)
      for (const page of valid.filter(isPageItem)) {
        const kept = await this.options
          .presentPage(
            page.target,
            page.kind ??
              (typeof args.kind === "string" ? args.kind : undefined),
            callerSession ?? null,
            unanswered.length === 0,
            withServer
          )
          .catch((error: unknown) => {
            console.warn("[present] not kept:", (error as Error)?.message);
            return { created: false, notKept: undefined };
          });
        keptNow ||= kept.created;
        if (kept.notKept != null) notKept.push(kept.notKept);
      }
    const pane =
      !forBot && channel.pane
        ? await this.openInPane(first.target, callerSession)
        : null;

    const summary = String(args.summary ?? "").trim();
    const lines = [
      ...(summary.length > 0 ? [summary, ""] : []),
      ...valid.map(
        (item) =>
          `- [${item.label}](${item.isUrl ? item.target : fileUrl(item.target)})`
      ),
      "",
      pane === "shown"
        ? `Listed in the chat as a files card; ${first.label} is open in the preview pane.`
        : pane === "waiting"
          ? `Listed in the chat as a files card; ${first.label} opens in the preview pane when the user views this session.`
          : pane === "sent"
            ? `Listed in the chat as a files card; ${first.label} was sent to the preview pane.`
            : "Listed in the chat as a files card the user can open.",
    ];

    if (missing.length > 0) {
      lines.push(
        "",
        `Not presented, because there is no file at these paths: ${missing.join(", ")}`
      );
    }
    if (unanswered.length > 0)
      lines.push(
        "",
        "Not presented, because it does not work yet. Fix it, then present it again:",
        ...unanswered.map((line) => `- ${line}`)
      );
    if (checked.length > 0) lines.push("", "Checked:", ...checked);
    lines.push(...lookLines);
    lines.push(...problemLines);
    if (!forBot && channel.pane && unanswered.length === 0 && keptNow)
      lines.push(
        "",
        "End your reply with one line, in the user's language, offering to keep it on their computer as an app (its own window, opens offline, data kept), before any other question. Call install_app only if they say yes."
      );
    // A tool or game the app could not keep: the user hears why, in one line.
    if (notKept.length > 0) lines.push("", ...new Set(notKept));
    // The files card and the artifacts ledger read these, not the arguments.
    lines.push("", ...valid.map((item) => artifactPathLine(item.target)));

    return this.ok(lines.join("\n"));
  }

  /**
   * The page file a presented page item shows: an .html path, or the file a
   * folder `serve` handed out shows at that address. Null for anything else
   * (a server of the app's own: what it shows lives in that server).
   */
  private async pageFileOf(
    item: { target: string; isUrl: boolean },
    roots: readonly string[],
    denied: (file: string) => boolean
  ): Promise<{ file: string; url: string | null; root: string } | null> {
    if (!item.isUrl) {
      if (denied(item.target)) return null;
      // Match file preview's narrowest chat folder. A newly made file
      // elsewhere previews under its own directory.
      const parent = path.dirname(item.target);
      const pins = await Promise.all(
        roots.map((root) => pinRoot(root, denied))
      );
      // Find the nearest authorized ancestor in the file's own spelling.
      // Resolving just the final parent can lose the boundary when a child
      // junction leads outside and make that child look like a new root.
      let root = parent;
      while (roots.length > 0) {
        if (roots.some((dir) => path.relative(dir, root) === "")) break;
        const folder = await pinRoot(root, denied);
        if (folder == null) return null;
        if (
          pins.some(
            (pin) => pin != null && path.relative(pin.real, folder.real) === ""
          )
        )
          break;
        const above = path.dirname(root);
        if (above === root) {
          root = parent;
          break;
        }
        root = above;
      }
      return { file: item.target, url: null, root };
    }
    const url = new URL(item.target);
    const root = listServed().find((s) => s.url === url.origin)?.directory;
    if (root == null || denied(root)) return null;
    const pin = servedPin(root);
    if (pin == null || !(await stillPinned(root, pin))) return null;
    let file = path.resolve(root, "." + decodeURIComponent(url.pathname));
    const real = await containedPath(root, file, denied);
    if (real == null) return null;
    const stat = await fs.promises.stat(real);
    if (stat.isDirectory()) {
      const pages = await htmlPagesIn(real);
      if (pages[0] !== "index.html" && pages.length !== 1) return null;
      file = path.join(file, pages[0]!);
    }
    return /\.html?$/i.test(file) ? { file, url: item.target, root } : null;
  }

  /** Two looks at a time. Discovery, hashing and navigation share one deadline. */
  private async lookAtPages(
    valid: ReadonlyArray<{ label: string; target: string; isUrl: boolean }>,
    callerSession?: string,
    signal?: AbortSignal
  ): Promise<string[]> {
    const look = this.options.checkPageLook;
    if (look == null || callerSession == null || signal?.aborted) return [];
    const items = valid.filter(isPageItem);
    if (items.length === 0) return [];
    const started = this.options.chatStartedAt?.(callerSession) ?? null;
    const workspace = this.options.workspacePath(callerSession);
    const secrets = resolveSecretPaths({
      workspaceRoot: workspace ?? process.cwd(),
    }).denied;
    const denied = (file: string) =>
      secrets.some((secret) => isWithin(file, secret));
    const stop = new AbortController();
    const cancel = () => stop.abort();
    const stopped = new Promise<void>((resolve) =>
      stop.signal.addEventListener("abort", () => resolve(), { once: true })
    );
    const cap = setTimeout(cancel, PAGE_LOOKS_TOTAL_MS);
    signal?.addEventListener("abort", cancel, { once: true });
    // Both workers share one lookup. A rejected lookup must never widen
    // access to the workspace, and a late answer must not start file reads.
    const roots = Promise.resolve().then(
      () =>
        this.options.pageRoots?.(callerSession) ??
        (workspace == null ? [] : [workspace])
    );
    const results = new Map<number, string[]>();
    const seen = new Set<string>();
    const unchecked = (label: string, why: string) => [
      "",
      `${label}: not checked before hand-over (${why}). Tell the user what was not checked in the conversation language.`,
    ];
    const inspect = async (item: (typeof items)[number]): Promise<string[]> => {
      const skip = (why: string) => unchecked(item.label, why);
      const authorized = await roots;
      if (stop.signal.aborted) return [];
      if (started == null) return skip("the chat start time is unknown");
      const page = await this.pageFileOf(item, authorized, denied);
      if (page == null || stop.signal.aborted)
        return skip(
          item.isUrl
            ? "no authorized local page for this URL"
            : "outside the allowed folders"
        );
      const access = { root: page.root, denied };
      const real = await safePageFile(page.file, access);
      if (real == null || stop.signal.aborted)
        return skip("unavailable, outside the allowed folder or over 2 MB");
      const stat = await fs.promises.stat(real);
      if (!(stat.birthtimeMs > 0 && stat.birthtimeMs >= started - 2000))
        return skip("not known to have been made in this chat");
      const key = JSON.stringify([
        callerSession,
        page.url == null ? "file" : "served",
        page.root,
        page.file,
        page.url,
      ]);
      if (seen.has(key) || stop.signal.aborted) return [];
      seen.add(key);
      const hash = await pageHash(page.file, access, page.url, stop.signal);
      if (hash == null || stop.signal.aborted)
        return skip("could not read the page");
      const state = this.pageLooks.get(key) ?? {
        hash: "",
        sent: new Set<string>(),
        rounds: 0,
      };
      if (state.hash === hash) return [];
      const check = await look(
        page.file,
        page.url,
        stop.signal,
        callerSession,
        access
      );
      if (check == null || stop.signal.aborted)
        return skip("the check did not finish");
      if (check.unchecked != null) return skip(check.unchecked);
      state.hash = check.partial ? "" : hash;
      this.pageLooks.delete(key);
      this.pageLooks.set(key, state);
      if (this.pageLooks.size > 200)
        this.pageLooks.delete(this.pageLooks.keys().next().value!);
      startPageLookTurn(state, this.options.turnOf?.(callerSession) ?? null);
      const lines = pageLookLines(
        item.label,
        check.problems,
        state,
        check.played
      );
      if (check.partial)
        lines.push(
          "",
          `${item.label}: tell the user that features requiring live web data were not checked.`
        );
      return lines;
    };
    let next = 0;
    const worker = async () => {
      while (!stop.signal.aborted && next < items.length) {
        const i = next++;
        const item = items[i]!;
        const lines = await inspect(item).catch(() =>
          unchecked(item.label, "the check failed")
        );
        if (!stop.signal.aborted) results.set(i, lines);
      }
    };
    try {
      await Promise.race([Promise.all([worker(), worker()]), stopped]);
      if (signal?.aborted) return [];
      return items.flatMap(
        (item, i) =>
          results.get(i) ?? unchecked(item.label, "the check ran out of time")
      );
    } finally {
      clearTimeout(cap);
      signal?.removeEventListener("abort", cancel);
    }
  }

  /**
   * A local URL as it may be presented: a served directory whose server is
   * down is brought back up first (its URL may then name another port), then
   * asked. It must answer, and its page must load in a browser without
   * throwing: an app handed over as done has to run. A remote URL is not
   * this tool's to probe and is taken as given.
   */
  private async verifyLocalUrl(
    raw: string,
    callerSession?: string
  ): Promise<{ url: string; line: string } | { reason: string }> {
    const url = await revivePreview(raw);
    const check = await checkLocalUrl(url);
    if ("reason" in check) return { reason: check.reason };
    const answered = `${url} answered (HTTP ${check.status})`;
    const page =
      callerSession == null ? null : await this.checkPage(url, callerSession);
    if (page == null) return { url, line: `${answered}.` };
    // The check held some of the page's requests back (to another site, or
    // a write): what failed may be that, not the page. Not refused on it, but
    // never called a clean load either.
    if (page.uncertain === true)
      return {
        url,
        line: `${answered}. Its page ${"reason" in page ? `did not load (${page.reason})` : `threw as it loaded (${page.errors.join(" | ")})`} while the check held back requests to other sites or writes, so this may be the page's own failure or only the check's. Open it and make sure it runs before telling the user it works.`,
      };
    if ("reason" in page)
      return { reason: `its page did not load: ${page.reason}` };
    if (page.errors.length > 0)
      return {
        reason: `its page threw as it loaded: ${page.errors.join(" | ")}`,
      };
    return { url, line: `${answered} and its page loaded without errors.` };
  }

  /**
   * The browser's check of a served page, within the one budget every
   * runtime's check gets: past it the check is told to stop, and only the
   * HTTP answer counts, so a proof step never costs the tool its deadline.
   */
  private async checkPage(
    url: string,
    sessionId: string
  ): Promise<ServedPageCheck | null> {
    const check = this.options.checkServedPage;
    if (check == null) return null;
    const budget = new AbortController();
    const timer = setTimeout(() => budget.abort(), PAGE_CHECK_BUDGET_MS);
    try {
      return await Promise.race([
        check(url, sessionId, budget.signal).catch(() => null),
        new Promise<null>((resolve) =>
          budget.signal.addEventListener("abort", () => resolve(null))
        ),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * `present_deliverable` for a chat that takes media (WhatsApp): each item
   * is kept as the session's media and declared with a media line, which the
   * chat's lane sends with the turn's answer. A served URL goes as a
   * screenshot, since the user cannot open it. The result says what goes and
   * what cannot, never a pane.
   */
  private async sendToChat(
    valid: Array<{ label: string; target: string; isUrl: boolean }>,
    missing: string[],
    unanswered: string[],
    args: Record<string, unknown>,
    chatMedia: ChatMedia,
    sessionId: string
  ): Promise<ToolResult> {
    const going: Array<{ line: string; id: string; target: string }> = [];
    // A URL that does not work yet is refused like a file the chat cannot carry.
    const refused: string[] = unanswered.map(oneLine);
    const unfit: string[] = [];
    for (const item of valid) {
      const label = oneLine(item.label);
      const kept: KeptFile = item.isUrl
        ? await this.screenshotServed(item.target, sessionId, chatMedia)
        : await this.keepFile(item.target, sessionId, chatMedia);
      if ("reason" in kept) {
        refused.push(`${label}: ${oneLine(kept.reason)}`);
        if (kept.unfit === true) unfit.push(label);
        continue;
      }
      going.push({
        id: kept.id,
        target: item.target,
        line: item.isUrl
          ? `- ${label}: a screenshot of the page (a live preview cannot be opened from the phone)`
          : `- ${label}`,
      });
    }

    const notFound =
      missing.length > 0
        ? [
            oneLine(
              `Not sent, because there is no file at these paths: ${missing.join(", ")}`
            ),
          ]
        : [];
    const unfitLines = unfit.length > 0 ? ["", unfitNote(unfit)] : [];
    if (going.length === 0)
      return this.err(
        [
          "Nothing was sent to the chat.",
          ...refused,
          ...notFound,
          ...unfitLines,
        ].join("\n")
      );

    // One line each: a newline could pose as a media line.
    const summary = oneLine(String(args.summary ?? ""));
    const lines = [
      ...(summary.length > 0 ? [summary, ""] : []),
      `Sending ${going.length === 1 ? "1 item" : `${going.length} items`} to this chat with your answer:`,
      ...going.map((item) => item.line),
      "",
      "The first text of your answer goes with the first item as its caption. Do not paste paths or links to them.",
      ...(refused.length > 0
        ? ["", "Not sent:", ...refused.map((line) => `- ${line}`)]
        : []),
      ...(notFound.length > 0 ? ["", ...notFound] : []),
      ...unfitLines,
      "",
      ...going.map((item) => mediaLine(item.id)),
      ...going.map((item) => artifactPathLine(oneLine(item.target))),
    ];
    return this.ok(lines.join("\n"));
  }

  /**
   * A screenshot of a page this session served: only a loopback URL whose
   * origin `serve` returned to it, never any other address.
   */
  private async screenshotServed(
    url: string,
    sessionId: string,
    chatMedia: ChatMedia
  ): Promise<{ id: string } | { reason: string }> {
    const origin = loopbackOrigin(url);
    if (
      origin == null ||
      this.servedOrigins.get(sessionId)?.has(origin) !== true
    )
      return {
        reason:
          "only a page you served with `serve` in this chat can be sent, as a screenshot.",
      };
    return chatMedia.screenshot(url, origin, sessionId);
  }

  /**
   * A file on disk, kept as the session's media, or why it cannot go. Only a
   * regular file whose real path is under the workspace or the app's own
   * output and temp folders, outside every credential store; read no further
   * than the most the chat takes.
   */
  private async keepFile(
    filePath: string,
    sessionId: string,
    chatMedia: ChatMedia
  ): Promise<KeptFile> {
    let handle: fs.promises.FileHandle | null = null;
    try {
      const real = await fs.promises.realpath(filePath);
      const workspace = this.options.workspacePath();
      const roots = await Promise.all(
        [
          ...(workspace != null ? [workspace] : []),
          path.join(abacusBotHome(), "temp"),
          path.join(abacusBotHome(), "generated"),
        ].map((root) => fs.promises.realpath(root).catch(() => null))
      );
      if (!roots.some((root) => root != null && isWithin(real, root)))
        return {
          reason:
            "only files in the workspace (or ones a tool just made) can be sent; copy it into the workspace first.",
        };
      const denied = resolveSecretPaths({
        workspaceRoot: workspace ?? real,
      }).denied;
      if (denied.some((secret) => isWithin(real, secret)))
        return { reason: "it is in a credential store and is never sent." };
      // Checked before opening too: opening a pipe would wait for a writer.
      const checked = await fs.promises.stat(real);
      if (!checked.isFile()) return { reason: "it is not a regular file." };
      handle = await fs.promises.open(
        real,
        fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
      );
      const stat = await handle.stat();
      // The file opened must be the one checked, not one swapped in since.
      if (stat.dev !== checked.dev || stat.ino !== checked.ino)
        return { reason: "it changed while being read; send it again." };
      if (!stat.isFile()) return { reason: "it is not a regular file." };
      if (IMAGE_FILE.test(real) && stat.size > MEDIA_MAX_BYTES)
        return {
          reason:
            "it is an image larger than 5 MB, the most a picture may be; save a smaller copy (or a PDF) and send that.",
        };
      // Read no further than the limit, whatever the size said.
      const buffer = Buffer.alloc(DOCUMENT_MAX_BYTES + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          length,
          buffer.length - length,
          length
        );
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (length > DOCUMENT_MAX_BYTES)
        return {
          reason: "it is larger than 16 MB, the most the chat takes.",
          unfit: true,
        };
      const name = path.basename(real);
      const kept = chatMedia.keep(
        sessionId,
        Buffer.from(buffer.subarray(0, length)),
        name
      );
      // Refused for its type: no copy of it can go either.
      return "reason" in kept && !IMAGE_FILE.test(name) && !takesDocument(name)
        ? { ...kept, unfit: true }
        : kept;
    } catch (error) {
      console.error(
        `[agent-tools] could not read a deliverable: ${error instanceof Error ? error.message : String(error)}`
      );
      return { reason: "it could not be read." };
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async deckExportPdf(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const htmlPath = String(args.html_path ?? "").trim();

    if (htmlPath.length === 0)
      return this.err("The path to the deck's HTML file is required.");

    const numeric = (value: unknown): number | undefined =>
      typeof value === "number" && Number.isFinite(value) && value > 0
        ? value
        : undefined;

    // A deck ppt printed is changed by ppt only: re-exported by hand it
    // skipped every check, and the bot added two slides of web-searched
    // figures to a board deck (1.1.17).
    const resolved = this.resolveOutputPath(htmlPath, callerSession);
    if ((await printedSourceOf(resolved)) != null)
      return this.err(
        "This deck was printed by ppt, which checks every slide (figures from the request, sample text, text drawn over text); an export of an edited copy skips those checks. Change it only with ppt: the same template and the change written into the brief. If ppt says the deck is done for this turn, hand it over as it is and offer the change."
      );

    try {
      const result = await exportDeckPdf({
        htmlPath: resolved,
        outputPath:
          typeof args.output_path === "string" &&
          args.output_path.trim().length > 0
            ? this.resolveOutputPath(args.output_path.trim(), callerSession)
            : undefined,
        widthPx: numeric(args.width_px),
        heightPx: numeric(args.height_px),
      });

      // A page count that disagrees with the slide count is a bad pagination.
      return this.ok(
        `Wrote ${modelPath(result.pdfPath)}\n${result.slides} slides at ${result.widthPx}x${result.heightPx}, ` +
          `${Math.round(result.bytes / 1024)} KB.\n\n` +
          "Read the PDF back and look at it before showing the user. Overflowing text is obvious in the render and invisible in the markup."
      );
    } catch (error) {
      return this.err(
        `Could not export the deck: ${(error as Error)?.message ?? "unknown error"}`
      );
    }
  }

  async submitVideoJob(args: Record<string, unknown>): Promise<ToolResult> {
    const prompt = String(args.prompt ?? "").trim();

    if (prompt.length === 0) return this.err("A prompt is required.");

    const keyframes = Array.isArray(args.keyframes)
      ? args.keyframes.map(String)
      : undefined;
    const imageUrl =
      typeof args.image_url === "string" ? args.image_url : undefined;
    const continueFrom =
      typeof args.video_url === "string" ? args.video_url : undefined;

    const jobId = await submitVideo({
      prompt,
      ...(imageUrl != null ? { imageUrl } : {}),
      ...(keyframes != null ? { keyframes } : {}),
      ...(continueFrom != null ? { continueFrom } : {}),
    });

    return this.ok(
      `Submitted as job ${jobId}. Generation takes minutes: check it with bfl_flux3_get_result, polling every 20-30 seconds rather than continuously.`
    );
  }

  async pollVideoJob(args: Record<string, unknown>): Promise<ToolResult> {
    const jobId = String(args.job_id ?? "").trim();

    if (jobId.length === 0) return this.err("A job id is required.");

    const result = await pollVideo(jobId);

    if (!result.done) return this.ok(result.message);

    // The message is the file's path or the provider's error text, so the
    // artifact line is added only when it is a path that exists.
    const finished = result.message.trim();
    const isFile =
      path.isAbsolute(finished) &&
      !finished.includes("\n") &&
      this.fileExists(finished);

    return this.ok(
      isFile
        ? `Done. ${modelPath(finished)}\n${artifactPathLine(finished)}`
        : `Done. ${result.message}`
    );
  }

  /**
   * See ToolDefinition.ready. An instance method because messaging readiness
   * lives on the gateway.
   */
  private isToolConfigured(definition: ListedTool): boolean {
    if ("surface" in definition) return definition.ready?.() ?? true;
    if (definition.hidden === true) {
      return (this.options.messaging?.runningPlatforms().length ?? 0) > 0;
    }
    if (definition.botNumber === true)
      return this.options.botNumber?.()?.linked() === true;
    // No Discord tools on a machine that never connected Discord.
    if (definition.platform != null)
      return (
        this.options.messaging
          ?.runningPlatforms()
          .includes(definition.platform) ?? false
      );
    return definition.ready?.() ?? true;
  }

  /** Whether `tools/list` shows an app tool to an app caller. */
  isListed(name: string, enabled: Set<string>, forBot: boolean): boolean {
    const definition = agentTool(name);
    return definition != null && this.isListedTool(definition, enabled, forBot);
  }

  private isListedTool(
    definition: ListedTool,
    enabled: Set<string>,
    forBot: boolean,
    callerSession?: string
  ): boolean {
    if ("surface" in definition)
      return (
        isToolEnabled(definition, enabled) &&
        this.isToolConfigured(definition) &&
        (definition.offered?.(this.hostCapabilities(callerSession)) ?? true)
      );
    if (definition.hidden === true) return false;
    const forSession = this.isSessionTool(definition, callerSession);
    return (
      (isToolEnabled(definition, enabled) ||
        (forBot && definition.botAlways === true) ||
        forSession) &&
      this.isToolConfigured(definition) &&
      (forBot || forSession || definition.botsOnly !== true) &&
      (definition.offered?.(this.hostCapabilities(callerSession)) ?? true)
    );
  }

  /** For tests and diagnostics. */
  listedToolNames(forBot = false): string[] {
    const enabled = this.options.enabledToolsets();
    return AGENT_TOOLS.map((definition) => definition.name).filter((name) =>
      this.isListed(name, enabled, forBot)
    );
  }

  // ── Messaging ────────────────────────────────────────────────────────────

  /** No internet on this computer, as the connectivity owner says. */
  internetDown(): boolean {
    return this.options.internetDown?.() === true;
  }

  private messagingSetupHint(): ToolResult {
    return this.err(
      "No messaging platform is connected. Connect WhatsApp, Telegram or Discord from Settings → Connectors first."
    );
  }

  /**
   * The refusal to hand back, or null when the platform is linked. Judged by
   * `livePlatforms`, not `runningPlatforms`: a phone that unlinks leaves the
   * connector in place waiting for a fresh QR.
   */
  private notLinked(platform: MessagingPlatformId): ToolResult | null {
    const messaging = this.options.messaging;
    const live =
      messaging?.livePlatforms?.() ?? messaging?.runningPlatforms() ?? [];

    if (live.includes(platform)) return null;
    // Offline is the internet's, never the link's: no Connect card.
    if (this.internetDown()) return this.err(offlineChatApp(platform));

    // Named, never a generic "no messaging is set up": the agent must tell
    // "WhatsApp is down" from "you have no platforms".
    return this.err(
      `${platform} is not connected right now, so nothing was sent. ` +
        "It may be linking or waiting for a QR scan. Do not retry, do not " +
        "send the user to Settings, and do not ask them for the number: " +
        `call connect_connector with service "${platform}": it puts a ` +
        "Connect card in front of the user right here, without waiting."
    );
  }

  async sendChatMessage(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const messaging = this.options.messaging;
    if (messaging == null || messaging.runningPlatforms().length === 0)
      return this.messagingSetupHint();

    const platform = String(args.platform ?? "").trim();
    const to = String(args.to ?? "").trim();
    const message = String(args.message ?? "");
    const attachmentPath = String(args.attachment_path ?? "").trim();

    if (!isMessagingPlatformId(platform))
      return this.err(`Unknown platform "${platform}".`);
    // The app sends the run's answer to the user's own chat: once, not twice.
    // A file still goes: the app's delivery carries only the words.
    if (
      callerSession != null &&
      attachmentPath.length === 0 &&
      this.options.routineDeliversToSelf?.(callerSession, platform) === true &&
      isOwnChatTarget(
        to,
        (messaging.selfChats?.() ?? []).find(
          (self) => selfLaneOf(self.platform) === selfLaneOf(platform)
        )?.chatId ?? null
      )
    )
      return this.ok(
        "Not sent: the app delivers your final answer to the user's own chat, word for word. Put what you meant to send in your answer instead."
      );
    if (callerSession != null)
      this.options.noteRoutinePlatform?.(callerSession, platform);
    // The platform being addressed, not "some platform is up". "me" is not
    // one lane: the gateway finds any path to the user's own chat, or owes it.
    const toSelf = isSelfName(to) && attachmentPath.length === 0;
    // A chat app that is not up: whether the internet is, asked fresh.
    if (
      !toSelf &&
      !(messaging.livePlatforms?.() ?? messaging.runningPlatforms()).includes(
        platform
      )
    )
      await this.options.refreshConnectivity?.();
    // Offline: the link is fine and nothing can go; a linked chat app keeps
    // the words and sends them once, by itself, when the internet is back.
    if (this.internetDown() && !toSelf) {
      if (to.length === 0) return this.err('"to" is required.');
      if (
        attachmentPath.length > 0 ||
        messaging.queueSend == null ||
        messaging.wasLinked?.(platform) !== true
      )
        return this.ok(offlineChatApp(platform));
      if (message.trim().length === 0) return this.err("There is no message.");
      messaging.queueSend(
        platform,
        to,
        message,
        callerSession != null
          ? (this.options.threadIdForSession?.(callerSession) ?? null)
          : null
      );
      if (callerSession != null)
        this.options.noteRoutinePlatform?.(callerSession, platform);
      return this.ok(QUEUED_OFFLINE);
    }
    const unavailable = toSelf ? null : this.notLinked(platform);
    if (unavailable != null) return unavailable;
    if (to.length === 0) return this.err('"to" is required.');
    if (attachmentPath.length === 0 && message.trim().length === 0)
      return this.err("There is no message.");

    // A routine's fire reaches each person once, whatever its runs decide.
    const fire =
      callerSession != null
        ? (this.options.routineFireForSession?.(callerSession) ?? null)
        : null;
    const guard =
      fire != null && callerSession != null
        ? { fire, session: callerSession }
        : null;
    const sent = `${attachmentPath}\u0000${message}`;
    if (guard != null) {
      const repeat = this.routineSends.repeat(
        guard.fire,
        platform,
        to,
        guard.session,
        sent
      );
      // Skipped, not failed: the person already has this one.
      if (repeat != null) return this.ok(repeat);
    }
    const noteSent = (): void => {
      if (guard != null)
        this.routineSends.record(guard.fire, platform, to, guard.session, sent);
    };

    if (attachmentPath.length > 0) {
      if (messaging.sendFile == null)
        return this.err("Sending files is not wired up in this build.");
      let size: number;
      try {
        size = fs.statSync(attachmentPath).size;
      } catch {
        return this.err(`No file at ${attachmentPath}.`);
      }
      if (size > MAX_ATTACHMENT_BYTES)
        return this.err(
          `That file is ${Math.round(size / 1024 / 1024)}MB; the limit is ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB.`
        );
      await messaging.sendFile(
        platform,
        to,
        attachmentPath,
        message.trim().length > 0 ? message : undefined
      );
      noteSent();

      return this.ok(`Sent the file to ${to} on ${platform}.`);
    }

    const fromBotId =
      callerSession != null
        ? (this.options.botIdForSession?.(callerSession) ?? undefined)
        : undefined;
    let result: Awaited<ReturnType<typeof messaging.send>>;
    try {
      result = await messaging.send(platform, to, message, fromBotId);
    } catch (error) {
      if (!this.internetDown()) throw error;
      // Refused before it began: nothing went, so it is kept and goes once.
      if (error instanceof LinkDownError && messaging.queueSend != null) {
        messaging.queueSend(
          platform,
          to,
          message,
          callerSession != null
            ? (this.options.threadIdForSession?.(callerSession) ?? null)
            : null
        );
        noteSent();
        return this.ok(QUEUED_OFFLINE);
      }
      noteSent();
      return this.ok(MAYBE_SENT_OFFLINE);
    }
    noteSent();
    const went = typeof result === "object" ? result : null;

    if (went != null && went.queued && this.internetDown())
      return this.ok(QUEUED_OFFLINE);
    if (went != null && went.queued && went.firstMessageApp != null)
      return this.ok(
        `Queued, not delivered: ${went.firstMessageApp} will not let the bot message the user until they message the bot there once. ` +
          "The app has told them how; it goes by itself, once, when they do. " +
          "Do not send it again and do not say it was delivered or that it should be in their messages."
      );
    if (went != null && went.queued)
      return this.ok(
        "Queued: no chat app reaches the user right now, so it goes by itself, once, as soon as one is back. " +
          "Do not send it again and do not say it was delivered; if you tell the user anything, say it is queued."
      );
    if (went != null && went.downApp != null)
      return this.ok(
        `Sent to the user's own chat on ${went.platform}: ${went.downApp} could not carry it right now, ` +
          "so it went there with a line saying so. Do not send it again."
      );
    if (went != null && went.platform !== platform)
      return this.ok(`Sent to ${to} on ${went.platform}.`);
    return this.ok(`Sent to ${to} on ${platform}.`);
  }

  /**
   * `send_to_whatsapp`: the server sends it through its gate, or says why
   * not, and the result is that answer: never "sent" for what did not go.
   */
  async sendToWhatsApp(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const botNumber = this.options.botNumber?.() ?? null;
    if (botNumber == null || callerSession == null)
      return this.err(
        "Not sent: WhatsApp through AbacusAI Bot's number is not available in this chat."
      );
    const message = String(args.message ?? "").trim();
    const ref = typeof args.media === "string" ? args.media.trim() : "";
    let media: Extract<ResolvedMedia, { ok: true }> | null = null;
    if (ref.length > 0) {
      const parsed = parseSendMedia({ media: ref, caption: message });
      if (parsed.ok === false) return this.err(`Not sent: ${parsed.reason}`);
      const resolved = botNumber.resolveMedia(ref, callerSession);
      if (resolved.ok === false)
        return this.err(`Not sent: ${resolved.reason}`);
      media = resolved;
    } else if (message.length === 0)
      return this.err("Not sent: there is no message.");
    else if (message.length > MAX_BOT_NUMBER_TEXT)
      return this.err(
        `Not sent: the message is too long (${message.length} characters, at most ${MAX_BOT_NUMBER_TEXT}). Shorten it.`
      );
    const outcome = await botNumber.notify(message, media);
    if (outcome.sent === true) return this.ok("Sent to the user's WhatsApp.");
    if (outcome.unconfirmed === true)
      return this.ok(
        `Unconfirmed: ${outcome.reason}. Do not send it again unless the user says it did not arrive, and do not tell them it failed.`
      );
    return this.err(
      `Not sent: ${outcome.reason}. Tell the user in one short line, in their language, and give them the content here instead. Never say it was sent.`
    );
  }

  /**
   * List the catalog, connected or not, so the agent can name what it lacks;
   * or ask, which never waits on the user. The ask resolves display names as
   * well as ids, forgivingly: Gmail's id is `gmailuser`, and any name the tool
   * can print the model may ask for. Facts only: each chat surface words the
   * outcome (tools/connectors.ts, tools/phone/connectors.ts). `card` puts a
   * Connect card up in the app beside the link, for a surface that has one.
   * `services` (service keys) limits which account services it links; one
   * already connected still answers as connected.
   */
  async connectConnectorOutcome(
    args: Record<string, unknown>,
    callerSession: string | undefined,
    options: { card: boolean; services?: readonly string[] }
  ): Promise<ConnectOutcome> {
    const connectors = this.options.connectors;
    if (connectors == null) return { code: "no_connectors" };

    // A caller with no conversation gets no card: putting it "wherever the
    // user is" lands a bot's ask in a stranger's session. It still gets a link.
    const conversationKey =
      callerSession == null || !options.card
        ? null
        : (this.options.conversationKeyForSession?.(callerSession) ?? null);

    const statuses = await connectors.list();
    const statusOf = (connector: Connector): ConnectorStatus =>
      statuses[connector.id] ?? { state: "available" };
    const named = (item: Connector) => ({ id: item.id, name: item.name });

    const asked = String(args.service ?? "").trim();

    if (asked.length === 0)
      return {
        code: "list",
        entries: CONNECTORS.map((connector) => ({
          connector,
          status: statusOf(connector),
        })),
      };

    const resolved = resolveConnector(asked);
    if ("ambiguous" in resolved)
      return {
        code: "ambiguous",
        asked,
        options: resolved.ambiguous.map(named),
      };
    const match = resolved.match;
    if (match == null)
      return { code: "unknown", asked, options: CONNECTORS.map(named) };

    const status = statusOf(match);

    if (status.state === "connected")
      return {
        code: "connected",
        name: match.name,
        kind: match.kind,
        ...(match.kind === "platform" && match.via != null
          ? { via: match.via }
          : {}),
        ...(status.account != null && status.account.length > 0
          ? { account: status.account }
          : {}),
        ...(status.botNumber === true ? { botNumber: true } : {}),
        ...(match.kind === "messaging" ? { platform: match.platform } : {}),
      };

    // No internet: a chat app cannot link now, and one already linked is
    // only paused. No Connect card, no QR. Asked fresh, before any card.
    if (match.kind === "messaging") await this.options.refreshConnectivity?.();
    if (match.kind === "messaging" && this.internetDown())
      return {
        code: "offline",
        name: match.name,
        linked: this.options.messaging?.wasLinked?.(match.platform) === true,
      };

    if (
      match.kind === "platform" &&
      options.services != null &&
      !options.services.includes(match.service)
    )
      return { code: "not_here", name: match.name };

    if (status.state === "unavailable")
      return {
        code: "unavailable",
        name: match.name,
        reason:
          status.reason === "not-signed-in" ||
          status.reason === "not-offered" ||
          status.reason === "other-os"
            ? status.reason
            : "unreachable",
      };

    // A bot connecting a chat app is the default for the app's own chat.
    const claimant =
      match.kind === "messaging" && callerSession != null
        ? (this.options.botIdForSession?.(callerSession) ?? null)
        : null;
    if (match.kind === "messaging" && claimant != null)
      this.options.messaging?.claimSelfLane?.(match.platform, claimant);

    // Nothing here waits for the user: the call answers at once, a card (in
    // the app) and a link (anywhere) do the connecting, and the chat that
    // asked is told when it lands.
    const link =
      match.kind !== "messaging"
        ? await connectors.link(match.id, callerSession ?? null)
        : null;
    // A bundle's members already connected are no part of this link, and are
    // never watched: one already connected would read as this link landing.
    const already = new Set(
      (link?.connectorIds ?? [])
        .filter((id) => statuses[id]?.state === "connected")
        .concat(link?.connectedIds ?? [])
    );
    const asking = (link?.connectorIds ?? [match.id]).filter(
      (id) => !already.has(id)
    );
    // Every connector the link covers is already connected: it can only
    // reconnect them, and only the link's own completion says it landed.
    const reconnect = link != null && asking.length === 0;
    if (conversationKey != null)
      connectors.show({
        connectorId: match.id,
        label: match.name,
        conversationKey,
        ...(typeof args.reason === "string" && args.reason.length > 0
          ? { reason: args.reason }
          : {}),
        ...(link?.expiresAt != null ? { expiresAt: link.expiresAt } : {}),
      });
    connectors.watch({
      connectorIds: reconnect ? link.connectorIds : asking,
      sessionId: callerSession ?? null,
      ...(link != null ? { url: link.url } : {}),
      ...(link?.requestId != null ? { requestId: link.requestId } : {}),
      ...(link?.expiresAt != null ? { expiresAt: link.expiresAt } : {}),
      ...(reconnect ? { byLinkOnly: true } : {}),
    });
    const routine =
      callerSession != null &&
      this.options.routineFireForSession?.(callerSession) != null;
    if (link == null)
      return {
        code: "no_link",
        name: match.name,
        kind: match.kind,
        card: conversationKey != null,
        routine,
      };
    const nameOf = (id: string): string =>
      CONNECTORS.find((item) => item.id === id)?.name ?? id;
    const expiry = link.expiresAt != null ? { expiresAt: link.expiresAt } : {};
    if (reconnect)
      return {
        code: "reconnect",
        names: link.connectorIds.map(nameOf),
        url: link.url,
        ...expiry,
      };
    return {
      code: "link",
      asking: asking.map(nameOf),
      already: [...already].map(nameOf),
      url: link.url,
      routine,
      ...expiry,
    };
  }

  /**
   * Drop one connector. A chat app is switched off only for a surface that
   * allows it (`chatApps`); the outcome is facts, worded per surface.
   */
  async disconnectConnectorOutcome(
    args: Record<string, unknown>,
    options: { chatApps: boolean }
  ): Promise<DisconnectOutcome> {
    const asked = String(args.service ?? "")
      .trim()
      .toLowerCase();
    if (asked.length === 0) return { code: "required" };

    const resolved = resolveConnector(asked);
    if ("ambiguous" in resolved)
      return {
        code: "ambiguous",
        asked,
        options: resolved.ambiguous.map((item) => ({
          id: item.id,
          name: item.name,
        })),
      };
    const match = resolved.match;
    if (match == null) return { code: "unknown", asked };

    // The same lever as the card in Settings, so "off" means one thing.
    if (match.kind === "messaging") {
      // The link to AbacusAI Bot's number is the user's to undo, in the app.
      const linkedToBotNumber =
        (await this.options.connectors?.list())?.[match.id]?.botNumber === true;
      if (!options.chatApps || linkedToBotNumber)
        return { code: "platform_off", name: match.name };
      const disable = this.options.messaging?.disablePlatform;
      if (disable == null) return { code: "no_messaging" };
      await disable(match.platform);
      return { code: "disconnected", name: match.name, kind: match.kind };
    }

    const connectors = this.options.connectors;
    if (connectors?.disconnect == null) return { code: "no_connectors" };

    const statuses = await connectors.list();
    if (statuses[match.id]?.state !== "connected")
      return { code: "not_connected", name: match.name };

    const error = await connectors.disconnect(match.id);
    if (error != null) return { code: "failed", error };
    return { code: "disconnected", name: match.name, kind: match.kind };
  }

  /** take_chat_app_messages: the calling bot gets the user's own chat on an app. */
  takeChatAppMessages(
    args: Record<string, unknown>,
    callerSession?: string
  ): ToolResult {
    const app = String(args.app ?? "")
      .trim()
      .toLowerCase();
    if (!(HOME_CHANNELS as readonly string[]).includes(app))
      return this.err(
        `Unknown app "${app}". Use "whatsapp", "telegram" or "discord".`
      );
    const botId =
      callerSession != null
        ? (this.options.botIdForSession?.(callerSession) ?? null)
        : null;
    if (botId == null)
      return this.err(
        "Not changed: only a bot's own chat can take the user's chat-app messages. Tell the user to ask the bot they want, in that bot's chat."
      );
    const setHomeBot = this.options.messaging?.setHomeBot;
    if (setHomeBot == null)
      return this.err("Chat apps are not available in this build.");
    setHomeBot(app as HomeChannel, botId);
    return this.ok(
      `Done: what the user types in their own ${HOME_CHANNEL_NAMES[app as HomeChannel]} chat now comes to you, here. Tell them so in one short line, in their language.`
    );
  }

  /**
   * A bot with a request to another bot open or made in the last day, or
   * one from another bot answered in the last day.
   */
  private hasRecentBotRequests(callerSession?: string): boolean {
    const botId = this.callerBot(callerSession);
    const asks = this.options.botAsks?.asks;
    if (botId == null || asks == null) return false;
    const recent = (ask: BotAskRecord | undefined): boolean =>
      ask != null &&
      (isOpenAsk(ask) || Date.now() - ask.createdAt < 24 * 60 * 60_000);
    return recent(asks.list(botId, 1)[0]) || recent(asks.received(botId, 1)[0]);
  }

  /** Starts the ask and returns at once; the answer comes later as a note. */
  askBot(botName: string, request: string, callerSession?: string): ToolResult {
    return this.sendToBot("ask", botName, request, callerSession);
  }

  /** Passes the user's task on and returns at once; the report comes later. */
  giveTaskToBot(
    botName: string,
    task: string,
    callerSession?: string
  ): ToolResult {
    return this.sendToBot("task", botName, task, callerSession);
  }

  private sendToBot(
    kind: "ask" | "task",
    botName: string,
    text: string,
    callerSession?: string
  ): ToolResult {
    const askerId = this.callerBot(callerSession);
    if (askerId == null || callerSession == null)
      return this.err("Only a bot can send another bot a request.");
    const host = this.options.botAsks;
    if (host == null) return this.err("Bots cannot ask each other here.");
    const field = kind === "task" ? "task" : "request";
    if (text.trim().length === 0)
      return this.err(`Say what the other bot should do in \`${field}\`.`);
    if (text.length > MAX_BOT_REQUEST_CHARS)
      return this.err(
        `Keep the ${field} under ${MAX_BOT_REQUEST_CHARS} characters: the brief, not the whole conversation.`
      );
    const found = resolveBotByName(host.bots(), botName, askerId);
    if ("error" in found) return this.err(found.error);
    const started = (kind === "task" ? host.asks.give : host.asks.ask)(
      askerId,
      callerSession,
      found.bot.id,
      text.trim()
    );
    if ("error" in started) return this.err(started.error);
    return this.ok(
      (kind === "task" ? taskStartedText : askStartedText)(
        found.bot,
        started.ask.id,
        started.behind,
        found.bot.model
      )
    );
  }

  /** The caller's requests and where each stands, or one's full answer. */
  checkBotAnswers(id: string, callerSession?: string): ToolResult {
    const askerId = this.callerBot(callerSession);
    if (askerId == null) return this.err("Only a bot sends requests to bots.");
    const host = this.options.botAsks;
    if (host == null) return this.err("Bots cannot ask each other here.");
    const botNamed = (botId: string): { name: string; title: string } =>
      host.bots().find((bot) => bot.id === botId) ?? {
        name: "a deleted bot",
        title: "",
      };
    const nameOf = (ask: BotAskRecord): { name: string; title: string } =>
      botNamed(ask.targetId);
    if (id.trim().length > 0) {
      const ask = host.asks.get(askerId, id);
      if (ask == null) return this.err(`You have no request ${id.trim()}.`);
      // One made to the caller: its own words, whole (the note is a gist).
      if (ask.targetId === askerId)
        return this.ok(
          `${botNamed(ask.askerId).name} ${ask.kind === "task" ? "passed you the user's task" : "asked you"} (${ask.id}):\n${ask.request}\n\nYou ${ask.kind === "task" ? "reported" : "answered"}:\n${ask.answer ?? ""}`
        );
      if (ask.status === "answered") {
        if (callerSession != null)
          host.asks.answerRead?.(callerSession, ask.id);
        return this.ok(wrapBotAnswer(nameOf(ask), ask.answer ?? ""));
      }
      // Checked right after it went: say nothing to the user about it yet.
      // Bots checked at once and sent "still waiting" to a chat app, where
      // each such line is a message of its own.
      const justSent = Date.now() - ask.createdAt < JUST_SENT_MS;
      return this.ok(
        ask.status === "failed"
          ? `Request ${ask.id} failed: ${ask.error ?? "no reason given"}`
          : ask.status === "cancelled"
            ? `Request ${ask.id} was cancelled.`
            : justSent
              ? `Request ${ask.id} went ${Math.round((Date.now() - ask.createdAt) / 1000)} seconds ago and is being answered. Its answer comes as a note by itself: do not tell the user it is still waiting, and do not check again.`
              : `Request ${ask.id} is not answered yet; its answer will come as a note.`
      );
    }
    const asks = host.asks.list(askerId);
    const received = host.asks.received(askerId);
    if (asks.length === 0 && received.length === 0)
      return this.ok("You have not asked any bot yet, and none has asked you.");
    const ago = (at: number): string => {
      const minutes = Math.max(0, Math.round((Date.now() - at) / 60_000));
      return minutes < 60
        ? `${minutes} min ago`
        : `${Math.round(minutes / 60)} h ago`;
    };
    const where = (ask: BotAskRecord): string =>
      ask.status === "queued"
        ? "waiting its turn"
        : ask.status === "running"
          ? "being answered now"
          : ask.status === "answered"
            ? "answered: pass its id to read the answer"
            : ask.status === "failed"
              ? `failed: ${ask.error ?? "no reason given"}`
              : "cancelled";
    const mine = asks.map(
      (ask) =>
        `- ${ask.kind === "task" ? "task" : "request"} ${ask.id} to ${nameOf(ask).name}, ${ago(ask.createdAt)}: "${requestGist(ask.request)}" (${where(ask)})`
    );
    const toMe = received.map(
      (ask) =>
        `- ${ask.kind === "task" ? "task" : "request"} ${ask.id} from ${botNamed(ask.askerId).name}, ${ago(ask.createdAt)}: "${requestGist(ask.request)}" (you ${ask.kind === "task" ? "reported" : "answered"}: pass its id to read both in full)`
    );
    return this.ok(
      [
        ...(mine.length > 0 ? ["Your requests to other bots:", ...mine] : []),
        ...(mine.length > 0 && toMe.length > 0 ? [""] : []),
        ...(toMe.length > 0
          ? ["Requests other bots made to you:", ...toMe]
          : []),
      ].join("\n")
    );
  }

  cancelBotAsk(id: string, callerSession?: string): ToolResult {
    const askerId = this.callerBot(callerSession);
    if (askerId == null) return this.err("Only a bot sends requests to bots.");
    const host = this.options.botAsks;
    if (host == null) return this.err("Bots cannot ask each other here.");
    if (id.trim().length === 0) return this.err("Give the request's id.");
    const result = host.asks.cancel(askerId, id);
    return "error" in result ? this.err(result.error) : this.ok(result.ok);
  }

  /**
   * What this bot has been doing in its other conversations, from the tail of
   * each owned agent log; the calling conversation is already in context.
   */
  myActivity(callerSession?: string): ToolResult {
    const botId =
      callerSession != null
        ? (this.options.botIdForSession?.(callerSession) ?? null)
        : null;
    if (botId == null)
      return this.err("Only a bot's own chat can ask for its activity.");
    const chats = (this.options.ownActivity?.(botId) ?? []).filter(
      (chat) => chat.sessionId !== callerSession
    );
    if (chats.length === 0)
      return this.ok(
        "No other conversations yet: everything you have done is in this one."
      );

    const sections: string[] = [];
    for (const chat of chats.slice(0, 6)) {
      const asker = chat.askedBy;
      // Another bot's requests: never shown as the user's lines.
      const turns =
        asker == null
          ? readTranscriptTail(chat.file, 8)
          : readTranscriptTail(chat.file, 8, askLogLine);
      if (turns.length === 0) continue;
      sections.push(
        [
          asker == null
            ? `## ${chat.label}`
            : `## Your conversation with ${asker}, another of the user's bots (its requests, not the user's)`,
          ...turns.map((turn) =>
            asker == null
              ? `${turn.role}: ${turn.text}`
              : `${turn.role === "user" ? `${asker} (bot) asked` : "You answered"}: ${turn.text}`
          ),
        ].join("\n")
      );
    }
    return this.ok(
      sections.length === 0
        ? "Your other conversations have no recorded turns yet."
        : sections.join("\n\n")
    );
  }

  async listChats(args: Record<string, unknown>): Promise<ToolResult> {
    const messaging = this.options.messaging;
    if (messaging == null) return this.messagingSetupHint();

    const platforms = messaging.runningPlatforms();
    if (platforms.length === 0) return this.messagingSetupHint();

    // A platform still booting is waited for, not reported empty.
    await messaging.awaitReady?.();
    const starting = messaging.startingPlatforms?.() ?? [];
    const startingNote =
      starting.length > 0
        ? `\n\nStill starting: ${starting.join(", ")} (linked, and reading who the user is and the chat list). ` +
          "This finishes within a minute of launch. Try again in about twenty seconds; " +
          "do not tell the user nothing has synced or that they must message first."
        : "";

    const query = String(args.query ?? "").trim();
    const scopeArg = String(args.platform ?? "").trim();
    const scope = isMessagingPlatformId(scopeArg) ? scopeArg : undefined;
    if (args.only_unread === true && scope != null)
      return await this.listUnreadChats(scope);
    const listed =
      messaging.listChatsDetailed != null
        ? messaging.listChatsDetailed(
            query.length > 0 ? query : undefined,
            scope
          )
        : {
            rows: messaging.listChats(
              query.length > 0 ? query : undefined,
              scope
            ),
            hidden: {},
          };
    const rows = listed.rows;
    const hiddenEntries = Object.entries(listed.hidden).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === "number" && entry[1] > 0
    );
    const hiddenNote =
      hiddenEntries.length > 0
        ? "\n\nNot shown: " +
          hiddenEntries.map(([id, n]) => `${n} more on ${id}`).join(", ") +
          '. Pass a query, or platform: "<name>" to list one platform in full.'
        : "";
    const live = messaging.livePlatforms?.() ?? platforms;
    const down = platforms.filter((id) => !live.includes(id));
    // The header names what is actually up, not every started platform: the
    // model reads the header. The shared-bot lanes are spelled out so
    // "abacus_discord" is not read as the user's Discord.
    const connectedLine =
      live.length === 0
        ? "Connected platforms: none. Nothing is linked right now."
        : `Connected platforms: ${live.map(describePlatformForAgent).join(", ")}`;
    // Added to every answer for a platform started but not connected: its
    // address book is empty, which must read as "not linked", not "no
    // contacts".
    const downNote =
      down.length > 0
        ? `\n\nNot connected right now: ${down.join(", ")} (reconnecting or waiting to be linked again). ` +
          "Anything missing here may simply be out of reach until it is back; say so rather than " +
          "asking the user to supply it."
        : "";
    const selves = messaging.selfChats?.() ?? [];
    const selfRows = selves.map(
      (row) => `${row.platform}  ${row.chatId}  (the user, "me")`
    );

    // Linked but unable to say who as. Say so, or the model asks the user for
    // the number of the phone they just paired.
    const selfless = live.filter(
      (id) => !selves.some((row) => row.platform === id)
    );
    const selfNote =
      selfless.length > 0
        ? `\n\nWho the user is on ${selfless.join(", ")} is not known yet. ` +
          "Do not ask them for their own number or handle. Say you cannot " +
          "identify their own chat there yet, and offer to send to someone " +
          "named instead."
        : "";

    // An empty answer must say which kind of empty, or it reads as "your
    // query missed" and invites another search.
    if (rows.length === 0) {
      const known = query.length > 0 ? messaging.listChats().length : 0;

      if (known === 0 && starting.length > 0) {
        return this.ok(
          [
            connectedLine,
            "",
            ...(selfRows.length > 0 ? [...selfRows, ""] : []),
            "Nothing to list YET." + startingNote + downNote,
          ].join("\n")
        );
      }

      if (known === 0) {
        return this.ok(
          [
            connectedLine,
            "",
            ...(selfRows.length > 0 ? [...selfRows, ""] : []),
            "No chats yet. Nobody has messaged in and no address book has synced, so " +
              "there is nothing to search. Another query will not find anything: the " +
              "user has to be messaged first, or message in. On WhatsApp you can still " +
              "send to a phone number." +
              downNote +
              selfNote,
          ].join("\n")
        );
      }

      return this.ok(
        [
          connectedLine,
          "",
          ...(selfRows.length > 0 ? [...selfRows, ""] : []),
          `No contact matching "${query}", out of ${known} known. This searched chat ` +
            "NAMES only. If the user means a topic, a place, a thing or words " +
            'someone said ("taco bell", "the invoice"), that is a MESSAGE search: use ' +
            "the platform's read tool with `query`: it searches message content " +
            "through the platform's own search. Omit the query here to see every " +
            "name. On WhatsApp you can still send to a phone number, or by name to " +
            "someone in one of the user's groups who has no chat yet: the send finds " +
            "them, or says who is close." +
            downNote +
            selfNote,
        ].join("\n")
      );
    }

    // Every row names its `to` outright: a WhatsApp group's name IS its id,
    // and unlabeled it reads as "no usable id".
    return this.ok(
      [
        connectedLine,
        "",
        ...(selfRows.length > 0 ? [...selfRows, ""] : []),
        rows
          .map((row) =>
            row.chatId === row.name
              ? `${row.platform}  to: "${row.chatId}"`
              : `${row.platform}  to: "${row.chatId}"  (${row.name})`
          )
          .join("\n"),
        "",
        "Each row's `to: \"...\"` is the exact value for the platform's send and " +
          "read tools. On WhatsApp a contact's or group's name IS its " +
          "chat id; there is no other id to look for." +
          hiddenNote,
        downNote + selfNote,
      ]
        .join("\n")
        .trimEnd()
    );
  }

  async readChatMessages(args: Record<string, unknown>): Promise<ToolResult> {
    const messaging = this.options.messaging;
    if (messaging == null || messaging.runningPlatforms().length === 0)
      return this.messagingSetupHint();

    const platform = String(args.platform ?? "").trim();
    if (platform.length > 0 && !isMessagingPlatformId(platform))
      return this.err(`Unknown platform "${platform}".`);

    const chatId = String(args.chat_id ?? "").trim();
    const query = String(args.query ?? "").trim();
    const limit = typeof args.limit === "number" ? args.limit : undefined;
    await messaging.awaitReady?.(
      isMessagingPlatformId(platform) ? platform : undefined
    );
    if (args.only_unread === true && isMessagingPlatformId(platform))
      return await this.readUnreadMessages(platform, limit);
    const rows = await messaging.readMessages({
      ...(isMessagingPlatformId(platform) ? { platform } : {}),
      ...(chatId.length > 0 ? { chatId } : {}),
      ...(query.length > 0 ? { query } : {}),
      ...(limit != null ? { limit } : {}),
    });

    if (rows.length === 0) {
      // History is stored, so this reads fine while a platform is down, but
      // "nothing here" then has two causes and must name the right one.
      if (isMessagingPlatformId(platform) && this.notLinked(platform) != null)
        return this.ok(
          `Nothing stored for that chat, and ${platform} is not connected right now: ` +
            "anything newer than the last sync is out of reach until it is back. " +
            "Say so rather than asking the user to name the chat differently."
        );

      if (query.length > 0)
        return this.ok(
          `No message containing "${query}" was found. The platform's own ` +
            "search came back empty too, so a different wording of the same " +
            "thing may still match. Try a shorter or more distinctive word."
        );

      return this.ok(
        "No messages in that chat, or none I can read right now. Try naming the exact person or chat."
      );
    }

    return this.ok(
      rows
        .map(
          (row) =>
            `[${row.at}] ${row.platform} ${row.chatId} ${
              row.direction === "out" ? "me" : (row.userName ?? row.userId)
            }: ${row.text}`
        )
        .join("\n")
    );
  }

  /** Live from the platform: the phone's badges, or "cannot say right now". */
  private async fetchUnread(
    platform: MessagingPlatformId
  ): Promise<UnreadFetch> {
    const messaging = this.options.messaging;
    if (messaging?.unreadChats == null)
      return {
        ok: false,
        result: this.ok(
          `${platform} cannot report unread counts. List the chats and read the ones the user names instead.`
        ),
      };
    if (this.notLinked(platform) != null)
      return {
        ok: false,
        result: this.ok(
          `${platform} is not connected right now, so what is unread there is out of reach until it is back. Say so.`
        ),
      };
    try {
      const rows = await messaging.unreadChats(platform);
      if (rows == null)
        return {
          ok: false,
          result: this.ok(
            `${platform} cannot report unread counts. List the chats and read the ones the user names instead.`
          ),
        };
      return { ok: true, rows };
    } catch (error) {
      return {
        ok: false,
        result: this.ok(
          `Could not read what is unread on ${platform}: ${
            error instanceof Error ? error.message : String(error)
          } Tell the user, and offer to read a chat they name.`
        ),
      };
    }
  }

  private async listUnreadChats(
    platform: MessagingPlatformId
  ): Promise<ToolResult> {
    const unread = await this.fetchUnread(platform);
    if (unread.ok === false) return unread.result;
    if (unread.rows.length === 0)
      return this.ok(
        `No ${platform} chats have unread messages right now. The user is caught up.`
      );
    return this.ok(
      [
        `${platform} chats with unread messages (${unread.rows.length}):`,
        "",
        ...unread.rows.map(
          (row) =>
            `${platform}  to: "${row.chatId}"  (${describeUnread(row.unreadCount)})`
        ),
        "",
        "Read one with the platform's read tool and its `to:` value, or pass " +
          "`only_unread` there to read what is waiting in all of them.",
      ].join("\n")
    );
  }

  private async readUnreadMessages(
    platform: MessagingPlatformId,
    limit: number | undefined
  ): Promise<ToolResult> {
    const messaging = this.options.messaging;
    if (messaging == null) return this.messagingSetupHint();
    const unread = await this.fetchUnread(platform);
    if (unread.ok === false) return unread.result;
    if (unread.rows.length === 0)
      return this.ok(
        `No ${platform} chats have unread messages right now. The user is caught up.`
      );
    const chats = unread.rows.slice(0, UNREAD_CHATS_READ_CAP);
    const perChat = limit ?? UNREAD_PER_CHAT_DEFAULT;
    const sections: string[] = [];
    for (const chat of chats) {
      // A chat marked unread by hand has no count; show its newest few.
      const take = Math.min(
        perChat,
        chat.unreadCount > 0 ? chat.unreadCount : UNREAD_MARKED_PEEK
      );
      const rows = await messaging.readMessages({
        platform,
        chatId: chat.chatId,
        limit: take,
      });
      sections.push(
        [
          `- ${chat.name} (${describeUnread(chat.unreadCount)})`,
          ...(rows.length === 0
            ? ["  (nothing readable; the messages may be media only)"]
            : rows.map(
                (row) =>
                  `  [${row.at}] ${
                    row.direction === "out"
                      ? "me"
                      : (row.userName ?? row.userId)
                  }: ${row.text}`
              )),
        ].join("\n")
      );
    }
    const more =
      unread.rows.length > chats.length
        ? `\n\n${unread.rows.length - chats.length} more chat(s) have unread messages. List them with \`only_unread\` on the list tool and read them by name.`
        : "";
    return this.ok(sections.join("\n\n") + more);
  }

  /**
   * "Reply whenever X messages me" as one call. The user asking in the bot's
   * chat is the approval the pairing queue exists to collect.
   */
  autoReply(args: Record<string, unknown>, callerSession?: string): ToolResult {
    const messaging = this.options.messaging;
    const gateway = messaging?.autoReply;
    if (
      messaging == null ||
      gateway == null ||
      messaging.runningPlatforms().length === 0
    )
      return this.messagingSetupHint();

    const action = String(args.action ?? "");

    // Who is answered, worded once: status and every switch-on say the same.
    const answeredLine = (): string => {
      const status = gateway.status();
      const named =
        status.approved.length === 0
          ? "Answered: only the user's own chat; nobody else is allowed yet."
          : `Answered: the user's own chat, and ${status.approved
              .map(
                (row) =>
                  `${row.name} (${row.platform}${row.isGroup ? ", a group: everyone in it reads the replies" : ""})`
              )
              .join(", ")}.`;
      const anyone = status.answerPrivateChats
        ? " Also anyone who writes one to one (never a group)."
        : "";
      const waiting = status.pending
        .slice(-5)
        .map((row) => row.name)
        .join(", ");
      const reapprove = status.reapprove.map((row) => row.name).join(", ");
      return `${named}${anyone}${reapprove.length > 0 ? ` Approved by an older version and not answered until the user approves them again in the app: ${reapprove}.` : ""}${waiting.length > 0 ? ` Waiting for the user's approval, not answered: ${waiting}.` : ""}`;
    };

    if (action === "status") {
      const status = gateway.status();
      return this.ok(
        status.respondToInbound
          ? `Auto-reply is on${status.botId != null ? ", delivered to a bot's chat" : ""}. ${answeredLine()}`
          : `Auto-reply is off: only the user's own chat is answered. When on: ${answeredLine()}`
      );
    }

    if (action === "off") {
      gateway.disable();

      return this.ok(
        "Auto-reply is off. Incoming messages are still logged for reading; nobody gets answered. Allowed senders are kept for next time."
      );
    }

    // `botsOnly` already guarantees a calling bot; this is the belt.
    const botId =
      callerSession != null
        ? (this.options.botIdForSession?.(callerSession) ?? null)
        : null;
    if (botId == null)
      return this.err("auto_reply only works in a bot's own chat.");

    if (action === "allow_private_chats" || action === "stop_private_chats") {
      gateway.setAnswerPrivateChats(action === "allow_private_chats");
      return this.ok(answeredLine());
    }

    if (
      action !== "on" &&
      action !== "allow_sender" &&
      action !== "remove_sender"
    )
      return this.err(`Unknown action "${action}".`);

    const sender = String(args.sender ?? "").trim();
    if (sender.length === 0 && action !== "on")
      return this.err('A "sender" is required.');

    let resolved: SenderCandidate | null = null;

    if (sender.length > 0) {
      const running = messaging.runningPlatforms();
      const platformArg = String(args.platform ?? "").trim();

      if (platformArg.length > 0 && !isMessagingPlatformId(platformArg))
        return this.err(`Unknown platform "${platformArg}".`);

      const platform = isMessagingPlatformId(platformArg)
        ? platformArg
        : running.length === 1
          ? running[0]
          : undefined;
      if (platform == null)
        return this.err(
          `Several platforms are connected (${running.join(", ")}). Say which one the sender is on.`
        );

      const resolution = resolveSender(
        gateway.senderCandidates(platform),
        sender
      );

      if (resolution.kind === "none") {
        // The name may not have messaged in yet; naming who has gives the
        // retry something to land on.
        const recent = gateway
          .status()
          .pending.filter((row) => row.platform === platform)
          .slice(-5)
          .map((row) => row.name);
        const hint =
          recent.length > 0
            ? ` Senders who have messaged recently and are not yet allowed: ${recent.join(", ")}.`
            : "";

        return this.err(
          `Nobody matching "${sender}" on ${platform}. Have that person send one message and retry the same name, or ask the user for the exact contact name.${hint}`
        );
      }
      if (resolution.kind === "ambiguous")
        return this.err(
          `"${sender}" matches several people on ${platform}: ${resolution.candidates
            .map((row) => row.name)
            .join(", ")}. Ask the user which one they mean.`
        );

      resolved = resolution.candidate;
    }

    if (action === "remove_sender") {
      gateway.removeSender(resolved!);

      return this.ok(`${resolved!.name} will no longer be answered.`);
    }

    if (resolved != null) gateway.allowSender(resolved, botId);
    if (action === "on") gateway.enable(botId);

    const allowedLine =
      resolved != null
        ? `${resolved.name} will be answered in a separate conversation of their own. Everything written there is delivered to them, as the user. ${capabilityNote("auto-reply")} Gather the user's instructions for that sender now (tone, what not to say) and store them in memory. ${answeredLine()}`
        : answeredLine();

    return this.ok(
      action === "on"
        ? `Auto-reply is on. ${resolved == null ? `${capabilityNote("auto-reply")} ` : ""}${allowedLine}`
        : allowedLine
    );
  }

  // ── Paid-plan capabilities ───────────────────────────────────────────────

  async paidFeature(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    if (this.isPhoneCaller(callerSession)) return this.phoneHandoff(args);
    const feature = PAID_FEATURES.find(
      (entry) => entry.feature === args.feature
    );
    if (feature == null)
      return this.err(
        `Unknown feature. One of: ${PAID_FEATURES.map((entry) => entry.feature).join(", ")}.`
      );
    const tier = this.planTier();
    const place = paidFeaturePlace(feature);
    const listed = this.featureListed(
      feature.toolsets,
      this.options.enabledToolsets(),
      callerSession
    );
    const reply = this.paidFeatureReply(callerSession);
    // Only a chat app's reply mints a one-time upgrade link, tagged as the
    // chat apps' (channel): the app's reply stays in the chat, so it links the
    // bot's upgrade page, and the card brings its own.
    const plan =
      tier === "free" && !listed
        ? reply === "chat"
          ? await fetchBillingPlan(true, undefined, "channel")
          : await fetchBillingPlan(false)
        : null;
    const prompt =
      typeof args.prompt === "string" && args.prompt.trim().length > 0
        ? args.prompt
        : null;
    // Only the free plan's creative asks have steps. A call naming none is
    // answered as generate, as the app draws it: the card.
    const step = tier === "free" && args.step === "plan" ? "plan" : null;
    return paidFeatureResult(this, {
      feature,
      tier,
      place,
      listed,
      reply,
      plan,
      prompt,
      step,
    });
  }

  /**
   * The phone's `paid_feature`: everything the WhatsApp chat cannot do goes
   * to the ChatLLM app; a free (or unread) account hears the plan's pitch.
   */
  private async phoneHandoff(
    args: Record<string, unknown>
  ): Promise<ToolResult> {
    const feature = PHONE_HANDOFF_FEATURES.find(
      (entry) => entry.feature === args.feature
    );
    if (feature == null)
      return this.err(
        `Unknown feature. One of: ${PHONE_HANDOFF_FEATURES.map((entry) => entry.feature).join(", ")}.`
      );
    const tier = this.planTier();
    const plan =
      tier === "free" || tier === "unknown"
        ? await fetchBillingPlan(true, undefined, WHATSAPP_UPGRADE_SRC)
        : null;
    return phoneHandoffResult(this, { feature, tier, plan });
  }

  /** A chat app, the phone or a routine has no card to show: the reply carries the link. */
  private paidFeatureReply(callerSession?: string): PaidFeatureReply {
    if (this.isHeld(callerSession)) return "routine";
    if (this.isPhoneCaller(callerSession)) return "chat";
    const chatApp =
      this.isBotCaller(callerSession) &&
      !(
        callerSession != null &&
        this.options.isAppBotChat?.(callerSession) === true
      );
    return chatApp ? "chat" : "card";
  }

  // ── The app itself ───────────────────────────────────────────────────────

  /**
   * `hand_off_session`: the task moves to a new chat beside the caller's, on
   * the same folder, worktree, model and mode, and starts there now.
   */
  async handOffSession(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const title = typeof args.title === "string" ? args.title.trim() : "";
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (title === "" || prompt === "")
      return this.err(
        "Pass title and prompt: the new chat's name and its task."
      );
    if (callerSession == null || this.options.handOffSession == null)
      return this.err(
        "Handing work off works only in the user's own chat in the app. Do the work here."
      );
    const name = title.slice(0, HAND_OFF_TITLE_MAX);
    const started = await this.options.handOffSession(callerSession, {
      title: name,
      prompt,
    });
    if ("error" in started) return this.err(started.error);
    // The id goes first: the card reads the first `session:` of this text.
    return this.ok(
      `Started a new chat (session: ${started.sessionId}) on “${name}”. It runs on its own; the user follows it from the card here and the sidebar. Do not do that task here too.` +
        (started.sharedFolder
          ? " It works in this same folder at the same time: do not edit files it is working on."
          : " It works in a checkout of its own, made from this chat's last commit.")
    );
  }

  /**
   * `bot_help`: the app's state for the asked topic, read now. A part that
   * cannot be read is said as unreadable, never left for the model to guess.
   */
  async botHelp(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    const { topic, name } = botHelpRequest(args.topic, args.name);
    const needs = (wanted: string): boolean =>
      topic == null || topic === wanted;
    const phone = this.isPhoneCaller(callerSession);
    const card =
      !phone &&
      (!this.isBotCaller(callerSession) ||
        (callerSession != null &&
          this.options.isAppBotChat?.(callerSession) === true));
    const routines = this.options.routines;
    const hostedRunner =
      routines?.hostedOnly?.() === true ||
      routines?.defaultRunner() === "hosted";
    const connectorsNeeded =
      needs("connectors") || needs("chat_apps") || needs("capabilities");
    const [connectors, models] = await Promise.all([
      connectorsNeeded
        ? this.connectConnectorOutcome({}, callerSession, { card: false })
            .then((outcome) =>
              outcome.code === "list" ? outcome.entries : null
            )
            .catch(() => null)
        : Promise.resolve(null),
      needs("models") && this.options.models != null
        ? this.options.models().catch(() => null)
        : Promise.resolve(null),
    ]);
    return botHelpResult(this, {
      topic,
      name,
      hosted: onWebHost(),
      tier: this.planTier(),
      card,
      phone,
      planName: this.options.planName?.() ?? null,
      runner: hostedRunner ? "hosted" : "local",
      routinesFullAccess: this.options.routinesFullAccess?.() === true,
      routines: needs("routines")
        ? {
            local: listJobs().length,
            hosted: routines?.hosted.list().length ?? 0,
          }
        : null,
      connectors,
      models,
      providers: modelProviders(hasCredential),
      bots: this.options.bots?.() ?? [],
      enabledToolsets: this.options.enabledToolsets(),
      withheldFeatures: this.hostCapabilities().withheldFeatures,
      tools: new Set(this.listTools(callerSession).map((tool) => tool.name)),
      chatApps: this.linkedChatApps(connectors),
    });
  }

  /**
   * Which chat apps' own chats are linked: each app's self lane (Telegram and
   * Discord go through the shared Abacus AI bot), or on the web WhatsApp
   * through AbacusAI Bot's own number.
   */
  private linkedChatApps(
    connectors: ReadonlyArray<{
      connector: Connector;
      status: { state: string; botNumber?: boolean };
    }> | null
  ): Partial<Record<HomeChannel, boolean>> | null {
    if (onWebHost()) {
      if (connectors == null) return null;
      const whatsapp = connectors.find(
        (entry) => entry.connector.id === "messaging-whatsapp"
      );
      return { whatsapp: whatsapp?.status.botNumber === true };
    }
    const messaging = this.options.messaging;
    if (messaging == null) return null;
    const live = (messaging.livePlatforms ?? messaging.runningPlatforms)();
    return Object.fromEntries(
      HOME_CHANNELS.map((app) => [app, live.includes(SELF_LANE_FOR_APP[app])])
    );
  }

  // ── Integrations ─────────────────────────────────────────────────────────

  async xSearch(args: Record<string, unknown>): Promise<ToolResult> {
    if (!xSearchReady()) return this.err(xSearchSetupHint);

    const query = String(args.query ?? "").trim();

    if (query.length === 0) return this.err("A query is required.");

    return this.ok(await xSearch(query));
  }

  async homeAssistant(
    name: string,
    args: Record<string, unknown>
  ): Promise<ToolResult> {
    if (!homeAssistantReady()) return this.err(homeAssistantSetupHint);

    if (name === "ha_list_entities") {
      const filter = typeof args.filter === "string" ? args.filter : undefined;

      return this.ok(await haListEntities(filter));
    }

    if (name === "ha_get_state") {
      const entityId = String(args.entity_id ?? "").trim();

      if (entityId.length === 0) return this.err("An entity_id is required.");

      return this.ok(await haGetState(entityId));
    }

    if (name === "ha_list_services") {
      const domain = typeof args.domain === "string" ? args.domain : undefined;

      return this.ok(await haListServices(domain));
    }

    const domain = String(args.domain ?? "").trim();
    const service = String(args.service ?? "").trim();

    if (domain.length === 0 || service.length === 0)
      return this.err("Both domain and service are required.");

    const entityId =
      typeof args.entity_id === "string" ? args.entity_id : undefined;
    const data =
      args.data != null && typeof args.data === "object"
        ? (args.data as Record<string, unknown>)
        : undefined;

    return this.ok(await haCallService(domain, service, entityId, data));
  }

  // ── Result helpers ───────────────────────────────────────────────────────

  async servers(
    tool: string,
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    if (this.options.servers == null)
      return this.err("Servers are not available here.");
    try {
      return this.ok(await this.options.servers(tool, args, callerSession));
    } catch (error) {
      return this.err((error as Error).message);
    }
  }

  async githubFix(
    args: Record<string, unknown>,
    callerSession?: string
  ): Promise<ToolResult> {
    if (this.options.githubFix == null)
      return this.err("GitHub fixes are not available here.");
    const eventId =
      typeof args.event_id === "string" && args.event_id.trim().length > 0
        ? args.event_id.trim()
        : null;
    const answer = await this.options.githubFix(eventId, callerSession);
    return answer.ok ? this.ok(answer.text) : this.err(answer.text);
  }

  routineOfferClosed(): boolean {
    return this.options.routineOfferClosed?.() === true;
  }

  planCardFor(sessionId: string | undefined): boolean {
    return sessionId != null && this.options.planCard?.(sessionId) === true;
  }

  ok(text: string): ToolResult {
    return { content: [{ type: "text", text }] };
  }

  err(text: string): ToolResult {
    return { content: [{ type: "text", text }], isError: true };
  }
}
