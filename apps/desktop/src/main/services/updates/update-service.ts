import { existsSync } from "node:fs";
import { join } from "node:path";

// electron-updater is CommonJS; a named value import fails at load under ESM.
import electronUpdater, {
  type UpdateDownloadedEvent,
  type UpdateInfo,
} from "electron-updater";

const { autoUpdater, DebUpdater } = electronUpdater;
import type { TerminalInUse } from "@abacus-ai/contract/terminal-shells";
import type {
  UpdateFailedPhase,
  UpdateStatus,
} from "@abacus-ai/contract/update";
import { app, BaseWindow, powerMonitor } from "electron";

import { emitBusChannel } from "#main/rpc/emit";

import { markQuitting, clearQuitting } from "../../app-quit-state";
import { isNotchWindow } from "../../notch/registry";
import { isTestBuild } from "../providers/abacus-host";
import {
  recordInstallAttempt,
  recordInstallFailed,
  settleInstallRecord,
} from "./install-record";
import { markRelaunchHidden, clearRelaunchHidden } from "./relaunch-hidden";
import {
  BUSY_ERROR,
  CHANGED_ERROR,
  MANUAL_INSTALL_ERROR,
  TEST_BUILD_ERROR,
} from "./update-messages";

// Static CDN feed: one YAML naming immutable per-version artifacts. The feed
// flip is the last, atomic step of a release.
const DEFAULT_UPDATE_FEED_URL =
  "https://downloads.abacus.ai/abacusai-bot/latest";

// The override is a developer affordance and powerless in a packaged build: an
// attacker-set env var must never redirect a signed app to a hostile feed (on
// Linux that is arbitrary-binary RCE). Unpackaged, https, abacus.ai host only.
const resolveFeedUrl = (): string => {
  const raw = process.env.ABACUSAI_BOT_UPDATE_FEED_URL?.trim();
  if (!raw || app.isPackaged) return DEFAULT_UPDATE_FEED_URL;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase();
    if (
      url.protocol === "https:" &&
      (host === "abacus.ai" || host.endsWith(".abacus.ai"))
    ) {
      return raw;
    }
  } catch {
    // fall through to the default
  }
  return DEFAULT_UPDATE_FEED_URL;
};
const UPDATE_FEED_URL = resolveFeedUrl();

// `criticalBelow`: older running versions get the blocking dialog, not a pill.
const RELEASE_METADATA_URL = `${UPDATE_FEED_URL}/release-metadata.json`;
const RELEASE_METADATA_TIMEOUT_MS = 10_000;

// Above the CDN's 300s feed cache, so polls are answered from the edge.
const UPDATE_CHECK_INTERVAL_MS = 10 * 60 * 1000;

// Idle threshold before a downloaded update may apply itself.
const AUTO_RESTART_IDLE_SECONDS = 10 * 60;
// While a build waits: how soon a turn's end shows the restart offer, and how
// soon a restart the user asked for mid-task follows the task.
const RESTART_POLL_MS = 2_000;
// A restart the user asked for mid-task is taken anyway once this passes.
const REQUESTED_RESTART_MAX_WAIT_MS = 10 * 60 * 1000;

// After quitAndInstall() only our own exit stands between the user and the
// update: normal quit first, then hard-exit. 15s clears the 6s cleanup cap.
const QUIT_STALL_MS = 15_000;
const QUIT_FORCE_MS = 30_000;

// Signature verification can take minutes on a busy Mac. Keep the build for
// retry if staging times out.
const MAC_STAGE_TIMEOUT_MS = 3 * 60 * 1000;

/** Squirrel.Mac (Electron's autoUpdater), as MacUpdater holds it. */
type Squirrel = Pick<
  NodeJS.EventEmitter,
  "once" | "removeListener" | "prependListener"
> & {
  checkForUpdates(): void;
};

// electron-updater errors arrive with full HTTP headers stapled on.
const shortMessage = (error: unknown): string => {
  const full = error instanceof Error ? error.message : String(error);
  return full.split("\n")[0] || full;
};

