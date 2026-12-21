import { execFile } from "child_process";
import { existsSync } from "fs";

// The account-profile home MUST resolve before any import below reads a path
// under abacusBotHome(). Stores open files at module load. Keep this first.
import "./profile-home-init";
// Main's requests use the system proxy and certificate store. Keep it second.
import "./system-network-init";
import fs from "fs/promises";
import { pathToFileURL } from "node:url";
import os from "os";
import { join } from "path";
import path from "path";
import { promisify } from "util";

import type {
  NotificationMetadata,
  WindowChromeState,
  WindowState,
} from "@abacus-ai/contract/contract";
import type {
  AbacusAccountInfo,
  OpenFilePathResult,
  UsageSnapshot,
} from "@abacus-ai/contract/contracts";
import {
  funnelDetail,
  isFunnelStep,
  featureAccountStep,
  featureIntroAccountStep,
  onboardingOfferAccountStep,
} from "@abacus-ai/contract/funnel";
import { THEME_FILE_MAX_BYTES } from "@abacus-ai/contract/look";
import { abacusPlanTier } from "@abacus-ai/contract/models";
import { openLinkInArgv } from "@abacus-ai/contract/open-link";
import {
  canSignOutOfAbacus,
  PROVIDER_ENV_VARS,
} from "@abacus-ai/contract/settings";
import {
  app,
  shell,
  BaseWindow,
  ipcMain,
  screen,
  session,
  nativeImage,
  nativeTheme,
  net,
  dialog,
  Notification,
  powerMonitor,
  Menu,
  crashReporter,
  autoUpdater as nativeAutoUpdater,
  webContents as electronWebContents,
} from "electron";
import type { WebContents } from "electron";
import Store from "electron-store";

import { nodeFileOperations } from "./app-operations/node";
import {
  clearQuitting,
  markQuitting,
  isQuitting,
  setQuitAllower,
} from "./app-quit-state";
import { setBringToFront, setMainWindow } from "./bring-to-front";
import { composeHost } from "./compose-host";
import { installCrashGuard } from "./crash-guard";
import {
  isSafeExternalUrl,
  localPathOfFileUrl,
  withUpgradeReturn,
} from "./external-links";
import type { HostOperations } from "./handler";
import { electronHostPlatform } from "./host-operations/electron";
import { followMainAgentBusy, followRoutineDue } from "./keep-awake";
import { decideLocalOpen } from "./local-open-guard";
import { openedAtLogin } from "./login-item";
import { throttleMainWindowWhileHidden } from "./main-window-throttle";
import { restoreLegacyFiles } from "./migrations/restore-legacy";
import {
  disposeMigrationProgress,
  prefsFileAfterMigrations,
} from "./migrations/startup";
import { NotchController } from "./notch/controller";
import { CueArbiter } from "./notch/cue-arbiter";
import { wireMainNotchEvents } from "./notch/main-events";
import { NotchNotificationPolicy } from "./notch/notifications";
import {
  isLinkLaunch,
  launchLink,
  OpenLinkInbox,
  registerOpenLinkScheme,
} from "./open-link";
import { abacusBotHome, WORKSPACE_DIR_NAME } from "./paths";
import { isLowEndMachine } from "./platform/low-end-machine";
import { profileBaseDir } from "./profile-home";
import { resetUserDataDirectories } from "./profile-home-init";
import { createQuitGuard } from "./quit-guard";
import { mainWindowLifecycle } from "./recreate-main-window";
import { rendererCspHeaders } from "./renderer-csp";
import {
  devContentSize,
  experienceEntryUrl,
  rendererEntry,
  type RendererBase,
} from "./renderer-entry";
import {
  RendererHost,
  RendererSwapScheduler,
  rendererWebContents,
  setActiveRendererHost,
} from "./renderer-host";
import { agentEntry, resourcePath, resourcesRoot } from "./resources";
import type { AppOperations, RpcDeps } from "./rpc/deps";
import { emitBusChannel } from "./rpc/emit";
import { mainEventBus } from "./rpc/event-bus";
import { rendererReadiness } from "./rpc/readiness";
import { createRouter } from "./rpc/router";
import { createTables } from "./rpc/tables";
import { createEventTrackers } from "./rpc/trackers";
import {
  installMessagePortTransport,
  type MessagePortTransport,
} from "./rpc/transports/message-port";
import { publishToWindowViews } from "./rpc/window-events";
import { ServiceHost } from "./service-host";
import { revivePreview } from "./services/agent-tools/served-previews";
import { isSiteExport } from "./services/agent-tools/site-pack";
import {
  appStatus,
  artifactAppLinkId,
  artifactAppLinkInArgv,
  flushAllStores,
  appsList,
  deleteApp,
  installApp,
  installKeptApp,
  sendCopy,
  isPagePreviewUrl,
  openInstalledAppWindow,
  relabelAppWindows,
  servePageStore,
  startInstalledApps,
  uninstallApp,
} from "./services/artifact-apps/artifact-apps";
import { ElectronBrowserRuntime } from "./services/browser/electron-browser-runtime";
import type { BrowserRuntimeWindow } from "./services/browser/electron-browser-runtime";
import {
  isDataResetPending,
  requestDataReset,
} from "./services/config/delete-all-data";
import {
  detectLegacyInstall,
  importLegacyPrefsAtStartup,
  importLegacySoundOptOut,
  importLegacyTourSeen,
} from "./services/config/legacy-prefs";
import { createLoginItem } from "./services/config/login-item";
import {
  appLanguage,
  nativeLocaleTag,
  nativeT,
  osLanguages,
  setNativeLanguage,
} from "./services/config/native-language";
import { notificationSilent } from "./services/config/notification-policy";
import {
  notchOnByDefault,
  PrefsStore,
  prefsFile,
} from "./services/config/prefs-store";
import {
  readNotificationSettings,
  readLegacySoundOptOut,
  readSettings,
} from "./services/config/settings";
import {
  funnelSyncEnabled,
  reportFunnelStep,
  reportFunnelStepOnce,
  reportFunnelStepAtNextLaunch,
  reportPendingFunnelSteps,
} from "./services/debug-sync/funnel-beacon";
import {
  buildLogDump,
  collectEnvironmentInfo,
  installMainLogCollector,
} from "./services/diagnostics/log-dump";
import { logStore, RETENTION_DAYS } from "./services/diagnostics/log-store";
import { buildZip, type ZipFile } from "./services/diagnostics/zip-write";
import {
  cachedAbacusAccount,
  fetchAbacusAccount,
  resolveAbacusApiKey,
} from "./services/providers/abacus";
import { abacusAppHost } from "./services/providers/abacus-host";
import {
  reportFeatureIntro,
  reportFeatureStep,
  reportOnboardingOffer,
} from "./services/providers/abacus-upgrade";
import {
  readAccountState,
  forgetAccount,
  signOut,
  skipOnboarding,
} from "./services/providers/account-service";
import { getLocalUsageSnapshot } from "./services/providers/usage";
import { takeWebsitePrompt } from "./services/providers/website-prompt";
import { accountStashKey } from "./services/session/account-session-stash";
import { ArtifactResolverService } from "./services/session/artifact-resolver-service";
import {
  initializeExperienceRuntime,
  registerAppScheme,
} from "./services/updates/experience/runtime";
import type { ExperienceRuntime } from "./services/updates/experience/runtime";
import {
  readFreshInstall,
  readIntroDueSince,
  readUpdatedFrom,
} from "./services/updates/launch-version";
import { consumeRelaunchHidden } from "./services/updates/relaunch-hidden";
import { UpdateService } from "./services/updates/update-service";
import { saveCopies } from "./services/workspace/save-copy";
import { runSmoke } from "./smoke";
import { startSpellcheckDictionaryServer } from "./spellcheck-dictionary";
import {
  applyThemedBackground,
  followPrefsTheme,
  translucencyOff,
  mainWindowOptions,
} from "./startup-theme";
import {
  applyWindowChrome,
  linuxChromeMode,
  subscribeWindowChromeTheme,
  toolbarHeight,
  windowChromeState,
  type ChromeCapability,
  type LinuxChromeMode,
} from "./window-chrome-options";
import {
  OVERLAY_PROBE_SCRIPT,
  probeWindowChrome,
  waitForChromeProbeWindow,
  type OverlayGeometry,
} from "./window-chrome-probe";
import {
  getTitlebarDensity,
  persistLinuxNativeFrame,
  seedLinuxNativeFrame,
  setTitlebarDensity,
  useLinuxNativeFrame,
} from "./window-chrome-settings";

const APP_DISPLAY_NAME = "AbacusAI Bot";

const isolatedDevelopmentUserData =
  !app.isPackaged && process.env.ABACUSAI_BOT_USERDATA;

// Chromium keeps localStorage, IndexedDB and cookies under userData, so it
// lives inside the account profile too; otherwise renderer and connector state
// would stay app-wide while the filesystem switches accounts.
if (isolatedDevelopmentUserData) {
  app.setPath("userData", isolatedDevelopmentUserData);
} else {
  app.setPath("userData", join(abacusBotHome(), "electron"));
}

/** Read before the migrations write `prefs.json`. */
const legacyInstall = detectLegacyInstall(
  app.getPath("userData"),
  abacusBotHome()
);
/** Before the migrations too: they stamp this version on a fresh install. An
 * upgrade from the old renderer is never fresh. */
const freshInstall = !legacyInstall && readFreshInstall(abacusBotHome());
const updatedFrom = readUpdatedFrom(abacusBotHome(), app.getVersion());
const introDueSince = readIntroDueSince(abacusBotHome(), updatedFrom);

/** What CI greps for to know the app started; packaged-startup.test.ts pins it. */
const SMOKE_TEST_READY = "[smoke] main process ready";

// Before anything else: nothing printed before this is recoverable.
logStore().start();
installMainLogCollector((line) => logStore().append("main", line));

// Local-only crash dumps: nothing is uploaded, but a native failure leaves
// more than an opaque exit code.
crashReporter.start({ uploadToServer: false });

