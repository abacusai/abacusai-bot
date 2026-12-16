/**
 * Row types of the DB tables (spec 00 B.2), shared by main's feeds and the
 * renderer's collections, plus the wire protocol every table speaks (B.1).
 * Declared here in sub-slice A because the `db.*` contract names them; the
 * feeds that fill them are sub-slice B.
 */
import type { AgentMode } from "../agent-types";
import type { Bot } from "../bots";
import type {
  AgentSessionListItem,
  GitStateSnapshot,
  RoutineRunItem,
  SessionArtifact,
  SessionTurnPhase,
  WorkspaceListItem,
} from "../contracts";
import type {
  CreditThresholdCard,
  CreditThresholdMark,
} from "../credit-thresholds";
import type { DeliverableOfferCard } from "../deliverable-offer";
import type { NextStepCard } from "../next-step";
import type { RatingPromptCard } from "../rating-prompt";
import type { ResumeCardMark } from "../resume-card";
import type {
  RoutineCreditHold,
  RoutineListItem,
  RoutineRun,
} from "../routines";
import type { ShareOfferCard } from "../share";
import type { SiteReadyMark } from "../site-deploy";
import type { SuccessPitchCard, SuccessPitchMark } from "../success-pitch";
import type { TopModelHintCard } from "../top-model-hint";
import type { VoiceName } from "../voice";

/**
 * The account as main last read it when the credit wall was met: its plan
 * tier and the credits it showed left (null when the read carried none).
 * A later read on another plan, or with more left, is the account changed.
 */
export interface CreditWallMetOn {
  tier: string;
  remaining: number | null;
}

/** Random per main-process start; seqs compare only within one epoch. */
export type Epoch = string;

export type Change<Row, Key> =
  | { type: "insert"; key: Key; value: Row }
  /** Always the full row (`rowUpdateMode: "full"`). */
  | { type: "update"; key: Key; value: Row }
  | { type: "delete"; key: Key };

export type ChangeBatch<Row, Key> =
  /** The first yield of every `changes()` stream. */
  | { kind: "hello"; epoch: Epoch; seq: number }
  /** `seq` is the previous batch's plus one. */
  | { kind: "changes"; epoch: Epoch; seq: number; changes: Change<Row, Key>[] }
  /** "Your copy is invalid; re-snapshot." */
  | { kind: "reset"; epoch: Epoch; seq: number };

export interface TableSnapshot<Row> {
  epoch: Epoch;
  seq: number;
  rows: Row[];
}

/** Where a mutation's echo landed: the batch that carries it. */
export interface TablePosition<Key = string> {
  epoch: Epoch;
  seq: number;
  key: Key;
}

export type SessionRow = Omit<AgentSessionListItem, "worktreeOperationId"> & {
  turn: { phase: SessionTurnPhase; isBusy: boolean; updatedAt: string } | null;
  /**
   * The `operationId` of the `git.worktrees.materialize` that attached this
   * session's worktree (spec 04 §26.4 g), so a start page can reconcile
   * after a reload. Main always sets it (null when none); not writable.
   */
  worktreeOperationId?: string | null;
  /** Create-only input: the session onboarding opens first runs on the house. */
  sponsoredFirstRun?: boolean;
  /** Create-only input: the chat this one continues, and its summary. */
  continuation?: SessionContinuation;
};

/** A chat started from another on a top model: the summary its first message carries. */
export interface SessionContinuation {
  sessionId: string;
  summary: string;
}

export type BotRow = Bot & {
  /** Create-only input; main replaces this with sponsoredUntil in its echo. */
  sponsoredFirstRun?: boolean;
};

/** `recentRuns`: at most 500, newest first. */
export type RoutineRow = Omit<RoutineListItem, "runs"> & {
  recentRuns: RoutineRun[];
};

/**
 * A run session. `attemptId`: the `started`/`start-failed` history entry
 * with this session (null: none recorded). `result`: the latest follow-up's
 * result for that attempt (a timeout), else the attempt's own (spec 05
 * §31.5 f).
 */
export type RoutineRunRow = RoutineRunItem & {
  routineId: string;
  attemptId: string | null;
  result: string | null;
};

export type ArtifactRow = SessionArtifact;

/** One note in the memory folder. */
export interface MemoryRow {
  /** The note's path relative to the memory folder. */
  id: string;
  scope: "you" | "project" | "contact";
  /** The project's slug. */
  project: string | null;
  contact: string | null;
  name: string;
  description: string;
  type:
    | "profile"
    | "rule"
    | "preference"
    | "fact"
    | "decision"
    | "reference"
    | "status"
    | "card";
  body: string;
  /** YYYY-MM-DD */
  updated: string;
  by: "you" | "chat" | "routine" | "bot" | "contact" | "app";
  model: string | null;
  expires: string | null;
}

export type WorkspaceRow = WorkspaceListItem & { isActive: boolean };

/**
 * One checkout's git state (spec 04 §26.4 b), keyed by `checkoutKey`
 * (`shared/contract/checkout.ts`): the active workspace's primary checkout,
 * and every checkout with a live `git.watch`.
 */
