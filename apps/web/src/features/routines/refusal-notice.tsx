import { useTranslation } from "react-i18next";

import { UpgradeSeen } from "#renderer/components/upgrade-seen";
import {
  ABACUS_PLAN_URL,
  DESKTOP_DOWNLOAD_URL,
} from "#renderer/lib/abacus-links";
import { IS_BROWSER } from "#renderer/lib/platform";
import { openUpgrade } from "#renderer/lib/upgrade";
import { useAppContext } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";

import { FreeLimitCard } from "../chat/kit/free-limit-card";
import type { RoutineRefusalText } from "./refusal";

export const RoutineRefusalNotice = ({
  refusal,
}: {
  refusal: RoutineRefusalText;
}) => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  if (refusal.key === "routines.refused.planOne")
    return (
      <div role="alert">
        <FreeLimitCard limit="routines" src="app_routines" />
      </div>
    );
  return (
    <div role="alert" className="flex flex-col gap-2 text-[13px]">
      <p>{t(refusal.key)}</p>
      {IS_BROWSER && refusal.upgrade && (
        <p className="text-muted-foreground">
          {t("web.routines.desktopAlternative")}
        </p>
      )}
      {refusal.upgrade && (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            nativeButton={false}
            render={
              <a
                href={refusal.upgradeUrl ?? ABACUS_PLAN_URL}
                target="_blank"
                rel="noopener noreferrer"
              />
            }
            onClick={(event) => {
              if (refusal.upgradeUrl != null) return;
              event.preventDefault();
              void openUpgrade(transport.client, "app_routines");
            }}
          >
            <UpgradeSeen src="app_routines" />
            {t("routines.hosted.upgrade")}
          </Button>
          {IS_BROWSER && (
            <Button
              size="sm"
              variant="outline"
              nativeButton={false}
              render={
                <a
                  href={DESKTOP_DOWNLOAD_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                />
              }
            >
              {t("web.routines.download")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
