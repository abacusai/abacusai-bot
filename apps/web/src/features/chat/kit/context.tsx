import type { AgentMode } from "@abacus-ai/contract/agent-types";
import type { BillingPlan } from "@abacus-ai/contract/billing-plan";
import type { SuccessPitchOffer } from "@abacus-ai/contract/success-pitch";
/**
 * The thread view's context: the session, the runtime, the skin and the
 * route-provided pieces (spec 02 §2 `ChatViewProps`). Widgets the kit
 * dispatches (`createChatUI` binds them once at module scope) read what they
 * need here instead of through props.
 */
import type { UIMessage } from "@tanstack/ai-client";
import { createContext, use, type ReactNode } from "react";

import type { TurnDeliverable } from "#renderer/lib/bot-turns/deliverables";
import type { ComposerCommand } from "#renderer/lib/chat-commands";

import type { SubmissionEnvelope } from "../runtime/admission";
import type { ChatRuntime } from "../runtime/runtime";
import type { ThreadSession } from "../runtime/session";
import type {
  PermissionDescriptor,
  SkillMetadata,
} from "../store/thread-store";

interface ModelGroupItem {
  id: string;
  label: string;
  description?: string;
  /** App default's row: the model it resolves to, by id. */
  resolves?: string;
  /** Not in the account's plan: greyed, and choosing it upgrades instead. */
  locked?: { label: string; onSelect(): void };
}

export interface ModelGroup {
  id: string;
  label: string;
  items: ModelGroupItem[];
  /** "Connect OpenRouter", shown when the provider is not configured. */
  connect?: { label: string; onSelect(): void };
}

/**
 * The model chip's binding (03-bots §24.2 amendment: nullable). `null` is
 * "App default"; `label` is then the resolved default's name.
 */
export interface ModelChipBinding {
  setup?: import("#renderer/components/model-setup/types").ModelSetupBinding;
  onConfigureProviders?(): void;
  /** Free accounts only: the picker offers the top models behind an upgrade. */
  onUpgrade?(): void;
  /** Free accounts on another provider's model: the chat offers RouteLLM. */
  otherProvider?: {
    model: string;
    provider: string;
    free: boolean;
    onSwitch(): void;
  };
  /**
   * A paying plan's chat on its low-cost router: the composer offers the
   * plan's top models (top-model-hint.tsx). `tier` is the plan's.
   */
  topModels?: { tier: string };
  value: string | null;
  label: string;
  /** App default's model by id, while `value` is null: whose mark and provider the chip shows. */
  resolved?: string | null;
  /** The chat's pinned model, which no connected provider lists now. */
  unavailable?: boolean;
  onChange(id: string | null): void;
  groups: ModelGroup[];
  layoutId?: string;
}

export interface MentionSource {
  search(query: string): Promise<string[]>;
}