/** For the dump; a packaging failure reads as "every message fails to send". */
const resolveArtifactError = (): string | null => {
  try {
    new ArtifactResolverService().resolveBundledCliPath();

    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/** For the dump. A corrupt session log costs that section, not the file. */
const collectUsageForDump = async (): Promise<{
  usage: UsageSnapshot | null;
  usageError: string | null;
}> => {
  try {
    return { usage: await getLocalUsageSnapshot(), usageError: null };
  } catch (error) {
    return {
      usage: null,
      usageError: error instanceof Error ? error.message : String(error),
    };
  }
};

/**
 * Plan and credits for the dump. Never a throw and never a refresh: a dump is
 * asked for when something is already wrong, and a network round trip is not
 * worth failing it over.
 */
const collectAccountForDump = async (): Promise<AbacusAccountInfo | null> => {
  try {
    return await fetchAbacusAccount();
  } catch {
    return null;
  }
};

// After the collector, so what it catches is recorded. Without it one async
// error puts up Electron's fatal dialog and blocks the main process.
installCrashGuard();

// Opt-in CDP endpoint for driving the app from outside. Development builds
// only: an env var is not a permission, and an open CDP port is full remote
// control of the renderer.
if (!app.isPackaged && process.env.ABACUSAI_BOT_DEBUG_PORT) {
  app.commandLine.appendSwitch(
    "remote-debugging-port",
    process.env.ABACUSAI_BOT_DEBUG_PORT
  );
  app.commandLine.appendSwitch("remote-allow-origins", "http://127.0.0.1");
}

// Apps launched from Finder get a minimal PATH without user-installed tools.
// Async, not execSync: shell rc files (nvm, pyenv, oh-my-zsh) can take tens of
// seconds, which would block whenReady. A spawn that races it sees launch PATH.
const execFileAsync = promisify(execFile);
void (async () => {
  if (!app.isPackaged || process.platform === "win32") return;
  try {
    const shell = process.env.SHELL || "/bin/zsh";
    const delim = "__PATH_DELIM_a1b2c3__";
    const { stdout } = await execFileAsync(
      shell,
      ["-ilc", `echo ${delim}"$PATH"${delim}`],
      {
        encoding: "utf-8",
        timeout: 5000,
      }
    );
    const match = stdout.match(new RegExp(`${delim}(.+?)${delim}`));
    if (match?.[1]) {
      process.env.PATH = match[1];
    }
  } catch {
    /* PATH stays as-is */
  }
})();

type WindowStateSchema = {
  windowWidth: number;
  windowHeight: number;
  windowX: number;
  windowY: number;
};
let store: InstanceType<typeof Store<WindowStateSchema>>;

// Never `getAllWindows()[0]` instead: the messaging connectors hold hidden
// BrowserWindows, and a dock click would reveal WhatsApp Web.
function aliveMainWindow(): BaseWindow | null {
  return mainWindowRef != null && !mainWindowRef.isDestroyed()
    ? mainWindowRef
    : null;
}

// Parented to the app's own window, never a connector's hidden one.
function showOpenDialogFromApp(
  options: Electron.OpenDialogOptions
): Promise<Electron.OpenDialogReturnValue> {
  const window = aliveMainWindow();
  return window === null
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(window, options);
}

function showSaveDialogFromApp(
  options: Electron.SaveDialogOptions
): Promise<Electron.SaveDialogReturnValue> {
  const window = aliveMainWindow();
  return window === null
    ? dialog.showSaveDialog(options)
    : dialog.showSaveDialog(window, options);
}

/**
 * Notices still on screen or in the notification center: one the garbage
 * collector takes loses its click. The oldest goes past the cap.
 */
const liveNotifications = new Set<Notification>();
const LIVE_NOTIFICATIONS_MAX = 50;
function keepNotification(notification: Notification): void {
  liveNotifications.add(notification);
  if (liveNotifications.size > LIVE_NOTIFICATIONS_MAX)
    liveNotifications.delete(liveNotifications.values().next().value!);
}

// Reveal the possibly hidden main window (notification clicks, dock activate).
function revealMainWindow(): BaseWindow | null {
  const win = aliveMainWindow();
  if (!win) return null;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  return win;
}

setBringToFront(() => {
  revealMainWindow();
});

const workspaceServiceHost = new ServiceHost();
// A downloaded update restarts only when nothing user-visible is running. A
// shell never ends by itself and a restart ends it with all it holds (jobs,
// scrollback, folder, environment), so any live one holds the restart nobody
// asked for; the update offer names them and the user restarts when ready.
const updateService = new UpdateService({
  isSafeToRestart: ({ requested }) =>
    !workspaceServiceHost.hasActiveAgentTurn() &&
    (requested || !workspaceServiceHost.hasLiveTerminalSessions()),
  openTerminals: () => workspaceServiceHost.openTerminals(),
});
/** Set by the app's own Restart: the quit relaunches once it goes through. */
let relaunchAfterQuit = false;

/** The named list a native question shows: one line per chat. */
function quitGuardWorkLines(work: { label: string }[]): string {
  return work
    .map((item) => `• ${item.label || nativeT("quitGuardUnnamed")}`)
    .join("\n");
}

// Every quit the user starts meets running work here; see quit-guard.ts.
const quitGuard = createQuitGuard({
  work: () => [
    ...workspaceServiceHost.activeAgentWork(),
    ...workspaceServiceHost.busyTerminalWork(),
  ],
  publish: (state) => emitBusChannel("system", { type: "quit-guard", state }),
  reveal: () => {
    revealMainWindow();
  },
  askNatively: async (work) => {
    const window = aliveMainWindow();
    const options: Electron.MessageBoxOptions = {
      type: "warning",
      buttons: [nativeT("quitGuardCancel"), nativeT("quitGuardQuitAnyway")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: APP_DISPLAY_NAME,
      message: nativeT(
        work.length === 1 ? "quitGuardTitleOne" : "quitGuardTitleMany"
      ),
      detail: `${quitGuardWorkLines(work)}\n\n${nativeT("quitGuardDetail")}`,
    };
    const { response } =
      window === null
        ? await dialog.showMessageBox(options)
        : await dialog.showMessageBox(window, options);
    return response === 1 ? "quit" : "cancel";
  },
  quit: () => app.quit(),
  onCancelled: () => {
    relaunchAfterQuit = false;
  },
  log: (line) => console.log(line),
  // An answer that quits is sent on the next launch: the app is gone before
  // its request would go out.
  funnel: (step, detail) =>
    step === "quit_question_answer" && detail !== "cancel"
      ? reportFunnelStepAtNextLaunch(step, detail)
      : reportFunnelStep(step, detail),
});

setQuitAllower((reason) => quitGuard.allow(reason));

let mainWindowRef: BaseWindow | null = null;
let rendererHost: RendererHost | null = null;
/** Null until whenReady; wherever it stays null the packaged baseline runs. */
let experienceRuntime: ExperienceRuntime | null = null;
/** Reloads the main window's app content; set while a window is up. */
let reloadRendererContent: (() => void) | null = null;

// Throttled input reports from renderer/lib/activity-beacon; a swap defers
// while input is recent.
const RENDERER_ACTIVITY_HOLD_MS = 15_000;
let lastRendererActivity = 0;

/**
 * Swap to a newly activated renderer bundle at the first quiet moment. The
 * gates: an agent mid-turn would lose a reply that exists nowhere else yet, a
 * live terminal's screen (modes, a Clear, the alternate screen) would be
 * rebuilt from raw scrollback, and recent input defers it.
 */
const rendererSwaps = new RendererSwapScheduler({
  // Development stays on the Vite server.
  disabled: () => Boolean(process.env.VITE_DEV_SERVER_URL),
  // Only while `version` is still the active experience: a superseded
  // version has nothing to swap to (the newer one's schedule settles).
  target: (version) =>
    experienceRuntime?.store.version === version
      ? experienceEntryUrl(experienceRuntime.activeRendererUrl())
      : null,
  host: () => rendererHost,
  busy: () =>
    workspaceServiceHost.hasActiveAgentTurn() ||
    workspaceServiceHost.hasLiveTerminalSessions() ||
    Date.now() - lastRendererActivity < RENDERER_ACTIVITY_HOLD_MS,
  // The integrity check admits only experiences built for this shell's
  // FOUNDATION_API, so this is also the candidate's contract.
  barrier: "subscriptions",
  // Activation is transactional with readiness (spec 07 review r1 #9).
  onOutcome: (version, outcome, detail) => {
    const store = experienceRuntime?.store;
    if (store == null) return;
    const settle =
      outcome === "gave-up"
        ? store.abandonActivation(version)
        : store.commitActivation(version);
    settle
      .then(() => {
        // A new window's first document gave up: show the committed one.
        if (outcome !== "gave-up") {
          const url = experienceRuntime?.activeRendererUrl();
          if (url) notchBase = { kind: "experience", url };
          notchController?.schedule();
        }
        if (outcome === "gave-up" && detail?.live === true)
          reloadRendererContent?.();
      })
      .catch((error: unknown) => {
        console.error(`[experience] settling ${version} failed`, error);
      });
  },
});

function scheduleRendererSwap(version: string): void {
  rendererSwaps.schedule(version);
}
// webContents resolves through the host so it stays current across swaps.
const browserRuntimeWindow = (): BrowserRuntimeWindow | null => {
  const window = aliveMainWindow();
  const host = rendererHost;

  if (window === null || host === null) return null;

  return {
    contentView: window.contentView,
    getContentBounds: () => window.getContentBounds(),
    isDestroyed: () => window.isDestroyed(),
    get webContents() {
      return host.webContents;
    },
  };
};
const browserRuntime = new ElectronBrowserRuntime(browserRuntimeWindow, {
  // A local file view's http(s) links (spec 04 §12.8): the system browser.
  openExternal: (url) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
  },
  revivePreview,
  // Connected sites: a sign-in in the bot's browser, whoever made it.
  onSignInPage: (url) => workspaceServiceHost.noteBrowserSignIn(url),
});
workspaceServiceHost.attachBrowserRuntime(browserRuntime);

let activeLinuxChromeMode: LinuxChromeMode = "native-frame";
let chromeCapability: ChromeCapability = "native-frame";

function currentChromeInput() {
  return {
    platform: process.platform,
    dark: nativeTheme.shouldUseDarkColors,
    reducedTransparency:
      nativeTheme.prefersReducedTransparency ||
      translucencyOff(prefsStore.get()),
    overlayHeight: toolbarHeight(getTitlebarDensity()),
    linuxMode: activeLinuxChromeMode,
  };
}

function refreshWindowChrome(): void {
  const window = aliveMainWindow();
  if (window === null) return;
  const input = currentChromeInput();
  applyWindowChrome(window, input, rendererHost ?? undefined);
  // wco: the window and the view follow the resolved scheme.
  applyThemedBackground(window, input, rendererHost ?? undefined);
}

interface RecreatedWindowState {
  url: string;
  visible: boolean;
  maximized: boolean;
  fullScreen: boolean;
}

function chromeState() {
  return windowChromeState(
    currentChromeInput(),
    chromeCapability,
    aliveMainWindow()?.isFullScreen() ?? false
  );
}

function publishChromeCapability(capability: ChromeCapability): void {
  chromeCapability = capability;
  const state = chromeState();
  publishChromeState();
  logStore().append(
    "main",
    `[window-chrome] ${JSON.stringify({
      ...state,
      sessionType: process.env.XDG_SESSION_TYPE,
      desktop: process.env.XDG_CURRENT_DESKTOP,
      electron: process.versions.electron,
    })}`
  );
}

const windowLifecycle = mainWindowLifecycle({
  platform: process.platform,
  quit: () => app.quit(),
  capture: (): RecreatedWindowState | null => {
    const window = aliveMainWindow();
    if (window === null || rendererHost === null) return null;
    const bounds = window.getNormalBounds();
    store.set("windowWidth", bounds.width);
    store.set("windowHeight", bounds.height);
    store.set("windowX", bounds.x);
    store.set("windowY", bounds.y);
    return {
      url: rendererHost.webContents.getURL(),
      visible: window.isVisible(),
      maximized: window.isMaximized(),
      fullScreen: window.isFullScreen(),
    };
  },
  destroy: () => aliveMainWindow()?.destroy(),
  create: createWindow,
});
export const recreateMainWindow = windowLifecycle.recreateMainWindow;

// The notch starts off on Windows and low-memory machines (notchOnByDefault).
const notchDefault = notchOnByDefault(process.platform, os.totalmem());

/**
 * `~/.abacusai-bot/prefs.json`, the new renderer's prefs row (spec 00 B.2).
 * Read before the window exists for the startup theme; served as `db.prefs`.
 * Nothing reads it before the migrations; if they leave `prefs.json` held by
 * an unresolved commit, it is replaced by one over a session-only copy.
 */
let prefsStore = new PrefsStore({ notchEnabled: notchDefault });
// Read late: the store is replaced once the migrations settle.
workspaceServiceHost.attachPrefs(() => prefsStore);

async function createWindow(restored?: RecreatedWindowState) {
  const Store = (await import("electron-store")).default;
  // A corrupt JSON file would otherwise brick the app on every launch.
  store = new Store<WindowStateSchema>({
    name: "window-state",
    clearInvalidConfig: true,
  });

  // Set before a silent update restart of a hidden window, so the relaunch
  // stays hidden instead of popping over the user's work.
  const startHiddenAfterUpdate =
    (restored !== undefined ? !restored.visible : consumeRelaunchHidden()) ||
    // Started from an installed app's launcher: only its window shows.
    takeStartHiddenForApp();

  const { width: screenWidth, height: screenHeight } =
    screen.getPrimaryDisplay().workAreaSize;

  const defaultWidth = 1200;
  const defaultHeight = 900;

  // 90% of the screen when it is smaller than the default.
  const minWidth =
    screenWidth >= defaultWidth ? defaultWidth : Math.floor(screenWidth * 0.9);
  const minHeight =
    screenHeight >= defaultHeight
      ? defaultHeight
      : Math.floor(screenHeight * 0.9);

  const width = store.get("windowWidth", minWidth) as number;
  const height = store.get("windowHeight", minHeight) as number;
  const x = store.get("windowX", undefined) as number | undefined;
  const y = store.get("windowY", undefined) as number | undefined;

  // The icon ships in resources/ beside app.asar, not inside it.
  const iconPath = resourcePath("icon2.png");
  let appIcon = nativeImage.createFromPath(iconPath);

  // Linux window managers often need a 256x256 icon.
  if (process.platform === "linux" && !appIcon.isEmpty()) {
    appIcon = appIcon.resize({ width: 256, height: 256 });
  }

  // setIcon throws on an image that failed to load; the icon is cosmetic.
  if (process.platform === "darwin" && !appIcon.isEmpty()) {
    app.dock.setIcon(appIcon);
  }
  // A relaunch from a dying instance can come back as a UIElement (no Dock
  // icon, no Cmd-Tab entry); asking for the Dock explicitly undoes that.
  if (process.platform === "darwin") {
    app.setActivationPolicy?.("regular");
    void app.dock?.show();
  }

  activeLinuxChromeMode =
    process.platform === "linux" && useLinuxNativeFrame()
      ? "native-frame"
      : linuxChromeMode(process.env);
  chromeCapability =
    process.platform === "linux" && activeLinuxChromeMode === "native-frame"
      ? "native-frame"
      : "overlay-pending";

  // wco: the stored theme is applied before the window exists, so the first
  // frame is in it (spec 01 §7.7), and the background is the resolved
  // scheme's (transparent only under vibrancy/mica). The legacy renderer
  // sets its own theme through `theme:set`; its options are unchanged.
  const windowOptions = mainWindowOptions({
    prefs: prefsStore,
    nativeTheme,
    chromeInput: currentChromeInput,
    base: {
      width,
      height,
      x,
      y,
      minWidth: 800,
      minHeight: 600,
      icon: appIcon,
      title: APP_DISPLAY_NAME,
      show: false,
      autoHideMenuBar: true,
    },
  });
  const { backgroundColor } = windowOptions;

  // The renderer lives in the RendererHost's view, so an update can replace it.
  const mainWindow = new BaseWindow(windowOptions);
  mainWindowRef = mainWindow;
  {
    const unsubscribeChromeTheme = subscribeWindowChromeTheme(
      nativeTheme,
      refreshWindowChrome
    );
    mainWindow.once("closed", unsubscribeChromeTheme);
  }
  if (restored?.maximized) mainWindow.maximize();
  if (restored?.fullScreen) mainWindow.setFullScreen(true);
  // Screenshot runs only (spec 01 §10.2): an exact content size, zoom 1.
  const devSize = devContentSize(process.env, app.isPackaged);
  if (devSize !== null)
    mainWindow.setContentSize(devSize.width, devSize.height);
  // Connector login windows hang off this so they share its Space.
  setMainWindow(mainWindow);
  const publishFullScreenState = (): void => {
    if (mainWindow.isDestroyed()) return;

    publishWindowState();
    publishChromeState();
  };
  // `window.events` for the oRPC renderer: the whole state, to every view
  // in the window (a swap candidate too, so it flips in current).
  const publishWindowState = (): void => {
    const state = mainWindowState();
    if (state == null) return;
    publishToWindowViews(
      emitBusChannel,
      rpcTransport?.registeredIds("main") ?? [],
      rendererWebContents()?.id ?? null,
      { type: "state", state }
    );
  };
  mainWindow.on("enter-full-screen", publishFullScreenState);
  mainWindow.on("leave-full-screen", publishFullScreenState);
  mainWindow.on("hide", publishWindowState);
  mainWindow.on("show", publishWindowState);
  mainWindow.on("minimize", publishWindowState);
  mainWindow.on("restore", publishWindowState);
  mainWindow.on("focus", publishWindowState);
  mainWindow.on("blur", publishWindowState);
  mainWindow.on("maximize", publishWindowState);
  mainWindow.on("unmaximize", publishWindowState);
  mainWindow.on("closed", () => {
    if (mainWindowRef !== mainWindow) return;
    if (process.platform === "win32") notchController?.dispose();
    notchNotifications.dispose();
    mainWindowRef = null;
    setMainWindow(null);
    rendererHost?.dispose();
    rendererHost = null;
    setActiveRendererHost(null);
    try {
      browserRuntime.disposeAll();
    } catch (error) {
      console.warn("[browser-runtime] cleanup failed", error);
    }
  });
  wireMainNotchEvents(mainWindow, () => notchController?.appChanged());

  // Spellcheck languages: the OS locale when supported, en-US as fallback.
  // The dictionary download goes through the proxy-aware shim in
  // spellcheck-dictionary.ts, which must be set BEFORE the languages, since
  // setting languages triggers the lazy download.
  void (async () => {
    try {
      const spellSession = session.defaultSession;
      const shimBaseUrl = await startSpellcheckDictionaryServer();
      if (shimBaseUrl)
        spellSession.setSpellCheckerDictionaryDownloadURL(shimBaseUrl);
      const available = spellSession.availableSpellCheckerLanguages;
      const osLocale = app.getLocale(); // e.g. "en-US", "de", "pt-BR"
      const preferred = [osLocale, osLocale.split("-")[0], "en-US"].filter(
        (lang, i, arr) => available.includes(lang) && arr.indexOf(lang) === i
      );
      spellSession.setSpellCheckerLanguages(
        preferred.length ? preferred : ["en-US"]
      );
    } catch (err) {
      console.warn("[spellcheck] failed to configure languages", err);
    }
  })();

  mainWindow.on("resized", () => {
    const [width, height] = mainWindow.getSize();
    store.set("windowWidth", width);
    store.set("windowHeight", height);
  });

  mainWindow.on("moved", () => {
    const [x, y] = mainWindow.getPosition();
    store.set("windowX", x);
    store.set("windowY", y);
  });

  // macOS hides the window (dock convention). On Windows/Linux closing the
  // window quits, so with work running the close becomes a quit and the
  // quit guard asks; idle, the window closes and the app quits as before.
  mainWindow.on("close", (event) => {
    if (isQuitting()) return;

    if (process.platform === "darwin") {
      event.preventDefault();
      // Hiding a full-screen window leaves its Space behind as a black
      // screen; leave full screen first and hide after the transition.
      if (mainWindow.isFullScreen()) {
        mainWindow.once("leave-full-screen", () => {
          if (!mainWindow.isDestroyed()) mainWindow.hide();
        });
        mainWindow.setFullScreen(false);
        return;
      }
      mainWindow.hide();
      return;
    }

    if (!quitGuard.wouldAsk()) return;
    event.preventDefault();
    quitGuard.request();
  });
  // Windows signs out or shuts down: never hold that up with a question.
  mainWindow.on("session-end", () => quitGuard.release("windows session end"));

  // vite-plugin-electron sets this only while the dev server is running.
  const rendererUrl = process.env.VITE_DEV_SERVER_URL ?? null;

  // Initial load and crash recovery; failures surface via did-fail-load.
  const loadAppContent = (): void => {
    const contents = host.webContents;
    const experienceUrl = experienceRuntime?.activeRendererUrl() ?? null;

    // The document is the generation's (spec 01 §3.6); legacy URLs are
    // exactly what they always were.
    const base: RendererBase | null =
      restored !== undefined
        ? null
        : rendererUrl
          ? { kind: "dev", url: rendererUrl }
          : experienceUrl !== null
            ? { kind: "experience", url: experienceUrl }
            : {
                kind: "file",
                directory: join(import.meta.dirname, "../renderer"),
              };

    if (restored !== undefined) {
      void contents.loadURL(restored.url).catch(() => undefined);
    } else if (base !== null) {
      if (base.kind === "experience")
        // A verified installed experience supersedes the asar baseline.
        console.log(`[experience] serving renderer from ${base.url.href}`);
      notchBase = base;
      const entry = rendererEntry(base);
      void (
        entry.kind === "url"
          ? contents.loadURL(entry.url)
          : contents.loadFile(entry.path)
      ).catch(() => undefined);
    }
  };

  // Shown when the renderer fails to load, so the React ErrorBoundary never
  // mounts. A data: URL works with no disk or network, in the app's language.
  const buildErrorPageUrl = (target: string): string => {
    const text = (key: string): string =>
      nativeT(key)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
    const html = `<!doctype html><html><head><meta charset="utf-8"/>
<style>
  html,body{height:100%;margin:0}
  body{display:flex;flex-direction:column;align-items:center;justify-content:center;
       font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
       background:#2a2a28;color:#f5f5f4;text-align:center;padding:24px}
  h1{font-size:24px;margin:0 0 8px}
  p{color:#a8a29e;max-width:420px;margin:0 0 24px}
  button{font:inherit;font-weight:600;color:#fff;background:#7c5cff;border:none;
         border-radius:8px;padding:12px 24px;cursor:pointer}
  button:hover{background:#6b4ee6}
</style></head>
<body>
  <h1>${text("loadFailed")}</h1>
  <p>${text("loadFailedDetail")}</p>
  <button onclick="location.href=${JSON.stringify(target)}">${text("retry")}</button>
</body></html>`;
    return "data:text/html;charset=utf-8," + encodeURIComponent(html);
  };
  const errorPageUrl = buildErrorPageUrl(rendererUrl ?? "app://renderer");

  let rendererReloadTimestamps: number[] = [];
  let windowRevealed = false;

  // Runs on the initial view and on each experience swap's replacement.
  const wireRendererContents = (contents: WebContents): void => {
    // The only place a webContents becomes trusted for an RPC port.
    rpcTransport?.registerRendererContents(contents, "main");

    if (process.argv.includes("--devtools")) {
      contents.openDevTools({ mode: "right" });
    }

    if (devSize !== null)
      contents.on("did-finish-load", () => contents.setZoomFactor(1));

    // BaseWindow has no 'ready-to-show'; any view's first load reveals it.
    contents.once("did-finish-load", () => {
      if (windowRevealed || mainWindow.isDestroyed()) return;
      windowRevealed = true;
      // A saved position may be off-screen after a monitor change.
      const displays = screen.getAllDisplays();
      const bounds = mainWindow.getBounds();
      const isVisible = displays.some((d) => {
        const wb = d.workArea;
        return (
          bounds.x + bounds.width > wb.x &&
          bounds.x < wb.x + wb.width &&
          bounds.y + bounds.height > wb.y &&
          bounds.y < wb.y + wb.height
        );
      });
      if (!isVisible) {
        mainWindow.center();
      }
      publishChromeCapability(chromeCapability);
      // A silent update restart of a hidden window comes back hidden.
      if (!startHiddenAfterUpdate) mainWindow.show();
      if (chromeCapability === "overlay-pending") {
        let retryTimer: ReturnType<typeof setTimeout> | undefined;
        mainWindow.once("closed", () => clearTimeout(retryTimer));
        const probeAfterShow = (): void => {
          if (mainWindow.isDestroyed() || mainWindowRef !== mainWindow) return;
          if (waitForChromeProbeWindow(mainWindow, probeAfterShow)) return;
          void probeWindowChrome(
            async () => {
              const current = host.webContents;
              const geometry = (await current.executeJavaScript(
                OVERLAY_PROBE_SCRIPT
              )) as OverlayGeometry | null;
              if (current !== host.webContents)
                throw new Error("Renderer swapped during chrome probe");
              return geometry;
            },
            () =>
              mainWindow.isDestroyed() ||
              mainWindow.isMinimized() ||
              mainWindow.isFullScreen() ||
              !mainWindow.isVisible()
          )
            .then(async (result) => {
              if (mainWindow.isDestroyed() || mainWindowRef !== mainWindow)
                return;
              if (
                result === "retry-later" ||
                mainWindow.isMinimized() ||
                mainWindow.isFullScreen() ||
                !mainWindow.isVisible()
              ) {
                if (!waitForChromeProbeWindow(mainWindow, probeAfterShow))
                  retryTimer = setTimeout(probeAfterShow, 250);
                return;
              }
              publishChromeCapability(
                result === "available" ? "overlay" : "overlay-unavailable"
              );
              if (result === "available" || process.platform !== "linux")
                return;
              persistLinuxNativeFrame();
              await recreateMainWindow();
            })
            .catch((error) => {
              console.error("[window-chrome] recreation failed", error);
            });
        };
        // A silent relaunch may stay hidden. Probe only once native controls
        // can be visible, never mistake a hidden/fullscreen window for failure.
        if (mainWindow.isVisible()) probeAfterShow();
        else mainWindow.once("show", probeAfterShow);
      }
    });

    // Spelling suggestions plus the standard editing actions.
    contents.on("context-menu", (_event, params) => {
      const {
        editFlags,
        misspelledWord,
        dictionarySuggestions,
        isEditable,
        selectionText,
      } = params;
      const template: Electron.MenuItemConstructorOptions[] = [];

      if (misspelledWord) {
        if (dictionarySuggestions.length) {
          for (const suggestion of dictionarySuggestions) {
            template.push({
              label: suggestion,
              click: () => contents.replaceMisspelling(suggestion),
            });
          }
        } else {
          template.push({
            label: nativeT("noSpellingSuggestions"),
            enabled: false,
          });
        }
        template.push({
          label: nativeT("addToDictionary"),
          click: () =>
            contents.session.addWordToSpellCheckerDictionary(misspelledWord),
        });
        template.push({ type: "separator" });
      }

      if (isEditable || selectionText) {
        template.push(
          {
            role: "cut",
            label: nativeT("cut"),
            enabled: isEditable && editFlags.canCut,
          },
          { role: "copy", label: nativeT("copy"), enabled: editFlags.canCopy },
          {
            role: "paste",
            label: nativeT("paste"),
            enabled: isEditable && editFlags.canPaste,
          },
          { type: "separator" },
          {
            role: "selectAll",
            label: nativeT("selectAll"),
            enabled: editFlags.canSelectAll,
          }
        );
      }

      if (template.length) {
        Menu.buildFromTemplate(template).popup({ window: mainWindow });
      }
    });

    contents.setWindowOpenHandler((details) => {
      const localPath = localPathOfFileUrl(details.url);
      // The app's own page (a modified click on an in-app link) is no file.
      if (
        localPath != null &&
        localPath === localPathOfFileUrl(contents.getURL())
      )
        return { action: "deny" };
      // A file: link opening a window: the same checks as a click on it.
      if (localPath != null) void openLocalPath(localPath);
      // Same scheme check as an explicit "open externally" click.
      else if (isSafeExternalUrl(details.url))
        void shell.openExternal(
          withUpgradeReturn(details.url, abacusAppHost(), nativeLocaleTag())
        );
      else console.warn("[Shell] Refused to open a window for", details.url);
      return { action: "deny" };
    });

    // A <webview>'s privileges come from its attributes (`preload` runs with
    // full Node, `nodeintegration` hands the guest `require`), and the panes
    // render agent-written HTML. Stripped here no matter what the tag asked.
    contents.on("will-attach-webview", (_event, webPreferences, params) => {
      delete webPreferences.preload;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInSubFrames = false;
      webPreferences.contextIsolation = true;
      // Electron reads the attributes back, so they go too.
      delete params.preload;
      delete params.nodeintegration;
      delete params.nodeintegrationinsubframes;
      // A page the agent made gets only its saved data, the same store its
      // installed app uses (artifact-apps.ts).
      if (isPagePreviewUrl(params.src ?? "")) {
        webPreferences.preload = join(
          import.meta.dirname,
          "../preload/index.cjs"
        );
        webPreferences.additionalArguments = ["--abacus-window=artifact-app"];
        webPreferences.sandbox = true;
      }
    });
    contents.on("did-attach-webview", (_event, webview) =>
      servePageStore(webview)
    );

    // A reload of the live renderer must dispose its browser views first, or
    // crash recovery leaks hidden Chromium pages with no owner. Only the live
    // view: a swap candidate's load must not touch the running panes.
    contents.on(
      "did-start-navigation",
      (_event, _url, isSameDocument, isMainFrame) => {
        if (contents !== rendererWebContents()) return;
        if (isMainFrame && !isSameDocument) browserRuntime.disposeAll();
      }
    );

    // Renderer failure recovery acts only on the live view; a swap candidate's
    // failure is the swap's own error. Auto-reload up to 2x per rolling 60s,
    // then ask the user.
    contents.on("render-process-gone", (_event, details) => {
      if (contents !== rendererWebContents()) return;
      console.error(
        `[recovery] render-process-gone: ${details.reason} (exit ${details.exitCode ?? "?"})`
      );
      // 'clean-exit' is a reload we asked for, not a crash.
      if (details.reason === "clean-exit") return;

      const now = Date.now();
      rendererReloadTimestamps = rendererReloadTimestamps.filter(
        (t) => now - t < 60_000
      );
      if (rendererReloadTimestamps.length < 2) {
        rendererReloadTimestamps.push(now);
        console.warn(
          `[recovery] renderer gone (${details.reason}), auto-reloading`
        );
        loadAppContent();
        return;
      }

      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: "error",
        buttons: [nativeT("restart"), nativeT("quit")],
        defaultId: 0,
        cancelId: 1,
        title: APP_DISPLAY_NAME,
        message: nativeT("crashMessage"),
        detail: nativeT("crashDetail"),
      });
      // `quit`, not `exit`: before-quit tears the terminal PTYs down first.
      // The user answered already: no second question.
      if (choice === 0) app.relaunch();
      quitGuard.allow("the renderer crashed");
      app.quit();
    });

    contents.on("unresponsive", () => {
      if (contents !== rendererWebContents()) return;
      console.error("[recovery] renderer unresponsive");
      const choice = dialog.showMessageBoxSync(mainWindow, {
        type: "warning",
        buttons: [nativeT("wait"), nativeT("reload")],
        defaultId: 0,
        cancelId: 0,
        title: APP_DISPLAY_NAME,
        message: nativeT("unresponsiveMessage"),
        detail: nativeT("unresponsiveDetail"),
      });
      if (choice === 1) {
        loadAppContent();
      }
    });

    // The entry point failed: show the window (first paint never comes) with
    // the local error page.
    contents.on(
      "did-fail-load",
      (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (contents !== rendererWebContents()) return;
        // -3 is ERR_ABORTED (our own navigations); also skip sub-frames and
        // the error page reloading itself.
        if (!isMainFrame || errorCode === -3) return;
        if (validatedURL && validatedURL.startsWith("data:text/html")) return;
        console.warn(
          `[recovery] did-fail-load (${errorCode} ${errorDescription}), showing error page`
        );
        if (!mainWindow.isDestroyed()) {
          mainWindow.show();
          void contents.loadURL(errorPageUrl).catch(() => undefined);
        }
      }
    );
  };

  const host = new RendererHost({
    backgroundColor,
    webPreferences: {
      preload: join(import.meta.dirname, "../preload/index.cjs"),
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: true,
      webviewTag: true,
    },
    window: mainWindow,
    wire: wireRendererContents,
    readiness: rendererReadiness,
  });
  rendererHost = host;
  setActiveRendererHost(host);
  if (isLowEndMachine())
    throttleMainWindowWhileHidden({
      window: mainWindow,
      contents: () => rendererWebContents(),
      busy: () => workspaceServiceHost.hasActiveAgentTurn(),
    });
  reloadRendererContent = () => {
    if (rendererHost === host) loadAppContent();
  };
  // An activation still waiting on readiness (no window was up to swap)
  // settles on this window's first document, which is its bundle.
  rendererSwaps.adopt(host);

  loadAppContent();
}