export type GitStateRow = GitStateSnapshot & {
  workspaceId: string;
  checkoutKey: string;
  /** The directory the state was computed in (null: none, remote). */
  checkoutPath: string | null;
};

/**
 * The locales the app ships (renderer/locales/*.json; a shared test keeps the
 * two in step), in the order the old renderer's i18n lists them.
 */
export const SUPPORTED_LANGUAGES = [
  "en-US",
  "de-DE",
  "es-ES",
  "es-419",
  "fr-FR",
  "id-ID",
  "it-IT",
  "ja-JP",
  "ko-KR",
  "nl-NL",
  "pl-PL",
  "pt-BR",
  "tr-TR",
  "zh-CN",
  "zh-TW",
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number];

/**
 * A free account's turn stopped at the credit wall in the user's own chat:
 * which chat and when (main stamps it), and when the app asked again about it
 * after the user came back (once per wall).
 */
export interface WallReopenMark {
  sessionId: string;
  wallAt: number;
  askedAt: number | null;
}

/** The streak card under a reply: the local day and the reply it was for, and whether it was closed. */
export interface StreakNoteMark {
  day: string;
  replyId: string;
  closed: boolean;
}

export interface PrefsRow {
  id: "app";
  theme: "system" | "light" | "dark";
  /**
   * `"system"` (the default) follows the OS through `navigator.languages`;
   * an explicit code is the user's pick and stays, whatever the OS says
   * (spec 01 §9.2, §15.4).
   */
  language: "system" | SupportedLanguage;
  sidebar: {
    pinned: boolean;
    openSection: "bots" | "routines" | "sessions" | null;
  };
  pinned: { sessionIds: string[]; botIds: string[] };
  models: {
    selectedModelId: string | null;
    favoriteModelIds: string[];
    perWorkspace: Record<string, string | null>;
  };
  defaultMode: AgentMode;
  workspaceExpanded: Record<string, boolean>;
  lastPickedWorkspaceId: string | null;
  /** At most 5. */
  recentFolders: string[];
  creditsExhaustedAt: number | null;
  /** What the account read when the wall was met; see credit-wall.ts. */
  creditsExhaustedOn?: CreditWallMetOn | null;
  /** When the user chose the free models at the credit wall; see credit-wall.ts. */
  freeLaneChosenAt?: number | null;
  /** Routines waiting for credits; see RoutineCreditHold. */
  routineCreditHold?: RoutineCreditHold | null;
  /** Per account (creditAccountKey): the free grant's latest milestone, stamped by main. */
  creditThresholds?: Record<string, CreditThresholdMark>;
  /** Per account (creditAccountKey): the success pitch owed, stamped by main. */
  successPitch?: Record<string, SuccessPitchMark>;
  /** Per session: its latest site, stamped by main (site-deploy.ts). */
  siteReady?: Record<string, SiteReadyMark>;
  browserHomepage: string | null;
  showLinkPreviews?: boolean;
  /** Voice chat's turns written down by Gemini in the cloud (off by default: audio leaves the device). */
  voiceCloudHearing?: boolean;
  /** Voice mode's cloud voice (VOICE_NAMES); absent reads as Kore. */
  voiceName?: VoiceName;
  /** Absent reads as on. */
  githubIntegration?: boolean;
  /** The "your work is waiting" reminders; absent reads as on. */
  projectReminders?: boolean;
  onboardingStep: string | null;
  dismissals: {
    referralCardUntil: number | null;
    upsell: boolean;
    whatsappIntroAt: number | null;
    routeLlmNudges: number;
    routeLlmNudgeAt: number | null;
    routeLlmSwitched: boolean;
    newLookSeenAt: number | null;
    featureIntroSeen: string | null;
    /** A fresh install's first account read marked its feature seen. */
    freshIntroHandled: boolean;
    /** After an update, the first Install button was shown in the accent colour. */
    installAccentShown: boolean;
    routinesAlwaysOnToldAt: number | null;
    routinesAlwaysOnCardAt: number | null;
    routinesMissedSeenAt: number | null;
    /** Per account: the credit milestone card shown and answered. */
    creditThresholdCards?: Record<string, CreditThresholdCard>;
    /** Per account: the success pitch shown and answered. */
    successPitchCards?: Record<string, SuccessPitchCard>;
    /** Per account: the free "keep it running" card, shown and answered. */
    keepRunningCards?: Record<string, SuccessPitchCard>;
    /** The offer to turn a long answer into a document, shown and answered. */
    deliverableOffer?: DeliverableOfferCard | null;
    /** The next step under a result, shown and answered. */
    nextStepOffer?: NextStepCard | null;
    /** The retry on a top model, shown and answered. */
    retryOffer?: DeliverableOfferCard | null;
    /** The rating line: asked, answered, closed, or turned off. */
    ratingPrompt?: RatingPromptCard | null;
    /** The "Send it to anyone" card under a reply, shown and answered. */
    shareOffer?: ShareOfferCard | null;
    /** The top-model hint above the composer, shown and answered. */
    topModelHint?: TopModelHintCard | null;
    /** The latest credit wall in the user's own chat, asked again once when they come back. */
    wallReopen?: WallReopenMark | null;
    /** The daily streak's card under the day's first counted reply, once a day. */
    streakNote?: StreakNoteMark | null;
    /** The latest result in the user's own chat, offered on return (resume-card.ts); stamped by main. */
    resumeCard?: ResumeCardMark | null;
    /** The session-1 "Retry with <top model>" line, closed with its ×. */
    topModelRetryClosedAt?: number | null;
    freePlanSeenAt: number | null;
    upgradeRoutinesSeenAt: number | null;
    routineDuplicatesKept: string[];
    paidWelcomeTier: string | null;
    /** Per session: the site turn whose deploy card was closed. */
    siteDeployCards?: Record<string, string>;
  };
  /** Panel widths. */
  panes: Record<string, number>;
  motion: { reduce: "system" | "on" | "off" };
  sounds: {
    enabled: boolean;
    perEvent: Record<string, boolean>;
    /** Per-bot level (spec 05 §31.5 a); a bot not listed is `"all"`. */
    perBot?: Record<string, BotSoundLevel>;
    /** Local wall-clock `HH:MM`; `start > end` spans midnight. */
    quietHours?: QuietHours;
  };
  // ── Added by specs 05 (§31.5 a) and 06 (§23.5 b). Main's rows always carry
  // them (its defaults fill every leaf); they are optional in the type only
  // until renderer's `DEFAULT_PREFS` literal lists them (phase 5/6 own
  // that file).
  /** Binding id (`<action>` or `<action>@terminal`) → chord, null = unbound. */
  keymap?: Record<string, string | null>;
  appearance?: PrefsAppearance;
  notch?: {
    enabled: boolean;
    haptics: boolean;
    idleVisible: boolean;
    extraDisplays: boolean;
    showInNotch: boolean;
  };
  tour?: { status: "unseen" | "done" | "skipped"; at: number | null };
  /**
   * `2`: `onboardingStep` is in the new renderer's vocabulary (spec 06 F10);
   * anything else resumes at `welcome`.
   */
  onboardingFlow?: number | null;
  onboardingExit?: OnboardingExit | null;
  /** Platforms whose pairing was deferred during onboarding, deduplicated. */
  onboardingPairing?: PrefsMessagingPlatform[];
  updatedAt: string;
}