// a < b over dotted numeric versions; bad segments count as 0, which only
// errs toward "not critical".
function versionLessThan(a: string, b: string): boolean {
  const parse = (v: string) =>
    v.split(".").map((seg) => Number.parseInt(seg, 10) || 0);
  const [pa, pb] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const [x, y] = [pa[i] ?? 0, pb[i] ?? 0];
    if (x !== y) return x < y;
  }
  return false;
}

/**
 * Whether electron-updater can become root for a .deb install. Its
 * LinuxUpdater (runCommandWithSudoIfNeeded, determineSudoCommand) needs
 * nothing as root, else uses the first of gksudo, kdesudo, pkexec and beesu
 * on PATH, else plain sudo, which cannot ask for a password without a
 * terminal. Asked of the updater itself, so this cannot drift from what
 * quitAndInstall runs; the methods are protected in its typings only.
 */
const debInstallCanElevate = (): boolean => {
  const linux = autoUpdater as unknown as {
    isRunningAsRoot?: () => boolean;
    determineSudoCommand?: () => string;
  };
  // Without them, try: a failed install is still caught and not retried.
  if (typeof linux.determineSudoCommand !== "function") return true;
  if (linux.isRunningAsRoot?.() === true) return true;
  return linux.determineSudoCommand() !== "sudo";
};

