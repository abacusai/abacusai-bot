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
import { useSaveFiles } from "#renderer/components/file-preview/save-files";
import { NavList } from "#renderer/components/nav-list";
import { useCollections } from "#renderer/data/db";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { IS_ELECTRON } from "#renderer/lib/platform";
import { showInfo, showError } from "#renderer/lib/toast";
import { useAppContext, useSystem } from "#renderer/lib/use-app-context";
import { Button } from "#renderer/ui/button";
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
} from "#renderer/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
} from "#renderer/ui/dropdown-menu";
import { Input } from "#renderer/ui/input";

import {
  sourceFor,
  dirname,
  openArtifact,
  artifactTarget,
  listedArtifacts,
  mergeFormats,
  formatForArtifact,
  viewArtifacts,
  shownChips,
  artifactSections,
  cardTime,
  chatsWithArtifacts,
  DAY,
  LOOPBACK,
  type ArtifactShow,
} from "./data";
import { artifactStressRows } from "./gallery";
import { ArtifactBadge, ArtifactThumbnail, ArtifactTitle } from "./thumbnail";
import {
  useArtifactWindow,
  type ArtifactWindowRow,
} from "./use-artifact-window";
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
  show?: ArtifactShow;
  /** `session:<id>`: what one chat made. */
  from?: string;
  item?: string;
};

/** Everything, then the chats that made something (newest first). */
export const ArtifactsSidebar = () => {
  const { t } = useTranslation();
  const { rows, sources } = useArtifacts();
  const search = useSearch({ strict: false }) as Search;
  // A kept app's own row is left out where a chat's row of the same page
  // stands for it, as the page does: one card, one count.
  const chatPages = new Set(
    rows
      .filter((row) => !row.id.startsWith(KEPT_ROW))
      .map((row) => row.location)
  );
  const made = viewArtifacts(
    mergeFormats(
      listedArtifacts(
        rows.filter(
          (row) => !row.id.startsWith(KEPT_ROW) || !chatPages.has(row.location)
        )
      )
    ).rows,
    sources,
    {}
  );
  const chats = chatsWithArtifacts(made, sources);
  return (
    <NavList.Root label={t("artifacts.sidebar.label")}>
      <NavList.Header title={t("artifacts.sidebar.label")} />
      <NavList.Item
        to="/artifacts"
        search={{ ...search, from: undefined }}
        transition="none"
        title={t("artifacts.gallery.everything")}
        meta={made.length}
        active={search.from == null}
      />
      {chats.length > 0 && (
        <NavList.Group label={t("artifacts.gallery.byChat")}>
          {chats.map((chat) => {
            const from = `session:${chat.sessionId}`;
            return (
              <NavList.Item
                key={chat.sessionId}
                to="/artifacts"
                search={{ ...search, from }}
                transition="none"
                title={chat.label}
                meta={chat.count}
                active={search.from === from}
              />
            );
          })}
        </NavList.Group>
      )}
    </NavList.Root>
  );
};

/** Grid spacing; a card is its picture (16:10) and two lines under it. */
const GAP = 16;
/** The two text lines under a card's picture, in px. */
const CARD_TEXT = 52;
/** A date section's heading row, in px. */
const HEADING = 44;
/** Below this width (a phone), cards and app tiles get narrower minimums so two fit a row. */
const NARROW = 440;
const CARD_MIN = { narrow: 140, wide: 200 };
const APP_TILE_MIN = { narrow: 150, wide: 210 };
/** An app never opened and untouched this many days folds into "Older". */
const OLDER_APP_DAYS = 30;