const PICKED_FILE_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".heic": "image/heic",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".json": "application/json",
  ".xml": "application/xml",
  ".csv": "text/csv",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".html": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".ts": "text/typescript",
  ".jsx": "text/javascript",
  ".tsx": "text/typescript",
  ".py": "text/x-python",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".log": "text/plain",
  ".sh": "text/x-shellscript",
  ".bat": "text/x-bat",
  ".toml": "text/plain",
  ".ini": "text/plain",
  ".cfg": "text/plain",
  ".env": "text/plain",
  ".doc": "application/msword",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
};

/**
 * The about panel and the application menu, labelled in the app's language
 * (native-language.ts). Every item but Quit keeps its role, so it acts as
 * Electron's default menu does; the Window menu keeps its role too, which is
 * how macOS lists the open windows in it. Quit asks first when work runs.
 */
function updateApplicationMenu(
  /** macOS: the focused installed app's menu, shown as "App". */
  appItems: Electron.MenuItemConstructorOptions[] | null = null
): void {
  app.setAboutPanelOptions({
    applicationName: APP_DISPLAY_NAME,
    applicationVersion: app.getVersion(),
    copyright: `Copyright © ${new Date().getFullYear()} Abacus.AI`,
    credits: nativeT("credits"),
    website: "https://github.com/abacusai/abacusai-bot/blob/main/README.md",
    iconPath: resourcePath("icon2.png"),
  });
  const named = { app: APP_DISPLAY_NAME };
  const edit: Electron.MenuItemConstructorOptions = {
    label: nativeT("edit"),
    submenu: [
      { role: "undo", label: nativeT("undo") },
      { role: "redo", label: nativeT("redo") },
      { type: "separator" },
      { role: "cut", label: nativeT("cut") },
      { role: "copy", label: nativeT("copy") },
      { role: "paste", label: nativeT("paste") },
      { role: "selectAll", label: nativeT("selectAll") },
    ],
  };
  const view: Electron.MenuItemConstructorOptions = {
    label: nativeT("view"),
    submenu: [
      { role: "reload", label: nativeT("reload") },
      { role: "forceReload", label: nativeT("forceReload") },
      { role: "toggleDevTools", label: nativeT("developerTools") },
      { type: "separator" },
      { role: "resetZoom", label: nativeT("resetZoom") },
      { role: "zoomIn", label: nativeT("zoomIn") },
      { role: "zoomOut", label: nativeT("zoomOut") },
      { type: "separator" },
      { role: "togglefullscreen", label: nativeT("fullScreen") },
    ],
  };
  if (process.platform !== "darwin") {
    // Electron's default menu, with Quit (Ctrl+Q on Linux, none on Windows,
    // as the default has it) asking first.
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: nativeT("file"),
          submenu: [
            {
              label: nativeT("quit"),
              ...(process.platform === "linux"
                ? { accelerator: "Ctrl+Q" }
                : {}),
              click: () => quitGuard.request(),
            },
          ],
        },
        edit,
        view,
        {
          role: "windowMenu",
          label: nativeT("window"),
          submenu: [
            { role: "minimize", label: nativeT("minimize") },
            { role: "close", label: nativeT("close") },
          ],
        },
      ])
    );
    return;
  }
  // The default menu labels its items from app.name, which keeps the hyphen.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: APP_DISPLAY_NAME,
        submenu: [
          { role: "about", label: nativeT("aboutApp", named) },
          { type: "separator" },
          { role: "services", label: nativeT("services") },
          { type: "separator" },
          { role: "hide", label: nativeT("hideApp", named) },
          { role: "hideOthers", label: nativeT("hideOthers") },
          { role: "unhide", label: nativeT("showAll") },
          { type: "separator" },
          {
            label: nativeT("quitApp", named),
            accelerator: "Command+Q",
            click: () => quitGuard.request(),
          },
        ],
      },
      ...(appItems
        ? [{ label: nativeT("installedAppMenu"), submenu: appItems }]
        : []),
      {
        label: nativeT("file"),
        submenu: [{ role: "close", label: nativeT("close") }],
      },
      edit,
      view,
      {
        role: "windowMenu",
        label: nativeT("window"),
        submenu: [
          { role: "minimize", label: nativeT("minimize") },
          { role: "zoom", label: nativeT("zoom") },
          { type: "separator" },
          { role: "front", label: nativeT("front") },
        ],
      },
    ])
  );
}

