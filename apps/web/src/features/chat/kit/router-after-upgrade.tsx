/**
 * The way back down after a top model's first result, on a paid plan. Two
 * chats get one line under their clean result: the one whose waiting message
 * the upgrade sent again on a top model (useCreditWallTask in
 * upgrade-triggers.tsx), and any chat pinned to a top model on its first turn
 * while the app's default is not one (a continuation, a welcome's first task,
 * the user's own pick). The line offers the plan's own router in a new chat
 * from a summary (cheaper-model.ts), so the credits last, or to stay. Someone
 * whose default is a top model chose it and is never asked. A third: any
 * chat on a top model whose reply billed more than the plan's costly share
 * (costlyTurn) is told, once, what a message costs there. Answers are kept
 * in memory: a restart can bring the line back under that same reply, never
 * under a later one.
 */
import { modelGroup } from "@abacus-ai/agent/model-group";
import { planTopModelIds } from "@abacus-ai/contract/billing-plan";
import {
  cheaperModelOffer,
  isTopModel,
} from "@abacus-ai/contract/cheaper-model";
import { costlyTurn } from "@abacus-ai/contract/credit-thresholds";
import { resolveConfiguredModel } from "@abacus-ai/contract/models";
import { isCleanReply } from "@abacus-ai/contract/success-pitch";
import type { UIMessage } from "@tanstack/ai-client";
import { useQuery } from "@tanstack/react-query";
import { Store, useStore } from "@tanstack/react-store";
import { Leaf, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { turnReplyText, turnsOf } from "#renderer/lib/bot-turns/turns";
import { cn } from "#renderer/lib/cn";
import { creditsTier } from "#renderer/lib/credits";
import { showError } from "#renderer/lib/toast";
import { useAccount } from "#renderer/lib/use-account";
import { useAppContext } from "#renderer/lib/use-app-context";
import { wrappingLabel } from "#renderer/lib/wrapping-label";
import { Button } from "#renderer/ui/button";

import { useThreadStore } from "../store/selectors";
import { useChatView } from "./context";
import { useTailCardClaim } from "./tail-cards";

interface RouterOfferMark {
  /** The upgrade sent this chat's waiting message again on a top model. */
  resumed?: boolean;
  /** The reply the offer first showed under: it stays there, never moves on. */
  replyId?: string;
  /** Continued or stayed: never again in this chat. */
  answered?: boolean;
  /** The reply it showed under cost this many credits: the line says so. */
  costly?: number;
  /** cost_note_shown was counted. */
  counted?: boolean;
}

/**
 * Per chat while the app runs (not kept across a restart): the upgrade's
 * resume and the offer's answer.
 */
const marks = new Store<Record<string, RouterOfferMark>>({});

const mark = (threadId: string, patch: RouterOfferMark): void =>
  marks.setState((state) => ({
    ...state,
    [threadId]: { ...state[threadId], ...patch },
  }));

/** The upgrade is sending this chat's waiting message again on a top model. */
export const noteTopModelResume = (threadId: string): void =>
  marks.setState((state) => ({ ...state, [threadId]: { resumed: true } }));

const costNote = (
  transport: ReturnType<typeof useAppContext>["transport"],
  step: "cost_note_shown" | "cost_note_switched" | "cost_note_stayed",
  detail?: string
) =>
  void transport.client.system
    .funnelStep({ step, ...(detail != null ? { detail } : {}) })
    .catch(() => {});

export const RouterAfterUpgradeRow = ({
  messages,
  active,
}: {
  messages: readonly UIMessage[];
  active: boolean;
}) => {
  const { t, i18n } = useTranslation();
  const { session, composer } = useChatView();
  const { transport } = useAppContext();
  const { data: account } = useAccount();
  const own = useStore(marks, (state) => state[session.threadId]);
  const outcome = useThreadStore(session, (state) =>
    state.runs.outcomes.at(-1)
  );
  const [preparing, setPreparing] = useState(false);

  const turns = turnsOf(messages);
  const turn = turns.at(-1);
  const assistants = turn?.assistantIndices.map((index) => messages[index]!);
  const reply = assistants?.at(-1);
  // A chat pinned to its model, on its first turn: checked against the default below.
  const pinned = composer.model?.value ?? null;
  const firstPinned = turns.length === 1 && pinned != null;
  const tier = creditsTier(account);
  // A reply past the plan's costly share: said once, whoever chose the model.
  const costly =
    own?.costly ??
    (own?.replyId == null && costlyTurn(outcome?.credits, account)
      ? Math.round(outcome!.credits!)
      : undefined);
  const ready =
    own?.answered !== true &&
    (own?.resumed === true || firstPinned || costly != null) &&
    reply != null &&
    !active &&
    outcome?.kind === "success" &&
    (own?.replyId == null || own.replyId === reply.id) &&
    composer.readOnly == null &&
    composer.onContinueInNewChat != null &&
    (tier === "basic" || tier === "paid") &&
    isCleanReply(turnReplyText(assistants ?? []));
  const { data: billing } = useQuery({
    ...transport.orpc.account.billingPlan.queryOptions({ input: {} }),
    enabled: ready,
    staleTime: 60_000,
  });
  const { data: catalog } = useQuery({
    ...transport.orpc.models.list.queryOptions({ input: {} }),
    enabled: ready,
    staleTime: 60_000,
  });
  const { data: settings } = useQuery({
    ...transport.orpc.settings.get.queryOptions({ input: {} }),
    enabled: ready && own?.resumed !== true,
  });
  const planIds = planTopModelIds(billing);
  // The app's default as it runs: a top model there is the user's own choice.
  const defaultId =
    catalog != null && settings != null
      ? resolveConfiguredModel({
          requested: null,
          defaultModel: settings.defaultModel,
          catalog,
        })
      : undefined;
  const defaultRow = catalog?.find((model) => model.id === defaultId);
  const asked =
    own?.resumed === true ||
    costly != null ||
    (defaultId !== undefined &&
      (defaultRow == null || !isTopModel(defaultRow, planIds)));
  const offer =
    ready && asked && catalog != null && billing !== undefined
      ? cheaperModelOffer({
          plan: "paid",
          modelId: composer.model?.value ?? composer.model?.resolved ?? null,
          listed: true,
          catalog,
          planIds,
        })
      : null;
  const showing = offer != null && reply != null ? reply.id : null;
  const currentId = offer?.current.id;
  useEffect(() => {
    if (showing == null) return;
    const counted = marks.state[session.threadId]?.counted === true;
    mark(session.threadId, {
      replyId: showing,
      ...(costly != null ? { costly, counted: true } : {}),
    });
    // The cost line, counted the first time it shows in a chat (an offer
    // shown before without it counts nothing), with the model's group.
    if (costly != null && !counted)
      costNote(transport, "cost_note_shown", modelGroup(currentId ?? ""));
  }, [session.threadId, showing, costly, currentId, transport]);
  useTailCardClaim(session.threadId, showing);
  if (offer == null || showing == null) return null;

  const { current, target } = offer;
  const switchDown = () => {
    setPreparing(true);
    void composer.onContinueInNewChat?.(target.id).then(
      () => {
        mark(session.threadId, { answered: true });
        if (costly != null) costNote(transport, "cost_note_switched");
      },
      () => {
        // Nothing opened: the line stays for another try.
        showError(t("chat.continuation.failed"));
        setPreparing(false);
      }
    );
  };
  return (
    <div
      data-slot="router-after-upgrade"
      role="group"
      aria-label={t("creditThreshold.switchCheaper", { model: target.label })}
      className="my-2 flex w-full max-w-[520px] flex-wrap items-center gap-1.5"
    >
      {costly != null && (
        <p
          className="text-muted-foreground w-full text-sm text-pretty"
          data-slot="router-after-upgrade-cost"
        >
          {t("chat.routerAfterUpgrade.costly", {
            model: current.label,
            credits: new Intl.NumberFormat(i18n.language).format(costly),
            router: target.label,
          })}
        </p>
      )}
      <Button
        size="sm"
        variant="outline"
        className={cn(wrappingLabel, "rounded-full py-1.5")}
        data-action="switch-cheaper"
        disabled={preparing}
        onClick={switchDown}
      >
        {preparing ? (
          <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
        ) : (
          <Leaf aria-hidden className="size-3.5 shrink-0" />
        )}
        {preparing
          ? t("chat.continuation.preparing", { model: target.label })
          : t("creditThreshold.switchCheaper", { model: target.label })}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        className="text-muted-foreground h-auto rounded-full py-1.5"
        data-action="stay"
        disabled={preparing}
        onClick={() => {
          mark(session.threadId, { answered: true });
          if (costly != null) costNote(transport, "cost_note_stayed");
        }}
      >
        {t("chat.routerAfterUpgrade.stay", { model: current.label })}
      </Button>
    </div>
  );
};
