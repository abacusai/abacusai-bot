import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import type { AbacusAccountInfo } from "@abacus-ai/contract/contracts";
import { funnelDetail, type FunnelStep } from "@abacus-ai/contract/funnel";
import { useLiveQuery } from "@tanstack/react-db";
import { useRouterState } from "@tanstack/react-router";
import { Store, useSelector } from "@tanstack/react-store";
import { Sparkles, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { InstallAccent } from "#renderer/components/file-preview/install-app-button";
import { useCollections, useDb } from "#renderer/data/db";
import type { AppClient } from "#renderer/data/transport/types";
import { pointInstall } from "#renderer/lib/install-highlight";
import { chatTarget } from "#renderer/lib/navigation/chat-target";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { useAccount } from "#renderer/lib/use-account";
import { useAppContext, useSystem } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";

import "./feature-intro.css";

interface Intro {
  /** Its copy, under `featureIntro.<copy>` in the locales. */
  copy: string;
  /** Whether the account has the feature at all; absent: always. */
  allowed?: (account: AbacusAccountInfo) => boolean;
  /**
   * It only points to the user's own page (install_app): with none made
   * before the update it is skipped, never shown.
   */
  ownPage?: true;
}

/** One intro per launched feature, by the id the account names it with. */
const INTROS: Record<string, Intro> = {
  install_app: { copy: "installApp", ownPage: true },
  servers: { copy: "servers", allowed: (account) => account.servers === true },
};

/** A page of the user's Try it points to: their newest tool or game not yet installed. */
interface OwnPage {
  location: string;
  row: ArtifactRow;
}

interface Showing {
  feature: string;
  page: OwnPage | null;
}

/** The intro on screen: both placements read it. */
const introStore = new Store<Showing | null>(null);
/** Shown is reported once per launch, from whichever placement is seen first. */
let shownReported = false;
/** Skipped likewise, once per launch, before the seen flag has landed. */
let skippedReported = false;

/** How often a due intro looks again for its place to be free. */
const IDLE_CHECK_MS = 1500;
/** When the pages could not be read, how long before it looks again. */
const LOOK_AGAIN_MS = 60_000;
/** The newest pages looked at for one to point to. */
const PAGES_LOOKED_AT = 8;

/**
 * Another prompt is up, or the window is hidden: a dialog (a welcome, the
 * upgrade, a confirm), or a notice marked `data-notice` (the update notice in
 * the intro's own place, the new-look notice, a corner banner, a question
 * from the host). Cards that stay in a chat are not marked. The intro waits;
 * it never comes up beside one.
 */
const windowBusy = (): boolean =>
  document.visibilityState !== "visible" ||
  document.querySelector(
    '[role="dialog"], [role="alertdialog"], [data-notice]'
  ) != null;

const isPage = (row: ArtifactRow): boolean =>
  row.kind === "file"
    ? /\.html?$/i.test(row.location)
    : /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(row.location);

/**
 * A page made before the update the intro is due from: one made since got
 * the agent's own offer in the reply that made it (OFFER_APP and its Next
 * card), so the notice would only repeat it.
 */
const madeBefore = (madeAt: string, dueSince: number): boolean =>
  Date.parse(madeAt) < dueSince;

/**
 * The newest tool or game page the agent made before the update that is not
 * installed yet, in a chat Open it can go to: `{ page }`, with `page` null
 * when there is none. Null when that cannot be told (the rows or a page's
 * status could not be read). A page from before kinds were recorded (every
 * page of an update from 1.1.20) is "site" only by default, so it counts;
 * only a page said to be a site does not. Reads the rows when it looks,
 * without keeping the artifacts table live.
 */
const newestOwnPage = async (
  client: AppClient,
  dueSince: number,
  inAChat: (row: ArtifactRow) => boolean
): Promise<{ page: OwnPage | null } | null> => {
  const rows = (await client.db.artifacts.snapshot({}).catch(() => null))?.rows;
  if (rows == null) return null;
  const pages = rows
    .filter(
      (row) =>
        isPage(row) &&
        row.sessionId !== "" &&
        madeBefore(row.createdAt, dueSince) &&
        inAChat(row)
    )
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, PAGES_LOOKED_AT);
  const statuses = await Promise.all(
    pages.map((row) =>
      client.system.artifactApps
        .status({ target: row.location, sessionId: row.sessionId })
        .catch(() => null)
    )
  );
  for (const [index, row] of pages.entries()) {
    const status = statuses[index];
    if (
      status == null ||
      !status.installable ||
      status.installed ||
      (status.kind === "site" && status.kindSaid !== false)
    )
      continue;
    return { page: { location: row.location, row } };
  }
  // No page, unless one could not be read.
  return statuses.includes(null) ? null : { page: null };
};