/** Loads the app's language for native words and relabels the menu when it changed. */
async function applyNativeLanguage(): Promise<void> {
  try {
    if (await setNativeLanguage(appLanguage(prefsStore.get().language).ui)) {
      updateApplicationMenu();
      relabelAppWindows();
    }
  } catch (error) {
    console.error(
      "[i18n] native language failed; keeping the current one",
      error
    );
  }
}

/**
 * Every way a local file is opened goes through here: a file link in a chat,
 * a file: URL handed to "open externally", a file: link opening a window.
 * Any file that exists opens; one the OS would run is shown in its folder.
 */
const openLocalPath = async (filePath: string): Promise<OpenFilePathResult> => {
  const decision = decideLocalOpen(filePath);
  if (decision.action === "refuse") {
    console.warn("[Shell] Refused to open path", filePath, decision.reason);
    return { outcome: "refused", reason: decision.reason };
  }
  // The resolved path, which the check ran against; a symlink can be
  // re-pointed between check and open.
  if (decision.action === "reveal") {
    console.info("[Shell] Revealed", decision.reason, "path", filePath);
    shell.showItemInFolder(decision.path);
    return { outcome: "revealed", reason: decision.reason };
  }
  await shell.openPath(decision.path);
  return { outcome: "opened" };
};