export type BotSoundLevel = "all" | "needs-me" | "nothing";

export interface QuietHours {
  enabled: boolean;
  start: string;
  end: string;
}

export type PrefsTextSize = 13 | 14 | 15;

/**
 * An imported theme's variant: `bg` and the other seeds or overridable
 * tokens of `@abacus-ai/contract/look`, each `#rrggbb`.
 */
export type PrefsThemeColors = { bg: string } & Record<string, string>;

/**
 * The look (Appearance settings). `palette` names a built-in theme or
 * `"custom"` (the imported `custom`); an unknown id renders the default.
 * Fonts are system family names, empty for the bundled default.
 */
export interface PrefsAppearance {
  textSize: PrefsTextSize;
  bubbleTint: boolean;
  palette: string;
  /** "default" follows the palette; null preserves the neutral primary. */
  accent: string | null;
  contrast: "system" | "standard" | "high";
  radius: "sharp" | "default" | "round";
  uiFont: string;
  codeFont: string;
  codeFontSize: number;
  translucency: boolean;
  /** The rail shows icons only; names move to tooltips. */
  railIconsOnly: boolean;
  allowTwoTabRows?: boolean;
  custom: {
    name: string;
    light?: PrefsThemeColors;
    dark?: PrefsThemeColors;
  } | null;
}

export type PrefsMessagingPlatform = "whatsapp" | "telegram" | "discord";

/** Where onboarding's completion lands (spec 06 §6.5). */
export type OnboardingExit =
  | { to: "bot"; botId: string; edit?: true }
  | { to: "new-session" }
  | { to: "new-bot" }
  | { to: "bot-tour"; botId: string };

export type PrefsField = Exclude<keyof PrefsRow, "id" | "updatedAt">;

/** The fields that group several leaves; provenance is kept per leaf. */
export type PrefsGroup =
  | "sidebar"
  | "pinned"
  | "models"
  | "dismissals"
  | "motion"
  | "sounds"
  | "appearance"
  | "notch"
  | "tour";

/**
 * One provenance-tracked value (spec 00 B.2, C.4): a scalar field
 * (`"theme"`), or one leaf of a group (`"sidebar.pinned"`). Records
 * (`workspaceExpanded`, `panes`, `models.perWorkspace`, `sounds.perEvent`)
 * are whole leaves.
 */
export type PrefsLeaf =
  | Exclude<PrefsField, PrefsGroup>
  | {
      [
        G in PrefsGroup
      ]: `${G}.${Extract<keyof NonNullable<PrefsRow[G]>, string>}`;
    }[PrefsGroup];

/** Every field optional; a group carries only the leaves it sets. */
export type PrefsPatch = {
  [F in PrefsField]?: F extends PrefsGroup
    ? Partial<NonNullable<PrefsRow[F]>>
    : PrefsRow[F];
};
