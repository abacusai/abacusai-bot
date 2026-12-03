import { EXEC_BACKENDS } from "@abacus-ai/contract/exec-backends";
import { terminalShellListed } from "@abacus-ai/contract/terminal-shells";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingSwitch,
  Segments,
  Choice,
} from "#renderer/components/form-kit/controls";
import {
  AreaPage,
  GroupCard,
  PageNote,
  SettingRow,
  StatePill,
} from "#renderer/components/form-kit/page";
import { usePrefs, useUpdatePrefs } from "#renderer/data/db/prefs";
import { optimistic, useMutation } from "#renderer/data/query-client";
import { IS_ELECTRON } from "#renderer/lib/platform";
import { showError, showFailure, showInfo } from "#renderer/lib/toast";
import { useAccount } from "#renderer/lib/use-account";
import { useAppContext } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import { Input } from "#renderer/ui/input";
import { NativeSelect, NativeSelectOption } from "#renderer/ui/native-select";

import { GithubSettings } from "./github";
export const EnvironmentPage = () => {
  const { t } = useTranslation();
  const account = useAccount();
  const { transport } = useAppContext();
  const cache = useQueryClient();
  const query = useQuery(
    transport.orpc.settings.execBackend.get.queryOptions({ input: {} })
  );
  const shell = useQuery(
    transport.orpc.terminal.shell.get.queryOptions({ input: {} })
  );
  const sandbox = useQuery(
    transport.orpc.settings.sandboxSupport.queryOptions({ input: {} })
  );
  const setBackend = useMutation(
    transport.orpc.settings.execBackend.set.mutationOptions({
      ...optimistic(
        transport.orpc.settings.execBackend.get.queryKey({ input: {} }),
        (old, { backend }: { backend: typeof old.selected }) => ({
          ...old,
          selected: backend,
          effective: backend,
        })
      ),
      meta: { errorToast: true },
    })
  );
  const setShell = useMutation(
    transport.orpc.terminal.shell.set.mutationOptions({
      onSuccess: (value) =>
        cache.setQueryData(
          transport.orpc.terminal.shell.get.queryKey({ input: {} }),
          value
        ),
      meta: { errorToast: true },
    })
  );
  return (
    <AreaPage
      title={t("settings.pages.environment")}
      description={t("phase5.settings.environmentDetail")}
    >
      <GroupCard>
        {EXEC_BACKENDS.map((backend) => {
          const status = query.data?.statuses.find((s) => s.id === backend.id);
          return (
            <SettingRow
              id={`backend-${backend.id}`}
              key={backend.id}
              title={t(
                !IS_ELECTRON && backend.id === "local"
                  ? "web.hostLabel"
                  : `execBackends.${backend.labelKey}.label`
              )}
              detail={
                status?.blocker
                  ? t(`phase5.backendBlockers.${status.blocker.kind}`, {
                      command:
                        "command" in status.blocker
                          ? status.blocker.command
                          : "",
                      vars:
                        "vars" in status.blocker
                          ? status.blocker.vars.join(", ")
                          : "",
                    })
                  : undefined
              }
            >
              {query.data?.selected === backend.id ? (
                <StatePill tone="success">{t("phase5.inUse")}</StatePill>
              ) : status?.ready && backend.implemented ? (
                <Button
                  size="sm"
                  disabled={setBackend.isPending}
                  onClick={() => setBackend.mutate({ backend: backend.id })}
                >
                  {t("phase5.use")}
                </Button>
              ) : (
                // A state, not an action: worded and styled like the other rows' pills.
                <StatePill>{t("phase5.unavailable")}</StatePill>
              )}
            </SettingRow>
          );
        })}
      </GroupCard>
      {query.data && query.data.selected !== query.data.effective && (
        <PageNote live>
          {t("phase5.backendFallback", {
            selected: query.data.selected,
            effective: query.data.effective,
          })}
        </PageNote>
      )}
      <GroupCard>
        {shell.data && shell.data.statuses.length > 1 && (
          <SettingRow
            id="terminalShell"
            title={t("phase5.terminalShell")}
            detail={
              shell.data.effective !== shell.data.selected
                ? t("phase5.shellFallback", {
                    shell: t(`terminalShells.${shell.data.effective}.label`),
                  })
                : undefined
            }
          >
            <Choice
              id="terminalShell"
              value={shell.data.selected}
              options={shell.data.statuses
                // What this machine can start, and the stored pick even
                // when it can't any more (the note above says what opens).
                .filter(
                  (x) =>
                    x.id === shell.data?.selected ||
                    terminalShellListed(
                      x.id,
                      shell.data?.statuses,
                      document.documentElement.dataset.platform ?? "darwin"
                    )
                )
                .map((x) => ({
                  value: x.id,
                  label:
                    t(`terminalShells.${x.id}.label`) +
                    (x.available ? "" : ` · ${t("phase5.notFoundMachine")}`),
                }))}
              onChange={(selected) =>
                setShell.mutate({
                  shell:
                    selected as import("@abacus-ai/contract/terminal-shells").TerminalShellId,
                })
              }
            />
          </SettingRow>
        )}
        <SettingRow
          id="sandbox"
          title={t("phase5.sandbox")}
          detail={sandbox.data?.reason ?? undefined}
        >
          <StatePill tone={sandbox.data?.available ? "success" : "warning"}>
            {t(
              sandbox.data?.available
                ? "phase5.available"
                : "phase5.unavailable"
            )}
          </StatePill>
        </SettingRow>
      </GroupCard>
      {IS_ELECTRON && <ServersSettings on={account.data?.servers === true} />}
      <GithubSettings />
    </AreaPage>
  );
};
/**
 * The servers the agent may work on over SSH; added from a chat's form. With
 * the feature off it shows only while some are saved, so they can be removed.
 */