export interface ComposerConfig {
  mode: "full" | "mini";
  availableModes?: AgentMode[];
  defaultMode?: AgentMode;
  blocked?: "no-model" | "loading" | "error";
  onBlocked?: () => void;
  history?: { list(): Promise<string[]>; add(text: string): Promise<void> };
  onSubmitEnvelope?: (envelope: SubmissionEnvelope) => Promise<void>;
  /** Host-owned dictation preview; recording is a later slice. */
  dictating?: boolean;
  readOnly?: { reason: ReactNode; action?: ReactNode };
  placeholder: string;
  /** Folder for pasted files; null disables paste-to-file. */
  attachmentsBase: string | null;
  attachmentContext?: import("../runtime/host-actions").ResolveAttachmentContext;
  showModeChip: boolean;
  model: ModelChipBinding | null;
  /** The user's own chat: the ring of how full it is, beside the model picker. */
  /** The chat whose ring shows, and the model it is set to (`provider/id`). */
  contextRing?: {
    workspaceId: string;
    sessionId: string;
    model?: string | null;
  };
  mentions?: MentionSource;
  /**
   * The + menu's Add connectors: `panel` opens beside the button, `overlay`
   * stays mounted past it (a token form's dialog closes the panel).
   */
  connectors?: { panel: ReactNode; overlay: ReactNode };
  /** The surface's `/` commands, beside the composer's own. */
  commands?: readonly ComposerCommand[];
  /** Query-backed disk skills, used until a nonempty live list arrives. */
  skillsBaseline?: readonly SkillMetadata[];
  /** Apply the free router before replaying a dead turn. */
  onResumeOnFreePool?(): Promise<void>;
  /** Start a fresh chat beside this one (a conversation outgrew the model). */
  onNewChat?(): void;
  /**
   * Move the chat onto `model` before replaying a dead turn on it. In the
   * view, a chat with messages asks first (model-switch-guard.tsx):
   * "new-chat" or "cancelled" means this chat did not move, so nothing is
   * replayed here.
   */
  onResumeOnModel?(model: string): Promise<void | "new-chat" | "cancelled">;
  /**
   * Move only this chat onto `model`, never the app's default: a bot's chat
   * moves its bot. Answers which of the two moved, or, in the view, that the
   * user took a new chat or cancelled instead (model-switch-guard.tsx).
   */
  onSwitchThisChat?(
    model: string
  ): Promise<"chat" | "bot" | "new-chat" | "cancelled">;
  /**
   * A new chat on `model` that starts from a summary of this one, which
   * keeps its own model (continue-chat.ts). With `prompt`, it is sent there
   * at once. Only a listed session chat has it.
   */
  onContinueInNewChat?(model: string, prompt?: string): Promise<void>;
  /** 03-bots §24.2: sent as `forwardedProps.mode` on every admission. */
  fixedMode?: AgentMode;
  /** Sessions: `agent.setMode` for a live runtime (the route knows the workspace). */
  setMode?: (mode: AgentMode) => Promise<void>;
  /** A new session with no runtime yet: mode and model go with the first send. */
  preStart?: boolean;
  pending?: boolean;
  /** The `db.sessions` turn column says busy (§4.4). */
  turnBusy?: boolean;
  /** The bot whose sound preferences apply to this composer. */
  botId?: string;
  /**
   * One short guess at the user's next message after a clean reply, shown
   * faintly in the empty box (next-suggestion.ts); absent where it is off.
   */
  suggestNext?(turn: { ask: string; reply: string }): Promise<string | null>;
  /** Called after the first send of an untitled session (§8.3). */
  onFirstSend?: (text: string) => void;
  /**
   * The surface carries `view-transition-name: composer` so the router's
   * route transition morphs it into the next page's composer (the bot start
   * name pill, the bot chat, the session start and workspace composers).
   * Exactly one such element may be mounted per page.
   */
  sharedElement?: boolean;
}

interface Activity {
  status: string | null;
  runningToolTitle: string | null;
  runningTools: number;
}

/** What `decorateMessage` sees besides the message (03-bots §11.3). */
export interface MessageDecorationContext {
  /** The thread's messages, in order (the host's list). */
  messages: readonly UIMessage[];
  index: number;
  /** A run is active on the thread. */
  runActive: boolean;
}

/**
 * A bot-skin message's route-provided additions (03-bots §11.3: silent
 * turns, reactions, deliverables, gap stamps, feedback). `hidden` drops the
 * message; `badge` sits on a user bubble's corner.
 */
export interface MessageDecoration {
  hidden?: boolean;
  before?: ReactNode;
  after?: ReactNode;
  badge?: ReactNode;
  actions?: ReactNode;
}

