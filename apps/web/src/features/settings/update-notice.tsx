import { RefreshCw, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { AppLink } from "#renderer/lib/navigation/app-link";
import { Button } from "#renderer/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "#renderer/ui/popover";

import {
  installNote,
  ManualInstallSteps,
  openTerminalNames,
  terminalsNote,
  UpdatePillButton,
  updateVisible,
  useUpdateStatus,
} from "./updates";

import "./update-notice.css";

type Update = ReturnType<typeof useUpdateStatus>;

/**
 * Which terminals a restart closes: a button (so the keyboard and a screen
 * reader reach it) that opens the whole list, one terminal per line.
 */
const OpenTerminals = ({ names }: { names: string[] }) => {
  const { t } = useTranslation();
  if (names.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            className="text-foreground underline underline-offset-2"
          />
        }
      >
        {t("updateBanner.showTerminals")}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <PopoverTitle className="text-sm">
          {t("updateBanner.terminalsTitle")}
        </PopoverTitle>
        <ul className="text-muted-foreground mt-2 max-h-60 space-y-1 overflow-y-auto text-xs">
          {names.map((name, index) => (
            <li key={index}>{name}</li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
};

export const UpdateNotice = ({
  update,
  placement,
}: {
  update: Update;
  placement: "page" | "composer";
}) => {
  const { t } = useTranslation();
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(null);
  const version = update.status?.updateInfo?.version ?? "";
  const ready = update.phase === "downloaded";
  const manual =
    update.phase === "manualInstall" ? update.status?.manualInstall : null;
  // A critical update's manual install stays up.
  const dismissible =
    placement === "page" &&
    (ready || (manual != null && !update.status?.criticalUpdate));
  // The offer comes at a pause: while a turn runs, taking it would only
  // queue, so it steps aside and returns when the work ends (the title-bar
  // pill stays for a restart after the task).
  if (
    !updateVisible(update.status, update.phase) ||
    (ready && update.status?.workRunning === true) ||
    (dismissible && dismissedVersion === version)
  )
    return null;
  const percent = Math.max(
    0,
    Math.min(100, Math.round(update.status?.progress?.percent ?? 0))
  );
  return (
    <section
      data-slot={`${placement}-update`}
      data-notice
      className={`${placement === "page" ? "mx-4 mt-3 mb-2 shrink-0" : "mb-2"} ${ready ? "animate-in fade-in-0 slide-in-from-bottom-1 duration-200" : ""}`}
      aria-label={t("phase5.settings.updates")}
    >
      <div className="bg-card border-border overflow-hidden rounded-xl border">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
          <RefreshCw
            aria-hidden
            className={`text-muted-foreground size-4 shrink-0 ${["downloading", "installing", "preparing", "queued"].includes(update.phase) ? "animate-spin" : ""}`}
          />
          <div className="min-w-0 flex-1 basis-40">
            <p className="font-medium">
              {ready
                ? t("updateBanner.title")
                : t(`phase5.updates.${update.phase}`, { version, percent })}
            </p>
            {ready && (
              <p className="text-muted-foreground text-xs">
                {terminalsNote(update.status, t) ?? t("updateBanner.subtitle")}{" "}
                <OpenTerminals names={openTerminalNames(update.status, t)} />
              </p>
            )}
            {manual != null && (
              <div className="mt-1">
                <ManualInstallSteps manual={manual} />
              </div>
            )}
            {manual == null && installNote(update.installError, t) && (
              <p className="text-failed text-xs break-words" role="alert">
                {installNote(update.installError, t)}
              </p>
            )}
          </div>
          {placement === "page" && ready && (
            <Button
              variant="ghost"
              size="sm"
              nativeButton={false}
              render={<AppLink to="/settings/about/changelog" />}
            >
              {t("updateBanner.whatsChanged")}
            </Button>
          )}
          {["downloaded", "installFailed", "downloadFailed"].includes(
            update.phase
          ) && (
            <UpdatePillButton
              showFailureLabel={false}
              status={update.status}
              clicked={update.clicked}
              installError={update.installError}
              onInstall={update.install}
              onCheck={update.check}
              primary={ready}
            />
          )}
          {dismissible && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("updateBanner.dismiss")}
              onClick={() => setDismissedVersion(version)}
            >
              <X aria-hidden />
            </Button>
          )}
        </div>
        {update.phase === "downloading" && (
          <div
            className="bg-muted h-0.5"
            role="progressbar"
            aria-label={t("phase5.updates.downloading", { percent })}
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="bg-primary h-full"
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
      </div>
    </section>
  );
};

export const PageUpdateNotice = () => (
  <UpdateNotice update={useUpdateStatus()} placement="page" />
);
export const ComposerUpdateNotice = () => (
  <div data-slot="composer-update-owner">
    <UpdateNotice update={useUpdateStatus()} placement="composer" />
  </div>
);
export const RailUpdatePill = () => {
  const update = useUpdateStatus();
  return (
    <UpdatePillButton
      compact
      status={update.status}
      clicked={update.clicked}
      installError={update.installError}
      onInstall={update.install}
      onCheck={update.check}
    />
  );
};