type MenuItem = { label: string; run: () => void };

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
  const { rows, twins } = mergeFormats(
    listedArtifacts(
      allRows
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
        })
    )
  );
  const filtered = viewArtifacts(rows, sources, search);
  // A chip shows only when, with the chat and words chosen, it has something.
  const chips = shownChips(
    rows.filter(
      (row) =>
        viewArtifacts([row], sources, { ...search, show: undefined }).length >
          0 ||
        viewArtifacts([row], sources, { ...search, show: "links" }).length > 0
    )
  );
  const selected = rows.find((a) => a.id === search.item);
  const viewport = useRef<HTMLDivElement>(null);
  // The grid lives in the wide content column (tokens.css), so columns
  // come from the column's width, not the viewport's.
  const column = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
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
        : LOOPBACK.test(a.location))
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
  // Phone widths fit two narrower cards instead of one stretched card.
  const minCard = width < NARROW ? CARD_MIN.narrow : CARD_MIN.wide;
  const columns = Math.max(1, Math.floor((width + GAP) / (minCard + GAP)));
  const cardWidth = (width - GAP * (columns - 1)) / columns;
  const cardHeight = Math.round((cardWidth * 10) / 16 + CARD_TEXT + GAP);
  // Kept tools and games first, as "Your apps" (by last opened, else last
  // changed); never opened in their own window and untouched for 30 days:
  // "Older", folded. Only on the plain page: a search or filter lists all.
  const [now] = useState(() => new Date());
  const pageOpenedAt = now.getTime();
  const keptById = new Map(kept.map((k) => [k.id, k]));
  const appOf = (row: ArtifactRow): KeptApp | undefined =>
    keptById.get(
      row.id.startsWith(KEPT_ROW)
        ? row.id.slice(KEPT_ROW.length)
        : (apps.get(rowKey(row))?.id ?? "")
    );
  const grouped = !search.q && !search.show && !search.from && !search.item;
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
    pageOpenedAt - (Date.parse(app.updatedAt) || 0) > OLDER_APP_DAYS * DAY;
  const recentApps = yourApps.filter((x) => !isOlder(x.app));
  const olderApps = yourApps.filter((x) => isOlder(x.app));
  const listed = grouped
    ? filtered.filter((row) => !appRows.has(appOf(row)?.id ?? ""))
    : filtered;
  const hasApps = yourApps.length > 0;
  const section = useRef<HTMLDivElement>(null);
  const anyShown = filtered.length > 0;
  const [sectionHeight, setSectionHeight] = useState(0);
  useEffect(() => {
    const el = section.current;
    if (!el) return setSectionHeight(0);
    const observer = new ResizeObserver(() =>
      setSectionHeight(el.offsetHeight)
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [anyShown]);
  // Date sections, then rows of cards: the window mounts only what is near.
  const sections = artifactSections(listed, now);
  type GridRow =
    | { kind: "heading"; key: string; bucket: string }
    | { kind: "cards"; key: string; cards: ArtifactRow[] };
  const gridRows: GridRow[] = sections.flatMap((s) => [
    { kind: "heading" as const, key: `h:${s.bucket}`, bucket: s.bucket },
    ...Array.from({ length: Math.ceil(s.rows.length / columns) }, (_, i) => {
      const cards = s.rows.slice(i * columns, (i + 1) * columns);
      return {
        kind: "cards" as const,
        key: `r:${cards[0]!.id}`,
        cards,
      };
    }),
  ]);
  const windowRows: ArtifactWindowRow[] = gridRows.map((row) => ({
    key: row.key,
    height: row.kind === "heading" ? HEADING : cardHeight,
  }));
  const window = useArtifactWindow(
    windowRows,
    viewport,
    search.item
      ? gridRows.findIndex(
          (row) =>
            row.kind === "cards" && row.cards.some((c) => c.id === search.item)
        )
      : -1,
    sectionHeight
  );
  const hasViewport = filtered.length > 0;
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect) setWidth(column.current?.clientWidth || rect.width);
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
  const failed = (error: unknown) =>
    // The host's reason (too big, ...) is written for the user.
    showError((error instanceof Error && error.message) || t("phase5.failed"));
  /** Install, uninstall, share and delete, for a page that is or can be an app. */
  const appActions = (a: ArtifactRow): MenuItem[] => {
    const own = a.id.startsWith(KEPT_ROW)
      ? kept.find((k) => k.id === a.id.slice(KEPT_ROW.length))
      : undefined;
    const app =
      own != null
        ? { id: own.id, installed: own.installed }
        : apps.get(rowKey(a));
    const share =
      app != null || installable.has(rowKey(a))
        ? [
            {
              label: t("artifacts.gallery.share"),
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
        ...share,
      ];
    return [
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
            label: t("phase5.installApp"),
            run: () =>
              void artifactApps
                .installKept({ id: app.id })
                .then(() => {
                  refreshInstalled();
                  showInfo(t("phase5.installedApp"));
                })
                .catch(failed),
          },
      ...share,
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
  /** Opening the thing itself: a kept app in its window, a file, a link. */
  const openItem = (a: ArtifactRow): MenuItem => {
    const app = appOf(a);
    return {
      label: t("artifacts.gallery.open"),
      run: () =>
        app != null && !a.id.startsWith(KEPT_ROW)
          ? void artifactApps
              .open({ id: app.id })
              .catch(() => showError(t("phase5.failed")))
          : void open(a),
    };
  };
  /** The ⋯ menu: its chat, the app's actions, a copy, its folder. */
  const menuItems = (a: ArtifactRow): MenuItem[] => {
    const target = artifactTarget(sources.get(a.id)!, a.sessionId);
    return [
      ...(target
        ? [
            {
              label: t("artifacts.gallery.goChat"),
              // Built from the artifact's data at runtime.
              run: () => void navigate(target as never),
            },
          ]
        : []),
      // Its other formats (the Word file of a PDF report).
      ...(twins.get(a.id) ?? []).map((twin) => ({
        label: t("artifacts.gallery.openAs", {
          format: t(`phase5.formats.${formatForArtifact(twin)}`),
        }),
        run: () => void open(twin),
      })),
      ...appActions(a),
      ...(!IS_ELECTRON || a.kind === "link"
        ? []
        : [
            {
              label: t("artifacts.gallery.save"),
              run: () => saver.save([a.location]),
            },
            {
              label: t("artifacts.gallery.showInFolder"),
              run: () =>
                void transport.client.system
                  .showItemInFolder({ path: a.location })
                  .catch(() => showError(t("phase5.failed"))),
            },
          ]),
    ];
  };
  const menu = (a: ArtifactRow, className: string) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="secondary"
            className={className}
            aria-label={t("artifacts.gallery.more", { title: a.title })}
          >
            <Ellipsis />
          </Button>
        }
      />
      <DropdownMenuContent>
        <DropdownMenuGroup>
          {menuItems(a).map((item) => (
            <DropdownMenuItem key={item.label} onClick={item.run}>
              {item.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  const withContextMenu = (a: ArtifactRow, element: React.ReactElement) => (
    <ContextMenu key={a.id}>
      <ContextMenuTrigger render={element} />
      <ContextMenuContent>
        <ContextMenuGroup>
          {[openItem(a), ...menuItems(a)].map((item) => (
            <ContextMenuItem key={item.label} onClick={item.run}>
              {item.label}
            </ContextMenuItem>
          ))}
        </ContextMenuGroup>
      </ContextMenuContent>
    </ContextMenu>
  );
  const chatOf = (a: ArtifactRow) => sources.get(a.id)?.label ?? "";
  const renderCard = (a: ArtifactRow) =>
    withContextMenu(
      a,
      <div
        role="listitem"
        data-artifact-card
        data-selected={search.item === a.id || undefined}
        className="group relative min-w-0"
      >
        <button
          className="flex w-full min-w-0 flex-col text-left outline-none"
          aria-current={search.item === a.id ? "true" : undefined}
          onClick={() => set({ item: a.id })}
          onDoubleClick={() => openItem(a).run()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              openItem(a).run();
            }
            if (e.key === "Escape") set({ item: undefined });
          }}
        >
          <span className="bg-card group-data-[selected]:ring-ring relative block overflow-hidden rounded-xl border group-focus-within:ring-2 group-data-[selected]:ring-2">
            <ArtifactThumbnail artifact={a} twins={twins.get(a.id)} />
            <span className="absolute bottom-2 left-2">
              <ArtifactBadge artifact={a} twins={twins.get(a.id)} />
            </span>
          </span>
          <span className="mt-2 block truncate text-[13px] font-medium">
            <ArtifactTitle artifact={a} />
          </span>
          <span className="text-muted-foreground block truncate text-xs">
            {[chatOf(a), cardTime(a.updatedAt, now, i18n.language)]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </button>
        <span className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
          <Button
            size="sm"
            variant="secondary"
            onClick={() => openItem(a).run()}
          >
            {t("artifacts.gallery.open")}
          </Button>
          {menu(a, "")}
        </span>
        {notice[a.id] && (
          <p role="status" className="text-muted-foreground text-xs">
            {notice[a.id]}
          </p>
        )}
      </div>
    );
  const relative = new Intl.RelativeTimeFormat(i18n.language, {
    numeric: "auto",
  });
  const appStatus = (app: KeptApp): string =>
    app.installed
      ? t("phase5.appInstalled")
      : app.openedAt != null
        ? t("artifacts.gallery.opened", {
            when: relative.format(
              -Math.max(
                0,
                Math.round(
                  (pageOpenedAt - (Date.parse(app.openedAt) || pageOpenedAt)) /
                    DAY
                )
              ),
              "day"
            ),
          })
        : "";
  const renderAppTile = ({ row, app }: { row: ArtifactRow; app: KeptApp }) =>
    withContextMenu(
      row,
      <div role="listitem" data-artifact-app className="relative min-w-0">
        <button
          className="bg-card hover:bg-accent flex w-full min-w-0 items-center gap-3 rounded-xl border p-2.5 text-left"
          onClick={() => openItem(row).run()}
        >
          <ArtifactThumbnail
            artifact={row}
            className="size-11 shrink-0 rounded-lg"
          />
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium">
              <ArtifactTitle artifact={row} />
            </span>
            {appStatus(app) && (
              <span className="text-muted-foreground block truncate text-xs">
                {appStatus(app)}
              </span>
            )}
          </span>
        </button>
      </div>
    );
  const sectionLabel = (bucket: string): string => {
    if (["today", "yesterday", "thisWeek", "lastWeek"].includes(bucket))
      return t(`artifacts.gallery.sections.${bucket}`);
    const [year, month] = bucket.split("-").map(Number);
    return new Date(year!, month! - 1, 1).toLocaleDateString(i18n.language, {
      month: "long",
      year: "numeric",
    });
  };
  const selectedApps = selected ? appActions(selected) : [];
  const selectedTarget = selected
    ? artifactTarget(sources.get(selected.id)!, selected.sessionId)
    : null;

  return (
    <div className="flex size-full flex-col">
      <header className="content-col-wide shrink-0 pt-4 pb-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="page-title">{t("shell.rail.artifacts")}</h1>
          <Input
            type="search"
            className="w-full max-w-72"
            aria-label={t("artifacts.gallery.search")}
            placeholder={t("artifacts.gallery.search")}
            value={search.q ?? ""}
            onChange={(e) => set({ q: e.target.value || undefined })}
            onKeyDown={(e) => {
              if (e.key === "Escape") set({ q: undefined });
            }}
          />
        </div>
        {chips.length > 0 && (
          <div
            role="toolbar"
            aria-label={t("artifacts.sidebar.type")}
            className="mt-3 flex flex-wrap gap-2"
          >
            {([undefined, ...chips] as const).map((show) => (
              <Button
                key={show ?? "all"}
                size="sm"
                variant={search.show === show ? "default" : "outline"}
                className="rounded-full"
                aria-pressed={search.show === show}
                onClick={() => set({ show })}
              >
                {t(`artifacts.gallery.chips.${show ?? "all"}`)}
              </Button>
            ))}
          </div>
        )}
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
                    set({ q: undefined, show: undefined, from: undefined })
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
                : "min-w-0 flex-1 overflow-auto py-3"
            }
          >
            <div
              ref={column}
              className={search.item ? undefined : "content-col-wide"}
            >
              <div ref={section}>
                {search.q && (
                  <p className="text-muted-foreground pb-3 text-xs">
                    {t("artifacts.gallery.found", {
                      count: filtered.length,
                      q: search.q,
                    })}
                  </p>
                )}
                {hasApps && (
                  <div className="pb-6">
                    <h2 className="mb-2 text-sm font-semibold">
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
                                ? "text-muted-foreground mb-2 cursor-pointer text-xs"
                                : "hidden"
                            }
                          >
                            {t("phase5.olderApps", { count: group.length })}
                          </summary>
                          <div
                            role="list"
                            className="grid gap-2.5"
                            style={{
                              gridTemplateColumns: `repeat(auto-fill,minmax(${width < NARROW ? APP_TILE_MIN.narrow : APP_TILE_MIN.wide}px,1fr))`,
                            }}
                          >
                            {group.map(renderAppTile)}
                          </div>
                        </details>
                      )
                    )}
                  </div>
                )}
              </div>
              <div style={{ height: window.before }} />
              <div role="list" className="flex flex-col">
                {gridRows.slice(window.start, window.end).map((row) =>
                  row.kind === "heading" ? (
                    <h2
                      key={row.key}
                      className="flex items-end pb-2 text-sm font-semibold"
                      style={{ height: HEADING }}
                    >
                      {sectionLabel(row.bucket)}
                    </h2>
                  ) : (
                    <div
                      key={row.key}
                      className="grid"
                      style={{
                        gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
                        columnGap: GAP,
                        height: cardHeight,
                      }}
                    >
                      {row.cards.map(renderCard)}
                    </div>
                  )
                )}
              </div>
              <div style={{ height: window.after }} />
            </div>
          </div>
        )}
        {search.item && (
          <section
            aria-label={t("phase5.artifactPreview")}
            className="bg-card m-2 flex min-w-0 flex-1 flex-col rounded-xl"
          >
            <header className="flex items-center justify-between gap-2 p-3">
              <h2 className="truncate font-medium">
                {selected ? (
                  <ArtifactTitle artifact={selected} />
                ) : (
                  t("phase5.artifactGone")
                )}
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
                <div className="flex flex-wrap items-center gap-2 border-b px-3 pb-3">
                  <Button size="sm" onClick={() => openItem(selected).run()}>
                    {t("artifacts.gallery.open")}
                  </Button>
                  {selectedTarget && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void navigate(selectedTarget as never)}
                    >
                      {t("artifacts.gallery.goChat")}
                    </Button>
                  )}
                  {selectedApps[0] && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={selectedApps[0].run}
                    >
                      {selectedApps[0].label}
                    </Button>
                  )}
                  {menu(selected, "")}
                </div>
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
