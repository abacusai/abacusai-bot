import { funnelDetail, type FunnelStep } from "@abacus-ai/contract/funnel";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import installAppPoster from "#renderer/assets/feature-intro/install-app-poster.jpg";
import installAppMp4 from "#renderer/assets/feature-intro/install-app.mp4";
import installAppWebm from "#renderer/assets/feature-intro/install-app.webm";
import { useDb } from "#renderer/data/db";
import { usePrefs } from "#renderer/data/db/prefs";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { useAccount } from "#renderer/lib/use-account";
import { useAppContext, useSystem } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "#renderer/ui/dialog";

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

/** How often a due intro looks again for the window to be free. */
const IDLE_CHECK_MS = 1500;

/**
 * Another prompt is up, or the window is hidden: a dialog (a welcome, the
 * upgrade, a confirm), or a notice marked `data-notice` (a corner notice, the
 * update notice, a card under a reply). The intro waits; it never shows
 * beside one.
 */
const windowBusy = (): boolean =>
  document.visibilityState !== "visible" ||
  document.querySelector(
    '[role="dialog"], [role="alertdialog"], [data-notice]'
  ) != null;

export const FeatureIntroCard = ({
  intro,
  onTry,
  onClose,
}: {
  intro: Intro;
  onTry: () => void;
  onClose: () => void;
}) => {
  const { t } = useTranslation();
  const { media, copy } = intro;
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        showCloseButton={false}
        data-slot="feature-intro"
        className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 text-sm sm:max-w-[460px]"
      >
        {/* Too short a window keeps the words and buttons, not the clip. */}
        <div className="bg-muted border-b [@media(max-height:460px)]:hidden">
          <video
            aria-hidden
            autoPlay
            muted
            loop
            playsInline
            poster={media.poster}
            className="aspect-[16/10] w-full object-cover motion-reduce:hidden"
          >
            <source src={media.webm} type="video/webm" />
            <source src={media.mp4} type="video/mp4" />
          </video>
          <img
            alt=""
            src={media.poster}
            className="hidden aspect-[16/10] w-full object-cover motion-reduce:block"
          />
        </div>
        <div className="flex flex-col items-center gap-2 px-7 pt-6 text-center">
          <DialogTitle className="text-[22px]/7 font-semibold tracking-[-0.01em] text-balance">
            {t(`featureIntro.${copy}.title`)}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground text-sm/[21px] text-balance">
            {t(`featureIntro.${copy}.body`, {
              button: t("phase5.installApp"),
            })}
          </DialogDescription>
        </div>
        <div className="flex flex-col gap-1.5 px-7 pt-5 pb-5">
          <Button className="h-10 w-full text-sm" onClick={onTry}>
            {t("featureIntro.tryIt")}
          </Button>
          <Button
            variant="ghost"
            className="text-muted-foreground h-10 w-full text-sm"
            onClick={onClose}
          >
            {t("featureIntro.notNow")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

/**
 * A release's one new feature, introduced once: on the first launch after the
 * update that brought it (never a fresh install), when the account names it
 * (the platform shows it once per user) and this install has not shown it.
 * It waits for the main window to be free on a chat or the start page.
 */
export const FeatureIntroHost = () => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const db = useDb();
  const prefs = usePrefs();
  const system = useSystem();
  const feature = useAccount().data?.feature_intro ?? null;
  const navigate = useAppNavigate();
  // The bots' home and chats, and the sessions': not settings or a library page.
  const onChats = useRouterState({
    select: (state) => /^\/(bots|sessions)(\/|$)/.test(state.location.pathname),
  });
  const [open, setOpen] = useState<string | null>(null);

  const due =
    open == null &&
    system.updatedFrom != null &&
    // The upgrade's new-look notice goes first (new-look.tsx).
    !(system.legacyInstall && prefs.dismissals.newLookSeenAt == null) &&
    feature != null &&
    INTROS[feature] != null &&
    prefs.dismissals.featureIntroSeen !== feature;

  useEffect(() => {
    if (!due || !onChats) return;
    const timer = setInterval(() => {
      if (windowBusy()) return;
      clearInterval(timer);
      setOpen(feature);
    }, IDLE_CHECK_MS);
    return () => clearInterval(timer);
  }, [due, onChats, feature]);

  const funnel = (step: FunnelStep, id: string) =>
    void transport.client.system
      .funnelStep({ step, detail: funnelDetail(id) })
      .catch(() => {});

  // Shown once it is on screen: the account and this install both stop it.
  const shown = useEffectEvent((id: string) => {
    funnel("feature_intro_shown", id);
    void db
      .updatePrefs({ dismissals: { featureIntroSeen: id } })
      .catch(() => undefined);
  });
  useEffect(() => {
    if (open != null) shown(open);
  }, [open]);

  const intro = open == null ? undefined : INTROS[open];
  if (open == null || intro == null) return null;
  return (
    <FeatureIntroCard
      intro={intro}
      onTry={() => {
        funnel("feature_intro_tried", open);
        setOpen(null);
        // A fresh draft with the starter in its box, not sent.
        void navigate({
          to: "/sessions/new",
          search: {
            prompt: t(`featureIntro.${intro.copy}.starter`),
            offer: `feature_intro_${open}`,
          },
        });
      }}
      onClose={() => {
        funnel("feature_intro_closed", open);
        setOpen(null);
      }}
    />
  );
};