export interface ChatViewSlots {
  /** Bot skin only: pure visibility predicate, before transcript windowing. */
  isMessageHidden?: (
    message: UIMessage,
    context: MessageDecorationContext
  ) => boolean;
  /** Route-provided actions and decorations for each rendered message. */
  decorateMessage?: (
    message: UIMessage,
    context: MessageDecorationContext
  ) => MessageDecoration | null;
  empty?: ReactNode;
  banner?: ReactNode;
  /** 03-bots §24.2: scrolls with the transcript, above the first message. */
  header?: ReactNode;
  /** 03-bots §24: the wallpaper id painted behind the transcript; none when unset. */
  wallpaper?: string | null;
  /** Route-owned notice directly above the input, after send errors. */
  composerNotice?: ReactNode;
  /** Lives in the composer's toolbar row, between the chips (workspace, branch). */
  composerContext?: ReactNode;
  /** The tab that grows out of the composer's top edge (sessions: the tasks). */
  composerTasks?: ReactNode;
  /** The route's pieces after the last run's outcome (the Changes card, phase 4). */
  runTail?: ReactNode;
  /** The gallery's success pitch offer, previewed in place of the account's. */
  successPitchOffer?: SuccessPitchOffer;
  /** The gallery shows the deliverable offer without its caps, keeping no answer. */
  deliverableOfferPreview?: boolean;
  /** The gallery shows the "Send it to anyone" card without its once-per-chat rule, keeping no answer. */
  shareOfferPreview?: boolean;
  /** The gallery shows the retry offer on this model, without its caps. */
  retryOfferPreview?: { label: string; plan: string };
  /** The gallery shows the card under a reply for this model and plan. */
  topModelRetryPreview?: { label: string; plan: string };
  /** The gallery shows the free-model card on this plan, without the account or a retry. */
  freeModelDownPreview?: { billing: BillingPlan; first?: boolean };
  /** The gallery shows the line naming the top models under the latest reply. */
  topModelsNotePreview?: boolean;
  /** The gallery's top-model hint: these models, without the account, plan or caps. */
  topModelHintPreview?: { choices: Array<{ id: string; label: string }> };
  /** A turn's files as the route's deliverables card, opening the way it does. */
  renderDeliverables?: (items: readonly TurnDeliverable[]) => ReactNode;
  /** Route-owned actions beside the permission card (sessions §17.1). */
  permissionActions?: (descriptor: PermissionDescriptor) => ReactNode;
  typingCaption?: (activity: Activity) => ReactNode;
}

export interface ChatViewContextValue {
  threadId: string;
  skin: "bot" | "session";
  authorName?: string;
  session: ThreadSession;
  runtime: ChatRuntime;
  composer: ComposerConfig;
  slots: ChatViewSlots;
  workspaceRoot: string | null;
  onOpenFile?: (absPath: string) => void;
  onOpenSubagent?: (subagentRunId: string) => void;
  onOpenDiff?: (path: string, toolKey?: string) => void;
  /** This view is the focused thread (Mod+. stops only here). */
  focused: boolean;
  /** Bots: the canvas's "Also in the notch" note on approval cards (phase 6). */
  notchEnabled: boolean;
  /** Registry of tool parts rendering their own permission card (§6.2). */
  inline: InlineRegistry;
}

export interface InlineRegistry {
  register(key: string): () => void;
  has(key: string): boolean;
  subscribe(listener: () => void): () => void;
  /** The registered keys; a new set after every change (a snapshot). */
  keys(): ReadonlySet<string>;
}

export const createInlineRegistry = (): InlineRegistry => {
  const counts = new Map<string, number>();
  const listeners = new Set<() => void>();
  let snapshot: ReadonlySet<string> = new Set();
  const notify = () => {
    snapshot = new Set(counts.keys());
    for (const listener of listeners) listener();
  };
  return {
    register: (key) => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      notify();
      return () => {
        const next = (counts.get(key) ?? 1) - 1;
        if (next <= 0) counts.delete(key);
        else counts.set(key, next);
        notify();
      };
    },
    has: (key) => counts.has(key),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    keys: () => snapshot,
  };
};

const ChatViewContext = createContext<ChatViewContextValue | null>(null);

export const ChatViewProvider = ChatViewContext.Provider;

/** The enclosing view, or null outside one (the notch's `PermissionList`). */
export const useOptionalChatView = (): ChatViewContextValue | null =>
  use(ChatViewContext);

export const useChatView = (): ChatViewContextValue => {
  const value = use(ChatViewContext);
  if (value == null)
    throw new Error("chat: a chat widget rendered outside ChatView");
  return value;
};

/** The sub-agent a nested tool row belongs to (§5.5). */
const SubagentScopeContext = createContext<string | undefined>(undefined);
export const SubagentScope = SubagentScopeContext.Provider;
export const useSubagentScope = (): string | undefined =>
  use(SubagentScopeContext);
