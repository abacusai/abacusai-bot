import {
  createFileRoute,
  stripSearchParams,
  redirect,
  useRouter,
} from "@tanstack/react-router";
import { lazy, Suspense, useEffect } from "react";

import { WhatsAppIntro } from "#platform/whatsapp-bot";
import { CreditThresholdHost } from "#renderer/components/credits-card/threshold";
import { PaymentRequiredDialog } from "#renderer/components/payment-required";
import { ShareDialogHost } from "#renderer/components/share/share-dialog";
import { StatusBanner } from "#renderer/components/status-board";
import { DEFAULT_PREFS } from "#renderer/data/db/prefs";
import { ResumeCardReturn } from "#renderer/features/bots/start/resume-card";
import { BotsGlobals } from "#renderer/features/bots/watcher";
import { FeatureIntroHost } from "#renderer/features/feature-intro/feature-intro";
import { finishCompletion } from "#renderer/features/onboarding/actions";
import {
  confirmProvisional,
  keep,
  leave,
  readGate,
  unlessConnecting,
} from "#renderer/features/onboarding/gate";
import {
  needsOnboarding,
  onboardingTarget,
  onboardingExitTarget,
} from "#renderer/features/onboarding/machine";
import { PairingQueueBanner } from "#renderer/features/onboarding/pairing-banner";
import { continueInNewChat } from "#renderer/features/sessions/data/continue-chat";
import { SessionsGlobals } from "#renderer/features/sessions/globals";
import { InstalledAppsHost, OpenLinkHost } from "#renderer/features/shell";
import { dispatchPreview } from "#renderer/features/shell/preview-consumers";
import {
  ShellLayout,
  ShellPending,
  ShellFailure,
} from "#renderer/features/shell/shell-layout";
import { NewLookNotice } from "#renderer/features/tour/new-look";
import { startTour, useTourState } from "#renderer/features/tour/store";
import {
  PaidWelcomeHost,
  UpgradeDialogHost,
  WallReopenHost,
} from "#renderer/features/upgrade-dialog";

import { WELCOME_STARTS } from "./-welcome-starts";
const TourHost = lazy(() =>
  import("#renderer/features/tour").then((m) => ({ default: m.TourHost }))
);
import { OpenTargetBridge } from "#renderer/lib/attention/open-target";
import { useChromeState } from "#renderer/lib/chrome-state";
import { useDocumentSoundOwner } from "#renderer/lib/document-sound";
import { ignoreLoadError } from "#renderer/lib/navigation/loaders";
import { SHELL_DEFAULTS, ShellSearch } from "#renderer/lib/navigation/search";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { IS_ELECTRON } from "#renderer/lib/platform";

const ShellRoute = () => {
  const { transport, db, queryClient, chat, prepareChat } =
    Route.useRouteContext();
  useDocumentSoundOwner(transport);
  const router = useRouter();
  const tour = useTourState();
  const { provisional } = Route.useRouteContext();
  useEffect(() => {
    if (!provisional) return;
    void confirmProvisional({ queryClient, transport }, "shell", () =>
      router.invalidate()
    ).catch((error: unknown) =>
      console.warn("[gate] sign-in check deferred", error)
    );
  }, [provisional, queryClient, transport, router]);
  useEffect(() => {
    const exit = db.collections.prefs.get("app")?.onboardingExit;
    if (!exit) return;
    void finishCompletion(
      {
        db,
        transport,
        queryClient,
        navigate: async () => undefined,
        startTour: () =>
          startTour({
            onboarded: true,
          }),
      },
      exit
    ).catch((error) => console.warn("[onboarding] tail deferred", error));
  }, [db, transport, queryClient, router]);
  const chrome = useChromeState(transport);
  const navigate = useAppNavigate();
  return (
    <>
      <ShellLayout
        geometryMissing={
          import.meta.env.DEV && chrome.mode === "overlay-unavailable"
        }
      />
      <BotsGlobals />
      {tour && (
        <Suspense fallback={null}>
          <TourHost />
        </Suspense>
      )}
      <OpenTargetBridge />
      <PairingQueueBanner suppressed={tour != null} />
      <StatusBanner suppressed={tour != null || provisional} />
      {!provisional && tour == null && <WhatsAppIntro />}
      {!provisional && tour == null && <NewLookNotice />}
      <SessionsGlobals preview={dispatchPreview} />
      <UpgradeDialogHost />
      <ShareDialogHost />
      {!provisional && tour == null && (
        <CreditThresholdHost
          continueInNewChat={(row, model) =>
            continueInNewChat({
              client: transport.client,
              row,
              model,
              open: (search) =>
                navigate({
                  to: "/sessions/new",
                  search,
                  transition: "nav-forward",
                }),
            })
          }
        />
      )}
      {!provisional && tour == null && (
        <PaidWelcomeHost starts={WELCOME_STARTS} />
      )}
      {!provisional && tour == null && <FeatureIntroHost />}
      {!provisional && tour == null && (
        <WallReopenHost
          messagesOf={async (threadId) => {
            await prepareChat();
            const session = chat.session(threadId);
            await session.load();
            return session.hostStore.state.messages;
          }}
          openChat={(sessionId) =>
            void navigate({
              to: "/sessions/$sessionId",
              params: { sessionId },
            })
          }
        />
      )}
      {/* Signed in and past onboarding: a link that came earlier waits in main. */}
      {!provisional && IS_ELECTRON && (
        <>
          <OpenLinkHost transport={transport} db={db} />
          <InstalledAppsHost transport={transport} />
          <ResumeCardReturn />
        </>
      )}
      {!provisional && <PaymentRequiredDialog />}
    </>
  );
};

export const Route = createFileRoute("/_shell")({
  beforeLoad: async ({ context, location, preload, buildLocation }) => {
    // A hover preload never commits, so the gate waits for the click.
    if (preload) return { provisional: false };
    const gate = readGate(context, "shell");
    // Still connecting, and this user was signed in and onboarded last
    // time: render now, decide when the host answers (ShellRoute).
    if (gate == null) return { provisional: true };
    const fresh = await gate;
    const { account, signedIn } = fresh;
    const prefs = context.db.collections.prefs.get("app") ?? DEFAULT_PREFS;
    if (needsOnboarding(account, signedIn)) {
      leave(context, location.publicHref);
      throw redirect({
        ...onboardingTarget(
          signedIn ? prefs : { ...prefs, onboardingStep: "welcome" }
        ),
        replace: true,
      });
    }
    keep(context, "shell", fresh);
    const exit = prefs.onboardingExit;
    if (exit) {
      const target = onboardingExitTarget(exit);
      if (location.pathname !== buildLocation(target).pathname)
        throw redirect({ ...target, replace: true });
    }
    return { provisional: false };
  },
  validateSearch: ShellSearch,
  search: { middlewares: [stripSearchParams(SHELL_DEFAULTS)] },
  loader: ({ context }) => {
    // The chat runtime's code, ahead of the first thread (it is not in the
    // entry chunk).
    void context.prepareChat().catch(() => undefined);
    return unlessConnecting(
      context.transport,
      Promise.all([
        context.db.collections.sessions.preload().catch(ignoreLoadError),
        context.db.collections.workspaces.preload().catch(ignoreLoadError),
      ])
    );
  },
  component: ShellRoute,
  pendingComponent: ShellPending,
  errorComponent: ShellFailure,
});