const ServersSettings = ({ on }: { on: boolean }) => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const cache = useQueryClient();
  const { servers } = transport.orpc;
  const list = useQuery(servers.list.queryOptions({ input: {} }));
  const remove = useMutation(
    servers.remove.mutationOptions({
      onSuccess: (value) =>
        cache.setQueryData(servers.list.queryKey({ input: {} }), value),
      meta: { errorToast: true },
    })
  );
  if (!on && !list.data?.length) return null;
  return (
    <GroupCard>
      <SettingRow
        id="servers"
        title={t("servers.settings.title")}
        detail={list.data?.length ? undefined : t("servers.settings.empty")}
      />
      {list.data?.map((server) => (
        <SettingRow
          id={`server-${server.name}`}
          key={server.name}
          title={server.name}
          detail={`${server.user}@${server.host}:${server.port} · ${t(
            server.auth === "key"
              ? "servers.settings.withKey"
              : "servers.settings.withPassword"
          )}`}
        >
          <Button
            size="sm"
            variant="outline"
            disabled={remove.isPending}
            onClick={() => remove.mutate({ name: server.name })}
          >
            {t("servers.settings.remove")}
          </Button>
        </SettingRow>
      ))}
    </GroupCard>
  );
};
export const normalizeHomepage = (value: string): string | null => {
  const raw = value.trim();
  if (!raw) return null;
  const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(raw) ? raw : `https://${raw}`);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("invalid-url");
  return url.href;
};
export const BrowserPage = () => (IS_ELECTRON ? <ElectronBrowserPage /> : null);
const ElectronBrowserPage = () => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const cache = useQueryClient();
  const prefs = usePrefs();
  const update = useUpdatePrefs();
  // Re-read while Chrome connects: the user allows it there, not here.
  const [waiting, setWaiting] = useState(false);
  const query = useQuery({
    ...transport.orpc.browser.status.queryOptions({ input: {} }),
    refetchInterval: waiting ? 1500 : false,
  });
  const [token, setToken] = useState("");
  const [home, setHome] = useState(prefs.browserHomepage ?? "");
  const status = query.data;
  // Each write answers with the new status.
  const writesStatus = {
    onSuccess: (value: NonNullable<typeof status>) =>
      cache.setQueryData(
        transport.orpc.browser.status.queryKey({ input: {} }),
        value
      ),
    meta: { errorToast: true },
  } as const;
  const { browser } = transport.orpc;
  const setEnabled = useMutation(
    browser.setEnabled.mutationOptions(writesStatus)
  );
  const setEngine = useMutation(
    browser.setEngine.mutationOptions(writesStatus)
  );
  const connectChrome = useMutation(
    browser.chrome.connect.mutationOptions({
      ...writesStatus,
      onMutate: () => setWaiting(true),
      onSettled: () => setWaiting(false),
    })
  );
  const disconnectChrome = useMutation(
    browser.chrome.disconnect.mutationOptions(writesStatus)
  );
  const setExtensionToken = useMutation(
    browser.chrome.setExtensionToken.mutationOptions({
      ...writesStatus,
      // The answer says whether a token is still saved: an empty line removes it.
      onSuccess: (value: NonNullable<typeof status>) => {
        writesStatus.onSuccess(value);
        showInfo(
          t(
            value.chrome.tokenSet
              ? "browserSettings.chrome.tokenSaved"
              : "browserSettings.chrome.tokenRemoved"
          )
        );
      },
    })
  );
  const setApproval = useMutation(
    browser.permissions.setApproval.mutationOptions(writesStatus)
  );
  const clearData = useMutation(
    browser.clearData.mutationOptions({
      onSuccess: () => {
        showInfo(t("phase5.cleared"));
        void cache.invalidateQueries({
          queryKey: browser.sites.list.queryKey({ input: {} }),
        });
      },
      meta: { errorToast: true },
    })
  );
  const chromeBusy = connectChrome.isPending || disconnectChrome.isPending;
  const chrome = status?.chrome;
  // What the user should know or do next, in the row's second line.
  const chromeDetail =
    chrome == null
      ? undefined
      : (chrome.error ??
        (chrome.connecting || connectChrome.isPending
          ? chrome.tokenSet
            ? t("browserSettings.chrome.connectingWithToken", {
                browser: chrome.browser ?? "Chrome",
              })
            : t("browserSettings.chrome.connecting")
          : chrome.connected
            ? t("browserSettings.chrome.connected", {
                browser: chrome.browser ?? "Chrome",
                count: chrome.tabs,
              })
            : chrome.browser == null
              ? t("browserSettings.chrome.notFound")
              : chrome.extensionInstalled
                ? t("browserSettings.chrome.ready", { browser: chrome.browser })
                : undefined));
  return (
    <AreaPage title={t("settings.pages.browser")}>
      <GroupCard>
        <SettingRow
          id="browserEnabled"
          title={t("phase5.settings.browserEnabled")}
        >
          <SettingSwitch
            id="browserEnabled"
            checked={status?.enabled ?? false}
            onCheckedChange={(enabled) => setEnabled.mutate({ enabled })}
          />
        </SettingRow>
        <SettingRow
          id="browserEngine"
          title={t("phase5.settings.browserEngine")}
        >
          <Segments
            label={t("phase5.settings.browserEngine")}
            value={status?.engine ?? "builtin"}
            values={[
              { value: "builtin", label: t("phase5.builtIn") },
              { value: "chrome", label: "Chrome" },
            ]}
            onChange={(engine) =>
              setEngine.mutate({ engine: engine as "builtin" | "chrome" })
            }
          />
        </SettingRow>
        {status?.engine === "chrome" && (
          <>
            <SettingRow
              id="chromeExtension"
              title={t("phase5.chromeExtension")}
              detail={chromeDetail}
            >
              <StatePill>
                {t(
                  status.chrome.connected
                    ? "phase5.connected"
                    : "phase5.notConnected"
                )}
              </StatePill>
              <Button
                size="sm"
                disabled={chromeBusy}
                onClick={() =>
                  (status.chrome.connected
                    ? disconnectChrome
                    : connectChrome
                  ).mutate({})
                }
              >
                {t(
                  status.chrome.connected
                    ? "phase5.disconnect"
                    : "phase5.connect"
                )}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  void transport.client.system.openExternal({
                    url: status.chrome.installUrl,
                  })
                }
              >
                {t("phase5.installExtension")}
              </Button>
            </SettingRow>
            <div className="flex gap-2 p-3">
              <Input
                aria-label={t("phase5.extensionToken")}
                type="password"
                placeholder={t(
                  status.chrome.tokenSet
                    ? "browserSettings.chrome.tokenSaved"
                    : "browserSettings.chrome.tokenPlaceholder"
                )}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <Button
                disabled={
                  setExtensionToken.isPending || token.trim().length === 0
                }
                onClick={() => {
                  setExtensionToken.mutate({ token: token.trim() });
                  setToken("");
                }}
              >
                {t("phase5.save")}
              </Button>
              {status.chrome.tokenSet && (
                <Button
                  variant="secondary"
                  disabled={setExtensionToken.isPending}
                  onClick={() => setExtensionToken.mutate({ token: "" })}
                >
                  {t("browserSettings.chrome.tokenRemove")}
                </Button>
              )}
            </div>
          </>
        )}
        <SettingRow
          id="browserHomepage"
          title={t("phase5.settings.browserHomepage")}
        >
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              try {
                void update({ browserHomepage: normalizeHomepage(home) })
                  .then(() => showInfo(t("phase5.saved")))
                  .catch((e) => showFailure(e));
              } catch {
                showError(t("phase5.invalidUrl"));
              }
            }}
          >
            <Input
              aria-labelledby="browserHomepage-label"
              value={home}
              onChange={(e) => setHome(e.target.value)}
            />
            <Button type="submit" size="sm">
              {t("phase5.save")}
            </Button>
          </form>
        </SettingRow>
        <SettingRow
          id="browserApproval"
          title={t("phase5.settings.browserApproval")}
        >
          <Segments
            label={t("phase5.settings.browserApproval")}
            value={status?.approval ?? "ask"}
            values={["ask", "always"].map((x) => ({
              value: x,
              label: t(`phase5.${x}`),
            }))}
            onChange={(approval) =>
              setApproval.mutate({ approval: approval as "ask" | "always" })
            }
          />
        </SettingRow>
        <SettingRow id="browserData" title={t("phase5.settings.browserData")}>
          <Button
            size="sm"
            variant="secondary"
            disabled={clearData.isPending}
            onClick={() => clearData.mutate({})}
          >
            {t("phase5.clearAll")}
          </Button>
        </SettingRow>
      </GroupCard>
      <ConnectedSitesCard />
    </AreaPage>
  );
};

