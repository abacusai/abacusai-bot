/**
 * "Install as app" on a files card row: a page the agent made (a served
 * URL or an html file) gets a launcher entry and opens in a window of its own
 * (desktop only). The host decides what can be installed; decks, PDFs, other
 * files and sites elsewhere never offer it. Once installed, the row opens it.
 * Its ⋯ menu has "Send a copy": the page as one html file, without its data.
 */
import { freeLimitOf } from "@abacus-ai/contract/billing-plan";
import type { DeliverableKind } from "@abacus-ai/contract/deliverables";
import { useRouterState } from "@tanstack/react-router";
import { Store, useSelector } from "@tanstack/react-store";
import { AppWindow, FileDown, MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  clearInstall,
  installHighlight,
  samePage,
} from "#renderer/lib/install-highlight";
import { IS_ELECTRON } from "#renderer/lib/platform";
import { showError, showInfo } from "#renderer/lib/toast";
import { requestPlanDialog } from "#renderer/lib/upgrade-dialog";
import { useAppContext } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "#renderer/ui/dropdown-menu";

const PAGE = /\.html?$/i;
/**
 * After an update, the first Install button the user sees shows in the accent
 * colour, once per install: the page it is on, while it stays on screen;
 * SPENT once it has gone, so every Install after it is the plain one.
 */
const SPENT = "\0spent";
/** Whether this install may still show its accent Install, and how it says it did (the feature side keeps it). */
export interface InstallAccent {
  due: boolean;
  shown: () => void;
}
const accentPage = new Store<string | null>(null);
/** The view (route path) the accent Install showed in. */
let accentView: string | null = null;
/**
 * Every row of the same page (its URL and its file) follows an install; an
 * install or uninstall elsewhere (the app's own window) comes from the host,
 * passed on by the shell (InstalledAppsHost).
 */
export const INSTALLED_APPS_CHANGED = "abacus-installed-apps-changed";
const CHANGED = INSTALLED_APPS_CHANGED;
const LOCAL_URL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;

interface Props {
  /** The row's absolute path, or its URL. */
  target: string;
  sessionId: string | null;
  /** What the agent said the page is; else the host's guess from the page. */
  kind?: DeliverableKind;
  /** The chat's workspace root, for a sandbox's /workspace/... path. */
  workspaceRoot?: string | null;
  /** The once-after-an-update accent Install; absent: never. */
  installAccent?: InstallAccent;
}

