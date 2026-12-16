import { eventIterator, type } from "@orpc/contract";
import * as v from "valibot";

import type { AbacusStreak, OpenFilePathResult } from "../contracts";
import { FUNNEL_STEPS } from "../funnel";
import type { OpenLink } from "../open-link";
import { mutation, query, subscription } from "./base";
import { NoInput } from "./ids";

/** What the renderer used to read synchronously from the preload. */
export interface SystemInfo {
  appVersion: string;
  legacyComposerDrafts?: Record<string, string>;
  /** Upgraded from the old renderer (1.0.85 or earlier). */
  legacyInstall: boolean;
  /**
   * The version this launch updated from: set only on the first launch after
   * an update, never on a fresh install. Absent from an older main.
   */
  updatedFrom?: string | null;
  /**
   * Since when an update's feature intro is due on this install (epoch ms):
   * set for 14 days after an update, never on a fresh install. Absent from
   * an older main.
   */
  introDueSince?: number | null;
  /**
   * This install began fresh: no earlier version was found at its first
   * launch. A newcomer's first account read marks the feature it names as
   * seen. Absent from an older main.
   */
  freshInstall?: boolean;
  platform: string;
  /**
   * The OS's preferred languages, in order (absent from an older main): what
   * a "system" UI language and the agent's reply fallback both resolve from.
   */
  systemLanguages?: string[];
  arch: string;
  versions: Record<string, string | undefined>;
  homeDir: string;
  paths: { home: string; sessionHome: string; botHome: string };
  materialIconsBasePath: string | null;
  contractVersion: number;
  foundationApi: number;
}

export interface NotificationMetadata {
  kind?:
    | "bot"
    | "session"
    | "routine"
    | "routine-run"
    | "messaging"
    | "channel"
    | "github-watch";
  botId?: string;
  channelId?: string;
  routineId?: string;
  workspaceId?: string;
  sessionId?: string;
  /** Text for the session's composer, placed there and never sent; an empty composer only. */
  draft?: string;
}

export type SystemEvent =
  | {
      type: "notification";
      title: string;
      body: string;
      metadata?: NotificationMetadata;
    }
  | {
      type: "notification-clicked";
      metadata: NotificationMetadata;
    }
  /** A page was installed as an app or uninstalled: install buttons ask again. */
  | { type: "installed-apps-changed" }
  /** An `abacusaibot://` link is waiting: `takeOpenLink` hands it over. */
  | { type: "open-link" }
  /** A quit met running work, or the work under its question changed; see `quitGuard`. */
  | { type: "quit-guard"; state: QuitGuardState }
  /** The streak as the platform answered a finished turn's report: newer than the last account read. */
  | { type: "streak"; streak: AbacusStreak };

/** One piece of running work a quit would stop. */
export interface QuitGuardWork {
  sessionId: string;
  /** The chat's name; empty when it has none yet. */
  label: string;
}

/**
 * A quit while work runs: `asking` waits on the user's choice, Cancel or
 * Quit anyway (and quits by itself if the work ends first).
 */
export type QuitGuardState =
  | { phase: "idle" }
  | { phase: "asking"; work: QuitGuardWork[] };

export const QUIT_GUARD_ANSWERS = ["shown", "quit", "cancel"] as const;
export type QuitGuardAnswer = (typeof QUIT_GUARD_ANSWERS)[number];

export interface PickedFile {
  path: string;
  name: string;
  /** Empty when the file is over the kind's size cap (`theme`). */
  data: Uint8Array;
  mimeType: string;
  /** Bytes on disk. */
  size?: number;
}

/** What `saveCopy` did. */
export interface SaveCopyResult {
  /**
   * The saved file (one file) or the folder the copies went into; null when
   * the user cancelled, nothing was found, or the browser downloaded them.
   */
  destination: string | null;
  saved: number;
  /** Items not saved: no longer there, or the copy failed. */
  skipped: number;
}

/** A file as the readers take it: the path the agent named, and its root. */
export interface SaveCopyItem {
  filePath: string;
  hostRoot: string;
}

const SaveCopyItemSchema = v.object({
  filePath: v.pipe(v.string(), v.nonEmpty()),
  hostRoot: v.pipe(v.string(), v.nonEmpty()),
});