/** "5 min ago", in the reader's language. */
const usedAgo = (at: number, language: string): string => {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60000));
  const format = new Intl.RelativeTimeFormat(language, {
    numeric: "auto",
    style: "short",
  });
  if (minutes < 1) return format.format(0, "second");
  if (minutes < 60) return format.format(-minutes, "minute");
  if (minutes < 1440) return format.format(-Math.floor(minutes / 60), "hour");
  return format.format(-Math.floor(minutes / 1440), "day");
};

/**
 * The sites the bot's browser is signed in to, and whether bots may use each
 * sign-in. A site appears once the bot's browser reached its sign-in page, or
 * the user added it here, and while the browser still holds its cookies.
 */
const ConnectedSitesCard = () => {
  const { t, i18n } = useTranslation();
  const { transport } = useAppContext();
  const cache = useQueryClient();
  const { sites } = transport.orpc.browser;
  const list = useQuery(sites.list.queryOptions({ input: {} }));
  const [adding, setAdding] = useState("");
  // Each write answers with the new list.
  const writesList = {
    onSuccess: (value: NonNullable<typeof list.data>) =>
      cache.setQueryData(sites.list.queryKey({ input: {} }), value),
    meta: { errorToast: true },
  } as const;
  const add = useMutation(sites.add.mutationOptions(writesList));
  const setPolicy = useMutation(sites.setPolicy.mutationOptions(writesList));
  const signOut = useMutation(sites.signOut.mutationOptions(writesList));
  const rows = list.data ?? [];
  return (
    <GroupCard title={t("phase5.sites.title")}>
      <PageNote className="px-3 pb-2">{t("phase5.sites.intro")}</PageNote>
      {rows.length === 0 ? (
        <PageNote className="px-3 py-4">{t("phase5.sites.empty")}</PageNote>
      ) : (
        rows.map((row) => (
          <SettingRow
            key={row.site}
            id={`site-${row.site}`}
            title={row.site}
            media={
              <span
                aria-hidden
                className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg text-sm font-semibold uppercase"
              >
                {row.site.charAt(0)}
              </span>
            }
            detail={
              row.lastUsedAt != null
                ? `${t("phase5.sites.signedIn")} · ${t("phase5.sites.used", {
                    when: usedAgo(row.lastUsedAt, i18n.language),
                  })}`
                : t("phase5.sites.signedIn")
            }
          >
            <NativeSelect
              size="sm"
              aria-label={t("phase5.sites.rule", { site: row.site })}
              value={row.policy}
              onChange={(e) =>
                setPolicy.mutate({
                  site: row.site,
                  policy: e.target.value as "ask" | "allowed" | "blocked",
                })
              }
            >
              {(["ask", "allowed", "blocked"] as const).map((x) => (
                <NativeSelectOption key={x} value={x}>
                  {t(`phase5.sites.${x}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
            <Button
              size="sm"
              variant="ghost"
              disabled={signOut.isPending}
              onClick={() => signOut.mutate({ site: row.site })}
            >
              {t("phase5.sites.signOut")}
            </Button>
          </SettingRow>
        ))
      )}
      <SettingRow id="addSite" title={t("phase5.sites.addLabel")}>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const site = adding.trim();
            if (site.length === 0) return;
            add.mutate({ site }, { onSuccess: () => setAdding("") });
          }}
        >
          <Input
            aria-labelledby="addSite-label"
            placeholder={t("phase5.sites.placeholder")}
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            disabled={add.isPending || adding.trim().length === 0}
          >
            {t("phase5.sites.add")}
          </Button>
        </form>
      </SettingRow>
    </GroupCard>
  );
};
export const DevicesPage = () => (IS_ELECTRON ? <ElectronDevicesPage /> : null);
const ElectronDevicesPage = () => {
  const { t } = useTranslation();
  const { transport } = useAppContext();
  const cache = useQueryClient();
  const query = useQuery(
    transport.orpc.devices.status.queryOptions({ input: {} })
  );
  const statusKey = transport.orpc.devices.status.queryKey({ input: {} });
  // Each write answers with the new status.
  const writesStatus = {
    onSuccess: (value: NonNullable<typeof query.data>) =>
      cache.setQueryData(statusKey, value),
    meta: { errorToast: true },
  } as const;
  const setEnabled = useMutation(
    transport.orpc.devices.setEnabled.mutationOptions(writesStatus)
  );
  const setApproval = useMutation(
    transport.orpc.devices.setApproval.mutationOptions(writesStatus)
  );
  const installMaestro = useMutation(
    transport.orpc.devices.installMaestro.mutationOptions({
      meta: { invalidates: [statusKey], errorToast: true },
    })
  );
  return (
    <AreaPage title={t("settings.pages.devices")}>
      <GroupCard>
        <SettingRow
          id="deviceEnabled"
          title={t("phase5.settings.deviceEnabled")}
        >
          <SettingSwitch
            id="deviceEnabled"
            checked={query.data?.enabled ?? false}
            onCheckedChange={(enabled) => setEnabled.mutate({ enabled })}
          />
        </SettingRow>
        {(["ios", "android", "maestro"] as const).map((key) => (
          <SettingRow
            key={key}
            id={`device-${key}`}
            title={t(`phase5.deviceTools.${key}`)}
          >
            <StatePill>
              {t(query.data?.[key] ? "phase5.detected" : "phase5.notDetected")}
            </StatePill>
            {key === "maestro" && !query.data?.maestro && (
              <Button
                size="sm"
                disabled={installMaestro.isPending}
                onClick={() => installMaestro.mutate({})}
              >
                {t("phase5.install")}
              </Button>
            )}
          </SettingRow>
        ))}
        <SettingRow
          id="deviceApproval"
          title={t("phase5.settings.deviceApproval")}
        >
          <Segments
            label={t("phase5.settings.deviceApproval")}
            value={query.data?.approval ?? "ask"}
            values={["ask", "always"].map((x) => ({
              value: x,
              label: t(`phase5.${x}`),
            }))}
            onChange={(approval) =>
              setApproval.mutate({ approval: approval as "ask" | "always" })
            }
          />
        </SettingRow>
      </GroupCard>
    </AreaPage>
  );
};
