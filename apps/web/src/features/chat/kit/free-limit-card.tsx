import { type FreeLimit, wallOffer } from "@abacus-ai/contract/billing-plan";
import { useQuery } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { UpgradeSeen } from "#renderer/components/upgrade-seen";
import { onPlanActive } from "#renderer/lib/upgrade";
import { startPlanCheckout } from "#renderer/lib/upgrade-dialog";
import { useAppContext } from "#renderer/lib/use-app-context";

import { PitchCardFrame } from "./success-pitch";

export const FreeLimitCard = ({
  limit,
  src,
}: {
  limit: FreeLimit;
  src: "paid_feature" | "app_routines";
}) => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const { data: billing } = useQuery({
    ...transport.orpc.account.billingPlan.queryOptions({ input: {} }),
    staleTime: 60_000,
  });
  const [upgraded, setUpgraded] = useState(false);
  useEffect(() => onPlanActive(() => setUpgraded(true)), []);
  const title =
    limit === "sites"
      ? t("chat.paidFeature.siteLimit")
      : t("routines.refused.planOne");
  if (upgraded) return null;
  if (billing == null) return <p>{title}</p>;
  if (
    (billing.current.plan ?? billing.current.planName).toLowerCase() !== "free"
  )
    return null;
  const offer = wallOffer(billing);
  if (offer == null) return <p>{title}</p>;
  return (
    <>
      <UpgradeSeen src={src} />
      <PitchCardFrame
        slot="free-limit"
        compact={src === "app_routines"}
        moment={limit}
        icon={<Sparkles className="size-4" />}
        title={title}
        line={t("chat.paidFeature.limitBenefit", { plan: offer.planName })}
        billing={billing}
        lead={null}
        onUpgrade={() => startPlanCheckout(transport.client, src)}
      />
    </>
  );
};