/** Whether a presented page can be installed, and its app when kept or installed. */
export type ArtifactAppStatus = {
  installable: boolean;
  appId: string | null;
  /** It has launchers (not only kept). */
  installed: boolean;
  /** "app": a tool or game (keeps data, draws, animates); "site": a page to read. */
  kind: "app" | "site";
  /**
   * Whether `kind` was said (when the page was presented or kept).
   * False: a page from before kinds were recorded, "site" by default.
   */
  kindSaid?: boolean;
  /** Not installable: why, in one plain line for the user. */
  why?: string;
  /** The page file it is: a served address's own page, so one page is one card. */
  page?: string;
  /**
   * Its file is gone (a file deleted, or the page an address served here, or
   * by another server from the chat's own file, names): nothing to open or draw.
   */
  gone?: boolean;
};

export const system = {
  activity: mutation.input(NoInput).output(type<void>()),
  openPrivacyPane: mutation
    .input(
      v.object({ pane: v.picklist(["screen-recording", "accessibility"]) })
    )
    .output(type<void>()),
  dialog: {
    /** Null when cancelled. */
    openFolder: mutation.input(NoInput).output(type<string | null>()),
    /**
     * `kind: "image"` narrows the picker; `"theme"` picks one .json/.jsonc
     * and leaves `data` empty over THEME_FILE_MAX_BYTES. Null when cancelled.
     */
    openFiles: mutation
      .input(
        v.optional(
          v.object({ kind: v.optional(v.picklist(["all", "image", "theme"])) })
        )
      )
      .output(type<PickedFile[] | null>()),
  },
  /**
   * http, https and mailto go to the OS; a local file: URL takes openPath's
   * checks; anything else is refused, not thrown.
   */
  openExternal: mutation
    .input(v.object({ url: v.pipe(v.string(), v.url()) }))
    .output(type<void>()),
  /** Restricted to the app's working directories; some paths are revealed. */
  openPath: mutation
    .input(v.object({ path: v.pipe(v.string(), v.nonEmpty()) }))
    .output(type<OpenFilePathResult>()),
  showItemInFolder: mutation
    .input(v.object({ path: v.pipe(v.string(), v.nonEmpty()) }))
    .output(type<void>()),
  /**
   * "Save" / "Save all" on files the bot made, from the local window only.
   * One file: the OS save dialog, which asks before replacing. Several, or a
   * folder: a folder picker, each copied in under a name not yet taken there.
   * Paths resolve as the file readers' do (`~`, `/workspace`, relative).
   */
  saveCopy: mutation
    .input(
      v.object({
        items: v.pipe(
          v.array(SaveCopyItemSchema),
          v.minLength(1),
          v.maxLength(1000)
        ),
      })
    )
    .output(type<SaveCopyResult>()),
  info: query.input(NoInput).output(type<SystemInfo>()),
  acknowledgeLegacyDrafts: mutation
    .input(v.object({ keys: v.array(v.string()) }))
    .output(type<void>()),
  /**
   * Open at login (spec 05 §31.5 c). macOS and Windows only; Linux answers
   * `PRECONDITION_FAILED { reason: "unsupported-platform" }`.
   */
  loginItem: {
    get: query.input(NoInput).output(type<{ openAtLogin: boolean }>()),
    set: mutation
      .input(v.object({ openAtLogin: v.boolean() }))
      .output(type<{ openAtLogin: boolean }>()),
  },
  restart: mutation.input(NoInput).output(type<void>()),
  /** The quit guard now; its changes arrive as `quit-guard` events. */
  quitGuard: query.input(NoInput).output(type<QuitGuardState>()),
  /**
   * The main window's answer to an `asking` quit (`shown`: its dialog is up,
   * so main shows no native one), or `cancel` to stop a `waiting` one.
   */
  answerQuitGuard: mutation
    .input(v.object({ answer: v.picklist(QUIT_GUARD_ANSWERS) }))
    .output(type<void>()),
  deleteAllData: mutation
    .input(v.strictObject({ confirmation: v.literal("DELETE_ALL_LOCAL_DATA") }))
    .output(type<void>()),
  /**
   * The `abacusaibot://` link the app last opened from, once: null when
   * there is none or another caller took it.
   */
  takeOpenLink: mutation.input(NoInput).output(type<OpenLink | null>()),
  /**
   * Apps the agent made in a chat (a served URL, an html file): a tool or game
   * is kept (its own copy and data) when presented; "Install as app" adds a
   * launcher entry. Each opens in a window of its own. Desktop only.
   */
  artifactApps: {
    list: query.input(NoInput).output(
      type<
        Array<{
          id: string;
          title: string;
          installed: boolean;
          page: string;
          sessionId: string | null;
          installedAt: string;
          updatedAt: string;
          detached: boolean;
          /** A tool or game ("app"), or a site or document. */
          kind: "app" | "site";
          /** When its own window last opened, or null: never. */
          openedAt: string | null;
          /** Its page was deleted: what it is now is its kept copy. */
          gone: boolean;
          /** Its kept copy's page (its newest version). */
          copy: string;
        }>
      >()
    ),
    /** Whether a presented page (URL or path) can be installed, and its app's id when it is kept or installed. */
    status: query
      .input(
        v.object({
          target: v.pipe(v.string(), v.nonEmpty()),
          /** The row's chat: a row from a chat that never knew the app here shows none. */
          sessionId: v.optional(v.nullable(v.string())),
        })
      )
      .output(
        type<{
          installable: boolean;
          appId: string | null;
          /** It has launchers (not only kept). */
          installed: boolean;
          /** "app": a tool or game (keeps data, draws, animates); "site": a page to read. */
          kind: "app" | "site";
          /**
           * Whether `kind` was said (when the page was presented or kept).
           * False: a page from before kinds were recorded, "site" by default.
           */
          kindSaid?: boolean;
          /** Not installable: why, in one plain line for the user. */
          why?: string;
        }>()
      ),
    /** `status` for many pages at once (a page of cards), in order. */
    statuses: query
      .input(
        v.object({
          items: v.pipe(
            v.array(
              v.object({
                target: v.pipe(v.string(), v.nonEmpty()),
                sessionId: v.optional(v.nullable(v.string())),
              })
            ),
            v.maxLength(5000)
          ),
        })
      )
      .output(type<Array<ArtifactAppStatus>>()),
    /** Installs it, or returns the app it already is. */
    install: mutation
      .input(
        v.object({
          target: v.pipe(v.string(), v.nonEmpty()),
          sessionId: v.nullable(v.pipe(v.string(), v.maxLength(200))),
        })
      )
      .output(type<{ id: string; title: string }>()),
    /** Gives a kept app its launchers; false when there is no such app. */
    installKept: mutation
      .input(v.object({ id: v.pipe(v.string(), v.regex(/^[a-f0-9]{16}$/)) }))
      .output(type<boolean>()),
    /** Removes the launchers (the app stays kept); asks first, false when cancelled. */
    uninstall: mutation
      .input(v.object({ id: v.pipe(v.string(), v.regex(/^[a-f0-9]{16}$/)) }))
      .output(type<boolean>()),
    /** Removes a kept or installed app; asks first (and about its data), false when cancelled. */
    remove: mutation
      .input(v.object({ id: v.pipe(v.string(), v.regex(/^[a-f0-9]{16}$/)) }))
      .output(type<boolean>()),
    /** Saves the page as one html file, without its data, where the user picks. */
    sendCopy: mutation
      // A page by its path, or a kept app by its id (its kept copy, never
      // whatever its old path holds now).
      .input(
        v.union([
          v.object({ target: v.pipe(v.string(), v.nonEmpty()) }),
          v.object({ id: v.pipe(v.string(), v.regex(/^[a-f0-9]{16}$/)) }),
        ])
      )
      .output(type<{ saved: boolean }>()),
    open: mutation
      .input(v.object({ id: v.pipe(v.string(), v.regex(/^[a-f0-9]{16}$/)) }))
      .output(type<void>()),
  },
  /** First-run milestones; fire-and-forget. */
  funnelStep: mutation
    .input(
      v.object({
        step: v.picklist(FUNNEL_STEPS),
        detail: v.optional(v.string()),
        /**
         * Report only the first time this install reaches the step (main's
         * persisted `reportFunnelStepOnce`; spec 06 §6.5).
         */
        once: v.optional(v.literal(true)),
      })
    )
    .output(type<void>()),
  logs: {
    /** `filePath` is null when the user cancelled the save dialog. */
    save: mutation
      .input(v.object({ rendererLogs: v.string() }))
      .output(type<{ filePath: string | null }>()),
    /** Fire-and-forget: a log line never waits on main. */
    append: mutation
      .input(v.object({ lines: v.array(v.string()) }))
      .output(type<void>()),
  },
  notify: mutation
    .input(
      v.object({
        title: v.string(),
        body: v.string(),
        kind: v.optional(v.picklist(["needs-you", "done", "failed"])),
        dedupeKey: v.optional(v.string()),
        metadata: v.optional(
          v.object({
            kind: v.optional(
              v.picklist([
                "bot",
                "session",
                "routine",
                "routine-run",
                "messaging",
                "channel",
                "github-watch",
              ])
            ),
            botId: v.optional(v.string()),
            channelId: v.optional(v.string()),
            routineId: v.optional(v.string()),
            workspaceId: v.optional(v.string()),
            sessionId: v.optional(v.string()),
          })
        ),
      })
    )
    .output(type<void>()),
  events: subscription
    .input(NoInput)
    .output(eventIterator(type<SystemEvent>())),
};
