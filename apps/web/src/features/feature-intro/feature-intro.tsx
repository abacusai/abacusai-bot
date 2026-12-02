import { funnelDetail, type FunnelStep } from "@abacus-ai/contract/funnel";
import { useRouterState } from "@tanstack/react-router";
import { Store, useSelector } from "@tanstack/react-store";
import { Sparkles, X } from "lucide-react";
import { useEffect, useEffectEvent, useRef } from "react";
import { useTranslation } from "react-i18next";

import installAppPoster from "#renderer/assets/feature-intro/install-app-poster.jpg";
import installAppMp4 from "#renderer/assets/feature-intro/install-app.mp4";
import installAppWebm from "#renderer/assets/feature-intro/install-app.webm";
import { useDb } from "#renderer/data/db";
import { usePrefs } from "#renderer/data/db/prefs";
import type { AppClient } from "#renderer/data/transport/types";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { useAccount } from "#renderer/lib/use-account";
import { useAppContext, useSystem } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "#renderer/ui/popover";

import "./feature-intro.css";

interface Intro {
  /** Its copy, under `featureIntro.<copy>` in the locales. */
  copy: string;
  media: { webm: string; mp4: string; poster: string };
}

/** One intro per launched feature, by the id the account names it with. */
const INTROS: Record<string, Intro> = {
  install_app: {
    copy: "installApp",
    media: {
      webm: installAppWebm,
      mp4: installAppMp4,
      poster: installAppPoster,
    },
  },
};

/** The feature whose notice is up: both placements read it. */
const introStore = new Store<string | null>(null);
/** Shown is reported once per launch, from whichever placement is seen first. */
let shownReported = false;

/** How often a due intro looks again for its spot to be free. */
const IDLE_CHECK_MS = 1500;

/**
 * Another prompt is up, or the window is hidden: a dialog (a welcome, the
 * upgrade, a confirm), or a notice marked `data-notice` (the update notice in
 * the intro's own spot, a corner notice, a card under a reply). The intro
 * waits; it never comes up beside one.
 */
const windowBusy = (): boolean =>
  document.visibilityState !== "visible" ||
  document.querySelector(
    '[role="dialog"], [role="alertdialog"], [data-notice]'
  ) != null;

const funnel = (client: AppClient, step: FunnelStep, feature: string) =>
  void client.system
    .funnelStep({ step, detail: funnelDetail(feature) })
    .catch(() => {});

/**
 * A release's one new feature, introduced once: on the first launch after the
 * update that brought it (never a fresh install), when the account names it
 * (the platform shows it once per user) and this install has not shown it.
 * It comes up when the window is free on a chat or the start page, in the
 * update notice's place; this decides when, and renders nothing.
 */
export const FeatureIntroHost = () => {
  const prefs = usePrefs();
  const system = useSystem();
  const feature = useAccount().data?.feature_intro ?? null;
  const up = useSelector(introStore, (open) => open != null);
  // The bots' home and chats, and the sessions': not settings or a library page.
  const onChats = useRouterState({
    select: (state) => /^\/(bots|sessions)(\/|$)/.test(state.location.pathname),
  });

  const due =
    !up &&
    !shownReported &&
    system.updatedFrom != null &&
    feature != null &&
    INTROS[feature] != null &&
    prefs.dismissals.featureIntroSeen !== feature &&
    // The upgrade's new-look notice goes first (new-look.tsx).
    !(system.legacyInstall && prefs.dismissals.newLookSeenAt == null);

  useEffect(() => {
    if (!due || !onChats) return;
    const timer = setInterval(() => {
      if (windowBusy()) return;
      clearInterval(timer);
      introStore.setState(() => feature);
    }, IDLE_CHECK_MS);
    return () => clearInterval(timer);
  }, [due, onChats, feature]);

  return null;
};

/** The short clip and what the feature does, in a popover off the notice. */
const SeeHow = ({ intro }: { intro: Intro }) => {
  const { t } = useTranslation();
  const { media, copy } = intro;
  return (
    <Popover>
      <PopoverTrigger
        render={<Button variant="ghost" size="sm" className="h-7 px-2" />}
      >
        {t("featureIntro.seeHow")}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        data-slot="feature-intro-clip"
        className="w-80 gap-2.5 p-2.5 text-sm"
      >
        <video
          aria-hidden
          autoPlay
          muted
          loop
          playsInline
          poster={media.poster}
          className="bg-muted aspect-[16/10] w-full rounded-lg border object-cover motion-reduce:hidden"
        >
          <source src={media.webm} type="video/webm" />
          <source src={media.mp4} type="video/mp4" />
        </video>
        <img
          alt=""
          src={media.poster}
          className="bg-muted hidden aspect-[16/10] w-full rounded-lg border object-cover motion-reduce:block"
        />
        <p className="text-muted-foreground px-1 pb-0.5 text-xs/[18px]">
          {t(`featureIntro.${copy}.body`, { button: t("phase5.installApp") })}
        </p>
      </PopoverContent>
    </Popover>
  );
};

/**
 * The intro, in the update notice's place and look (update-notice.tsx): one
 * line, Try it and a close. It never sits beside the update notice there
 * (update-notice.css), and stays until Try it or close.
 */
export const FeatureIntroNotice = ({
  placement,
}: {
  placement: "page" | "composer";
}) => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const db = useDb();
  const navigate = useAppNavigate();
  const open = useSelector(introStore, (feature) => feature);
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
    if (open == null || element == null) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) shown(open);
    });
    seen.observe(element);
    return () => seen.disconnect();
  }, [open]);

  const intro = open == null ? undefined : INTROS[open];
  if (open == null || intro == null) return null;
  const close = (step: FunnelStep) => {
    funnel(transport.client, step, open);
    introStore.setState(() => null);
  };
  return (
    <section
      ref={ref}
      data-slot={`${placement}-intro`}
      className={`${placement === "page" ? "mx-4 mt-3 mb-2 shrink-0" : "mb-2"} animate-in fade-in-0 slide-in-from-bottom-1 duration-200`}
      aria-label={t(`featureIntro.${intro.copy}.title`)}
    >
      <div className="bg-card border-border flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2 text-sm">
        <Sparkles aria-hidden className="text-primary size-4 shrink-0" />
        <p className="min-w-0 flex-1 basis-40 font-medium">
          {t(`featureIntro.${intro.copy}.title`)}
        </p>
        <div className="flex items-center gap-1">
          <SeeHow intro={intro} />
          <Button
            size="sm"
            className="h-7 px-3"
            onClick={() => {
              close("feature_intro_tried");
              // A fresh draft with the starter in its box, not sent.
              void navigate({
                to: "/sessions/new",
                search: {
                  prompt: t(`featureIntro.${intro.copy}.starter`),
                  offer: `feature_intro_${open}`,
                },
              });
            }}
          >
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