/**
 * The plan onboarding ended on, for the prediction report: the cached account,
 * else read again (three tries, 20 s apart) while the account or its plan is
 * not known yet, so a free user is not left out because the first read was
 * still in flight. Undefined without an Abacus key or a known plan.
 */
const onboardingPlan = async (): Promise<"free" | "paid" | undefined> => {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (resolveAbacusApiKey() == null) return undefined;
    if (attempt > 0) await new Promise((done) => setTimeout(done, 20_000));
    // A retry reads the account fresh: the cached one is what was unknown.
    const account =
      (attempt === 0 ? cachedAbacusAccount() : null) ??
      (await fetchAbacusAccount(attempt > 0).catch(() => null));
    // No account yet, or one whose plan is not known yet: read it again.
    const tier = abacusPlanTier(account);
    if (tier === "free") return "free";
    if (tier === "basic" || tier === "paid") return "paid";
  }
  return undefined;
};

/**
 * The bodies of the top-level `window.api` handlers, as named operations: the
 * `ipcMain` handlers registered in `whenReady` and the oRPC procedures
 * (main/rpc) both call these, so neither carries its own copy.
 */
const appOperations: AppOperations = {
  ...nodeFileOperations,
  async relookDocument(path, look, design) {
    const { relookDocument } =
      await import("./services/agent-tools/docs-system/relook");
    const done = await relookDocument(
      path,
      look as Parameters<typeof relookDocument>[1],
      design
    );
    // A preview already showing the file reloads, the way its own reload
    // button does (a file view refuses any other URL), then repaints.
    const url = pathToFileURL(done.path).href;
    for (const contents of electronWebContents.getAllWebContents())
      if (!contents.isDestroyed() && contents.getURL().split("#")[0] === url) {
        contents.once("did-finish-load", () => {
          for (const wait of [300, 1000, 2500])
            setTimeout(() => {
              if (!contents.isDestroyed()) contents.invalidate();
            }, wait);
        });
        contents.reload();
      }
    return done;
  },
  async documentDesigns(path) {
    const { designsFor } =
      await import("./services/agent-tools/docs-system/relook");
    return designsFor(path);
  },
  async openFolderDialog() {
    const result = await showOpenDialogFromApp({
      properties: ["openDirectory", "dontAddToRecent", "createDirectory"],
      title: nativeT("selectFolder"),
    });
    return result?.filePaths?.[0] || null;
  },

  // `kind: 'image'` narrows the picker for the composer's "Images" item;
  // `'theme'` picks one colour theme file (Appearance), read only under the cap.
  async openFilesDialog(kind) {
    const imagesOnly = kind === "image";
    const theme = kind === "theme";
    const result = await showOpenDialogFromApp({
      properties: theme ? ["openFile"] : ["openFile", "multiSelections"],
      title: imagesOnly
        ? nativeT("selectImages")
        : theme
          ? nativeT("selectTheme")
          : nativeT("selectFiles"),
      ...(theme
        ? {
            filters: [
              { name: nativeT("themes"), extensions: ["json", "jsonc"] },
            ],
          }
        : {}),
      ...(imagesOnly
        ? {
            filters: [
              {
                name: nativeT("images"),
                extensions: [
                  "png",
                  "jpg",
                  "jpeg",
                  "gif",
                  "webp",
                  "bmp",
                  "svg",
                  "ico",
                  "heic",
                  "tiff",
                ],
              },
            ],
          }
        : {}),
    });

    if (result.canceled || !result.filePaths?.length) return null;

    const files = await Promise.all(
      result.filePaths.map(async (filePath) => {
        const { size } = await fs.stat(filePath);
        const data =
          theme && size > THEME_FILE_MAX_BYTES
            ? new Uint8Array(0)
            : await fs.readFile(filePath);
        const ext = path.extname(filePath).toLowerCase();
        const mimeType = PICKED_FILE_MIME[ext] || "application/octet-stream";
        return {
          path: filePath,
          name: path.basename(filePath),
          data,
          mimeType,
          size,
        };
      })
    );

    return files;
  },

  async openExternal(url) {
    // A file the agent made, shown in the preview pane, and then sent out.
    const localPath = localPathOfFileUrl(url);
    if (localPath != null) {
      await openLocalPath(localPath);
      return;
    }
    if (!isSafeExternalUrl(url)) {
      // Refused rather than thrown: the callers are click handlers that do
      // not await.
      console.warn("[Shell] Refused to open", url);
      return;
    }
    await shell.openExternal(
      withUpgradeReturn(url, abacusAppHost(), nativeLocaleTag())
    );
  },

  openFilePath: openLocalPath,

  showItemInFolder(filePath) {
    shell.showItemInFolder(filePath);
  },

  saveCopy: (items) =>
    saveCopies(items, {
      defaultDir: app.getPath("downloads"),
      saveFile: async (defaultPath) => {
        const result = await showSaveDialogFromApp({
          title: nativeT("saveCopy"),
          defaultPath,
          properties: ["createDirectory", "showOverwriteConfirmation"],
        });
        return result.canceled || !result.filePath ? null : result.filePath;
      },
      pickFolder: async (defaultPath) => {
        const result = await showOpenDialogFromApp({
          title: nativeT("saveCopiesTo"),
          defaultPath,
          buttonLabel: nativeT("saveHere"),
          properties: ["openDirectory", "createDirectory", "dontAddToRecent"],
        });
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
    }),

  startFileDrag(webContentsId, filePath) {
    const contents = electronWebContents.fromId(webContentsId);
    if (contents == null || !isSiteExport(filePath)) return;
    const icon = nativeImage.createFromPath(resourcePath("icon2.png"));
    contents.startDrag({
      file: filePath,
      icon: icon.isEmpty() ? icon : icon.resize({ width: 32, height: 32 }),
    });
  },

  appVersion: () => app.getVersion(),
  systemLanguages: () => osLanguages(),
  homeDir: () => os.homedir(),
  botHome: () => abacusBotHome(),
  legacyInstall: () => legacyInstall,
  updatedFrom: () => updatedFrom,
  introDueSince: () => introDueSince,
  freshInstall: () => freshInstall,

  // Relaunch after adding skills so new agent processes load them at startup.
  // Asks first like any quit the user starts; relaunches once it goes.
  restartApp() {
    relaunchAfterQuit = true;
    quitGuard.request();
  },

  quitGuard: {
    state: () => quitGuard.state(),
    answer: (answer) => quitGuard.answer(answer),
  },

  deleteAllData() {
    requestDataReset(app, resetUserDataDirectories);
  },

  // First-run milestones; see services/debug-sync/funnel-beacon.ts.
  reportFunnelStep(step, detail, once) {
    if (!isFunnelStep(step)) return;
    // `once`: the persisted first-time report (spec 06 §6.5).
    // Main-only counts. The renderer cannot supply their details.
    if (
      [
        "user_complaint_repeat",
        "chat_category",
        "credit_closing",
        "paid_feature_ask",
        "turn_provider",
        "site_type",
      ].includes(step)
    )
      return;
    if (step === "onboarding_done") {
      // Only a confirmed free account starts the prediction clock.
      void onboardingPlan().then((plan) => reportFunnelStepOnce(step, plan));
    } else if (once === true) reportFunnelStepOnce(step, funnelDetail(detail));
    else reportFunnelStep(step, funnelDetail(detail));
    // The offer's steps also go on the account, whatever the diagnostics toggle:
    // the offer is counted per account, and they carry nothing but the step.
    const offerStep = onboardingOfferAccountStep(step);
    if (offerStep != null) reportOnboardingOffer(offerStep);
    // So are a feature intro's: the platform shows each one once per account.
    const introStep = featureIntroAccountStep(step);
    if (introStep != null) reportFeatureIntro(funnelDetail(detail), introStep);
    // A launched feature's use, counted per account (counts, no names), only
    // with the diagnostics toggle on, like the beacon.
    const use = featureAccountStep(step);
    if (use != null && funnelSyncEnabled())
      reportFeatureStep(use.feature, use.step, funnelDetail(detail));
    // The website's prompt was run or passed over: the account lets go of it,
    // whatever the diagnostics toggle, so no other install runs it again.
    if (step === "website_prompt_run" || step === "website_prompt_skipped")
      takeWebsitePrompt();
  },

  // The local account; see shared/account.ts for why it is optional.
  account: {
    get: () => readAccountState(),
    skip: () => {
      const state = accountChanged(skipOnboarding());
      workspaceServiceHost.onboardingFinished();
      return state;
    },
    signOut: () => accountChanged(signOut()),
    forget: () => accountChanged(forgetAccount()),
  },

  // A summary of this run plus every retained day of logs: the run someone
  // reports is rarely the one still going.
  async saveLogs(rendererLogs) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const result = await showSaveDialogFromApp({
      title: nativeT("saveLogs"),
      defaultPath: path.join(
        app.getPath("downloads"),
        `abacusai-bot-logs-${stamp}.zip`
      ),
      filters: [{ name: nativeT("zipArchives"), extensions: ["zip"] }],
    });
    if (result.canceled || !result.filePath) return { success: false };

    try {
      const summary = buildLogDump({
        appVersion: app.getVersion(),
        isPackaged: app.isPackaged,
        homeDir: abacusBotHome(),
        rendererLogs: typeof rendererLogs === "string" ? rendererLogs : "",
        sessions: workspaceServiceHost.collectAgentDiagnostics(),
        environment: collectEnvironmentInfo({
          resourcesPath: resourcesRoot(),
          agentEntry: agentEntry(),
          artifactError: resolveArtifactError(),
        }),
        retainedDays: RETENTION_DAYS,
        account: await collectAccountForDump(),
        ...(await collectUsageForDump()),
      });

      const files: ZipFile[] = [
        { name: "summary.txt", content: Buffer.from(summary, "utf-8") },
      ];

      // `files()` flushes first, so the lines written a moment ago are in.
      for (const file of logStore().files()) {
        try {
          files.push({
            name: `logs/${file.name}`,
            content: await fs.readFile(file.path),
          });
        } catch {
          // A file that vanished mid-dump costs its day, not the bundle.
        }
      }

      await fs.writeFile(result.filePath, buildZip(files));
      return { success: true, filePath: result.filePath };
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  },

  showNotification(title, body, metadata, attention, clicked, action, shown) {
    notchNotifications.notify(
      { ...attention, botReply: metadata?.kind === "bot" },
      () => {
        // Gated here, the one place every notification passes through.
        const prefs = readNotificationSettings();
        if (!prefs.enabled) return;
        const notification = new Notification({
          title,
          body,
          silent: notificationSilent(),
          // macOS and Windows show the button; elsewhere the notice's own click opens it.
          ...(action == null
            ? {}
            : { actions: [{ type: "button" as const, text: action.label }] }),
        });
        const open = (
          target: NotificationMetadata | undefined,
          onButton: boolean
        ): void => {
          liveNotifications.delete(notification);
          clicked?.(onButton);
          const win = revealMainWindow();
          // Consumed by the onNotificationClicked subscriber in app.tsx.
          if (win && target) {
            rendererWebContents()?.send("notification-clicked", target);
            emitBusChannel("system", {
              type: "notification-clicked",
              metadata: target,
            });
          }
        };
        notification.on("click", () => open(metadata, false));
        if (action != null)
          notification.on("action", () => open(action.metadata, true));
        notification.on("close", () => liveNotifications.delete(notification));
        notification.on("failed", () => liveNotifications.delete(notification));
        if (shown != null) notification.once("show", shown);
        keepNotification(notification);
        notification.show();
      }
    );
  },

  // The picker lives here (needs the focused window); the service validates
  // and copies. Always global scope.
  async importLocalSkills(request) {
    const kind = request?.kind === "folder" ? "folder" : "file";
    const result = await showOpenDialogFromApp({
      title:
        kind === "folder"
          ? nativeT("selectSkillFolders")
          : nativeT("selectSkillFiles"),
      properties:
        kind === "folder"
          ? ["openDirectory", "multiSelections", "dontAddToRecent"]
          : ["openFile", "multiSelections", "dontAddToRecent"],
      ...(kind === "file"
        ? { filters: [{ name: nativeT("skill"), extensions: ["md"] }] }
        : {}),
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { success: false, cancelled: true };
    }
    return workspaceServiceHost.skillsService.importFromPaths({
      paths: result.filePaths,
      kind,
    });
  },

  showAboutPanel: () => app.showAboutPanel(),

  async setTitlebarDensity(value) {
    const density = setTitlebarDensity(value);
    {
      refreshWindowChrome();
      publishChromeState();
      if (process.platform === "darwin") await recreateMainWindow();
    }
    return { density, appliesOnRestart: false };
  },

  loginItem: createLoginItem(app),

  takeOpenLink: () => openLinks.take(),
  artifactApps: {
    list: () => appsList(),
    status: (target, sessionId) => appStatus(target, sessionId),
    install: (target, sessionId) =>
      workspaceServiceHost.deliverPage(target, sessionId, () =>
        installApp(target, sessionId)
      ),
    installKept: (id) => installKeptApp(id),
    uninstall: (id) => uninstallApp(id),
    remove: (id) => deleteApp(id),
    sendCopy: (target) => sendCopy({ page: target }),
    open: (id) => void openInstalledAppWindow(id, "chat"),
  },

  markRendererActivity() {
    lastRendererActivity = Date.now();
  },
};

/** The main window's state, as `window.state` reports it. */
function mainWindowState(): WindowState | null {
  const window = aliveMainWindow();
  if (window === null) return null;
  return {
    fullScreen: window.isFullScreen(),
    focused: window.isFocused(),
    hidden: !window.isVisible() || window.isMinimized(),
    maximized: window.isMaximized(),
  };
}

/**
 * Chrome moved (capability, full screen or density): the legacy renderer hears
 * `window:chrome-changed` only in wco mode; the oRPC renderer gets
 * `window.events` `{ type: "chrome" }` always.
 */
function publishChromeState(): void {
  const contents = rendererWebContents();
  if (contents == null) return;
  const chrome: WindowChromeState = chromeState();
  // The legacy renderer: the live view only, as before.
  publishToWindowViews(
    emitBusChannel,
    rpcTransport?.registeredIds("main") ?? [],
    contents.id,
    { type: "chrome", chrome }
  );
}

/** Null until whenReady has registered the IPC handlers. */
let rpcTransport: MessagePortTransport | null = null;
let notchController: NotchController | null = null;
// Native notices from main (the status board's, a sender waiting): they reach a closed window.
workspaceServiceHost.attachUserNotifier(
  (notice) =>
    appOperations.showNotification(
      notice.title,
      notice.body,
      notice.metadata,
      { kind: "needs-you", dedupeKey: notice.dedupeKey },
      notice.clicked,
      notice.action,
      notice.shown
    ),
  () => aliveMainWindow()?.isFocused() === true
);

const notchNotifications = new NotchNotificationPolicy({
  enabled: () => prefsStore.get().notch?.showInNotch === true,
  presented: (key) => notchController?.hasPresented(key) ?? false,
});
let notchBase: RendererBase | null = null;
const accountChanged = <T>(state: T): T => {
  notchController?.appChanged();
  return state;
};

/**
 * Mount the oRPC router on the MessagePort transport, beside the legacy IPC
 * (spec 00 A.4). Called once, after the handlers it shares operations with.
 */
function wireNotchContents(contents: WebContents): void {
  rpcTransport?.registerRendererContents(contents, "notch");
}

function installRpc(host: HostOperations): void {
  notchController = new NotchController({
    platform: process.platform,
    packaged: app.isPackaged,
    preload: join(import.meta.dirname, "../preload/index.cjs"),
    prefs: () => prefsStore.get(),
    base: () => notchBase,
    readiness: rendererReadiness,
    wire: wireNotchContents,
    unregister: (id) => rpcTransport?.unregisterRendererContents(id),
    revealMain: revealMainWindow,
    mainState: () => ({
      visible:
        (mainWindowRef?.isVisible() ?? false) && !mainWindowRef?.isMinimized(),
      focused: mainWindowRef?.isFocused() ?? false,
      signedIn:
        readAccountState().onboarded && canSignOutOfAbacus(readSettings()),
    }),
    publish: (webContentsId, event) =>
      emitBusChannel("notch", { webContentsId, event }),
    command: (command) => emitBusChannel("notch-open", command),
  });
  prefsStore.onChanged(() => notchController?.schedule());
  prefsStore.onChanged((row, previous) =>
    workspaceServiceHost.prefsChanged(row, previous)
  );
  mainEventBus.listen(
    (event) => event.type === "credentials-changed",
    () => notchController?.appChanged()
  );
  const cueArbiter = new CueArbiter({
    windows: {
      mainRendererId: () => rendererWebContents()?.id ?? null,
      mainFocused: () => mainWindowRef?.isFocused() ?? false,
      audible: () =>
        mainWindowRef?.isFocused()
          ? (rendererWebContents()?.id ?? null)
          : (notchController?.audible() ?? rendererWebContents()?.id ?? null),
      canPlay: (id) =>
        id === rendererWebContents()?.id ||
        notchController?.canPlay(id) === true,
    },
    // Each renderer generation reports its thread once; forget it when gone.
    onWindowGone: (id, forget) => {
      const contents = electronWebContents.fromId(id);
      if (contents == null || contents.isDestroyed()) forget();
      else contents.once("destroyed", forget);
    },
  });
  const deps: RpcDeps = {
    serviceHost: workspaceServiceHost,
    host,
    app: appOperations,
    browserRuntime,
    update: updateService,
    windows: {
      mainRendererId: () => rendererWebContents()?.id ?? null,
      contents: (id) => {
        const contents = electronWebContents.fromId(id);
        return contents == null || contents.isDestroyed() ? null : contents;
      },
      // Every window a port is registered for is the main window's renderer
      // (the live view or a swap candidate); the notch comes later.
      state: (id) =>
        notchController?.state(id) ??
        (rpcTransport?.isRegistered(id) === true ? mainWindowState() : null),
      chrome: (id) =>
        notchController?.owns(id)
          ? null
          : rpcTransport?.isRegistered(id) === true
            ? chromeState()
            : null,
      reportReady: (id, report) => {
        rendererReadiness.report(id, report);
        if (notchController?.owns(id) && report.barrier === "subscriptions")
          notchController.documentReady(id);
        if (
          id === rendererWebContents()?.id &&
          report.barrier === "subscriptions"
        ) {
          workspaceServiceHost.startBackgroundSync();
          notchController?.start();
        }
      },
    },
    bus: mainEventBus,
    tables: createTables({
      bus: mainEventBus,
      sources: workspaceServiceHost,
      prefsStore,
    }),
    ai: workspaceServiceHost.aguiRelay,
    threads: workspaceServiceHost.threadStore,
    trackers: createEventTrackers(mainEventBus),
    cues: cueArbiter,
    notch: notchController,
  };
  rpcTransport = installMessagePortTransport({
    ipcMain,
    router: createRouter(),
    deps,
    readiness: rendererReadiness,
  });
}

// Before `whenReady`, or a dev run shows "Electron" in the menu bar. Keep the
// hyphen: Chromium names its keychain entry (and so the cookie encryption key)
// after this, and on Linux it is the WM_CLASS. Menus and titles use
// APP_DISPLAY_NAME instead.
app.setName("AbacusAI-Bot");

// Privileged schemes must be registered before `whenReady`.
registerAppScheme();

// Two instances would write the same electron-store files and silently lose
// sessions. Losing the lock is not final: a relaunch's child arrives while
// its parent is still dying, so whenReady retries before giving up.
let gotSingleInstanceLock = app.requestSingleInstanceLock();
// Relaunching during staging cancels the pending quit and restores the Dock.
function revealOnRelaunch(): void {
  if (quitAwaitingUpdate != null) {
    quitAwaitingUpdate = null;
    quitUpdateChecked = false;
    // No quit after all: the next one meets running work again (the update
    // marked a quit underway, which would let it straight through).
    clearQuitting();
    quitGuard.calledOff();
  }
  if (process.platform === "darwin" && app.dock?.isVisible() === false)
    void app.dock.show();
  revealMainWindow();
}
// An installed artifact app's launcher (artifact-apps.ts): its own window,
// and the main window stays as it was (hidden when the app was not open).
// On macOS the launcher's link comes as open-url, not in argv; before the
// main window exists it is a cold start, opened once that window is made.
let launchedApp = artifactAppLinkInArgv(process.argv);
let mainWindowStarted = false;
let startHiddenForApp = launchedApp != null;
function takeStartHiddenForApp(): boolean {
  const hidden = startHiddenForApp;
  startHiddenForApp = false;
  return hidden;
}
function startApps(): void {
  startInstalledApps({
    workspaceOf: (sessionId) =>
      workspaceServiceHost.workspaceOfSession(sessionId),
    chatMade: (sessionId, page) =>
      workspaceServiceHost.chatMade(sessionId, page),
    funnel: (step, detail) => {
      if (isFunnelStep(step)) reportFunnelStep(step, funnelDetail(detail));
    },
    openChat: (sessionId) =>
      receiveOpenLink(
        `abacusaibot://open?session=${encodeURIComponent(sessionId)}&src=app_edit`
      ),
    newChat: (dir, draft) =>
      void workspaceServiceHost.addWorkspace(dir).then((added) =>
        openLinks.open({
          sessionId: null,
          draft,
          src: "app_edit",
          ...(added.workspaceId != null && { workspaceId: added.workspaceId }),
        })
      ),
    appMenu: (items) => updateApplicationMenu(items),
    // The last app window closed with the main window hidden: quit, as
    // closing the main window does on Windows and Linux.
    onAllClosed: () => {
      if (process.platform !== "darwin" && !aliveMainWindow()?.isVisible())
        app.quit();
    },
    changed: () => emitBusChannel("system", { type: "installed-apps-changed" }),
  });
  app.on("will-quit", flushAllStores);
}
const openLinks = new OpenLinkInbox({
  reveal: revealOnRelaunch,
  announce: () => emitBusChannel("system", { type: "open-link" }),
  funnel: (src) => reportFunnelStep("opened_from_link", src),
});
const receiveOpenLink = (raw: string | null): void => {
  if (raw == null) return;
  if (app.isReady()) openLinks.receive(raw);
  else void app.whenReady().then(() => openLinks.receive(raw));
};
// A launch that lost the lock asks again every half second; only its first
// ask carries its link, or one click would open it sixty times.
const SINGLE_INSTANCE_RETRY = { retry: true };
function onSecondInstance(
  _event: unknown,
  argv: string[],
  _workingDirectory: string,
  data: unknown
): void {
  const appId = artifactAppLinkInArgv(argv);
  if (appId != null) {
    if ((data as { retry?: unknown } | null)?.retry !== true)
      void app
        .whenReady()
        .then(() => openInstalledAppWindow(appId, "launcher"));
    return;
  }
  revealOnRelaunch();
  if ((data as { retry?: unknown } | null)?.retry !== true)
    receiveOpenLink(openLinkInArgv(argv));
}
// macOS, before `whenReady` too: a link can be what launched the app.
app.on("open-url", (event, url) => {
  event.preventDefault();
  const appId = artifactAppLinkId(url);
  if (appId != null) {
    if (!mainWindowStarted) {
      launchedApp = appId;
      startHiddenForApp = true;
    } else
      void app
        .whenReady()
        .then(() => openInstalledAppWindow(appId, "launcher"));
    return;
  }
  receiveOpenLink(url);
});
if (gotSingleInstanceLock) {
  app.on("second-instance", onSecondInstance);
}

app
  .whenReady()
  .then(async () => {
    if (!gotSingleInstanceLock) {
      // A link's launch: the running app already heard it as second-instance.
      if (isLinkLaunch(process.argv, process.env)) {
        app.quit();
        return;
      }
      // Thirty seconds: a dying parent's shutdown (agent children, connectors)
      // routinely outlives five, and giving up first leaves the user with no
      // app. A genuinely running primary keeps the lock and this process quits.
      for (let attempt = 0; attempt < 60 && !gotSingleInstanceLock; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        gotSingleInstanceLock = app.requestSingleInstanceLock(
          SINGLE_INSTANCE_RETRY
        );
      }
      if (!gotSingleInstanceLock) {
        app.quit();
        return;
      }
      app.on("second-instance", onSecondInstance);
    }

    if (process.argv.includes("--restore-legacy-files")) {
      try {
        const report = await restoreLegacyFiles(profileBaseDir());
        console.log(JSON.stringify(report, null, 2));
        app.exit(report.some((profile) => profile.skipped.length > 0) ? 1 : 0);
      } catch (error) {
        console.error("[restore-legacy-files]", error);
        app.exit(1);
      }
      return;
    }

    registerOpenLinkScheme(app);
    receiveOpenLink(launchLink(process.argv, process.env));

    app.setAppUserModelId("ai.abacus.bot");
    if (legacyInstall && process.platform === "linux") seedLinuxNativeFrame();

    // Serve the renderer CSP as a response header too (see renderer-csp.ts).
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: rendererCspHeaders(details) });
    });

    // F12 toggles DevTools while developing.
    app.on("browser-window-created", (_, window) => {
      window.webContents.on("before-input-event", (_event, input) => {
        if (
          input.type === "keyDown" &&
          input.key === "F12" &&
          !app.isPackaged
        ) {
          window.webContents.toggleDevTools();
        }
      });
    });

    await composeHost({
      serviceHost: workspaceServiceHost,
      hostPlatform: electronHostPlatform,
      beforeInitialize: () => {
        const sessionPrefs = prefsFileAfterMigrations(prefsFile());
        if (sessionPrefs !== prefsFile())
          prefsStore = new PrefsStore({
            file: sessionPrefs,
            notchEnabled: notchDefault,
          });
      },
      afterInitialize: () => {
        // A profile relaunch lands here already signed in, so the sign-in handler
        // that normally restores the stash never ran.
        void fetchAbacusAccount().then((account) => {
          if (account != null)
            workspaceServiceHost.restoreSessionsForAccount(
              accountStashKey(
                account.email,
                readSettings().apiKeys?.[PROVIDER_ENV_VARS.abacus] ?? null
              )
            );
        });
      },
      afterStart: async (hostOperations) => {
        try {
          importLegacyPrefsAtStartup(
            path.join(app.getPath("userData"), "renderer-state.json"),
            prefsStore
          );
          importLegacySoundOptOut(prefsStore, readLegacySoundOptOut());
          if (legacyInstall)
            importLegacyTourSeen(prefsStore, readAccountState().onboarded);
        } catch (error) {
          console.error("[legacy-prefs] startup import failed", error);
        }
        // After the dispatcher: the router shares the handlers' operations.
        installRpc(hostOperations);
        // `prefs.theme` drives the native theme (spec 00 B.2), as `theme:set`
        // does for the legacy renderer.
        followPrefsTheme(prefsStore, nativeTheme, refreshWindowChrome);
        // The menus and dialogs follow the UI language: the OS's until the
        // user picks one, then theirs, the same resolution the renderer uses.
        void applyNativeLanguage();
        prefsStore.onChanged((row, previous) => {
          if (row.language !== previous.language) void applyNativeLanguage();
        });
        // Development acceptance runs only (spec 01 §12); inert when packaged.
        if (import.meta.env.ABACUS_DEV_HARNESS) {
          const { installMutationHarness } =
            await import("./dev/mutation-harness");
          installMutationHarness(workspaceServiceHost, {
            env: process.env,
            isPackaged: app.isPackaged,
          });
        }
      },
    });

    // Reap devices a previous run booted but never shut down (force quit and
    // crashes skip `before-quit`). Only ever touches devices we started.
    void workspaceServiceHost
      .shutdownDevicesBootedByUs()
      .catch(() => undefined);

    // Keep-awake follows the relay's run state too, re-evaluated at every
    // AG-UI run start and terminal (spec 07 review r1 #10), starting from the
    // value it already has (the relay and the cron scheduler started above).
    followMainAgentBusy(workspaceServiceHost.aguiRelay);
    followRoutineDue(workspaceServiceHost);

    // Best-effort cleanup of attachment temp files older than 7 days across
    // every workspace; never blocks startup.
    void (async () => {
      try {
        const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const workspaces = workspaceServiceHost.getMetadata().workspaces ?? [];
        await Promise.all(
          workspaces.map(async (ws) => {
            const wsPath = (ws as { path?: string }).path;
            if (typeof wsPath !== "string" || wsPath.length === 0) return;
            const tempDir = path.join(wsPath, WORKSPACE_DIR_NAME, "temp");
            if (!existsSync(tempDir)) return;
            try {
              const entries = await fs.readdir(tempDir, {
                withFileTypes: true,
              });
              await Promise.all(
                entries.map(async (entry) => {
                  if (entry.name === ".gitignore") return;
                  const full = path.join(tempDir, entry.name);
                  try {
                    const stat = await fs.stat(full);
                    if (stat.mtimeMs < cutoff) {
                      await fs.rm(full, { recursive: true, force: true });
                    }
                  } catch {
                    /* ignore per-entry failures */
                  }
                })
              );
            } catch {
              /* directory unreadable: skip this workspace */
            }
          })
        );
      } catch {
        /* cleanup is non-essential */
      }
    })();

    // Labelled in the app's language, and rebuilt when the user changes it.
    updateApplicationMenu();

    // Relaunch after adding skills so new agent processes load them at startup.

    // The same state the oRPC renderer reads through `window.chrome`.

    // `on`, not `handle`: the renderer must never wait on main to log a line.

    // The local account; see shared/account.ts for why it is optional.

    // First-run milestones; see services/debug-sync/funnel-beacon.ts.

    reportFunnelStep(
      "app_opened",
      (readSettings().apiKeys?.[PROVIDER_ENV_VARS.abacus] ?? "").trim().length >
        0
        ? "signed_in"
        : "signed_out"
    );
    if (openedAtLogin()) reportFunnelStep("opened_at_login");
    reportPendingFunnelSteps();

    // Backs the "Paste image" attach item, which has no paste event to read
    // because the click happens in a menu. Null when there is no image.

    // A user-directed fetch of a user-typed address for staging as an
    // attachment. http/https only, and capped so an endless body cannot wedge
    // the app.

    // Skills management and marketplace (api.skills.*).

    // Global skills layout at startup, even if the Skills dialog never opens.
    try {
      workspaceServiceHost.skillsService.ensureGlobalSkillsLayout();
    } catch {
      /* retried lazily on the first global list/install */
    }
  })
  .then(async () => {
    // Before the first window, so a verified installed experience is served
    // on this launch. On failure the app runs its baseline.
    try {
      experienceRuntime = await initializeExperienceRuntime({
        onRendererChanged: (version) => {
          scheduleRendererSwap(version);
        },
      });
    } catch (error) {
      console.error("[experience] runtime failed to initialize", error);
    }
  })
  .then(() => {
    startApps();
    mainWindowStarted = true;
    return createWindow();
  })
  .then(async () => {
    if (launchedApp != null && !openInstalledAppWindow(launchedApp, "launcher"))
      revealMainWindow();
    updateService.checkForUpdatesOnStartup();

    app.on("activate", function () {
      // Keyed on the main window, not getAllWindows(): the connectors' hidden
      // windows keep that array non-empty when the app's own window is gone.
      if (aliveMainWindow() == null) {
        createWindow();
      } else {
        revealOnRelaunch();
      }
    });

    // macOS and Linux: the OS is going down; ask nothing.
    powerMonitor.on("shutdown", () => quitGuard.release("system shutdown"));

    // A signal (a supervisor, a logout's SIGTERM, Ctrl+C in a terminal) quits
    // at once: nobody is there to answer a question. Registered once ready:
    // Electron sets its own handlers (a plain quit) at startup, and the last
    // one set is the one that runs.
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
      process.on(signal, () => {
        // A quit held under the question goes through with the release;
        // otherwise this is the quit.
        const held = quitGuard.state().phase !== "idle";
        quitGuard.release(`signal ${signal}`);
        if (!held) app.quit();
      });

    powerMonitor.on("lock-screen", () => {});
    powerMonitor.on("unlock-screen", () => {});

    // The connectivity owner reads the OS's network state and hears sleep
    // and wake; agents and routines take their cue from it.
    workspaceServiceHost.connectivity.start(() => net.isOnline());
    powerMonitor.on("suspend", () =>
      workspaceServiceHost.connectivity.suspended()
    );
    powerMonitor.on("resume", () =>
      workspaceServiceHost.connectivity.resumed()
    );

    // CI's proof that the app starts, printed once every module has evaluated
    // and the window exists. A live pid is not proof: an import-time exception
    // puts up Electron's error dialog and waits on it.
    if (process.env.ABACUSAI_BOT_SMOKE_TEST === "1") {
      console.log(SMOKE_TEST_READY);
      const contents = rendererWebContents();
      const exit = await runSmoke({
        renderer: () =>
          contents == null
            ? Promise.resolve("failed")
            : rendererReadiness.wait(contents.id, 90_000),
        rendererReason: () =>
          contents == null
            ? "no main renderer"
            : rendererReadiness.failureReason(contents.id),
        companion: () =>
          process.platform === "linux" || false
            ? "n/a"
            : (notchController?.smokeOutcome() ?? "pending"),
        log: (line) => console.log(line),
      });
      notchController?.dispose();
      app.exit(exit);
    }
  })
  // Once the main window exists, or when the chain failed before it did (the
  // hidden progress window would otherwise keep the process alive).
  .finally(disposeMigrationProgress);