const shellQuote = (value: string): string =>
  /^[\w@%+=:,./-]+$/.test(value)
    ? value
    : `'${value.replaceAll("'", `'\\''`)}'`;

/** What the user runs in a terminal when the app cannot install the .deb. */
const manualInstallCommand = (packagePath: string): string =>
  `sudo apt install ${shellQuote(packagePath)}`;

/**
 * Host knowledge: an agent turn or live PTY makes a restart destructive.
 * `requested`: the user asked for this restart.
 */
export interface UpdateServiceDeps {
  isSafeToRestart?: (context: { requested: boolean }) => boolean;
  /** The terminals a restart would end, named in the restart offer. */
  openTerminals?: () => TerminalInUse[];
}

const initialStatus = (): UpdateStatus => ({
  checking: false,
  available: false,
  downloading: false,
  downloaded: false,
  installing: false,
  error: null,
  progress: null,
  updateInfo: null,
  installStalled: false,
  criticalUpdate: false,
  failedPhase: null,
  manualInstall: null,
  restartQueued: false,
  preparing: false,
  workRunning: false,
});

/**
 * The step an updater `error` event interrupted, read from the state before
 * the handler clears `checking`/`downloading`/`progress` (spec 05 §31.5 h).
 */
export const failedPhaseOf = (
  status: Pick<UpdateStatus, "installing" | "downloading">
): UpdateFailedPhase =>
  status.installing ? "install" : status.downloading ? "download" : "check";

export class UpdateService {
  private status = initialStatus();

  private checkTimer: NodeJS.Timeout | null = null;
  private autoRestartTimer: NodeJS.Timeout | null = null;
  /** When the user asked for a restart that waits for the running task. */
  private restartRequestedAt: number | null = null;

  // On disk, as opposed to the feed's last offer (`status.updateInfo`); they
  // diverge when the pending install is superseded.
  private downloadedVersion: string | null = null;

  /** Consecutive checks that did not offer the downloaded build. */
  private notOfferedStrikes = 0;
  private transferToken: { cancel(): void } | null = null;
  private checkingFeed: Promise<
    Awaited<ReturnType<typeof autoUpdater.checkForUpdates>>
  > | null = null;
  private withdrawnDownloads = new Set<string>();
  private installRequest: Promise<{ success: boolean; error?: string }> | null =
    null;

  // electron-updater picks DebUpdater from resources/package-type. A .deb
  // installs as root; a version whose install failed is left to the user.
  private readonly debPackage = autoUpdater instanceof DebUpdater;
  private downloadedFile: string | null = null;
  private debCanElevate = true;
  private failedDebVersion: string | null = null;
  private quitWatchdog: NodeJS.Timeout[] = [];

  // Only MacUpdater has one.
  private readonly squirrel =
    (autoUpdater as unknown as { nativeUpdater?: Squirrel }).nativeUpdater ??
    null;
  /** The version Squirrel holds verified and staged. */
  private stagedVersion: string | null = null;
  /** Squirrel's fetch; it outlives a timeout, so a retry joins it. */
  private staging: {
    version: string;
    done: Promise<string | null>;
    cancel(): void;
  } | null = null;
  /** Errors Squirrel raised, which MacUpdater then re-emits as its own. */
  private readonly squirrelErrors = new WeakSet<object>();
  /** A quit waits on the install in flight. */
  private quitWaiting = false;

  constructor(private readonly deps: UpdateServiceDeps = {}) {
    if (this.debPackage)
      this.failedDebVersion = settleInstallRecord(
        app.getVersion(),
        versionLessThan
      );
    // Ahead of MacUpdater's re-emit, so the generic handler can tell them apart.
    this.squirrel?.prependListener("error", (error: unknown) => {
      if (typeof error === "object" && error != null)
        this.squirrelErrors.add(error);
    });
    this.setupAutoUpdater();
  }

  private setupAutoUpdater(): void {
    try {
      autoUpdater.setFeedURL({ provider: "generic", url: UPDATE_FEED_URL });
    } catch (err) {
      console.error("[UpdateService] Failed to set feed URL:", err);
    }

    autoUpdater.autoInstallOnAppQuit = false;
    // autoDownload: see setUpdaterHasPendingBuild().

    autoUpdater.logger = {
      info: () => {},
      debug: () => {},
      warn: (msg) => console.warn(`[UpdateService] ${msg}`),
      // Its Linux command probes log a blank stderr for every miss.
      error: (msg) => {
        if (String(msg).trim() !== "") console.error(`[UpdateService] ${msg}`);
      },
    };

    autoUpdater.on("checking-for-update", () => {
      console.log(`[UpdateService] checking ${UPDATE_FEED_URL}`);
      this.status.checking = true;
      this.status.error = null;
      this.status.failedPhase = null;
      this.emitStatusUpdate();
    });

    autoUpdater.on("update-available", (info: UpdateInfo) => {
      console.log(
        `[UpdateService] ${info.version} available (running ${app.getVersion()}), downloading`
      );
      this.notOfferedStrikes = 0;
      this.withdrawnDownloads.delete(info.version);
      // Installing a superseded build would relaunch straight into another
      // "Relaunch to update"; the pill comes down until the replacement lands.
      if (
        this.status.downloaded &&
        this.downloadedVersion !== info.version &&
        !this.status.installing
      ) {
        this.dropDownloadedBuild(
          `${info.version} supersedes downloaded ${this.downloadedVersion ?? "build"}`
        );
      }

      this.status.checking = false;
      this.status.available = true;
      this.status.updateInfo = { version: info.version };
      this.emitStatusUpdate();
    });

    autoUpdater.on("update-not-available", (info: UpdateInfo) => {
      console.log(
        `[UpdateService] up to date on ${app.getVersion()} (feed offers ${info.version})`
      );
      this.status.checking = false;
      this.status.available = false;

      if (this.status.downloading) {
        if (this.status.updateInfo != null)
          this.withdrawnDownloads.add(this.status.updateInfo.version);
        this.transferToken?.cancel();
        this.transferToken = null;
        this.status.downloading = false;
        this.dropDownloadedBuild("feed withdrew the active download");
      }
      this.status.updateInfo = { version: info.version };
      // A build the feed stops offering is a pulled release: drop it. On the
      // second consecutive answer, since one stale CDN edge right after a
      // release must not discard a valid build.
      if (this.status.downloaded && !this.status.installing) {
        this.notOfferedStrikes += 1;
        if (this.notOfferedStrikes >= 2) {
          this.dropDownloadedBuild(
            `downloaded ${this.downloadedVersion ?? "build"} no longer offered, dropping it`
          );
        } else {
          console.log(
            `[UpdateService] downloaded ${this.downloadedVersion ?? "build"} not offered by this check, dropping it if that repeats`
          );
        }
      }
      this.emitStatusUpdate();
    });

    autoUpdater.on("error", (error) => {
      // MacUpdater re-emits Squirrel errors before staging handles them.
      if (
        this.staging != null &&
        (typeof error !== "object" ||
          error == null ||
          this.squirrelErrors.has(error))
      )
        return;
      const shortMsg = shortMessage(error);
      console.warn(`[UpdateService] Update error: ${shortMsg}`);
      this.status.failedPhase = failedPhaseOf(this.status);
      this.status.checking = false;
      this.status.downloading = false;
      // A dead transfer has no progress; a kept figure reads as a live one.
      this.status.progress = null;
      this.status.error = shortMsg;
      // A .deb install runs inside quitAndInstall and reports failure here.
      if (this.debPackage && this.status.installing) {
        this.debInstallFailed(shortMsg);
        return;
      }
      this.emitStatusUpdate();
    });

    autoUpdater.on("download-progress", (progress) => {
      this.status.downloading = true;
      this.status.progress = {
        percent: progress.percent,
        bytesPerSecond: progress.bytesPerSecond,
        total: progress.total,
        transferred: progress.transferred,
      };
      this.emitStatusUpdate();
    });

    autoUpdater.on("update-downloaded", (info: UpdateDownloadedEvent) => {
      if (this.withdrawnDownloads.has(info.version)) return;
      console.log(`[UpdateService] ${info.version} downloaded, pill is up`);
      this.transferToken = null;
      this.notOfferedStrikes = 0;
      this.status.downloading = false;
      this.status.downloaded = true;
      this.status.updateInfo = { version: info.version };
      this.downloadedVersion = info.version;
      this.downloadedFile = info.downloadedFile;
      if (this.debPackage) this.debCanElevate = debInstallCanElevate();
      this.setUpdaterHasPendingBuild(true);
      this.refreshManualInstall();
      this.refreshWorkRunning();
      this.emitStatusUpdate();
      this.startAutoRestartPoll();
    });
  }

  /** The build on disk is not the one to install any more; forget it. */
  private dropDownloadedBuild(reason: string): void {
    console.log(`[UpdateService] ${reason}`);
    this.notOfferedStrikes = 0;
    this.status.downloaded = false;
    // A stale progress sample would render as a live download.
    this.status.progress = null;
    this.downloadedVersion = null;
    this.downloadedFile = null;
    this.stagedVersion = null;
    this.staging?.cancel();
    this.staging = null;
    this.status.manualInstall = null;
    this.status.workRunning = false;
    this.endRestartRequest();
    this.stopAutoRestartPoll();
    this.setUpdaterHasPendingBuild(false);
  }

  /**
   * Whether a restart now would cut off an agent turn (a chat, a bot or a
   * routine): the gate a click meets, so the offer shows only when taking it
   * restarts at once. True when it changed.
   */
  private refreshWorkRunning(): boolean {
    const running =
      this.status.downloaded &&
      this.deps.isSafeToRestart?.({ requested: true }) === false;
    const terminals = this.status.downloaded
      ? (this.deps.openTerminals?.() ?? [])
      : [];
    const changed =
      running !== this.status.workRunning ||
      JSON.stringify(terminals) !==
        JSON.stringify(this.status.openTerminals ?? []);
    this.status.workRunning = running;
    this.status.openTerminals = terminals;
    return changed;
  }

  private endRestartRequest(): void {
    this.restartRequestedAt = null;
    this.status.restartQueued = false;
  }

  /**
   * A downloaded .deb the app cannot install (no graphical prompt, or its
   * install already failed) becomes the manual-install state, which nothing
   * installs automatically.
   */
  private refreshManualInstall(): void {
    const version = this.downloadedVersion;
    const file = this.downloadedFile;
    const reason =
      !this.debPackage || !this.status.downloaded || version == null
        ? null
        : this.failedDebVersion === version
          ? "its install failed"
          : this.debCanElevate
            ? null
            : "no graphical password prompt";
    this.status.manualInstall =
      reason != null && file != null
        ? { command: manualInstallCommand(file), packagePath: file }
        : null;
    if (this.status.manualInstall != null) {
      console.log(
        `[UpdateService] ${version} needs a manual install (${reason}): ${this.status.manualInstall.command}`
      );
    }
  }

  /**
   * The .deb install failed (dismissed prompt, wrong password, no polkit
   * agent, sudo without a terminal, dpkg error). Final for that version: no
   * quit, no retry from the idle restart or the quit path; a newer release
   * supersedes it.
   */
  private debInstallFailed(detail: string): void {
    const version = this.downloadedVersion;
    console.warn(
      `[UpdateService] ${version ?? "update"} install failed (${detail}), not trying it again`
    );
    if (version != null) {
      this.failedDebVersion = version;
      recordInstallFailed(version);
    }
    this.clearQuitWatchdog();
    clearQuitting();
    clearRelaunchHidden();
    this.status.installing = false;
    this.refreshManualInstall();
    this.emitStatusUpdate();
    if (app.isPackaged) this.startPeriodicChecks();
  }

  /**
   * With a build pending, autoDownload comes off so a re-check is one YAML
   * fetch rather than a re-hash and (macOS) re-stage. When the build is
   * dropped, install-on-quit comes off too, so quitting does not install a
   * build the status has withdrawn; best-effort where Squirrel already
   * staged it.
   */
  private setUpdaterHasPendingBuild(pending: boolean): void {
    autoUpdater.autoDownload = !pending && !this.status.downloading;
    // Every quit goes through installUpdate and its fresh admission check.
    autoUpdater.autoInstallOnAppQuit = false;
  }

  // Follow the running work so the offer shows once it ends, and wait for a
  // moment when a restart destroys nothing to take it silently; the pill
  // stays as the manual path. A pill click while that moment has not come
  // arms the same wait (installUpdate whenSafe).
  private startAutoRestartPoll(): void {
    if (this.autoRestartTimer != null || this.status.manualInstall != null)
      return;

    this.autoRestartTimer = setInterval(() => {
      if (this.refreshWorkRunning()) this.emitStatusUpdate();
      this.tryAutoRestart();
    }, RESTART_POLL_MS);
    this.autoRestartTimer.unref();
  }

  private stopAutoRestartPoll(): void {
    if (this.autoRestartTimer == null) return;
    clearInterval(this.autoRestartTimer);
    this.autoRestartTimer = null;
  }

  /** True when it started the install. */
  private tryAutoRestart(): boolean {
    if (
      !this.status.downloaded ||
      this.status.installing ||
      this.status.preparing ||
      this.status.installStalled ||
      this.status.manualInstall != null
    ) {
      return false;
    }

    // The user asked: no idle requirement, and the wait is capped.
    const requestedAt = this.restartRequestedAt;
    const requested = requestedAt != null;
    const capped =
      requested && Date.now() - requestedAt >= REQUESTED_RESTART_MAX_WAIT_MS;

    if (
      requested
        ? !capped && this.deps.isSafeToRestart?.({ requested }) === false
        : !this.idleAndSafe()
    ) {
      return false;
    }

    if (requested) {
      console.log(
        `[UpdateService] restarting as asked${capped ? " (waited the maximum for the running task)" : ""}`
      );
      this.stopAutoRestartPoll();
      void this.installUpdate();
      return true;
    }

    // macOS can relaunch hidden through the Dock. A hidden Windows window has
    // no tray entry here, so restart it visibly instead of stranding the update.
    const windowVisible = BaseWindow.getAllWindows().some(
      (win) => !isNotchWindow(win) && !win.isDestroyed() && win.isVisible()
    );
    let relaunchHidden = false;
    if (!windowVisible) {
      if (process.platform === "darwin") relaunchHidden = true;
      else if (process.platform !== "win32") return false;
    }

    console.log(
      `[UpdateService] ${this.status.updateInfo?.version ?? "update"} ready and the app is idle, restarting silently`
    );
    this.stopAutoRestartPoll();
    void this.installUpdate({ silent: true, relaunchHidden, idle: true });
    return true;
  }

  // Where idle time is unavailable (some Wayland setups report 0 forever)
  // this never holds and the pill carries the update.
  private idleAndSafe(): boolean {
    return (
      powerMonitor.getSystemIdleTime() >= AUTO_RESTART_IDLE_SECONDS &&
      this.deps.isSafeToRestart?.({ requested: false }) !== false
    );
  }

  // Hide immediately on quit while Squirrel stages; a relaunch reveals it.
  private hideForQuit(): void {
    // Every window, the notch companion included: the app is quitting.
    for (const win of BaseWindow.getAllWindows())
      if (!win.isDestroyed()) win.hide();
    app.dock?.hide();
  }

  /**
   * Stage before quitAndInstall so the quit watchdog cannot cut off the fetch.
   * Return null on success or an error message.
   */
  private async stageMacBuild(
    squirrel: Squirrel,
    version: string
  ): Promise<string | null> {
    if (this.stagedVersion === version) return null;
    if (this.staging?.version !== version) {
      this.staging?.cancel();
      let settle: (failure: string | null) => void = () => {};
      const staged = () => settle(null);
      const failed = (error: unknown) => settle(shortMessage(error));
      const done: Promise<string | null> = new Promise<string | null>(
        (resolve) => {
          settle = (failure) => {
            squirrel.removeListener("update-downloaded", staged);
            squirrel.removeListener("error", failed);
            resolve(failure);
          };
        }
      ).then((failure) => {
        // A dropped build cleared `staging`; its late answer is no one's.
        if (this.staging?.done === done) {
          this.staging = null;
          if (failure == null) this.stagedVersion = version;
        }
        return failure;
      });
      squirrel.once("update-downloaded", staged);
      squirrel.once("error", failed);
      this.staging = { version, done, cancel: () => settle("build dropped") };
      try {
        squirrel.checkForUpdates();
      } catch (error) {
        failed(error);
      }
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<string>((resolve) => {
      timer = setTimeout(
        () => resolve("Squirrel did not stage it in time"),
        MAC_STAGE_TIMEOUT_MS
      );
    });
    try {
      return await Promise.race([this.staging.done, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Fails to "no change": metadata is an escalation channel, never a blocker.
  private async refreshReleaseMetadata(): Promise<void> {
    try {
      const res = await fetch(RELEASE_METADATA_URL, {
        signal: AbortSignal.timeout(RELEASE_METADATA_TIMEOUT_MS),
      });
      if (!res.ok) return;
      const meta: unknown = await res.json();
      const criticalBelow = (meta as { criticalBelow?: unknown })
        ?.criticalBelow;
      const critical =
        typeof criticalBelow === "string" &&
        versionLessThan(app.getVersion(), criticalBelow);
      if (critical !== this.status.criticalUpdate) {
        console.log(
          `[UpdateService] criticalBelow=${String(criticalBelow)}, critical: ${critical}`
        );
        this.status.criticalUpdate = critical;
        this.emitStatusUpdate();
      }
    } catch (err) {
      console.warn(
        `[UpdateService] release metadata fetch failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async checkFeed(
    metadataOnly = false
  ): Promise<Awaited<ReturnType<typeof autoUpdater.checkForUpdates>>> {
    // A concurrent older check cannot authorize an install; await it, then fetch again.
    if (metadataOnly && this.checkingFeed != null) await this.checkingFeed;
    if (this.checkingFeed != null) return this.checkingFeed;
    autoUpdater.autoDownload =
      !metadataOnly &&
      !this.status.downloading &&
      !this.status.downloaded &&
      !this.status.installing;
    this.checkingFeed = autoUpdater.checkForUpdates();
    try {
      const result = await this.checkingFeed;
      if (result?.downloadPromise != null && !this.status.downloaded) {
        this.status.downloading = true;
        this.transferToken = result.cancellationToken;
        this.emitStatusUpdate();
      }
      return result;
    } finally {
      this.checkingFeed = null;
      autoUpdater.autoDownload =
        !this.status.downloaded &&
        !this.status.downloading &&
        !this.status.installing;
    }
  }

  async checkForUpdates(): Promise<{ success: boolean; error?: string }> {
    // A test build stays the build the tester was given. On the stable feed
    // the release of the same number sorts above it (a prerelease is older),
    // so the check would download that release and Squirrel would install it
    // over the test build, password prompt and all.
    if (isTestBuild()) {
      console.log("[UpdateService] test build, not checking for updates");
      return { success: false, error: TEST_BUILD_ERROR };
    }
    if (
      app.isPackaged &&
      !existsSync(join(process.resourcesPath, "app-update.yml"))
    ) {
      console.log(
        "[UpdateService] app-update.yml absent; updates disabled for this unpacked distribution"
      );
      return { success: true };
    }
    try {
      this.status.error = null;
      this.status.failedPhase = null;
      this.status.installStalled = false;
      this.emitStatusUpdate();

      void this.refreshReleaseMetadata();

      const result = await this.checkFeed();
      if (result?.downloadPromise != null) {
        this.transferToken = result.cancellationToken;
        // The check resolves before an automatic download. Observe its rejection too.
        void result.downloadPromise.catch((error: unknown) => {
          console.warn(
            `[UpdateService] Download did not complete: ${error instanceof Error ? error.message : String(error)}`
          );
        });
      }
      return { success: true };
    } catch (error) {
      const shortMsg = shortMessage(error);
      console.warn(`[UpdateService] Failed to check for updates: ${shortMsg}`);
      this.status.error = shortMsg;
      this.status.failedPhase = "check";
      this.status.checking = false;
      this.emitStatusUpdate();
      return { success: false, error: shortMsg };
    }
  }

  installUpdate(options?: {
    /** An automatic install (idle restart, quit): NSIS runs with no UI. */
    silent?: boolean;
    /** macOS: the window was hidden at restart, so come back hidden. */
    relaunchHidden?: boolean;
    /**
     * A user's click: while a restart is not safe, wait for it through the
     * auto-restart gate (status.restartQueued). A quit never waits.
     */
    whenSafe?: boolean;
    /** The idle restart: it stands down if the app got busy meanwhile. */
    idle?: boolean;
    /** The user quit: the app looks gone while macOS stages the build. */
    quitting?: boolean;
  }): Promise<{ success: boolean; error?: string }> {
    if (options?.quitting) {
      this.quitWaiting = true;
      if (this.status.preparing) this.hideForQuit();
    }
    if (this.installRequest != null) return this.installRequest;
    if (
      options?.whenSafe &&
      this.status.downloaded &&
      !this.status.installing &&
      !this.status.installStalled &&
      this.status.manualInstall == null
    ) {
      if (this.restartRequestedAt != null)
        return Promise.resolve({ success: true });
      this.restartRequestedAt = Date.now();
      if (this.tryAutoRestart() && this.installRequest != null)
        return this.installRequest;
      console.log(
        "[UpdateService] restart asked for while a task runs, restarting when it ends"
      );
      this.status.restartQueued = true;
      this.emitStatusUpdate();
      this.startAutoRestartPoll();
      return Promise.resolve({ success: true });
    }
    // Admission awaits the feed before setting installing. Join that whole
    // request so another control cannot start a second ShipIt handoff.
    this.installRequest = this.installDownloadedUpdate(options).finally(() => {
      this.installRequest = null;
      this.quitWaiting = false;
    });
    return this.installRequest;
  }

  private async installDownloadedUpdate(options?: {
    silent?: boolean;
    relaunchHidden?: boolean;
    idle?: boolean;
  }): Promise<{ success: boolean; error?: string }> {
    try {
      if (!this.status.downloaded) {
        throw new Error("No update downloaded to install");
      }

      // A second ShipIt process makes the first abort on macOS.
      if (this.status.installing) {
        return { success: true };
      }
      // Not a new failure: the build stays on disk for the terminal command.
      if (this.status.manualInstall != null) {
        this.endRestartRequest();
        return { success: false, error: MANUAL_INSTALL_ERROR };
      }
      const version = this.downloadedVersion;
      const offer = await this.checkFeed(true);
      if (
        offer == null ||
        !offer.isUpdateAvailable ||
        offer.updateInfo.version !== version ||
        !this.status.downloaded ||
        this.downloadedVersion !== version
      ) {
        this.dropDownloadedBuild("fresh feed check refused install");
        throw new Error(
          "The downloaded update is no longer offered to this client"
        );
      }
      this.endRestartRequest();

      if (this.squirrel != null && version != null) {
        this.status.preparing = true;
        this.status.error = null;
        this.status.failedPhase = null;
        this.emitStatusUpdate();
        if (this.quitWaiting) this.hideForQuit();
        const failure = await this.stageMacBuild(this.squirrel, version);
        this.status.preparing = false;
        if (!this.status.downloaded || this.downloadedVersion !== version) {
          this.emitStatusUpdate();
          return { success: false, error: CHANGED_ERROR };
        }
        if (failure != null)
          throw new Error(`Couldn't prepare the update: ${failure}`);
        // Idle staging must not interrupt a task that started during the fetch.
        if (options?.idle && !this.idleAndSafe()) {
          console.log(
            `[UpdateService] ${version} staged but the app is busy again, installing on the next quit`
          );
          this.emitStatusUpdate();
          return { success: false, error: BUSY_ERROR };
        }
      }
      this.status.installing = true;
      this.emitStatusUpdate();

      // Declare quit intent before handing off: Squirrel.Mac only closes the
      // windows, and the macOS 'close' handler hides unless a quit is underway.
      this.stopPeriodicChecks();
      this.stopAutoRestartPoll();
      markQuitting();
      if (options?.relaunchHidden) markRelaunchHidden();
      if (this.debPackage && version != null) recordInstallAttempt(version);

      try {
        // A .deb installs synchronously in here (its LinuxUpdater picks the
        // password prompt); a failure is an `error` event before it returns.
        autoUpdater.quitAndInstall(options?.silent ?? false, true);
      } catch (err) {
        if (this.debPackage) {
          this.debInstallFailed(
            err instanceof Error ? err.message : String(err)
          );
          return { success: false, error: MANUAL_INSTALL_ERROR };
        }
        // No hand-off: drop the quit intent (else the next close terminates
        // instead of hiding) and resume the watchers.
        clearQuitting();
        if (options?.relaunchHidden) clearRelaunchHidden();
        if (app.isPackaged) this.startPeriodicChecks();
        this.startAutoRestartPoll();
        throw err;
      }
      // The .deb install failed: no quit is coming, so no watchdog forces one.
      if (this.debPackage && !this.status.installing) {
        clearQuitting();
        return { success: false, error: MANUAL_INSTALL_ERROR };
      }
      this.startQuitWatchdog();
      return { success: true };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      console.error("[UpdateService] Failed to install update:", errorMessage);
      this.endRestartRequest();
      this.status.installing = false;
      this.status.error = errorMessage;
      this.status.failedPhase = "install";
      this.emitStatusUpdate();
      return { success: false, error: errorMessage };
    }
  }

  // Backstop for an install that never quits: the installer applies on exit,
  // so escalate. Stage 1 keeps before-quit cleanup (the vm-helper would
  // otherwise collide with the relaunched app); stage 2 hard-exits.
  private startQuitWatchdog(): void {
    this.clearQuitWatchdog();
    const stall = setTimeout(() => {
      console.warn(
        `[UpdateService] Still running ${QUIT_STALL_MS / 1000}s after install hand-off, forcing quit`
      );
      this.status.installStalled = true;
      this.emitStatusUpdate();
      try {
        app.quit();
      } catch (err) {
        console.warn(
          "[UpdateService] app.quit() during stalled install failed:",
          err
        );
      }
    }, QUIT_STALL_MS);

    const force = setTimeout(() => {
      console.warn(
        `[UpdateService] Still running ${QUIT_FORCE_MS / 1000}s after install hand-off, exiting`
      );
      app.exit(0);
    }, QUIT_FORCE_MS);
    stall.unref();
    force.unref();
    this.quitWatchdog = [stall, force];
  }

  private clearQuitWatchdog(): void {
    for (const timer of this.quitWatchdog) clearTimeout(timer);
    this.quitWatchdog = [];
  }

  getStatus(): UpdateStatus {
    return { ...this.status };
  }

  async checkForUpdatesOnStartup(): Promise<void> {
    if (!app.isPackaged) {
      console.log("[UpdateService] dev build, not checking for updates");
      return;
    }
    if (isTestBuild()) {
      console.log("[UpdateService] test build, not checking for updates");
      return;
    }
    this.checkForUpdates();
    this.startPeriodicChecks();
  }

  // Keeps polling once a build is downloaded, so the pending install stays at
  // most one interval behind the feed.
  private startPeriodicChecks(): void {
    if (this.checkTimer != null) return;

    this.checkTimer = setInterval(() => {
      if (this.status.installing) return;

      this.checkForUpdates();
    }, UPDATE_CHECK_INTERVAL_MS);

    this.checkTimer.unref();
  }

  stopPeriodicChecks(): void {
    if (this.checkTimer == null) return;

    clearInterval(this.checkTimer);
    this.checkTimer = null;
  }

  private emitStatusUpdate(): void {
    emitBusChannel("update", this.getStatus());
  }
}
