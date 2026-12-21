import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
/**
 * Composition root for the desktop services: constructs them, wires their
 * callbacks and routes handler requests. Substantive behavior lives in
 * `services/`.
 */
import os from "node:os";
import path from "path";

import type { ChannelCapabilities } from "@abacus-ai/agent/channel";
import { fetchGithubConnectorToken } from "@abacus-ai/agent/github-connector-token";
import { HOSTED_LOCAL_TOOLS_ENV } from "@abacus-ai/agent/hosted-local-tools";
import { modelPath } from "@abacus-ai/agent/model-path";
import type { UnattendedPolicy } from "@abacus-ai/agent/tool-policy";
import {
  readUserLanguage,
  resolveReplyLanguage,
} from "@abacus-ai/agent/user-language";
import {
  ownWords,
  pastedTextKey,
  visibleUserText,
} from "@abacus-ai/agent/user-text";
import { WORKSPACE_FOLDERS_ENV } from "@abacus-ai/agent/workspace-folders";
import {
  connectorById,
  connectorForService,
} from "@abacus-ai/connectors/registry";
import {
  AgentMode,
  AgentStatus,
  type DesktopEvent,
  type BotTaskTag,
  type SessionActionResult,
  type UserTextTags,
} from "@abacus-ai/contract/agent-types";
import { FREE_LIMIT_PREFIX } from "@abacus-ai/contract/billing-plan";
import type {
  BotChangeNotice,
  Bot,
  BotChatHandle,
  BotCreateInput,
  BotUpdateInput,
} from "@abacus-ai/contract/bots";
import type { HomeChannel } from "@abacus-ai/contract/bots";
import {
  CHECK_IN_PROMPT,
  missionForCheckIn,
} from "@abacus-ai/contract/bots/check-in";
import type {
  Channel,
  ChannelSummary,
  ChannelThread,
} from "@abacus-ai/contract/channels";
import type { NotificationMetadata } from "@abacus-ai/contract/contract";
import { withoutRoutineDone } from "@abacus-ai/contract/contract/ai";
import {
  checkoutKey,
  type GitDiffResult,
} from "@abacus-ai/contract/contract/checkout";
import {
  GITHUB_WATCH_MAX_REPOS,
  type GithubWatchConfig,
  type GithubWatchEvent,
  type GithubWatchView,
} from "@abacus-ai/contract/contract/github";
import type {
  GitStateRow,
  MemoryRow,
  PrefsPatch,
  PrefsRow,
} from "@abacus-ai/contract/contract/rows";
import type {
  CloudSpeech,
  VoiceTalk,
  VoiceTalkInput,
} from "@abacus-ai/contract/contract/voice";
import type {
  MemoryProjectView,
  TranscriptSegment,
  TurnFeedbackInput,
  ChatRatingInput,
  TurnFeedbackOutcome,
  AddMcpServerRequest,
  AddWorkspaceResult,
  RelocateWorkspaceResult,
  WorkspacePathStatus,
  AgentSessionListItem,
  SessionArtifact,
  BrowserApproval,
  BrowserEngine,
  ClearBrowserDataRequest,
  ClearBrowserDataResult,
  ConnectedSite,
  ConnectedSitePolicy,
  GetMcpRuntimeServersRequest,
  GetMcpServerLogsRequest,
  BrowserPermissionRequest,
  RespondBrowserPermissionRequest,
  ImportMcpServersRequest,
  ImportMcpServersResult,
  CreateGitBranchResult,
  FileTreeRootSnapshot,
  GetGitBranchesResult,
  GetGitCurrentBranchResult,
  PrInfo,
  ListMcpServersRequest,
  AgentMcpLogEntry,
  AgentMcpServer,
  AgentMcpStatus,
  McpBrowserStatus,
  DefaultAgentMode,
  SandboxSupport,
  DeviceStatus,
  LocalDeviceInfo,
  CaptureDeviceScreenshotRequest,
  CaptureDeviceScreenshotResult,
  BootLocalDeviceRequest,
  CreateLocalDeviceRequest,
  CreateLocalDeviceResult,
  BootLocalDeviceResult,
  DeviceProjectInfo,
  InteractLocalDeviceRequest,
  InteractLocalDeviceResult,
  BuildAndRunLocalDeviceRequest,
  BuildAndRunLocalDeviceResult,
  StartDeviceStreamRequest,
  StartDeviceStreamResult,
  GetSimulatorWindowSourceRequest,
  GetSimulatorWindowSourceResult,
  InstallMaestroResult,
  StreamDeviceTouchRequest,
  StreamDeviceKeyRequest,
  McpMode,
  McpRuntimeRequestResult,
  McpServerInfo,
  RefreshMcpServersRequest,
  RestartMcpServerRequest,
  RemoveMcpServerRequest,
  SessionTurnStateSnapshot,
  SetMcpServerDisabledRequest,
  GitChangeStatsScope,
  GitChangeStatsSnapshot,
  GitDiffScope,
  GitStateSnapshot,
  InitGitResult,
  AgentPermissionResponseRequest,
  AgentQueueMessageRequest,
  AgentRemoveFromQueueRequest,
  RoutineRunItem,
  AgentUpdateQueueMessageRequest,
  AgentSessionCommandRequest,
  AgentSessionSnapshot,
  AgentSetModeRequest,
  AgentActionRequest,
  AgentSetModelRequest,
  AgentSwitchConversationRequest,
  IpcEvent,
  WorkspaceMetadataRequest,
  WorkspaceMetadataSnapshot,
  WorkspaceState,
  SendAgentMessageRequest,
  StartAgentSessionRequest,
  StartAgentSessionResult,
  StartTerminalSessionRequest,
  StartTerminalSessionResult,
  PromoteTerminalSessionScopeRequest,
  ResizeTerminalSessionRequest,
  TerminalRuntimeRequest,
  TerminalSessionSnapshot,
  WriteTerminalInputRequest,
  StopAgentSessionResult,
  SwitchGitBranchResult,
  SwitchWorkspaceResult,
  UpdateMcpServerRequest,
  CreateWorktreeRequest,
  CreateWorktreeResult,
  ListWorktreesResult,
  MaterializeSessionWorktreeRequest,
  MaterializeSessionWorktreeResult,
  SetSessionWorktreeRequest,
  SetSessionWorktreeResult,
  WorkspaceGitContext,
} from "@abacus-ai/contract/contracts";
import type {
  BotChatPreview,
  BotSenderChat,
  NotificationSettings,
} from "@abacus-ai/contract/contracts";
import {
  ABACUS_CONNECTORS_SERVER_NAME,
  abacusConnectorsMcpEntry,
} from "@abacus-ai/contract/contracts";
import type {
  ConnectorRequest,
  ConnectorOutcome,
  ConnectorStatuses,
  McpOAuthSignInRequest,
  SessionOwner,
  RespondConnectorRequest,
} from "@abacus-ai/contract/contracts";
import {
  conversationRefFromKey,
  sessionConversationKey,
  type ConversationKey,
} from "@abacus-ai/contract/conversation-scope";
import {
  creditAccountKey,
  type CreditThresholdMark,
} from "@abacus-ai/contract/credit-thresholds";
import { DELIVERABLE_OFFER_MAX_MISSES } from "@abacus-ai/contract/deliverable-offer";
import type {
  BackendId,
  BackendStatus,
} from "@abacus-ai/contract/exec-backends";
import { funnelId, withModelGroup } from "@abacus-ai/contract/funnel";
import {
  githubEventLine,
  type GithubWatchWords,
} from "@abacus-ai/contract/github-watch";
import {
  APP_OF_SELF_LANE,
  SELF_LANE_FOR_APP,
  describePlatformForAgent,
  isMessagingPlatformId,
  reportableLivePlatforms,
  selfLaneOf,
  type SelfLanePlatform,
  type MessagingPairingDecisionRequest,
  type MessagingPlatformId,
  type MessagingSnapshot,
  type SharedLinkTarget,
  type UpdateMessagingPlatformRequest,
  type UpdateMessagingSettingsRequest,
} from "@abacus-ai/contract/messaging";
import { abacusPlanTier, OPENLLM_ID } from "@abacus-ai/contract/models";
import { routineOfferClosed } from "@abacus-ai/contract/next-step";
import {
  EntityNotFoundError,
  WORKSPACE_NOT_FOUND,
} from "@abacus-ai/contract/not-found";
import { isQuietNow, quietEndsAt } from "@abacus-ai/contract/quiet-hours";
import {
  ROUTINE_PAUSE_NOTES,
  ROUTINE_QUIET_RUNS_BEFORE_PAUSE,
  type Routine,
  type RoutineCreateInput,
  type RoutineListItem,
  type RoutineRunner,
  type RoutineUpdateInput,
} from "@abacus-ai/contract/routines";
import {
  InvalidInputError,
  PreconditionError,
} from "@abacus-ai/contract/service-errors";
import type {
  SitePack,
  SitePackProgress,
} from "@abacus-ai/contract/site-deploy";
import type { StatusDetail } from "@abacus-ai/contract/status";
import { isPositiveReactionEmoji } from "@abacus-ai/contract/success-pitch";
import type {
  TerminalShellId,
  TerminalInUse,
  TerminalShellState,
} from "@abacus-ai/contract/terminal-shells";
import { TimeoutError } from "@abacus-ai/contract/timeout-error";
import {
  isToolsetEnabled,
  TOOLSETS,
  TOOLSETS_BY_ID,
} from "@abacus-ai/contract/toolsets";
import type { DictationLanguage } from "@abacus-ai/contract/voice";
import type { VoiceName } from "@abacus-ai/contract/voice";
import { ORPCError } from "@orpc/server";
import { app, net, safeStorage, session as electronSession } from "electron";

import {
  abacusBotHome,
  botDefaultWorkspace,
  sessionDefaultWorkspace,
} from "./paths";
import {
  assertHostCapability,
  type HostPlatform,
} from "./platform/capabilities";
import { hostedLocalToolsRefusal } from "./platform/hosted-local-tools";
import { isLowEndMachine } from "./platform/low-end-machine";
import type { BusChannel, BusChannels } from "./rpc/event-bus";
import { ConnectorGate } from "./services/agent-tools/connector-gate";
import {
  CronScheduler,
  type SlotFire,
} from "./services/agent-tools/cron-scheduler";
import {
  createJob,
  getJob,
  listJobs,
  moveJobModels,
  minuteOf,
  noteChatPlatform,
  nextRun,
  onCronStoreWrite,
  attemptOfSession,
  holdInterrupted,
  onRoutineRunStarted,
  overdueJobs,
  recordRun,
  setChatLinkLost,
  setHeld,
  setOriginSession,
  setUptime,
  type RoutineRunStarted,
  removeJob,
  updateJob,
  type CronJob,
  type CronTrigger,
  type RoutineRunStart,
} from "./services/agent-tools/cron-store";
import {
  deckSlots,
  deckTemplates,
  renderDeck,
  type DeckSlotsRequest,
  type RenderDeckRequest,
} from "./services/agent-tools/deck-agent";
import {
  designCatalog,
  renderDesign,
  type RenderDesignRequest,
} from "./services/agent-tools/design-agent";
import {
  HostedRoutineFeed,
  type HostedFeedEvent,
} from "./services/agent-tools/hosted-feed";
import {
  HostedRoutineRefusal,
  HostedRoutines,
  isHostedRoutineId,
  routinesTransport,
} from "./services/agent-tools/hosted-routines";
import {
  buildHostedRunPrompt,
  type HostedRunRequest,
} from "./services/agent-tools/hosted-run";
import {
  documentTemplates,
  renderDocument,
  type RenderDocumentRequest,
} from "./services/agent-tools/pdf-agent";
import {
  type PendingWait,
  PendingWaits,
} from "./services/agent-tools/pending-waits";
import {
  ensureShellPython,
  managedPythonEnv,
  warmShellPython,
} from "./services/agent-tools/python-env";
import {
  mintAttemptId,
  ROUTINE_RESULTS,
  started as startedResult,
} from "./services/agent-tools/routine-attempts";
import {
  hasRunInFlight,
  NetworkWaitClock,
  ranOutOfAbacusCredits,
  ROUTINE_RUN_TIMEOUT_MS,
  runEndsRoutine,
  isQuietReply,
  runOutcomeOf,
  shouldPauseAfter,
  shouldPauseQuiet,
  stuckRuns,
} from "./services/agent-tools/routine-guards";
import { readMigrationMarker } from "./services/agent-tools/routine-migration";
import {
  buildRoutineEditorPrompt,
  buildRoutineFirePrompt,
  type SiteCheck,
} from "./services/agent-tools/routine-prompt";
import { policyFor } from "./services/agent-tools/routine-reach";
import {
  carriesUserWords,
  chatAppReportText,
  REPORT_CHAT_PLATFORM,
  REPORT_LANE_NAMES,
  REPORT_OUTBOX_KEPT_MS,
  reportOutboxId,
  RoutineReportStore,
  runReportTargets,
  type LaneDelivery,
  type RunReport,
} from "./services/agent-tools/routine-report-delivery";
import {
  countRoutineRuns,
  readLastRoutineRun,
  recentRoutineRuns,
  recordRoutineRun,
  removeRoutineDir,
  routineDir,
  routineDirInWorkspace,
  reclaimRoutineRecords,
  routineNotes,
  routineRunFile,
} from "./services/agent-tools/routine-runs-store";
import {
  connectorActionsOf,
  countedActions,
  outwardActionOf,
  RoutineSendLedger,
} from "./services/agent-tools/routine-send-ledger";
import {
  SitePacker,
  siteDirTooBroad,
  siteExportDir,
} from "./services/agent-tools/site-pack";
import { siteUnit } from "./services/agent-tools/site-unit";
import { stopAllServed } from "./services/agent-tools/static-server";
import { nextUptime, probeSite } from "./services/agent-tools/uptime-check";
import { WebhookRelay } from "./services/agent-tools/webhook-relay";
import { WebhookService } from "./services/agent-tools/webhook-service";
import { AguiRelayService } from "./services/agui/relay-service";
import { agentBrowserRunListener } from "./services/artifact-apps/agent-runs";
import {
  appFolders,
  appsForAgent,
  installApp,
  presentPage,
  previouslyPresentedSite,
  openInstalledAppWindow,
} from "./services/artifact-apps/artifact-apps";
import { chatMadeFile } from "./services/artifact-apps/chat-made";
import {
  botAccounts,
  botCreatedDetail,
  checkInAccountLine,
  formatRegion,
} from "./services/bots/bot-accounts";
import {
  BOT_ANSWER_SEGMENT,
  BOT_ASK_PLATFORM,
  BOT_ASK_TURN_TIMEOUT_MS,
  BOT_TASK_PREFIX,
  BOT_TASK_TURN_TIMEOUT_MS,
  answerAlreadyReadNote,
  type OwnChatLine,
  requestGist,
  taskFollowUpNote,
  taskRoundsLine,
} from "./services/bots/bot-ask";
import {
  type BotAskRecord,
  BotAskService,
  fileAskStore,
} from "./services/bots/bot-ask-service";
import { botChatPreview } from "./services/bots/bot-chat-preview";
import { BotService, sponsoredRunEnvUntil } from "./services/bots/bot-service";
import {
  botForSession,
  getBot,
  getSenderSession,
  listSenderSessionEntries,
  onBotStoreWrite,
  recordBotSession,
  recordSenderSession,
  removeSenderSession,
  senderSessionKey,
} from "./services/bots/bot-store";
import { isRemoteSenderOwner } from "./services/bots/sender-kind";
import { BrowserProfilesService } from "./services/browser/browser-profiles-service";
import type { BrowserTargetSource } from "./services/browser/browser-target";
import { ChromeBrowserService } from "./services/browser/chrome/chrome-browser-service";
import {
  HostedChromiumLauncher,
  HostedChromiumService,
} from "./services/browser/chrome/hosted-chromium";
import {
  BROWSER_PARTITION,
  ConnectedSites,
  importedPartitionForTab,
} from "./services/browser/connected-sites";
import type { ElectronBrowserRuntime } from "./services/browser/electron-browser-runtime";
import {
  isInsideRoot,
  type PreviewSources,
} from "./services/browser/local-preview-file";
import { channelTitle } from "./services/channels/channel-logic";
import {
  CHANNEL_PLATFORM,
  ChannelService,
  fileChannelStore,
} from "./services/channels/channel-service";
import {
  buildAgentAuthEnv,
  buildAgentConfigEnv,
} from "./services/config/agent-env";
import { appLanguage } from "./services/config/native-language";
import type { PrefsStore } from "./services/config/prefs-store";
import {
  readExecBackend,
  setTerminalShell,
  readToolsetPreferences,
  readDefaultAgentMode,
  setDefaultAgentMode,
  readNotificationSettings,
  setNotificationSettings,
  setExecBackend,
  setToolsetEnabled,
  readSettings,
  credentialFor,
  saveApiKey,
  setDefaultModel,
  storedKeyProviders,
} from "./services/config/settings";
import { ConnectivityService } from "./services/connectivity/connectivity-service";
import {
  ConnectWatcher,
  type ConnectedOffer,
} from "./services/connectors/connect-watcher";
import {
  ConnectorFlowService,
  type McpSignIn,
} from "./services/connectors/connector-flow-service";
import { ConnectorStatusService } from "./services/connectors/connector-status-service";
import { ConnectorSync } from "./services/connectors/connector-sync";
import {
  isLocalAppConnector,
  localAppState,
  type LocalAppProbe,
} from "./services/connectors/local-app";
import { DebugSyncService } from "./services/debug-sync/debug-sync-service";
import {
  DiagnosticsSyncService,
  type McpRuntimeSummary,
} from "./services/debug-sync/diagnostics-sync-service";
import {
  FeedbackService,
  sanitizeFeedback,
} from "./services/debug-sync/feedback-service";
import {
  reportFunnelStep,
  reportFunnelStepOnce,
  firstSshReady,
} from "./services/debug-sync/funnel-beacon";
import { LogSyncService } from "./services/debug-sync/log-sync-service";
import { syncLogFor } from "./services/debug-sync/sync-log";
import {
  createUsageReporter,
  successfulWebRead,
  reportSignal,
} from "./services/debug-sync/usage-report";
import { DeviceMirrorService } from "./services/device/device-mirror-service";
import { DeviceService } from "./services/device/device-service";
import {
  getSimulatorWindowSource,
  openAccessibilitySettings,
  openScreenRecordingSettings,
} from "./services/device/simulator-window";
import {
  tailStderr,
  type AgentSessionDiagnostics,
} from "./services/diagnostics/log-dump";
import { logStore } from "./services/diagnostics/log-store";
import { BuiltinMcpLifecycle } from "./services/mcp/builtin-mcp-lifecycle";
import {
  BuiltinToolPermissions,
  type BuiltinPermissionScope,
} from "./services/mcp/builtin-tool-permissions";
import { HostedMcpConnect } from "./services/mcp/hosted-mcp-connect";
import { McpAdminService } from "./services/mcp/mcp-admin-service";
import { McpAgentToolsServer } from "./services/mcp/mcp-agent-tools-server";
import {
  McpBrowserServer,
  paneMovedNote,
} from "./services/mcp/mcp-browser-server";
import {
  isLocalCommandServer,
  McpConfigService,
  RESERVED_USER_SERVER_NAMES,
} from "./services/mcp/mcp-config-service";
import { McpDeviceServer } from "./services/mcp/mcp-device-server";
import {
  cancelAllMcpSignIns,
  cancelMcpSignIn,
  mcpTokenState,
  type McpTokenState,
  signInToMcpServer,
} from "./services/mcp/mcp-oauth-service";
import { retirePlaywrightEntries } from "./services/mcp/playwright-migration";
import { readTranscriptTail } from "./services/mcp/transcript-tail";
import { watchPort } from "./services/mcp/unattended-browser";
import { handOverMemory } from "./services/memory/handover-memory";
import { memoryEnv } from "./services/memory/memory-env";
import {
  chatProject,
  memoryRows,
  migrateMemory,
  noteToBotJournal,
} from "./services/memory/memory-service";
import {
  BOT_NUMBER_FOR_AGENT,
  BotNumber,
  type BotNumberCall,
} from "./services/messaging/bot-number";
import {
  channelLocale,
  channelWords,
} from "./services/messaging/channel-words";
import { MediaStore } from "./services/messaging/media-store";
import {
  listPairing,
  readGatewaySettings,
  saveGatewaySettings,
} from "./services/messaging/messaging-config-service";
import { MessagingGatewayService } from "./services/messaging/messaging-gateway-service";
import {
  accountMovedPlan,
  accountPlan,
  abacusFreeModelIds,
  cachedAbacusAccount,
  creditSnapshot,
  fetchAbacusAccount,
  lockAbacusModelForPlan,
  noteAbacusStreak,
  onAbacusAccountPlan,
  onAbacusAccountRead,
  onAbacusPlanChange,
  onFreePlan,
  planRefusedModel,
} from "./services/providers/abacus";
import {
  connectButtonLink,
  connectLinkStatus,
  createConnectLink,
  disconnectAbacusConnector,
  listAbacusConnectors,
} from "./services/providers/abacus-connector-service";
import {
  abacusAppHost,
  abacusRoutellmV1,
  abacusUserAgent,
  hostPublicBase,
} from "./services/providers/abacus-host";
import {
  confirmFreeLimit,
  fetchBillingPlan,
} from "./services/providers/abacus-upgrade";
import { readAccountState } from "./services/providers/account-service";
import { setSitesTestStarter } from "./services/providers/app-tests";
import {
  CreditThresholdWatch,
  settledTurnListener,
  type SettledTurnKind,
} from "./services/providers/credit-thresholds";
import {
  creditWallOf,
  holdLifted,
  routineStopsAtWall,
  accountReadDueAtWall,
  wallAfterAccountRead,
  wallAfterPlanChange,
  wallAfterError,
  wallMoved,
  wallReopenAfterError,
  wallReopenAfterWrite,
} from "./services/providers/credit-wall";
import {
  environmentNoticeService,
  prependSystemReminder,
  requestWithEnvironmentNotice,
} from "./services/providers/environment-notice-service";
import {
  backendStatuses,
  clearBackendProbeCache,
  resolveBackend,
} from "./services/providers/exec-backend-service";
import {
  deliverSite,
  type SiteAdmission,
  limitHistory,
  limited,
  routineCount,
  routineOverFreeLimit,
  setRoutineReporter,
} from "./services/providers/free-limits";
import { listAvailableModels, modelForTier } from "./services/providers/models";
import {
  nextMessageModel,
  suggestNextMessage,
} from "./services/providers/next-message";
import { nextStepOn } from "./services/providers/next-step";
import {
  resumeCardAfterTurn,
  resumeCardAfterWrite,
} from "./services/providers/resume-card";
import {
  currentTier,
  newRoutineModel,
  resolveRoutineModel,
  resolveSessionModel,
} from "./services/providers/session-model";
import {
  successPitchListener,
  SuccessPitchWatch,
} from "./services/providers/success-pitch";
import {
  WORK_WAITING_CHECK_EVERY_MS,
  WORK_WAITING_FIRST_CHECK_MS,
  WorkWaiting,
  workWaitingMetadata,
  type WorkWaitingPlace,
} from "./services/providers/work-waiting";
import { SandboxProbeService } from "./services/sandbox/sandbox-probe-service";
import { RemoteServers } from "./services/servers/servers";
import {
  agentBusySessionIds,
  agentTurnBusy,
} from "./services/session/agent-busy";
import { AgentSessionManagerService } from "./services/session/agent-session-manager-service";
import { ArtifactResolverService } from "./services/session/artifact-resolver-service";
import { AgentCommunicationService } from "./services/session/cli-communication-service";
import { AgentManagerService } from "./services/session/cli-manager-service";
import { continuationNote } from "./services/session/continuation";
import {
  HANDOFFS_PER_DAY_MAX,
  HANDOFFS_PER_TURN_MAX,
  HANDOFFS_WORKING_MAX,
  handOffEndOf,
  handOffNote,
  subfolderOf,
  type HandOffCheckout,
  type HandOffResult,
} from "./services/session/hand-off";
import { IdleAgentReaper } from "./services/session/idle-agent-reaper";
import { deliverMessage } from "./services/session/message-delivery";
import { ModelSwitchWaiters } from "./services/session/model-switch";
import { PreviewTargets } from "./services/session/preview-targets";
import { SessionArtifactsService } from "./services/session/session-artifacts-service";
import {
  attachedKind,
  attachedPathsOf,
  resolveSessionFolder,
  type ResolvedFolder,
} from "./services/session/session-folders";
import {
  INACTIVITY_TIMEOUT_MINUTES,
  SessionTurnStateService,
} from "./services/session/session-turn-state-service";
import { type StepEvent, StepEvents } from "./services/session/step-events";
import { ThreadStore } from "./services/session/thread-store";
import { TranscriptService } from "./services/session/transcript-service";
import { TurnAbandoner } from "./services/session/turn-abandoner";
import {
  TurnLedger,
  type TurnRecord,
  turnOpenerOf,
} from "./services/session/turn-ledger";
import { TurnStoppedError } from "./services/session/turn-stopped";
import { StatusBoard } from "./services/status/status-board";
import { VaultClient } from "./services/vault/vault-client";
import { Vault } from "./services/vault/vault-tools";
import { type CloudHeard, cloudHearing } from "./services/voice/cloud-hearing";
import { cloudSpeech } from "./services/voice/cloud-voice";
import { VoiceModelService } from "./services/voice/voice-model-service";
import { voiceTalk } from "./services/voice/voice-talk";
import { CheckoutService } from "./services/workspace/checkout-service";
import {
  FileSearchService,
  type FileSearchResult,
} from "./services/workspace/file-search-service";
import { FileTreeService } from "./services/workspace/file-tree-service";
import { GitService } from "./services/workspace/git-service";
import { runGh } from "./services/workspace/github-cli";
import { GithubService } from "./services/workspace/github-service";
import {
  GITHUB_WATCH_PINGS_PER_DAY,
  GithubWatch,
  GithubWatchStore,
  githubFixDoneText,
  githubPingNote,
  githubPingText,
  githubRoutineLine,
  localDay,
} from "./services/workspace/github-watch";
import {
  resolveSessionWorkspacePath,
  sessionCheckoutDirectory,
} from "./services/workspace/session-workspace-context";
import { SkillsService } from "./services/workspace/skills-service";
import { TerminalSessionService } from "./services/workspace/terminal-session-service";
import {
  effectiveTerminalShell,
  learnTerminalShells,
  preferredTerminalShell,
  terminalShellStatuses,
} from "./services/workspace/terminal-shells";
import { WorkspaceRuntimeService } from "./services/workspace/workspace-runtime-service";
import { WorkspaceService } from "./services/workspace/workspace-service";
import { WorktreeMaterializer } from "./services/workspace/worktree-materialize";
import { agentProxyEnv, preconnectMain } from "./system-network";

type EventDispatcher = (event: IpcEvent) => void;

/** The oRPC bus's own channels: pushes the legacy renderer never had. */
type BusDispatcher = <C extends BusChannel>(
  channel: C,
  payload: BusChannels[C]
) => void;

/**
 * Early-compaction threshold for routine sessions: every fire replays the chat
 * so far, so an uncapped routine's per-fire cost grows forever. Wide enough
 * that a run of connector reads finishes between compactions.
 */
/** A bot's chat with someone other than its owner: no pages, no reads, no files. */
const SENDER_CHAT_POLICY: UnattendedPolicy = {
  sources: [],
  watchUrl: null,
  files: false,
};

/** A new routine; a hosted one carries what the server says of it. */
type CreatedRoutine = Routine & Pick<RoutineListItem, "hosted">;

/** An unpackaged test run on Linux with no keyring may save servers in plain text. */
const basicSecretsForTests = (): boolean =>
  process.env.ABACUSAI_BOT_SERVERS_BASIC_SECRETS === "1";

/** Routine runs whose fire is kept for their sends; far more than run at once. */
/** How far back a routine's runs show what it reaches besides a chat app. */
const ROUTINE_RUNS_FOR_REACH = 5;
const ROUTINE_FIRES_KEPT = 200;
/** On an install with the next step, how long a routine runs before the free plan's 24/7 line. */
const ALWAYS_ON_WAIT_MS = 24 * 60 * 60_000;

/** The longest an unattended run's agent may take to start. */
const UNATTENDED_STARTUP_TIMEOUT_MS = 90_000;
const AGENT_ACTION_TIMEOUT_MS = 5 * 60_000;
/** Actions that start a chat's stopped agent rather than answer not-running. */
const STARTS_AGENT: ReadonlySet<AgentActionRequest["action"]> = new Set([
  "handoff",
  "compact",
  "context",
]);

/** The folder every hosted routine run works in: one, kept out of the pickers. */
const HOSTED_RUNS_FOLDER = "hosted-runs";
/** A fix asked for from the phone gets this long (awake time). */
const GITHUB_FIX_DEADLINE_MS = 30 * 60_000;
const GITHUB_WATCH_TOKEN_TTL_MS = 5 * 60_000;
const GITHUB_PROJECTS_TTL_MS = 10 * 60_000;
/** A watcher check this recent stands in for a review routine's own look. */
const GITHUB_WATCH_FRESH_MS = 5 * 60_000;

/** Where the hosted results feed keeps the last read's `since`. */
const FEED_FILE = "routines-feed.json";

/** Where the chat refs of step-done events are kept (see StepEvents). */
const STEP_REFS_FILE = "step-chat-refs.json";

/** Registry connector ids for platform service keys, dropping unknown ones. */
const connectorIdsFor = (services: string[]): string[] =>
  services.flatMap((key) => connectorForService(key)?.id ?? []);

/**
 * A reply that only agrees ("yes", "ok go ahead", "sure, do it"): to a bot's
 * offer to pass work on, so the message before it says what the work is.
 */
/** How long the user's latest words count for passing a task on. */
/** A piece of channel work from queued to ended: a stop may come before its turn starts. */
interface ChannelWorkRun {
  stopped: boolean;
  /** Ends its wait for the user's own turn in that chat, if it is waiting. */
  wake?: () => void;
  /** Where to stop it, once its prompt is in the bot's chat. */
  handle?: BotChatHandle;
}

const USER_WORDS_FRESH_MS = 15 * 60_000;
/** A fix-and-recheck loop the user asked for: the first hand-off and at most two more. */
const TASK_ROUNDS = 3;
/**
 * "Until it's clean", "recheck after", "check it again": the user asked for
 * rounds, not one pass, so the passer may pass work back after each report.
 */
const ROUNDS_ASKED =
  /\b(?:until|till)\b[^.?!\n]{0,40}\b(?:clean|done|fixed|pass(?:es)?|green|nothing (?:is )?left|no (?:more )?(?:issues|bugs|problems|errors))\b|\b(?:re-?check|re-?audit|re-?review|check (?:it |that |them )?again|review (?:it |that |them )?again|verify (?:the |each )?fix(?:es)?|back and forth)\b/i;
/** How long after a passed-on task ends the user's next words there still go back to the passer. */
const TASK_FOLLOW_UP_MS = 60 * 60_000;

/** A running task in the doing bot's chat; see `taskTurns`. */
interface TaskTurnState {
  sent: boolean;
  /** The chat log's size just before the task's prompt went in. */
  from: number;
  cancelled: boolean;
  /** A message the user sent there while the task ran; it waits behind it. */
  queued: { words: string; from: number } | null;
}

/**
 * A short yes, in the app's languages, not taken back in the same breath
 * ("ok but actually no", "okay never mind" are not a yes).
 */
const YES =
  "yes|yeah|yep|yup|ok|okay|sure|go ahead|please|do it|sounds good|y|sí|si|claro|dale|vale|adelante|oui|ouais|d'accord|vas-y|allez-y|ja|jawohl|klar|gerne|sim|pode|certo|va bene|ya|iya|boleh|silakan|evet|tamam|olur|はい|うん|どうぞ|お願いします|네|예|응|좋아|好|好的|好吧|好啊|行|可以|是|是的|对|對|嗯|当然|當然|没问题|沒問題|请|請|👍";
// Words that take the yes back. "no" and "wait" are not among them: "ok no
// problem" and "sure, hold on" are yeses. The CJK ones have no word
// boundary to look for.
const TAKEN_BACK_WORDS =
  "but|don'?t|never|nah|forget|cancel|instead|actually|nein|non|pero|mais|aber|não|nao|hayır|tidak|jangan";
const TAKEN_BACK_CJK = "いや|やめ|아니|不|别|別|算了|但是|可是|取消";
const AGREEMENT = new RegExp(
  `^(?:${YES})(?=[\\s,.!'’、。，！]|$)(?![\\p{L}\\p{N}\\s,.!'’、。，！]{0,30}(?:(?<![\\p{L}\\p{N}])(?:${TAKEN_BACK_WORDS})(?![\\p{L}\\p{N}])|(?:${TAKEN_BACK_CJK})))[\\p{L}\\p{N}\\s,.!'’、。，！]{0,30}$`,
  "iu"
);

/** "Delegate it", "hand this off", "pass it on": a hand-off wherever it is said. */
const HAND_OFF =
  /\b(?:delegate|hand (?:it |this |that )?(?:off|over)|pass (?:it|this|that) (?:on|to))\b/i;

/**
 * "Have someone…", "can the team…", "check with another bot": help asked
 * for. The same words merely mentioned ("the team is me and two
 * ambassadors") ask for nothing.
 */
const ASK_FOR_HELP = new RegExp(
  [
    String.raw`\b(?:(?:ask|have|get|let|need|want|find|use|involve|check with|loop in|bring in)\b[^.?!\n]{0,12}|(?:can|could|would|will|should) )(?:someone|somebody|another bot|other bots?|your team|the team|a colleague)\b`,
    // "ask them", "status from them", "check with each of them": the bots
    // the user and this bot are talking about.
    String.raw`\b(?:ask|check with|ping|message|(?:a |the )?(?:status|update|answer|reply)s? from|hear from)\s+(?:them|each of them|all of them|both of them|the others|every(?:one|body|\s+bot)|all (?:the )?bots|the bots)\b`,
    // "someone needs to…", "somebody should…".
    String.raw`\b(?:someone|somebody|another bot)\s+(?:needs? to|has to|should|must|can|could)\b`,
  ].join("|"),
  "i"
);

/** "Ask Marketer", "have Designer": a capitalised name right after an asking word. */
const ASKED_FOR =
  /\b(?:ask|have|get|tell|message|ping|check with|(?:pass|give|hand|send) (?:it|this|that)? ?to)\s+(?:the\s+)?([a-z][\w-]+)/gi;

/** Edits between two words, a swap of neighbours counting as one. */
const editDistance = (a: string, b: string): number => {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) =>
      i === 0 ? j : j === 0 ? i : 0
    )
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i]![j] = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d[i]![j] = Math.min(d[i]![j]!, d[i - 2]![j - 2]! + 1);
    }
  return d[a.length]![b.length]!;
};

/**
 * "Ask Desginer …": a one-word bot name typed one edit off, right after a
 * word that asks for someone. Only there: anywhere else "we planned it" would
 * name Planner and "she writes" Writer.
 */
const misspeltAfterAsk = (words: string, name: string): boolean => {
  if (name.length < 5 || /\s/.test(name)) return false;
  const lower = name.toLowerCase();
  return [
    ...words.matchAll(
      /\b(?:ask|have|get|tell|let|message|ping|check with|(?:pass|give|hand|send) (?:it|this|that)? ?to)\s+(?:the\s+)?([a-z][\w-]*)/gi
    ),
  ].some((match) => editDistance(match[1]!.toLowerCase(), lower) === 1);
};

/** Words in a bot's name that say nothing about which bot it is. */
const GENERIC_NAME_WORDS = new Set([
  "bot",
  "bots",
  "agent",
  "assistant",
  "the",
  "for",
  "and",
  "your",
  "with",
  "from",
  "chief",
  "staff",
  "manager",
]);

/**
 * Whether the user's words name this bot: its whole name, a one-edit typo
 * after an asking word, or one of its own words with "bot" or "agent" next
 * to it ("video bot" for "Ideas Bot For Video", "the research
 * agent"). A word of the name on its own ("write content") is not enough.
 */
const namesBot = (words: string, name: string): boolean => {
  const whole = name.trim();
  if (whole.length === 0) return false;
  const escape = (text: string): string =>
    text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\b${escape(whole)}\\b`, "i").test(words)) return true;
  if (misspeltAfterAsk(words, whole)) return true;
  return whole
    .split(/[^\p{L}\p{N}]+/u)
    .filter(
      (word) => word.length >= 4 && !GENERIC_NAME_WORDS.has(word.toLowerCase())
    )
    .some((word) =>
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escape(word)}\\s+(?:bot|agent|assistant)\\b`,
        "iu"
      ).test(words)
    );
};

/**
 * Why the user's words do not let this task go to `target`, or null when
 * they do: they named it, said someone else should do it, or agreed to the
 * bot's offer (a plain yes, with the message before it). Not a request to
 * the bot itself ("make me X"), nor a bot other than the one they named.
 */
const handOffRefusal = (
  words: string,
  others: readonly string[],
  target: string,
  kind: "ask" | "task"
): string | null => {
  const lines = words.split("\n");
  // A yes to the bot's own offer, which named the bot.
  // A plain yes alone is enough for a question: the bot offered to ask
  // (say on its first-run turn, which is not the user's). A task carries the
  // user's words, so it needs the message before the yes that says what.
  if (
    (lines.length > 1 || kind === "ask") &&
    AGREEMENT.test(ownWords(lines.at(-1) ?? ""))
  )
    return null;
  const named = others.filter((name) => namesBot(words, name));
  // The user named the bot(s) to hand it to: only those, unless they also
  // asked for someone ("someone gather the notes… Planner should plan").
  if (named.length > 0)
    return named.some((name) => name.toLowerCase() === target.toLowerCase()) ||
      ASK_FOR_HELP.test(words)
      ? null
      : `The user asked for ${named.join(" or ")}, not ${target}, so nothing was sent. Go to the bot they named, or ask them.`;
  if (HAND_OFF.test(words) || ASK_FOR_HELP.test(words)) return null;
  // "Ask Marketer …": the user asked for a bot they do not have.
  const unknown = [...words.matchAll(ASKED_FOR)]
    .map((match) => match[1]!)
    .find((word) => /^[A-Z]/.test(word));
  if (unknown != null)
    return `The user asked for "${unknown}", which is not one of their bots. Nothing was sent. Tell them, and offer the bot that fits best.`;
  return kind === "task"
    ? 'The user did not ask to hand this off, so nothing was sent. Do it yourself, or offer in one line ("Planner could do this. Want me to pass it on?") and wait for their yes.'
    : 'The user did not ask you to ask another bot, so nothing was sent. Answer yourself, or offer in one line ("Writer could draft this. Want me to ask it?") and wait for their yes.';
};

/**
 * What a routine asks to run on: its own model, null for its plan's default.
 * One migration step 9 has not reached runs as it did: its bot's, else the
 * stored default.
 */
const routineAsk = (job: CronJob): string | null =>
  job.model !== undefined
    ? job.model
    : ((job.botId == null ? null : getBot(job.botId)?.model) ??
      readSettings().defaultModel ??
      null);

const countLocalRoutines = () => routineCount(listJobs(), routineAsk);

/** A run in flight at wake has this much awake time to show progress. */
const FROZEN_RUN_GRACE_MS = 2 * 60_000;
/** Only a sleep this long, during the run, can have frozen it. */
const FROZEN_RUN_MIN_SLEEP_MS = 5 * 60_000;
/** The turn ending a run frozen across a sleep: interrupted, not the app closing. */
const FROZEN_RUN_CAUSE = "no progress after wake";
/** Keep-awake holds only for schedules sparser than this; frequent ones would never sleep. */
const ROUTINE_DUE_MIN_PERIOD_MS = 30 * 60_000;
/** Keep-awake holds from this long before a routine's slot. */
const ROUTINE_DUE_LEAD_MS = 2 * 60_000;

/**
 * Why the app paused this routine, if it did: `pausedBy`, else (a pause an
 * older build made) its newest pause note since the user last resumed it.
 */
const appPauseOf = (job: CronJob): "quiet" | "failing" | null => {
  if (job.enabled || job.pausedBy === "user") return null;
  const note = job.runs.find(
    (run) => run.kind === "paused" && run.at > (job.resumedAt ?? 0)
  )?.result;
  if (note == null) return null;
  if (note === ROUTINE_PAUSE_NOTES.quiet) return "quiet";
  return note === ROUTINE_PAUSE_NOTES.failures ? "failing" : null;
};

/** This computer, for a connector whose server another app installs. */
const LOCAL_APP_PROBE: LocalAppProbe = {
  os: process.platform,
  env: process.env,
  exists: (path) => fs.existsSync(path),
  list: (dir) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      // No such folder, or not one this user can read: nothing in it.
      return [];
    }
  },
};

/** A native notice from main: it reaches a closed window. */
export interface UserNotice {
  title: string;
  body: string;
  dedupeKey: string;
  metadata?: NotificationMetadata;
  /** One button (where the OS shows them) that opens `metadata` in place of the notice's own. */
  action?: { label: string; metadata: NotificationMetadata };
  /** Told when the user clicks the notice; `action` when it was the button. */
  clicked?: (action: boolean) => void;
  /** Told once the OS has shown the notice; never when notifications are off or it failed. */
  shown?: () => void;
}

export class ServiceHost {
  constructor(readonly platform: HostPlatform = "electron") {
    if (platform !== "web-host") {
      setSitesTestStarter((key) =>
        limitHistory(abacusBotHome(), key).startSites()
      );
      setRoutineReporter(() => {
        const key = creditAccountKey(cachedAbacusAccount());
        if (key != null)
          limitHistory(abacusBotHome(), key).report(countLocalRoutines);
      });
    }
    this.vault =
      platform === "web-host"
        ? new Vault({ client: new VaultClient(), steps: this.stepEvents })
        : null;
    this.remoteServers =
      platform === "web-host"
        ? null
        : new RemoteServers({
            file: () => path.join(app.getPath("userData"), "servers.json"),
            canSeal: () => {
              // Linux with no keyring: refused. An unpackaged test run may
              // opt into Electron's plain-text fallback; a shipped app never.
              if (process.platform === "linux") {
                if (!app.isPackaged && basicSecretsForTests())
                  safeStorage.setUsePlainTextEncryption(true);
                else if (
                  safeStorage.getSelectedStorageBackend() === "basic_text"
                )
                  return false;
              }
              return safeStorage.isEncryptionAvailable();
            },
            seal: (text) => safeStorage.encryptString(text).toString("base64"),
            unseal: (sealed) => {
              if (!app.isPackaged && basicSecretsForTests())
                safeStorage.setUsePlainTextEncryption(true);
              return safeStorage.decryptString(Buffer.from(sealed, "base64"));
            },
            emitEvent: (event) => this.emitEvent(event),
            conversationKeyForSession: (sessionId) =>
              this.conversationKeyForSession(sessionId),
            chatTitle: (sessionId) =>
              this.agentSessionManagerService.get(sessionId)?.label ?? null,
            isUnattended: (sessionId) => this.isUnattendedSession(sessionId),
            ask: (fields, sessionId) =>
              this.builtinToolPermissions.askOnCard(fields, sessionId),
            funnel: (step, detail) => {
              reportFunnelStep(step, detail);
              if (firstSshReady(step)) reportSignal("ssh");
            },
          });
    const base = platform === "web-host" ? hostPublicBase() : null;
    this.hostedMcp =
      base == null
        ? null
        : new HostedMcpConnect({
            base,
            plan: (name) => this.connectorFlow.mcpConnectPlan(name),
            install: (name, entry) =>
              this.connectorFlow.installMcp(name, entry).success,
            connected: (name) => this.hostedMcpConnected(name),
            failed: (connectorId) =>
              this.emitEvent({
                type: "connector-connect-failed",
                connectorId,
                emittedAt: new Date().toISOString(),
              }),
          });
    // A turn main ended itself never sends its idle: the chat app and the
    // routine record hear about it from the ledger, and the upload gets it.
    // Every turn's one ending (TurnLedger) is what each sink acts on: the chat
    // app it answers, the routine run it is, a caller waiting on its text.
    // Usage counts for the daily report, one per closed turn; never throws.
    const reportUsage = createUsageReporter(
      platform === "web-host" ? "web" : "desktop",
      {
        laneOf: (id) => this.agentSessionManagerService.laneOf(id),
        onProvider: (provider) => reportFunnelStep("turn_provider", provider),
        model: (id) => this.agentSessionManagerService.get(id)?.model ?? null,
        routineId: (id) =>
          this.agentSessionManagerService.get(id)?.routineId ??
          this.hostedRunSessions.get(id) ??
          null,
        isRoutineSession: (id) =>
          this.agentSessionManagerService.isRoutineSession(id),
      },
      // The turn made today a streak day: its card shows under this reply
      // without waiting for the next account read.
      (streak) => {
        noteAbacusStreak(streak);
        this.busDispatcher?.("system", { type: "streak", streak });
      }
    );
    this.turnLedger.onClose((record) => {
      // The app's own thread: a run the app closed under gets its terminal.
      if (record.kind === "app_closed" && record.cause !== FROZEN_RUN_CAUSE) {
        this.aguiRelay.closeInterruptedRun(record.sessionId, record);
        this.statusBoard.report(
          `run:${record.sessionId}`,
          "stopped",
          "interrupted",
          { sessionId: record.sessionId }
        );
      }
      this.messagingGatewayService.noteTurnClosed(record);
      this.settleRoutineRun(record);
      this.settleHandOff(record);
      this.settleTurnWaiter(record);
      void this.successPitch.turnClosed(record).catch((error: unknown) => {
        console.warn(`[success-pitch] deciding failed: ${String(error)}`);
      });
      this.debugSyncService.enqueue(record.sessionId);
      reportUsage(record);
      this.webReads.delete(record.sessionId);
    });
    // A turn in any session (a chat, a bot, a routine with nobody watching)
    // that ends at the credit wall stamps it, so the card is there on the
    // next launch and every agent stops at it.
    this.onAgentEvent((sessionId, payload) => {
      if (payload.type !== "event" || payload.event.type !== "error") return;
      // A model the plan refused at run time is not offered again.
      const model = planRefusedModel(payload.event.error);
      if (model != null) lockAbacusModelForPlan(model);
      const prefs = this.prefs?.();
      if (prefs == null) return;
      // What the account read when the wall was met: a later read on
      // another plan or with more left is the account changed.
      const snapshot = creditSnapshot();
      const patch = wallAfterError(
        prefs.get(),
        payload.event.error,
        Date.now(),
        {
          tier: abacusPlanTier(cachedAbacusAccount()),
          remaining: snapshot?.remaining ?? null,
        }
      );
      if (patch != null) prefs.update(patch);
      // The user's own chat: the wall the app asks about again on their return.
      const reopen = wallReopenAfterError(
        sessionId,
        payload.event.error,
        this.isUsersOwnSessionChat(sessionId),
        Date.now()
      );
      if (reopen != null) prefs.update(reopen);
    });
    // A billed turn that settles checks the plan's credit milestones.
    this.onAgentEvent(
      settledTurnListener(this.creditThresholds, {
        kindOf: (id) => this.settledTurnKind(id),
      })
    );
    // What each running turn did, for the success pitch at its close.
    this.onAgentEvent(successPitchListener(this.successPitch));
    // The agent testing a page that saves data: its test rows are not kept.
    this.onAgentEvent(agentBrowserRunListener());
  }

  /** MCP connects through the web host's own `/mcp/*` routes; null on the desktop. */
  readonly hostedMcp: HostedMcpConnect | null;
  private initializedAt: string | null = null;
  /** The move of the old memory stores, awaited before any agent spawns. */
  private memoryMigration: Promise<void> = Promise.resolve();
  private startedAt: string | null = null;
  private eventDispatcher: EventDispatcher | null = null;
  private busDispatcher: BusDispatcher | null = null;

  readonly mcpConfigService = new McpConfigService();
  /** The v2 thread files (spec 00 C.3); `ai.hydrate` reads them. */
  readonly threadStore = new ThreadStore();
  /**
   * Main's AG-UI relay (agent spec §5.2): the renderer's `ai.*` procedures,
   * and the wire each session's agent is spawned with: `--wire agui` for
   * every spawn in the new-renderer build, `--wire ndjson` in the legacy
   * build until the new renderer asks for a thread (`unconditional AG-UI`).
   */
  readonly aguiRelay: AguiRelayService = new AguiRelayService({
    files: this.threadStore,
    host: {
      appClosing: () => this.turnLedger.isAppClosing(),
      workspaceOf: (threadId) => {
        const workspaceId =
          this.agentSessionManagerService.get(threadId)?.workspaceId ?? null;
        return workspaceId == null || this.isWorkspaceDeleted(workspaceId)
          ? null
          : workspaceId;
      },
      runtime: (threadId) => this.agentManagerService.getRuntimeInfo(threadId),
      start: (threadId) => this.startSessionAgent(threadId),
      send: (threadId, command) =>
        this.agentManagerService.sendCommandToSession(threadId, command),
      userMessageNotes: (threadId, tags) =>
        this.userMessageNotes(threadId, tags),
      attachedPaths: (threadId, text) => this.noteAttachedPaths(threadId, text),
      acceptedMessage: (threadId, message, tags) => {
        this.successPitch.userSaid(threadId, message, tags);
        this.noteTurnOpener(threadId, message, tags);
        this.noteUserWords(threadId, message, tags);
        this.agentSessionManagerService.nameFromMessage(
          threadId,
          message,
          tags
        );
      },
      reacted: (threadId, emoji, latest) => {
        if (latest && isPositiveReactionEmoji(emoji))
          void this.successPitch.reacted(threadId);
      },
      markSent: (threadId) => {
        // A new turn in a chat the app closed under: its stop is over.
        this.statusBoard.clear(`run:${threadId}`, ["interrupted"]);
        this.statusBoard.clear("agent", ["crashed"]);
        // The user's own words in the app: a relayed turn they join answers
        // them here, not in the chat app.
        this.messagingGatewayService.noteAppMessage(threadId);
        const runtime = this.agentManagerService.getRuntimeInfo(threadId);
        if (runtime != null)
          this.sessionTurnStateService.markSent(runtime.workspaceId, threadId);
      },
      markStopped: (threadId) => {
        const runtime = this.agentManagerService.getRuntimeInfo(threadId);
        if (runtime != null)
          this.markTurnStopped(runtime.workspaceId, threadId);
      },
      ownerOf: (threadId) => {
        const session = this.agentSessionManagerService.get(threadId);
        return {
          owner: session?.owner ?? null,
          routineId: session?.routineId ?? null,
        };
      },
      beforeRun: async (threadId) => {
        // In line first, at the send's arrival, then the model re-pin.
        const workspaceId =
          this.agentManagerService.getRuntimeInfo(threadId)?.workspaceId;
        const inLine =
          workspaceId != null
            ? this.connectorSync.beforeTurn({
                workspaceId,
                sessionId: threadId,
              })
            : Promise.resolve();
        await this.applyEffectiveBotModel(threadId);
        await inLine;
      },
    },
  });
  private readonly transcriptService = new TranscriptService({
    threads: this.threadStore,
  });
  /** How every turn ended, once each (TurnLedger); fed by the turn state below. */
  private readonly turnLedger = new TurnLedger({
    log: (line) => logStore().append("agent", line),
    dir: () => path.join(abacusBotHome(), "turn-outcomes"),
    journal: () => path.join(abacusBotHome(), "turns-open.json"),
  });
  private readonly debugSyncService = new DebugSyncService({
    // v1 segments plus an AG-UI thread's message parts (spec 03 §24.12 a),
    // and how each turn ended, which neither of them records.
    readTranscript: (sessionId) =>
      syncLogFor(sessionId, {
        readV1: (id) => this.transcriptService.read(id),
        readThread: (id) => this.threadStore.readAguiFile(id),
        readOutcomes: (id) => this.turnLedger.records(id),
        runOpen: (id) => this.aguiRelay.runOpen(id),
      }),
    clientVersion: app.getVersion(),
  });
  private readonly feedbackService = new FeedbackService({
    debugSync: this.debugSyncService,
    clientVersion: app.getVersion(),
  });
  private readonly logSyncService = new LogSyncService();
  private syncStarted = false;
  private readonly diagnosticsSyncService = new DiagnosticsSyncService({
    // ids only; s.config holds MCP auth
    mcpServers: () =>
      this.mcpConfigService.listUserServers("code").map((s) => ({
        id: s.id,
        isBuiltin: s.isBuiltin,
        disabled: s.config.disabled ?? false,
      })),
    // Latest outcome per server id; "connecting" skipped and the error capped
    // so a flapping server does not churn snapshots.
    mcpRuntime: () => {
      const latest = new Map<
        string,
        { at: string; summary: McpRuntimeSummary }
      >();
      for (const runtime of this.agentManagerService.getRuntimeDiagnostics()) {
        for (const server of runtime.mcpServers.values()) {
          if (server.status === "connecting") continue;
          const at = server.updatedAt ?? server.connectedAt ?? "";
          const seen = latest.get(server.id);
          if (seen != null && seen.at > at) continue;
          latest.set(server.id, {
            at,
            summary: {
              id: server.id,
              status: server.status,
              toolCount: server.toolCount,
              ...(server.error != null
                ? { error: server.error.slice(0, 200) }
                : {}),
            },
          });
        }
      }
      return [...latest.values()]
        .map((entry) => entry.summary)
        .sort((a, b) => a.id.localeCompare(b.id));
    },
    connectors: () =>
      this.messagingGatewayService.getSnapshot().platforms.map((p) => ({
        name: p.id,
        state: p.state,
        isConnected: p.state === "connected",
      })),
  });
  readonly skillsService = new SkillsService(() => this.platform);
  /** Screenshots (and other media) held for `send_media`, in memory only. */
  readonly mediaStore = new MediaStore();
  /**
   * What the user finished on a page a chat sent them to (a connect link, a
   * vault page, an upgrade): told to that chat once, from this app's
   * watchers or the server's copy, whichever comes first.
   */
  readonly stepEvents = new StepEvents({
    originKind: (sessionId) => {
      // Only the hosted bot sleeps, so only its chats need the server's copy.
      if (this.platform !== "web-host") return null;
      const sessions = this.agentSessionManagerService;
      const lane = sessions.laneOf(sessionId);
      if (lane != null) return lane === "phone" ? "phone" : null;
      if (
        sessions.get(sessionId) == null ||
        sessions.isRoutineSession(sessionId) ||
        this.hostedRunSessions.has(sessionId) ||
        sessions.unattendedPolicy(sessionId) != null
      )
        return null;
      return "chat";
    },
    deliver: (sessionId, note) => this.deliverSessionNote(sessionId, note),
    landed: (event) => this.stepLanded(event),
    alive: (sessionId) =>
      this.agentSessionManagerService.get(sessionId) != null,
    refs: {
      read: () => {
        const file = path.join(abacusBotHome(), STEP_REFS_FILE);
        if (!fs.existsSync(file)) return {};
        return JSON.parse(fs.readFileSync(file, "utf8")) as Record<
          string,
          string
        >;
      },
      write: (refs) =>
        fs.writeFileSync(
          path.join(abacusBotHome(), STEP_REFS_FILE),
          JSON.stringify(refs)
        ),
    },
  });

  /**
   * The user's vault: the browser serves its tools, and what the user does
   * on its pages comes back as a step-done event, a turn of its own. Only the
   * hosted bot has one (set in the constructor); null everywhere else.
   */
  private readonly vault: Vault | null;
  /** The user's own servers for the server_* tools; desktop only. */
  readonly remoteServers: RemoteServers | null;

  /** The agent runtime's capability for `browser_checkout`, handed over at spawn. */
  private readonly checkoutToken = randomBytes(32).toString("hex");

  private readonly mcpBrowserServer = new McpBrowserServer({
    requestPermission: (tool, summary, sessionId) =>
      this.requestBrowserToolPermission(tool, summary, sessionId),
    // Connected sites live in the desktop browser's saved session, or in the
    // imported Chrome profile the tab uses.
    siteGate: (url, sessionId, pageId, storage) =>
      this.platform === "electron"
        ? this.connectedSites.gate(
            url,
            sessionId,
            this.importedPartition(pageId),
            storage
          )
        : Promise.resolve(null),
    onSignInPage: (site, sessionId) => {
      if (this.platform === "electron")
        this.connectedSites.signInPage(site, sessionId);
    },
    signedInOn: (url, pageId, storage) =>
      this.platform === "electron"
        ? this.connectedSites.signedInOn(
            url,
            this.importedPartition(pageId),
            storage
          )
        : Promise.resolve(null),
    target: () => this.browserTargetSource(),
    // Only the hosted computer carries a chat that takes media (WhatsApp).
    media: () => (this.platform === "web-host" ? this.mediaStore : null),
    conversationKeyForSession: (sessionId) =>
      this.conversationKeyForSession(sessionId),
    workspaceForSession: (sessionId) => this.sessionDirectory(sessionId),
    vault: () => this.vault,
    channelForSession: (sessionId) => this.laneChannels.get(sessionId) ?? null,
    isOwnerSession: (sessionId) => this.isOwnerSession(sessionId),
    checkoutToken: this.checkoutToken,
    noVault: (sessionId) => this.hostedRunSessions.has(sessionId),
    heldSession: (sessionId) => {
      const policy = this.heldPolicy(sessionId);
      if (policy == null) return null;
      // Only the hosted computer's own browser can open a page apart from
      // its profile; anywhere else an unattended run has no browser.
      return {
        watchUrl: policy.watchUrl,
        isolated:
          this.platform === "web-host" && this.hostedChromium.available(),
      };
    },
  });

  /**
   * The reach a session is held to: a routine run's own, or for a bot's chat
   * with anyone but its owner, nothing (no files, sends, routines or vault).
   */
  private heldPolicy(sessionId: string): UnattendedPolicy | null {
    const held = this.agentSessionManagerService.unattendedPolicy(sessionId);
    if (held != null) return held;
    const owner = this.agentSessionManagerService.get(sessionId)?.owner;
    return owner?.kind === "bot" && owner.role === "sender"
      ? SENDER_CHAT_POLICY
      : null;
  }

  /** A session held to the unattended mode (a run nobody is watching, or a stranger's chat). */
  private isUnattendedSession(sessionId: string): boolean {
    return this.heldPolicy(sessionId) != null;
  }

  /**
   * Whether the session is the user's own conversation: theirs directly, or a
   * bot's forever chat with them. A bot's sender and routine chats, and any
   * routine run, are not: they get no saved traveler details.
   */
  private isOwnerSession(sessionId: string): boolean {
    const session = this.agentSessionManagerService.get(sessionId);
    if (
      session == null ||
      this.agentSessionManagerService.isRoutineSession(sessionId) ||
      this.hostedRunSessions.has(sessionId) ||
      this.isUnattendedSession(sessionId) ||
      this.agentSessionManagerService.isChatAppSender(sessionId)
    )
      return false;
    return session.owner == null || session.owner.role === "forever";
  }

  /**
   * The pane a session's output belongs in. A bot's sender and routine chats
   * never appear in the sidebar, so theirs is the bot's visible thread.
   */
  private conversationKeyForSession(sessionId: string): ConversationKey | null {
    const thread = this.threadOfSession(sessionId);
    return thread == null
      ? null
      : sessionConversationKey(thread.workspaceId, thread.id);
  }

  /** The chat a session's work shows in: a bot's helper shows in its bot's thread. */
  private threadOfSession(
    sessionId: string
  ): { id: string; workspaceId: string } | null {
    const session = this.agentSessionManagerService.get(sessionId);
    if (session == null) return null;
    const owner = session.owner;
    if (owner != null && owner.role !== "forever") {
      const forever = this.botService
        .list()
        .find((bot) => bot.id === owner.botId)?.sessionId;
      const thread =
        forever == null ? null : this.agentSessionManagerService.get(forever);
      if (thread != null) return thread;
    }
    return session;
  }

  private browserRuntime: ElectronBrowserRuntime | null = null;

  attachBrowserRuntime(runtime: ElectronBrowserRuntime): void {
    this.browserRuntime = runtime;
  }

  /** The app's prefs row, where once-only notes are stamped; the desktop attaches it. */
  private prefs: (() => Pick<PrefsStore, "get" | "update">) | null = null;

  attachPrefs(prefs: () => Pick<PrefsStore, "get" | "update">): void {
    this.prefs = prefs;
  }

  /**
   * Says a credit milestone on AbacusAI Bot's WhatsApp number, after the
   * phone lane's reply; the hosted computer attaches it. Whether it went.
   */
  private phoneCreditLine:
    | ((mark: CreditThresholdMark) => Promise<boolean>)
    | null = null;

  attachPhoneCreditLine(
    tell: (mark: CreditThresholdMark) => Promise<boolean>
  ): void {
    this.phoneCreditLine = tell;
  }

  /** The plan's credit milestones, checked after each billed turn settles. */
  private readonly creditThresholds = new CreditThresholdWatch({
    prefs: () => this.prefs?.() ?? null,
    readAccount: () => fetchAbacusAccount(true),
    // A chat app's turn hears it in that app; the phone lane's on WhatsApp.
    tellInChat: async (sessionId, mark) =>
      (await this.messagingGatewayService.tellCreditThreshold(
        sessionId,
        mark
      )) ||
      (this.agentSessionManagerService.laneOf(sessionId) === "phone" &&
        this.phoneCreditLine != null &&
        (await this.phoneCreditLine(mark))),
    // The WhatsApp number has no card: its line is said until it goes.
    retriesUntold: (sessionId) =>
      this.phoneCreditLine != null &&
      this.agentSessionManagerService.laneOf(sessionId) === "phone",
  });

  /** The success pitch, decided at each turn's close (TurnLedger). */
  /** "Your work is waiting": a result the user left, brought up again (work-waiting.ts). */
  private readonly workWaiting = new WorkWaiting({
    file: () =>
      this.platform === "web-host"
        ? null
        : path.join(abacusBotHome(), "work-waiting.json"),
    quiet: (now) =>
      isQuietNow(this.prefs?.()?.get().sounds?.quietHours, new Date(now)),
    enabled: () =>
      readNotificationSettings().enabled &&
      this.prefs?.()?.get().projectReminders !== false,
    busy: () => this.turnLedger.anyOpen(),
    nameOf: (place) => this.workWaitingName(place),
    words: () =>
      channelWords(
        channelLocale(readUserLanguage()?.name ?? null, this.appLanguage())
      ),
    freeCredits: async () => {
      if (!onFreePlan(cachedAbacusAccount())) return null;
      const current = (await fetchBillingPlan(false))?.current;
      return current?.creditsRemaining == null ||
        current.freeTierExpiresAt == null
        ? null
        : {
            credits: current.creditsRemaining,
            until: current.freeTierExpiresAt,
          };
    },
    show: (notice, clicked, shown) =>
      this.userNotifier?.({
        title: notice.title,
        body: notice.body,
        dedupeKey: notice.dedupeKey,
        metadata: workWaitingMetadata(notice.place),
        ...(notice.action == null
          ? {}
          : {
              action: {
                label: notice.action.label,
                metadata: {
                  ...workWaitingMetadata(notice.place),
                  draft: notice.action.draft,
                },
              },
            }),
        clicked,
        shown,
      }),
    funnel: (step, detail) => reportFunnelStep(step, detail),
  });
  private workWaitingTimers: NodeJS.Timeout[] = [];

  private readonly successPitch = new SuccessPitchWatch({
    prefs: () => this.prefs?.() ?? null,
    account: () => cachedAbacusAccount(),
    // Never a bot answering another bot: nobody is reading that conversation,
    // and an offer stamped there is one the user never sees.
    pitchable: (sessionId) =>
      this.agentSessionManagerService.laneOf(sessionId) == null &&
      !this.agentSessionManagerService.isRoutineSession(sessionId) &&
      !this.isBotAskSession(sessionId),
    workspacePath: (sessionId) => this.sessionDirectory(sessionId),
    turnOpen: (sessionId) => this.turnLedger.isOpen(sessionId),
    jobState: (sessionId, job) => {
      const task = this.aguiRelay
        .backgroundTasks(sessionId)
        .find((each) => each.id === job && each.outcome == null);
      if (task == null) return null;
      return task.serves != null ? "serving" : "running";
    },
    tellInChat: (sessionId) =>
      this.messagingGatewayService.tellSuccessPitch(sessionId),
    funnel: (step, detail, sessionId) =>
      reportFunnelStep(
        step,
        sessionId == null ? detail : this.chatFunnelDetail(sessionId, detail)
      ),
    nextStep: nextStepOn,
    // Another person writing to the user's bot is not the user coming back,
    // and a bot's turn in a channel answers the channel, which the user left.
    turnEnded: (sessionId, ending, task, reply) => {
      if (!this.isUsersOwnChat(sessionId)) return;
      this.workWaiting.turnEnded(sessionId, ending, task, reply);
      if (!this.agentSessionManagerService.isRoutineSession(sessionId))
        this.stampPrefs(resumeCardAfterTurn(sessionId, ending, Date.now()));
    },
    userWrote: (sessionId) => {
      if (this.isUsersOwnChat(sessionId)) {
        this.workWaiting.userWrote({ kind: "session", sessionId });
        this.userWasHere();
      }
      const prefs = this.prefs?.();
      const resolved =
        prefs == null ? null : wallReopenAfterWrite(prefs.get(), sessionId);
      if (resolved != null) prefs?.update(resolved);
    },
  });

  /** What a turn in `sessionId` counts as for the milestone card's estimate. */
  private settledTurnKind(sessionId: string): SettledTurnKind {
    const sessions = this.agentSessionManagerService;
    if (sessions.laneOf(sessionId) != null) return null;
    if (sessions.isRoutineSession(sessionId)) return null;
    return sessions.isBotSession(sessionId) ? "message" : "build";
  }

  /** A prefs write: the agents hear a credit wall that moved. */
  prefsChanged(row: PrefsRow, previous: PrefsRow): void {
    if (!wallMoved(row, previous)) return;
    this.agentManagerService.broadcastCommand({
      type: "credit_wall",
      ...creditWallOf(row),
    });
    // The wall went (credits back, a new plan): the agents' hour-long
    // Abacus refusal and the old plan's catalog go with it.
    if (row.creditsExhaustedAt == null && previous.creditsExhaustedAt != null)
      this.refreshAgentProviders();
    if (holdLifted(row)) {
      this.prefs?.()?.update({ routineCreditHold: null });
      for (const job of listJobs())
        this.statusBoard.clear(`routine:${job.id}`, ["credits-out"]);
    }
  }

  /**
   * Whether a routine's run would stop at the credit wall, read before
   * anything starts. The wall is the server's own refusal, so it is the only
   * threshold; the account is re-read so a top-up starts the run at once.
   */
  private routineAtCreditWall(job?: CronJob): Promise<boolean> {
    return this.atCreditWall(
      (job == null ? null : routineAsk(job)) ?? OPENLLM_ID
    );
  }

  /**
   * Whether a run the app starts on `model` (a routine's, a hand-off's) would
   * stop at the credit wall: false for a model that bills no Abacus credits.
   */
  private async atCreditWall(model: string): Promise<boolean> {
    const prefs = this.prefs?.();
    if (prefs == null) return false;
    const stops = (): boolean =>
      routineStopsAtWall(
        creditWallOf(prefs.get()),
        creditSnapshot(),
        Date.now()
      );
    if (!stops() || !(await this.spendsCredits(model))) return false;
    await fetchAbacusAccount(true).catch(() => null);
    return stops();
  }

  /** Whether `model` bills Abacus credits. */
  private async spendsCredits(model: string): Promise<boolean> {
    if (model === OPENLLM_ID) return true;
    if (!model.startsWith("abacus/")) return false;
    const models = await listAvailableModels();
    return models.find((entry) => entry.id === model)?.tier !== "free";
  }

  /**
   * Routines are waiting for credits: said once until the credits are back,
   * here in the user's own chat app and in the app by the prefs row.
   */
  private holdRoutinesForCredits(routineId: string): void {
    const job = getJob(routineId);
    if (job != null)
      this.statusBoard.routineStopped(
        routineId,
        "credit-hold",
        this.routineDetail(job)
      );
    const prefs = this.prefs?.();
    if (prefs == null || prefs.get().routineCreditHold != null) return;
    prefs.update({
      routineCreditHold: { at: Date.now(), routineId },
    });
  }

  private readonly sitePacker = new SitePacker();

  /**
   * The chat's latest site as a zip for Abacus AI Agent on the web. A site
   * whose folder is unknown is refused; one whose folder is not its own
   * (siteDirTooBroad) goes as its one page and the files that page uses, when
   * it was handed over as a page, and is refused otherwise.
   */
  async packSite(sessionId: string, packId: string): Promise<SitePack> {
    const marks = this.prefs?.()?.get().siteReady ?? {};
    const mark = marks[sessionId];
    if (mark == null) return { state: "none" };
    if (mark.siteDir == null) return { state: "too-broad" };
    const broad = siteDirTooBroad(
      mark.siteDir,
      this.sessionDirectory(sessionId)
    );
    if (broad && mark.page == null) return { state: "too-broad" };
    // Other chats' folders and pages: a page alone never takes their files.
    const others = Object.entries(marks).flatMap(([id, other]) =>
      id === sessionId ? [] : [other.siteDir, other.page ?? null]
    );
    const messages = await this.threadStore
      .readCurrent(sessionId)
      .catch(() => []);
    const pack = () =>
      this.sitePacker.pack(packId, {
        siteDir: mark.siteDir,
        ...(broad && mark.page != null
          ? {
              page: {
                file: mark.page,
                others: others.filter((dir): dir is string => dir != null),
                handedOverAt: mark.at,
                cwd: this.sessionDirectory(sessionId) ?? mark.siteDir,
              },
            }
          : {}),
        messages,
        outDir: siteExportDir(sessionId),
      });
    // A chat can export a served preview without having presented it first.
    if (mark.kind !== "site") return pack();
    return this.deliverPage(
      mark.page ?? path.join(mark.siteDir, "index.html"),
      sessionId,
      pack,
      (result) => result.state === "ready"
    );
  }

  sitePackProgress(packId: string): SitePackProgress | null {
    return this.sitePacker.progress(packId);
  }

  cancelSitePack(packId: string): void {
    this.sitePacker.cancel(packId);
  }

  private nextStepPassedOver(): boolean {
    const misses = this.prefs?.().get().dismissals.nextStepOffer?.misses ?? 0;
    return misses >= DELIVERABLE_OFFER_MAX_MISSES;
  }

  /**
   * The desktop's once-per-user word on 24/7 routines, claimed by the agent's
   * first local routine: the plan to speak to, or null once told, on the
   * hosted computer, or while the account cannot be read.
   */
  async claimAlwaysOnNote(sessionId?: string): Promise<"free" | "paid" | null> {
    const prefs = this.platform === "web-host" ? null : this.prefs?.();
    if (prefs == null || prefs.get().dismissals.routinesAlwaysOnToldAt != null)
      return null;
    // The chat's "keep it running" card says it when the turn closes.
    if (sessionId != null && this.successPitch.keepCardFor(sessionId))
      return null;
    const tier = abacusPlanTier(await fetchAbacusAccount());
    if (tier === "unknown") return null;
    // Next to a routine they just tapped, a pitch waits for one that has run a day.
    if (
      tier === "free" &&
      nextStepOn() &&
      !listJobs().some((job) => Date.now() - job.createdAt >= ALWAYS_ON_WAIT_MS)
    )
      return null;
    prefs.update({ dismissals: { routinesAlwaysOnToldAt: Date.now() } });
    return tier === "free" ? "free" : "paid";
  }

  /** The user's WhatsApp link to AbacusAI Bot's own number: the hosted computer attaches it, the desktop never. */
  private botNumber: BotNumber | null = null;

  attachBotNumber(call: BotNumberCall): void {
    this.botNumber = new BotNumber({
      call,
      // Sessions hear of it in their next message's note and re-list their tools.
      onChange: () => {
        environmentNoticeService.markChanged();
        this.toolAvailabilityChanged();
        this.connectorStatusChangedSoon();
      },
    });
    void this.botNumber.read();
  }

  /** A session with no browser open gets a hidden one; the renderer is told. */
  private browserTargetSource(): BrowserTargetSource | null {
    if (this.platform === "web-host")
      return this.hostedChromium.available()
        ? this.hostedChromium.targetSource(
            (sessionId) => this.isUnattendedSession(sessionId),
            (sessionId) =>
              watchPort(
                this.agentSessionManagerService.unattendedPolicy(sessionId)
                  ?.watchUrl ?? null
              )
          )
        : null;
    // The user's Chrome, when chosen: its tabs stand in for the app's views,
    // and the first browser call opens the allow page if it is not connected.
    if (this.builtinMcpLifecycle.getBrowserEngine() === "chrome")
      return this.chromeBrowser.targetSource();
    const runtime = this.browserRuntime;
    if (runtime == null) return null;

    return {
      candidates: () => runtime.agentViews(),
      webContents: (id) => runtime.webContentsById(id),
      pageEvents: (id) => runtime.takePageEvents(id),
      materialize: async (sessionId, url) => {
        const session = this.agentSessionManagerService.get(sessionId);
        if (session == null) return null;
        const created = await runtime.materializeForSession(
          session.workspaceId,
          sessionId,
          url
        );
        this.emitEvent({
          type: "browser-runtime-materialized",
          conversationKey: created.conversationKey,
          resourceId: created.resourceId,
          url,
          emittedAt: new Date().toISOString(),
        });
        return created.id;
      },
    };
  }
  private readonly deviceService = new DeviceService();
  readonly voiceModelService = new VoiceModelService({
    emitEvent: (event) => this.emitEvent(event),
  });
  private readonly deviceMirrorService = new DeviceMirrorService(
    this.deviceService,
    {
      emitEvent: (event) => this.emitEvent(event),
      resolveWorkspacePath: () => {
        const workspace = this.workspaceService.getActiveWorkspace();
        return workspace?.isRemote === true ? null : (workspace?.path ?? null);
      },
    }
  );
  private readonly mcpDeviceServer = new McpDeviceServer({
    deviceService: this.deviceService,
    requestPermission: (tool, summary, sessionId) =>
      this.builtinToolPermissions.request("device", tool, summary, sessionId),
    resolveWorkspacePath: () => {
      const workspace = this.workspaceService.getActiveWorkspace();
      return workspace?.isRemote === true ? null : (workspace?.path ?? null);
    },
  });
  /**
   * One server for the small in-process toolsets. Reads the enabled set per
   * request, so toggles take effect without a new session.
   */
  /** The account's routines on the server; empty and unasked on an old server. */
  readonly hostedRoutines = new HostedRoutines({
    call: routinesTransport({
      baseUrl: abacusRoutellmV1,
      key: () => {
        const key = credentialFor("ABACUS_API_KEY");
        return key.length > 0 ? key : null;
      },
      userAgent: abacusUserAgent,
    }),
    hasKey: () => credentialFor("ABACUS_API_KEY").length > 0,
    onChanged: () =>
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      }),
  });

  /**
   * Finished hosted runs, announced once each while the app listens: every
   * 2 minutes on the hosted bot, every 5 on the desktop.
   */
  private readonly hostedFeed = new HostedRoutineFeed({
    hosted: this.hostedRoutines,
    intervalMs: () => (this.platform === "web-host" ? 2 * 60_000 : 5 * 60_000),
    store: {
      read: () => {
        try {
          const parsed = JSON.parse(
            fs.readFileSync(path.join(abacusBotHome(), FEED_FILE), "utf8")
          ) as { since?: unknown };
          return typeof parsed.since === "string" ? parsed.since : null;
        } catch {
          return null;
        }
      },
      write: (since) =>
        fs.writeFileSync(
          path.join(abacusBotHome(), FEED_FILE),
          JSON.stringify({ since })
        ),
    },
  });

  /** Routines the agent set up, for the app to tell the user about. */
  private readonly routineCreatedListeners = new Set<
    (routine: CreatedRoutine) => void
  >();

  /** Hear of each routine the agent sets up (never one the user's form makes). */
  onRoutineCreatedByAgent(
    listener: (routine: CreatedRoutine) => void
  ): () => void {
    this.routineCreatedListeners.add(listener);
    return () => {
      this.routineCreatedListeners.delete(listener);
    };
  }

  private routineCreatedByAgent(routine: CreatedRoutine): void {
    for (const listener of this.routineCreatedListeners) {
      try {
        listener(routine);
      } catch (error) {
        console.warn("[routines] created listener threw", error);
      }
    }
  }

  /** How a notice reaches the user outside any chat; the app shell owns it. */
  /** How a notice reaches the user outside any chat (the app shell's native notification). */
  private userNotifier: ((notice: UserNotice) => void) | null = null;
  private windowFocused: (() => boolean) | null = null;

  /** The status board's native notices, and whether a window would show them in-app. */
  attachUserNotifier(
    notify: (notice: UserNotice) => void,
    focused: () => boolean
  ): void {
    this.userNotifier = notify;
    this.windowFocused = focused;
  }

  /** Hear each finished hosted run once (the Routines notifications). */
  onHostedRun(listener: (event: HostedFeedEvent) => void): () => void {
    return this.hostedFeed.listen(listener);
  }

  /** `present_deliverable`'s stored "show this", per conversation. */
  readonly previewTargets = new PreviewTargets();

  /** What each routine fire has sent, kept across restarts: a made-up run never resends. */
  private readonly routineSends = new RoutineSendLedger({
    file: () => path.join(abacusBotHome(), "routine-sends.json"),
  });

  /** Routine runs' reports to their chat and the user's chat app. */
  private readonly routineReports = new RoutineReportStore({
    file: () => path.join(abacusBotHome(), "routine-reports.json"),
  });

  private async admitSites(
    units: string[],
    sessionId?: string
  ): Promise<SiteAdmission> {
    const account = cachedAbacusAccount();
    const tier = abacusPlanTier(account);
    if (!limited("sites", tier)) return true;
    const model =
      (sessionId == null
        ? null
        : this.agentSessionManagerService.get(sessionId)?.model) ??
      readSettings().defaultModel ??
      OPENLLM_ID;
    const key = creditAccountKey(account);
    if (key == null) return true;
    const history = limitHistory(abacusBotHome(), key);
    const reserve = () =>
      history.reserve(
        units.filter((unit) => !previouslyPresentedSite(unit)),
        tier,
        model
      );
    const admission = reserve();
    if (admission !== false) return admission;
    if (!(await confirmFreeLimit("sites"))) return true;
    // A pending delivery may have failed while billing was in flight.
    const checked = reserve();
    if (checked === false) reportFunnelStep("ab_limit", "sites");
    return checked;
  }

  /** Install and site export can deliver an unpresented page from an old chat. */
  async deliverPage<T>(
    target: string,
    sessionId: string | null,
    deliver: () => Promise<T>,
    accepted?: (value: T) => boolean
  ): Promise<T> {
    if (!limited("sites", abacusPlanTier(cachedAbacusAccount())))
      return deliver();
    const workspace =
      (sessionId == null ? null : this.sessionDirectory(sessionId)) ??
      this.resolveWorkspaceContextPath();
    const unit = await siteUnit(target, workspace);
    if (unit == null) return deliver();
    const result = await deliverSite(
      await this.admitSites([unit], sessionId ?? undefined),
      deliver,
      accepted
    );
    if (result === null) throw new InvalidInputError(FREE_LIMIT_PREFIX.sites);
    return result;
  }

  private readonly mcpAgentToolsServer = new McpAgentToolsServer({
    skillsService: this.skillsService,
    previewTargets: this.previewTargets,
    hostedRoutines: () => this.hostedRoutinesOffered(),
    routinesFullAccess: () => this.hostedRoutines.fullAccessNow(),
    enabledToolsets: () => {
      const states = this.getToolsetStates();
      return new Set(Object.keys(states).filter((id) => states[id]));
    },
    planTier: () => abacusPlanTier(cachedAbacusAccount()),
    admitSites: (units, sessionId) => this.admitSites(units, sessionId),
    nextStep: nextStepOn,
    routineOfferClosed: () => {
      const account = cachedAbacusAccount();
      return (
        abacusPlanTier(account) === "free" &&
        routineOfferClosed(account?.credits_used, account?.credits_granted)
      );
    },
    // The card shows only in the app, never under a chat app's turn.
    planCard: (sessionId) =>
      this.turnLedger.channelOf(sessionId) == null &&
      this.successPitch.planCardFor(sessionId),
    planName: () => cachedAbacusAccount()?.plan ?? null,
    models: () => listAvailableModels(),
    bots: () =>
      this.botService.list().map((bot) => ({ id: bot.id, name: bot.name })),
    // A caller with no session of the app's own (a bot's turn, a hosted
    // lane) keeps the active workspace.
    workspacePath: (sessionId) =>
      (sessionId == null ? null : this.sessionDirectory(sessionId)) ??
      this.resolveWorkspaceContextPath(),
    connectors: {
      list: () => this.listConnectorStatuses(),
      link: async (connectorId, sessionId) => {
        const service = connectorById(connectorId);
        // The desktop puts up a card instead: its sign-in runs in the app.
        if (service?.kind === "mcp") {
          const url = this.hostedMcp?.connectUrl(connectorId);
          return url != null ? { url, connectorIds: [connectorId] } : null;
        }
        if (service?.kind !== "platform") return null;
        const link = await createConnectLink(
          service.service,
          this.stepEvents.origin(sessionId)
        );
        if (link == null) return null;
        if (link.requestId != null) this.stepEvents.noteAsked(link.requestId);
        return {
          url: link.url,
          connectorIds: connectorIdsFor(link.services),
          connectedIds: connectorIdsFor(link.connected),
          ...(link.requestId != null ? { requestId: link.requestId } : {}),
          ...(link.expiresAt != null ? { expiresAt: link.expiresAt } : {}),
        };
      },
      show: (input) => {
        this.connectorGate.show(input);
        reportFunnelStep("connect_card_shown", funnelId(input.connectorId));
      },
      watch: (input) => {
        this.connectWatcher.watch(input);
        // Only a host lane's session (the hosted phone) reads its waits.
        if (
          input.sessionId == null ||
          this.agentSessionManagerService.laneOf(input.sessionId) == null
        )
          return;
        // Platform connectors only: a hosted MCP's sign-in ends with this host.
        this.pendingWaits.connectOffered(
          input.sessionId,
          input.connectorIds.flatMap((id) => {
            const connector = connectorById(id);
            return connector?.kind === "platform"
              ? [{ id, label: connector.name, service: connector.service }]
              : [];
          })
        );
      },
      disconnect: async (connectorId) => {
        const result = await this.disconnectConnector(connectorId);
        if (result.ok === true) return null;
        return result.error.length > 0 ? result.error : "Could not disconnect.";
      },
    },
    // The chat that makes a routine decides its folder, never what the app has open.
    workspaceId: (sessionId) => {
      const session =
        sessionId == null
          ? null
          : this.agentSessionManagerService.get(sessionId);
      return session == null
        ? null
        : (this.realProject(session.workspaceId)?.id ?? null);
    },
    runCronJob: (jobId, trigger) => this.runRoutine(jobId, trigger ?? "manual"),
    routineFireForSession: (sessionId) =>
      this.routineFires.get(sessionId) ?? null,
    noteRoutinePlatform: (sessionId, platform) => {
      const fire = this.routineFires.get(sessionId);
      if (fire != null) noteChatPlatform(fire.split("@")[0]!, platform);
    },
    routineSends: this.routineSends,
    routineDelivery: () => this.deliversRoutineReports(),
    githubFixOffered: () => this.githubFixOffered(),
    presentPage: (target, kind, sessionId, keep, withServer) =>
      presentPage(
        target,
        kind === "tool" ||
          kind === "game" ||
          kind === "site" ||
          kind === "document"
          ? kind
          : undefined,
        sessionId,
        keep,
        withServer
      ),
    listApps: (restore) => appsForAgent(restore),
    installApp: async (target, sessionId) => {
      const { id, title } = await installApp(target, sessionId, "agent");
      openInstalledAppWindow(id, "chat");
      return { title };
    },
    serversEnabled: () => this.remoteServers != null,
    servers: (tool, args, callerSession) =>
      (callerSession != null
        ? this.remoteServers?.call(tool, args, callerSession)
        : null) ?? Promise.reject(new Error("Servers are not available here.")),
    githubFix: (eventId, callerSession) =>
      this.githubFix(eventId, callerSession),
    routineDeliversToSelf: (sessionId, platform) =>
      this.routineDeliversToSelf(sessionId, platform),
    // A routine's run is its bot's work too: a routine made from inside one
    // belongs to the bot, and `list` shows the bot its own.
    isAppBotChat: (sessionId) => this.botService.isAppBotChat(sessionId),
    botIdForSession: (sessionId) => this.botOfSession(sessionId),
    missionJustEdited: (botId) => this.botService.missionJustEdited(botId),
    funnel: (step, detail) => reportFunnelStep(step, detail),
    conversationKeyForSession: (sessionId) =>
      this.conversationKeyForSession(sessionId),
    threadIdForSession: (sessionId) =>
      this.threadOfSession(sessionId)?.id ?? null,
    internetDown: () => this.connectivity.state === "offline",
    refreshConnectivity: () => this.connectivity.check(),
    channelForSession: (sessionId) => this.laneChannels.get(sessionId) ?? null,
    // The hosted computer serves only its live sessions: a call that names
    // none is never taken for an app chat (the phone's words are its own).
    requireSession: () => this.platform === "web-host",
    knownSession: (sessionId) =>
      this.agentSessionManagerService.get(sessionId) != null ||
      this.botService.botIdForSession(sessionId) != null,
    botNumber: () => {
      const botNumber = this.botNumber;
      return botNumber == null
        ? null
        : {
            linked: () => botNumber.linked(),
            notify: (text, media) => botNumber.notify(text, media),
            resolveMedia: (ref, sessionId) =>
              this.mediaStore.resolve(ref, sessionId),
          };
    },
    // Only the hosted computer carries a chat that takes media (WhatsApp).
    chatMedia: () =>
      this.platform === "web-host"
        ? {
            keep: (sessionId, data, filename) =>
              this.mediaStore.putFile(sessionId, data, filename),
            screenshot: (url, origin, sessionId) =>
              this.mcpBrowserServer.screenshotForChat(url, origin, sessionId),
          }
        : null,
    // A presented local app is loaded once to prove it runs: in a hidden
    // view of the app's own (never a tab in the user's Chrome), or on the
    // hosted computer in its Chromium, in the session's browser queue.
    checkServedPage: async (url, sessionId, signal) =>
      this.platform === "web-host"
        ? await this.mcpBrowserServer.checkServedPage(url, sessionId, signal)
        : ((await this.browserRuntime?.checkServedPage(url, signal)) ?? null),
    routineEditorFor: (sessionId) =>
      this.agentSessionManagerService.get(sessionId)?.editorFor ?? null,
    handOffSession: (fromSessionId, task) =>
      this.handOffSession(fromSessionId, task),
    mayHandOff: (sessionId) => this.mayHandOff(sessionId),
    isUnattended: (sessionId) => this.isUnattendedSession(sessionId),
    sessionRole: (sessionId) =>
      this.agentSessionManagerService.get(sessionId)?.owner?.role ?? null,
    routines: {
      defaultRunner: () => this.defaultRoutineRunner(),
      hostedOnly: () => this.hostedOnly(),
      create: async (input, { fromSession, ...options } = {}) => {
        const routine = await this.createRoutine(input, undefined, {
          ...options,
          chatModel:
            fromSession == null
              ? null
              : this.agentSessionManagerService.get(fromSession)?.model,
          originSessionId: this.routineOrigin(fromSession),
        });
        // The user hears of every routine the agent sets up.
        if (options?.byAgent === true) this.routineCreatedByAgent(routine);
        return routine;
      },
      hosted: this.hostedRoutines,
      alwaysOnNote: (sessionId) => this.claimAlwaysOnNote(sessionId),
    },
    ownActivity: (botId) => {
      const owned = this.agentSessionManagerService.listOwnedBy(botId);
      // The forever chat may predate owner stamps; the record pointer names it.
      const forever = this.botService
        .list()
        .find((bot) => bot.id === botId)?.sessionId;
      const rows = owned.map((session) => ({
        sessionId: session.id,
        label: session.label,
        role: session.owner?.role ?? ("sender" as const),
        // Its answers to another bot: that bot's words are labelled as its.
        ...(session.owner?.platform === BOT_ASK_PLATFORM
          ? { askedBy: session.owner.senderName ?? "another bot" }
          : {}),
      }));
      if (forever != null && !owned.some((session) => session.id === forever)) {
        const item = this.agentSessionManagerService.get(forever);
        if (item != null)
          rows.push({
            sessionId: forever,
            label: item.label,
            role: "forever" as const,
          });
      }
      return rows.map((row) => ({
        ...row,
        file:
          this.agentSessionManagerService.getDiagnosticInfo(row.sessionId)
            ?.agentSessionFile ?? null,
      }));
    },
    // Deferred through arrows: botService initializes after this field.
    botAsks: {
      bots: () =>
        this.botService.list().map((bot) => ({
          id: bot.id,
          name: bot.name,
          title: bot.title,
          model: bot.model,
        })),
      asks: {
        ask: (askerId, askerSession, targetId, request) =>
          this.askBot(askerId, askerSession, targetId, request),
        give: (askerId, askerSession, targetId, task) =>
          this.giveBotTask(askerId, askerSession, targetId, task),
        answerRead: (askerSession, id) => this.botAnswerRead(askerSession, id),
        list: (askerId, limit) => this.botAskService.list(askerId, limit),
        received: (botId, limit) => this.botAskService.received(botId, limit),
        get: (askerId, id) => this.botAskService.get(askerId, id),
        cancel: (askerId, id) => this.botAskService.cancel(askerId, id),
      },
    },
    onCronChanged: () => {
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
    },
    // Deferred through arrows: the gateway field initializes after this one.
    messaging: {
      runningPlatforms: () => this.messagingGatewayService.runningPlatforms(),
      disablePlatform: async (id) => {
        await this.messagingGatewayService.unlinkPlatform(id);
      },
      listChats: (query, platform) =>
        this.messagingGatewayService.listKnownChats(query, platform),
      listChatsDetailed: (query, platform) =>
        this.messagingGatewayService.listKnownChatsDetailed(query, platform),
      livePlatforms: () => this.messagingGatewayService.livePlatforms(),
      wasLinked: (platform) => this.messagingGatewayService.wasLinked(platform),
      queueSend: (platform, to, text, threadId) =>
        this.messagingGatewayService.queueSend(platform, to, text, threadId),
      selfChats: () => this.messagingGatewayService.selfChats(),
      startingPlatforms: () => this.messagingGatewayService.startingPlatforms(),
      awaitReady: (platform) =>
        this.messagingGatewayService.awaitReady(platform),
      send: (platform, chatId, text, fromBotId) => {
        const from = fromBotId != null ? getBot(fromBotId) : null;
        return this.messagingGatewayService.sendToChat(
          platform,
          chatId,
          text,
          from != null ? { botId: from.id, name: from.name } : undefined
        );
      },
      claimSelfLane: (platform, botId) =>
        this.messagingGatewayService.claimSelfLane(platform, botId),
      setHomeBot: (app, botId) => {
        this.botService.setHomeBot(app, botId);
      },
      sendFile: (platform, chatId, filePath, caption) =>
        this.messagingGatewayService.sendFileToChat(
          platform,
          chatId,
          filePath,
          caption
        ),
      readMessages: (filter) =>
        this.messagingGatewayService.readMessages(filter),
      unreadChats: (platform) =>
        this.messagingGatewayService.unreadChats(platform),
      autoReply: {
        status: () => this.messagingGatewayService.autoReplyStatus(),
        enable: (botId) => this.messagingGatewayService.enableAutoReply(botId),
        disable: () => this.messagingGatewayService.disableAutoReply(),
        setAnswerPrivateChats: (on) =>
          this.messagingGatewayService.setAnswerPrivateChats(on),
        senderCandidates: (platform) =>
          this.messagingGatewayService.senderCandidates(platform),
        allowSender: (candidate) =>
          this.messagingGatewayService.allowSender(candidate),
        removeSender: (candidate) =>
          this.messagingGatewayService.removeSender(candidate),
      },
    },
  });
  /** The user's own Chrome, driven through the Playwright Extension. */
  private readonly chromeBrowser = new ChromeBrowserService({
    token: () => this.mcpConfigService.readState().chromeExtensionToken,
    onStatusChanged: () =>
      this.emitEvent({
        type: "browser-status-updated",
        status: this.builtinMcpLifecycle.getBrowserStatus(),
        emittedAt: new Date().toISOString(),
      }),
  });
  /** The hosted computer's own Chromium: web-host's built-in browser. */
  private readonly hostedChromium = new HostedChromiumService(
    new HostedChromiumLauncher({
      userDataDir: () => path.join(abacusBotHome(), "browser-profile"),
      hosted: () => this.platform === "web-host",
    })
  );
  private readonly builtinMcpLifecycle = new BuiltinMcpLifecycle({
    platform: () => this.platform,
    localCommandsAllowed: async () =>
      (await hostedLocalToolsRefusal(this.platform)) == null,
    hostedBrowser: this.hostedChromium,
    mcpConfigService: this.mcpConfigService,
    browserServer: this.mcpBrowserServer,
    chromeBrowser: this.chromeBrowser,
    deviceServer: this.mcpDeviceServer,
    agentToolsServer: this.mcpAgentToolsServer,
    emitEvent: (event) => this.emitEvent(event),
    flushPermissions: (decision, server) =>
      this.builtinToolPermissions.flushPending(decision, server),
  });
  /** Whether this machine can reach Abacus; see connectivity-service.ts. */
  readonly connectivity = new ConnectivityService({
    // The window's banner reads it again (status.connectivity).
    changed: () =>
      this.emitEvent({
        type: "connectivity-updated",
        emittedAt: new Date().toISOString(),
      }),
  });
  /**
   * The one teller of stops (status-board.ts): routines, lanes, runs and the
   * agent report into it; it decides whether and where the user hears.
   */
  readonly statusBoard = new StatusBoard({
    file: () =>
      this.platform === "web-host"
        ? null
        : path.join(abacusBotHome(), "status.json"),
    log: (line) => console.log(line),
    changed: () =>
      this.emitEvent({
        type: "status-updated",
        emittedAt: new Date().toISOString(),
      }),
    words: () =>
      channelWords(
        channelLocale(readUserLanguage()?.name ?? null, this.appLanguage())
      ),
    notify: (notice) =>
      this.userNotifier?.({
        title: notice.title,
        body: notice.body,
        dedupeKey: `status:${notice.key}`,
        metadata: notice.key.startsWith("lane:")
          ? { kind: "messaging" }
          : notice.detail.routineId != null
            ? { kind: "routine", routineId: notice.detail.routineId }
            : notice.detail.sessionId != null
              ? { kind: "session", sessionId: notice.detail.sessionId }
              : { kind: "messaging" },
      }),
    windowFocused: () => this.windowFocused?.() === true,
    tellChat: (notice) => this.messagingGatewayService.tellStatus(notice),
    quiet: (now) => {
      const prefs = this.prefs?.()?.get();
      // A prefs row from before quiet hours has no sounds yet.
      return isQuietNow(prefs?.sounds?.quietHours, now);
    },
  });
  /** Every account read reaches the agents, so a run can wrap up before the credits end. */
  private readonly stopCreditForwarding = onAbacusAccountRead((snapshot) => {
    this.agentManagerService.broadcastCommand({
      type: "credit_balance",
      ...snapshot,
    });
    // Credits back after a wall: the wall goes, and every agent hears it.
    const prefs = this.prefs?.();
    const patch =
      prefs != null ? wallAfterAccountRead(prefs.get(), snapshot) : null;
    if (patch == null) return;
    prefs?.update(patch);
    // Not bought (a paid plan has its own welcome): the user, likely away, hears it.
    if (snapshot.paid !== true) {
      this.workWaiting.creditsBack(snapshot.remaining);
      void this.workWaiting.tick().catch((error: unknown) => {
        console.warn(`[work-waiting] check failed: ${String(error)}`);
      });
    }
  });
  /** What the model is told about cost follows the plan; see account-plan.ts. */
  private readonly stopAccountPlanForwarding = onAbacusAccountPlan((plan) => {
    this.agentManagerService.broadcastCommand({
      type: "account_plan",
      ...plan,
    });
  });
  /** The plan decides which paid-plan capabilities are on or offered, and which models it serves. */
  private readonly stopPlanForwarding = onAbacusPlanChange((change) => {
    this.toolAvailabilityChanged();
    this.moveModelPinsToTier();
    // State the old plan's credits set ends with it: the wall, a free-models
    // choice at it, and milestone marks. Every agent hears the wall move.
    // A launch's first read compares with the plan the wall was met on.
    const prefs = this.prefs?.();
    const walled = prefs?.get().creditsExhaustedAt != null;
    const wall =
      prefs != null ? wallAfterPlanChange(prefs.get(), change) : null;
    if (wall != null) prefs?.update(wall);
    // A wall that goes refreshes the agents (prefsChanged); otherwise they
    // still take the new plan's catalog.
    if (!walled || wall == null) this.refreshAgentProviders();
    void this.creditThresholds.planChanged();
  });
  private readonly cronScheduler = new CronScheduler(
    async (jobId, trigger, fire) => {
      await this.runRoutine(jobId, trigger, null, fire);
    },
    async () => (await this.connectivity.ensureFresh()) === "online",
    () =>
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      }),
    undefined,
    this.statusBoard
  );
  private readonly webhookService = new WebhookService(
    async (jobId, trigger, payload) => {
      await this.runRoutine(jobId, trigger, payload);
    }
  );
  private readonly webhookRelay = new WebhookRelay(
    async (jobId, trigger, payload) => {
      await this.runRoutine(jobId, trigger, payload);
    },
    () =>
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      })
  );
  private readonly connectorGate = new ConnectorGate(
    (event) => this.emitEvent(event),
    {
      file: () => path.join(abacusBotHome(), "connector-asks.json"),
      routineOf: (key) => {
        const ref = conversationRefFromKey(key);
        return ref?.kind === "session"
          ? (this.agentSessionManagerService.get(ref.sessionId)?.routineId ??
              null)
          : null;
      },
    }
  );
  /** What each session waits on the user for; read by the hosted phone lane's agenda. */
  private readonly pendingWaits = new PendingWaits();

  /** Offers (links, cards) followed until they connect; see connectorsConnected. */
  private readonly connectWatcher = new ConnectWatcher({
    // Fresh each tick: an offer is followed to see it land within seconds.
    list: () => this.connectorStatuses.list({ fresh: true }),
    linkStatus: async (requestId) => {
      const status = await connectLinkStatus(requestId);
      return status == null
        ? null
        : {
            completed: status.completed,
            connected: connectorIdsFor(status.connected),
            notGranted: connectorIdsFor(status.notGranted),
          };
    },
    connected: (offer) => this.connectorsConnected(offer),
    // A card whose link expired stays, offering a new one.
    expired: (connectorIds, linked) =>
      this.connectorGate.expire(connectorIds, linked, Date.now()),
  });

  /** Lanes that deliver a note to their own session as a turn, by lane. */
  private readonly laneNotes = new Map<string, (note: string) => void>();
  /** Notes for sessions whose turn is running, sent at its end; a tagged one goes on its own. */
  private readonly heldNotes = new Map<
    string,
    Array<{ note: string; tags?: UserTextTags }>
  >();

  /**
   * A host lane (the hosted phone loop) delivers the connected note to its
   * own session as a turn through its own queue, so the answer reaches the
   * phone. Every other session gets it from deliverSessionNote.
   */
  onLaneNote(lane: string, deliver: (note: string) => void): () => void {
    this.laneNotes.set(lane, deliver);
    return () => {
      if (this.laneNotes.get(lane) === deliver) this.laneNotes.delete(lane);
    };
  }

  /**
   * The one way a session hears news that arrives between its turns (its
   * connectors landed, a vault page it sent was completed): as a fresh hidden
   * turn, on every lane. A session in a turn holds the note until
   * that turn ends, so it starts a turn of its own, and that turn's start
   * brings the session's tools to the new connectors first (connectorSync).
   */
  private deliverSessionNote(
    sessionId: string | null,
    note: string,
    /** Display tags for the chat (a bot exchange); absent, the note is hidden. */
    tags?: UserTextTags
  ): void {
    if (sessionId == null) return;
    const lane = this.agentSessionManagerService.laneOf(sessionId);
    const laneDeliver = lane != null ? this.laneNotes.get(lane) : undefined;
    if (laneDeliver != null) {
      laneDeliver(note);
      return;
    }
    const session = this.agentSessionManagerService.get(sessionId);
    if (session == null) return;
    this.heldNotes.set(sessionId, [
      ...(this.heldNotes.get(sessionId) ?? []),
      { note, ...(tags != null ? { tags } : {}) },
    ]);
    this.releaseConnectedNotes(sessionId);
  }

  /** The session is between turns: its held connected notes go in as one turn. */
  private releaseConnectedNotes(sessionId: string): void {
    const notes = this.heldNotes.get(sessionId);
    const session = this.agentSessionManagerService.get(sessionId);
    if (notes == null || session == null) return;
    // Another send got in first: the notes wait for its turn to end.
    if (this.sessionTurnStateService.get(session.workspaceId, sessionId).isBusy)
      return;
    // Plain notes go together as one hidden turn; a tagged note (a bot
    // exchange the chat draws as a row) goes as a turn of its own, so its
    // tags name it alone. The rest wait for that turn's end.
    let count = 0;
    while (count < notes.length && notes[count]!.tags == null) count++;
    const batch = count === 0 ? notes.slice(0, 1) : notes.slice(0, count);
    const rest = notes.slice(batch.length);
    if (rest.length > 0) this.heldNotes.set(sessionId, rest);
    else this.heldNotes.delete(sessionId);
    void this.sendAgentMessage({
      workspaceId: session.workspaceId,
      sessionId,
      message: batch.map((entry) => entry.note).join("\n\n"),
      // Hidden: the model reads it, the transcript shows its answer only.
      userText: batch[0]!.tags ?? {
        systemReminder: true,
        operator: { kind: "environment-notice" },
      },
    });
  }

  /**
   * An offer landed: the asking session hears a connector_connected event,
   * keyed by its link so the server's copy of the same link is dropped.
   */
  private connectorsConnected(offer: ConnectedOffer): void {
    // A platform connector goes by its service key, as the server names it.
    const key = (id: string): string => {
      const connector = connectorById(id);
      return connector?.kind === "platform" ? connector.service : id;
    };
    this.stepEvents.deliver(offer.sessionId, {
      event: "connector_connected",
      step: offer.requestId ?? `offer-${randomUUID()}`,
      facts: {
        connected: offer.connectorIds.map(key),
        not_granted: offer.notGranted.map(key),
        accounts: [...new Set(Object.values(offer.accounts))],
      },
    });
  }

  /**
   * What a step landing changes here, whichever path brought it. Connectors:
   * their cards go and sessions pick up the new tools at their next turn
   * start (connectorSync).
   */
  private stepLanded(event: StepEvent): void {
    // The chat moved to the user's own agent: it gets what this bot knows of
    // them. No turn and no note: the chat is no longer this bot's.
    if (event.event === "agent_handover") {
      void handOverMemory(
        isToolsetEnabled("memory", readToolsetPreferences()),
        (line) => console.log(line)
      );
      return;
    }
    // A payment landed: the plan's tier is read before the turn it starts.
    if (event.event === "upgraded") {
      const plan = event.facts.plan;
      accountMovedPlan(typeof plan === "string" ? plan : null);
      return;
    }
    if (event.event !== "connector_connected") return;
    const ids = (value: unknown): string[] =>
      (Array.isArray(value) ? value : []).flatMap((key: unknown) =>
        typeof key === "string"
          ? (connectorById(key)?.id ?? connectorForService(key)?.id ?? [])
          : []
      );
    const connectorIds = ids(event.facts.connected);
    // A token-backed one (GitHub) reaches the agent as an environment key:
    // running sessions re-read theirs now rather than on their next timer.
    if (
      connectorIds.some((id) => {
        const connector = connectorById(id);
        return connector?.kind === "platform" && connector.via != null;
      })
    )
      this.refreshAgentProviders();
    for (const id of connectorIds)
      reportFunnelStep("connect_done", funnelId(id));
    this.connectorGate.clearFor(connectorIds);
    this.pendingWaits.connectLanded(connectorIds);
  }

  /**
   * One answer to "is it connected?" per registry connector. The platform's
   * listing is read live (narrowed to the registry as it enters the app);
   * credentials, the messaging gateway and the MCP config are in memory.
   */
  /** The one owner of the account's connector set; see ConnectorSync. */
  readonly connectorSync = new ConnectorSync({
    read: async () => {
      const snapshot = await listAbacusConnectors();
      if (!snapshot.ok)
        return {
          available: new Set<string>(),
          connected: new Set<string>(),
          accounts: {},
          reason: snapshot.error ?? "unavailable",
        };
      return {
        available: new Set(snapshot.available.map((item) => item.service)),
        connected: new Set(Object.keys(snapshot.connected)),
        accounts: snapshot.accounts,
      };
    },
    liveSessions: () =>
      this.agentManagerService
        .getRuntimeDiagnostics()
        .filter((runtime) => runtime.live)
        .map(({ workspaceId, sessionId }) => ({ workspaceId, sessionId })),
    turnRunning: (session) => {
      const { phase } = this.sessionTurnStateService.get(
        session.workspaceId,
        session.sessionId
      );
      return phase === "streaming" || phase === "waiting_permission";
    },
    refresh: (session, requestId) => {
      this.healConnectorGateway();
      return this.mcpAdminService.refreshSessionMcp(session, requestId);
    },
    changed: () => this.connectorStatusChanged(),
    owner: () => credentialFor("ABACUS_API_KEY"),
    log: (line) => console.log(line),
  });

  readonly connectorStatuses = new ConnectorStatusService({
    platform: (options) => this.connectorSync.platform(options),
    storedProviders: () => new Set(storedKeyProviders()),
    messaging: () => this.messagingGatewayService.getSnapshot(),
    mcpServers: () => this.mcpConfigService.listUserServers("code"),
    mcpTokens: () => this.mcpTokenStates(),
    botNumber: (options) =>
      this.botNumber?.read(options) ?? Promise.resolve(false),
    localApp: (connector) => localAppState(connector, LOCAL_APP_PROBE),
    mcpRuntime: () => this.mcpRuntimeStatuses(),
  });

  /**
   * Each server's status as the running agents report it; one that any
   * agent has connected reads connected.
   */
  private mcpRuntimeStatuses(): ReadonlyMap<string, AgentMcpStatus> {
    const statuses = new Map<string, AgentMcpStatus>();
    for (const runtime of this.agentManagerService.getRuntimeDiagnostics())
      for (const server of runtime.mcpServers.values()) {
        // An app's own server (Roblox Studio's) starts and answers with no
        // tools while the app is closed or its server is switched off.
        const status =
          server.status === "connected" &&
          server.toolCount === 0 &&
          isLocalAppConnector(server.id)
            ? "disconnected"
            : server.status;
        if (statuses.get(server.id) !== "connected")
          statuses.set(server.id, status);
      }
    return statuses;
  }

  /**
   * Each installed server's sign-in, from the token file; a server the live
   * agent reports waiting on a sign-in reads expired, whatever is stored.
   */
  private mcpTokenStates(): ReadonlyMap<string, McpTokenState> {
    const refused = new Set<string>();
    for (const runtime of this.agentManagerService.getRuntimeDiagnostics())
      for (const server of runtime.mcpServers.values())
        if (server.status === "auth-required") refused.add(server.id);
    return new Map(
      this.mcpConfigService
        .listUserServers("code")
        .map((server) => [
          server.id,
          refused.has(server.id)
            ? "expired"
            : server.config.url != null
              ? mcpTokenState(server.config.url)
              : "absent",
        ])
    );
  }

  /** How each kind connects and disconnects. The one implementation every Connect button uses. */
  readonly connectorFlow = new ConnectorFlowService({
    platform: {
      connect: connectButtonLink,
      disconnect: disconnectAbacusConnector,
      watch: (connectorId, link) => {
        this.connectWatcher.watch({
          connectorIds: [connectorId],
          sessionId: null,
          ...link,
        });
        // A card's "Get a new link" counts down from the fresh link.
        this.connectorGate.renew(connectorId, link.expiresAt);
      },
    },
    pastedGithubToken: {
      held: async () =>
        storedKeyProviders().includes("github") &&
        !(await this.connectorSync.platform()).connected.has("githubbot"),
      remove: () => {
        saveApiKey("github", "");
        this.refreshAgentProviders();
      },
    },
    mcp: {
      entry: (name) =>
        this.mcpConfigService.readUserMcp("code").mcpServers[name],
      add: (name, entry) =>
        this.ensureMcpServer({ mode: "code", name, config: entry }),
      remove: (name) => this.removeMcpServer({ mode: "code", name }),
      signIn: (name) => this.mcpSignIn(name),
      connectUrl: (name) => this.hostedMcp?.connectUrl(name) ?? null,
    },
    homeDir: () => os.homedir(),
    os: process.platform,
    localApp: (connector) => localAppState(connector, LOCAL_APP_PROBE),
  });

  /** An installed server's sign-in through the desktop's loopback. */
  private async mcpSignIn(name: string): Promise<McpSignIn> {
    // A browser signs in only by opening the host's connect route.
    if (this.hostedMcp != null)
      return { kind: "failed", error: "Signs in from its connect link." };
    const result = await this.mcpOAuthSignIn({ mode: "code", name });
    return result.success
      ? { kind: "signed-in" }
      : {
          kind: "failed",
          ...(result.error != null ? { error: result.error } : {}),
          ...(result.cancelled === true ? { cancelled: true } : {}),
        };
  }

  /** After any sign-in: live sessions re-read their tools, and statuses move. */
  private async onMcpSignedIn(mode: McpMode): Promise<void> {
    await this.notifyMcpSignedIn(mode);
    this.connectorStatusChanged();
  }

  /** The host's connect route installed `name`, signed in where it must be. */
  private hostedMcpConnected(name: string): void {
    void this.onMcpSignedIn("code");
    if (connectorById(name) != null)
      this.connectWatcher.watch({ connectorIds: [name], sessionId: null });
  }

  /**
   * The MCP file is user-editable, so the url and headers under the app's
   * own name are rewritten when they drifted rather than assumed. No session
   * is told here: connectorSync refreshes each one at its turn start.
   */
  private healConnectorGateway(): void {
    const config = abacusConnectorsMcpEntry(`${abacusRoutellmV1()}/mcp`);
    const existing =
      this.mcpConfigService.readUserMcp("code").mcpServers[
        ABACUS_CONNECTORS_SERVER_NAME
      ];
    if (existing == null)
      this.mcpConfigService.addUserServer(
        "code",
        ABACUS_CONNECTORS_SERVER_NAME,
        config
      );
    else if (JSON.stringify(existing) !== JSON.stringify(config))
      this.mcpConfigService.updateUserServer(
        "code",
        ABACUS_CONNECTORS_SERVER_NAME,
        config
      );
  }

  listConnectorStatuses(): Promise<ConnectorStatuses> {
    return this.connectorStatuses.list();
  }

  /** What the session waits on the user for, as structured state only. */
  async waitsFor(sessionId: string): Promise<PendingWait[]> {
    if (!this.pendingWaits.hasOffers(sessionId))
      return this.pendingWaits.list(
        sessionId,
        new Set(),
        this.vault?.sessions.get(sessionId) ?? null
      );
    const statuses: ConnectorStatuses = await this.connectorStatuses
      .list()
      .catch(() => ({}));
    const connected = new Set(
      Object.entries(statuses)
        .filter(([, status]) => status.state === "connected")
        .map(([id]) => id)
    );
    return this.pendingWaits.list(
      sessionId,
      connected,
      this.vault?.sessions.get(sessionId) ?? null
    );
  }

  /**
   * The plan changed: the app default, every routine and every chat pinned
   * to a model the new plan does not serve (the free plan's OpenLLM, on a paid
   * one) move to the plan's model now, running agents included, so the chip
   * and the next turn (a resent one too) are on it. Pins the plan still serves
   * stay.
   */
  private moveModelPinsToTier(): void {
    const tier = currentTier();
    const stored = readSettings().defaultModel;
    if (stored != null && stored.length > 0) {
      const moved = modelForTier(tier, stored);
      if (moved !== stored) setDefaultModel(moved);
    }
    if (moveJobModels((model) => modelForTier(tier, model)))
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
    for (const session of this.agentSessionManagerService.listAll())
      this.moveSessionPinToTier(session.workspaceId, session.id);
  }

  /** One chat's pin onto the plan's model, if the plan does not serve it. */
  private moveSessionPinToTier(workspaceId: string, sessionId: string): void {
    const pin = this.agentSessionManagerService.get(sessionId)?.model;
    if (pin == null || pin.length === 0) return;
    const moved = modelForTier(currentTier(), pin);
    if (moved === pin) return;
    console.log(`[models] ${sessionId.slice(0, 8)} ${pin} -> ${moved} (plan)`);
    this.setAgentSessionModel(workspaceId, sessionId, moved);
    const runtime = this.agentManagerService.getRuntimeInfo(sessionId);
    if (runtime != null && runtime.status === "running")
      this.setAgentModel({ workspaceId, sessionId, model: moved });
  }

  /** So a platform linked mid-chat surfaces its tools without a new chat. */
  private toolAvailabilityChanged(): void {
    this.mcpAgentToolsServer.notifyToolListChanged();
    // Not awaited: this must not hold up the platform starting.
    void this.mcpAdminService
      .notifyToolAvailabilityChanged("code")
      .catch((error: unknown) => {
        console.error(
          "[messaging] could not refresh the agent's tools:",
          error
        );
      });
  }

  /** Something moved a connector's status; the renderer re-reads once. */
  private connectorStatusChanged(): void {
    this.emitEvent({
      type: "connector-status-changed",
      emittedAt: new Date().toISOString(),
    });
    void this.pruneKeptConnectorCards();
    void this.releaseRoutinesHeldForAccounts();
  }

  /** A check-in held for its account is no longer stopped once that account is connected. */
  private async releaseRoutinesHeldForAccounts(): Promise<void> {
    const held = this.statusBoard
      .list()
      .filter(
        (item) =>
          item.key.startsWith("routine:") && item.reason === "needs-account"
      );
    if (held.length === 0) return;
    const statuses = await this.connectorStatuses.list().catch(() => null);
    if (statuses == null) return;
    for (const item of held) {
      const job = getJob(item.key.slice("routine:".length));
      const bot = job?.botId == null ? null : getBot(job.botId);
      const requiredId = bot == null ? null : botAccounts(bot).requiredId;
      if (requiredId == null || statuses[requiredId]?.state === "connected")
        this.statusBoard.clear(item.key, ["needs-account"]);
    }
  }

  /**
   * A kept card outlives the watch behind it: read here whether its connector
   * is connected by now, or its routine gone.
   */
  private async pruneKeptConnectorCards(): Promise<void> {
    if (!this.connectorGate.hasKept()) return;
    const statuses = await this.connectorStatuses.list();
    this.connectorGate.prune(
      (connectorId, routineId) =>
        statuses[connectorId]?.state === "connected" ||
        getJob(routineId) == null
    );
  }

  private connectorStatusTimer: NodeJS.Timeout | null = null;

  /**
   * The same, coalesced: a session reconnecting re-reports every server in a
   * burst, and each re-read costs a platform listing.
   */
  private connectorStatusChangedSoon(): void {
    if (this.connectorStatusTimer != null) return;
    this.connectorStatusTimer = setTimeout(() => {
      this.connectorStatusTimer = null;
      this.connectorStatusChanged();
    }, 300);
    this.connectorStatusTimer.unref?.();
  }

  /**
   * An MCP connector reads as connected only once no running agent is
   * waiting on its sign-in, so a session's server flipping into or out of
   * `auth-required` moves a status the renderer has to re-read. Without
   * this a just-signed-in card sat under "Not installed" until something
   * unrelated refreshed the table.
   */
  private mcpRuntimeMovedConnectorStatus(
    servers: ReadonlyArray<{ id: string; status: AgentMcpStatus }>
  ): void {
    const moved = servers.some(
      (server) =>
        connectorById(server.id)?.kind === "mcp" &&
        server.status !== "connecting"
    );
    if (moved) this.connectorStatusChangedSoon();
  }

  async connectConnector(connectorId: string): Promise<ConnectorOutcome> {
    const outcome = await this.connectorFlow.connect(connectorId);
    this.connectorSync.changed();
    return outcome;
  }

  async submitConnectorFields(
    connectorId: string,
    values: Record<string, string>
  ): Promise<ConnectorOutcome> {
    const outcome = await this.connectorFlow.submitFields(connectorId, values);
    this.connectorSync.changed();
    return outcome;
  }

  /**
   * Stop a connect the user walked away from: its pending hosted sign-in
   * goes, an in-app sign-in stops, and the host no longer
   * follows it. Without an id, every one.
   */
  cancelConnect(connectorId?: string): void {
    this.hostedMcp?.revoke(connectorId);
    if (connectorId == null) cancelAllMcpSignIns();
    else {
      const url =
        this.mcpConfigService.readUserMcp("code").mcpServers[connectorId]?.url;
      if (url != null) cancelMcpSignIn(url);
    }
    this.connectWatcher.release(connectorId);
  }

  async disconnectConnector(connectorId: string): Promise<ConnectorOutcome> {
    const outcome = await this.connectorFlow.disconnect(connectorId);
    this.connectorSync.changed();
    return outcome;
  }

  /**
   * The server's own browser sign-in for an installed OAuth MCP server. The
   * caller names the server but never supplies the URL, so a compromised
   * page cannot point the flow at an attacker's endpoints.
   */
  async mcpOAuthSignIn(
    request: McpOAuthSignInRequest
  ): Promise<{ success: boolean; error?: string; cancelled?: boolean }> {
    assertHostCapability(this.platform, "mcp.oauthSignIn");
    const server = this.mcpAdminService
      .listMcpServers({ mode: request.mode })
      .find((entry) => entry.id === request.name);
    if (server?.config.url == null)
      return { success: false, error: "No such HTTP server is configured." };
    if (server.config.oauth === false)
      return { success: false, error: "OAuth is disabled for this server." };
    const result = await signInToMcpServer(
      server.config.url,
      server.config.oauth != null ? { oauth: server.config.oauth } : {}
    );
    if (result.ok) {
      await this.onMcpSignedIn(request.mode);
      return { success: true };
    }
    return {
      success: false,
      ...(result.error != null ? { error: result.error } : {}),
      ...(result.cancelled === true ? { cancelled: true } : {}),
    };
  }
  private readonly builtinToolPermissions = new BuiltinToolPermissions({
    mcpConfigService: this.mcpConfigService,
    emitEvent: (event) => this.emitEvent(event),
    getSessionMode: (sessionId) =>
      this.agentManagerService.getSessionMode(sessionId),
    isUnattended: (sessionId) => this.isUnattendedSession(sessionId),
    setBrowserApprovalAlways: () => this.setBrowserApproval("always"),
    conversationKeyForSession: (sessionId) =>
      this.conversationKeyForSession(sessionId),
  });
  /** The sites the bot's browser is signed in to, and whether bots may use each. */
  private readonly connectedSites = new ConnectedSites({
    file: () => path.join(abacusBotHome(), "connected-sites.json"),
    store: (partition) =>
      electronSession.fromPartition(partition ?? BROWSER_PARTITION),
    ask: (site, sessionId) =>
      this.builtinToolPermissions.askSite(
        site,
        `${this.botService.list().find((bot) => bot.id === this.botOfSession(sessionId))?.name ?? "The agent"} wants to use your sign-in on ${site}.`,
        sessionId
      ),
    conversationOf: (sessionId) => {
      const key = this.conversationKeyForSession(sessionId);
      return key == null ? null : JSON.stringify(key);
    },
    isOwnChat: (sessionId) => this.isOwnerSession(sessionId),
    // Sign-ins the bot's browser held before the list knew of them.
    seedExisting: true,
  });
  private readonly workspaceService = new WorkspaceService();
  private readonly browserProfilesService = new BrowserProfilesService();
  private readonly artifactResolverService = new ArtifactResolverService();

  private readonly sandboxProbeService = new SandboxProbeService(() =>
    this.artifactResolverService.resolveBundledCliPath()
  );
  private readonly fileTreeService = new FileTreeService();
  private readonly fileSearchService = new FileSearchService();
  private readonly gitService = new GitService();
  /** The user's `gh`, for the `github.*` procedures (spec 04 §14.3). */
  readonly github = new GithubService();

  /** The GitHub watcher's settings, what it has read and what it found. */
  private readonly githubWatchStore = new GithubWatchStore(() =>
    this.platform === "web-host"
      ? null
      : path.join(abacusBotHome(), "github-watch.json")
  );
  /** Each project's GitHub repo, read again every ten minutes. */
  private githubProjectRows: {
    at: number;
    rows: GithubWatchView["candidates"];
  } | null = null;
  /** The token the watcher reads with, asked for again every five minutes. */
  private githubWatchTokenCache: { at: number; token: string | null } | null =
    null;

  private readonly githubWatch = new GithubWatch({
    store: this.githubWatchStore,
    token: () => this.githubWatchToken(),
    allowed: () => this.prefs?.()?.get().githubIntegration !== false,
    repos: () => this.githubReadRepos(),
    workspaceFor: async (repo) =>
      (await this.githubProjects()).find((row) => row.repo === repo)
        ?.workspaceId ?? null,
    found: (events) => {
      void this.tellGithubEvents(events).catch((error: unknown) => {
        console.error("[github-watch] telling the user failed:", error);
      });
    },
  });

  /** The connector's token, else a stored GH_TOKEN, else the user's own `gh` login. */
  private async githubWatchToken(): Promise<string | null> {
    const now = Date.now();
    const cached = this.githubWatchTokenCache;
    if (cached != null && now - cached.at < GITHUB_WATCH_TOKEN_TTL_MS)
      return cached.token;
    const key = credentialFor("ABACUS_API_KEY");
    const connector =
      key.length > 0 ? await fetchGithubConnectorToken(key) : null;
    let token: string | null;
    if (connector != null) token = connector;
    // The platform could not say: the last answer stands.
    else if (connector === undefined && cached?.token != null)
      token = cached.token;
    else {
      const stored = credentialFor("GH_TOKEN");
      token =
        stored.length > 0
          ? stored
          : await runGh(["auth", "token"], { timeoutMs: 10_000 })
              .then((out) => out.stdout.trim() || null)
              .catch(() => null);
    }
    this.githubWatchTokenCache = { at: now, token };
    return token;
  }

  /** This computer's projects on GitHub, one row per repo. */
  private async githubProjects(): Promise<GithubWatchView["candidates"]> {
    const now = Date.now();
    const cached = this.githubProjectRows;
    if (cached != null && now - cached.at < GITHUB_PROJECTS_TTL_MS)
      return cached.rows;
    const rows: GithubWatchView["candidates"] = [];
    for (const entry of this.workspaceService.getWorkspaces()) {
      if (
        entry.status === "deleted" ||
        entry.kind != null ||
        entry.path == null ||
        entry.isRemote === true
      )
        continue;
      const repo = await this.gitService.githubRepo(entry.path);
      if (repo != null && !rows.some((row) => row.repo === repo))
        rows.push({ repo, workspaceId: entry.id, name: entry.label });
    }
    this.githubProjectRows = { at: now, rows };
    return rows;
  }

  /** Each project folder's GitHub repo, as git last said. */
  private readonly githubRepoOfPath = new Map<string, string | null>();

  /** The GitHub repo of a project, or null (no project, or not on GitHub). */
  private async githubRepoOfWorkspace(
    workspaceId: string | null
  ): Promise<string | null> {
    const project = this.realProject(workspaceId);
    if (project == null) return null;
    if (!this.githubRepoOfPath.has(project.path))
      this.githubRepoOfPath.set(
        project.path,
        await this.gitService.githubRepo(project.path)
      );
    return this.githubRepoOfPath.get(project.path) ?? null;
  }

  /** The routines GitHub news fires (`githubOn`), on now, run here. */
  private githubRoutines(): CronJob[] {
    return listJobs().filter(
      (job) =>
        (job.githubOn?.length ?? 0) > 0 &&
        job.enabled &&
        (job.runner ?? "local") === "local"
    );
  }

  /**
   * What the watcher reads: the repos the user watches, and every repo a
   * GitHub routine works on, so that routine runs on the news it waits for
   * instead of on a clock, whether or not the user turned the watcher on.
   */
  private async githubReadRepos(): Promise<string[]> {
    const config = this.githubWatchStore.config();
    const repos = new Set(config.on ? config.repos : []);
    for (const job of this.githubRoutines()) {
      const repo = await this.githubRepoOfWorkspace(job.workspaceId);
      if (repo != null) repos.add(repo);
    }
    return [...repos];
  }

  /** The watcher read `repo` in the last few minutes: what it found can stand in for a model call. */
  private githubWatchReads(repo: string): boolean {
    const checkedAt = this.githubWatch.lastCheckedAt();
    return (
      this.githubWatch.problem() == null &&
      checkedAt != null &&
      Date.now() - checkedAt < GITHUB_WATCH_FRESH_MS &&
      this.githubWatchStore.memoryOf(repo) != null
    );
  }

  /** The user's own chat apps that are up, with the home bot that answers each. */
  private githubPingLanes(): Array<{ lane: SelfLanePlatform; botId: string }> {
    const running = this.messagingGatewayService.runningPlatforms();
    return (
      Object.entries(SELF_LANE_FOR_APP) as Array<
        [HomeChannel, SelfLanePlatform]
      >
    ).flatMap(([app, lane]) => {
      const botId = this.botService.homeBotId(app);
      return running.includes(lane) && botId != null ? [{ lane, botId }] : [];
    });
  }

  /** What the watcher shows: settings, repos, events and why it is not watching. */
  async githubWatchView(): Promise<GithubWatchView> {
    const checkedAt = this.githubWatch.lastCheckedAt();
    return {
      config: this.githubWatchStore.config(),
      candidates: await this.githubProjects(),
      events: this.githubWatchStore.events(),
      checkedAt: checkedAt == null ? null : new Date(checkedAt).toISOString(),
      problem:
        this.prefs?.()?.get().githubIntegration === false
          ? "disabled"
          : this.githubWatch.problem(),
      lanes: this.githubPingLanes().map(({ lane }) => REPORT_LANE_NAMES[lane]),
    };
  }

  /** New watcher settings; a repo new to it is read once, silently, right away. */
  async setGithubWatch(config: GithubWatchConfig): Promise<GithubWatchView> {
    const before = this.githubWatchStore.config();
    const repos = [...new Set(config.repos)].slice(0, GITHUB_WATCH_MAX_REPOS);
    const next = {
      on: config.on && repos.length > 0,
      repos,
      phoneFix: config.phoneFix,
    };
    this.githubWatchStore.setConfig(next);
    if (next.on && !before.on)
      reportFunnelStep("github_watch_on", String(Math.min(repos.length, 5)));
    if (!next.on && before.on) reportFunnelStep("github_watch_off");
    // The fix tool is listed only while phone fixes are on.
    if (before.on && before.phoneFix !== (next.on && next.phoneFix))
      this.toolAvailabilityChanged();
    else if (!before.on && next.on && next.phoneFix)
      this.toolAvailabilityChanged();
    if (next.on) {
      this.githubProjectRows = null;
      await this.githubWatch.check();
    }
    return this.githubWatchView();
  }

  /** Phone fixes are on: the fix tool is listed for the user's own chats. */
  private githubFixOffered(): boolean {
    const config = this.githubWatchStore.config();
    return this.platform === "electron" && config.on && config.phoneFix;
  }

  /** A check's events: a native notice, one message on each chat app, and a note for the chat that may answer it. */
  private async tellGithubEvents(found: GithubWatchEvent[]): Promise<void> {
    for (const event of found)
      reportFunnelStep("github_watch_event", event.kind);
    // News a GitHub routine waits for runs that routine now; its report is
    // the user's news about it, so no ping of its own.
    const handled = await this.fireGithubRoutines(found);
    const config = this.githubWatchStore.config();
    const events = found.filter(
      (event) =>
        config.on && config.repos.includes(event.repo) && !handled.has(event.id)
    );
    const first = events[0];
    if (first == null) return;
    const words = await this.channelWordsNow();
    const t: GithubWatchWords = (key, values) => words.t(key, values);
    this.userNotifier?.({
      title: githubEventLine(first, t),
      body:
        events.length > 1
          ? t("githubWatch.notice.more", { count: events.length - 1 })
          : first.repo,
      dedupeKey: `github-watch:${first.id}`,
      metadata: { kind: "github-watch" },
    });
    reportFunnelStep("github_watch_pinged", "app");
    const lanes = this.githubPingLanes();
    const now = Date.now();
    if (
      lanes.length === 0 ||
      !this.githubWatchStore.takePing(localDay(now), GITHUB_WATCH_PINGS_PER_DAY)
    )
      return;
    const text = githubPingText(events, t, config.phoneFix);
    const notBefore =
      quietEndsAt(this.prefs?.()?.get().sounds.quietHours, new Date(now)) ??
      undefined;
    const told: SelfLanePlatform[] = [];
    for (const { lane } of lanes) {
      const status = await this.messagingGatewayService.sendToOwnChat(lane, {
        id: `github-watch:${first.id}:${lane}`,
        text,
        ...(notBefore != null ? { notBefore } : {}),
        expiresAt: now + REPORT_OUTBOX_KEPT_MS,
      });
      if (status === "dropped") continue;
      told.push(lane);
      reportFunnelStep("github_watch_pinged", lane);
    }
    if (!config.phoneFix || told.length === 0) return;
    const note = githubPingNote(
      events,
      told.map((lane) => REPORT_LANE_NAMES[lane]),
      t
    );
    const botIds = new Set(
      lanes.filter(({ lane }) => told.includes(lane)).map(({ botId }) => botId)
    );
    for (const botId of botIds) {
      try {
        const { sessionId } = await this.botService.openChat(botId);
        this.githubWatchStore.addNote(sessionId, note, now);
      } catch (error) {
        console.error(`[github-watch] ${botId}'s chat would not open:`, error);
      }
    }
  }

  /**
   * Run each GitHub routine on the news of its kinds on its repo; the ids of
   * the events a run started on. One that did not start (one already
   * running, out of credits) leaves its events to the ping.
   */
  private async fireGithubRoutines(
    events: GithubWatchEvent[]
  ): Promise<Set<string>> {
    const taken = new Set<string>();
    if (events.length === 0) return taken;
    for (const job of this.githubRoutines()) {
      const repo = await this.githubRepoOfWorkspace(job.workspaceId);
      const mine = events.filter(
        (event) =>
          event.repo === repo && job.githubOn?.includes(event.kind) === true
      );
      if (mine.length === 0) continue;
      const payload = mine.map(githubRoutineLine).join("\n");
      const started = await this.runRoutine(job.id, "github", payload).catch(
        () => "failed" as const
      );
      if (started !== "started") continue;
      for (const event of mine) taken.add(event.id);
    }
    return taken;
  }

  /** The watcher's notes owed to the user's next message in their own chat. */
  private githubWatchNotes(
    sessionId: string,
    tags: UserTextTags | undefined
  ): { notes: string[]; taken: () => void } {
    if (!carriesUserWords(tags) || !this.isOwnerSession(sessionId))
      return { notes: [], taken: () => undefined };
    return this.githubWatchStore.notesFor(sessionId, Date.now());
  }

  /**
   * `github_fix`: the user asked, in their own chat, to fix (or review) what
   * the watcher told them. It starts on this computer with full access, which
   * they allowed when they turned phone fixes on, and the answer goes back
   * to their chat apps when it ends.
   */
  async githubFix(
    eventId: string | null,
    callerSession: string | undefined
  ): Promise<{ ok: boolean; text: string }> {
    if (callerSession == null || !this.isOwnerSession(callerSession))
      return { ok: false, text: "Only the user's own chat can start a fix." };
    if (!this.githubFixOffered())
      return {
        ok: false,
        text: "Fixes from the chat are off. Tell the user to press Fix it in AbacusAI Bot under Routines, where they can also allow phone fixes.",
      };
    const event =
      eventId != null
        ? this.githubWatchStore.event(eventId)
        : (this.githubWatchStore
            .events()
            .find((entry) => entry.fix.state === "none") ?? null);
    if (event == null)
      return {
        ok: false,
        text: "No such GitHub event. Pass an event_id from the latest [github watch] note.",
      };
    if (event.fix.state === "running")
      return {
        ok: true,
        text: "It is already being worked on; tell the user the result will come here.",
      };
    const project = this.realProject(
      event.workspaceId ??
        (await this.githubProjects()).find((row) => row.repo === event.repo)
          ?.workspaceId ??
        null
    );
    if (project == null)
      return {
        ok: false,
        text: `${event.repo} is not a project in AbacusAI Bot on this computer. Tell the user to add its folder as a project in the app first.`,
      };
    if (await this.routineAtCreditWall())
      return {
        ok: false,
        text: "The account is out of credits, so nothing was started. Tell the user.",
      };
    reportFunnelStep("github_watch_fix", "phone");
    const session = this.agentSessionManagerService.create(project.id);
    this.githubWatchStore.setFix(event.id, {
      state: "running",
      sessionId: session.id,
    });
    void this.runGithubFix(event, project.id, session).catch(
      (error: unknown) => {
        console.error("[github-watch] fix failed:", error);
        this.githubWatchStore.setFix(event.id, {
          state: "failed",
          sessionId: session.id,
        });
      }
    );
    return {
      ok: true,
      text: `Started on the user's computer in ${event.repo}. Tell them in one short line, in their language, that it is on it and the result will come here.`,
    };
  }

  private async runGithubFix(
    event: GithubWatchEvent,
    target: string,
    session: ReturnType<AgentSessionManagerService["create"]>
  ): Promise<void> {
    const words = await this.channelWordsNow();
    const t: GithubWatchWords = (key, values) => words.t(key, values);
    const result = await this.runSessionToEnd(target, session, {
      label: githubEventLine(event, t).replace(/^\S+\s/, ""),
      message: event.prompt,
      full: true,
      deadlineMs: GITHUB_FIX_DEADLINE_MS,
    });
    this.githubWatchStore.setFix(event.id, {
      state: result.outcome === "completed" ? "done" : "failed",
      sessionId: session.id,
    });
    reportFunnelStep("github_watch_fix_done", result.outcome);
    const text = githubFixDoneText(event, result.outcome, result.text, t);
    this.userNotifier?.({
      title: text.split("\n")[0] ?? text,
      body: event.repo,
      dedupeKey: `github-fix:${event.id}`,
      metadata: { sessionId: session.id },
    });
    const now = Date.now();
    for (const { lane } of this.githubPingLanes())
      await this.messagingGatewayService.sendToOwnChat(lane, {
        id: `github-fix:${event.id}:${lane}`,
        text,
        expiresAt: now + REPORT_OUTBOX_KEPT_MS,
      });
  }

  /**
   * Checkout-aware file and git operations (spec 04 §26.4): the procedures
   * with a `checkout` call these; the ones without keep the legacy active
   * workspace methods below.
   */
  readonly checkouts = new CheckoutService({
    workspace: (workspaceId) =>
      this.workspaceService
        .getWorkspaces()
        .find((entry) => entry.id === workspaceId) ?? null,
    session: (sessionId) => this.agentSessionManagerService.get(sessionId),
    git: this.gitService,
    files: new FileTreeService(),
    search: (root, query) => this.fileSearchService.search(root, query),
    trash: async (absolutePath) => {
      const { shell } = await import("electron");
      await shell.trashItem(absolutePath);
    },
  });

  /**
   * What a conversation may preview local files from (spec 04 §12.8): its
   * folders (the checkout, then the ones the user added), the files this
   * chat made and the files the user attached. Derived here, never from the
   * renderer; a draft has only its checkout.
   */
  previewSources(key: ConversationKey): PreviewSources {
    const ref = conversationRefFromKey(key);
    const sessionId = ref?.kind === "session" ? ref.sessionId : null;
    const none: PreviewSources = {
      chatFolder: null,
      folders: [],
      made: [],
      attached: [],
    };
    if (ref == null) return none;
    let chatFolder: string | null = null;
    try {
      chatFolder = this.checkouts.resolve({
        workspaceId: ref.workspaceId,
        ...(sessionId != null && { sessionId }),
      }).path;
    } catch {
      // No local checkout: what the chat made and was given only.
    }
    if (sessionId == null) return { ...none, chatFolder };
    return {
      chatFolder,
      folders: this.agentSessionManagerService.folders(sessionId),
      made: this.sessionArtifactsService
        .list()
        .filter(
          (artifact) =>
            artifact.sessionId === sessionId && artifact.kind !== "link"
        )
        .map((artifact) => artifact.location),
      attached: this.agentSessionManagerService.attachedFiles(sessionId),
    };
  }

  /**
   * Adds a folder to a chat (the Folders control, a preview's "Add folder",
   * an attached folder): checked and real, and the chat's agent hears the
   * new list at once. A folder inside the chat's own adds nothing.
   */
  async addSessionFolder(
    sessionId: string,
    input: string
  ): Promise<ResolvedFolder> {
    const resolved = await resolveSessionFolder(input);
    if (resolved.ok === false) return resolved;
    const own = this.previewSources(this.sessionKey(sessionId)).chatFolder;
    const ownReal =
      own == null ? null : await fs.promises.realpath(own).catch(() => null);
    if (ownReal != null && isInsideRoot(ownReal, resolved.folder))
      return resolved;
    if (this.agentSessionManagerService.addFolder(sessionId, resolved.folder))
      this.sessionFoldersChanged(sessionId);
    return resolved;
  }

  /** The folders added to a chat; null for a chat main does not know. */
  sessionFolders(sessionId: string): string[] | null {
    return this.agentSessionManagerService.get(sessionId) == null
      ? null
      : this.agentSessionManagerService.folders(sessionId);
  }

  removeSessionFolder(sessionId: string, folder: string): void {
    if (this.agentSessionManagerService.removeFolder(sessionId, folder))
      this.sessionFoldersChanged(sessionId);
  }

  /**
   * The paths a user message attached: a folder joins the chat's folders, a
   * single file is remembered so it previews (its folder is added only when
   * the user asks). Before the message reaches the agent, so its turn
   * already works in the new folder.
   */
  async noteAttachedPaths(sessionId: string, text: string): Promise<void> {
    for (const target of attachedPathsOf(text)) {
      const found = await attachedKind(target);
      if (found?.kind === "file")
        this.agentSessionManagerService.addAttachedFile(sessionId, found.real);
      else if (found?.kind === "folder") {
        const added = await this.addSessionFolder(sessionId, found.real);
        if (added.ok === false)
          console.warn(
            `[sessions] ${sessionId}: attached folder not added (${added.error})`
          );
      }
    }
  }

  private sessionKey(sessionId: string): ConversationKey {
    const workspaceId =
      this.agentSessionManagerService.get(sessionId)?.workspaceId ?? "";
    return sessionConversationKey(workspaceId, sessionId);
  }

  /** A running agent works in the new list from its next turn; a later spawn reads the env. */
  private sessionFoldersChanged(sessionId: string): void {
    this.agentManagerService.sendCommandToSession(sessionId, {
      type: "workspace_folders",
      folders: this.agentSessionManagerService.folders(sessionId),
    });
  }

  /** The active workspace's primary checkout key (legacy tree events). */
  /** The vault page for this account (see Vault.manageUrl). */
  vaultManageUrl(): Promise<string | null> {
    return this.vault?.manageUrl() ?? Promise.resolve(null);
  }

  activeCheckoutKey(): string | null {
    const active = this.workspaceService.getActiveWorkspaceId();
    return active == null ? null : checkoutKey(active, null);
  }

  /** `git.diff` without a checkout: the legacy active workspace, typed. */
  async getActiveGitDiff(
    filePath: string,
    scope: GitDiffScope = "unstaged"
  ): Promise<GitDiffResult> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote) return { kind: "none" };
    return this.checkouts.diff({ workspaceId: workspace.id }, filePath, scope);
  }

  /** Re-reads the active workspace's state (a `gitState` echo). */
  refreshGitState(): Promise<void> {
    return this.workspaceRuntimeService.refreshAndEmit();
  }

  #fingerprintReaders = 0;
  /** The gitState table's readers want fingerprints (spec 04 §26.4 b). */
  wantGitFingerprints(): () => void {
    this.#fingerprintReaders += 1;
    this.workspaceRuntimeService.setFingerprints(true);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#fingerprintReaders -= 1;
      if (this.#fingerprintReaders === 0)
        this.workspaceRuntimeService.setFingerprints(false);
    };
  }

  checkoutRows(): GitStateRow[] {
    return this.checkouts.rows();
  }

  onCheckoutRowsChanged(listener: () => void): () => void {
    return this.checkouts.onRowsChanged(listener);
  }

  private managedWorktreeRoot(workspaceId: string): string {
    return path.join(abacusBotHome(), "worktrees", workspaceId);
  }
  private readonly terminalSessionService = new TerminalSessionService({
    resolveWorkspacePath: (workspaceId, sessionId) =>
      this.resolveWorkspaceContextPath({
        workspaceId,
        ...(sessionId != null ? { sessionId } : {}),
      }),
    isWorkspaceDeleted: (workspaceId) => this.isWorkspaceDeleted(workspaceId),
    emitTerminalOutput: (event) => {
      this.emitEvent({
        type: "terminal-output",
        ...event,
        workspaceId: event.conversation.workspaceId,
        emittedAt: new Date().toISOString(),
      });
    },
    emitTerminalExit: (event) => {
      this.emitEvent({
        type: "terminal-exited",
        ...event,
        workspaceId: event.conversation.workspaceId,
        emittedAt: new Date().toISOString(),
      });
    },
    emitTerminalRetired: (event) => {
      this.busDispatcher?.("terminal-retired", event);
    },
    emitTerminalState: (state) => {
      this.emitEvent({
        type: "terminal-state-updated",
        conversationKey: state.conversationKey,
        conversation: state.conversation,
        generation: state.generation,
        workspaceId: state.workspaceId,
        state,
        emittedAt: new Date().toISOString(),
      });
    },
  });
  private readonly agentSessionManagerService =
    new AgentSessionManagerService();
  /** Given callbacks, not this host, so it cannot reach further than needed. */
  private readonly messagingGatewayService = new MessagingGatewayService({
    platform: () => this.platform,
    notifyUser: (_platform, title, body, key) =>
      this.userNotifier?.({
        title,
        body,
        dedupeKey: key,
        metadata: { kind: "messaging" },
      }),
    status: this.statusBoard,
    internetDown: () => this.connectivity.state === "offline",
    networkSuspect: () => this.connectivity.reportFailure(),
    refreshConnectivity: () => this.connectivity.check(),
    appLanguage: () => this.appLanguage(),
    resolveWorkspaceId: () => {
      const workspaces = this.workspaceService.getWorkspaces();
      const configured = readGatewaySettings().workspaceId;
      // A configured id whose folder was removed must not strand every
      // inbound message.
      if (
        configured != null &&
        workspaces.some((entry) => entry.id === configured)
      )
        return configured;
      return this.workspaceService.getActiveWorkspace()?.id ?? null;
    },
    createAgentSession: (workspaceId, options) =>
      this.createAgentSession(workspaceId, null, null, undefined, {
        chatAppSender: options?.chatAppSender === true,
      }),
    // Deferred through arrows: botService initializes after this field.
    homeBots: {
      get: (lane) => this.botService.homeBotId(APP_OF_SELF_LANE[lane]),
      set: (lane, botId) => {
        this.botService.setHomeBot(APP_OF_SELF_LANE[lane], botId);
      },
      ensure: (lane) => {
        try {
          return this.botService.ensureHomeBot(APP_OF_SELF_LANE[lane]);
        } catch (err) {
          console.error(`[bots] ${lane} has no home bot:`, err);
          return null;
        }
      },
    },
    deferSelfLaneDefaults: () => !readAccountState().onboarded,
    noteChannelTurn: (sessionId, channel) =>
      this.turnLedger.annotate(sessionId, channel),
    isSessionBusy: (workspaceId, sessionId) =>
      this.sessionTurnStateService.get(workspaceId, sessionId).isBusy,
    updateSessionLabel: (workspaceId, sessionId, label) => {
      this.updateAgentSessionLabel(workspaceId, sessionId, label);
    },
    startSession: (workspaceId, sessionId, mode) => {
      // A chat app can't show the test repair's line, nor Stop it.
      this.laneEnv.set(sessionId, {
        ABACUSAI_BOT_VERIFY_RETRIES: "0",
        // Even the owner's direct messages can arrive without a bot.
        ABACUSAI_BOT_PHONE_RUN: "1",
      });
      return this.startAgentSession({ workspaceId, sessionId, mode });
    },
    sendMessage: (workspaceId, sessionId, message, userText, messageId) => {
      void this.sendAgentMessage({
        workspaceId,
        sessionId,
        message,
        userText,
        ...(messageId != null && { messageId }),
      });
    },
    emitUserMessage: (workspaceId, sessionId, content) => {
      this.emitEvent({
        type: "messaging-user-message",
        workspaceId,
        sessionId,
        content,
        emittedAt: new Date().toISOString(),
      });
    },
    emitAgentMessage: (workspaceId, sessionId, content) => {
      this.emitEvent({
        type: "messaging-agent-message",
        workspaceId,
        sessionId,
        content,
        emittedAt: new Date().toISOString(),
      });
    },
    onPlatformConnected: (platform) => this.routineLinkBack(platform),
    emitChanged: () => {
      // A lane switched on or off changes where routines can deliver.
      this.queueRoutineStates();
      this.emitEvent({
        type: "messaging-updated",
        emittedAt: new Date().toISOString(),
      });
    },
    onToolAvailabilityChanged: () => this.toolAvailabilityChanged(),
    // Deferred through the arrow: botService initializes after this field.
    openBotChat: (botId) => this.botService.openChat(botId),
    openBotSenderChat: (botId, platform, chatId, senderName) =>
      this.botService.openSenderChat(botId, platform, chatId, senderName),
    forgetSenderChats: (platform, chatId) => {
      // By owner stamp (which survives a lost registry row) and registry row.
      const suffix = `|${platform}:${chatId}`;
      for (const session of this.agentSessionManagerService.listAll()) {
        const owner = session.owner;
        if (owner?.role !== "sender" || !owner.key?.endsWith(suffix)) continue;
        this.removeAgentSession(session.workspaceId, session.id);
      }
      for (const [key] of listSenderSessionEntries()) {
        if (key.endsWith(suffix)) removeSenderSession(key);
      }
    },
  });
  /** Callbacks rather than a host reference, as for the gateway above. */
  private readonly botService = new BotService({
    resolveDefaultWorkspaceId: () => this.ensureDefaultWorkspace(),
    isWorkspaceUsable: (workspaceId) =>
      this.workspaceService
        .getWorkspaces()
        .some(
          (entry) => entry.id === workspaceId && entry.status !== "deleted"
        ),
    sessionExists: (workspaceId, sessionId) =>
      this.agentSessionManagerService.get(sessionId)?.workspaceId ===
      workspaceId,
    createSession: (workspaceId, owner) =>
      this.createAgentSession(workspaceId, null, owner),
    botRoutines: (botId) =>
      [
        ...listJobs().filter((job) => job.serverId == null),
        ...this.hostedRoutines.list(),
      ]
        .filter((routine) => routine.botId === botId)
        .map((routine) => ({
          id: routine.id,
          name: routine.name,
          when:
            routine.schedule ?? (routine.runAt != null ? "once" : "on webhook"),
          checkIn: routine.prompt === CHECK_IN_PROMPT,
        })),
    findOwnedSession: (botId, role, key) => {
      const found = this.agentSessionManagerService.findOwned(botId, role, key);
      return found == null
        ? null
        : { workspaceId: found.workspaceId, sessionId: found.id };
    },
    updateSessionLabel: (workspaceId, sessionId, label) => {
      this.updateAgentSessionLabel(workspaceId, sessionId, label);
    },
    startSession: (workspaceId, sessionId) =>
      this.startAgentSession({ workspaceId, sessionId }),
    sendMessage: (workspaceId, sessionId, message, userText) => {
      void this.sendAgentMessage({ workspaceId, sessionId, message, userText });
    },
    removeSession: (workspaceId, sessionId) => {
      this.removeAgentSession(workspaceId, sessionId);
    },
    updateSessionModel: (workspaceId, sessionId, model) => {
      this.setAgentSessionModel(workspaceId, sessionId, model);
      // A running agent takes it now; a stopped one starts on it.
      const runtime = this.agentManagerService.getRuntimeInfo(sessionId);
      if (runtime != null && runtime.status === "running")
        this.setAgentModel({ workspaceId, sessionId, model });
    },
    // One resolver for display and execution (spec 03 §13.2): the bot's
    // own model when configured, else the stored default when configured,
    // else the tier's recommendation, else the fallback.
    effectiveModel: (requested, pinned) =>
      resolveSessionModel(requested, undefined, pinned),
    sessionInfo: (sessionId) => {
      const session = this.agentSessionManagerService.get(sessionId);
      return session == null
        ? null
        : {
            workspaceId: session.workspaceId,
            owner: session.owner ?? null,
            model: session.model ?? null,
          };
    },
    homeBots: () => {
      const stored = readGatewaySettings().selfBotIds;
      return Object.fromEntries(
        Object.entries(SELF_LANE_FOR_APP).flatMap(([app, lane]) => {
          const id = stored[lane];
          return id != null ? [[app, id]] : [];
        })
      );
    },
    appLanguage: () => this.appLanguage(),
    computerRegion: () => this.computerRegion(),
    saveHomeBot: (app, botId) => {
      saveGatewaySettings({ selfBotIds: { [SELF_LANE_FOR_APP[app]]: botId } });
      this.emitEvent({
        type: "messaging-updated",
        emittedAt: new Date().toISOString(),
      });
    },
    onBotRemoved: (botId) => {
      // Its open requests to other bots, and theirs to it, end here.
      this.botAskService.forgetBot(botId);
      this.channelService.forgetBot(botId);
      // Its routines stay, paused: they were the bot's work, and without it
      // they would keep firing, spending credits, in nobody's voice. The
      // user resumes or deletes them from the Routines panel.
      for (const job of listJobs()) {
        if (job.botId === botId) {
          updateJob(job.id, { botId: null, enabled: false });
          recordRun(job.id, "paused: its bot was deleted");
        }
      }
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      // Inbound routing pointed at it goes too, or allowed senders fall
      // through to per-sender sessions the user never chose.
      const settings = readGatewaySettings();
      if (settings.botId === botId) {
        saveGatewaySettings({ botId: null, respondToInbound: false });
        this.emitEvent({
          type: "messaging-updated",
          emittedAt: new Date().toISOString(),
        });
      }
    },
    emitChanged: () => {
      this.emitEvent({
        type: "bots-updated",
        emittedAt: new Date().toISOString(),
      });
    },
  });
  private readonly sessionArtifactsService = new SessionArtifactsService({
    resolveWorkspacePath: (workspaceId) => {
      const workspace = this.workspaceService
        .getWorkspaces()
        .find((entry) => entry.id === workspaceId);
      if (workspace?.isRemote || workspace?.path == null) {
        return null;
      }
      return workspace.path;
    },
    isWorkspaceRemote: (workspaceId) =>
      this.workspaceService
        .getWorkspaces()
        .find((entry) => entry.id === workspaceId)?.isRemote === true,
    onChanged: () => {
      this.emitEvent({
        type: "session-artifacts-updated",
        emittedAt: new Date().toISOString(),
      });
    },
  });
  private readonly agentManagerService = new AgentManagerService({
    clock: this.connectivity,
    resolveWorkspacePath: (workspaceId, sessionId) => {
      const session = this.agentSessionManagerService.get(sessionId);
      if (
        session?.workspaceId === workspaceId &&
        session.worktreePath != null
      ) {
        return sessionCheckoutDirectory(session);
      }
      const workspace = this.workspaceService
        .getWorkspaces()
        .find((entry) => entry.id === workspaceId);
      if (workspace?.isRemote || workspace?.path == null) {
        return null;
      }
      return workspace.path;
    },
    resolveArtifact: () => this.artifactResolverService.resolveBundledCliPath(),
    resolveAuthEnv: () => buildAgentAuthEnv(),
    resolveAdditionalConfigEnv: async (sessionId: string) => ({
      ...(await agentProxyEnv(abacusAppHost())),
      ...(await this.buildAdditionalConfigEnv("code", sessionId)),
      [WORKSPACE_FOLDERS_ENV]: JSON.stringify(
        this.agentSessionManagerService.folders(sessionId)
      ),
    }),
    resolveUnattended: (sessionId: string) => this.heldPolicy(sessionId),
    resolveManagedPython: async () => {
      const python = await managedPythonEnv();
      // Set up ahead of the first command that needs it, not mid-turn; a
      // machine that is offline is left to set it up on demand.
      if (python != null)
        warmShellPython({
          canStart: () =>
            net.isOnline() && this.connectivity.state !== "offline",
        });
      return python;
    },
    emitStateUpdated: (workspaceId, sessionId, state) => {
      if (state.status === "starting" || state.pid == null)
        this.modelSwitches.invalidate(sessionId);
      this.agentSessionManagerService.updateFromCliState(state);
      this.emitEvent({
        type: "local-cli-state-updated",
        workspaceId,
        sessionId,
        state,
        emittedAt: new Date().toISOString(),
      });
    },
    emitAgui: (_workspaceId, sessionId, event, origin) => {
      this.aguiRelay.ingest(sessionId, event, origin);
      // A server the last turn started may say where it listens only now.
      if (
        (event as { type?: unknown; name?: unknown }).type === "CUSTOM" &&
        (event as { name?: unknown }).name === "background.tasks"
      )
        void this.successPitch.serversChanged(sessionId).catch(() => undefined);
    },
    emitAguiExit: (_workspaceId, sessionId, exit) => {
      this.aguiRelay.runtimeExited(sessionId, exit);
      // Its job ids start over (bg-1 again): nothing it ran is waited on.
      this.successPitch.forgetJobs(sessionId);
      // An exit nobody asked for (a crash), not a quit: the chat shows it,
      // the board logs it; the next turn clears it.
      if (
        !exit.requested &&
        !this.turnLedger.isAppClosing() &&
        (exit.code !== 0 || exit.signal != null)
      )
        this.statusBoard.report("agent", "stopped", "crashed", { sessionId });
    },
    emitNdjson: (workspaceId, sessionId, payload, origin) => {
      // An agui runtime serves only the new renderer (spec 00-agent-agui
      // §2.1): its compat lines feed main's taps below, never the old
      // renderer's `local-cli-ndjson` stream.
      // Recorded before the filter: a stopped session is exactly one whose
      // log somebody is about to want.
      if (payload.type === "ready" && payload.agentSessionId != null) {
        this.agentSessionManagerService.recordAgentSession(
          sessionId,
          payload.agentSessionId,
          payload.agentSessionFile ?? null
        );
      }
      // `agent.setModel`'s answer, whatever the turn filter decides below.
      this.modelSwitches.feed(sessionId, payload);
      // An agent waiting for the network: main probes too, so it can say when
      // the network is back and cut every agent's wait short.
      if (
        payload.type === "event" &&
        payload.event.type === "retry" &&
        payload.event.waitingForConnection === true
      )
        this.connectivity.reportFailure();
      // Post-Stop sessions drop everything but terminal events, so a stale
      // tail cannot leak into the renderer.
      const passedFilter = this.sessionTurnStateService.filterDesktopEvent(
        workspaceId,
        sessionId,
        payload
      );
      if (passedFilter) {
        // A relayed turn's own words are notes around a <reply> tag, addressed
        // to nobody; the gateway echoes what it actually sent instead.

        // Same filtered stream, so a post-Stop tail cannot file cancelled work.
        this.sessionArtifactsService.recordFromNdjson(
          workspaceId,
          sessionId,
          payload
        );
        // Same reason: the remote user must not receive a cancelled tail.
        this.messagingGatewayService.handleAgentEvent(sessionId, payload);
        if (
          payload.type === "event" &&
          payload.event.type === "promised_work_recovery"
        )
          reportFunnelStep("promised_work_recovery", payload.event.model);
        for (const listener of this.agentEventListeners)
          listener(sessionId, payload);
        if (
          payload.type === "event" &&
          payload.event.type === "tool_execution_complete" &&
          successfulWebRead(payload.event.tool.name, payload.event.result)
        ) {
          const reads = (this.webReads.get(sessionId) ?? 0) + 1;
          this.webReads.set(sessionId, reads);
          if (reads === 3) reportSignal("research");
        }
        this.noteRoutineEvent(sessionId, payload);
        this.feedTurnWaiter(sessionId, payload);
      } else if (payload.type === "permission_needed") {
        // A post-Stop permission request must not reach handleDesktopEvent:
        // it would flip the snapshot to waiting and could auto-accept a
        // browser tool for a cancelled turn. Plain events fall through so
        // their status/mode/model patches keep the snapshot in sync.
        return;
      }
      const communicationUpdate =
        this.agentCommunicationService.handleDesktopEvent(payload);
      if (communicationUpdate.autoAllowDecision != null) {
        if (origin != null) {
          // Bound to the runtime that asked: a replacement process that now
          // owns the session id never receives another process's answer.
          this.agentManagerService.sendCommandToRuntime(
            origin,
            workspaceId,
            sessionId,
            {
              type: "permission_response",
              permissionId: communicationUpdate.autoAllowDecision.permissionId,
              decision: communicationUpdate.autoAllowDecision.decision,
            }
          );
        }
      }
      if (communicationUpdate.statePatch != null) {
        const mergedState = this.agentManagerService.applyStatePatch(
          workspaceId,
          sessionId,
          communicationUpdate.statePatch
        );
        this.agentSessionManagerService.updateFromCliState(mergedState);
        // A message that moved off a failed model by itself: a bot's chat
        // takes its bot along, now that the session is on the new model.
        if (
          payload.type === "event" &&
          payload.event.type === "model_changed" &&
          payload.event.moved === true
        )
          this.botService.followMove(sessionId, payload.event.model);
        this.emitEvent({
          type: "local-cli-state-updated",
          workspaceId,
          sessionId,
          state: mergedState,
          emittedAt: new Date().toISOString(),
        });
      }
      if (communicationUpdate.skillsLoaded != null) {
        this.emitEvent({
          type: "local-cli-skills-loaded",
          workspaceId,
          sessionId,
          skills: communicationUpdate.skillsLoaded,
          emittedAt: new Date().toISOString(),
        });
      }
    },
    emitSystemReady: (workspaceId, sessionId) => {
      this.emitEvent({
        type: "local-cli-system-ready",
        workspaceId,
        sessionId,
        emittedAt: new Date().toISOString(),
      });
    },
    emitSessionClosed: (workspaceId, sessionId, started) => {
      this.sessionTurnStateService.markClosed(workspaceId, sessionId, started);
      // A tab-keeping browser keeps the session's tabs a while (a paused run,
      // a restarted agent), then lets them go.
      this.browserTargetSource()?.releaseSession?.(sessionId);
      this.connectorSync.forget(sessionId);
    },
    emitMcpRuntimeServers: (workspaceId, sessionId, servers) => {
      this.connectorSync.serversReported(sessionId);
      this.emitEvent({
        type: "mcp-runtime-servers",
        workspaceId,
        sessionId,
        servers,
        emittedAt: new Date().toISOString(),
      });
      this.mcpRuntimeMovedConnectorStatus(servers);
    },
    emitMcpRuntimeStatus: (workspaceId, sessionId, event) => {
      this.mcpRuntimeMovedConnectorStatus([
        { id: event.serverId, status: event.status },
      ]);
      this.emitEvent({
        type: "mcp-runtime-status",
        workspaceId,
        sessionId,
        serverId: event.serverId,
        status: event.status,
        ts: event.ts,
        ...(event.error != null ? { error: event.error } : {}),
        ...(event.authUrl != null ? { authUrl: event.authUrl } : {}),
        ...(event.pid != null ? { pid: event.pid } : {}),
        emittedAt: new Date().toISOString(),
      });
    },
    emitMcpRuntimeLog: (workspaceId, sessionId, entry) => {
      this.emitEvent({
        type: "mcp-runtime-log",
        workspaceId,
        sessionId,
        entry,
        emittedAt: new Date().toISOString(),
      });
    },
    emitMcpRefreshed: (_sessionId, requestId, ok) =>
      this.connectorSync.refreshed(requestId, ok),
    emitSessionActionDone: (requestId, result) => {
      this.agentActions.get(requestId)?.(result);
    },
    emitMcpRuntimeError: (workspaceId, sessionId, event) => {
      if (event.kind === "refresh") {
        this.emitEvent({
          type: "mcp-runtime-refresh-failed",
          workspaceId,
          sessionId,
          error: event.error,
          ts: event.ts,
          emittedAt: new Date().toISOString(),
        });
      } else {
        this.emitEvent({
          type: "mcp-runtime-restart-failed",
          workspaceId,
          sessionId,
          serverId: event.serverId,
          error: event.error,
          ts: event.ts,
          emittedAt: new Date().toISOString(),
        });
      }
    },
    // Work that needs Electron, exposed to the agent as named services rather
    // than a whole MCP server. See packages/agent/src/host-services.ts.
    runHostService: (service, payload) =>
      this.runAgentHostService(service, payload),
  });
  private readonly agentActions = new Map<
    string,
    (result: SessionActionResult) => void
  >();
  private readonly agentCommunicationService = new AgentCommunicationService(
    (workspaceId, sessionId, command) => {
      return this.agentManagerService.sendCommand(
        workspaceId,
        sessionId,
        command
      );
    }
  );
  private readonly mcpAdminService = new McpAdminService({
    mcpConfigService: this.mcpConfigService,
    rewriteRuntimeConfig: (mode, sessionId) =>
      this.getRuntimeMcpPathForSpawn(mode, sessionId),
    listLiveSessions: () =>
      this.agentManagerService
        .getRuntimeDiagnostics()
        .filter((runtime) => runtime.live)
        .map(({ workspaceId, sessionId }) => ({ workspaceId, sessionId })),
    sendCommand: (workspaceId, sessionId, command) =>
      this.agentManagerService.sendCommand(workspaceId, sessionId, command),
    broadcastCommand: (command) =>
      this.agentManagerService.broadcastCommand(command),
    setBuiltinBrowserEnabled: (enabled) => this.setMcpBrowserEnabled(enabled),
  });

  /**
   * Tell every running agent to re-read stored keys and provider catalogs. A
   * key saved now belongs to the chat already open, not only the next one.
   */
  refreshAgentProviders(): number {
    return this.agentManagerService.broadcastCommand({
      type: "refresh_providers",
    });
  }

  /** Ship the debug logs now rather than on the next timed sweep. */
  syncLogsNow(): void {
    this.logSyncService.syncNow();
  }

  /** The quit's last log upload, bounded by `budgetMs`; never rejects. */
  syncLogsBeforeQuit(budgetMs: number): Promise<void> {
    return this.logSyncService.syncBeforeQuit(budgetMs);
  }

  /** Read the WhatsApp link now: a new key can read what a keyless start could not, and a link just made shows at once. */
  refreshBotNumber(): void {
    void this.botNumber?.read({ fresh: true });
  }

  /**
   * True while an agent turn is in flight: an agui runtime's from the
   * relay's run state (authoritative, never raced by compat; spec 07 review
   * r1 #10), an ndjson runtime's from main's turn state.
   */
  hasActiveAgentTurn(): boolean {
    return agentTurnBusy({
      relay: this.aguiRelay,
      turnState: this.sessionTurnStateService,
      wireOf: (sessionId) =>
        this.agentManagerService.getRuntimeInfo(sessionId)?.wire ?? null,
    });
  }

  /** The work `hasActiveAgentTurn` counts, named as the sidebar names it. */
  activeAgentWork(): { sessionId: string; label: string }[] {
    const ids = agentBusySessionIds({
      relay: this.aguiRelay,
      turnState: this.sessionTurnStateService,
      wireOf: (sessionId) =>
        this.agentManagerService.getRuntimeInfo(sessionId)?.wire ?? null,
    });
    if (ids.length === 0) return [];
    const labels = new Map(
      this.listAllAgentSessions().map((session) => [session.id, session.label])
    );
    return ids.map((sessionId) => ({
      sessionId,
      label: labels.get(sessionId)?.trim() ?? "",
    }));
  }

  /**
   * True while any terminal PTY is alive: a restart ends every shell with its
   * jobs, scrollback, folder and environment, so only the user takes one.
   */
  hasLiveTerminalSessions(): boolean {
    return this.terminalSessionService.hasLiveSessions();
  }

  /** Main owns the shells: a tab, or a whole conversation, closes by key. */
  closeTerminal(request: {
    conversationKey: ConversationKey;
    terminalId?: string;
  }): boolean {
    return this.terminalSessionService.close(
      request.conversationKey,
      request.terminalId
    );
  }

  /**
   * What deleting a chat, or a workspace, would stop in its terminals: the
   * programs running in them (every terminal on Windows, which cannot tell).
   */
  busyTerminalsIn(scope: {
    workspaceId: string;
    sessionId?: string;
  }): TerminalInUse[] {
    return this.terminalsInUse(
      this.terminalSessionService.stoppable((key) => {
        const ref = conversationRefFromKey(key);
        if (ref == null || ref.workspaceId !== scope.workspaceId) return false;
        const id = ref.kind === "session" ? ref.sessionId : ref.draftId;
        return scope.sessionId == null || id === scope.sessionId;
      })
    );
  }

  /**
   * What an update restart would end, for the offer that names it. Asked
   * every poll while an update waits, so nothing is built with no terminal.
   */
  openTerminals(): TerminalInUse[] {
    if (!this.terminalSessionService.hasLiveSessions()) return [];
    return this.terminalsInUse(
      this.terminalSessionService
        .listStates()
        .map(({ conversationKey: key, terminalId }) => ({
          key,
          terminalId,
          program: this.terminalSessionService.busyProgram(key, terminalId),
        }))
    );
  }

  /** With each terminal's chat name; the window adds the tab's own name. */
  private terminalsInUse(
    terminals: {
      key: ConversationKey;
      terminalId: string;
      program: string | null;
    }[]
  ): TerminalInUse[] {
    if (terminals.length === 0) return [];
    const labels = new Map(
      this.listAllAgentSessions().map((session) => [session.id, session.label])
    );
    return terminals.map(({ key, terminalId, program }) => {
      const ref = conversationRefFromKey(key);
      return {
        conversationKey: key,
        terminalId,
        program,
        chat:
          ref?.kind === "session"
            ? (labels.get(ref.sessionId)?.trim() ?? "")
            : "",
      };
    });
  }

  /** Every agent process this run, as the log dump wants it. */
  collectAgentDiagnostics(): AgentSessionDiagnostics[] {
    return this.agentManagerService.getRuntimeDiagnostics().map((runtime) => {
      const info = this.agentSessionManagerService.getDiagnosticInfo(
        runtime.sessionId
      );
      return {
        sessionId: runtime.sessionId,
        workspaceId: runtime.workspaceId,
        label: info?.label ?? null,
        state: runtime.state,
        agentSessionId: info?.agentSessionId ?? null,
        agentSessionFile: info?.agentSessionFile ?? null,
        stderrTail: tailStderr(runtime.stderr),
        mcpServers: runtime.mcpServers,
        mcpLogs: runtime.mcpLogs,
        command: runtime.command,
        live: runtime.live,
      };
    });
  }

  private readonly sessionTurnStateService = new SessionTurnStateService(
    (snapshot) => {
      if (!snapshot.isBusy) {
        // Between turns: the next send starts one, and notes held for the
        // session go in now.
        this.connectorSync.turnEnded(snapshot.sessionId);
        // After the state change has settled, not inside it.
        queueMicrotask(() => this.releaseConnectedNotes(snapshot.sessionId));
      }
      this.emitEvent({
        type: "session-turn-state-updated",
        workspaceId: snapshot.workspaceId,
        sessionId: snapshot.sessionId,
        state: snapshot,
        emittedAt: new Date().toISOString(),
      });
    },
    (workspaceId, sessionId, lastActivity) => {
      // Name what it was doing: a tool that hangs before it starts never
      // emitted a card for the transcript to keep. No tool: the model.
      const doing =
        lastActivity != null
          ? ` while running ${lastActivity}`
          : " while waiting on the model";
      // The renderer's run ends with main's own terminal, ahead of the
      // cancelled one the agent writes for the stop (first terminal wins).
      this.aguiRelay.failActiveRun(
        sessionId,
        "inactivity_timeout",
        `Agent timed out: nothing came back for ${INACTIVITY_TIMEOUT_MINUTES} minutes${doing}.`
      );
      // Actually stop it, or the slow tool's events would still be forwarded
      // when it finally lands and the session would go busy again.
      this.stopAgentTurn({ workspaceId, sessionId });
    },
    this.turnLedger,
    this.connectivity
  );

  private readonly turnAbandoner = new TurnAbandoner({
    clearQueue: (workspaceId, sessionId) =>
      this.agentCommunicationService.clearQueue({ workspaceId, sessionId }),
    stopTurn: (workspaceId, sessionId) =>
      this.agentCommunicationService.stopTurn({ workspaceId, sessionId }),
    markStopped: (workspaceId, sessionId) =>
      this.markTurnStopped(workspaceId, sessionId),
    stopSettled: (sessionId, deadlineMs) =>
      this.sessionTurnStateService.stopSettled(sessionId, deadlineMs),
    closeSession: (workspaceId, sessionId) =>
      this.agentManagerService.stopSessionAndWait(workspaceId, sessionId),
  });

  private readonly workspaceRuntimeService = new WorkspaceRuntimeService({
    workspaceService: this.workspaceService,
    gitService: this.gitService,
    fileTreeService: this.fileTreeService,
    emitEvent: (event) => this.emitEvent(event),
  });

  async runAgentHostService(
    service: string,
    payload: unknown
  ): Promise<unknown> {
    if (service.startsWith("render_"))
      assertHostCapability(this.platform, service);
    switch (service) {
      case "render_document":
        return await renderDocument(payload as RenderDocumentRequest);
      case "document_templates":
        return await documentTemplates();
      case "design_catalog":
        return await designCatalog();
      case "render_design":
        return await renderDesign(payload as RenderDesignRequest);
      case "deck_templates":
        return await deckTemplates();
      case "deck_slots":
        return await deckSlots(payload as DeckSlotsRequest);
      case "render_deck": {
        const deck = await renderDeck(payload as RenderDeckRequest);
        if (deck.pdfPath) reportSignal("deck");
        return deck;
      }
      // The design system's guide, and its print (docs-system/make.ts).
      case "docs_guide": {
        const { resourcePath } = await import("#main/resources");
        const fsp = await import("fs/promises");
        const { designsGuide } =
          await import("./services/agent-tools/docs-system/designs");
        const guide =
          (await fsp.readFile(resourcePath("docs-system/guide.md"), "utf8")) +
          designsGuide();
        if ((payload as { kind?: string } | null)?.kind === "deck")
          return guide;
        const { SHEETS, isPaper } =
          await import("./services/agent-tools/paper");
        const named = (payload as { paper?: unknown } | null)?.paper;
        const { documentPaper, paperHereSettled } =
          await import("./services/agent-tools/paper-here");
        const at = (payload ?? {}) as {
          htmlPath?: string;
          outBase?: string;
          kind?: string;
        };
        // The sheet the print will use: named, else the one it printed on before, else the region's.
        const sheet =
          SHEETS[
            at.htmlPath != null && at.outBase != null
              ? await documentPaper(
                  at.htmlPath,
                  at.outBase,
                  isPaper(named) ? named : null
                )
              : await paperHereSettled(isPaper(named) ? named : null)
          ].name;
        return (
          guide +
          `\n\n## Paper\nThis document prints on ${sheet}. Use this size when describing the document.\n`
        );
      }
      case "render_docs": {
        const { makeDocument } =
          await import("./services/agent-tools/docs-system/make");
        const { readAsk } =
          await import("./services/agent-tools/docs-system/ask");
        const p = payload as {
          htmlPath: string;
          outBase: string;
          kind: "doc" | "deck";
          brief: string;
          facts?: string;
          request?: string;
          today: string;
          last: boolean;
          slides?: number;
          word?: boolean;
          howTo?: boolean;
          paper?: string;
        };
        const { isPaper: namedSheet } =
          await import("./services/agent-tools/paper");
        const ask = readAsk(p.brief);
        if (p.slides != null) ask.slides = p.slides;
        ask.howTo = p.howTo === true;
        if (p.word === true && !ask.formats.includes("docx"))
          ask.formats = ["docx", ...ask.formats];
        if (p.kind === "deck" && !ask.formats.includes("pptx"))
          ask.formats = ["pptx"];
        const made = await makeDocument({
          htmlPath: p.htmlPath,
          outBase: p.outBase,
          kind: p.kind,
          ask,
          brief: p.brief,
          ...(p.facts != null ? { facts: p.facts } : {}),
          ...(p.request != null ? { request: p.request } : {}),
          today: p.today,
          dropUnsupported: p.last,
          ...(namedSheet(p.paper) ? { paper: p.paper } : {}),
        });
        if (p.kind === "deck" && made.pdfPath) reportSignal("deck");
        const { SHEETS } = await import("./services/agent-tools/paper");
        return {
          ...(p.kind === "doc" ? { paper: SHEETS[made.paper].name } : {}),
          pdfPath: made.pdfPath,
          pptxPath: made.pptxPath,
          docxPath: made.docxPath,
          pages: made.pages,
          sums: {
            total: made.sums.total,
            marks: made.sums.marks,
            assumedRate: made.sums.assumedRate,
          },
          sendBack: made.sendBack,
          failed: made.failed,
          layout: made.layout,
          images: made.images,
          dropped: made.dropped,
          notCharts: made.notCharts ?? [],
          weekdaysFixed: made.weekdaysFixed ?? [],
          foreignFonts: made.foreignFonts,
        };
      }
      case "credit_balance":
        // The read itself broadcasts the snapshot to every agent.
        await fetchAbacusAccount(true);
        return creditSnapshot();
      case "python_env":
        await ensureShellPython({
          repair: (payload as { repair?: unknown } | null)?.repair === true,
        });
        return null;
      case "trash_item": {
        const file = (payload as { path?: unknown } | null)?.path;
        if (typeof file !== "string" || !path.isAbsolute(file))
          throw new Error("trash_item needs an absolute path");
        const { shell } = await import("electron");
        await shell.trashItem(file);
        return null;
      }
      default:
        throw new Error(`Unknown host service: ${String(service)}`);
    }
  }

  initialize(): void {
    if (this.initializedAt != null) {
      return;
    }

    this.initializedAt = new Date().toISOString();
    this.memoryMigration = migrateMemory((id) => getBot(id)?.name ?? id);
    retirePlaywrightEntries(this.mcpConfigService);
    this.workspaceService.initialize();
    const workspaceIds = this.workspaceService.getWorkspaces().map((w) => w.id);
    this.agentSessionManagerService.initialize(workspaceIds);
    // Turns the last run left open (a quit, an update, a crash) are closed
    // before any send can open a new one, on the app and the hosted host
    // alike: each sink hears it as it hears any close (a chat once its
    // platform is back, a routine run, now that its session is known).
    this.turnLedger.recover();
    this.adoptLegacyBotSessions();
    this.botService.adoptChannelBots();
    this.reconcileBotChatWorkspaces();
    this.sessionArtifactsService.initialize(workspaceIds);
  }

  start(): void {
    if (this.startedAt != null) {
      return;
    }

    this.startedAt = new Date().toISOString();
    this.startSync();
    this.workspaceRuntimeService.ensureWorkspaceWatchers();
    this.workspaceRuntimeService.scheduleRefresh(0);
    if (this.platform === "electron")
      void this.builtinMcpLifecycle.startBrowserServer();
    this.startIdleAgentReaper();
    if (this.platform === "electron") this.startWorkWaiting();
    if (this.platform === "electron") this.githubWatch.start();
    // Requests between bots the app closed on run again; queued ones start.
    this.botAskService.recover();
    this.channelService.recover();
    // Every reporter re-states what it knows: a stop from an older build,
    // from sleep or while the app was closed is told now.
    this.statusBoard.reconcile(() => {
      this.reportRoutineStates();
      this.messagingGatewayService.reportLaneStates();
    });
    this.stopRoutineStateReports ??= onCronStoreWrite(() =>
      this.reportRoutineStates()
    );
    // Failures are per-connector and reported through the pane.
    void this.messagingGatewayService
      .syncConnectors()
      .catch((error: unknown) => {
        console.error("[messaging] failed to start connectors:", error);
      });
  }

  /**
   * Transcripts sync as each chat is saved, logs and diagnostics on a timer.
   * The headless host runs this without the rest of `start()`.
   */
  startSync(): void {
    if (this.syncStarted) return;
    this.syncStarted = true;
    // Signed-out sessions have no key and are skipped inside the service.
    const persisted = (sessionId: string): void => {
      this.debugSyncService.enqueue(sessionId);
      // A bot's sidebar row shows the last thing said in its chat.
      if (this.botService.botIdForSession(sessionId) != null)
        this.emitEvent({
          type: "bots-updated",
          emittedAt: new Date().toISOString(),
        });
    };
    // The relay's AG-UI threads have no v1 save (spec 03 §24.12 c).
    this.threadStore.onAguiPersist(persisted);
    this.logSyncService.start();
    this.diagnosticsSyncService.start();
  }

  /** Startup catch-up starts after the main renderer is interactive. */
  startBackgroundSync(): void {
    this.debugSyncService.sweepOnStartup();
  }

  /** A chat that is the user's own: not a contact's chat with their bot, nor a bot's turn for a channel. */
  /** The user's own session chat: not a bot's, a routine's or a phone lane's. */
  private isUsersOwnSessionChat(sessionId: string): boolean {
    const sessions = this.agentSessionManagerService;
    return (
      this.isUsersOwnChat(sessionId) &&
      sessions.laneOf(sessionId) == null &&
      !sessions.isRoutineSession(sessionId) &&
      !sessions.isBotSession(sessionId)
    );
  }

  private stampPrefs(patch: PrefsPatch | null): void {
    if (patch != null) this.prefs?.()?.update(patch);
  }

  /** The user's own words went somewhere: the resume card's wait starts again. */
  private userWasHere(): void {
    const prefs = this.prefs?.();
    if (prefs != null)
      this.stampPrefs(resumeCardAfterWrite(prefs.get(), Date.now()));
  }

  private isUsersOwnChat(sessionId: string): boolean {
    return (
      this.agentSessionManagerService.get(sessionId)?.owner?.role !== "sender"
    );
  }

  /** What the place the user left is called now; null when it is gone. */
  private workWaitingName(
    place: WorkWaitingPlace
  ): { name: string | null } | null {
    if (place.kind === "channel") {
      const channel = this.channelService
        .list()
        .find((entry) => entry.id === place.channelId);
      return channel == null
        ? null
        : {
            name:
              channelTitle(
                channel,
                (id) =>
                  this.botService.list().find((bot) => bot.id === id)?.name ??
                  null
              ) || null,
          };
    }
    if (place.kind === "routine") {
      const job = getJob(place.routineId);
      return job == null ? null : { name: job.name || null };
    }
    const session = this.agentSessionManagerService.get(place.sessionId);
    if (session == null) return null;
    // A bot's chat goes by the bot's name, any other by its title (one the
    // user gave it, or its first message's first line).
    const botId = session.owner?.botId;
    const bot =
      botId == null
        ? null
        : this.botService.list().find((entry) => entry.id === botId);
    const label = session.label.trim();
    return {
      name: bot?.name ?? (label === "" || label === "Untitled" ? null : label),
    };
  }

  /** A first look soon after launch (a login start), then every quarter hour. */
  private startWorkWaiting(): void {
    const tick = (): void => {
      void this.workWaiting.tick().catch((error: unknown) => {
        console.warn(`[work-waiting] check failed: ${String(error)}`);
      });
      // With no turn to read the account, credits that come back at a wall would go unheard.
      const prefs = this.prefs?.();
      if (
        prefs != null &&
        accountReadDueAtWall(prefs.get(), creditSnapshot(), Date.now())
      )
        void fetchAbacusAccount(true).catch(() => null);
    };
    const first = setTimeout(tick, WORK_WAITING_FIRST_CHECK_MS);
    const every = setInterval(tick, WORK_WAITING_CHECK_EVERY_MS);
    first.unref();
    every.unref();
    this.workWaitingTimers = [first, every];
  }

  stop(): void {
    this.startedAt = null;
    for (const timer of this.workWaitingTimers) clearTimeout(timer);
    this.workWaitingTimers = [];
    this.idleAgentReaper?.dispose();
    this.idleAgentReaper = null;
    this.workspaceRuntimeService.stop();
    this.logSyncService.stop();
    this.diagnosticsSyncService.stop();
    this.debugSyncService.stop();
  }

  hasDevicesBootedByUs(): boolean {
    return this.deviceService.hasDevicesBootedByUs();
  }

  async shutdownDevicesBootedByUs(): Promise<void> {
    await this.deviceService.shutdownBootedByUs();
  }

  /** Resolves once every agent child has exited; the quit path awaits it. */
  dispose(): Promise<void> {
    // The quit, not the turns' ending: what is open closes on the next start.
    this.turnLedger.appClosing();
    this.stop();
    this.stopCreditForwarding();
    this.stopPlanForwarding();
    this.stopAccountPlanForwarding();
    this.connectWatcher.stop();
    this.vault?.stop();
    this.builtinMcpLifecycle.stopBrowserServer();
    this.chromeBrowser.dispose();
    this.hostedChromium.dispose();
    this.mcpDeviceServer.stop();
    this.mcpAgentToolsServer.stop();
    this.deviceMirrorService.dispose();
    this.initializedAt = null;
    this.workspaceService.dispose();
    this.terminalSessionService.dispose();
    stopAllServed();
    this.sessionArtifactsService.dispose();
    const agentsStopped = this.agentManagerService.dispose();
    this.fileSearchService.dispose();
    const messagingStopped = this.messagingGatewayService.dispose();
    this.workspaceRuntimeService.reset();
    return Promise.all([agentsStopped, messagingStopped]).then(() => {});
  }

  setEventDispatcher(dispatcher: EventDispatcher): void {
    this.eventDispatcher = dispatcher;
  }

  setBusDispatcher(dispatcher: BusDispatcher): void {
    this.busDispatcher = dispatcher;
  }

  async addWorkspace(
    workspacePath: string,
    isRemote = false
  ): Promise<AddWorkspaceResult> {
    const result = await this.workspaceService.addWorkspace(
      workspacePath,
      isRemote
    );
    if (!result.success) {
      return result;
    }

    this.workspaceRuntimeService.ensureWorkspaceWatchers();
    await this.workspaceRuntimeService.refreshAndEmit();
    return result;
  }

  checkWorkspacePath(workspaceId: string): Promise<WorkspacePathStatus> {
    return this.workspaceService.checkWorkspacePath(workspaceId);
  }

  async relocateWorkspace(
    workspaceId: string,
    newPath: string,
    /** `restore` clears a tombstone (the RPC procedure; spec 04 §26.4 d). */
    options: { restore?: boolean } = {}
  ): Promise<RelocateWorkspaceResult> {
    const result = await this.workspaceService.relocateWorkspace(
      workspaceId,
      newPath,
      options
    );
    if (!result.success) {
      return result;
    }

    // Live CLIs hold the old cwd; the next send respawns in the new folder.
    for (const session of this.agentSessionManagerService.list(workspaceId)) {
      this.agentManagerService.stopSession(workspaceId, session.id);
    }
    this.workspaceRuntimeService.ensureWorkspaceWatchers();
    await this.workspaceRuntimeService.refreshAndEmit();
    return result;
  }

  /**
   * Sign-out: stop every live CLI and move the session records into the
   * account's stash. Nothing is deleted; the UI just has nothing to show.
   */
  stashSessionsForAccount(accountKey: string): number {
    for (const workspace of this.workspaceService.getWorkspaces()) {
      for (const session of this.agentSessionManagerService.list(
        workspace.id
      )) {
        this.agentManagerService.stopSession(workspace.id, session.id);
      }
    }
    const stashed = this.agentSessionManagerService.stashAll(accountKey);
    if (stashed > 0) {
      this.emitEvent({
        type: "sessions-reloaded",
        emittedAt: new Date().toISOString(),
      });
    }
    return stashed;
  }

  /** Sign-in support: bring the account's stashed sessions back into view. */
  restoreSessionsForAccount(accountKey: string): number {
    const restored = this.agentSessionManagerService.restoreFromStash(
      accountKey,
      this.workspaceService.getWorkspaces().map((workspace) => workspace.id)
    );
    if (restored > 0) {
      this.emitEvent({
        type: "sessions-reloaded",
        emittedAt: new Date().toISOString(),
      });
    }
    return restored;
  }

  /**
   * Two-stage: the first delete tombstones the workspace (sessions stay
   * readable); deleting the tombstone erases sessions and artifacts for good.
   */
  async removeWorkspace(
    workspaceId: string
  ): Promise<{ success: boolean; error?: string }> {
    const workspace = this.workspaceService
      .getWorkspaces()
      .find((w) => w.id === workspaceId);
    if (workspace == null) {
      return { success: false, error: WORKSPACE_NOT_FOUND };
    }

    // Its shells end at the first delete, with its agents: a deleted
    // workspace's chats can't be opened, so its terminals could be neither
    // shown nor closed, yet would hold the update. Restoring it points it at a
    // folder again; its chats' terminals start there when shown.
    this.terminalSessionService.disposeWorkspace(workspaceId);
    if (workspace.status !== "deleted") {
      for (const session of this.agentSessionManagerService.list(workspaceId)) {
        this.agentManagerService.stopSession(workspaceId, session.id);
      }
      this.workspaceService.markDeleted(workspaceId);
      this.workspaceRuntimeService.ensureWorkspaceWatchers();
      await this.workspaceRuntimeService.refreshAndEmit();
      return { success: true };
    }

    // Read while its chats are still there; removed once they are gone.
    const checkouts =
      this.agentSessionManagerService.handOffCheckoutsIn(workspaceId);
    const sessionIds =
      this.agentSessionManagerService.removeAllForWorkspace(workspaceId);
    for (const sessionId of sessionIds) {
      this.agentManagerService.stopSession(workspaceId, sessionId);
      this.sessionTurnStateService.clearSession(sessionId);
      environmentNoticeService.forgetSession(sessionId);
      // A remote conversation bound to it would otherwise be answered by nothing.
      this.messagingGatewayService.forgetSession(sessionId);
      this.transcriptService.remove(sessionId);
      this.aguiRelay.forgetThread(sessionId);
      this.emitEvent({
        type: "local-cli-session-removed",
        workspaceId,
        sessionId,
        emittedAt: new Date().toISOString(),
      });
    }
    // Before the workspace goes: its repository is where they are removed from.
    for (const { checkout, label } of checkouts)
      await this.releaseHandOffCheckout(workspaceId, checkout, label);
    this.workspaceService.removeWorkspace(workspaceId);
    this.sessionArtifactsService.removeForWorkspace(workspaceId);
    this.workspaceRuntimeService.ensureWorkspaceWatchers();
    await this.workspaceRuntimeService.refreshAndEmit();
    return { success: true };
  }

  async updateWorkspaceLabel(
    workspaceId: string,
    label: string
  ): Promise<{ success: boolean; error?: string }> {
    const updated = this.workspaceService.updateLabel(workspaceId, label);
    if (!updated) {
      return { success: false, error: WORKSPACE_NOT_FOUND };
    }
    await this.workspaceRuntimeService.refreshAndEmit();
    return { success: true };
  }

  async switchWorkspace(workspaceId: string): Promise<SwitchWorkspaceResult> {
    const result = this.workspaceService.switchWorkspace(workspaceId);
    if (!result.success) {
      return result;
    }

    this.workspaceRuntimeService.noteWorkspaceSwitched(workspaceId);
    this.workspaceRuntimeService.ensureWorkspaceWatchers();
    this.workspaceRuntimeService.scheduleRefresh(0);
    return result;
  }

  async initGit(): Promise<InitGitResult> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote) {
      return { success: false, error: "No local workspace selected." };
    }

    const result = await this.gitService.initRepository(workspace.path);
    if (!result.success) {
      return result;
    }

    await this.workspaceRuntimeService.refreshAndEmit();
    return { success: true };
  }

  async getFileTreeChildren(
    directoryPath: string
  ): Promise<WorkspaceState["fileTree"]> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote) {
      return [];
    }

    const absDirectoryPath = path.resolve(workspace.path, directoryPath);
    return this.fileTreeService.buildDirectoryChildren(
      workspace.path,
      absDirectoryPath,
      this.workspaceRuntimeService.getSnapshot().gitChanges
    );
  }

  async searchFiles(query: string): Promise<FileSearchResult> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote) {
      return { items: [] };
    }
    return this.fileSearchService.search(workspace.path, query);
  }

  async getGitDiffForPath(
    filePath: string,
    scope: GitDiffScope = "unstaged"
  ): Promise<string> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote) {
      return "";
    }

    return this.gitService.buildUnifiedDiffForPath(
      workspace.path,
      filePath,
      scope
    );
  }

  async getGitChangeStatsForPath(
    filePath: string,
    scope: GitChangeStatsScope = "all"
  ): Promise<GitChangeStatsSnapshot> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote) {
      return { additions: null, deletions: null };
    }

    return this.gitService.readChangeStatsForPath(
      workspace.path,
      filePath,
      scope
    );
  }

  async renameLocalFile(
    fromPath: string,
    toPath: string
  ): Promise<{ success: boolean; error?: string }> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote)
      return { success: false, error: "No active workspace" };
    return this.fileTreeService.renameFile(workspace.path, fromPath, toPath);
  }

  async trashLocalFile(
    filePath: string
  ): Promise<{ success: boolean; error?: string }> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote)
      return { success: false, error: "No active workspace" };
    return this.fileTreeService.trashFile(workspace.path, filePath);
  }

  async saveResolvedConflict(
    filePath: string,
    content: string
  ): Promise<{ success: boolean; error?: string }> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote)
      return { success: false, error: "No active workspace" };
    return this.fileTreeService.saveResolvedConflict(
      workspace.path,
      filePath,
      content
    );
  }

  async writeFile(
    filePath: string,
    content: string
  ): Promise<{ success: boolean; error?: string }> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote)
      return { success: false, error: "No active workspace" };
    return this.fileTreeService.writeFile(workspace.path, filePath, content);
  }

  async stageFile(
    filePath: string
  ): Promise<{ success: boolean; error?: string }> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote)
      return { success: false, error: "No active workspace" };
    return this.gitService.stageFile(workspace.path, filePath);
  }

  async unstageFile(
    filePath: string
  ): Promise<{ success: boolean; error?: string }> {
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote)
      return { success: false, error: "No active workspace" };
    return this.gitService.unstageFile(workspace.path, filePath);
  }

  /** The user's own shell; the agent's servers start theirs elsewhere. */
  async startTerminalSession(
    request: StartTerminalSessionRequest
  ): Promise<StartTerminalSessionResult> {
    const refusal = await hostedLocalToolsRefusal(this.platform);
    if (refusal != null)
      throw new PreconditionError(
        refusal,
        refusal === "plan-required"
          ? "The terminal needs a paid plan on the hosted computer."
          : "The plan could not be read, so the terminal is off for now."
      );
    const started = await this.terminalSessionService.startSession(request);
    // Whether people use the terminal at all: the first shell this install
    // really starts (not a reattach). The detail is the shell.
    if (started.success && started.created)
      reportFunnelStepOnce("terminal_opened", started.state.shell ?? "system");
    return started;
  }

  writeTerminalInput(request: WriteTerminalInputRequest): boolean {
    return this.terminalSessionService.writeInput(request);
  }

  resizeTerminalSession(request: ResizeTerminalSessionRequest): number | false {
    return this.terminalSessionService.resizeSession(request);
  }

  hideTerminalSession(request: TerminalRuntimeRequest): boolean {
    return this.terminalSessionService.hideSession(request);
  }

  terminalBusyProgram(request: TerminalRuntimeRequest): string | null {
    return this.terminalSessionService.busyProgram(
      request.conversationKey,
      request.terminalId ?? "terminal-1"
    );
  }

  /**
   * Terminals running a program, as quit-question lines: the program and
   * the chat it belongs to. A quit would stop them.
   */
  busyTerminalWork(): { sessionId: string; label: string }[] {
    const busy = this.terminalSessionService.busyTerminals();
    if (busy.length === 0) return [];
    const labels = new Map(
      this.listAllAgentSessions().map((session) => [session.id, session.label])
    );
    return busy.map(({ key, terminalId, program }) => {
      const ref = conversationRefFromKey(key);
      const chat =
        ref?.kind === "session" ? labels.get(ref.sessionId)?.trim() : "";
      return {
        sessionId: `terminal:${terminalId}`,
        label: chat ? `${program} · ${chat}` : program,
      };
    });
  }

  /** The key a conversation's terminals live under (a promoted draft's chat). */
  canonicalTerminalKey(key: ConversationKey): ConversationKey {
    return this.terminalSessionService.canonicalKey(key);
  }

  /** Running terminals' states, for `terminal.events`' opening snapshot. */
  listTerminalStates(key?: ConversationKey): TerminalSessionSnapshot[] {
    return this.terminalSessionService.listStates(key);
  }

  /** A terminal's output from an offset, and its exit once it exited. */
  terminalOutputState(
    request: Parameters<TerminalSessionService["outputState"]>[0]
  ): ReturnType<TerminalSessionService["outputState"]> {
    return this.terminalSessionService.outputState(request);
  }

  promoteTerminalSessionScope(
    request: PromoteTerminalSessionScopeRequest
  ): Promise<TerminalSessionSnapshot | null> {
    return this.terminalSessionService.promoteDraftToSession(request);
  }

  /**
   * Remember the model a chat is on, so reopening it does not move it. The
   * running agent is told separately (setAgentModel).
   */
  setAgentSessionModel(
    workspaceId: string,
    sessionId: string,
    model: string
  ): boolean {
    const updated = this.agentSessionManagerService.updateModel(
      sessionId,
      model
    );
    if (updated) {
      this.emitEvent({
        type: "local-cli-session-model-updated",
        workspaceId,
        sessionId,
        model,
        emittedAt: new Date().toISOString(),
      });
    }
    return updated;
  }

  updateAgentSessionLabel(
    workspaceId: string,
    sessionId: string,
    label: string
  ): boolean {
    const updated = this.agentSessionManagerService.updateLabel(
      workspaceId,
      sessionId,
      label
    );
    if (updated) {
      this.emitEvent({
        type: "local-cli-session-updated",
        workspaceId,
        sessionId,
        label,
        emittedAt: new Date().toISOString(),
      });
    }
    return updated;
  }

  // Backstop for every entry point: a tombstoned workspace is read-only.
  private isWorkspaceDeleted(workspaceId: string): boolean {
    return (
      this.workspaceService.getWorkspaces().find((w) => w.id === workspaceId)
        ?.status === "deleted"
    );
  }

  createAgentSession(
    workspaceId: string,
    routineId: string | null = null,
    owner: SessionOwner | null = null,
    /** The caller's own id (an optimistic insert); a taken one is `ConflictError`. */
    id?: string,
    /** `db.sessions.insert`'s model and mode, persisted at creation. */
    initial: Parameters<AgentSessionManagerService["create"]>[5] = {}
  ): AgentSessionListItem {
    if (this.isWorkspaceDeleted(workspaceId)) {
      throw new Error(
        "Workspace was deleted; new chats cannot be started in it."
      );
    }
    const session = this.agentSessionManagerService.create(
      workspaceId,
      routineId,
      owner,
      null,
      id,
      initial
    );
    this.emitEvent({
      type: "local-cli-session-created",
      workspaceId,
      sessionId: session.id,
      session,
      emittedAt: new Date().toISOString(),
    });
    return session;
  }

  /**
   * The user's own chat in the app, with them at the keyboard: never a bot's,
   * a chat app's (theirs or a stranger's), a routine's run or editor, a run
   * nobody watches, or a chat on the hosted computer.
   */
  private isPlainAppChat(sessionId: string): boolean {
    const session = this.agentSessionManagerService.get(sessionId);
    return (
      session != null &&
      this.platform !== "web-host" &&
      session.routineId == null &&
      session.editorFor == null &&
      !session.botOwned &&
      session.owner == null &&
      this.agentSessionManagerService.laneOf(sessionId) == null &&
      !this.agentSessionManagerService.isChatAppSender(sessionId) &&
      !this.messagingGatewayService.servesSession(sessionId) &&
      !this.hostedRunSessions.has(sessionId) &&
      !this.isUnattendedSession(sessionId)
    );
  }

  /** Where `hand_off_session` is offered: the user's own chat, never a handed-off one. */
  private mayHandOff(sessionId: string): boolean {
    return (
      this.isPlainAppChat(sessionId) &&
      this.agentSessionManagerService.get(sessionId)?.continuationKind !==
        "handoff"
    );
  }

  /**
   * `hand_off_session`: a task split off from a chat into a new one that runs
   * beside it, on the chat's model, mode, folders and attached files (it is
   * minted as a continuation, which carries them). In a git project it gets a
   * checkout of its own, made from the chat's last commit the way the start
   * page makes one, so two agents never edit the same files; anywhere else
   * it shares the folder and both chats are told. Its first message is the
   * brief as the app's note, never the user's words.
   *
   * Only the user's own chat hands off, never a chat that was itself handed
   * off (no chains), and within caps: per turn, per day, and working at once.
   */
  async handOffSession(
    fromSessionId: string,
    task: { title: string; prompt: string }
  ): Promise<HandOffResult> {
    const source = this.agentSessionManagerService.get(fromSessionId);
    if (source == null || !this.isPlainAppChat(fromSessionId))
      return {
        error:
          "Handing work off works only in the user's own chat in the app. Do the work here.",
      };
    if (source.continuationKind === "handoff")
      return {
        error:
          "This chat was handed off from another, and a handed-off chat does not hand off again. Do the work here.",
      };
    // Counted against the message that asked: there is always one while the
    // agent calls a tool, and without one nothing is started.
    const turnId = this.turnLedger.openTurnId(source.id);
    if (turnId == null)
      return {
        error:
          "Hand work off only while answering the user's message. Do the work here.",
      };
    const handOffs = this.agentSessionManagerService
      .list(source.workspaceId)
      .filter(
        (session) =>
          session.continuedFrom === source.id &&
          session.continuationKind === "handoff"
      );
    const thisTurn = this.handOffTurns.get(source.id);
    const inTurn = thisTurn?.turnId === turnId ? thisTurn.count : 0;
    if (inTurn >= HANDOFFS_PER_TURN_MAX)
      return {
        error: `${inTurn} chats were already started from this message, the most one message may start. Do the rest here.`,
      };
    const dayAgo = Date.now() - 24 * 60 * 60_000;
    const today = handOffs.filter(
      (session) => Date.parse(session.createdAt) >= dayAgo
    ).length;
    if (today >= HANDOFFS_PER_DAY_MAX)
      return {
        error: `${today} chats were handed off from this one in the last day, the most it may start. Do this here.`,
      };
    // Hand-offs still being set up hold a slot, so parallel calls cannot pass the cap.
    const reserved = this.handOffsReserved.get(source.id) ?? 0;
    const working =
      reserved +
      handOffs.filter(
        (session) =>
          this.sessionTurnStateService.get(session.workspaceId, session.id)
            .isBusy
      ).length;
    if (working >= HANDOFFS_WORKING_MAX)
      return {
        error: `${working} chats handed off from this one are still working. Do this here, or wait for one to finish.`,
      };
    // Both taken before anything awaits; given back if nothing starts.
    this.handOffTurns.set(source.id, { turnId, count: inTurn + 1 });
    this.handOffsReserved.set(source.id, reserved + 1);
    let started = false;
    let session: AgentSessionListItem | null = null;
    let checkout: HandOffCheckout | null = null;
    // Nothing of a start that failed stays: its checkout and branch, then the chat.
    const fail = async (error: string): Promise<HandOffResult> => {
      if (session == null) return { error };
      if (checkout != null)
        await this.releaseHandOffCheckout(session.workspaceId, checkout, null);
      this.removeAgentSession(session.workspaceId, session.id);
      return { error };
    };
    try {
      // A paid run is started only where the user's own send would run.
      if (await this.atCreditWall(source.model ?? OPENLLM_ID))
        return await fail(
          "The account is out of credits, so no chat was started. Tell the user, and do not try again until they have credits."
        );
      const sourceDir = this.sessionDirectory(source.id);
      const base =
        sourceDir == null ? null : await this.gitService.headCommit(sourceDir);
      const location =
        base == null || sourceDir == null
          ? null
          : await this.gitService.repositoryLocation(sourceDir);
      session = this.createAgentSession(
        source.workspaceId,
        null,
        null,
        undefined,
        {
          model: source.model,
          mode: source.mode,
          continuedFrom: { sessionId: source.id, kind: "handoff" },
        }
      );
      if (base != null) {
        const made = await this.materializeSessionWorktree({
          workspaceId: session.workspaceId,
          sessionId: session.id,
          baseRef: base,
          name: task.title,
          operationId: randomUUID(),
        });
        if (!made.success || made.worktree == null)
          return await fail(
            "A checkout for the new chat could not be made. Do this here."
          );
        checkout = {
          path: made.worktree.path,
          branch: made.worktree.branch,
          base,
        };
        // Its own record of what it made, which its removal takes away.
        this.agentSessionManagerService.setHandOffCheckout(
          session.id,
          checkout,
          // A project in a subfolder of its repository starts there. git
          // writes the prefix with "/" on every platform; kept native.
          subfolderOf(location?.prefix ?? "")
        );
      }
      this.updateAgentSessionLabel(session.workspaceId, session.id, task.title);
      const note = handOffNote(source.label, base != null, task.prompt);
      const sent = await this.sendAgentMessage({
        workspaceId: session.workspaceId,
        sessionId: session.id,
        message: note,
        userText: {
          operator: {
            kind: "handoff",
            handoff: { fromSessionId: source.id, brief: task.prompt },
          },
        },
      });
      if (!sent)
        return await fail("The new chat could not start. Do this here.");
      started = true;
      return { sessionId: session.id, sharedFolder: base == null };
    } finally {
      const left = (this.handOffsReserved.get(source.id) ?? 1) - 1;
      if (left > 0) this.handOffsReserved.set(source.id, left);
      else this.handOffsReserved.delete(source.id);
      if (!started) {
        const counted = this.handOffTurns.get(source.id);
        if (counted?.turnId === turnId)
          this.handOffTurns.set(source.id, {
            turnId,
            count: Math.max(0, counted.count - 1),
          });
      }
    }
  }

  /**
   * Takes away the checkout a hand-off made (never one of the user's): its
   * worktree, and its branch while that has no commit past where it began.
   * A branch with commits, or a checkout with changes never committed, is
   * kept, and the user is told why. `label` null: a start rolled back, which
   * made nothing worth telling.
   */
  private async releaseHandOffCheckout(
    workspaceId: string,
    checkout: HandOffCheckout,
    label: string | null
  ): Promise<void> {
    const repo = this.localWorkspacePath(workspaceId);
    if (repo == null) return;
    const release = await this.gitService
      .releaseWorktree(repo, this.managedWorktreeRoot(workspaceId), checkout)
      .catch((error: unknown) => {
        console.warn(`[hand-off] releasing ${checkout.path}: ${String(error)}`);
        return null;
      });
    const outcome = release?.kind;
    if (
      label == null ||
      outcome == null ||
      outcome === "removed" ||
      outcome === "not-managed"
    )
      return;
    const { t } = await this.channelWordsNow();
    const branch = release?.branch ?? checkout.branch ?? "";
    this.userNotifier?.({
      ...(outcome === "kept-branch" || outcome === "kept-branch-undeletable"
        ? {
            title: t("sessions.handoff.keptBranchTitle", { branch }),
            body: t(
              outcome === "kept-branch-undeletable"
                ? "sessions.handoff.keptBranchUndeletable"
                : branch === checkout.branch
                  ? "sessions.handoff.keptBranch"
                  : "sessions.handoff.keptBranchMoved"
            ),
          }
        : {
            title: t("sessions.handoff.keptChangesTitle", { title: label }),
            body: t(
              outcome === "kept-changes"
                ? "sessions.handoff.keptChanges"
                : outcome === "kept-commits"
                  ? "sessions.handoff.keptCommits"
                  : outcome === "kept-no-history"
                    ? "sessions.handoff.keptNoHistory"
                    : outcome === "kept-ignored"
                      ? release?.cleaned === true
                        ? "sessions.handoff.keptIgnoredCleaned"
                        : "sessions.handoff.keptIgnored"
                      : "sessions.handoff.keptUnreadable",
              { path: checkout.path, file: release?.found ?? "" }
            ),
          }),
      dedupeKey: `hand-off-kept:${checkout.path}`,
    });
  }

  /** A turn ended: its hand-off count goes, and a handed-off chat's source card reads how it ended. */
  private settleHandOff(record: TurnRecord): void {
    // The message that counted this chat's hand-offs is over.
    this.handOffTurns.delete(record.sessionId);
    if (
      !this.agentSessionManagerService.setHandOffEnd(
        record.sessionId,
        handOffEndOf(record.kind)
      )
    )
      return;
    const session = this.agentSessionManagerService.get(record.sessionId);
    if (session != null)
      this.emitEvent({
        type: "local-cli-session-updated",
        workspaceId: session.workspaceId,
        sessionId: session.id,
        label: session.label,
        emittedAt: new Date().toISOString(),
      });
  }

  listAgentSessions(workspaceId: string): AgentSessionListItem[] {
    return this.agentSessionManagerService.list(workspaceId);
  }

  listAllAgentSessions(): AgentSessionListItem[] {
    return this.agentSessionManagerService.listAll();
  }

  /** Every session's cached turn state, for the sessions table's join. */
  listSessionTurnStates(): SessionTurnStateSnapshot[] {
    return this.sessionTurnStateService.list();
  }

  /** The DB tables' direct hooks (spec 00 B.2): writes that emit no event. */
  onSessionsChanged(listener: () => void): () => void {
    return this.agentSessionManagerService.onChanged(listener);
  }

  onWorkspacesChanged(listener: () => void): () => void {
    return this.workspaceService.onChanged(listener);
  }

  onBotsWritten(listener: () => void): () => void {
    return onBotStoreWrite(listener);
  }

  /** A `started` attempt was recorded (`routines.events`, spec 05 §31.5 j). */
  onRoutineRunStarted(
    listener: (event: RoutineRunStarted) => void
  ): () => void {
    return onRoutineRunStarted(listener);
  }

  onRoutinesWritten(listener: () => void): () => void {
    return onCronStoreWrite(listener);
  }

  /** Where memories and bots live; the memory watchers' root. */
  botHome(): string {
    return abacusBotHome();
  }

  getMessagingSnapshot(): MessagingSnapshot {
    return this.messagingGatewayService.getSnapshot();
  }

  listInviteContacts(
    platformId: MessagingPlatformId
  ): Array<{ chatId: string; name: string }> {
    return this.messagingGatewayService.listInviteContacts(platformId);
  }

  sendMessagingText(
    platformId: MessagingPlatformId,
    chatId: string,
    text: string
  ): Promise<void> {
    return this.messagingGatewayService
      .sendToChat(platformId, chatId, text)
      .then(() => undefined);
  }

  updateMessagingPlatform(
    request: UpdateMessagingPlatformRequest
  ): Promise<MessagingSnapshot> {
    return this.messagingGatewayService.updatePlatform(request);
  }

  unlinkMessagingPlatform(
    platformId: MessagingPlatformId
  ): Promise<MessagingSnapshot> {
    return this.messagingGatewayService.unlinkPlatform(platformId);
  }

  decideMessagingPairing(
    request: MessagingPairingDecisionRequest
  ): Promise<MessagingSnapshot> {
    return this.messagingGatewayService.decidePairing(request);
  }

  /** The card's picker: which bot the user's own chat on this app goes to. */
  setMessagingHomeBot(
    platformId: MessagingPlatformId,
    botId: string
  ): MessagingSnapshot {
    const lane = selfLaneOf(platformId);
    if (lane == null)
      throw new InvalidInputError(
        "This chat app has no chat of your own to send to."
      );
    this.botService.setHomeBot(APP_OF_SELF_LANE[lane], botId);
    return this.messagingGatewayService.getSnapshot();
  }

  /** Lanes linked during onboarding get their default now: its first bot exists. */
  onboardingFinished(): void {
    this.messagingGatewayService.settleSelfLaneDefaults();
  }

  updateMessagingSettings(
    request: UpdateMessagingSettingsRequest
  ): Promise<MessagingSnapshot> {
    return this.messagingGatewayService.updateSettings(request);
  }

  pairSharedChannel(
    platformId: MessagingPlatformId
  ): Promise<MessagingSnapshot> {
    return this.messagingGatewayService.pairSharedChannel(platformId);
  }

  unlinkSharedChannel(
    platformId: MessagingPlatformId
  ): Promise<MessagingSnapshot> {
    return this.messagingGatewayService.unlinkSharedChannel(platformId);
  }

  openSharedChannelLink(
    platformId: MessagingPlatformId,
    target?: SharedLinkTarget
  ): Promise<void | string> {
    return this.messagingGatewayService.openSharedChannelLink(
      platformId,
      target
    );
  }

  showMessagingLogin(platformId: MessagingPlatformId): void {
    this.messagingGatewayService.showMessagingLogin(platformId);
  }

  releaseMessagingLogin(platformId: MessagingPlatformId): void {
    this.messagingGatewayService.releaseLogin(platformId);
  }

  cancelQueuedChatSend(id: string): MessagingSnapshot {
    return this.messagingGatewayService.cancelQueuedSend(id);
  }

  retryMessagingLane(platformId: MessagingPlatformId): MessagingSnapshot {
    return this.messagingGatewayService.retryNow(platformId);
  }

  messagingPageOpened(): void {
    this.messagingGatewayService.pageOpened();
  }

  listSessionArtifacts(): SessionArtifact[] {
    return this.sessionArtifactsService.list();
  }

  listBots(): Bot[] {
    return this.botService.list();
  }

  /**
   * Bring bot chats back to the bot folder. When the registry loses the
   * folder's entry (two instances writing one home suffices), the folder is
   * minted a new id and every session under the old one orphans. Re-homing
   * keeps the conversations, since transcripts are keyed by session id; a bot
   * holding two forever chats keeps the earlier one.
   */
  private reconcileBotChatWorkspaces(): void {
    const botHome = this.workspaceService
      .getWorkspaces()
      .find(
        (entry) =>
          entry.status !== "deleted" && entry.path === botDefaultWorkspace()
      );
    if (botHome == null) return;

    let rehomed = 0;
    for (const orphan of this.agentSessionManagerService.ownedOrphans()) {
      if (this.agentSessionManagerService.rehome(orphan.id, botHome.id))
        rehomed += 1;
    }

    // A stale workspace in the sender registry mints a duplicate the same way.
    for (const [key, row] of listSenderSessionEntries()) {
      if (row.workspaceId === botHome.id) continue;
      const moved = this.agentSessionManagerService.get(row.sessionId);
      if (moved?.workspaceId !== botHome.id) continue;
      recordSenderSession(key, { ...row, workspaceId: botHome.id });
    }

    // The earliest forever chat carries the history; duplicates stay listed.
    let repointed = 0;
    for (const bot of this.botService.list()) {
      const forever = this.agentSessionManagerService
        .listOwnedBy(bot.id)
        .filter((session) => session.owner?.role === "forever")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const original = forever[0];
      if (original == null) continue;
      if (
        bot.sessionId === original.id &&
        bot.workspaceId === original.workspaceId
      )
        continue;
      recordBotSession(bot.id, original.workspaceId, original.id);
      repointed += 1;
    }

    if (rehomed > 0 || repointed > 0) {
      console.log(
        `[bots] recovered bot chats after a workspace change: ${rehomed} re-homed, ${repointed} re-pointed`
      );
      this.emitEvent({
        type: "bots-updated",
        emittedAt: new Date().toISOString(),
      });
    }
  }

  /** The last line said in each bot's chat; bots with none said are absent. */
  listBotChatPreviews(): Record<string, BotChatPreview> {
    const previews: Record<string, BotChatPreview> = {};

    for (const bot of this.botService.list()) {
      const preview = botChatPreview(
        this.transcriptService,
        bot.sessionId,
        this.threadStore
      );
      if (preview != null) previews[bot.id] = preview;
    }

    return previews;
  }

  /** The bot a session works for: its chat, a sender's chat, or its routine's run. */
  private botOfSession(sessionId: string): string | null {
    const own = this.botService.botIdForSession(sessionId);
    if (own != null) return own;
    const routineId =
      this.agentSessionManagerService.get(sessionId)?.routineId ?? null;
    return routineId != null ? (getJob(routineId)?.botId ?? null) : null;
  }

  /**
   * Backfill owner stamps from the legacy registries onto bot conversations
   * minted before owners existed. Idempotent: adoptOwner refuses a session
   * that already has one.
   */
  private adoptLegacyBotSessions(): void {
    for (const bot of this.botService.list()) {
      if (bot.sessionId != null)
        this.agentSessionManagerService.adoptOwner(bot.sessionId, {
          kind: "bot",
          botId: bot.id,
          role: "forever",
          key: null,
        });
    }
    // The channels registry file has no reader left.
    try {
      fs.rmSync(path.join(abacusBotHome(), "channels.json"), { force: true });
    } catch {
      // Nothing depends on this.
    }
    for (const [key, row] of listSenderSessionEntries()) {
      // Channel rows are dropped: as plain senders they would surface everywhere.
      if (row.platform === "channel") {
        removeSenderSession(key);
        continue;
      }
      this.agentSessionManagerService.adoptOwner(row.sessionId, {
        kind: "bot",
        botId: row.botId,
        role: row.platform === "routine" ? "routine" : "sender",
        key,
        platform: row.platform,
        senderName: row.senderName,
      });
    }
  }

  /**
   * Auto-reply conversations, and a bot's chats with the bots that asked it
   * something (platform "bot", chatId the asker), for the Bots pane to nest
   * under their bots.
   */
  listBotSenderChats(): BotSenderChat[] {
    // Off the owner stamps, not the registry: the session records are the
    // source of truth for parentage.
    const pairing = listPairing();
    return this.agentSessionManagerService
      .listAll()
      .filter(
        (session) =>
          session.owner?.kind === "bot" &&
          session.owner.role === "sender" &&
          // A bot's answers in a channel live in the channel, not here.
          session.owner.platform !== CHANNEL_PLATFORM
      )
      .map((session) => {
        const owner = session.owner!;
        const chatId = owner.key ?? null;
        const grant =
          chatId == null
            ? null
            : (pairing.find(
                (row) =>
                  row.platform === owner.platform && row.chatId === chatId
              ) ?? null);
        return {
          botId: owner.botId,
          workspaceId: session.workspaceId,
          sessionId: session.id,
          platform: owner.platform ?? "",
          senderName: owner.senderName ?? "",
          chatId,
          userId: grant?.userId ?? null,
          autoReply:
            grant?.status === "approved" || grant?.status === "paused"
              ? grant.status
              : null,
        };
      });
  }

  createBot(input: BotCreateInput, id?: string): Bot {
    const bot = this.botService.create(input, id);
    reportFunnelStep("bot_created", botCreatedDetail(bot));
    return bot;
  }

  updateBot(id: string, changes: BotUpdateInput): Bot {
    return this.botService.update(id, changes);
  }

  announceBotChange(id: string, notice: BotChangeNotice): Promise<void> {
    return this.botService.announceChange(id, notice);
  }

  deleteBot(id: string): void {
    this.botService.delete(id);
  }

  openBotChat(botId: string): Promise<BotChatHandle> {
    return this.botService.openChat(botId);
  }

  /**
   * Before an admission on a running agent (the relay's `beforeRun`): a bot
   * session whose model differs from its bot's effective one takes it now
   * (spec 03 §24.10 c). Non-bot sessions are untouched.
   */
  async applyEffectiveBotModel(sessionId: string): Promise<void> {
    await this.botService.pinSession(sessionId);
  }

  removeAgentSession(workspaceId: string, sessionId: string): boolean {
    const record = this.agentSessionManagerService.get(sessionId);
    // Each passed to another chat still on it, or returned for removal.
    const checkouts =
      record?.workspaceId === workspaceId
        ? this.agentSessionManagerService.leaveHandOffCheckouts(sessionId)
        : [];
    const removed = this.agentSessionManagerService.remove(
      workspaceId,
      sessionId
    );
    if (removed) {
      this.handOffTurns.delete(sessionId);
      for (const checkout of checkouts)
        void this.releaseHandOffCheckout(workspaceId, checkout, record!.label);
      this.sessionArtifactsService.removeForSession(sessionId);
      this.sessionTurnStateService.clearSession(sessionId);
      environmentNoticeService.forgetSession(sessionId);
      // A remote conversation bound to it would otherwise be answered by nothing.
      this.messagingGatewayService.forgetSession(sessionId);
      this.transcriptService.remove(sessionId);
      this.aguiRelay.forgetThread(sessionId);
      this.agentManagerService.stopSession(workspaceId, sessionId);
      this.terminalSessionService.disposeConversation(workspaceId, sessionId);
      this.emitEvent({
        type: "local-cli-session-removed",
        workspaceId,
        sessionId,
        emittedAt: new Date().toISOString(),
      });
    }
    return removed;
  }

  /**
   * The folder bots and the first-run tour fall back to, made on first ask. A
   * folder of the app's own, not the user's home: an empty folder under the
   * app's home grants the agent nothing that was not already the app's.
   */
  async ensureDefaultWorkspace(): Promise<string | null> {
    // Stamped, like the other two: without a kind it read as a project the
    // user had opened, and turned up in pickers offering somewhere to work.
    return this.ensureHomeWorkspace(botDefaultWorkspace(), "bot");
  }

  /** What a chat runs in when no project was picked ("Auto workspace"). */
  async ensureSessionHomeWorkspace(): Promise<string | null> {
    return this.ensureHomeWorkspace(sessionDefaultWorkspace(), "auto");
  }

  /**
   * A routine's own folder as a workspace, so its notes and output do not land
   * in someone's repository. Kind "routine" keeps it out of the pickers.
   */
  async ensureRoutineWorkspace(routineId: string): Promise<string | null> {
    return this.ensureHomeWorkspace(routineDir(routineId), "routine");
  }

  /**
   * The project a routine was set up for, or null: a real workspace, not one
   * of the app's own home folders, which are not a project anyone chose.
   */
  private routineProject(job: CronJob): { id: string; path: string } | null {
    return this.realProject(job.workspaceId);
  }

  private realProject(
    workspaceId: string | null
  ): { id: string; path: string } | null {
    const named = this.workspaceService
      .getWorkspaces()
      .find((entry) => entry.id === workspaceId && entry.status !== "deleted");
    return named != null &&
      named.kind !== "auto" &&
      named.kind !== "routine" &&
      named.kind !== "bot"
      ? { id: named.id, path: named.path }
      : null;
  }

  /**
   * Where a routine's records are when that is not its home: one of the app's
   * own folders taken for its project, or a project the user removed. Null when
   * its workspace is its own or a live project.
   */
  private strayRoutineHome(job: CronJob): string | null {
    const named = this.workspaceService
      .getWorkspaces()
      .find((entry) => entry.id === job.workspaceId);
    return named == null || (named.kind == null && named.status !== "deleted")
      ? null
      : routineDirInWorkspace(named.path, job.id);
  }

  /** Where a routine keeps its records: inside its project, else its own folder. */
  private routineHome(job: CronJob): string {
    const project = this.routineProject(job);
    return project != null
      ? routineDirInWorkspace(project.path, job.id)
      : routineDir(job.id);
  }

  private async ensureHomeWorkspace(
    dir: string,
    kind?: "auto" | "routine" | "bot"
  ): Promise<string | null> {
    const existing = this.workspaceService
      .getWorkspaces()
      .find((entry) => entry.status !== "deleted" && entry.path === dir);
    if (existing != null && (kind == null || existing.kind === kind))
      return existing.id;

    try {
      await fs.promises.mkdir(dir, { recursive: true });
      const added = await this.workspaceService.addWorkspace(dir, false, kind);
      return added.workspaceId ?? null;
    } catch (error) {
      console.error("Failed to open the default workspace", error);
      return null;
    }
  }

  /** Every note in the memory folder, for the `memories` table. */
  listMemoryRows(): MemoryRow[] {
    return memoryRows();
  }

  /** The project a chat's agent works in, from the same env it is spawned with. */
  memoryProjectForChat(sessionId: string): MemoryProjectView | null {
    const env = this.memoryEnvForSession(sessionId);
    if (
      env.ABACUSAI_BOT_MEMORY === "off" ||
      env.ABACUSAI_BOT_MEMORY === "sender"
    )
      return null;
    const declared = env.ABACUSAI_BOT_MEMORY_PROJECT;
    return chatProject(
      declared == null ? null : (JSON.parse(declared) as { key: string }).key,
      sessionId
    );
  }

  /** The persisted transcript for a session, or `[]` when there is none yet. */
  readTranscript(sessionId: string): TranscriptSegment[] {
    return (this.transcriptService.read(sessionId)?.segments ??
      []) as TranscriptSegment[];
  }

  /**
   * A funnel detail, then the group of the chat's model (withModelGroup): the
   * one its agent runs on, else, with no agent running, the one it is set to
   * (its own, the app's default, the plan's router), so a step keeps one form.
   */
  chatFunnelDetail(sessionId: string, detail: string): string {
    return withModelGroup(
      detail,
      this.agentManagerService.getSessionModel(sessionId) ??
        this.agentSessionManagerService.get(sessionId)?.model ??
        readSettings().defaultModel ??
        OPENLLM_ID
    );
  }

  async submitTurnFeedback(
    feedback: TurnFeedbackInput
  ): Promise<TurnFeedbackOutcome> {
    const outcome = await this.feedbackService.submit(feedback);
    if (outcome.ok && feedback.rating !== "clear")
      reportFunnelStep(
        "reply_thumbs",
        this.chatFunnelDetail(feedback.sessionId, feedback.rating)
      );
    // A thumbs-up on a reply is praise for the success pitch.
    if (outcome.ok && feedback.rating === "up")
      void this.successPitch.reacted(feedback.sessionId);
    this.deliverFeedbackComment(feedback);
    return outcome;
  }

  /**
   * A comment under a thumb is also the user talking to the agent about that
   * reply: it goes to the chat's agent (the relay keeps it to once per
   * comment), whatever became of the team's copy. Only in the user's own
   * conversation; a bot's chat with someone else or a routine run is not
   * theirs to steer, and its thumbs stay with the team. A note past
   * `USER_TEXT_INLINE_MAX` comes with the pasted-text file the renderer saved
   * it in, as the composer saves a long paste; the agent reads that file.
   */
  private deliverFeedbackComment(input: TurnFeedbackInput): void {
    const feedback = sanitizeFeedback(input);
    if (
      feedback?.comment == null ||
      feedback.rating === "clear" ||
      !this.isOwnerSession(feedback.sessionId)
    )
      return;
    this.aguiRelay
      .feedback({
        threadId: feedback.sessionId,
        segmentId: feedback.segmentId,
        rating: feedback.rating,
        comment:
          feedback.commentFile != null
            ? `@${feedback.commentFile}`
            : feedback.comment,
        // Once per note: a file's name is its content id, so a re-send of the
        // same note is the same key and a corrected one a new key.
        note:
          feedback.commentFile != null
            ? (pastedTextKey(feedback.commentFile) ?? feedback.commentFile)
            : feedback.comment,
      })
      .catch((error: unknown) =>
        console.warn(
          `[feedback] ${feedback.sessionId}: the comment did not reach the agent: ${String(error)}`
        )
      );
  }

  /** The chat's rating line, sent with the model the chat runs on. */
  submitChatRating(rating: ChatRatingInput): Promise<TurnFeedbackOutcome> {
    const model =
      this.agentSessionManagerService.get(rating.sessionId)?.model ?? null;
    return this.feedbackService.rate({ ...rating, model });
  }

  async startAgentSession(
    request: StartAgentSessionRequest
  ): Promise<StartAgentSessionResult> {
    if (this.isWorkspaceDeleted(request.workspaceId)) {
      return {
        success: false,
        created: false,
        state: this.agentManagerService.getSessionState(
          request.workspaceId,
          request.sessionId
        ),
        error: "Workspace was deleted; its chats are read-only.",
      };
    }
    // The chat's remembered model beats the composer's: the renderer starts a
    // session before its list has loaded, and the agent would then report the
    // wrong model back over the record that should have chosen it. With
    // neither (a routine's run, a bot's chat brought back), the one resolver:
    // a routine's own model, else its plan's; a chat's bot's, else the stored
    // default, else the plan tier's. Not the agent's own fallback, which is the
    // free pool whatever the tier. The pick is kept on the session, so it lists
    // what runs.
    // A pin the plan no longer serves moves first (moveModelPinsToTier).
    this.moveSessionPinToTier(request.workspaceId, request.sessionId);
    const remembered = this.agentSessionManagerService.get(
      request.sessionId
    )?.model;
    const model =
      remembered != null && remembered.length > 0
        ? remembered
        : request.model != null && request.model.length > 0
          ? request.model
          : await this.resolveUnpinnedModel(request);
    // A start with no mode is main's own (a bot's chat brought back to
    // deliver a notice, say): it runs in the mode the Profile page chose.
    const withModel = {
      ...request,
      ...(model != null ? { model } : {}),
      ...(request.mode == null ? { mode: readDefaultAgentMode() } : {}),
    };

    // The new agent sees the environment as it stands; nothing owed until then.
    environmentNoticeService.markSessionStarted(request.sessionId);
    this.idleAgentReaper?.touch(request.sessionId);

    // Every start comes through here (a send, a chat app, a routine, the
    // relay): an agent still going away is waited out rather than refused.
    await this.waitOutStoppingAgent(request);
    const first = await this.agentManagerService.startSessionReady(withModel);
    // A slow machine (a first launch, a scan after wake) can miss the ready
    // deadline once; the start it lost has warmed the disk, so one more. A
    // caller with its own startup budget has spent it.
    if (first.success || !first.created || request.startupTimeoutMs != null)
      return first;
    console.warn(
      `[agent] ${request.sessionId} did not start (${first.error ?? "unknown"}); starting it once more`
    );
    await this.waitOutStoppingAgent(request, true);
    return this.agentManagerService.startSessionReady(withModel);
  }

  /** The session's last agent, gone; `failed`: the one a failed start left behind. */
  private async waitOutStoppingAgent(
    request: { workspaceId: string; sessionId: string },
    failed = false
  ): Promise<void> {
    const { status } = this.agentManagerService.getSessionState(
      request.workspaceId,
      request.sessionId
    );
    if (status !== "stopping" && !(failed && status === "error")) return;
    await this.agentManagerService
      .stopSessionAndWait(request.workspaceId, request.sessionId)
      .catch(() => undefined);
  }

  /** A session started with no model: resolved for it, and kept on it. */
  private async resolveUnpinnedModel(
    request: StartAgentSessionRequest
  ): Promise<string | null> {
    const routineId =
      this.agentSessionManagerService.get(request.sessionId)?.routineId ?? null;
    const job = routineId == null ? null : getJob(routineId);
    const botId = this.botOfSession(request.sessionId);
    const bot = botId == null ? null : getBot(botId);
    const model =
      job != null
        ? await resolveRoutineModel(routineAsk(job))
        : this.hostedRunSessions.has(request.sessionId)
          ? await resolveRoutineModel(null)
          : await resolveSessionModel(bot?.model ?? null);
    if (model != null)
      this.setAgentSessionModel(request.workspaceId, request.sessionId, model);
    return model;
  }

  stopAgentSession(
    request: AgentSessionCommandRequest
  ): StopAgentSessionResult {
    return this.agentManagerService.stopSession(
      request.workspaceId,
      request.sessionId
    );
  }

  getAgentSessionState(
    request: AgentSessionCommandRequest
  ): AgentSessionSnapshot {
    return this.agentManagerService.getSessionState(
      request.workspaceId,
      request.sessionId
    );
  }

  /** False only when undeliverable; the caller must then take its echo back. */
  async sendAgentMessage(request: SendAgentMessageRequest): Promise<boolean> {
    if (this.isWorkspaceDeleted(request.workspaceId)) {
      return false;
    }
    // Before markSent: the turn it opens takes it.
    this.noteTurnOpener(request.sessionId, request.message, request.userText);
    this.noteUserWords(request.sessionId, request.message, request.userText);

    this.idleAgentReaper?.touch(request.sessionId);
    // Synchronously, so a refetch sees the busy state immediately.
    this.sessionTurnStateService.markSent(
      request.workspaceId,
      request.sessionId
    );
    // A session whose CLI died is restarted rather than swallowing the message.
    const session = this.agentSessionManagerService.get(request.sessionId);
    // Abandoned while this send was on its way: it must not land behind the stop.
    const epoch = this.turnAbandoner.epoch(request.sessionId);
    const current = (): boolean =>
      this.turnAbandoner.stillCurrent(request.sessionId, epoch);
    // In arrival order per session, and with the session's tools on the
    // account's connectors before a turn starts (never under a running one).
    const { noticed, outcome } = await this.connectorSync.inTurnOrder(
      { workspaceId: request.workspaceId, sessionId: request.sessionId },
      () => this.deliverAgentMessage(request, session, current),
      (result) => result.outcome !== "undeliverable"
    );

    // No agent could take it: the turn it opened ends as not started, so a
    // chat it came from hears so instead of waiting on nothing.
    if (outcome === "undeliverable") {
      this.sessionTurnStateService.markNotStarted(
        request.workspaceId,
        request.sessionId
      );
      return false;
    }
    this.successPitch.userSaid(
      request.sessionId,
      request.message,
      request.userText
    );
    try {
      this.agentSessionManagerService.nameFromMessage(
        request.sessionId,
        request.message,
        request.userText
      );
    } catch (error) {
      console.warn(
        `[sessions] naming ${request.sessionId} failed: ${String(error)}`
      );
    }
    if (noticed) environmentNoticeService.markAnnounced(request.sessionId);
    return true;
  }

  /** The message, with any vault outcome and pending notice, onto the session's agent. */
  private async deliverAgentMessage(
    request: SendAgentMessageRequest,
    session: ReturnType<AgentSessionManagerService["get"]>,
    current: () => boolean
  ): Promise<{
    /** Whether the environment notice went with it. */
    noticed: boolean;
    outcome: Awaited<ReturnType<typeof deliverMessage>>;
  }> {
    // Into a running agent too: the turn runs on the plan's model.
    this.moveSessionPinToTier(request.workspaceId, request.sessionId);
    const reports = this.userMessageNotes(request.sessionId, request.userText);
    // The environment notice first, so it sits next to the user's words and
    // the notes about this message (a vault outcome, a routine report) stay
    // at the top; all of them ahead of the words, which come last.
    const noticedRequest = await this.withEnvironmentNotice(request);
    const vaulted = await this.withVaultNotes(noticedRequest);
    const delivered =
      reports.notes.length === 0
        ? vaulted
        : prependSystemReminder(vaulted, reports.notes);
    // Sent while its agent is being stopped (an idle stop, say): written to
    // the dying process it would be lost, so it waits for that one to go and
    // starts a fresh one.
    await this.waitOutStoppingAgent(request);
    const isRunning = (): boolean =>
      this.agentManagerService.getSessionState(
        request.workspaceId,
        request.sessionId
      ).status === "running";
    const outcome = await deliverMessage({
      // Never into an agent still starting: one that never comes up would
      // take the message with it. Its start is joined below instead.
      send: () =>
        current() &&
        isRunning() &&
        this.agentCommunicationService.sendMessage(delivered),
      start: async () => {
        if (!current()) return false;
        const result = await this.startAgentSession({
          workspaceId: request.workspaceId,
          sessionId: request.sessionId,
          // The session's own model and mode, not the defaults.
          ...(session?.model != null ? { model: session.model } : {}),
          ...(session?.mode != null ? { mode: session.mode } : {}),
        });
        return result.success;
      },
      isRunning,
      delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    // Taken only once the message reached the agent.
    if (outcome !== "undeliverable") reports.taken();
    return { noticed: noticedRequest !== request, outcome };
  }

  /**
   * The user may be saying they are done on a vault page: what is
   * outstanding is checked now, and its outcomes go ahead of their words in
   * this message, hidden from the transcript, instead of as a turn of their
   * own.
   */
  private async withVaultNotes(
    request: SendAgentMessageRequest
  ): Promise<SendAgentMessageRequest> {
    if (this.vault == null) return request;
    const notes = await this.vault
      .checkBeforeMessage(request.sessionId)
      .catch(() => []);
    return notes.length === 0 ? request : prependSystemReminder(request, notes);
  }

  /**
   * The routine reports delivered to this chat since the user last wrote, as
   * a hidden note on their next message there (the app's chat or a chat app's
   * route into it), so an answer to a run's question has the run's context.
   * `taken` once the message has reached the agent.
   */
  /**
   * Hidden notes owed to the user's next message in a chat: a routine report
   * it may answer, and, once, the summary of the chat it continues.
   */
  private userMessageNotes(
    sessionId: string,
    tags: UserTextTags | undefined
  ): { notes: string[]; taken: () => void } {
    const routine = this.routineReportNotes(sessionId, tags);
    const github = this.githubWatchNotes(sessionId, tags);
    const reports = {
      notes: [...routine.notes, ...github.notes],
      taken: () => {
        routine.taken();
        github.taken();
      },
    };
    // The user moved the chat's Browser pane: "this page" means that page.
    const moved =
      this.platform === "electron" &&
      carriesUserWords(tags) &&
      !this.isUnattendedSession(sessionId)
        ? // Absent in a host built for a test of other notes.
          ((
            this.mcpBrowserServer as McpBrowserServer | undefined
          )?.pageMovedByUser(sessionId) ?? null)
        : null;
    if (moved != null) reports.notes.push(paneMovedNote(moved));
    const seed = carriesUserWords(tags)
      ? this.agentSessionManagerService.continuationSeed(sessionId)
      : null;
    if (seed == null) return reports;
    return {
      notes: [continuationNote(seed), ...reports.notes],
      taken: () => {
        reports.taken();
        this.agentSessionManagerService.takeContinuationSeed(sessionId);
      },
    };
  }

  private routineReportNotes(
    sessionId: string,
    tags: UserTextTags | undefined
  ): { notes: string[]; taken: () => void } {
    if (
      !this.deliversRoutineReports() ||
      !carriesUserWords(tags) ||
      this.isUnattendedSession(sessionId)
    )
      return { notes: [], taken: () => undefined };
    return this.routineReports.notesFor(sessionId, (lane, outboxId) =>
      this.reportLaneDelivery(lane, outboxId)
    );
  }

  /** Where a report's copy for one chat app stands now, from the gateway's outbox. */
  private reportLaneDelivery(
    lane: SelfLanePlatform,
    outboxId: string
  ): LaneDelivery {
    const { status, via } =
      this.messagingGatewayService.ownChatSendStatus(outboxId);
    if (status === "sent") {
      const other = via != null ? selfLaneOf(via) : null;
      return other != null && other !== lane
        ? { status: "sent", via: REPORT_LANE_NAMES[other] }
        : { status: "sent" };
    }
    if (status === "dropped") return { status: "not-sent" };
    // Still owed, or not handed over yet (a delivery the app closed under).
    return {
      status: "held",
      firstMessage: this.messagingGatewayService.awaitsFirstMessage(lane),
    };
  }

  /**
   * Adds the "your connectors changed" note when this conversation has not
   * been told yet. In the message, not the system prompt: rewriting the prompt
   * would discard the cache for the whole chat.
   */
  private async withEnvironmentNotice(
    request: SendAgentMessageRequest
  ): Promise<SendAgentMessageRequest> {
    // Not awaited: a link that moved marks every session's note pending, for this message or the next.
    void this.botNumber?.read();
    // The note is the user's whole setup, "all available to you". A held
    // session (a routine run, a stranger's chat) reaches only its policy,
    // which its own prompt states; told otherwise, a run asked to message
    // the user hunts for a send tool it was never given.
    if (this.isUnattendedSession(request.sessionId)) return request;
    if (!environmentNoticeService.isPending(request.sessionId)) return request;
    try {
      return requestWithEnvironmentNotice(
        environmentNoticeService,
        request,
        await this.describeEnvironment(request.workspaceId, request.sessionId)
      );
    } catch (err) {
      // A note is a nicety; it must never cost the user their message.
      console.error(
        "[environment-notice] failed to describe the environment:",
        err
      );
      return request;
    }
  }

  /** What this workspace currently has connected, for the note above. */
  private async describeEnvironment(
    workspaceId: string,
    sessionId: string
  ): Promise<{
    connectors: string[];
    accountConnectors: string[];
    mcpServers: string[];
    skills: string[];
  }> {
    const workspace = this.workspaceService
      .getWorkspaces()
      .find((entry) => entry.id === workspaceId);
    const workspacePath =
      workspace?.isRemote === true ? null : (workspace?.path ?? null);
    const { skills } = await this.skillsService.listInstalled(
      workspacePath != null ? { workspacePath } : {}
    );
    return {
      // Probed now, not read off the last poll or the configured set: an
      // unlinked WhatsApp is still "enabled", and the conversation will act on
      // this note for its whole turn.
      connectors: [
        ...reportableLivePlatforms(
          await this.messagingGatewayService.probeLivePlatforms()
        ).map(describePlatformForAgent),
        // A lane's own chat (the hosted phone) is that WhatsApp already.
        ...((await this.botNumber?.read()) === true &&
        this.agentSessionManagerService.laneOf(sessionId) == null
          ? [BOT_NUMBER_FOR_AGENT]
          : []),
      ],
      accountConnectors: await this.describeAccountConnectors(),
      // Disabled servers are left out: the note is what the model can reach.
      mcpServers: this.mcpConfigService
        .listUserServers("code")
        .filter((server) => server.config.disabled !== true)
        .map((server) => server.name),
      skills: skills.map((skill) => skill.name),
    };
  }

  /**
   * The connectors attached right now, other than the chat apps (those are
   * reported under messaging): the id to ask for and who it is attached as.
   * The platform listing is a network call; on failure it costs the note its
   * connector line, not the whole note.
   */
  private async describeAccountConnectors(): Promise<string[]> {
    try {
      const statuses = await this.listConnectorStatuses();
      return Object.entries(statuses)
        .filter(([, status]) => status.state === "connected")
        .flatMap(([id, status]) => {
          const connector = connectorById(id);
          if (connector == null || connector.kind === "messaging") return [];
          const account = status.account;
          return [
            `${connector.name} (${id})${
              account != null && account.length > 0 ? `, as ${account}` : ""
            }${connector.usage != null ? ` [how to use: ${connector.usage}]` : ""}`,
          ];
        });
    } catch (err) {
      console.error("[environment-notice] failed to list connectors:", err);
      return [];
    }
  }

  /**
   * The chat box's guess at the user's next message: only their own chat in
   * the app (isPlainAppChat: no bot, routine, lane, chat app or hosted run),
   * only on the Abacus key.
   */
  async suggestNextMessage(request: {
    sessionId: string;
    ask: string;
    reply: string;
  }): Promise<string | null> {
    if (!this.isPlainAppChat(request.sessionId)) return null;
    // No model of its own: the app's default, else the plan's (Abacus).
    const model =
      this.agentSessionManagerService.get(request.sessionId)?.model ??
      readSettings().defaultModel ??
      OPENLLM_ID;
    if (!(model.startsWith("abacus/") || model === OPENLLM_ID)) return null;
    // A free plan's guess spends no credits: a model its catalog marks free.
    const guess = nextMessageModel(
      abacusPlanTier(cachedAbacusAccount()),
      abacusFreeModelIds()
    );
    if (guess == null) return null;
    // A call that shows nothing still cost one: counted beside those shown.
    return suggestNextMessage(
      request,
      credentialFor("ABACUS_API_KEY"),
      fetch,
      guess,
      (why) => reportFunnelStep("suggest_shown", why)
    );
  }

  setAgentMode(request: AgentSetModeRequest): void {
    this.idleAgentReaper?.touch(request.sessionId);
    this.agentCommunicationService.setMode(request);
  }

  /**
   * Fire-and-forget, as the legacy IPC has always been; it still joins the
   * session's switch queue so its answer is not taken for a checked one's
   * (`ModelSwitchWaiters`).
   */
  setAgentModel(request: AgentSetModelRequest): void {
    this.idleAgentReaper?.touch(request.sessionId);
    this.modelSwitches.post(request.sessionId, request.model, () =>
      this.agentCommunicationService.setModel(request)
    );
  }

  private readonly modelSwitches = new ModelSwitchWaiters();

  /** Low-end machines only: idle chat agents are stopped (see the reaper). */
  private idleAgentReaper: IdleAgentReaper | null = null;

  private startIdleAgentReaper(): void {
    if (
      this.idleAgentReaper != null ||
      this.platform !== "electron" ||
      import.meta.env.ABACUS_WEB_HOST === true ||
      !isLowEndMachine()
    )
      return;
    console.log(
      `[idle-agents] on: low-end machine (${(os.totalmem() / 1024 ** 3).toFixed(1)} GiB, ${os.cpus().length} cpus); idle chat agents are stopped`
    );
    this.idleAgentReaper = new IdleAgentReaper({
      listLive: () => this.agentManagerService.listLiveSessions(),
      hold: (workspaceId, sessionId) =>
        this.idleStopHold(workspaceId, sessionId),
      stop: (workspaceId, sessionId) => {
        this.agentManagerService.stopSession(workspaceId, sessionId);
      },
      log: (line) => console.log(line),
    });
    this.idleAgentReaper.start();
  }

  /**
   * Why a session's agent must stay up although it looks idle, or null.
   * The rest (a turn's own status, background jobs and served pages) the
   * reaper reads from the live process itself.
   */
  private idleStopHold(workspaceId: string, sessionId: string): string | null {
    // A run open or being admitted, a permission or question waiting on the
    // user, a queued message.
    if (this.aguiRelay.threadBusy(sessionId)) return "run";
    if (this.sessionTurnStateService.get(workspaceId, sessionId).isBusy)
      return "turn";
    const session = this.agentSessionManagerService.get(sessionId);
    if (
      session?.runOutcome === "running" ||
      this.hostedRunSessions.has(sessionId)
    )
      return "routine";
    // A bot answers its chats (WhatsApp, Telegram, Discord, its routines)
    // with no one at the keyboard; so does any chat-app conversation.
    if (session?.owner != null) return "bot";
    if (this.messagingGatewayService.servesSession(sessionId)) return "channel";
    return null;
  }

  /**
   * `agent.setModel` (spec 04 §26.4 d): the same command, then the agent's
   * answer. Rejects with `ModelUnavailableError` when the agent refuses; no
   * running agent, or no answer in time, resolves.
   */
  setAgentModelChecked(request: AgentSetModelRequest): Promise<void> {
    return this.modelSwitches.wait(request.sessionId, request.model, () =>
      this.agentCommunicationService.setModel(request)
    );
  }

  /**
   * A session's agent, started on its own model and mode with its
   * conversation restored: the relay's start-on-send, and a hand-off that
   * reads a chat whose agent has stopped.
   */
  private async startSessionAgent(threadId: string): Promise<boolean> {
    // A bot session starts on its bot's effective model (spec 03
    // §24.10 b); errors leave the stored pin.
    await this.botService.pinSession(threadId).catch((error: unknown) => {
      console.warn(`[bots] pinning ${threadId} failed: ${String(error)}`);
    });
    const session = this.agentSessionManagerService.get(threadId);
    if (session == null) return false;
    const result = await this.startAgentSession({
      workspaceId: session.workspaceId,
      sessionId: threadId,
      // The session's own model and mode, as sendAgentMessage restarts it.
      ...(session.model != null ? { model: session.model } : {}),
      ...(session.mode != null ? { mode: session.mode } : {}),
    });
    // A first send can start an idle session without renderer warm-up.
    // Put restoration on the same command pipe before the admitted run.
    if (result.success && session.conversationId)
      this.switchAgentConversation({
        workspaceId: session.workspaceId,
        sessionId: threadId,
        conversationId: session.conversationId,
      });
    return result.success;
  }

  /**
   * A slash command run on the agent; `compact` and `handoff` call a model,
   * so they get minutes. A hand-off, a shorten or a measure of a chat whose
   * agent has stopped (idle long enough, or the app restarted) starts it.
   */
  async runAgentAction(
    request: AgentActionRequest
  ): Promise<SessionActionResult> {
    return request.action === "context"
      ? this.measureAgent(request)
      : this.startOrRunAgentAction(request);
  }

  private async startOrRunAgentAction(
    request: AgentActionRequest
  ): Promise<SessionActionResult> {
    const result = await this.sendAgentAction(request);
    const notRunning =
      !result.ok && "reason" in result && result.reason === "not-running";
    if (
      !STARTS_AGENT.has(request.action) ||
      !notRunning ||
      !(await this.startSessionAgent(request.sessionId))
    )
      return result;
    if (request.action === "context")
      this.startedToMeasure.add(request.sessionId);
    return this.sendAgentAction(request);
  }

  /**
   * A measure needs the agent only for its answer: one started for it stops
   * once no measure of that chat is in flight (the ring's and the Activity
   * tab's can overlap), unless something came to use it.
   */
  private readonly startedToMeasure = new Set<string>();
  private readonly measuresInFlight = new Map<string, number>();

  private async measureAgent(
    request: AgentActionRequest
  ): Promise<SessionActionResult> {
    const { sessionId } = request;
    this.measuresInFlight.set(
      sessionId,
      (this.measuresInFlight.get(sessionId) ?? 0) + 1
    );
    try {
      return await this.startOrRunAgentAction(request);
    } finally {
      const left = (this.measuresInFlight.get(sessionId) ?? 1) - 1;
      if (left > 0) this.measuresInFlight.set(sessionId, left);
      else {
        this.measuresInFlight.delete(sessionId);
        if (this.startedToMeasure.delete(sessionId))
          this.stopUnusedAgent(request.workspaceId, sessionId);
      }
    }
  }

  private stopUnusedAgent(workspaceId: string, sessionId: string): void {
    const live = this.agentManagerService
      .listLiveSessions()
      .find((entry) => entry.sessionId === sessionId);
    if (
      live == null ||
      live.agentStatus !== AgentStatus.Idle ||
      live.backgroundLive > 0 ||
      this.idleStopHold(workspaceId, sessionId) != null
    )
      return;
    this.agentManagerService.stopSession(workspaceId, sessionId);
  }

  private sendAgentAction(
    request: AgentActionRequest
  ): Promise<SessionActionResult> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const settle = (result: SessionActionResult) => {
        clearTimeout(timer);
        this.agentActions.delete(requestId);
        resolve(result);
      };
      const timer = setTimeout(
        () => settle({ ok: false, reason: "failed" }),
        AGENT_ACTION_TIMEOUT_MS
      );
      this.agentActions.set(requestId, settle);
      if (!this.agentCommunicationService.runAction(request, requestId))
        settle({ ok: false, reason: "not-running" });
    });
  }

  stopAgentTurn(request: AgentSessionCommandRequest): void {
    this.markTurnStopped(request.workspaceId, request.sessionId);
    this.agentCommunicationService.stopTurn(request);
  }

  /** Gives up on the turn; resolves once the session is idle or closed (see TurnAbandoner). */
  async abandonAgentTurn(request: AgentSessionCommandRequest): Promise<void> {
    await this.turnAbandoner.abandon(request.workspaceId, request.sessionId);
  }

  /** Main's side of a Stop, for `stopAgentTurn` and the relay's `ai.cancel`. */
  private markTurnStopped(workspaceId: string, sessionId: string): void {
    // Idle, and in-flight CLI events suppressed until the next send.
    this.sessionTurnStateService.markStopped(workspaceId, sessionId);
  }

  getSessionTurnState(
    workspaceId: string,
    sessionId: string
  ): SessionTurnStateSnapshot {
    return this.sessionTurnStateService.get(workspaceId, sessionId);
  }

  resetAgentConversation(request: AgentSessionCommandRequest): void {
    this.agentCommunicationService.resetConversation(request);
    // Transcript writes refuse an empty segment list, so without this the
    // pre-clear transcript would rehydrate on the next restart.
    this.transcriptService.remove(request.sessionId);
    this.aguiRelay.clearThread(request.sessionId);
  }

  switchAgentConversation(request: AgentSwitchConversationRequest): void {
    this.agentCommunicationService.switchConversation(request);
  }

  respondAgentPermission(request: AgentPermissionResponseRequest): void {
    this.agentCommunicationService.respondPermission(request);
  }

  listAgentSkills(request: AgentSessionCommandRequest): void {
    this.agentCommunicationService.listSkills(request);
  }

  enqueueAgentMessage(request: AgentQueueMessageRequest): void {
    this.agentCommunicationService.enqueue(request);
  }

  dequeueAgentMessage(request: AgentSessionCommandRequest): void {
    this.agentCommunicationService.dequeue(request);
  }

  getAgentQueue(request: AgentSessionCommandRequest): void {
    this.agentCommunicationService.getQueue(request);
  }

  clearAgentQueue(request: AgentSessionCommandRequest): void {
    this.agentCommunicationService.clearQueue(request);
  }

  removeAgentQueueMessage(request: AgentRemoveFromQueueRequest): void {
    this.agentCommunicationService.removeQueueItem(request);
  }

  updateAgentQueueMessage(request: AgentUpdateQueueMessageRequest): void {
    this.agentCommunicationService.updateQueueItem(request);
  }

  async getGitBranches(
    context?: WorkspaceGitContext
  ): Promise<GetGitBranchesResult> {
    const workspacePath = this.resolveWorkspaceContextPath(context);
    if (workspacePath == null) {
      return {
        success: false,
        branches: [],
        currentBranch: null,
        error: "No local workspace selected.",
      };
    }

    return this.gitService.listBranches(workspacePath);
  }

  hostUploadFolder(workspaceId: string, sessionId: string): string | null {
    const session = this.agentSessionManagerService.get(sessionId);
    if (!session || session.workspaceId !== workspaceId) return null;
    return this.resolveWorkspaceContextPath({ workspaceId, sessionId });
  }

  private localWorkspacePath(workspaceId: string): string | null {
    const workspace = this.workspaceService
      .getWorkspaces()
      .find((entry) => entry.id === workspaceId);
    return workspace?.isRemote === false && workspace.path != null
      ? workspace.path
      : null;
  }

  /**
   * The directory a session's agent runs in (its worktree, else its local
   * workspace), which its relative paths mean; null for an unknown or remote one.
   */
  /** The folder a chat works in, or null when it has none here. */
  workspaceOfSession(sessionId: string): string | null {
    return this.sessionDirectory(sessionId);
  }

  /** Whether `sessionId` made `file` as a new file (chat-made.ts). */
  async chatMade(sessionId: string, file: string): Promise<boolean> {
    const cwd = this.sessionDirectory(sessionId);
    const began = Date.parse(
      this.agentSessionManagerService.get(sessionId)?.createdAt ?? ""
    );
    if (cwd == null || Number.isNaN(began)) return false;
    const messages = await this.threadStore
      .readCurrent(sessionId)
      .catch(() => []);
    return chatMadeFile(messages, cwd, began, file);
  }

  private sessionDirectory(sessionId: string): string | null {
    const workspaceId =
      this.agentSessionManagerService.get(sessionId)?.workspaceId;
    return workspaceId == null
      ? null
      : this.resolveWorkspaceContextPath({ workspaceId, sessionId });
  }

  private resolveWorkspaceContextPath(
    context?: WorkspaceGitContext
  ): string | null {
    if (context == null) {
      const workspace = this.workspaceService.getActiveWorkspace();
      return workspace?.isRemote === false && workspace.path != null
        ? workspace.path
        : null;
    }
    return resolveSessionWorkspacePath(
      context,
      this.localWorkspacePath(context.workspaceId),
      (sessionId) => this.agentSessionManagerService.get(sessionId)
    );
  }

  async listWorktrees(workspaceId: string): Promise<ListWorktreesResult> {
    const workspacePath = this.localWorkspacePath(workspaceId);
    if (workspacePath == null) {
      return {
        success: false,
        worktrees: [],
        error: "Local workspace not found.",
      };
    }
    return this.gitService.listWorktrees(
      workspacePath,
      this.managedWorktreeRoot(workspaceId)
    );
  }

  async createWorktree(
    request: CreateWorktreeRequest
  ): Promise<CreateWorktreeResult> {
    const workspacePath = this.localWorkspacePath(request.workspaceId);
    if (workspacePath == null) {
      return { success: false, error: "Local workspace not found." };
    }
    return this.gitService.createWorktree(
      workspacePath,
      this.managedWorktreeRoot(request.workspaceId),
      request.baseRef,
      request.name
    );
  }

  async setSessionWorktree(
    request: SetSessionWorktreeRequest & {
      /** A materialize's id, recorded with the attach (spec 04 §26.4 g). */
      operationId?: string;
    }
  ): Promise<SetSessionWorktreeResult> {
    const session = this.agentSessionManagerService.get(request.sessionId);
    if (session == null || session.workspaceId !== request.workspaceId) {
      return { success: false, error: "Session not found in this workspace." };
    }
    const runtime = this.agentManagerService.getSessionState(
      request.workspaceId,
      request.sessionId
    );
    if (runtime.status === "running" || runtime.status === "starting") {
      return {
        success: false,
        error: "Stop the running session before switching worktrees.",
      };
    }

    if (request.worktreeId == null) {
      this.agentSessionManagerService.updateWorktree(
        request.workspaceId,
        request.sessionId,
        null
      );
      return {
        success: true,
        session: this.agentSessionManagerService.get(request.sessionId)!,
      };
    }

    const listed = await this.listWorktrees(request.workspaceId);
    const worktree = listed.worktrees.find(
      (entry) => entry.id === request.worktreeId
    );
    if (!listed.success || worktree == null) {
      return { success: false, error: listed.error ?? "Worktree not found." };
    }
    const attached = this.agentSessionManagerService.updateWorktree(
      request.workspaceId,
      request.sessionId,
      worktree.isCurrent
        ? null
        : {
            id: worktree.id,
            path: worktree.path,
            branch: worktree.branch,
          },
      request.operationId == null
        ? undefined
        : { operationId: request.operationId, worktree }
    );
    return attached
      ? {
          success: true,
          session: this.agentSessionManagerService.get(request.sessionId)!,
        }
      : { success: false, error: "Unable to attach worktree to session." };
  }

  /** Idempotent per `(sessionId, operationId)` when given one (§26.4 g). */
  materializeSessionWorktree(
    request: MaterializeSessionWorktreeRequest
  ): Promise<MaterializeSessionWorktreeResult> {
    return this.worktreeMaterializer.materialize(request);
  }

  private readonly worktreeMaterializer = new WorktreeMaterializer({
    session: (sessionId) => this.agentSessionManagerService.get(sessionId),
    recorded: (sessionId) =>
      this.agentSessionManagerService.worktreeOperation(sessionId),
    create: (request) => this.createWorktree(request),
    attach: (request) => this.setSessionWorktree(request),
    remove: async (workspaceId, worktreePath) => {
      const workspacePath = this.localWorkspacePath(workspaceId);
      if (workspacePath == null) return;
      await this.gitService.removeManagedWorktree(
        workspacePath,
        this.managedWorktreeRoot(workspaceId),
        worktreePath
      );
    },
  });

  async getGitCurrentBranch(
    context?: WorkspaceGitContext
  ): Promise<GetGitCurrentBranchResult> {
    const workspacePath = this.resolveWorkspaceContextPath(context);
    if (workspacePath == null) {
      return {
        success: false,
        currentBranch: null,
        error: "No local workspace selected.",
      };
    }

    return this.gitService.getCurrentBranch(workspacePath);
  }

  /** The checkout a git context names on this machine; null when none. */
  gitContextPath(context?: WorkspaceGitContext): string | null {
    return this.resolveWorkspaceContextPath(context);
  }

  async getPrInfo(context?: WorkspaceGitContext): Promise<PrInfo | null> {
    const workspacePath = this.resolveWorkspaceContextPath(context);
    return workspacePath == null
      ? null
      : this.gitService.getPrInfo(workspacePath);
  }

  async switchGitBranch(
    branchName: string,
    context?: WorkspaceGitContext
  ): Promise<SwitchGitBranchResult> {
    const workspacePath = this.resolveWorkspaceContextPath(context);
    if (workspacePath == null) {
      return {
        success: false,
        currentBranch: null,
        error: "No local workspace selected.",
      };
    }

    const result = await this.gitService.switchBranch(
      workspacePath,
      branchName
    );
    if (!result.success) {
      return result;
    }

    await this.workspaceRuntimeService.refreshAndEmit();
    return result;
  }

  async createGitBranch(
    branchName: string,
    context?: WorkspaceGitContext
  ): Promise<CreateGitBranchResult> {
    const workspacePath = this.resolveWorkspaceContextPath(context);
    if (workspacePath == null) {
      return {
        success: false,
        currentBranch: null,
        error: "No local workspace selected.",
      };
    }

    const result = await this.gitService.createBranch(
      workspacePath,
      branchName
    );
    if (!result.success) {
      return result;
    }

    await this.workspaceRuntimeService.refreshAndEmit();
    return result;
  }

  /** Local-command servers a hosted computer won't run carry why, for the list to say. */
  async listMcpServers(
    request: ListMcpServersRequest
  ): Promise<McpServerInfo[]> {
    const servers = this.mcpAdminService.listMcpServers(request);
    if (!servers.some((server) => isLocalCommandServer(server.config)))
      return servers;
    const refusal = await hostedLocalToolsRefusal(this.platform);
    return refusal == null
      ? servers
      : servers.map((server) =>
          isLocalCommandServer(server.config)
            ? { ...server, inactive: refusal }
            : server
        );
  }

  /** A server the user adds: never under one of the app's own names. */
  addMcpServer(request: AddMcpServerRequest): {
    success: boolean;
    error?: string;
  } {
    if (RESERVED_USER_SERVER_NAMES.includes(request.name))
      return {
        success: false,
        error: "That name is reserved for the app's own servers.",
      };
    return this.mcpAdminService.addMcpServer(request);
  }

  ensureMcpServer(request: AddMcpServerRequest): {
    success: boolean;
    error?: string;
  } {
    return this.mcpAdminService.ensureMcpServer(request);
  }

  updateMcpServer(request: UpdateMcpServerRequest): {
    success: boolean;
    error?: string;
  } {
    return this.mcpAdminService.updateMcpServer(request);
  }

  removeMcpServer(request: RemoveMcpServerRequest): {
    success: boolean;
    error?: string;
  } {
    return this.mcpAdminService.removeMcpServer(request);
  }

  setMcpServerDisabled(request: SetMcpServerDisabledRequest): {
    success: boolean;
    error?: string;
  } {
    return this.mcpAdminService.setMcpServerDisabled(request);
  }

  async importMcpServers(
    request: ImportMcpServersRequest
  ): Promise<ImportMcpServersResult> {
    assertHostCapability(this.platform, "mcp.import", request);
    return this.mcpAdminService.importMcpServers(request);
  }

  refreshMcpServersForSession(
    request: RefreshMcpServersRequest
  ): Promise<McpRuntimeRequestResult> {
    return this.mcpAdminService.refreshMcpServersForSession(request);
  }

  notifyMcpSignedIn(mode: McpMode): Promise<void> {
    return this.mcpAdminService.notifyMcpSignedIn(mode);
  }

  restartMcpServerForSession(
    request: RestartMcpServerRequest
  ): McpRuntimeRequestResult {
    return this.mcpAdminService.restartMcpServerForSession(request);
  }

  /** Cached; does not block on I/O. */
  getMcpRuntimeServersForSession(
    request: GetMcpRuntimeServersRequest
  ): AgentMcpServer[] {
    return this.agentManagerService.getMcpServers(
      request.workspaceId,
      request.sessionId
    );
  }

  getMcpServerLogsForSession(
    request: GetMcpServerLogsRequest
  ): AgentMcpLogEntry[] {
    return this.agentManagerService.getMcpServerLogs(
      request.workspaceId,
      request.sessionId,
      request.serverId
    );
  }

  getDeviceStatus(): DeviceStatus {
    assertHostCapability(this.platform, "devices");
    const toolchain = this.deviceService.getToolchain();
    return {
      available: toolchain.ios || toolchain.android,
      ios: toolchain.ios,
      android: toolchain.android,
      maestro: this.deviceService.getMaestroPath() != null,
      iosNativeInput: this.deviceService.hasNativeIosInput(),
      enabled: !this.mcpConfigService.isBuiltinDevicesDisabled(),
      approval:
        this.mcpConfigService.readState().builtinDevicesApproval ?? "ask",
    };
  }

  async listLocalDevices(): Promise<LocalDeviceInfo[]> {
    assertHostCapability(this.platform, "devices");
    try {
      return await this.deviceService.listDevices();
    } catch (err) {
      console.error("[device] listDevices failed:", err);
      return [];
    }
  }

  async captureDeviceScreenshot(
    request: CaptureDeviceScreenshotRequest
  ): Promise<CaptureDeviceScreenshotResult> {
    assertHostCapability(this.platform, "devices");
    try {
      const buffer = await this.deviceService.screenshotBuffer(
        request.platform,
        request.deviceId
      );
      return { dataUrl: `data:image/png;base64,${buffer.toString("base64")}` };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  async bootLocalDevice(
    request: BootLocalDeviceRequest
  ): Promise<BootLocalDeviceResult> {
    assertHostCapability(this.platform, "devices");
    try {
      const device = await this.deviceService.boot(
        request.platform,
        request.deviceId,
        {
          focus: request.focus,
        }
      );
      return { success: true, device };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /** The user may have just installed Xcode or Android Studio. */
  refreshDeviceStatus(): DeviceStatus {
    assertHostCapability(this.platform, "devices");
    this.deviceService.refreshToolchain();
    const status = this.getDeviceStatus();
    this.emitEvent({
      type: "device-status-updated",
      status,
      emittedAt: new Date().toISOString(),
    });
    return status;
  }

  async createLocalDevice(
    request: CreateLocalDeviceRequest
  ): Promise<CreateLocalDeviceResult> {
    assertHostCapability(this.platform, "devices");
    try {
      const device = await this.deviceService.createDevice(request.platform);
      return { success: true, device };
    } catch (err) {
      // Written as setup instructions; passed through verbatim.
      const error = err instanceof Error ? err.message : String(err);
      console.warn(
        `[device] create ${request.platform} device failed: ${error}`
      );
      return { success: false, error };
    }
  }

  /**
   * The browser and device groups answer from their MCP servers' own enable
   * flags, not stored preferences: two sources of truth for one switch is how
   * a panel shows "on" for something that is off.
   */
  getToolsetStates(): Record<string, boolean> {
    const preferences = readToolsetPreferences();
    const tier = abacusPlanTier(cachedAbacusAccount());
    const paid = tier === "basic" || tier === "paid";
    const states: Record<string, boolean> = {};

    for (const toolset of TOOLSETS) {
      states[toolset.id] = toolset.alwaysOn
        ? true
        : toolset.delivery === "mcp-browser"
          ? this.builtinMcpLifecycle.isBrowserEnabled()
          : toolset.delivery === "mcp-device"
            ? !this.mcpConfigService.isBuiltinDevicesDisabled()
            : isToolsetEnabled(toolset.id, preferences, paid);
    }

    return states;
  }

  /**
   * Built-in groups take effect at the next spawn (pi is handed its tool list
   * at session creation); MCP-backed groups immediately.
   */
  async setToolsetEnabled(
    toolsetId: string,
    enabled: boolean
  ): Promise<Record<string, boolean>> {
    const toolset = TOOLSETS_BY_ID.get(toolsetId);

    // Planned groups have nothing behind them to turn on.
    if (toolset == null || toolset.status !== "ready")
      return this.getToolsetStates();

    // An always-on group has no switch to honor.
    if (toolset.alwaysOn) return this.getToolsetStates();

    setToolsetEnabled(toolsetId, enabled);

    if (toolset.delivery === "mcp-browser") {
      await this.setMcpBrowserEnabled(enabled);
    } else if (toolset.delivery === "mcp-device") {
      this.setDevicesEnabled(enabled);
    }

    return this.getToolsetStates();
  }

  setDevicesEnabled(enabled: boolean): DeviceStatus {
    assertHostCapability(this.platform, "devices");
    const state = this.mcpConfigService.readState();
    state.builtinDevicesDisabled = !enabled;
    this.mcpConfigService.writeState(state);
    if (!enabled) {
      // The builtin entry leaves the runtime MCP config at the next spawn.
      this.mcpDeviceServer.stop();
      this.builtinToolPermissions.flushPending("deny", "device");
    }
    const status = this.getDeviceStatus();
    this.emitEvent({
      type: "device-status-updated",
      status,
      emittedAt: new Date().toISOString(),
    });
    return status;
  }

  setDevicesApproval(approval: BrowserApproval): DeviceStatus {
    assertHostCapability(this.platform, "devices");
    const state = this.mcpConfigService.readState();
    state.builtinDevicesApproval = approval;
    this.mcpConfigService.writeState(state);
    if (approval === "always")
      this.builtinToolPermissions.flushPending("allow", "device");
    const status = this.getDeviceStatus();
    this.emitEvent({
      type: "device-status-updated",
      status,
      emittedAt: new Date().toISOString(),
    });
    return status;
  }

  getDeviceProjectInfo(): DeviceProjectInfo {
    assertHostCapability(this.platform, "devices");
    const workspace = this.workspaceService.getActiveWorkspace();
    if (workspace?.path == null || workspace.isRemote === true) {
      return { ios: false, android: false, framework: null };
    }
    try {
      return this.deviceService.detectProjectPlatforms(workspace.path);
    } catch {
      return { ios: false, android: false, framework: null };
    }
  }

  /** From the mirror panel: no permission prompt, the user is the approver. */
  async interactLocalDevice(
    request: InteractLocalDeviceRequest
  ): Promise<InteractLocalDeviceResult> {
    assertHostCapability(this.platform, "devices");
    try {
      const message = await this.deviceService.interact(request.platform, {
        action: request.action,
        x: request.x,
        y: request.y,
        text: request.text,
        key: request.key,
        direction: request.direction,
        amount: request.amount,
        deviceId: request.deviceId,
      });
      return { success: true, message };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  buildAndRunLocalDevice(
    request: BuildAndRunLocalDeviceRequest
  ): Promise<BuildAndRunLocalDeviceResult> {
    assertHostCapability(this.platform, "devices");
    return this.deviceMirrorService.buildAndRunLocalDevice(request);
  }

  startDeviceStream(
    request: StartDeviceStreamRequest,
    sender: Electron.WebContents,
    opts?: { keepStreamId?: number | null; isRestart?: boolean }
  ): Promise<StartDeviceStreamResult> {
    assertHostCapability(this.platform, "devices");
    return this.deviceMirrorService.startDeviceStream(request, sender, opts);
  }

  stopDeviceStream(streamId?: number): void {
    assertHostCapability(this.platform, "devices");
    this.deviceMirrorService.stopDeviceStream(streamId);
  }

  getSimulatorWindowSource(
    request: GetSimulatorWindowSourceRequest
  ): Promise<GetSimulatorWindowSourceResult> {
    return getSimulatorWindowSource(request);
  }

  openScreenRecordingSettings(): Promise<void> {
    assertHostCapability(this.platform, "system.openPrivacyPane");
    return openScreenRecordingSettings();
  }

  openAccessibilitySettings(): Promise<void> {
    assertHostCapability(this.platform, "system.openPrivacyPane");
    return openAccessibilitySettings();
  }

  streamDeviceTouch(request: StreamDeviceTouchRequest): void {
    assertHostCapability(this.platform, "devices");
    this.deviceMirrorService.streamDeviceTouch(request);
  }

  streamDeviceKey(request: StreamDeviceKeyRequest): void {
    assertHostCapability(this.platform, "devices");
    this.deviceMirrorService.streamDeviceKey(request);
  }

  async installMaestro(): Promise<InstallMaestroResult> {
    assertHostCapability(this.platform, "devices");
    const result = await this.deviceService.installMaestro();
    const status = this.getDeviceStatus();
    this.emitEvent({
      type: "device-status-updated",
      status,
      emittedAt: new Date().toISOString(),
    });
    return { ...result, status };
  }

  getMcpBrowserStatus(): McpBrowserStatus {
    return this.builtinMcpLifecycle.getBrowserStatus();
  }

  setMcpBrowserEnabled(enabled: boolean): Promise<McpBrowserStatus> {
    return this.builtinMcpLifecycle.setBrowserEnabled(enabled);
  }

  setBrowserApproval(approval: BrowserApproval): Promise<McpBrowserStatus> {
    return this.builtinMcpLifecycle.setBrowserApproval(approval);
  }

  setBrowserEngine(engine: BrowserEngine): Promise<McpBrowserStatus> {
    return this.builtinMcpLifecycle.setBrowserEngine(engine);
  }

  connectChromeBrowser(): Promise<McpBrowserStatus> {
    return this.builtinMcpLifecycle.connectChrome();
  }

  disconnectChromeBrowser(): Promise<McpBrowserStatus> {
    return this.builtinMcpLifecycle.disconnectChrome();
  }

  setChromeExtensionToken(token: string): Promise<McpBrowserStatus> {
    return this.builtinMcpLifecycle.setChromeExtensionToken(token);
  }

  async clearBrowserData(
    _request?: ClearBrowserDataRequest
  ): Promise<ClearBrowserDataResult> {
    assertHostCapability(this.platform, "browser.clearData");
    try {
      // The browser's own views; profile-import partitions belong to the
      // browser-profiles flow. Its sign-ins go, so Connected sites is emptied too.
      if (this.browserRuntime == null)
        return { success: false, error: "The browser is not running." };
      await this.browserRuntime.clearData();
      this.connectedSites.clear();
      return { success: true };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  respondBrowserPermission(
    request: RespondBrowserPermissionRequest
  ): Promise<void> {
    return this.builtinToolPermissions.respond(request);
  }

  private requestBrowserToolPermission(
    tool: string,
    summary: string,
    sessionId?: string
  ): Promise<"allow" | "deny"> {
    if (!this.builtinMcpLifecycle.isBrowserEnabled())
      return Promise.resolve("deny");
    return this.builtinToolPermissions.request(
      "browser",
      tool,
      summary,
      sessionId
    );
  }

  /** One conversation's pending asks, or every conversation's with no key. */
  listConnectorRequests(conversationKey?: ConversationKey): ConnectorRequest[] {
    return this.connectorGate.listPending(conversationKey);
  }

  /** One conversation's pending asks, or every conversation's with no key. */
  listBrowserPermissionRequests(
    conversationKey?: ConversationKey
  ): BrowserPermissionRequest[] {
    return this.builtinToolPermissions.listPending(conversationKey);
  }

  respondConnector(request: RespondConnectorRequest): void {
    this.connectorGate.respond(request);
  }

  startCronScheduler(): void {
    // Every agent hears of a change at once; a routine held for the network
    // runs when it is back.
    // Sleep goes out at once, ahead of the probe: a run's time budget read
    // on wake must already know the night was not work.
    this.connectivity.onSleep(({ from, to }) =>
      this.agentManagerService.broadcastCommand({ type: "power", from, to })
    );
    this.connectivity.onChange(({ state, resumed }) => {
      this.agentManagerService.broadcastCommand({
        type: "connectivity",
        state,
        ...(resumed ? { resumed: true } : {}),
      });
      if (state === "online") void this.cronScheduler.release();
      if (resumed) this.routinesAfterWake();
      // Chat apps paused for the internet try again; the pane re-reads.
      if (state === "online") this.messagingGatewayService.internetBack();
      else
        this.emitEvent({
          type: "messaging-updated",
          emittedAt: new Date().toISOString(),
        });
    });
    this.cronScheduler.everyMinute(() => {
      // Ticking means awake: a resume the OS never sent must not freeze
      // awake-time waits and the reaper.
      if (this.connectivity.missedResume()) this.connectivity.resumed();
      this.clearSignedOutStops();
      this.reapStuckRoutineRuns();
      this.noteRoutineDue();
      this.watchForUnfiredRoutines();
    });
    // Report deliveries a closed app left unmade are made now.
    void this.replayRunReports();
    this.awakeSince = Date.now();
    this.cronScheduler.start();
    this.connectorGate.restore();
    void this.pruneKeptConnectorCards();
    void this.webhookService.start().catch((err: unknown) => {
      console.error("[webhooks] failed to start listener:", err);
    });
    // The relay gives the same hooks a public URL.
    this.webhookRelay.start();
  }

  stopCronScheduler(): void {
    this.cronScheduler.stop();
    this.connectivity.stop();
    this.webhookService.stop();
    this.webhookRelay.stop();
    this.githubWatch.stop();
  }

  /** What each running routine session has said so far, for its run file. */
  private readonly routineRunText = new Map<string, string[]>();
  /** Since when the app has been up and awake: the watchdog counts no earlier miss. */
  private awakeSince = Date.now();

  /**
   * The watchdog: a routine due twice over, with the app online, that never
   * fired is reported to the board as missed, whatever held it.
   */
  private watchForUnfiredRoutines(now = new Date()): void {
    if (!net.isOnline()) return;
    for (const { job, count } of overdueJobs(now, new Date(this.awakeSince))) {
      const key = `routine:${job.id}` as const;
      if (this.statusBoard.get(key)?.reason === "unfired") continue;
      this.statusBoard.report(key, "missed", "unfired", {
        ...this.routineDetail(job),
        count,
        at: now.getTime(),
      });
    }
  }
  /** Each running routine session's latest message: its final answer, delivered. */
  private readonly routineRunLast = new Map<
    string,
    { id: string; text: string }
  >();
  private readonly webReads = new Map<string, number>();
  /** Hosted sessions lack a local job. Keep the stable server routine id when supplied. */
  private readonly hostedRunSessions = new Map<string, string | null>();
  /** Per source chat: hand-offs still being set up, each holding a working slot. */
  private readonly handOffsReserved = new Map<string, number>();
  /** Per source chat: how many hand-offs its open turn has started. */
  private readonly handOffTurns = new Map<
    string,
    { turnId: string; count: number }
  >();
  /** Time routine runs spent waiting for the network; the reaper allows it. */
  private readonly routineNetworkWaits = new NetworkWaitClock();

  /** Starts that deletion must let finish before collecting run sessions. */
  private readonly routineRunStarts = new Map<
    string,
    Set<Promise<RoutineRunStart>>
  >();

  /** What a routine run says as it goes, and whether it is waiting out the network. */
  private noteRoutineEvent(sessionId: string, payload: DesktopEvent): void {
    if (payload.type !== "event") return;
    if (!this.agentSessionManagerService.isRoutineSession(sessionId)) return;
    const event = payload.event;
    // Any word from a run in flight at wake is the progress it owed.
    this.frozenRunWatches.get(sessionId)?.();
    this.frozenRunWatches.delete(sessionId);
    this.routineNetworkWaits.note(
      sessionId,
      event.type === "retry" && event.waitingForConnection === true,
      Date.now()
    );
    if (event.type !== "text_delta") return;
    const text = this.routineRunText.get(sessionId) ?? [];
    text.push(event.content);
    this.routineRunText.set(sessionId, text);
    const id = event.messageId ?? "message";
    const last = this.routineRunLast.get(sessionId);
    this.routineRunLast.set(sessionId, {
      id,
      text: (last?.id === id ? last.text : "") + event.content,
    });
  }

  /** A routine run's turn closed (TurnLedger): the run is filed with how it ended. */
  private settleRoutineRun(record: TurnRecord): void {
    const { sessionId } = record;
    if (!this.agentSessionManagerService.isRoutineSession(sessionId)) return;
    const outcome = runOutcomeOf(record);
    this.routineNetworkWaits.forget(sessionId);
    // A run the app closed under was restored as interrupted; it is filed here.
    if (
      !this.agentSessionManagerService.setRunOutcome(sessionId, outcome) &&
      outcome !== "interrupted"
    )
      return;
    const session = this.agentSessionManagerService.get(sessionId);
    // A restart loses what was streamed; the run's thread kept it.
    const text =
      this.routineRunText.get(sessionId)?.join("") ??
      (outcome === "interrupted" ? this.threadReply(sessionId) : null);
    if (session?.routineId == null || text == null) return;
    const finishedJob = getJob(session.routineId);
    if (finishedJob == null) return;
    const creditsOut =
      outcome === "failed" &&
      record.error != null &&
      ranOutOfAbacusCredits(record.error);
    const runFile = recordRoutineRun(this.routineHome(finishedJob), {
      sessionId,
      startedAt: session.createdAt,
      endedAt: new Date(record.endedAt).toISOString(),
      outcome,
      reply: withoutRoutineDone(text).trim(),
      ...(creditsOut ? { stopped: "out of Abacus.AI credits" } : {}),
    });
    // Not the routine's doing: a scheduled fire is made up once, never paused for.
    if (outcome === "interrupted") {
      const attempt = attemptOfSession(session.routineId, sessionId);
      if (
        attempt != null &&
        holdInterrupted(session.routineId, attempt.id, record.startedAt)
      )
        this.emitEvent({
          type: "cronjobs-updated",
          emittedAt: new Date().toISOString(),
        });
      return;
    }
    if (outcome === "completed") {
      // Something to look at while the user is away; a run that found
      // nothing new is not.
      if (!isQuietReply(text))
        this.workWaiting.routineRan(session.routineId, sessionId);
      if (this.deliversRoutineReports())
        void this.deliverRunReport(
          finishedJob,
          sessionId,
          session.createdAt,
          this.routineRunLast.get(sessionId)?.text ?? text,
          runFile
        ).catch((error: unknown) => {
          console.error(
            `[routines] delivering ${finishedJob.id}'s report failed:`,
            error
          );
        });
      // What it waited for happened: retired here, never left to a later run.
      if (runEndsRoutine(finishedJob, { outcome, reply: text }))
        this.pauseRoutine(session.routineId, ROUTINE_PAUSE_NOTES.done);
      else this.pauseIfQuietRepeatedly(session.routineId);
      return;
    }
    // Offline is not the routine's failure, and a Stop is the user's: no
    // pause, no streak.
    if (outcome !== "failed" || record.kind === "stopped") return;
    // Not the routine's failure: its next fires skip until the credits are back.
    if (creditsOut) this.holdRoutinesForCredits(session.routineId);
    else this.pauseIfFailingRepeatedly(session.routineId);
  }

  /** The app delivers routine reports here; the hosted computer's are the server's. */
  private deliversRoutineReports(): boolean {
    return this.platform !== "web-host";
  }

  /** The chat apps a routine's reports go to: set up ones whose home bot made it. */
  private reportLanesOf(job: CronJob): SelfLanePlatform[] {
    if (job.botId == null) return [];
    const running = this.messagingGatewayService.runningPlatforms();
    return (
      Object.entries(SELF_LANE_FOR_APP) as Array<
        [HomeChannel, SelfLanePlatform]
      >
    )
      .filter(
        ([app, lane]) =>
          running.includes(lane) && this.botService.homeBotId(app) === job.botId
      )
      .map(([, lane]) => lane);
  }

  /** The chat a routine's reports go to: its bot's, else the one it came from. */
  private async reportChatOf(job: CronJob): Promise<string | null> {
    if (job.botId != null && getBot(job.botId) != null) {
      try {
        return (await this.botService.openChat(job.botId)).sessionId;
      } catch (error) {
        console.error(`[routines] ${job.botId}'s chat would not open:`, error);
        return null;
      }
    }
    const origin = job.originSessionId ?? null;
    return origin != null && this.agentSessionManagerService.get(origin) != null
      ? origin
      : null;
  }

  /**
   * A completed run's final answer, delivered by the app: once per fire,
   * never a NO_REPLY run's, and with no model call of its own. Recorded
   * before it is made.
   */
  private async deliverRunReport(
    job: CronJob,
    runSessionId: string,
    startedAt: string,
    reply: string,
    runFile: string
  ): Promise<void> {
    const report: RunReport = {
      fire: this.routineFires.get(runSessionId) ?? `${job.id}@${runSessionId}`,
      routineId: job.id,
      routineName: job.name,
      runSessionId,
      startedAt,
      text: withoutRoutineDone(reply).trim(),
      runFile: modelPath(runFile),
    };
    // Nothing to say: nothing is recorded and no chat is opened for it.
    if (this.reportTargets(job, report, null) == null) return;
    this.routineReports.begin(report);
    await this.makeRunReport(report);
  }

  private reportTargets(job: CronJob, report: RunReport, chat: string | null) {
    return runReportTargets({
      outcome: "completed",
      reply: report.text,
      chat,
      lanes: this.reportLanesOf(job),
      sent: this.routineSends.recipients(report.fire),
      isOwnChat: (platform, to) =>
        this.messagingGatewayService.isOwnChat(platform, to),
    });
  }

  /** Make a recorded delivery; again after a restart, it repeats nothing. */
  private async makeRunReport(report: RunReport): Promise<void> {
    const job = getJob(report.routineId);
    if (job == null) {
      this.routineReports.finish(report.fire);
      return;
    }
    const targets = this.reportTargets(
      job,
      report,
      await this.reportChatOf(job)
    );
    if (targets?.chat != null) {
      this.agentSessionManagerService.setRunReport(report.runSessionId, {
        to: targets.chat,
        at: new Date().toISOString(),
        text: report.text,
      });
      this.routineSends.record(
        report.fire,
        REPORT_CHAT_PLATFORM,
        targets.chat,
        report.runSessionId,
        report.text
      );
      // Where each chat app's copy arrived is read when the note is shown.
      this.routineReports.addNote(targets.chat, report, {
        delivered: true,
        lanes: targets.lanes,
      });
    }
    const lanes = targets?.lanes ?? [];
    if (lanes.length > 0) {
      const text = chatAppReportText(
        report.text,
        (await this.channelWordsNow()).t("outcome.channel.routineFullRun", {
          name: job.name,
        })
      );
      const now = Date.now();
      const notBefore =
        quietEndsAt(this.prefs?.()?.get().sounds.quietHours, new Date(now)) ??
        undefined;
      for (const lane of lanes) {
        // The gateway's one own-chat send: sent now, or held in its outbox.
        const status = await this.messagingGatewayService.sendToOwnChat(lane, {
          id: reportOutboxId(report.fire, lane),
          text,
          ...(notBefore != null ? { notBefore } : {}),
          expiresAt: now + REPORT_OUTBOX_KEPT_MS,
          replaces: `routine-report:${report.routineId}:${lane}`,
        });
        // Sent or still owed: the fire has its delivery on this app.
        if (status !== "dropped")
          this.routineSends.record(
            report.fire,
            lane,
            "me",
            report.runSessionId,
            report.text
          );
      }
    }
    this.routineReports.finish(report.fire);
  }

  /** Deliveries the app closed under, made at launch. */
  private async replayRunReports(): Promise<void> {
    if (!this.deliversRoutineReports()) return;
    for (const report of this.routineReports.unfinished())
      await this.makeRunReport(report).catch((error: unknown) => {
        console.error(
          `[routines] replaying ${report.routineId}'s report failed:`,
          error
        );
      });
  }

  /** The chat apps' words, in the user's language now. */
  private channelWordsNow() {
    return channelWords(
      channelLocale(readUserLanguage()?.name ?? null, this.appLanguage())
    );
  }

  /**
   * The chat a routine made by the agent in `sessionId` reports to: a chat the
   * user is in, never a run, the routine editor or a bot's (a bot's routine
   * reports to the bot's own chat).
   */
  private routineOrigin(sessionId: string | undefined): string | null {
    if (sessionId == null || !this.deliversRoutineReports()) return null;
    const session = this.agentSessionManagerService.get(sessionId);
    if (
      session == null ||
      session.routineId != null ||
      session.editorFor != null ||
      session.owner != null ||
      this.isUnattendedSession(sessionId)
    )
      return null;
    return sessionId;
  }

  /** Where a run's report goes, as the run is told: "in ... and on WhatsApp". */
  private reportDestination(job: CronJob): string {
    const chat =
      job.botId != null && getBot(job.botId) != null
        ? "in your chat with the user in the app"
        : job.originSessionId != null &&
            this.agentSessionManagerService.get(job.originSessionId) != null
          ? "in the chat this routine was set up from"
          : "on the routine's page in the app, where the user can reply to it";
    const lanes = this.reportLanesOf(job).map(
      (lane) => REPORT_LANE_NAMES[lane]
    );
    return lanes.length === 0 ? chat : `${chat} and on ${lanes.join(" and ")}`;
  }

  /** The app sends this run's answer to the user's own chat on `platform`'s lane. */
  private routineDeliversToSelf(sessionId: string, platform: string): boolean {
    if (!this.deliversRoutineReports()) return false;
    const routineId = this.agentSessionManagerService.get(sessionId)?.routineId;
    const job = routineId == null ? null : getJob(routineId);
    if (job == null || !isMessagingPlatformId(platform)) return false;
    const lane = selfLaneOf(platform);
    return lane != null && this.reportLanesOf(job).includes(lane);
  }

  /**
   * What a cut-off run did outward: its chat sends (the send ledger) and the
   * connector actions its thread records, which run past that guard.
   */
  private outwardSoFar(
    fireKey: string,
    sessionId: string | null
  ): { done: string[]; unsure: string[] } {
    const connector = connectorActionsOf(
      sessionId == null
        ? []
        : (this.threadStore.readCurrentFile(sessionId)?.messages ?? [])
    );
    return {
      done: [
        ...this.routineSends
          .recipients(fireKey)
          .map((sent) => `${sent.platform} message to ${sent.to}`),
        ...connector.done,
      ],
      unsure: connector.unsure,
    };
  }

  /** The last assistant message's text, as a run's final answer. */
  private lastAssistantText(sessionId: string): string {
    const last = (this.threadStore.readCurrentFile(sessionId)?.messages ?? [])
      .filter((message) => message.role === "assistant")
      .at(-1);
    return (last?.parts ?? [])
      .flatMap((part) => (part.type === "text" ? [part.content] : []))
      .join("")
      .trim();
  }

  /** How long a work report waits for the bot's chat to catch up. */
  private readonly closingWaitMs: number = 2000;

  /**
   * What a session's latest turn wrote after its last tool call, as its
   * thread kept it (several messages joined); null when there is none.
   */
  private closingText(sessionId: string): string | null {
    const messages =
      this.threadStore.readCurrentFile(sessionId)?.messages ?? [];
    const turnStart = messages.findLastIndex(
      (message) => message.role === "user"
    );
    const parts = messages
      .slice(turnStart + 1)
      .filter((message) => message.role === "assistant")
      .flatMap((message) => message.parts);
    // A tool it ran after its last words (suggesting next tasks, say) does
    // not cut those words off: the report runs from the last tool before them.
    const lastText = parts.findLastIndex(
      (part) => part.type === "text" && part.content.trim().length > 0
    );
    const lastTool = parts
      .slice(0, Math.max(lastText, 0))
      .findLastIndex((part) => part.type.startsWith("tool"));
    const text = parts
      .slice(lastTool + 1, lastText + 1)
      .flatMap((part) => (part.type === "text" ? [part.content.trim()] : []))
      .filter((content) => content.length > 0)
      .join("\n\n");
    return text.length > 0 ? text : null;
  }

  /** The text of a session's answers as its thread kept them. */
  private threadReply(sessionId: string): string {
    return (this.threadStore.readCurrentFile(sessionId)?.messages ?? [])
      .filter((message) => message.role === "assistant")
      .flatMap((message) =>
        message.parts.flatMap((part) =>
          part.type === "text" ? [part.content] : []
        )
      )
      .join("\n\n");
  }

  /**
   * One hosted routine run on this computer, from the server's routine lane:
   * a fresh session given the run's prompt and stopped at its deadline. With
   * full access (only the server says so) it has what a chat has, the vault
   * aside; any other is held to the unattended mode and the routine's
   * declared reach. Resolves with how it ended, its final answer's text and,
   * at full access, what it did outward; never retried.
   */
  async runUnattended(request: HostedRunRequest): Promise<{
    outcome: "completed" | "failed" | "timeout" | "not-started";
    text: string;
    /** It failed for want of credits. */
    creditsOut?: boolean;
    /** A full-access run's outward actions, shown with its answer. */
    actions?: string[];
  }> {
    // Told to the server as out of credits, which pauses it and says so.
    if (await this.routineAtCreditWall())
      return { outcome: "failed", text: "", creditsOut: true };
    const target = await this.ensureRoutineWorkspace(HOSTED_RUNS_FOLDER);
    if (target == null) return { outcome: "not-started", text: "" };
    const session = this.agentSessionManagerService.create(target);
    this.hostedRunSessions.set(session.id, request.routineId ?? null);
    const full = request.access === "full";
    // Held before it can start; a session that cannot be held never runs.
    if (
      !full &&
      !this.agentSessionManagerService.holdUnattended(
        session.id,
        policyFor(
          { sources: request.sources, reads: request.reads },
          {
            watchUrl: request.watchUrl,
            watchPrompt: request.prompt,
            privateInput: request.payload != null,
          }
        )
      )
    ) {
      this.agentSessionManagerService.remove(target, session.id);
      return { outcome: "not-started", text: "" };
    }
    return this.runSessionToEnd(target, session, {
      label: `Routine: ${request.name}`,
      message: buildHostedRunPrompt(request),
      userText: { routineFire: true },
      full,
      deadlineMs: request.deadlineSecs * 1000,
    });
  }

  /**
   * A new session given one message and stopped at the end of its turn or
   * at its deadline (awake time): how it ended and its final answer's text;
   * at full access, what it did outward. The hosted runs and a GitHub fix
   * asked for from the phone go through here.
   */
  private async runSessionToEnd(
    target: string,
    session: ReturnType<AgentSessionManagerService["create"]>,
    run: {
      label: string;
      message: string;
      userText?: UserTextTags;
      full: boolean;
      deadlineMs: number;
    }
  ): Promise<{
    outcome: "completed" | "failed" | "timeout" | "not-started";
    text: string;
    creditsOut?: boolean;
    actions?: string[];
  }> {
    const full = run.full;
    this.emitEvent({
      type: "local-cli-session-created",
      workspaceId: target,
      sessionId: session.id,
      session,
      emittedAt: new Date().toISOString(),
    });
    this.updateAgentSessionLabel(target, session.id, run.label);

    // The final answer is the last assistant message's text.
    const texts = new Map<string, string>();
    let lastMessage: string | null = null;
    // Only what follows the run's own message counts: startup reports its
    // own statuses, an idle among them.
    let sent = false;
    let settle!: (result: {
      outcome: "completed" | "failed";
      creditsOut?: boolean;
    }) => void;
    const settled = new Promise<{
      outcome: "completed" | "failed";
      creditsOut?: boolean;
    }>((resolve) => {
      settle = resolve;
    });
    const actions: string[] = [];
    const stopListening = this.onAgentEvent((sessionId, payload) => {
      if (sessionId !== session.id || payload.type !== "event" || !sent) return;
      const event = payload.event;
      if (event.type === "tool_execution_complete") {
        const action = outwardActionOf(event.tool.name, event.tool.input);
        if (action != null) actions.push(action);
      }
      if (event.type !== "text_delta") return;
      const id = event.messageId ?? "message";
      lastMessage = id;
      texts.set(id, (texts.get(id) ?? "") + event.content);
    });
    // The run's turn closes once (TurnLedger), with how it ended.
    const stopWaiting = this.turnLedger.onClose((record) => {
      if (record.sessionId !== session.id) return;
      settle(
        record.kind === "reply"
          ? { outcome: "completed" }
          : {
              outcome: "failed",
              creditsOut:
                record.error != null && ranOutOfAbacusCredits(record.error),
            }
      );
    });
    const stop = async (): Promise<void> => {
      stopListening();
      stopWaiting();
      await this.agentManagerService
        .stopSessionAndWait(target, session.id)
        .catch(() => undefined);
    };

    const started = await this.startAgentSession({
      workspaceId: target,
      sessionId: session.id,
      ...(full ? { mode: AgentMode.Yolo } : {}),
      // Startup comes out of the run's own time.
      startupTimeoutMs: Math.min(UNATTENDED_STARTUP_TIMEOUT_MS, run.deadlineMs),
    });
    if (!started.success) {
      await stop();
      return { outcome: "not-started", text: "" };
    }
    sent = true;
    this.sendAgentMessage({
      workspaceId: target,
      sessionId: session.id,
      message: run.message,
      ...(run.userText != null ? { userText: run.userText } : {}),
    });

    // Counted in awake time (the power clock): a sleep does not use it up.
    let cancelDeadline: (() => void) | undefined;
    const deadline = new Promise<"timeout">((resolve) => {
      cancelDeadline = this.connectivity.awakeTimeout(run.deadlineMs, () =>
        resolve("timeout")
      );
    });
    try {
      const ended = await Promise.race([settled, deadline]);
      const text = lastMessage != null ? (texts.get(lastMessage) ?? "") : "";
      if (ended === "timeout") return { outcome: "timeout", text };
      return {
        outcome: ended.outcome,
        text,
        ...(ended.creditsOut === true ? { creditsOut: true } : {}),
        ...(full ? { actions: countedActions(actions) } : {}),
      };
    } finally {
      cancelDeadline?.();
      await stop();
    }
  }

  /**
   * The account a bot's check-in cannot start without, when the user has not
   * connected it; null otherwise. Only a definite "not connected" holds a
   * run: an account list that cannot be read lets it go.
   */
  private async routineMissingAccount(
    job: CronJob
  ): Promise<{ id: string; name: string } | null> {
    if (job.prompt !== CHECK_IN_PROMPT || job.botId == null) return null;
    const bot = getBot(job.botId);
    if (bot == null) return null;
    const { required, requiredId } = botAccounts(bot);
    if (required == null || requiredId == null) return null;
    const statuses = await this.connectorStatuses.list().catch(() => null);
    return statuses?.[requiredId]?.state === "available"
      ? { id: requiredId, name: required }
      : null;
  }

  /** The routine's site, checked now; null while this computer itself is offline. */
  private async checkRoutineSite(
    routineId: string,
    url: string
  ): Promise<SiteCheck | null> {
    const probe = await probeSite(url);
    if (
      probe.unreachable &&
      (await this.connectivity.ensureFresh()) !== "online"
    )
      return null;
    const { uptime, change } = nextUptime(
      getJob(routineId)?.uptime,
      probe,
      Date.now()
    );
    setUptime(routineId, uptime);
    return {
      url,
      change,
      down: uptime.down,
      detail: uptime.detail,
      since: uptime.since,
    };
  }

  /** A routine that keeps failing pauses itself rather than failing forever. */
  private pauseIfFailingRepeatedly(routineId: string): void {
    // Failures before the user last resumed it are the old streak.
    const resumedAt = getJob(routineId)?.resumedAt ?? 0;
    const runs = this.listRoutineRuns(routineId).filter(
      (run) => new Date(run.startedAt).getTime() > resumedAt
    );
    if (!shouldPauseAfter(runs)) return;
    this.pauseRoutine(routineId, ROUTINE_PAUSE_NOTES.failures);
  }

  /**
   * A routine whose runs keep finding nothing new pauses itself: each run
   * spends credits, and the user is better told once than polled for nothing.
   */
  private pauseIfQuietRepeatedly(routineId: string): void {
    const job = getJob(routineId);
    if (job == null || job.quietIsNormal === true) return;
    // Runs before the user last resumed it are the old streak.
    const resumedAt = job.resumedAt ?? 0;
    // Read past a few failed or offline runs, which the streak skips over.
    const runs = recentRoutineRuns(
      this.routineHome(job),
      ROUTINE_QUIET_RUNS_BEFORE_PAUSE * 2
    ).filter((run) => new Date(run.startedAt).getTime() > resumedAt);
    if (shouldPauseQuiet(runs, job.runs, resumedAt))
      this.pauseRoutine(routineId, ROUTINE_PAUSE_NOTES.quiet);
  }

  /**
   * Every chat app this routine sends through has lost its link, and those
   * are its only road: a routine that also mails or posts still has work to do.
   */
  private routineLinkDown(job: CronJob): boolean {
    // Its report always reaches its chat in the app, link or not.
    if (
      this.deliversRoutineReports() &&
      (job.botId != null ||
        (job.originSessionId != null &&
          this.agentSessionManagerService.get(job.originSessionId) != null))
    )
      return false;
    const used = job.chatPlatforms ?? [];
    const unlinked: string[] = this.messagingGatewayService.unlinkedPlatforms();
    return (
      used.length > 0 &&
      used.every((id) => unlinked.includes(id)) &&
      !this.routineActsElsewhere(job)
    );
  }

  /** A recent run reached someone through a connector: mail, a post, an invite. */
  private routineActsElsewhere(job: CronJob): boolean {
    return this.listRoutineRuns(job.id)
      .slice(0, ROUTINE_RUNS_FOR_REACH)
      .some(
        (run) =>
          connectorActionsOf(
            this.threadStore.readCurrentFile(run.sessionId)?.messages ?? []
          ).done.length > 0
      );
  }

  /** Marked at the first skipped fire, for the make-up run when the link is back. */
  private markRoutineLinkLost(job: CronJob): void {
    if (job.chatLinkLostAt == null) setChatLinkLost(job.id, Date.now());
  }

  /** The link is back: each routine it held makes up one run. */
  private routineLinkBack(platform: string): void {
    const now = Date.now();
    for (const job of listJobs()) {
      if (job.chatLinkLostAt == null || !job.chatPlatforms?.includes(platform))
        continue;
      setChatLinkLost(job.id, null);
      if (job.enabled && job.heldSince == null)
        setHeld(job.id, now, { slot: minuteOf(now), reason: "catch-up" });
    }
  }

  /** What the board says about a routine: its name, bot and chat app. */
  private routineDetail(job: CronJob): StatusDetail {
    return {
      name: job.name,
      routineId: job.id,
      botId: job.botId,
      ...(job.chatPlatforms?.[0] != null
        ? { platform: job.chatPlatforms[0] }
        : {}),
    };
  }

  /**
   * Each routine's app-made stops, read off the store (state, not edges): a
   * pause the app made, an older build's pause its history shows, and a run
   * held for a lost chat-app link. Run at launch and on every store write.
   */
  private reportRoutineStates(): void {
    const jobs = listJobs();
    const ids = new Set(jobs.map((job) => job.id));
    for (const item of this.statusBoard.list())
      if (item.key.startsWith("routine:") && !ids.has(item.key.slice(8)))
        this.statusBoard.forget(item.key);
    for (const job of jobs) {
      const key = `routine:${job.id}` as const;
      const pause = appPauseOf(job);
      if (pause != null)
        this.statusBoard.report(
          key,
          "paused-by-app",
          pause,
          this.routineDetail(job)
        );
      else if (job.enabled && job.chatLinkLostAt != null)
        this.statusBoard.routineStopped(
          job.id,
          "link-down",
          this.routineDetail(job)
        );
      // Its chat app is off (an older build turned it off for a login left
      // unfinished): its runs deliver nowhere until Connect.
      else if (
        job.enabled &&
        job.chatPlatforms?.[0] != null &&
        this.messagingGatewayService.laneOff(job.chatPlatforms[0])
      )
        this.statusBoard.report(
          key,
          "paused-by-app",
          "lane-off",
          this.routineDetail(job)
        );
      else
        this.statusBoard.clear(key, [
          "quiet",
          "failing",
          "link-lost",
          "lane-off",
        ]);
    }
    this.clearSignedOutStops();
    const hold = this.prefs?.()?.get().routineCreditHold;
    const held = hold != null ? getJob(hold.routineId) : null;
    if (held != null)
      this.statusBoard.routineStopped(
        held.id,
        "credit-hold",
        this.routineDetail(held)
      );
  }

  /** Signed in again: a routine held for it is no longer stopped. */
  private clearSignedOutStops(): void {
    const signedIn = Object.values(readSettings().apiKeys ?? {}).some(
      (key) => (key ?? "").trim().length > 0
    );
    if (!signedIn) return;
    for (const item of this.statusBoard.list())
      if (item.key.startsWith("routine:"))
        this.statusBoard.clear(item.key, ["signed-out"]);
  }

  private routineStatesQueued = false;

  /** Re-read on a messaging change too (a lane turned on or off); once per burst. */
  private queueRoutineStates(): void {
    if (this.routineStatesQueued) return;
    this.routineStatesQueued = true;
    queueMicrotask(() => {
      this.routineStatesQueued = false;
      this.reportRoutineStates();
    });
  }

  private stopRoutineStateReports: (() => void) | null = null;
  /** Runs in flight at wake, each given a little awake time to show progress. */
  private readonly frozenRunWatches = new Map<string, () => void>();

  /**
   * The machine woke: missed slots are counted and made up at once (one
   * tick), and each run that was in flight must show progress within a
   * little awake time, or it is made up as interrupted, never reaped.
   */
  private routinesAfterWake(): void {
    // Fires slept through are the wake's (missed), never the watchdog's.
    this.awakeSince = Date.now();
    void this.cronScheduler.tick().catch((error: unknown) => {
      console.error("[cron] wake tick failed:", error);
    });
    const now = Date.now();
    for (const job of listJobs())
      for (const run of this.listRoutineRuns(job.id))
        if (
          run.outcome === "running" &&
          this.connectivity.asleepBetween(
            new Date(run.startedAt).getTime(),
            now
          ) >= FROZEN_RUN_MIN_SLEEP_MS
        )
          this.watchFrozenRun(job, run.sessionId);
  }

  private watchFrozenRun(job: CronJob, sessionId: string): void {
    this.frozenRunWatches.get(sessionId)?.();
    const cancel = this.connectivity.awakeTimeout(FROZEN_RUN_GRACE_MS, () => {
      this.frozenRunWatches.delete(sessionId);
      if (!this.turnLedger.isOpen(sessionId)) return;
      console.log(
        `[routines] ${job.id}: run ${sessionId} showed no progress after wake; it is made up`
      );
      // Filed as interrupted, so the existing make-up runs it once again; the
      // app did not close, so its chat gets the stop's own ending, not that line.
      this.turnLedger.end(sessionId, "app_closed", FROZEN_RUN_CAUSE);
      const runtime = this.agentManagerService.getRuntimeInfo(sessionId);
      if (runtime != null)
        this.stopAgentTurn({ workspaceId: runtime.workspaceId, sessionId });
      this.statusBoard.report(`routine:${job.id}`, "missed", "slept", {
        ...this.routineDetail(job),
        count: 1,
        madeUp: getJob(job.id)?.heldFor === "interrupted" ? 1 : 0,
        at: Date.now(),
      });
    });
    this.frozenRunWatches.set(sessionId, cancel);
  }

  private routineDueNow = false;
  private readonly routineDueListeners = new Set<(due: boolean) => void>();

  /** A routine is about to run or running (keep-awake holds for it); now, then each change. */
  followRoutineDue(listener: (due: boolean) => void): () => void {
    this.routineDueListeners.add(listener);
    listener(this.routineDueNow);
    return () => {
      this.routineDueListeners.delete(listener);
    };
  }

  /** From ROUTINE_DUE_LEAD_MS before a local routine's next slot until its run settles. */
  private noteRoutineDue(now: number = Date.now()): void {
    const soon = (at: number | null | undefined): boolean =>
      at != null && at - now <= ROUTINE_DUE_LEAD_MS && at > now - 60_000;
    const nextSparse = (schedule: string): number | null => {
      const next = nextRun(schedule, new Date(now - 60_000));
      const after = next == null ? null : nextRun(schedule, next);
      if (next == null) return null;
      // A routine every few minutes would hold the machine awake for good.
      if (
        after != null &&
        after.getTime() - next.getTime() < ROUTINE_DUE_MIN_PERIOD_MS
      )
        return null;
      return next.getTime();
    };
    const due =
      listJobs().some(
        (job) =>
          job.enabled &&
          soon(
            job.runAt ??
              (job.schedule != null ? nextSparse(job.schedule) : null)
          )
      ) ||
      // A routine run still open (its turn), read from memory, not run files.
      [...this.routineRunText.keys()].some((id) => this.turnLedger.isOpen(id));
    if (due === this.routineDueNow) return;
    this.routineDueNow = due;
    for (const listener of Array.from(this.routineDueListeners)) listener(due);
  }

  private pauseRoutine(routineId: string, reason: string): void {
    const job = getJob(routineId);
    if (job == null || !job.enabled) return;
    // The app's pause, apart from the user's own switch; the board tells it.
    updateJob(routineId, { enabled: false, pausedBy: "app" });
    // Administrative history (spec 05 §31.5 f): no session, no attempt.
    recordRun(routineId, reason, "schedule", { kind: "paused" });
    this.emitEvent({
      type: "cronjobs-updated",
      emittedAt: new Date().toISOString(),
    });
  }

  /** A run still "running" after half an hour hung and blocks later fires. */
  reapStuckRoutineRuns(now: number = Date.now()): void {
    for (const job of listJobs()) {
      for (const run of stuckRuns(
        this.listRoutineRuns(job.id),
        now,
        ROUTINE_RUN_TIMEOUT_MS,
        (sessionId) => this.routineNetworkWaits.waitedMs(sessionId, now),
        // A run the machine slept through is not stuck: wake checks it.
        (startedAt) => this.connectivity.asleepBetween(startedAt, now)
      )) {
        this.routineNetworkWaits.forget(run.sessionId);
        this.stopAgentTurn({
          workspaceId: run.workspaceId,
          sessionId: run.sessionId,
        });
        this.agentSessionManagerService.setRunOutcome(run.sessionId, "failed");
        const text = this.routineRunText.get(run.sessionId) ?? [];
        this.routineRunText.delete(run.sessionId);
        recordRoutineRun(this.routineHome(job), {
          sessionId: run.sessionId,
          startedAt: run.startedAt,
          endedAt: new Date(now).toISOString(),
          outcome: "failed",
          reply: text.join("").trim(),
        });
        // A follow-up of the attempt that started this session.
        recordRun(job.id, ROUTINE_RESULTS.timedOut, "schedule", {
          kind: "timed-out",
          sessionId: run.sessionId,
          attemptId: attemptOfSession(job.id, run.sessionId)?.id ?? null,
        });
        this.pauseIfFailingRepeatedly(job.id);
      }
    }
  }

  /**
   * Read at fire time: an edited persona applies, a deleted bot drops out.
   * The bot's project card and notes reach the run through the agent's
   * memory (services/memory/memory-env.ts), as in its chats.
   */
  private withBotVoice(job: CronJob, prompt: string): string {
    const bot = job.botId == null ? null : getBot(job.botId);
    if (bot == null) return prompt;
    const checkIn = job.prompt === CHECK_IN_PROMPT;
    const mission = checkIn ? missionForCheckIn(bot.description) : null;
    const accounts = checkIn ? checkInAccountLine(bot) : null;
    const region = this.computerRegion();
    const voice = [
      `You are ${bot.name}, running a routine you set up for the user.`,
      bot.persona.length > 0 ? `Your voice, every message: ${bot.persona}` : "",
      mission != null ? `Your mission:\n${mission}` : "",
      accounts ?? "",
      region != null
        ? `This computer is set to ${region}: use it for weather, local news and local times unless the user named another place.`
        : "",
    ]
      .filter((line) => line.length > 0)
      .join("\n");
    return `${voice}\n\n${prompt}`;
  }

  /** What the user wrote in a routine's chat box, while its editor's turn runs. */
  private readonly routineEditorWords = new Map<string, string>();

  /** Callers (the routine editor, a bot's ask) waiting for a turn's text as a value. */
  private readonly turnWaiters = new Map<
    string,
    {
      text: string[];
      /** Why it failed when the turn names no error. */
      failed: string;
      /** Why, when the user stopped the turn. */
      stopped?: string;
      /** Mark each new message and tool call with this, so the last part can be told apart. */
      segment?: string;
      /** The message the last text belonged to. */
      messageId?: string | null;
      resolve: (text: string) => void;
      reject: (e: Error) => void;
    }
  >();

  private feedTurnWaiter(sessionId: string, payload: DesktopEvent): void {
    const waiter = this.turnWaiters.get(sessionId);
    if (waiter == null || payload.type !== "event") return;
    const event = payload.event;
    if (event.type === "text_delta") {
      if (
        waiter.segment != null &&
        event.messageId != null &&
        waiter.messageId != null &&
        event.messageId !== waiter.messageId
      )
        waiter.text.push(waiter.segment);
      if (event.messageId != null) waiter.messageId = event.messageId;
      waiter.text.push(event.content);
    } else if (event.type === "tool_call_start" && waiter.segment != null)
      waiter.text.push(waiter.segment);
  }

  /** The waited-on turn closed: its text if it answered, else why not. */
  private settleTurnWaiter(record: TurnRecord): void {
    const waiter = this.turnWaiters.get(record.sessionId);
    if (waiter == null) return;
    this.turnWaiters.delete(record.sessionId);
    // A turn that ended on a tool call (suggesting next tasks, say) leaves
    // no dangling segment mark for the trim to cut in half.
    const parts = [...waiter.text];
    while (waiter.segment != null && parts.at(-1) === waiter.segment)
      parts.pop();
    if (record.kind === "reply") waiter.resolve(parts.join("").trim());
    else if (record.kind === "stopped" && waiter.stopped != null)
      waiter.reject(new TurnStoppedError(waiter.stopped));
    else waiter.reject(new Error(record.error?.message ?? waiter.failed));
  }

  private waitForTurn(
    sessionId: string,
    timeoutMs: number,
    messages: {
      timeout: string;
      failed: string;
      stopped?: string;
      segment?: string;
    } = {
      timeout: "The routine did not answer in time.",
      failed: "The editor did not answer.",
    }
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      // Awake time: a turn the machine slept through is not timed out by it.
      const cancel = this.connectivity.awakeTimeout(timeoutMs, () => {
        this.turnWaiters.delete(sessionId);
        reject(new TimeoutError(messages.timeout, timeoutMs));
      });
      this.turnWaiters.set(sessionId, {
        text: [],
        failed: messages.failed,
        ...(messages.stopped != null ? { stopped: messages.stopped } : {}),
        ...(messages.segment != null
          ? { segment: messages.segment, messageId: null }
          : {}),
        resolve: (text) => {
          cancel();
          resolve(text);
        },
        reject: (error) => {
          cancel();
          reject(error);
        },
      });
    });
  }

  /**
   * Bot asks as background work (ask_bot): recorded, answered by the asked
   * bot in its own conversation with the asker, and told to the asker as a
   * hidden note between the user's turns (deliverSessionNote holds it while
   * the asker is mid-turn). Deferred through arrows: botService initializes
   * after this field.
   */
  /**
   * The app writes into a bot's project journal what it settled, did or
   * learned outside its own chat (work for another bot, work taken on for a
   * channel, a channel's decisions), each with its source; the bot's memory
   * search finds it later. Never another bot's mere words.
   */
  private noteToBot(botId: string, line: string): void {
    const bot = getBot(botId);
    void noteToBotJournal({ id: botId, name: bot?.name ?? botId }, line).catch(
      (error: unknown) =>
        console.warn(`[memory] note for ${botId} dropped`, error)
    );
  }

  private readonly botAskService = new BotAskService({
    note: (botId, line) => this.noteToBot(botId, line),
    bot: (id) => {
      const bot = this.botService.list().find((each) => each.id === id);
      return bot == null
        ? null
        : { id: bot.id, name: bot.name, title: bot.title };
    },
    runTurn: (ask, prompt, visibleFrom) =>
      this.runBotAskTurn(ask, prompt, visibleFrom),
    // Stopped as the user's Stop does: the chat shows a stopped turn, not
    // a crashed agent with a Retry that would run the request again.
    stopTurn: (ask) => {
      const handle = this.botAskTurns.get(ask.id);
      // A task still waiting for the user's own turn there is not sent at
      // all; that turn is theirs and goes on.
      const state = this.taskTurns.get(ask.id);
      if (state != null && !state.sent) state.cancelled = true;
      else if (handle != null) this.stopAgentTurn(handle);
    },
    tell: (ask, note) => this.tellBotAsk(ask, note),
    // The app's one way to refresh running chats' tools (as when a chat app
    // connects): the asker's follow-up tools appear.
    changed: () => this.toolAvailabilityChanged(),
    ownChatTail: (botId) => this.recentOwnChat(botId),
    log: (line) => console.log(line),
    ...fileAskStore(),
  });

  /** The bot's chat for each channel turn running now, by `<channel>|<bot>`. */
  private readonly channelTurns = new Map<string, BotChatHandle>();

  /** Group chats of the user and several bots (services/channels). */
  private readonly channelService = new ChannelService({
    store: fileChannelStore(),
    note: (botId, line) => this.noteToBot(botId, line),
    bot: (id) => {
      const bot = this.botService.list().find((each) => each.id === id);
      return bot == null
        ? null
        : { id: bot.id, name: bot.name, title: bot.title };
    },
    ownChat: (botId) => {
      const sessionId = this.botService
        .list()
        .find((bot) => bot.id === botId)?.sessionId;
      return {
        busy: sessionId != null && this.turnLedger.isOpen(sessionId),
        lines: this.recentOwnChat(botId),
      };
    },
    runTurn: (botId, channel, prompt) =>
      this.runChannelTurn(botId, channel, prompt),
    runWork: (botId, _channel, prompt, workId, card) =>
      this.runChannelWork(botId, prompt, workId, card),
    createBot: ({ name, title, description, likeBotId }) => {
      const like = this.botService.list().find((bot) => bot.id === likeBotId);
      const bot = this.createBot({
        name,
        title,
        description,
        ...(like?.model != null ? { model: like.model } : {}),
      });
      this.emitEvent({
        type: "bots-updated",
        emittedAt: new Date().toISOString(),
      });
      return { id: bot.id, name: bot.name, title: bot.title };
    },
    allBots: () =>
      this.botService
        .list()
        .map((bot) => ({ id: bot.id, name: bot.name, title: bot.title })),
    // Stopped as the user's Stop does, never by closing the agent: a closed
    // agent is started again by the next send and the work runs on.
    stopWork: (workId) => {
      const work = this.channelWorks.get(workId);
      if (work == null) return;
      work.stopped = true;
      work.wake?.();
      if (work.handle != null) this.stopAgentTurn(work.handle);
    },
    stopTurn: (botId, channelId) => {
      const key = `${channelId}|${botId}`;
      const handle = this.channelTurns.get(key);
      if (handle != null) this.stopAgentTurn(handle);
      // Stopped while its chat was still opening: it never sends.
      else if (this.channelTurnsOpening.has(key))
        this.channelTurnsStopped.add(key);
    },
    forgetChats: (channelId, botIds) => {
      const keys = new Set(
        botIds.map((botId) =>
          senderSessionKey(botId, CHANNEL_PLATFORM, channelId)
        )
      );
      for (const session of this.agentSessionManagerService.listAll()) {
        const owner = session.owner;
        if (owner?.role !== "sender" || owner.key == null) continue;
        if (keys.has(owner.key))
          this.removeAgentSession(session.workspaceId, session.id);
      }
      for (const [key] of listSenderSessionEntries())
        if (keys.has(key)) removeSenderSession(key);
    },
    changed: (channelId) => {
      if (channelId != null) this.workWaiting.channelSpoke(channelId);
      this.emitEvent({
        type: "channels-updated",
        channelId,
        emittedAt: new Date().toISOString(),
      });
    },
    log: (line) => console.log(line),
  });

  /** Channel turns whose hidden chat is still opening, and those stopped meanwhile. */
  private readonly channelTurnsOpening = new Set<string>();
  private readonly channelTurnsStopped = new Set<string>();

  /**
   * One turn of a bot in its chat for a channel (a sender chat on the
   * "bot-channel" platform, held like any other), so its main chat with the user
   * is never written to. Resolves with the turn's raw text, in parts.
   */
  private async runChannelTurn(
    botId: string,
    channel: Channel,
    prompt: string
  ): Promise<string> {
    const title = channelTitle(
      channel,
      (id) => this.botService.list().find((bot) => bot.id === id)?.name ?? null
    );
    const key = `${channel.id}|${botId}`;
    this.channelTurnsOpening.add(key);
    const handle = await this.botService
      .openSenderChat(botId, CHANNEL_PLATFORM, channel.id, title)
      .catch((error: unknown) => {
        // A stop meant for this turn must not end the next one.
        this.channelTurnsStopped.delete(key);
        throw error;
      })
      .finally(() => this.channelTurnsOpening.delete(key));
    if (this.channelTurnsStopped.delete(key))
      throw new Error("it was stopped.");
    this.channelTurns.set(key, handle);
    try {
      if (this.turnLedger.isOpen(handle.sessionId))
        await this.agentManagerService
          .stopSessionAndWait(handle.workspaceId, handle.sessionId)
          .catch(() => undefined);
      const answer = this.waitForTurn(
        handle.sessionId,
        BOT_ASK_TURN_TIMEOUT_MS,
        {
          timeout: "it took more than 10 minutes, so it was stopped.",
          failed: "its turn ended without an answer.",
          stopped: "it was stopped.",
          segment: BOT_ANSWER_SEGMENT,
        }
      );
      const sent = await this.sendAgentMessage({
        workspaceId: handle.workspaceId,
        sessionId: handle.sessionId,
        message: prompt,
      });
      if (!sent) {
        const waiter = this.turnWaiters.get(handle.sessionId);
        this.turnWaiters.delete(handle.sessionId);
        waiter?.reject(new Error("it could not be started."));
      }
      return await answer;
    } catch (error) {
      if (error instanceof TimeoutError)
        this.agentManagerService.stopSession(
          handle.workspaceId,
          handle.sessionId
        );
      throw error;
    } finally {
      this.channelTurns.delete(key);
    }
  }

  /**
   * Work a bot took on in a channel, run in its own chat with its normal
   * tools, the way a passed-on task runs: after any turn the user has open
   * there, shown in that chat as it arrived. Resolves with the raw text.
   */
  /** Channel work per bot: one at a time in its own chat (one turn waiter per chat). */
  private readonly channelWorkLanes = new Map<string, Promise<unknown>>();
  /**
   * Channel work by its card's id, from queued to ended: whether a stop came
   * (it may come before the work's turn starts) and, once its prompt is in
   * the bot's chat, where to stop it.
   */
  private readonly channelWorks = new Map<string, ChannelWorkRun>();

  private runChannelWork(
    botId: string,
    prompt: string,
    workId: string,
    card: BotTaskTag
  ): Promise<string> {
    const work: ChannelWorkRun = { stopped: false };
    this.channelWorks.set(workId, work);
    const before = this.channelWorkLanes.get(botId) ?? Promise.resolve();
    const run = before
      .catch(() => undefined)
      .then(() => this.runChannelWorkNow(botId, prompt, work, workId, card))
      .finally(() => this.channelWorks.delete(workId));
    const lane = run.catch(() => undefined);
    this.channelWorkLanes.set(botId, lane);
    void lane.then(() => {
      if (this.channelWorkLanes.get(botId) === lane)
        this.channelWorkLanes.delete(botId);
    });
    return run;
  }

  private async runChannelWorkNow(
    botId: string,
    prompt: string,
    work: ChannelWorkRun,
    workId: string,
    card: BotTaskTag
  ): Promise<string> {
    const stoppedFirst = (): Error =>
      new Error("it was stopped before it began.");
    if (work.stopped) throw stoppedFirst();
    const handle = await this.botService.openChat(botId, { forTask: true });
    try {
      // The user may be talking to that bot in its chat: the work waits for
      // that turn to end. A turn there that just stopped closes a moment
      // after the stop, not on this work's waiter; and a turn opened during
      // that wait (the user writing there, a task passed to it) is waited
      // out in its turn, so its answer is never taken for this report. A
      // stop at any of these points ends the wait.
      for (;;) {
        const closed = await Promise.race([
          this.turnClosed(handle.sessionId, BOT_TASK_TURN_TIMEOUT_MS),
          new Promise<false>((resolve) => {
            work.wake = () => resolve(false);
          }),
        ]);
        if (work.stopped) throw stoppedFirst();
        if (!closed)
          throw new Error("it stayed busy in its own chat for 30 minutes.");
        await this.sessionTurnStateService.stopSettled(
          handle.sessionId,
          15_000
        );
        if (work.stopped) throw stoppedFirst();
        if (
          !this.turnLedger.isOpen(handle.sessionId) &&
          !this.turnWaiters.has(handle.sessionId)
        )
          break;
      }
      const answer = this.waitForTurn(
        handle.sessionId,
        BOT_TASK_TURN_TIMEOUT_MS,
        {
          timeout: "it took more than 30 minutes, so it was stopped.",
          failed: "its turn ended without a report.",
          stopped: "it was stopped partway, so it may be half done.",
          segment: BOT_ANSWER_SEGMENT,
        }
      );
      // The card stops saying it waits for the chat: the prompt goes now.
      this.channelService.workStarted(workId);
      const sent = await this.sendAgentMessage({
        workspaceId: handle.workspaceId,
        sessionId: handle.sessionId,
        message: prompt,
        // Its chat shows the work as a card from the channel, not the prompt.
        userText: { operator: { kind: "bot-task", task: card } },
      });
      work.handle = handle;
      // Stopped while the prompt was on its way: it stops now.
      if (work.stopped) this.stopAgentTurn(handle);
      if (!sent) {
        const waiter = this.turnWaiters.get(handle.sessionId);
        this.turnWaiters.delete(handle.sessionId);
        waiter?.reject(new Error("it could not be started."));
      }
      const streamed = await answer;
      // A report written as several messages ("the list…", then "want me to
      // re-check prices?") is posted whole: all it wrote after its last tool
      // call, as its chat kept it, never the notes between its steps.
      const lastPart =
        streamed
          .split(BOT_ANSWER_SEGMENT)
          .map((part) => part.trim())
          .filter((part) => part.length > 0)
          .at(-1) ?? "";
      // Its chat is written a moment after the turn ends: wait for it to
      // hold the last words that streamed, then report from it.
      const until = Date.now() + (this.closingWaitMs ?? 0);
      for (;;) {
        const closing = this.closingText(handle.sessionId);
        if (closing != null && closing.includes(lastPart.slice(-200)))
          return closing;
        if (Date.now() >= until) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      // Its chat not written up to the end yet: what streamed, as before.
      return streamed;
    } catch (error) {
      if (error instanceof TimeoutError)
        this.agentManagerService.stopSession(
          handle.workspaceId,
          handle.sessionId
        );
      throw error;
    } finally {
      delete work.handle;
    }
  }

  listChannels(): ChannelSummary[] {
    return this.channelService.list();
  }

  channelThread(channelId: string): ChannelThread {
    return this.channelService.thread(channelId);
  }

  createChannel(input: {
    botIds: string[];
    name?: string;
    about?: string;
    text?: string;
  }): ChannelSummary {
    return this.channelService.create(input);
  }

  updateChannel(
    channelId: string,
    input: { name?: string; about?: string; botIds?: string[] }
  ): ChannelSummary {
    return this.channelService.update(channelId, input);
  }

  removeChannel(channelId: string): void {
    this.channelService.remove(channelId);
  }

  postToChannel(channelId: string, text: string, replyTo?: string): void {
    this.channelService.post(channelId, text, replyTo);
    this.workWaiting.userWrote({ kind: "channel", channelId });
    this.userWasHere();
  }

  pinInChannel(
    channelId: string,
    input: { text?: string; messageId?: string }
  ): void {
    this.channelService.pin(channelId, input);
  }

  unpinInChannel(channelId: string, decisionId: string): void {
    this.channelService.unpin(channelId, decisionId);
  }

  startAgreedInChannel(channelId: string, messageId: string): void {
    this.channelService.startAgreed(channelId, messageId);
  }

  decideChannelProposal(
    channelId: string,
    messageId: string,
    create: boolean
  ): void {
    this.channelService.decideProposal(channelId, messageId, create);
  }

  stopChannel(channelId: string): void {
    this.channelService.stop(channelId);
  }

  /**
   * The user's latest messages in each session, in their own words: the
   * authority a task passed to another bot carries. Recorded from both ways
   * a message arrives (the app's chat, acceptedMessage; a chat app or
   * anything else, sendAgentMessage). Never the app's own messages: a hidden
   * note clears them, so a turn the app started cannot pass work on; an
   * ask's rules and a passed-on task are never counted.
   */
  private readonly userWords = new Map<
    string,
    Array<{ text: string; at: number }>
  >();

  /**
   * What a message reaching the session is, for the turn it opens. Another
   * bot's words in a conversation it holds with this one are not the user's.
   */
  private noteTurnOpener(
    sessionId: string,
    message: string,
    tags: UserTextTags | undefined
  ): void {
    const opener = turnOpenerOf(message, tags);
    this.turnLedger.noteOpener(
      sessionId,
      opener === "user" && this.isBotAskSession(sessionId) ? "app" : opener
    );
  }

  private noteUserWords(
    sessionId: string,
    message: string,
    tags: UserTextTags | undefined
  ): void {
    // A task another bot passed on, or work taken on in a channel, is not
    // the user speaking here: nothing in that turn may pass work on, so
    // their earlier words here no longer count either (else a doer could
    // hand work back with their authority).
    if (message.startsWith(BOT_TASK_PREFIX)) {
      this.userWords.delete(sessionId);
      return;
    }
    const words = visibleUserText(message, tags).trim();
    if (words.length === 0) {
      this.userWords.delete(sessionId);
      return;
    }
    // The user's own words: a server they declined in this chat may be asked again.
    this.remoteServers?.userSpoke(sessionId);
    // The follow-up is idempotent, so it comes before the dedupe. A message
    // sent while a task runs in this chat waits behind it: it is kept on the
    // task, and the follow-up starts with it once the task ends.
    for (const [askId, handle] of this.botAskTurns) {
      const state = this.taskTurns.get(askId);
      if (handle.sessionId === sessionId && state?.sent === true) {
        state.queued = { words, from: state.from };
        console.log(`[bot-ask] ${askId} a message waits behind the task`);
      }
    }
    const followUp = this.taskFollowUps.get(sessionId);
    if (followUp != null && followUp.words == null) followUp.words = words;
    const recent = this.userWords.get(sessionId) ?? [];
    // The same message can arrive by both paths; it counts once.
    if (recent.at(-1)?.text === words) return;
    // The user speaking again ends any rounds they asked for before.
    this.taskRounds.delete(sessionId);
    this.userWords.set(sessionId, [
      ...recent.slice(-1),
      { text: words, at: Date.now() },
    ]);
  }

  /**
   * A task the user gave a bot for another bot (give_task_to_bot): only in a
   * turn where the user spoke, carrying their words verbatim, so a bot can
   * never pass on an instruction the user did not give.
   */
  /**
   * The user's latest words in the session, recent, or "" when the current
   * turn is not theirs (a bot's answer, a routine, the first-run greeting:
   * a hidden note clears them). A plain yes ("ok, go ahead") agrees to an
   * offer, so the message before it, which says what the work is, comes too.
   */
  /** The user's fresh messages in the session, oldest first (at most two are kept). */
  private recentUserWords(sessionId: string): string[] {
    return (this.userWords.get(sessionId) ?? [])
      .filter((entry) => Date.now() - entry.at < USER_WORDS_FRESH_MS)
      .map((entry) => entry.text);
  }

  private latestUserWords(sessionId: string): string {
    const recent = (this.userWords.get(sessionId) ?? []).filter(
      (entry) => Date.now() - entry.at < USER_WORDS_FRESH_MS
    );
    const said = recent.at(-1)?.text ?? "";
    return AGREEMENT.test(ownWords(said)) && recent.length > 1
      ? `${recent[0].text}\n${said}`
      : said;
  }

  /**
   * A bot's question to another bot (ask_bot): only from a turn the user
   * started. A turn a bot's answer or a routine started cannot ask again,
   * so bots can never keep each other going without the user.
   */
  private askBot(
    askerId: string,
    askerSession: string,
    targetId: string,
    request: string
  ): ReturnType<BotAskService["ask"]> {
    const words = this.latestUserWords(askerSession);
    if (words.length === 0)
      return {
        error:
          "You can ask another bot only while answering the user: this turn was not started by them. Tell the user what you would ask, and let them decide.",
      };
    // Only when the user asked for it (naming the bot, or someone) or said
    // yes to the bot's offer: a weak model asked on its own for work it
    // had already done, spending credits nobody asked to spend.
    const bots = this.botService.list();
    const others = bots
      .filter((bot) => bot.id !== askerId)
      .map((bot) => bot.name);
    const target = bots.find((bot) => bot.id === targetId)?.name ?? "";
    // The user's standing yes (the asker's own setting) stands for each ask;
    // without it, their words do, or the message just before ("can you get the
    // numbers from Writer?" then "and when does the draft land?"). Only a question goes
    // on the earlier message: a task carries the user's words, so it is
    // judged by the latest alone.
    const refusal =
      bots.find((bot) => bot.id === askerId)?.delegatesFreely === true
        ? null
        : this.recentUserWords(askerSession).some(
              (said) => handOffRefusal(said, others, target, "ask") == null
            )
          ? null
          : handOffRefusal(words, others, target, "ask");
    if (refusal != null) return { error: refusal };
    return this.botAskService.ask(askerId, askerSession, targetId, request, {
      channel: this.ownChatOfTurn(askerSession),
    });
  }

  /**
   * Rounds the user asked for in a passer's chat ("until it's clean"): when
   * the doer's report comes (armed), that note's turn may pass work back to
   * the same doer with the user's words, until no rounds are left or the
   * user speaks again. Nothing else a note starts can pass work on.
   */
  private readonly taskRounds = new Map<
    string,
    {
      words: string;
      doerId: string;
      askId: string;
      left: number;
      armed: boolean;
    }
  >();

  private giveBotTask(
    askerId: string,
    askerSession: string,
    targetId: string,
    task: string
  ): ReturnType<BotAskService["ask"]> {
    const words = this.latestUserWords(askerSession);
    const rounds = this.taskRounds.get(askerSession);
    if (
      words.length === 0 &&
      rounds?.armed === true &&
      rounds.doerId === targetId &&
      rounds.left > 0
    ) {
      const passed = this.botAskService.ask(
        askerId,
        askerSession,
        targetId,
        task,
        {
          kind: "task",
          userWords: rounds.words,
          channel: this.ownChatOfTurn(askerSession),
        }
      );
      if ("ask" in passed) {
        rounds.armed = false;
        rounds.left -= 1;
        rounds.askId = passed.ask.id;
      }
      return passed;
    }
    if (words.length === 0)
      return {
        error:
          "You can pass a task on only while answering the user's own message: this turn was not started by them (it is a passed-on task, a note or a routine). Do your part yourself, and tell the user what you would pass on so they can decide.",
      };
    // Real work moves to another bot only when the user asked for a hand-off
    // (to the bot they named, if they named one) or agreed to one; "make me
    // a checklist" is a request to this bot.
    const bots = this.botService.list();
    // The user's standing yes (the asker's own setting) stands for each
    // hand-off; it is still only from a turn they started, with their words.
    const refusal =
      bots.find((bot) => bot.id === askerId)?.delegatesFreely === true
        ? null
        : handOffRefusal(
            words,
            bots.filter((bot) => bot.id !== askerId).map((bot) => bot.name),
            bots.find((bot) => bot.id === targetId)?.name ?? "",
            "task"
          );
    if (refusal != null) return { error: refusal };
    const passed = this.botAskService.ask(
      askerId,
      askerSession,
      targetId,
      task,
      {
        kind: "task",
        userWords: words,
        channel: this.ownChatOfTurn(askerSession),
      }
    );
    if ("ask" in passed && ROUNDS_ASKED.test(words))
      this.taskRounds.set(askerSession, {
        words,
        doerId: targetId,
        askId: passed.ask.id,
        left: TASK_ROUNDS - 1,
        armed: false,
      });
    return passed;
  }

  /** Doing bot's chat → the passed-on task that ended there, and the user's next words in it. */
  private readonly taskFollowUps = new Map<
    string,
    { ask: BotAskRecord; words: string | null; from: number }
  >();

  /**
   * After a passed-on task ends, the user's next message in the doing bot's
   * chat (the one that stopped it, if they wrote over it) and that bot's
   * answer go to the bot that passed it on (taskFollowUpNote), once, within
   * the hour. The app sends it rather than the doing bot, so the passer
   * learns that the user dropped, changed or resumed the task there whether
   * or not that bot thinks to say so.
   */
  private watchTaskFollowUp(
    sessionId: string,
    ask: BotAskRecord,
    queued: TaskTurnState["queued"]
  ): void {
    // The user's message and the reply come after this point in the log,
    // so only what follows it is read, however long the log before it. A
    // message that waited behind the task is already in the log, after the
    // task's prompt: the read starts from before that.
    const entry = {
      ask,
      words: queued?.words ?? null,
      from: queued?.from ?? this.transcriptSize(sessionId),
    };
    this.taskFollowUps.set(sessionId, entry);
    console.log(
      `[bot-ask] ${ask.id} follow-up armed in ${ask.targetId}'s chat${queued == null ? "" : " with the message that waited"}`
    );
    const end = (): void => {
      clearTimeout(timer);
      stopListening();
      if (this.taskFollowUps.get(sessionId) === entry)
        this.taskFollowUps.delete(sessionId);
    };
    const timer = setTimeout(end, TASK_FOLLOW_UP_MS);
    const stopListening = this.turnLedger.onClose((record) => {
      if (record.sessionId !== sessionId) return;
      if (this.taskFollowUps.get(sessionId) !== entry) return end();
      if (entry.words == null) return;
      const reply = this.replyTo(sessionId, entry.words, entry.from);
      // A turn before theirs closed: theirs is still to come.
      if (reply == null) {
        console.log(`[bot-ask] ${ask.id} follow-up: no reply yet`);
        return;
      }
      end();
      console.log(`[bot-ask] ${ask.id} follow-up sent to ${ask.askerId}`);
      const doer = this.botService
        .list()
        .find((bot) => bot.id === ask.targetId);
      if (doer != null)
        this.tellBotAsk(ask, taskFollowUpNote(ask, doer, entry.words, reply), {
          userWords: entry.words,
        });
    });
  }

  private transcriptFile(sessionId: string): string | null {
    return (
      this.agentSessionManagerService.getDiagnosticInfo(sessionId)
        ?.agentSessionFile ?? null
    );
  }

  private transcriptSize(sessionId: string): number {
    const file = this.transcriptFile(sessionId);
    try {
      return file == null ? 0 : fs.statSync(file).size;
    } catch {
      return 0;
    }
  }

  /**
   * The bot's answer in its chat to the user's message `words`, or null
   * before there is one. Read from byte `from` of the log: a long reply
   * (many tool calls) can run to megabytes, and the whole of it follows.
   * A chat-app message carries its "[WhatsApp message from …]" label in
   * both places; it is matched without it.
   */
  private replyTo(
    sessionId: string,
    words: string,
    from: number
  ): string | null {
    const turns = readTranscriptTail(
      this.transcriptFile(sessionId),
      5000,
      (role, text) => (role === "user" ? ownWords(text) : text),
      3000,
      from
    );
    // The whole message, as the tail keeps it (cut at 3000 with an ellipsis).
    const key = ownWords(words).replace(/\s+/g, " ").trim().slice(0, 3000);
    if (key.length === 0) return null;
    const at = turns.findLastIndex(
      (turn) =>
        turn.role === "user" && (turn.text === key || turn.text === `${key}…`)
    );
    if (at < 0) return null;
    const reply = turns
      .slice(at + 1)
      .filter((turn) => turn.role === "assistant")
      .map((turn) => turn.text.replace(/\bNO_REPLY\b/g, "").trim())
      .filter((text) => text.length > 0)
      .join("\n\n");
    return reply.length > 0 ? reply : null;
  }

  /** Resolves true once the session has no turn open, false after `ms`. */
  private turnClosed(sessionId: string, ms: number): Promise<boolean> {
    if (!this.turnLedger.isOpen(sessionId)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const cancel = this.connectivity.awakeTimeout(ms, () => {
        stop();
        resolve(false);
      });
      const stop = this.turnLedger.onClose((record) => {
        if (record.sessionId !== sessionId) return;
        cancel();
        stop();
        resolve(true);
      });
    });
  }

  /**
   * A request's outcome note, back to the user's own chat on the app it came
   * from while that chat is still routed here; otherwise in the app's chat.
   */
  private tellBotAsk(
    ask: BotAskRecord,
    report: string,
    extra: { userWords?: string } = {}
  ): void {
    const note = this.withRounds(ask, report, extra.userWords != null);
    if (
      ask.channel == null ||
      !this.messagingGatewayService.relayNote(
        ask.askerSession,
        ask.channel,
        note
      )
    )
      // A follow-up goes in hidden: most of the time the user's next words
      // there are about something else, and the passer says nothing; when
      // they change the task, the passer tells the user itself.
      this.deliverSessionNote(
        ask.askerSession,
        note,
        extra.userWords != null ? undefined : this.exchangeTags(ask, note)
      );
  }

  /**
   * A task's report, in a chat where the user asked for rounds: it says to
   * check the work and pass back what is open, and lets that note's turn do
   * so (or, at the last round, only report). A failed task ends the rounds.
   */
  private withRounds(
    ask: BotAskRecord,
    note: string,
    followUp: boolean
  ): string {
    const rounds = this.taskRounds.get(ask.askerSession);
    if (followUp || rounds == null || rounds.askId !== ask.id) return note;
    const doer = this.botService.list().find((bot) => bot.id === ask.targetId);
    if (
      doer == null ||
      this.botAskService.get(ask.askerId, ask.id)?.status !== "answered"
    ) {
      this.taskRounds.delete(ask.askerSession);
      return note;
    }
    if (rounds.left > 0) rounds.armed = true;
    else this.taskRounds.delete(ask.askerSession);
    return `${note}\n\n${taskRoundsLine(doer, rounds.words, rounds.left)}`;
  }

  /**
   * The asker read an answer whole with check_bot_answers, mid-turn, before
   * its note came: the note, still held for that chat, now says the bot has
   * it already. The row it draws stays; the bot does not tell the user twice.
   */
  private botAnswerRead(askerSession: string, id: string): void {
    const held = this.heldNotes.get(askerSession);
    if (held == null) return;
    this.heldNotes.set(
      askerSession,
      held.map((entry) => {
        const operator = entry.tags?.operator;
        const exchange =
          operator?.kind === "bot-exchange" ? operator.exchange : null;
        return exchange?.askId === id && exchange.outcome === "answered"
          ? { ...entry, note: answerAlreadyReadNote(id, exchange.bot) }
          : entry;
      })
    );
  }

  /** What the doing bot's chat draws in place of a passed-on task's prompt. */
  private taskTag(ask: BotAskRecord): BotTaskTag {
    const passer = this.botService.list().find((bot) => bot.id === ask.askerId);
    return {
      askId: ask.id,
      passerId: ask.askerId,
      passer: passer?.name ?? "a bot",
      task: ask.request,
      userWords: ask.userWords ?? ask.request,
    };
  }

  /**
   * The tags that let the asker's chat draw a bot-to-bot note as a row
   * ("Planner finished the task", expanding to the exchange) rather than
   * hide it: who, what, how it ended, and where the exchange lives.
   */
  private exchangeTags(ask: BotAskRecord, note: string): UserTextTags {
    const target = this.botService
      .list()
      .find((bot) => bot.id === ask.targetId);
    const record = this.botAskService.get(ask.askerId, ask.id) ?? ask;
    const outcome =
      record.status === "failed" ? ("failed" as const) : ("answered" as const);
    const pair =
      ask.kind === "task"
        ? null
        : getSenderSession(
            senderSessionKey(ask.targetId, BOT_ASK_PLATFORM, ask.askerId)
          );
    void note;
    return {
      systemReminder: true,
      operator: {
        kind: "bot-exchange",
        exchange: {
          askId: ask.id,
          botId: ask.targetId,
          bot: target?.name ?? "a bot",
          kind: ask.kind === "task" ? "task" : "ask",
          request: requestGist(ask.request),
          outcome,
          ...(pair?.sessionId != null ? { chatSessionId: pair.sessionId } : {}),
        },
      },
    };
  }

  /**
   * The user's own chat on an app whose message the session's open turn is
   * answering, or null (the app's chat, or a contact's).
   */
  private ownChatOfTurn(
    sessionId: string
  ): { platform: string; chatId: string } | null {
    const channel = this.turnLedger.channelOf(sessionId);
    return channel?.owner === true
      ? { platform: channel.platform, chatId: channel.chatId }
      : null;
  }

  /**
   * The last exchanges of a bot's own (forever) chat, both sides, short: the
   * context an asked bot or a channel turn answers with, since each runs in
   * another chat.
   * Its own replies are in it, so "what did you do today" is answered from
   * what it last reported there, not from notes that have since gone stale.
   */
  private recentOwnChat(botId: string): OwnChatLine[] {
    const sessionId = this.botService
      .list()
      .find((bot) => bot.id === botId)?.sessionId;
    if (sessionId == null) return [];
    const file =
      this.agentSessionManagerService.getDiagnosticInfo(sessionId)
        ?.agentSessionFile ?? null;
    // Long enough per line that a status said late in a long reply survives.
    return readTranscriptTail(file, 12, undefined, 600)
      .filter((turn) => turn.text !== "NO_REPLY")
      .slice(-8);
  }

  /** The asked bot's conversation for each ask whose turn is running. */
  private readonly botAskTurns = new Map<string, BotChatHandle>();
  /**
   * Each running task: whether its prompt is in the doing bot's chat (and
   * the chat log's size just before it went in), and whether it was
   * cancelled before that (it is then never sent). A message the user sends
   * there meanwhile waits its turn, as any message does behind a running
   * one (Stop is the way to interrupt); it is kept here so the follow-up
   * can start from it.
   */
  private readonly taskTurns = new Map<string, TaskTurnState>();

  /**
   * One turn of the asked bot in its conversation with the asker, a sender
   * chat on the "bot" platform, so its main chat with the user is never
   * written to. Resolves with the turn's raw text, in parts (see
   * BOT_ANSWER_SEGMENT); a turn that runs too long is stopped.
   */
  private async runBotAskTurn(
    ask: BotAskRecord,
    prompt: string,
    visibleFrom: number | null
  ): Promise<string> {
    const task = ask.kind === "task";
    const state: TaskTurnState = {
      sent: false,
      from: 0,
      cancelled: false,
      queued: null,
    };
    const asker = this.botService.list().find((bot) => bot.id === ask.askerId);
    const handle = task
      ? await this.botService.openChat(ask.targetId, { forTask: true })
      : await this.botService.openSenderChat(
          ask.targetId,
          BOT_ASK_PLATFORM,
          ask.askerId,
          asker?.name ?? "another bot"
        );
    this.botAskTurns.set(ask.id, handle);
    if (task) this.taskTurns.set(ask.id, state);
    try {
      if (task) {
        const cancelled = (): Error =>
          new Error("it was cancelled before it began.");
        // The user may be talking to that bot in its chat: the task waits
        // for that turn to end rather than steering into it. A turn there
        // that just stopped closes a moment after the stop, not on this
        // task's waiter; and a turn the user opens during that wait is
        // waited out in its turn. A cancel at any of these points holds.
        for (;;) {
          if (
            !(await this.turnClosed(handle.sessionId, BOT_TASK_TURN_TIMEOUT_MS))
          )
            throw new Error("it stayed busy in its own chat for 30 minutes.");
          if (state.cancelled) throw cancelled();
          await this.sessionTurnStateService.stopSettled(
            handle.sessionId,
            15_000
          );
          if (state.cancelled) throw cancelled();
          if (!this.turnLedger.isOpen(handle.sessionId)) break;
        }
      } else if (this.turnLedger.isOpen(handle.sessionId))
        // A turn left open there (one stopped or cut off) would take this
        // request into it; asks of one pair never overlap otherwise.
        await this.agentManagerService
          .stopSessionAndWait(handle.workspaceId, handle.sessionId)
          .catch(() => undefined);
      const answer = this.waitForTurn(
        handle.sessionId,
        task ? BOT_TASK_TURN_TIMEOUT_MS : BOT_ASK_TURN_TIMEOUT_MS,
        {
          timeout: `it took more than ${task ? 30 : 10} minutes, so it was stopped.`,
          failed: "its turn ended without an answer.",
          stopped: task
            ? "the user stopped it partway through, so it may be half done. Don't do it yourself or pass it on again unless they ask."
            : "it was stopped before it answered.",
          segment: BOT_ANSWER_SEGMENT,
        }
      );
      // Where a message that waits behind a task would land in the log.
      if (task) state.from = this.transcriptSize(handle.sessionId);
      // A message no agent took closes its turn too: `answer` then rejects.
      const sent = await this.sendAgentMessage({
        workspaceId: handle.workspaceId,
        sessionId: handle.sessionId,
        message: prompt,
        // A task shows in that bot's chat as a card (who passed it on, the
        // user's words); an ask's rules don't show at all.
        ...(task
          ? {
              userText: {
                operator: { kind: "bot-task", task: this.taskTag(ask) },
              },
            }
          : visibleFrom != null
            ? {
                userText: {
                  operator: { kind: "auto-reply-intro", visibleFrom },
                },
              }
            : {}),
      });
      state.sent = true;
      // Cancelled while the prompt was on its way: the turn it opened stops.
      if (state.cancelled) this.stopAgentTurn(handle);
      // Refused before any turn opened (its workspace is gone): nothing will
      // close a turn, so the waiter is ended here rather than at the timeout.
      if (!sent) {
        const waiter = this.turnWaiters.get(handle.sessionId);
        this.turnWaiters.delete(handle.sessionId);
        waiter?.reject(new Error("it could not be started."));
      }
      return await answer;
    } catch (error) {
      if (error instanceof TimeoutError)
        this.agentManagerService.stopSession(
          handle.workspaceId,
          handle.sessionId
        );
      throw error;
    } finally {
      if (
        task &&
        !state.cancelled &&
        this.botAskService.get(ask.askerId, ask.id)?.status !== "cancelled" &&
        this.botService.list().some((bot) => bot.id === ask.targetId)
      )
        this.watchTaskFollowUp(handle.sessionId, ask, state.queued);
      this.botAskTurns.delete(ask.id);
      this.taskTurns.delete(ask.id);
    }
  }

  /** A session that is a bot answering another bot's ask, or in a channel. */
  private isBotAskSession(sessionId: string): boolean {
    const owner = this.agentSessionManagerService.get(sessionId)?.owner;
    return (
      owner?.role === "sender" &&
      (owner.platform === BOT_ASK_PLATFORM ||
        owner.platform === CHANNEL_PLATFORM)
    );
  }

  /**
   * "Every morning at 9 instead": a short turn in a session holding only the
   * cron tool applies the change and answers in a line.
   */
  async editRoutineByChat(
    routineId: string,
    text: string,
    /** The run on the user's screen; the newest when none is. */
    runId?: string
  ): Promise<string> {
    const job = getJob(routineId);
    if (job == null)
      throw new EntityNotFoundError(
        "routine",
        routineId,
        "This routine is gone."
      );
    const workspaces = this.workspaceService.getWorkspaces();
    const workspaceId =
      job.workspaceId != null &&
      workspaces.some(
        (entry) => entry.id === job.workspaceId && entry.status !== "deleted"
      )
        ? job.workspaceId
        : (this.workspaceService.getActiveWorkspace()?.id ?? null);
    if (workspaceId == null) throw new Error("No workspace to run in.");

    const editor = this.agentSessionManagerService.editorFor(
      routineId,
      workspaceId
    );
    // Unattended: it must not stall on an approval the composer cannot show.
    const started = await this.startAgentSession({
      workspaceId,
      sessionId: editor.id,
      mode: readDefaultAgentMode(),
    });
    if (!started.success)
      throw new Error(started.error ?? "The editor could not start.");

    // Only this routine's own runs: the id comes from the page.
    const runs = this.listRoutineRuns(routineId);
    const run = runs.find((item) => item.sessionId === runId) ?? runs[0];
    const prompt = buildRoutineEditorPrompt(
      job,
      text,
      run == null
        ? null
        : { at: run.startedAt, text: this.threadReply(run.sessionId) }
    );

    const answer = this.waitForTurn(editor.id, 90_000);
    this.routineEditorWords.set(routineId, text);
    let reply: string;
    try {
      // A message no agent took closes its turn too: `answer` then rejects.
      await this.sendAgentMessage({
        workspaceId,
        sessionId: editor.id,
        message: prompt,
        userText: {
          operator: {
            kind: "routine-editor",
            visibleFrom: prompt.length - text.length,
          },
        },
      });
      reply = await answer;
    } finally {
      this.routineEditorWords.delete(routineId);
    }
    this.emitEvent({
      type: "cronjobs-updated",
      emittedAt: new Date().toISOString(),
    });
    return reply;
  }

  /**
   * "Reply to this run": the user's words go to the
   * chat the routine reports to, opened and stamped on the routine when it
   * has none, carrying the run's report as a hidden note. That chat is
   * attended and has its full tools, so "go" is done there.
   */
  async replyToRoutineRun(
    routineId: string,
    runId: string,
    text: string
  ): Promise<{ workspaceId: string; sessionId: string; botId: string | null }> {
    if (!this.deliversRoutineReports())
      throw new InvalidInputError("Replying to a run is not available here.");
    const job = getJob(routineId);
    if (job == null)
      throw new EntityNotFoundError(
        "routine",
        routineId,
        "This routine is gone."
      );
    // Only this routine's own runs: the id comes from the page.
    const run = this.listRoutineRuns(routineId).find(
      (item) => item.sessionId === runId
    );
    if (run == null)
      throw new EntityNotFoundError("routine", runId, "This run is gone.");
    const chat = await this.replyChatOf(job, run.startedAt);
    const stamp = this.agentSessionManagerService.get(runId)?.report ?? null;
    this.routineReports.addNote(
      chat.sessionId,
      {
        routineId,
        routineName: job.name,
        runSessionId: runId,
        startedAt: run.startedAt,
        // The run's final message, as a delivery would have sent it.
        text: stamp?.text ?? this.lastAssistantText(runId),
        runFile: modelPath(
          routineRunFile(this.routineHome(job), {
            startedAt: run.startedAt,
            sessionId: runId,
          })
        ),
      },
      { delivered: stamp?.to === chat.sessionId }
    );
    if (chat.created) {
      const started = await this.startAgentSession({
        workspaceId: chat.workspaceId,
        sessionId: chat.sessionId,
      });
      if (!started.success)
        throw new Error(started.error ?? "The chat could not start.");
    }
    const sent = await this.sendAgentMessage({
      workspaceId: chat.workspaceId,
      sessionId: chat.sessionId,
      message: text,
    });
    if (!sent) throw new Error("The chat could not take the message.");
    return {
      workspaceId: chat.workspaceId,
      sessionId: chat.sessionId,
      botId: chat.botId,
    };
  }

  /** The chat a routine reports to, a new one (stamped as its chat) when it has none. */
  private async replyChatOf(
    job: CronJob,
    runStartedAt: string
  ): Promise<{
    workspaceId: string;
    sessionId: string;
    botId: string | null;
    created: boolean;
  }> {
    if (job.botId != null && getBot(job.botId) != null) {
      const handle = await this.botService.openChat(job.botId);
      return { ...handle, botId: job.botId, created: false };
    }
    const origin =
      job.originSessionId == null
        ? null
        : this.agentSessionManagerService.get(job.originSessionId);
    if (origin != null)
      return {
        workspaceId: origin.workspaceId,
        sessionId: origin.id,
        botId: null,
        created: false,
      };
    // Its project, else where a chat with no project runs.
    const workspaceId =
      this.routineProject(job)?.id ?? (await this.ensureSessionHomeWorkspace());
    if (workspaceId == null) throw new Error("No workspace to reply in.");
    const session = this.createAgentSession(workspaceId);
    const time = new Date(runStartedAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
    this.updateAgentSessionLabel(
      workspaceId,
      session.id,
      `${job.name} · ${time}`
    );
    setOriginSession(job.id, session.id);
    this.emitEvent({
      type: "cronjobs-updated",
      emittedAt: new Date().toISOString(),
    });
    return { workspaceId, sessionId: session.id, botId: null, created: true };
  }

  /** Every fire of a routine that got a session, newest first. */
  listRoutineRuns(routineId: string): RoutineRunItem[] {
    return this.agentSessionManagerService
      .listByRoutine(routineId)
      .map((session) => ({
        sessionId: session.id,
        workspaceId: session.workspaceId,
        startedAt: session.createdAt,
        updatedAt: session.updatedAt,
        outcome: session.runOutcome ?? "completed",
        trigger: session.runTrigger,
      }));
  }

  /** History only: run-row joins must not compute cron schedules. */
  listRoutineHistories(): Array<Pick<Routine, "id" | "runs">> {
    return listJobs().map(({ id, runs }) => ({ id, runs }));
  }

  /** The routine list, enriched with what the UI shows per row. */
  listRoutines(): RoutineListItem[] {
    const port = this.webhookService.port();

    // A job moved to the server is listed once, as the server's.
    const delivers = this.deliversRoutineReports();
    const local = listJobs()
      .filter((job) => job.serverId == null)
      .map((job) => ({
        ...job,
        nextRunAt: (() => {
          if (!job.enabled) return null;
          if (job.runAt != null) return job.runAt;
          if (job.schedule == null) return null;
          try {
            return nextRun(job.schedule)?.getTime() ?? null;
          } catch {
            return null;
          }
        })(),
        // The public relay URL once registered, loopback as fallback.
        webhookUrl:
          this.webhookRelay.publicUrlFor(job.webhookToken) ??
          (job.webhookToken != null && port != null
            ? `http://127.0.0.1:${port}/hooks/${job.webhookToken}`
            : null),
        webhookPublicPending:
          job.webhookToken != null &&
          job.enabled &&
          this.webhookRelay.publicUrlFor(job.webhookToken) == null &&
          this.webhookRelay.canRegister(),
        botName:
          job.botId != null
            ? (this.botService.list().find((bot) => bot.id === job.botId)
                ?.name ?? null)
            : null,
        ...(delivers ? { repliesInChat: true } : {}),
        ...(this.cronScheduler.isHeld(job.id)
          ? { waitingForConnection: true }
          : {}),
      }));
    return [...local, ...this.hostedRoutines.list()];
  }

  /**
   * Where a routine that names no runner goes: hosted on the hosted bot when
   * the server keeps routines; local everywhere else, as always.
   */
  /**
   * The hosted bot once its routines moved to the server, or while the server
   * keeps them: every routine there is hosted.
   */
  hostedOnly(): boolean {
    return (
      this.platform === "web-host" &&
      (this.hostedRoutines.capableNow() || readMigrationMarker() != null)
    );
  }

  defaultRoutineRunner(): RoutineRunner {
    return this.hostedRoutinesOffered() ? "hosted" : "local";
  }

  /**
   * Whether this app keeps routines on the server at all: only the hosted
   * computer does. The desktop app's routines are local, always.
   */
  hostedRoutinesOffered(): boolean {
    return this.platform === "web-host" && this.hostedRoutines.capableNow();
  }

  /** The form previews this verdict. Creating always checks again. */
  routineCreateLimited(
    model = newRoutineModel(null, undefined)
  ): false | Promise<boolean> {
    return (
      this.platform !== "web-host" &&
      routineOverFreeLimit(
        abacusPlanTier(cachedAbacusAccount()),
        model,
        countLocalRoutines
      ) &&
      confirmFreeLimit("routines").then(
        (free) => free && countLocalRoutines() >= 1
      )
    );
  }

  /**
   * The one create path, for the `cronjob` tool, the Routines form and a
   * bot's own forms: local into this computer's store, or hosted on the
   * server, by the input's runner or this app's default. A hosted refusal
   * (a free plan, say) throws HostedRoutineRefusal.
   */
  async createRoutine(
    input: RoutineCreateInput,
    id?: string,
    options: {
      /** The agent asked for it (the cronjob tool), not the user's own form. */
      byAgent?: boolean;
      runAtText?: string | null;
      /** The model of the chat that asked for it. */
      chatModel?: string | null;
      /** The chat it was made from: its reports go there. */
      originSessionId?: string | null;
    } = {}
  ): Promise<CreatedRoutine> {
    if (this.platform === "web-host" && onFreePlan(await fetchAbacusAccount()))
      throw new HostedRoutineRefusal("plan_limit", { limit: 0 });
    // A hosted bot whose routines run on the server has no other scheduler:
    // a local one there would never fire, and would sidestep the plan.
    // The desktop app keeps every routine local, whatever was asked.
    const runner =
      this.platform !== "web-host"
        ? "local"
        : this.hostedOnly()
          ? "hosted"
          : (input.runner ?? this.defaultRoutineRunner());
    if (runner === "hosted") {
      // An old server keeps none: said as a refusal, never quietly made local.
      if (!(await this.hostedRoutines.capability()))
        throw new HostedRoutineRefusal("unavailable");
      const kind =
        input.kind ??
        (input.reminderText != null
          ? "reminder"
          : input.watchUrl != null
            ? "watch"
            : input.webhook === true &&
                (input.schedule ?? "").length === 0 &&
                input.runAt == null
              ? "event"
              : "task");
      const prompt = input.prompt.trim();
      return this.hostedRoutines.create({
        kind,
        name: (input.name ?? "").trim() || prompt.slice(0, 60),
        ...(kind === "reminder"
          ? { reminderText: input.reminderText ?? prompt }
          : { prompt }),
        cron: (input.schedule ?? "").trim() || null,
        // The user's own words for a moment go as written (wall time in the zone).
        at: options.runAtText ?? input.runAt ?? null,
        timezone: input.timezone ?? null,
        notify: input.notify,
        delivery: input.delivery ?? "default",
        sources: input.sources ?? [],
        reads: input.reads ?? [],
        ownerBotId: input.botId ?? null,
        watchUrl: input.watchUrl ?? null,
        // A webhook goes with the schedule too: both fire it.
        ...(kind === "event" || (input.webhook === true && kind !== "reminder")
          ? { event: { source: "webhook" as const } }
          : {}),
        // Only the agent is ever named (the server refuses "user" from a bot key).
        ...(options.byAgent === true ? { createdBy: "agent" as const } : {}),
        // The caller's id when it gave one (an optimistic insert), so a retry
        // of the same create is the same routine.
        idempotencyKey: id ?? randomUUID(),
      });
    }
    const model = newRoutineModel(
      input.botId == null ? null : getBot(input.botId)?.model,
      options.chatModel
    );
    // Keep the first count and insert synchronous so concurrent creates
    // cannot both see an empty store.
    const limit = this.routineCreateLimited(model);
    if (limit && (await limit)) {
      reportFunnelStep("ab_limit", "routines");
      throw new HostedRoutineRefusal("plan_limit", { freeLimit: "routines" });
    }
    const job = createJob(
      {
        ...input,
        model,
        originSessionId: options.originSessionId ?? null,
      },
      id
    );
    this.emitEvent({
      type: "cronjobs-updated",
      emittedAt: new Date().toISOString(),
    });
    // The public URL should exist moments after Create, not on the next tick.
    if (job.webhookToken != null) this.webhookRelay.refreshNow();
    return job;
  }

  async updateRoutine(
    id: string,
    changes: RoutineUpdateInput
  ): Promise<Routine | null> {
    if (isHostedRoutineId(id)) {
      const { enabled, ...rest } = changes;
      let routine =
        rest.name != null ||
        rest.prompt != null ||
        rest.schedule != null ||
        rest.runAt != null
          ? await this.hostedRoutines.update(id, {
              ...(rest.name != null ? { name: rest.name } : {}),
              ...(rest.prompt != null ? { prompt: rest.prompt } : {}),
              ...(rest.schedule != null ? { cron: rest.schedule } : {}),
              ...(rest.runAt != null ? { at: rest.runAt } : {}),
            })
          : null;
      if (enabled != null)
        routine = await this.hostedRoutines.setEnabled(id, enabled);
      return routine;
    }
    return this.updateLocalRoutine(id, changes);
  }

  private updateLocalRoutine(id: string, changes: RoutineUpdateInput): Routine {
    const before = getJob(id);
    const was = before == null ? null : this.routineHome(before);
    const job = updateJob(id, changes);
    // Its runs and notes are its memory: they go where the routine goes.
    if (was != null) reclaimRoutineRecords(was, this.routineHome(job));
    this.emitEvent({
      type: "cronjobs-updated",
      emittedAt: new Date().toISOString(),
    });
    if (job.webhookToken != null) this.webhookRelay.refreshNow();
    return job;
  }

  async removeRoutine(id: string): Promise<void> {
    if (isHostedRoutineId(id)) {
      await this.hostedRoutines.remove(id);
      return;
    }
    const job = getJob(id);
    removeJob(id);
    try {
      await Promise.allSettled(this.routineRunStarts.get(id) ?? []);
      const runs = this.agentSessionManagerService.listByRoutine(id);
      // A run without a project uses the routine folder as its cwd. Windows
      // refuses to remove it until the agent process has closed.
      await Promise.all(
        runs.map((run) =>
          this.agentManagerService.stopSessionAndWait(run.workspaceId, run.id)
        )
      );
      for (const run of runs) {
        this.routineRunText.delete(run.id);
        this.routineRunLast.delete(run.id);
        this.removeAgentSession(run.workspaceId, run.id);
      }

      // Both homes: the records moved if the routine was given a project later.
      await removeRoutineDir(routineDir(id));
      if (job != null) {
        const home = this.routineHome(job);
        if (home !== routineDir(id)) await removeRoutineDir(home);
      }
    } finally {
      // The job was removed even if file cleanup failed; refresh the list.
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
    }
  }

  /** Each routine run's fire (routine and moment), for its sends; the latest few. */
  private readonly routineFires = new Map<string, string>();

  private noteRoutineFire(sessionId: string, fire: string): void {
    this.routineFires.set(sessionId, fire);
    for (const key of this.routineFires.keys()) {
      if (this.routineFires.size <= ROUTINE_FIRES_KEPT) break;
      this.routineFires.delete(key);
    }
  }

  /**
   * Fire a routine. Every fire is a fresh session with the routine's prompt,
   * stamped with the routine so it lists as one of its runs. A bot's routine
   * runs the same way with the bot's voice folded into the prompt.
   */
  async runRoutine(
    jobId: string,
    trigger: CronTrigger,
    payload: string | null = null,
    /** The scheduled moment this run claimed, for a scheduler's fire. */
    fire: SlotFire | null = null
  ): Promise<RoutineRunStart> {
    // A hosted routine runs on the server's side; this asks it to, now.
    if (isHostedRoutineId(jobId)) {
      try {
        await this.hostedRoutines.runNow(jobId);
        return "started";
      } catch {
        return "failed";
      }
    }
    const start = this.startRoutineRun(jobId, trigger, payload, fire);
    const pending =
      this.routineRunStarts.get(jobId) ?? new Set<Promise<RoutineRunStart>>();
    pending.add(start);
    this.routineRunStarts.set(jobId, pending);
    try {
      return await start;
    } finally {
      pending.delete(start);
      if (pending.size === 0) this.routineRunStarts.delete(jobId);
    }
  }

  private async startRoutineRun(
    jobId: string,
    trigger: CronTrigger,
    payload: string | null,
    fire: SlotFire | null = null
  ): Promise<RoutineRunStart> {
    const job = getJob(jobId);
    if (job == null) return "skipped";
    // One id for this attempt, whichever way it ends: a scheduled fire's
    // was claimed with its slot before this run began.
    const attemptId = fire?.attemptId ?? mintAttemptId();
    // A watched site is checked first, with no model call: a scheduled fire
    // runs only when it went down or came back, and records nothing otherwise.
    // A make-up of a cut-off run always goes: that run had news to tell.
    let siteCheck: SiteCheck | undefined;
    if (job.uptimeUrl != null) {
      const checked = await this.checkRoutineSite(job.id, job.uptimeUrl);
      const scheduled = trigger === "schedule" || trigger === "catch-up";
      if (scheduled && checked?.change == null) return "skipped";
      siteCheck = checked ?? undefined;
    }
    // A GitHub routine whose repo the watcher reads: a scheduled fire runs
    // only when the watcher found news of its kinds since the routine last
    // ran (that news already ran it at once), and records nothing otherwise.
    // When the watcher cannot read GitHub, the schedule runs as it always did.
    const githubOn = job.githubOn ?? [];
    if (
      githubOn.length > 0 &&
      (trigger === "schedule" || trigger === "catch-up")
    ) {
      const repo = await this.githubRepoOfWorkspace(job.workspaceId);
      if (
        repo != null &&
        this.githubWatchReads(repo) &&
        !this.githubWatchStore.foundSince(
          repo,
          githubOn,
          job.lastRunAt ?? job.createdAt
        )
      )
        return "skipped";
    }
    // Signed out, with no other key: every run would fail and pause the
    // routine, three at a time, in silence.
    if (
      !Object.values(readSettings().apiKeys ?? {}).some(
        (key) => (key ?? "").trim().length > 0
      )
    ) {
      recordRun(jobId, "skipped: signed out", trigger, {
        id: attemptId,
        kind: "skipped",
      });
      this.statusBoard.routineStopped(
        jobId,
        "signed-out",
        this.routineDetail(job)
      );
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      return "skipped";
    }

    // Out of credits the fire skips before any session or model call. A
    // person who pressed Run gets the wall's own card, in the run they opened.
    if (
      trigger !== "manual" &&
      trigger !== "create" &&
      (await this.routineAtCreditWall(job))
    ) {
      recordRun(jobId, ROUTINE_RESULTS.skippedCredits, trigger, {
        id: attemptId,
        kind: "skipped-credits",
      });
      this.holdRoutinesForCredits(jobId);
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      return "skipped";
    }

    // Its results have nowhere to go: a run would bill for nothing. Someone
    // pressing Run asked for it, so that one goes.
    if (trigger !== "manual" && this.routineLinkDown(job)) {
      recordRun(jobId, ROUTINE_RESULTS.skippedLink, trigger, {
        id: attemptId,
        kind: "skipped-link",
      });
      this.markRoutineLinkLost(job);
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      return "skipped";
    }

    // Its job cannot start without an account the user has not connected: a
    // run would bill for saying so again. Someone pressing Run asked for it.
    const missing =
      trigger === "manual" ? null : await this.routineMissingAccount(job);
    if (missing != null) {
      recordRun(jobId, ROUTINE_RESULTS.skippedAccount, trigger, {
        id: attemptId,
        kind: "skipped-account",
      });
      this.statusBoard.routineStopped(jobId, "needs-account", {
        ...this.routineDetail(job),
        account: missing.name,
        accountId: missing.id,
      });
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      return "skipped";
    }

    // One run at a time, or a five-minute routine whose runs take eight stacks.
    if (hasRunInFlight(this.listRoutineRuns(jobId))) {
      recordRun(jobId, ROUTINE_RESULTS.skipped, trigger, {
        id: attemptId,
        kind: "skipped",
      });
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      return "skipped";
    }

    const workspaces = this.workspaceService.getWorkspaces();
    // A routine made against a real project runs there, records included;
    // every other runs in its own folder.
    const project = this.routineProject(job);
    const target = project?.id ?? (await this.ensureRoutineWorkspace(job.id));
    // A deletion may have happened while the routine workspace was opening.
    if (getJob(jobId) == null) return "skipped";
    const home = this.routineHome(job);
    const stray = this.strayRoutineHome(job);
    if (stray != null) reclaimRoutineRecords(stray, home);

    const fireKey = `${jobId}@${fire?.slot ?? attemptId}`;
    const lastRun = readLastRoutineRun(home);
    const prompt = this.withBotVoice(
      job,
      buildRoutineFirePrompt(job, trigger, payload, {
        endsOnAction: nextStepOn(),
        ...(this.deliversRoutineReports()
          ? { deliveredTo: this.reportDestination(job) }
          : {}),
        ...(siteCheck != null ? { siteCheck } : {}),
        // The moment a scheduler fire stands for: a late one is told which.
        ...(fire != null ? { slot: fire.slot } : {}),
        dir: home,
        // The project when there is one; the run's cwd is that folder and its
        // records sit inside it. Otherwise the routine's own folder is both.
        workingDirectory: project?.path ?? routineDir(job.id),
        notes: routineNotes(
          home,
          job.id,
          project == null ? null : { path: project.path, since: job.createdAt }
        ),
        runs: countRoutineRuns(home),
        lastRun,
        ...(trigger === "agent" && this.routineEditorWords.has(jobId)
          ? { userWords: this.routineEditorWords.get(jobId) }
          : {}),
        workspaces: workspaces
          .filter(
            (entry) => entry.status !== "deleted" && entry.kind !== "routine"
          )
          .map((entry) => entry.path),
        ...(trigger === "interrupted"
          ? {
              sent: this.outwardSoFar(
                fireKey,
                lastRun?.outcome === "interrupted" ? lastRun.sessionId : null
              ),
            }
          : {}),
      })
    );

    if (target == null) {
      recordRun(jobId, ROUTINE_RESULTS.noWorkspace, trigger, {
        id: attemptId,
        kind: "no-workspace",
      });
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      return "failed";
    }

    // Stamped so it lists as a run and the renderer shows it read-only.
    const session = this.agentSessionManagerService.create(
      target,
      job.id,
      null,
      trigger
    );
    this.emitEvent({
      type: "local-cli-session-created",
      workspaceId: target,
      sessionId: session.id,
      session,
      emittedAt: new Date().toISOString(),
    });
    this.updateAgentSessionLabel(target, session.id, `Routine: ${job.name}`);
    this.noteRoutineFire(session.id, fireKey);

    // Nobody is at the keyboard: a tool waiting for approval would wait until
    // the reaper fails the run, so it runs in the default mode, which never asks.
    const started = await this.startAgentSession({
      workspaceId: target,
      sessionId: session.id,
      mode: readDefaultAgentMode(),
    });

    // Deletion stops the session while startup is in flight.
    if (getJob(jobId) == null) return "skipped";

    if (!started.success) {
      this.agentSessionManagerService.setRunOutcome(session.id, "failed");
      recordRun(
        jobId,
        `${ROUTINE_RESULTS.startFailedPrefix}${started.error ?? "unknown"}`,
        trigger,
        { id: attemptId, kind: "start-failed", sessionId: session.id }
      );
      this.emitEvent({
        type: "cronjobs-updated",
        emittedAt: new Date().toISOString(),
      });
      this.pauseIfFailingRepeatedly(jobId);
      return "failed";
    }

    // Earlier runs' text is kept until now, for a failure that lands late.
    for (const run of this.listRoutineRuns(jobId)) {
      this.routineRunText.delete(run.sessionId);
      this.routineRunLast.delete(run.sessionId);
    }
    // Seeded now so a run that never says a word still gets its file.
    this.routineRunText.set(session.id, []);
    this.sendAgentMessage({
      workspaceId: target,
      sessionId: session.id,
      message: prompt,
      userText: { routineFire: true },
    });
    recordRun(jobId, startedResult(session.id), trigger, {
      id: attemptId,
      kind: "started",
      sessionId: session.id,
    });
    this.emitEvent({
      type: "cronjobs-updated",
      emittedAt: new Date().toISOString(),
    });

    return "started";
  }

  approveBuiltinForSession(server: BuiltinPermissionScope): void {
    this.builtinToolPermissions.approveForSession(server);
  }

  getRuntimeMcpPathForSpawn(
    mode: McpMode,
    sessionId?: string
  ): Promise<string> {
    return this.builtinMcpLifecycle.getRuntimeMcpPathForSpawn(mode, sessionId);
  }

  getRuntimeAgentConfigPathForSpawn(mode: McpMode): string | null {
    return this.builtinMcpLifecycle.getRuntimeAgentConfigPathForSpawn(mode);
  }

  getMetadata(_request?: WorkspaceMetadataRequest): WorkspaceMetadataSnapshot {
    return {
      workspaces: this.workspaceService.getWorkspaces(),
      activeWorkspaceId: this.workspaceService.getActiveWorkspaceId(),
      materialIconsBasePath: null,
      lastUpdatedAt: new Date().toISOString(),
    };
  }

  getGitState(): GitStateSnapshot {
    return this.workspaceRuntimeService.getGitState();
  }

  /** The local path `getGitState` was computed for (the gitState table). */
  gitStateWorkspacePath(): string | null {
    return this.workspaceRuntimeService.getSnapshot().workspacePath;
  }

  getFileTreeRoot(): FileTreeRootSnapshot {
    return this.workspaceRuntimeService.getFileTreeRoot();
  }

  private emitEvent(event: IpcEvent): void {
    this.eventDispatcher?.(event);
  }

  async buildAdditionalConfigEnv(
    mode: McpMode,
    sessionId?: string
  ): Promise<Record<string, string>> {
    // Every spawn passes here: the agent finds memory already moved, bots named.
    await this.memoryMigration;
    let runtimeMcpPath: string | null = null;
    try {
      // Writing the runtime MCP file also starts the built-in servers, which
      // must be listening before the agent connects.
      runtimeMcpPath = await this.getRuntimeMcpPathForSpawn(mode, sessionId);
    } catch (err) {
      console.error("[mcp] failed to write runtime mcp config:", err);
    }
    // A hosted agent always gets a list from here, never the user's raw file.
    if (runtimeMcpPath == null && this.platform === "web-host")
      runtimeMcpPath = this.mcpConfigService.writeEmptyRuntimeMcp(mode);
    const credits = creditSnapshot();
    return {
      // Set on every hosted agent: it then never reads the raw server file, and
      // "off" keeps extensions from disk out (hosted-local-tools.ts).
      ...(this.platform === "web-host"
        ? (await hostedLocalToolsRefusal(this.platform)) == null
          ? { [HOSTED_LOCAL_TOOLS_ENV]: "on" }
          : // Offline too, so pi's package manager fetches nothing.
            { [HOSTED_LOCAL_TOOLS_ENV]: "off", PI_OFFLINE: "1" }
        : {}),
      ...buildAgentConfigEnv(
        runtimeMcpPath,
        // The lifecycle owns whether there is a browser: on a web host, the
        // hosted Chromium; elsewhere the desktop's own views are always there.
        this.platform !== "web-host" ||
          this.builtinMcpLifecycle.isBrowserEnabled(),
        // Nobody is at a hosted run to give the yes the vault needs.
        this.vault != null &&
          !(sessionId != null && this.hostedRunSessions.has(sessionId))
      ),
      // The browser is the user's own Chrome: a step only they can do is
      // done there, not in a pane (channel.ts userBrowserPlace). A hosted
      // computer always uses its own Chromium. Read at spawn: a switch in
      // Settings applies to agents started after it.
      ...(this.platform !== "web-host" &&
      this.builtinMcpLifecycle.getBrowserStatus().engine === "chrome"
        ? { ABACUSAI_BOT_BROWSER: "chrome" }
        : {}),
      // A bot's chat carries the bot's identity; this process owns the registry.
      ...(sessionId != null
        ? this.botService.personaEnvForSession(sessionId)
        : {}),
      // The user's own conversations get the owner-only tools (saved travelers).
      ...(sessionId != null && this.isOwnerSession(sessionId)
        ? { ABACUSAI_BOT_AUDIENCE: "owner" }
        : {}),
      // A remote sender's chat answers in the sender's language, not the user's pick.
      ...(sessionId != null &&
      this.agentSessionManagerService.get(sessionId)?.owner?.role === "sender"
        ? { ABACUSAI_BOT_SENDER_CHAT: "1" }
        : {}),
      // Only a person on a chat app goes without the owner's data rules; channel
      // turns and bot asks are sender sessions the user reads.
      ...(sessionId != null &&
      isRemoteSenderOwner(this.agentSessionManagerService.get(sessionId)?.owner)
        ? { ABACUSAI_BOT_REMOTE_SENDER: "1" }
        : {}),
      // The reply fallback; read at spawn, so a UI change reaches the next session.
      ABACUSAI_BOT_LOCALE: this.appLanguage(),
      // Read once by the agent runtime and removed from its environment.
      ABACUSAI_BOT_CHECKOUT_TOKEN: this.checkoutToken,
      // Kept current afterwards by the `connectivity` command.
      ABACUSAI_BOT_CONNECTIVITY: this.connectivity.state,
      // Read at spawn: three offers passed over stop it for the next session.
      ...(nextStepOn() && !this.nextStepPassedOver()
        ? { ABACUSAI_BOT_NEXT_STEP_ASK: "1" }
        : {}),
      // Kept current afterwards by the `credit_balance` command.
      ...(credits != null
        ? { ABACUSAI_BOT_CREDITS: JSON.stringify(credits) }
        : {}),
      // Kept current afterwards by the `account_plan` command.
      ABACUSAI_BOT_PLAN: JSON.stringify(accountPlan()),
      // Kept current afterwards by the `credit_wall` command.
      ...(this.prefs != null
        ? {
            ABACUSAI_BOT_CREDIT_WALL: JSON.stringify(
              creditWallOf(this.prefs().get())
            ),
          }
        : {}),
      // A routine's run (a bot's routine, a hosted one) may wait out a long
      // outage; a turn a person sent waits ten minutes. The agent's spend
      // governor reads it too: the run's limits, credit budget and context cap.
      ...(sessionId != null &&
      (this.agentSessionManagerService.isRoutineSession(sessionId) ||
        this.hostedRunSessions.has(sessionId))
        ? { ABACUSAI_BOT_ROUTINE_RUN: "1" }
        : // Bot ownership includes the hosted phone lane, channels and bot asks.
          sessionId != null &&
            (this.agentSessionManagerService.isBotSession(sessionId) ||
              this.agentSessionManagerService.isChatAppSender(sessionId))
          ? { ABACUSAI_BOT_PHONE_RUN: "1" }
          : {}),
      // Nobody is in this chat: a routine's run, a bot answering a bot.
      ...(sessionId != null &&
      (this.agentSessionManagerService.isRoutineSession(sessionId) ||
        this.hostedRunSessions.has(sessionId) ||
        this.isBotAskSession(sessionId))
        ? { ABACUSAI_BOT_NOBODY_PRESENT: "1" }
        : {}),
      ...(sessionId != null ? this.laneEnv.get(sessionId) : undefined),
      // Whose chat this is, for memory: decided here and nowhere else.
      ...this.memoryEnvForSession(sessionId),
      // A run may use its own folder without the containment gate asking.
      ...this.routineFolderEnvForSession(sessionId),
      ...this.sponsoredRunEnvForSession(sessionId),
      // A person's chat in this app may change the apps they kept, in their
      // own folders: never a chat-app lane (anyone can message those).
      ...(sessionId != null &&
      this.platform === "electron" &&
      !this.laneChannels.has(sessionId) &&
      !this.agentSessionManagerService.isRoutineSession(sessionId) &&
      !this.hostedRunSessions.has(sessionId) &&
      !this.isBotAskSession(sessionId)
        ? { ABACUSAI_BOT_APP_FOLDERS: appFolders().join(path.delimiter) }
        : {}),
    };
  }

  /** One sentence of voice mode's reply in the cloud voice, on the user's key. */
  cloudSpeech(
    text: string,
    signal?: AbortSignal,
    voice?: VoiceName
  ): AsyncGenerator<CloudSpeech> {
    return cloudSpeech(
      text,
      credentialFor("ABACUS_API_KEY"),
      fetch,
      signal,
      voice
    );
  }

  /** One voice turn written down by Gemini, on the user's key (cloud hearing on). */
  cloudHearing(audio: Uint8Array, signal?: AbortSignal): Promise<CloudHeard> {
    return cloudHearing(audio, credentialFor("ABACUS_API_KEY"), fetch, signal);
  }

  /** One reply of voice mode's talker, on the user's key. */
  voiceTalk(
    input: VoiceTalkInput,
    signal?: AbortSignal
  ): AsyncGenerator<VoiceTalk> {
    // A voice stream can start while the talk request is still open.
    if (!signal?.aborted) preconnectMain(abacusRoutellmV1());
    return voiceTalk(input, credentialFor("ABACUS_API_KEY"), fetch, signal);
  }

  /** An accepted dictation, counted without its audio or text. */
  dictated(): void {
    reportSignal("dictation");
  }

  /** The user's language for dictation: the reply-language resolver's answer and the app's tag. */
  dictationLanguage(): DictationLanguage {
    const locale = this.appLanguage();
    return {
      name: resolveReplyLanguage(readUserLanguage(), locale).name,
      locale,
    };
  }

  /** The app's language tag, the OS's while the user has not picked one; the UI resolves the same way. */
  private appLanguage(): string {
    return appLanguage(this.prefs?.().get().language).tag;
  }

  /**
   * Where this computer says its user is. A hosted server's region is its
   * data centre's, not the user's, so it names none.
   */
  private computerRegion(): string | null {
    if (
      this.platform !== "electron" ||
      import.meta.env.ABACUS_WEB_HOST === true
    )
      return null;
    return formatRegion(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      app.getLocaleCountryCode()
    );
  }

  /**
   * A session onboarding opened on the house, or a routine run, which is its
   * bot's work: sponsored while the bot's runs are.
   */
  private sponsoredRunEnvForSession(
    sessionId: string | undefined
  ): Record<string, string> {
    if (sessionId == null) return {};
    const own = this.agentSessionManagerService.sponsoredUntil(sessionId);
    if (own != null) return sponsoredRunEnvUntil(own);
    const routineId =
      this.agentSessionManagerService.get(sessionId)?.routineId ?? null;
    const botId = routineId != null ? (getJob(routineId)?.botId ?? null) : null;
    return botId == null ? {} : this.botService.sponsoredRunEnvForBot(botId);
  }

  /**
   * What a run may reach outside its working directory: its own folder and
   * every workspace. A run already has full permissions; this stops the model
   * believing it is fenced in and declining to write its notes.
   */
  /** What the session's agent may load and keep in memory (services/memory/memory-env.ts). */
  private memoryEnvForSession(
    sessionId: string | undefined
  ): Record<string, string> {
    const memoryOn = isToolsetEnabled("memory", readToolsetPreferences());
    const record =
      sessionId != null ? this.agentSessionManagerService.get(sessionId) : null;
    if (sessionId == null || record == null)
      return memoryEnv({
        memoryOn,
        chatAppSender: false,
        owner: null,
        nobodyPresent: false,
        routine: null,
        bot: null,
        folder: null,
      });
    const bot =
      record.owner != null
        ? getBot(record.owner.botId)
        : botForSession(sessionId);
    const job = record.routineId != null ? getJob(record.routineId) : null;
    const folder = this.realProject(record.workspaceId);
    const label = this.workspaceService
      .getWorkspaces()
      .find((entry) => entry.id === record.workspaceId)?.label;
    return memoryEnv({
      memoryOn,
      chatAppSender: this.agentSessionManagerService.isChatAppSender(sessionId),
      owner: record.owner ?? null,
      nobodyPresent:
        this.agentSessionManagerService.isRoutineSession(sessionId) ||
        this.hostedRunSessions.has(sessionId) ||
        this.isBotAskSession(sessionId),
      routine:
        job != null
          ? {
              id: job.id,
              name: job.name,
              folder: this.routineProject(job)?.path ?? null,
            }
          : null,
      bot: bot != null ? { id: bot.id, name: bot.name } : null,
      folder:
        folder != null
          ? { path: folder.path, name: label ?? path.basename(folder.path) }
          : null,
    });
  }

  private routineFolderEnvForSession(
    sessionId: string | undefined
  ): Record<string, string> {
    if (sessionId == null) return {};
    const routineId =
      this.agentSessionManagerService.get(sessionId)?.routineId ?? null;
    if (routineId == null) return {};

    const job = getJob(routineId);
    const paths = [
      job != null ? this.routineHome(job) : routineDir(routineId),
      ...this.workspaceService
        .getWorkspaces()
        .filter((entry) => entry.status !== "deleted")
        .map((entry) => entry.path),
    ];

    return {
      ABACUSAI_BOT_ALLOWED_PATHS: [...new Set(paths)].join(path.delimiter),
    };
  }

  /** Agent env for the sessions host lanes keep, by session id. */
  private readonly laneEnv = new Map<string, Record<string, string>>();
  /** What the chat behind each host lane's session can do, by session id. */
  private readonly laneChannels = new Map<string, ChannelCapabilities>();
  private readonly agentEventListeners = new Set<
    (sessionId: string, payload: DesktopEvent) => void
  >();

  /**
   * The session a host lane (the hosted phone loop) keeps for good, in the
   * bot workspace, spawned with `env` on top of the usual.
   */
  async openLaneSession(
    lane: string,
    env: Record<string, string>,
    mode: AgentMode,
    channel: ChannelCapabilities
  ): Promise<{ workspaceId: string; sessionId: string }> {
    const workspaceId = await this.ensureDefaultWorkspace();
    if (workspaceId == null) throw new Error("No workspace for the lane.");
    const session = this.agentSessionManagerService.laneSession(
      lane,
      workspaceId,
      mode
    );
    this.laneEnv.set(session.id, env);
    this.laneChannels.set(session.id, channel);
    return { workspaceId: session.workspaceId, sessionId: session.id };
  }

  /** Web-host start: looks up the Chromium once, then in the background while there is none. */
  prepareHostedBrowser(): Promise<boolean> {
    return this.hostedChromium.prepare();
  }

  /** Every session's agent events, past the post-Stop filter. */
  onAgentEvent(
    listener: (sessionId: string, payload: DesktopEvent) => void
  ): () => void {
    this.agentEventListeners.add(listener);
    return () => {
      this.agentEventListeners.delete(listener);
    };
  }

  /** Backend roster with live readiness, for the Terminal & Processes pane. */
  getExecBackendState(): {
    selected: BackendId;
    effective: BackendId;
    statuses: BackendStatus[];
  } {
    const stored = readExecBackend() ?? "local";

    return {
      selected: stored,
      // Differs from selected when the chosen backend stopped being usable.
      effective: resolveBackend(stored),
      statuses: backendStatuses(),
    };
  }

  /**
   * The roster, once what takes a process to learn is known (WSL's
   * distributions, asked of the registry off the main thread).
   */
  async terminalShellState(): Promise<TerminalShellState> {
    await learnTerminalShells();
    return this.getTerminalShellState();
  }

  /** The shell roster for the settings pane and the terminal panel's `+` menu. */
  getTerminalShellState(): TerminalShellState {
    const selected = preferredTerminalShell();

    return {
      selected,
      effective: effectiveTerminalShell(selected),
      statuses: terminalShellStatuses(),
    };
  }

  /**
   * Store a pick. Called by the settings row and by the `+` menu alike: the
   * shell someone opened last is the one an automatically opened terminal
   * should come back with.
   */
  setTerminalShell(shell: TerminalShellId): TerminalShellState {
    const previous = preferredTerminalShell();
    setTerminalShell(shell);
    const state = this.getTerminalShellState();
    if (state.selected !== previous) {
      this.emitEvent({
        type: "exec-backend",
        backend: readExecBackend() ?? "local",
        emittedAt: new Date().toISOString(),
      });
    }
    return state;
  }

  getNotificationSettings(): NotificationSettings {
    return readNotificationSettings();
  }

  setNotificationSettings(next: NotificationSettings): NotificationSettings {
    return setNotificationSettings(next);
  }

  getDefaultAgentMode(): DefaultAgentMode {
    return readDefaultAgentMode();
  }

  /** Whether Auto is worth offering here: probed once, by the agent. */
  getSandboxSupport(): Promise<SandboxSupport> {
    return this.sandboxProbeService.support();
  }

  /** Read back, not echoed: a failed write must not show as the new mode. */
  setDefaultAgentMode(mode: DefaultAgentMode): DefaultAgentMode {
    setDefaultAgentMode(mode);

    return readDefaultAgentMode();
  }

  setExecBackend(backend: BackendId): {
    selected: BackendId;
    effective: BackendId;
    statuses: BackendStatus[];
  } {
    // The user may have just installed Docker in order to pick it.
    clearBackendProbeCache();
    const previous = readExecBackend() ?? "local";
    setExecBackend(backend);
    const state = this.getExecBackendState();
    if (state.selected !== previous) {
      this.emitEvent({
        type: "exec-backend",
        backend: state.selected,
        emittedAt: new Date().toISOString(),
      });
    }
    return state;
  }

  listConnectedSites(): Promise<ConnectedSite[]> {
    assertHostCapability(this.platform, "browser.sites");
    return this.connectedSites.list();
  }

  /**
   * The built-in browser showed a sign-in page (the user's own browsing or a
   * bot's) or came back from one: the site is listed, so its rule applies.
   */
  noteBrowserSignIn(url: string): void {
    if (this.platform === "electron") this.connectedSites.add(url);
  }

  /** "goindigo.in" or a URL; the list, with it, once it holds cookies there. */
  addConnectedSite(site: string): Promise<ConnectedSite[]> {
    assertHostCapability(this.platform, "browser.sites");
    if (this.connectedSites.add(site) == null)
      throw new ORPCError("BAD_REQUEST", {
        message: `"${site}" is not a website address.`,
        data: { userFacing: true },
      });
    return this.connectedSites.list();
  }

  setConnectedSitePolicy(
    site: string,
    policy: ConnectedSitePolicy
  ): Promise<ConnectedSite[]> {
    assertHostCapability(this.platform, "browser.sites");
    this.connectedSites.setPolicy(site, policy);
    return this.connectedSites.list();
  }

  async signOutConnectedSite(site: string): Promise<ConnectedSite[]> {
    assertHostCapability(this.platform, "browser.sites");
    await this.connectedSites.signOut(site);
    return this.connectedSites.list();
  }

  listBrowserProfiles(): ReturnType<BrowserProfilesService["listProfiles"]> {
    assertHostCapability(this.platform, "browser.profiles");
    return this.browserProfilesService.listProfiles();
  }

  refreshBrowserProfiles(): ReturnType<
    BrowserProfilesService["refreshProfiles"]
  > {
    assertHostCapability(this.platform, "browser.profiles");
    return this.browserProfilesService.refreshProfiles();
  }

  async importBrowserProfile(
    profileId: string
  ): ReturnType<BrowserProfilesService["importProfile"]> {
    assertHostCapability(this.platform, "browser.profiles");
    const result = await this.browserProfilesService.importProfile(profileId);
    // Fresh copies of the user's Chrome sign-ins: listed again for the rules.
    if (result.success && result.partition.length > 0)
      await this.connectedSites.profileImported(result.partition);
    return result;
  }

  /** The imported Chrome profile (partition) tab `pageId` uses, if any. */
  private importedPartition(pageId?: number): string | undefined {
    return importedPartitionForTab(
      this.builtinMcpLifecycle.getBrowserEngine(),
      pageId,
      (id) => this.browserRuntime?.importedPartitionOf(id) ?? null
    );
  }

  clearImportedBrowserProfile(
    profileId: string
  ): ReturnType<BrowserProfilesService["clearImportedProfile"]> {
    assertHostCapability(this.platform, "browser.profiles");
    return this.browserProfilesService.clearImportedProfile(profileId);
  }
}
