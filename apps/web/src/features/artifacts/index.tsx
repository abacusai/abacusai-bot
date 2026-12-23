import { freeLimitOf } from "@abacus-ai/contract/billing-plan";
import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { sessionConversationKey } from "@abacus-ai/contract/conversation-scope";
import { useLiveQuery } from "@tanstack/react-db";
import { useSearch } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EmptyState } from "#renderer/components/empty-state";
import { ArtifactsIllustration } from "#renderer/components/empty-state/illustrations";
import { FilePreview } from "#renderer/components/file-preview";
import { INSTALLED_APPS_CHANGED } from "#renderer/components/file-preview/install-app-button";
import {
  SaveAllButton,
  useSaveFiles,
} from "#renderer/components/file-preview/save-files";
import { Segments } from "#renderer/components/form-kit/controls";
import { PageToolbar } from "#renderer/components/form-kit/page";
import { NavList } from "#renderer/components/nav-list";
import { useCollections } from "#renderer/data/db";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { IS_ELECTRON } from "#renderer/lib/platform";
import { showInfo, showError } from "#renderer/lib/toast";
import { onPlanActive } from "#renderer/lib/upgrade";
import { useAppContext, useSystem } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
} from "#renderer/ui/context-menu";
import { Dialog, DialogContent, DialogTitle } from "#renderer/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "#renderer/ui/dropdown-menu";
import { Input } from "#renderer/ui/input";
import { NativeSelect, NativeSelectOption } from "#renderer/ui/native-select";

