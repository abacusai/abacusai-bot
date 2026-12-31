/**
 * After a new plan's payment the waiting message goes on in the chat's own
 * model (upgrade-dialog.tsx). Under that clean reply, and only there, one
 * quiet line says the top models are a pick away in the model picker. It is
 * the last thing under the reply, takes no space from the other cards, and is
 * not shown in a chat already on a top model. It lasts one turn: the next
 * message sent takes it away, and the chat never shows it again.
 */
import { planTopModelIds } from "@abacus-ai/contract/billing-plan";
import { isTopModel } from "@abacus-ai/contract/cheaper-model";
import type { UIMessage } from "@tanstack/ai-client";
import { useQuery } from "@tanstack/react-query";
import { useStore } from "@tanstack/react-store";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { turnsOf } from "#renderer/lib/bot-turns/turns";
import { creditsTier } from "#renderer/lib/credits";
import {
  forgetOwnModelResume,
  keepOwnModelResume,
  ownModelResumeStore,
} from "#renderer/lib/upgrade-dialog";
import { useAccount } from "#renderer/lib/use-account";
import { useAppContext } from "#renderer/lib/use-app-context";

import { useThreadStore } from "../store/selectors";
import { useChatView } from "./context";

export const TopModelsNoteRow = ({
  messages,
  active,
}: {
  messages: readonly UIMessage[];
  active: boolean;
}) => {
  const { t } = useTranslation();
  const { session, composer, slots } = useChatView();
  const { transport } = useAppContext();
  const { data: account } = useAccount();
  const own = useStore(ownModelResumeStore, (state) => state[session.threadId]);
  const outcome = useThreadStore(session, (state) =>
    state.runs.outcomes.at(-1)
  );
  // The run the upgrade sent again: seen going here, or started after it was
  // sent (a chat opened once it had finished). An older reply gets nothing.
  const [seen, setSeen] = useState(false);
  if (own != null && own.replyId == null && active && !seen) setSeen(true);
  const ran = seen || (own != null && (outcome?.startedAt ?? 0) > own.at);

  const turn = turnsOf(messages).at(-1);
  const replyIndex = turn?.assistantIndices.at(-1);
  const reply = replyIndex == null ? undefined : messages[replyIndex];
  const tier = creditsTier(account);
  // One turn only: the next turn (its run starting, or its reply there) takes
  // the line away for good, so the chat never shows it again.
  const over =
    own?.replyId != null &&
    (active || (reply != null && reply.id !== own.replyId));
  useEffect(() => {
    if (over) forgetOwnModelResume(session.threadId);
  }, [session.threadId, over]);
  const ready =
    own != null &&
    !over &&
    reply != null &&
    !active &&
    outcome?.kind === "success" &&
    (own.replyId != null ? own.replyId === reply.id : ran) &&
    composer.readOnly == null &&
    composer.model != null &&
    (tier === "basic" || tier === "paid");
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
  const modelId = composer.model?.value ?? composer.model?.resolved ?? null;
  const row = catalog?.find((model) => model.id === modelId);
  // Already on a top model: nothing to switch to.
  const onTop =
    billing === undefined || catalog == null
      ? null
      : row != null && isTopModel(row, planTopModelIds(billing));
  // The gallery shows it under the latest reply, without the upgrade.
  const preview =
    slots.topModelsNotePreview === true && reply != null && !active;
  const showing = preview || (ready && onTop === false) ? reply.id : null;
  useEffect(() => {
    if (showing != null && !preview)
      keepOwnModelResume(session.threadId, showing);
  }, [session.threadId, showing, preview]);
  if (showing == null) return null;
  return (
    <p
      data-slot="top-models-note"
      className="text-muted-foreground my-2 text-xs text-pretty"
    >
      {t("chat.topModelsNote")}
    </p>
  );
};