// On macOS the app stays in the dock.
app.on("window-all-closed", windowLifecycle.onWindowAllClosed);

// Squirrel.Mac's quitAndInstall closes all windows before app.quit(), so
// before-quit has not fired and the darwin 'close' handler would hide the
// window, leaving the install spinning forever. Mark the quit before the
// closes. A second seam beside UpdateService.installUpdate().
nativeAutoUpdater.on("before-quit-for-update", () => {
  markQuitting();
});

/** A quit waits at most this long for its log upload. */
const QUIT_LOG_SYNC_MS = 2_500;
let quitGracefulInProgress = false;
let quitUpdateChecked = false;
/** The quit waiting on its update install; a relaunch cancels it. */
let quitAwaitingUpdate: object | null = null;
app.on("before-quit", (event) => {
  // On Windows and Linux, a quit from outside the menu (app.quit() from
  // anywhere) meets running work as the menu's does. Never held: a quit the
  // guard let through or the app's own, one already underway (an update
  // marks it), a data reset, or the OS going down. Never on macOS: a
  // logout's quit comes this way too and holding it cancels the logout;
  // Cmd+Q and the menu asked already. Never without the main window: Cancel
  // would leave an app with no window.
  if (
    process.platform !== "darwin" &&
    aliveMainWindow() !== null &&
    !isQuitting() &&
    !isDataResetPending() &&
    quitGuard.holdQuit()
  ) {
    event.preventDefault();
    return;
  }
  quitGuard.quitStarted();
  if (relaunchAfterQuit) {
    relaunchAfterQuit = false;
    app.relaunch();
  }
  if (
    !isDataResetPending() &&
    !quitUpdateChecked &&
    updateService.getStatus().downloaded &&
    !updateService.getStatus().installing
  ) {
    event.preventDefault();
    quitUpdateChecked = true;
    const quit = {};
    quitAwaitingUpdate = quit;
    // Never waits for a running task: a quit must not hang.
    void updateService
      .installUpdate({ silent: true, quitting: true })
      .then((result) => {
        if (quitAwaitingUpdate !== quit) return;
        quitAwaitingUpdate = null;
        if (!result.success) app.quit();
      });
    return;
  }
  // So the window 'close' handler stops intercepting.
  markQuitting();
  notchController?.dispose();
  notchNotifications.dispose();
  // The progress window refuses to close by itself; free it before the quit.
  disposeMigrationProgress();
  logStore().flush();
  try {
    browserRuntime.disposeAll();
  } catch (error) {
    console.warn("[browser-runtime] cleanup failed", error);
  }
  if (quitGracefulInProgress) return;
  quitGracefulInProgress = true;

  try {
    experienceRuntime?.dispose();
  } catch (error) {
    console.warn("[experience] cleanup failed", error);
  }
  // Quit must wait for this (bounded below): the SIGKILL escalation runs on
  // an unref'd timer, and returning synchronously would let a wedged agent
  // survive quit.
  const agentsStopped = workspaceServiceHost.dispose();

  // Only devices we booted, never ones the user started.
  const needDeviceShutdown = workspaceServiceHost.hasDevicesBootedByUs();
  // The last lines of the run, or an early quit reads as a failed sign-in.
  // Not on a data reset: those logs are being deleted.
  const logsSent = isDataResetPending()
    ? Promise.resolve()
    : workspaceServiceHost.syncLogsBeforeQuit(QUIT_LOG_SYNC_MS);

  event.preventDefault();
  (async (): Promise<void> => {
    // Cleanup must never hang the quit.
    const cap = new Promise<void>((resolve) => setTimeout(resolve, 6_000));
    try {
      await Promise.race([
        cap,
        Promise.all([
          agentsStopped,
          logsSent,
          needDeviceShutdown
            ? workspaceServiceHost.shutdownDevicesBootedByUs()
            : Promise.resolve(),
        ]),
      ]);
    } catch (err) {
      console.warn("[quit] graceful shutdown failed:", err);
    } finally {
      app.exit(0);
    }
  })();
});