import { FreeLimitCard } from "../chat/kit/free-limit-card";
import {
  sourceFor,
  filterArtifacts,
  dirname,
  formatForArtifact,
  openArtifact,
  artifactTarget,
  artifactListEntries,
} from "./data";
import { artifactStressRows } from "./gallery";
import { ArtifactThumbnail } from "./thumbnail";
import { useArtifactWindow } from "./use-artifact-window";
const rowKey = (a: ArtifactRow): string => `${a.sessionId}\t${a.location}`;
const KEPT_ROW = "kept-app::";
type KeptApp = {
  id: string;
  title: string;
  installed: boolean;
  page: string;
  sessionId: string | null;
  installedAt: string;
  updatedAt: string;
  detached: boolean;
  kind: "app" | "site";
  openedAt: string | null;
};
const useArtifacts = (fixtureRows?: readonly ArtifactRow[]) => {
  const c = useCollections();
  const { transport } = useAppContext();
  const liveRows = useLiveQuery(c.artifacts).data ?? [];
  const chatRows = fixtureRows ?? liveRows;
  // Every kept app is listed, its chat deleted or its page no longer served
  // included: keeping it is the promise (artifact-apps registry).
  const [kept, setKept] = useState<KeptApp[]>([]);
  useEffect(() => {
    if (!IS_ELECTRON || fixtureRows) return;
    const load = () =>
      void transport.client.system.artifactApps
        .list({})
        .then(setKept)
        .catch(() => undefined);
    load();
    globalThis.addEventListener(INSTALLED_APPS_CHANGED, load);
    return () => globalThis.removeEventListener(INSTALLED_APPS_CHANGED, load);
  }, [transport, fixtureRows]);
  const workspaces = useLiveQuery(c.workspaces).data ?? [];
  // A kept app's row belongs to the workspace that holds its page, so the
  // Source filter keeps it (its chat may be gone).
  const workspaceOf = (page: string): string =>
    workspaces
      .filter(
        (w) =>
          w.path != null &&
          (page.startsWith(`${w.path}/`) || page.startsWith(`${w.path}\\`))
      )
      .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0]?.id ??
    "";
  const rows: ArtifactRow[] = [
    ...chatRows,
    ...kept
      // Hidden only once a chat's row is known to stand for this very app
      // (by id, below): a row of the same path may be another chat's.
      .map((app) => ({
        id: `${KEPT_ROW}${app.id}`,
        workspaceId: workspaceOf(app.page),
        sessionId: app.sessionId ?? "",
        kind: "file" as const,
        title: app.title,
        location: app.page,
        toolName: "present_deliverable",
        createdAt: app.installedAt,
        updatedAt: app.updatedAt,
      })),
  ];
  const sessions = useLiveQuery(c.sessions).data ?? [];
  const bots = useLiveQuery(c.bots).data ?? [];
  const routines = useLiveQuery(c.routines).data ?? [];
  return {
    rows,
    kept,
    bots,
    workspaces,
    sources: new Map(
      rows.map((a) => [
        a.id,
        sourceFor(a, sessions, routines, bots, workspaces),
      ])
    ),
  };
};
type Search = {
  q?: string;
  type?: "file" | "image" | "link";
  from?: string;
  item?: string;
  view?: "grid" | "list";
  sort?: "newest" | "oldest" | "name";
};
export const ArtifactsSidebar = () => {
  const { t } = useTranslation();
  const { rows, bots, workspaces, sources } = useArtifacts();
  const search = useSearch({ strict: false }) as Search;
  const navigate = useAppNavigate();
  const found = filterArtifacts(rows, sources, { ...search, type: undefined });
  const set = (patch: Partial<Search>) =>
    void navigate({
      search: (p) => ({ ...p, ...patch }),
      replace: true,
      transition: "none",
    });
  const refs = [
    ...bots
      .filter((b) => rows.some((a) => sources.get(a.id)?.botIds.includes(b.id)))
      .map((b) => ({ id: `bot:${b.id}`, label: b.name })),
    ...workspaces
      .filter(
        (w) =>
          (w.kind == null || w.kind === "auto") &&
          rows.some((a) => a.workspaceId === w.id)
      )
      .map((w) => ({ id: `workspace:${w.id}`, label: w.label ?? w.path })),
    ...(rows.some((a) => sources.get(a.id)?.routine)
      ? [{ id: "routines", label: t("shell.rail.routines") }]
      : []),
  ];
  return (
    <NavList.Root label={t("artifacts.sidebar.label")}>
      <NavList.Header title={t("artifacts.sidebar.label")} />
      <Input
        aria-label={t("phase5.searchArtifacts")}
        placeholder={t("phase5.searchArtifacts")}
        value={search.q ?? ""}
        onChange={(e) => set({ q: e.target.value || undefined })}
        onKeyDown={(e) => {
          if (e.key === "Escape") set({ q: undefined });
        }}
      />
      <NavList.Group label={t("artifacts.sidebar.type")}>
        {([undefined, "file", "image", "link"] as const).map((type) => (
          <NavList.Item
            key={type ?? "all"}
            to="/artifacts"
            search={{ ...search, type }}
            transition="none"
            title={`${t(type ? `phase5.artifactTypes.${type}` : "artifacts.sidebar.all")} (${found.filter((a) => !type || a.kind === type).length})`}
            active={search.type === type}
          />
        ))}
      </NavList.Group>
      {refs.length > 0 && (
        <NavList.Group label={t("artifacts.sidebar.source")}>
          {refs.map((ref) => (
            <NavList.Item
              key={ref.id}
              to="/artifacts"
              search={{
                ...search,
                from: search.from === ref.id ? undefined : ref.id,
              }}
              transition="none"
              title={ref.label}
              active={search.from === ref.id}
            />
          ))}
        </NavList.Group>
      )}
    </NavList.Root>
  );
};
export const ArtifactsPage = ({
  fixtureRows,
}: { fixtureRows?: readonly ArtifactRow[] } = {}) => {
  const { t, i18n } = useTranslation();
  const { transport } = useAppContext();
  const { rows: allRows, kept, sources } = useArtifacts(fixtureRows);
  const search = useSearch({ strict: false }) as Search;
  const navigate = useAppNavigate();
  // Pages the agent made, and which of them are apps (desktop only), by page
  // path: the app's id, and whether it is installed or only kept (a tool or
  // game is kept when presented). The host decides what is installable.
  const [apps, setApps] = useState<
    Map<string, { id: string; installed: boolean }>
  >(new Map());
  // A kept app's own row stays out while a chat's row already stands for it
  // (its URL or its path).
  const shownByChat = new Set(
    allRows
      .filter((row) => !row.id.startsWith(KEPT_ROW))
      .flatMap((row) => apps.get(rowKey(row))?.id ?? [])
  );
  // A chat's row for a kept app carries the app's name, as its launcher and
  // window do (the page's <title>), not the name the agent presented it with.
  const appTitles = new Map(kept.map((k) => [k.id, k.title]));
  const rows = allRows
    .filter(
      (row) =>
        !row.id.startsWith(KEPT_ROW) ||
        !shownByChat.has(row.id.slice(KEPT_ROW.length))
    )
    .map((row) => {
      const title = row.id.startsWith(KEPT_ROW)
        ? undefined
        : appTitles.get(apps.get(rowKey(row))?.id ?? "");
      return title ? { ...row, title } : row;
    });
  const filtered = filterArtifacts(rows, sources, search);
  const selected = rows.find((a) => a.id === search.item);
  const viewport = useRef<HTMLDivElement>(null);
  // The grid lives in the wide content column (tokens.css), so columns
  // come from the column's width, not the viewport's.
  const column = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 800 });
  const [siteLimit, setSiteLimit] = useState(false);
  useEffect(() => onPlanActive(() => setSiteLimit(false)), []);
  const [notice, setNotice] = useState<Record<string, string>>({});
  const saver = useSaveFiles();
  const [installable, setInstallable] = useState<Set<string>>(new Set());
  // Each page row with its chat: a row from a chat that never knew the app
  // now at its path (a reused folder) shows none.
  const pageRows = allRows.filter(
    (a) =>
      !a.id.startsWith(KEPT_ROW) &&
      (a.kind === "file"
        ? /\.html?$/i.test(a.location)
        : /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/i.test(a.location))
  );
  const pagePaths = pageRows
    .map((a) => `${a.sessionId}\t${a.location}`)
    .join("\n");
  const refreshInstalled = () => {
    if (!IS_ELECTRON || pagePaths === "") return;
    const keyed = pagePaths.split("\n").map((line) => line.split("\t"));
    // By chat and page: two chats' rows of one path can differ.
    const paths = pagePaths.split("\n");
    void Promise.all(
      keyed.map(([sessionId, target]) =>
        transport.client.system.artifactApps.status({
          target: target!,
          sessionId: sessionId || null,
        })
      )
    )
      .then((statuses) => {
        setInstallable(
          new Set(paths.filter((_, i) => statuses[i]!.installable))
        );
        setApps(
          new Map(
            paths.flatMap((path, i) => {
              const { appId, installed } = statuses[i]!;
              return appId == null
                ? []
                : [[path, { id: appId, installed }] as const];
            })
          )
        );
      })
      .catch(() => undefined);
  };
  // Again when the pages change, or an app is installed or uninstalled
  // elsewhere (the app's own window).
  const [appsChanged, setAppsChanged] = useState(0);
  useEffect(() => {
    const bump = () => setAppsChanged((n) => n + 1);
    globalThis.addEventListener(INSTALLED_APPS_CHANGED, bump);
    return () => globalThis.removeEventListener(INSTALLED_APPS_CHANGED, bump);
  }, []);
  // oxlint-disable-next-line exhaustive-deps -- only the triggers above.
  useEffect(refreshInstalled, [pagePaths, appsChanged]);
  const list = search.view === "list" || !!search.item;
  // Phone widths fit two narrower cards instead of one stretched card.
  const columns = list
    ? 1
    : Math.max(1, Math.floor(size.width / (size.width < 440 ? 160 : 210)));
  // Kept tools and games first, as "Your apps" (by last opened, else last
  // changed); never opened in their own window and untouched for 30 days:
  // "Older", folded. Only on the plain page: a search or filter lists all.
  const [pageOpenedAt] = useState(() => Date.now());
  const keptById = new Map(kept.map((k) => [k.id, k]));
  const appOf = (row: ArtifactRow): KeptApp | undefined =>
    keptById.get(
      row.id.startsWith(KEPT_ROW)
        ? row.id.slice(KEPT_ROW.length)
        : (apps.get(rowKey(row))?.id ?? "")
    );
  const grouped = !search.q && !search.type && !search.from && !search.item;
  const appRows = new Map<string, ArtifactRow>();
  if (grouped)
    for (const row of filtered) {
      const app = appOf(row);
      if (app?.kind === "app" && !appRows.has(app.id)) appRows.set(app.id, row);
    }
  const lastUsed = (app: KeptApp) =>
    Date.parse(app.openedAt ?? app.updatedAt) || 0;
  const yourApps = [...appRows.entries()]
    .map(([id, row]) => ({ row, app: keptById.get(id)! }))
    .toSorted((x, y) => lastUsed(y.app) - lastUsed(x.app));
  const isOlder = (app: KeptApp) =>
    app.openedAt == null &&
    pageOpenedAt - (Date.parse(app.updatedAt) || 0) > 30 * 24 * 60 * 60_000;
  const recentApps = yourApps.filter((x) => !isOlder(x.app));
  const olderApps = yourApps.filter((x) => isOlder(x.app));
  const listed = grouped
    ? filtered.filter((row) => !appRows.has(appOf(row)?.id ?? ""))
    : filtered;
  const hasApps = yourApps.length > 0;
  const section = useRef<HTMLDivElement>(null);
  const [sectionHeight, setSectionHeight] = useState(0);
  useEffect(() => {
    const el = section.current;
    if (!el) return setSectionHeight(0);
    const observer = new ResizeObserver(() =>
      setSectionHeight(el.offsetHeight)
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasApps]);
  const entries = artifactListEntries(listed, list && search.sort !== "name");
  const window = useArtifactWindow(
    entries,
    columns,
    list,
    viewport,
    search.item,
    sectionHeight
  );
  const hasViewport = filtered.length > 0;
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect)
        setSize({
          width: column.current?.clientWidth || rect.width,
          height: rect.height,
        });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasViewport]);
  const set = (patch: Partial<Search>) =>
    void navigate({ search: (p) => ({ ...p, ...patch }), transition: "none" });
  const open = async (a: (typeof rows)[number]) => {
    // A kept app's own row opens the app, its chat's files or not.
    if (a.id.startsWith(KEPT_ROW)) {
      void transport.client.system.artifactApps
        .open({ id: a.id.slice(KEPT_ROW.length) })
        .catch(() => showError(t("phase5.failed")));
      return;
    }
    if (!IS_ELECTRON && a.kind !== "link") {
      set({ item: a.id });
      return;
    }
    try {
      const result = await openArtifact(transport, a);
      if (result === "missing")
        setNotice((n) => ({ ...n, [a.id]: t("phase5.fileMissing") }));
      else if (result !== "opened") showInfo(t(`phase5.open.${result}`));
    } catch {
      showError(t("phase5.failed"));
    }
  };
  const artifactApps = transport.client.system.artifactApps;
  const failed = (error: unknown) => {
    if (error instanceof Error && freeLimitOf(error.message) === "sites") {
      setSiteLimit(true);
      return;
    }
    // The host's reason (too big, ...) is written for the user.
    showError((error instanceof Error && error.message) || t("phase5.failed"));
  };
  const appActions = (a: ArtifactRow) => {
    const own = a.id.startsWith(KEPT_ROW)
      ? kept.find((k) => k.id === a.id.slice(KEPT_ROW.length))
      : undefined;
    const app =
      own != null
        ? { id: own.id, installed: own.installed }
        : apps.get(rowKey(a));
    const copy =
      app != null || installable.has(rowKey(a))
        ? [
            {
              label: t("phase5.sendCopy"),
              run: () =>
                void artifactApps
                  .sendCopy({ target: a.location })
                  .then(({ saved }) => {
                    if (saved) showInfo(t("phase5.copySaved"));
                  })
                  .catch(failed),
            },
          ]
        : [];
    if (app == null)
      return [
        ...(installable.has(rowKey(a))
          ? [
              {
                label: t("phase5.installApp"),
                run: () =>
                  void artifactApps
                    .install({ target: a.location, sessionId: a.sessionId })
                    .then(() => {
                      refreshInstalled();
                      showInfo(t("phase5.installedApp"));
                    })
                    .catch(failed),
              },
            ]
          : []),
        ...copy,
      ];
    return [
      {
        label: t("phase5.openApp"),
        run: () =>
          void artifactApps
            .open({ id: app.id })
            .catch(() => showError(t("phase5.failed"))),
      },
      app.installed
        ? {
            label: t("phase5.uninstallApp"),
            run: () =>
              void artifactApps
                .uninstall({ id: app.id })
                .then(refreshInstalled)
                .catch(() => showError(t("phase5.failed"))),
          }
        : {
            label: t("phase5.install"),
            run: () =>
              void artifactApps
                .installKept({ id: app.id })
                .then(() => {
                  refreshInstalled();
                  showInfo(t("phase5.installedApp"));
                })
                .catch(failed),
          },
      ...copy,
      {
        label: t("phase5.deleteApp"),
        run: () =>
          void artifactApps
            .remove({ id: app.id })
            .then(refreshInstalled)
            .catch(() => showError(t("phase5.failed"))),
      },
    ];
  };
  const actionItems = (a: ArtifactRow) => {
    const target = artifactTarget(sources.get(a.id)!, a.sessionId);
    return [
      {
        label: t(a.kind === "link" ? "phase5.openBrowser" : "phase5.openFile"),
        run: () => void open(a),
      },
      ...(!IS_ELECTRON || a.kind === "link"
        ? []
        : [
            {
              label: t("deliverables.download"),
              run: () => saver.save([a.location]),
            },
            {
              label: t("phase5.reveal"),
              run: () =>
                void transport.client.system
                  .showItemInFolder({ path: a.location })
                  .catch(() => showError(t("phase5.failed"))),
            },
          ]),
      {
        label: t("phase5.copy"),
        run: () =>
          void navigator.clipboard
            .writeText(a.location)
            .then(() => showInfo(t("phase5.copied")))
            .catch(() => showError(t("phase5.failed"))),
      },
      ...appActions(a),
      ...(target
        ? [
            {
              label: t("phase5.goSession"),
              run: () =>
                // Built from the artifact's data at runtime.
                void navigate(target as never),
            },
          ]
        : []),
    ];
  };
  const actions = (a: ArtifactRow) => (
    <div className="flex flex-wrap gap-2 border-b px-3 pb-3">
      {actionItems(a).map((item) => (
        <Button
          key={item.label}
          size="sm"
          variant="secondary"
          onClick={item.run}
        >
          {item.label}
        </Button>
      ))}
    </div>
  );
  const renderCard = (a: ArtifactRow) => (
    <ContextMenu key={a.id}>
      <ContextMenuTrigger
        render={
          <div
            key={a.id}
            role="listitem"
            data-artifact-card
            data-selected={search.item === a.id || undefined}
            className={
              list
                ? "ui-row relative flex min-w-0 flex-col rounded-lg"
                : "bg-card relative flex flex-col overflow-hidden rounded-xl"
            }
          >
            <button
              className={
                list
                  ? "flex h-[72px] min-w-0 items-center gap-3 px-3 pr-9 text-left"
                  : "flex h-[180px] flex-col text-left"
              }
              aria-current={search.item === a.id ? "true" : undefined}
              onClick={() => set({ item: a.id })}
              onDoubleClick={() => void open(a)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void open(a);
                }
                if (e.key === "Escape") set({ item: undefined });
              }}
            >
              {!list && <ArtifactThumbnail artifact={a} />}
              <div className="min-w-0 flex-1 px-3 py-2">
                <p className="truncate text-[13px] font-medium">{a.title}</p>
                <p className="text-muted-foreground truncate text-xs">
                  {t(`phase5.formats.${formatForArtifact(a)}`)} ·{" "}
                  {sources.get(a.id)?.label}
                </p>
                <p className="text-muted-foreground text-xs">
                  {new Date(a.updatedAt).toLocaleDateString(i18n.language)}
                </p>
              </div>
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="absolute top-1 right-1"
                    aria-label={t("phase5.manage") + " " + a.title}
                  >
                    <Ellipsis />
                  </Button>
                }
              />
              <DropdownMenuContent>
                <DropdownMenuGroup>
                  {actionItems(a).map((item) => (
                    <DropdownMenuItem key={item.label} onClick={item.run}>
                      {item.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            {notice[a.id] && <p role="status">{notice[a.id]}</p>}
          </div>
        }
      />
      <ContextMenuContent>
        <ContextMenuGroup>
          {actionItems(a).map((item) => (
            <ContextMenuItem key={item.label} onClick={item.run}>
              {item.label}
            </ContextMenuItem>
          ))}
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  );

  return (
    <div className="flex size-full flex-col">
      <Dialog open={siteLimit} onOpenChange={setSiteLimit}>
        <DialogContent className="pt-10">
          <DialogTitle className="sr-only">
            {t("phase5.installApp")}
          </DialogTitle>
          <FreeLimitCard limit="sites" src="paid_feature" />
        </DialogContent>
      </Dialog>
      <header className="content-col-wide shrink-0 py-4">
        <PageToolbar>
          <div className="flex min-w-0 flex-wrap items-baseline gap-2">
            <h1 className="page-title">{t("shell.rail.artifacts")}</h1>
            <span className="text-muted-foreground text-xs whitespace-nowrap">
              {t("phase5.items", { count: filtered.length })}
            </span>
          </div>
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
            <Segments
              label={t("phase5.artifactView")}
              value={list ? "list" : "grid"}
              values={[
                { value: "grid", label: t("phase5.grid") },
                { value: "list", label: t("phase5.list") },
              ]}
              onChange={(view) => set({ view: view as "grid" | "list" })}
            />
            <SaveAllButton
              paths={filtered
                .filter((a) => a.kind !== "link")
                .map((a) => a.location)}
              size="sm"
            />
            <NativeSelect
              aria-label={t("phase5.sort")}
              value={search.sort ?? "newest"}
              onChange={(e) =>
                set({ sort: e.target.value as "newest" | "oldest" | "name" })
              }
            >
              {["newest", "oldest", "name"].map((x) => (
                <NativeSelectOption key={x} value={x}>
                  {t(`phase5.sorts.${x}`)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
        </PageToolbar>
      </header>
      <div className="flex min-h-0 flex-1">
        {filtered.length === 0 ? (
          <EmptyState
            icon="artifacts"
            illustration={rows.length ? undefined : <ArtifactsIllustration />}
            title={t(
              rows.length
                ? "phase5.nothingMatches"
                : "artifacts.page.emptyTitle"
            )}
            description={t("artifacts.page.emptyDescription")}
            action={
              rows.length ? (
                <Button
                  onClick={() =>
                    set({ q: undefined, type: undefined, from: undefined })
                  }
                >
                  {t("phase5.clearSearch")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div
            ref={viewport}
            className={
              search.item
                ? "hidden w-[420px] shrink-0 overflow-auto p-3 lg:block"
                : "min-w-0 flex-1 overflow-auto py-5"
            }
          >
            <div
              ref={column}
              className={search.item ? undefined : "content-col-wide"}
            >
              {hasApps && (
                <div ref={section} className="mb-5">
                  <h2 className="text-muted-foreground mb-2 px-1 text-xs font-medium">
                    {t("phase5.yourApps")}
                  </h2>
                  {[recentApps, olderApps].map((group, older) =>
                    group.length === 0 ? null : (
                      <details
                        key={older}
                        open={!older}
                        className={older ? "mt-3" : undefined}
                      >
                        <summary
                          className={
                            older
                              ? "text-muted-foreground mb-2 cursor-pointer px-1 text-xs"
                              : "hidden"
                          }
                        >
                          {t("phase5.olderApps", { count: group.length })}
                        </summary>
                        <div
                          role="list"
                          className={
                            list
                              ? "ui-list ui-list-fixed flex flex-col gap-0.5"
                              : "grid gap-2.5"
                          }
                          style={
                            list
                              ? ({
                                  "--list-row-height": "72px",
                                } as React.CSSProperties)
                              : {
                                  gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
                                }
                          }
                        >
                          {group.map(({ row, app }) => (
                            <div key={row.id} className="relative">
                              {renderCard(row)}
                              {app.installed && (
                                <span className="bg-background/90 text-muted-foreground pointer-events-none absolute top-1.5 left-1.5 rounded-full border px-1.5 text-[10px]">
                                  {t("phase5.appInstalled")}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      </details>
                    )
                  )}
                </div>
              )}
              <div style={{ height: window.before }} />
              <div
                role="list"
                className={
                  list
                    ? "ui-list ui-list-fixed flex flex-col gap-0.5"
                    : "grid gap-2.5"
                }
                style={
                  list
                    ? ({ "--list-row-height": "72px" } as React.CSSProperties)
                    : {
                        gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
                      }
                }
              >
                {entries.slice(window.start, window.end).map((entry) => {
                  if ("day" in entry)
                    return (
                      <div
                        key={entry.day}
                        role="listitem"
                        className="text-muted-foreground flex h-[72px] items-center px-3 text-xs font-medium"
                      >
                        {new Date(entry.date).toLocaleDateString(
                          i18n.language,
                          {
                            dateStyle: "full",
                          }
                        )}
                      </div>
                    );
                  return renderCard(entry.artifact);
                })}
              </div>
              <div
                style={{
                  height: window.after,
                }}
              />
            </div>
          </div>
        )}
        {search.item && (
          <section
            aria-label={t("phase5.artifactPreview")}
            className="bg-card m-2 flex min-w-0 flex-1 flex-col rounded-xl"
          >
            <header className="flex items-center justify-between p-3">
              <h2 className="truncate font-medium">
                {selected?.title ?? t("phase5.artifactGone")}
              </h2>
              <Button
                aria-label={t("phase5.closePreview")}
                size="sm"
                variant="ghost"
                onClick={() => set({ item: undefined })}
              >
                {t("phase5.close")}
              </Button>
            </header>
            {selected && (
              <>
                {actions(selected)}
                {notice[selected.id] && (
                  <p role="status">{notice[selected.id]}</p>
                )}
                <div className="flex min-h-0 flex-1 flex-col overflow-auto p-3">
                  {selected.kind === "link" ? (
                    <code>{selected.location}</code>
                  ) : (
                    <FilePreview
                      onOpenExternally={
                        IS_ELECTRON ? () => void open(selected) : undefined
                      }
                      showActions={false}
                      path={selected.location}
                      hostRoot={dirname(selected.location)}
                      read={{
                        localUrl: IS_ELECTRON
                          ? async (filePath) => {
                              // Under the chat that made it: main picks the root.
                              const state =
                                await transport.client.browser.runtime.materializeFile(
                                  {
                                    filePath,
                                    conversationKey: sessionConversationKey(
                                      selected.workspaceId,
                                      selected.sessionId
                                    ),
                                    resourceId: `artifact-preview:${selected.id}`,
                                  }
                                );
                              await transport.client.browser.runtime.close(
                                state.lease
                              );
                              return state.url;
                            }
                          : undefined,
                        text: (filePath, hostRoot) =>
                          transport.client.files.readText({
                            filePath,
                            hostRoot,
                            maxBytes: 1048576,
                          }),
                        image: async (filePath, hostRoot) =>
                          (
                            await transport.client.files.readImageAsDataUrl({
                              filePath,
                              hostRoot,
                            })
                          ).dataUrl,
                        pptx: (filePath, hostRoot) =>
                          transport.client.files.readPptx({
                            filePath,
                            hostRoot,
                          }),
                      }}
                    />
                  )}
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
};

export { artifactGalleryRows } from "./gallery";

/** Native driver seeds gallery files inside its isolated application home. */
export const ArtifactsStressGallery = () => {
  const system = useSystem();
  return (
    <ArtifactsPage
      fixtureRows={artifactStressRows.map((row) => ({
        ...row,
        location: `${system.paths.botHome}${row.location}`,
      }))}
    />
  );
};