const InstallApp = ({
  target,
  sessionId,
  kind,
  workspaceRoot,
  installAccent,
}: Props) => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const apps = transport.client.system.artifactApps;
  // Its app when kept (a tool or game, from when it was presented) or installed.
  const [appId, setAppId] = useState<string | null>(null);
  const [installed, setInstalled] = useState(false);
  const [installable, setInstallable] = useState(false);
  // Why it cannot be kept, when it cannot: said in the menu instead of an
  // Install that would only fail.
  const [why, setWhy] = useState<string | null>(null);
  // A page to read (a site, a document): Share stays the row's main action
  // and Install waits in its ⋯ menu. A tool or game shows the button.
  const [site, setSite] = useState(false);
  const [busy, setBusy] = useState(false);
  // A feature intro's Try it: this page's button scrolls into view.
  const button = useRef<HTMLButtonElement>(null);
  const pointed = useSelector(installHighlight, (page) =>
    samePage(page, target, workspaceRoot ?? null)
  );
  // The intro pointed here: the button it named stays, even on a page read as
  // a site by default (one from before kinds were recorded).
  const [offered, setOffered] = useState(false);
  if (pointed && !offered) setOffered(true);
  const asButton = !(site && !installed) || pointed || offered;
  useEffect(() => {
    if (!pointed || button.current == null) return;
    button.current.scrollIntoView({ block: "center", behavior: "smooth" });
    clearInstall();
  }, [pointed, installable]);
  // The accent Install, when the feature side says it is still due (an
  // existing install after its update), never an installed app's Open.
  const accent = useSelector(accentPage, (page) => page === target);
  const view = useRouterState({ select: (state) => state.location.pathname });
  const offers = installable && asButton && !installed;
  useEffect(() => {
    if (!offers || !installAccent?.due || accentPage.state != null) return;
    accentPage.setState(() => target);
    accentView = view;
    installAccent.shown();
  }, [offers, installAccent, target, view]);
  // Plain from the next view on: a chat stays mounted when the user moves
  // away, so the route says when they left, not an unmount.
  useEffect(() => {
    if (accent && accentView != null && view !== accentView)
      accentPage.setState(() => SPENT);
  }, [accent, view]);
  // Gone from the screen: the next one is plain.
  useEffect(() => {
    if (!accent) return;
    return () => accentPage.setState(() => SPENT);
  }, [accent]);
  useEffect(() => {
    let live = true;
    const refresh = () =>
      void apps
        .status({ target, sessionId })
        .then((status) => {
          if (!live) return;
          setInstallable(status.installable);
          setWhy(status.installable ? null : (status.why ?? null));
          setAppId(status.appId);
          setInstalled(status.installed);
          // The host's one answer: the kind stored when the page was last
          // presented. A page from before kinds were recorded (none said)
          // shows the button, as a tool or game does.
          setSite(status.kind === "site" && status.kindSaid !== false);
        })
        .catch(() => undefined);
    refresh();
    window.addEventListener(CHANGED, refresh);
    return () => {
      live = false;
      window.removeEventListener(CHANGED, refresh);
    };
  }, [apps, target, kind, sessionId]); // kind: a new presentation may have changed it
  const failed = (error: unknown) => {
    if (error instanceof Error && freeLimitOf(error.message) === "sites") {
      showError(t("chat.paidFeature.siteLimit"));
      requestPlanDialog("paid_feature");
      return;
    }
    // The host's reason (too big, ...) is written for the user.
    showError((error instanceof Error && error.message) || t("phase5.failed"));
  };
  const run = () => {
    setBusy(true);
    const done = () => setBusy(false);
    if (installed && appId != null) {
      void apps
        .open({ id: appId })
        .catch(() => showError(t("phase5.failed")))
        .finally(done);
      return;
    }
    void apps
      .install({ target, sessionId })
      .then(({ id }) => {
        setAppId(id);
        setInstalled(true);
        window.dispatchEvent(new Event(CHANGED));
        showInfo(t("phase5.installedApp"));
        return apps.open({ id });
      })
      .catch(failed)
      .finally(done);
  };
  const sendCopy = () =>
    void apps
      .sendCopy({ target })
      .then(({ saved }) => {
        if (saved) showInfo(t("phase5.copySaved"));
      })
      .catch(failed);
  if (!installable && appId == null && why == null) return null;
  const offerInstall = installable || appId != null;
  return (
    <>
      {/* Kept by itself when shown (a tool or game): said, not silent. On
          its own in a card too narrow for it, cut short (the title says it). */}
      {appId != null && !installed && (
        <span
          data-slot="kept-in-apps"
          title={t("phase5.keptInApps")}
          className="text-muted-foreground max-w-full min-w-0 truncate px-1 text-xs"
        >
          {t("phase5.keptInApps")}
        </span>
      )}
      {offerInstall && asButton && (
        <Button
          variant={accent && !installed ? "default" : "outline"}
          size="sm"
          ref={button}
          data-slot="install-app-button"
          data-accent={accent && !installed ? "" : undefined}
          className="ml-0.5 shrink-0"
          disabled={busy}
          onClick={run}
        >
          <AppWindow aria-hidden />
          {t(installed ? "phase5.openApp" : "phase5.install")}
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              data-slot="install-app-more"
              className="ml-0.5 size-7 shrink-0"
              disabled={busy}
              aria-label={t("shell.topBar.more")}
            />
          }
        >
          <MoreHorizontal aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {offerInstall && !asButton && (
            <DropdownMenuItem data-slot="install-app-item" onClick={run}>
              <AppWindow aria-hidden />
              {t("phase5.installApp")}
            </DropdownMenuItem>
          )}
          {!offerInstall && why != null && (
            <DropdownMenuItem data-slot="install-app-why" disabled>
              <AppWindow aria-hidden />
              <span className="flex flex-col">
                {t("phase5.installApp")}
                <span className="text-muted-foreground text-xs">{why}</span>
              </span>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem data-slot="send-copy-item" onClick={sendCopy}>
            <FileDown aria-hidden />
            <span className="flex flex-col">
              {t("phase5.sendCopy")}
              <span className="text-muted-foreground text-xs">
                {t("phase5.sendCopyHint")}
              </span>
            </span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
};

export const InstallAppRowButton = (props: Props) =>
  IS_ELECTRON && (PAGE.test(props.target) || LOCAL_URL.test(props.target)) ? (
    <InstallApp {...props} />
  ) : null;