/** Which line a feature's intro shows: the user's own page, its one line, or none. */
export const introLine = (
  feature: string,
  /** When the user's page was made, if they have one. */
  pageMadeAt: string | null,
  dueSince: number
): "own" | "generic" | null => {
  const intro = INTROS[feature];
  if (intro == null) return null;
  if (!intro.ownPage) return "generic";
  return pageMadeAt != null && madeBefore(pageMadeAt, dueSince) ? "own" : null;
};

const funnel = (client: AppClient, step: FunnelStep, feature: string) =>
  void client.system
    .funnelStep({ step, detail: funnelDetail(feature) })
    .catch(() => {});

/**
 * A release's one new feature, introduced once: in the 14 days after the
 * update that brought it (never a fresh install), when the account names it
 * (the platform shows it once per user) and has the feature, and this install
 * has not shown it. It comes up when the window is free on a chat or the
 * start page, in the update notice's place; this decides when, and renders
 * nothing.
 */
export const FeatureIntroHost = () => {
  const { transport } = useAppContext();
  const system = useSystem();
  const account = useAccount().data;
  const { sessions, prefs: prefsTable } = useCollections();
  // The loaded row only: its defaults while loading would read as not handled
  // and not seen.
  const prefs = useLiveQuery(prefsTable).data?.[0];
  const ownPage = useEffectEvent(async () => {
    await sessions.preload();
    return newestOwnPage(transport.client, system.introDueSince ?? 0, (row) => {
      // A chat whose files card has Install: a session's or a routine run's,
      // not a bot's (its chats show files without Install).
      const session = sessions.get(row.sessionId);
      return (
        session?.owner == null && chatTarget(session, row.sessionId) != null
      );
    });
  });
  const up = useSelector(introStore, (showing) => showing != null);
  // The bots' home and chats, and the sessions': not settings or a library page.
  const onChats = useRouterState({
    select: (state) => /^\/(bots|sessions)(\/|$)/.test(state.location.pathname),
  });
  const feature = account?.feature_intro ?? null;
  const intro = feature == null ? undefined : INTROS[feature];
  const db = useDb();
  // A new user follows sign-up untouched: their install's first account read
  // marks the feature it names as seen, quietly (nothing reported), so a
  // later update does not introduce it. A feature launched after still is.
  // Until the row has loaded, a fresh install counts as one.
  const newcomer =
    system.freshInstall === true && !prefs?.dismissals.freshIntroHandled;
  useEffect(() => {
    if (!newcomer || prefs == null || account == null) return;
    const named = account.feature_intro;
    void db
      .updatePrefs({
        dismissals: {
          freshIntroHandled: true,
          // Only a feature this build introduces.
          ...(named != null && INTROS[named] != null
            ? { featureIntroSeen: named }
            : {}),
        },
      })
      .catch(() => undefined);
  }, [newcomer, prefs, account, db]);

  const due =
    prefs != null &&
    !newcomer &&
    !up &&
    !shownReported &&
    !skippedReported &&
    system.introDueSince != null &&
    account != null &&
    feature != null &&
    intro != null &&
    (intro.allowed?.(account) ?? true) &&
    prefs.dismissals.featureIntroSeen !== feature &&
    // The upgrade's new-look notice goes first (new-look.tsx).
    !(system.legacyInstall && prefs.dismissals.newLookSeenAt == null);

  // Nothing of theirs to point to: counted as seen, on the account too, so
  // its next feature's intro can come. Never on a read that failed.
  const skip = useEffectEvent((skipped: string) => {
    if (skippedReported) return;
    skippedReported = true;
    funnel(transport.client, "feature_intro_skipped", skipped);
    // No page of theirs: no accent Install either (useInstallAccent).
    void db
      .updatePrefs({
        dismissals: { featureIntroSeen: skipped, installAccentShown: true },
      })
      .catch(() => undefined);
  });

  useEffect(() => {
    if (!due || !onChats || feature == null || intro == null) return;
    let live = true;
    let looking = false;
    let nextLook = 0;
    const timer = setInterval(() => {
      if (looking || Date.now() < nextLook || windowBusy()) return;
      looking = true;
      void (async () => {
        const found = intro.ownPage ? await ownPage() : { page: null };
        looking = false;
        if (!live) return;
        // The pages could not be read: it stays due and looks again later.
        if (found == null) {
          nextLook = Date.now() + LOOK_AGAIN_MS;
          return;
        }
        const { page } = found;
        if (
          introLine(
            feature,
            page?.row.createdAt ?? null,
            system.introDueSince ?? 0
          ) == null
        ) {
          clearInterval(timer);
          skip(feature);
          return;
        }
        if (windowBusy()) return;
        clearInterval(timer);
        introStore.setState(() => ({ feature, page }));
      })();
    }, IDLE_CHECK_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [due, onChats, feature, intro, system.introDueSince]);

  return null;
};

/**
 * The intro, in the update notice's place and look (update-notice.tsx): one
 * line and one step to take, like the app's other first-time offers. It never
 * sits beside the update notice there (feature-intro.css), and stays until
 * its step is taken or it is closed.
 */
export const FeatureIntroNotice = ({
  placement,
}: {
  placement: "page" | "composer";
}) => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const db = useDb();
  const collections = useCollections();
  const navigate = useAppNavigate();
  const showing = useSelector(introStore, (open) => open);
  const ref = useRef<HTMLElement>(null);

  // Shown once it is actually on screen: the account and this install both stop it.
  const shown = useEffectEvent((feature: string) => {
    if (shownReported) return;
    shownReported = true;
    funnel(transport.client, "feature_intro_shown", feature);
    void db
      .updatePrefs({ dismissals: { featureIntroSeen: feature } })
      .catch(() => undefined);
  });
  useEffect(() => {
    const element = ref.current;
    if (showing == null || element == null) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) shown(showing.feature);
    });
    seen.observe(element);
    return () => seen.disconnect();
  }, [showing]);

  const intro = showing == null ? undefined : INTROS[showing.feature];
  if (showing == null || intro == null) return null;
  const { feature, page } = showing;
  const close = (step: FunnelStep) => {
    funnel(transport.client, step, feature);
    introStore.setState(() => null);
  };
  // Their page's chat, scrolled to its Install button; else a starter, unsent.
  // Never installs or saves anything itself.
  const tryIt = () => {
    close("feature_intro_tried");
    if (page != null) {
      const { sessionId } = page.row;
      // Only a page in a chat it can open is named; one removed since stays shut.
      const target = chatTarget(collections.sessions.get(sessionId), sessionId);
      if (target == null) return;
      pointInstall(page.location);
      void navigate(target as never);
      return;
    }
    void navigate({
      to: "/sessions/new",
      search: {
        prompt: t(`featureIntro.${intro.copy}.starter`),
        offer: `feature_intro_${feature}`,
      },
    });
  };
  const line = t(`featureIntro.${intro.copy}.title`);
  return (
    <section
      ref={ref}
      data-slot={`${placement}-intro`}
      data-feature={feature}
      className={`${placement === "page" ? "mx-4 mt-3 mb-2 shrink-0" : "mb-2"} animate-in fade-in-0 slide-in-from-bottom-1 duration-200`}
      aria-label={line}
    >
      <div className="bg-card border-border flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
        <Sparkles aria-hidden className="text-primary size-4 shrink-0" />
        <p className="min-w-0 flex-1 basis-40 truncate font-medium">{line}</p>
        <div className="flex items-center gap-1">
          <Button size="sm" className="h-7 px-3" onClick={tryIt}>
            {t("featureIntro.tryIt")}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={t("common.close")}
            onClick={() => close("feature_intro_closed")}
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>
    </section>
  );
};

/**
 * The accent Install, once per install after an update (never a new one), and
 * only after install_app's notice was on screen here (shown sets it seen; a
 * skip, with no page, marks the accent shown instead): due until the first one
 * shows, kept in prefs from then on.
 */
export const useInstallAccent = (): InstallAccent => {
  const system = useSystem();
  const db = useDb();
  const { prefs: prefsTable } = useCollections();
  const prefs = useLiveQuery(prefsTable).data?.[0];
  const due =
    prefs != null &&
    !prefs.dismissals.installAccentShown &&
    system.introDueSince != null &&
    system.freshInstall !== true &&
    prefs.dismissals.featureIntroSeen === "install_app";
  const shown = () =>
    void db
      .updatePrefs({ dismissals: { installAccentShown: true } })
      .catch(() => undefined);
  return { due, shown };
};
