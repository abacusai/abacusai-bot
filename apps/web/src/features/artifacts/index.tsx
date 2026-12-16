import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { sessionConversationKey } from "@abacus-ai/contract/conversation-scope";
import { isShareableFile } from "@abacus-ai/contract/share";
import { useSearch } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { EmptyState } from "#renderer/components/empty-state";
import { ArtifactsIllustration } from "#renderer/components/empty-state/illustrations";
import { FilePreview } from "#renderer/components/file-preview";
import { useSaveFiles } from "#renderer/components/file-preview/save-files";
import { NavList } from "#renderer/components/nav-list";
import { useCanShare } from "#renderer/components/share/share-row-button";
import { requestShare } from "#renderer/components/share/share-store";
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
  dirname,
  openArtifact,
  artifactTarget,
  formatForArtifact,
  viewArtifacts,
  nameOf,
  artifactSections,
  cardTime,
  chatsWithArtifacts,
  DAY,
  ARTIFACT_TYPES,
  artifactType,
  type ListedRow,
} from "./data";
import { artifactStressRows } from "./gallery";
import { rowKey, useListedArtifacts, type KeptApp } from "./listed";
import { ArtifactBadge, ArtifactThumbnail } from "./thumbnail";
import {
  useArtifactWindow,
  type ArtifactWindowRow,
} from "./use-artifact-window";
type Search = {
  q?: string;
  /** A chat's id: what that chat made. */
  from?: string;
  /** One type of thing (ARTIFACT_TYPES). */
  type?: string;
  item?: string;
};

/**
 * Everything, then the types there are and the chats that made something
 * (newest first), each with its count. A type and a chat combine: each
 * group counts within the other's choice.
 */
export const ArtifactsSidebar = () => {
  const { t } = useTranslation();
  const { rows, sources, typeOfRow } = useListedArtifacts();
  const search = useSearch({ strict: false }) as Search;
  const type = artifactType(search.type);
  const made = viewArtifacts(rows, sources, {});
  const ofChat = viewArtifacts(rows, sources, { from: search.from });
  const chats = chatsWithArtifacts(
    viewArtifacts(rows, sources, { type }, typeOfRow),
    sources
  );
  const types = ARTIFACT_TYPES.map((kind) => ({
    kind,
    count: ofChat.filter((a) => typeOfRow(a) === kind).length,
  })).filter(({ kind, count }) => count > 0 || kind === type);
  return (
    <NavList.Root label={t("artifacts.sidebar.label")}>
      <NavList.Header title={t("artifacts.sidebar.label")} />
      <NavList.Item
        to="/artifacts"
        search={{ ...search, from: undefined, type: undefined }}
        transition="none"
        title={t("artifacts.gallery.everything")}
        meta={made.length}
        active={search.from == null && type == null}
      />
      {types.length > 0 && (
        <NavList.Group label={t("artifacts.gallery.byType")}>
          {types.map(({ kind, count }) => (
            <NavList.Item
              key={kind}
              to="/artifacts"
              // The chosen type again: every type.
              search={{ ...search, type: kind === type ? undefined : kind }}
              transition="none"
              title={t(`artifacts.gallery.types.${kind}`)}
              meta={count}
              active={kind === type}
            />
          ))}
        </NavList.Group>
      )}
      {chats.length > 0 && (
        <NavList.Group label={t("artifacts.gallery.byChat")}>
          {chats.map((chat) => (
            <NavList.Item
              key={chat.sessionId}
              to="/artifacts"
              search={{ ...search, from: chat.sessionId }}
              transition="none"
              title={chat.label}
              meta={chat.count}
              active={search.from === chat.sessionId}
            />
          ))}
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

/** Rows in order, cut where their date section changes. */
const bySection = <T extends { bucket: string }>(
  rows: readonly T[]
): Array<[string, T[]]> => {
  const parts: Array<[string, T[]]> = [];
  for (const row of rows) {
    const last = parts.at(-1);
    if (last?.[0] === row.bucket) last[1].push(row);
    else parts.push([row.bucket, [row]]);
  }
  return parts;
};

type MenuItem = { label: string; run: () => void };

export const ArtifactsPage = ({
  fixtureRows,
}: { fixtureRows?: readonly ArtifactRow[] } = {}) => {
  const { t, i18n } = useTranslation();
  const { transport } = useAppContext();
  const {
    rows,
    twins,
    kept,
    apps,
    installable,
    appOf,
    typeOfRow,
    refresh,
    sources,
  } = useListedArtifacts(fixtureRows);
  const search = useSearch({ strict: false }) as Search;
  const type = artifactType(search.type);
  const navigate = useAppNavigate();
  const filtered = viewArtifacts(rows, sources, { ...search, type }, typeOfRow);
  const selected = rows.find((a) => a.id === search.item);
  const viewport = useRef<HTMLDivElement>(null);
  // The grid lives in the wide content column (tokens.css), so columns
  // come from the column's width, not the viewport's.
  const column = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [notice, setNotice] = useState<Record<string, string>>({});
  const saver = useSaveFiles();
  const canShare = useCanShare();
  // Phone widths fit two narrower cards instead of one stretched card.
  const minCard = width < NARROW ? CARD_MIN.narrow : CARD_MIN.wide;
  const columns = Math.max(1, Math.floor((width + GAP) / (minCard + GAP)));
  const cardWidth = (width - GAP * (columns - 1)) / columns;
  const cardHeight = Math.round((cardWidth * 10) / 16 + CARD_TEXT + GAP);
  // Kept tools and games first, as "Your apps" (by last opened, else last
  // changed). Only on the plain page (a card may be selected): a search or
  // filter lists all.
  const [now] = useState(() => new Date());
  const grouped = !search.q && !search.from && type == null;
  const appRows = new Map<string, ListedRow>();
  if (grouped)
    for (const row of filtered) {
      const app = appOf(row);
      if (app?.kind === "app" && !appRows.has(app.id)) appRows.set(app.id, row);
    }
  const lastUsed = (app: KeptApp) =>
    Date.parse(app.openedAt ?? app.updatedAt) || 0;
  const yourApps = [...appRows.values()]
    .map((row) => ({ row, app: appOf(row)! }))
    .toSorted((x, y) => lastUsed(y.app) - lastUsed(x.app));
  const listed = grouped
    ? filtered.filter((row) => !appRows.has(appOf(row)?.id ?? ""))
    : filtered;
  const hasApps = yourApps.length > 0;
  const section = useRef<HTMLDivElement>(null);
  const hasViewport = filtered.length > 0;
  const [sectionHeight, setSectionHeight] = useState(0);
  useEffect(() => {
    const el = section.current;
    if (!el) return setSectionHeight(0);
    const observer = new ResizeObserver(() =>
      setSectionHeight(el.offsetHeight)
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasViewport]);
  // Date sections, then rows of cards: the window mounts only what is near.
  const sections = artifactSections(listed, now, i18n.language);
  type GridRow =
    | { kind: "heading"; key: string; bucket: string }
    | { kind: "cards"; key: string; bucket: string; cards: ListedRow[] };
  const gridRows: GridRow[] = sections.flatMap((s) => [
    { kind: "heading" as const, key: `h:${s.bucket}`, bucket: s.bucket },
    ...Array.from({ length: Math.ceil(s.rows.length / columns) }, (_, i) => {
      const cards = s.rows.slice(i * columns, (i + 1) * columns);
      return {
        kind: "cards" as const,
        key: `r:${cards[0]!.id}`,
        bucket: s.bucket,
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
  const open = async (a: ListedRow) => {
    // A kept app's own row opens the app, its chat's files or not.
    if (a.keptId != null) {
      void transport.client.system.artifactApps
        .open({ id: a.keptId })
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
  const appActions = (a: ListedRow): MenuItem[] => {
    const own =
      a.keptId != null ? kept.find((k) => k.id === a.keptId) : undefined;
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
                  .sendCopy(
                    a.keptId != null ? { id: a.keptId } : { target: a.location }
                  )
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
                      refresh();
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
                .then(refresh)
                .catch(() => showError(t("phase5.failed"))),
          }
        : {
            label: t("phase5.installApp"),
            run: () =>
              void artifactApps
                .installKept({ id: app.id })
                .then(() => {
                  refresh();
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
            .then(refresh)
            .catch(() => showError(t("phase5.failed"))),
      },
    ];
  };
  /** Opening the thing itself: a kept app in its window, a file, a link. */
  const openItem = (a: ListedRow): MenuItem => {
    const app = appOf(a);
    return {
      label: t("artifacts.gallery.open"),
      run: () =>
        app != null && a.keptId == null
          ? void artifactApps
              .open({ id: app.id })
              .catch(() => showError(t("phase5.failed")))
          : void open(a),
    };
  };
  /** The ⋯ menu: its chat, the app's actions, a copy, its folder. */
  const menuItems = (a: ListedRow): MenuItem[] => {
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
      // A public link to the file (the share dialog), or a link's address.
      // A kept app's own card is its kept copy: no file of the user's to
      // publish, save or show.
      ...(canShare &&
      a.kind !== "link" &&
      a.keptId == null &&
      isShareableFile(a.location)
        ? [
            {
              label: t("share.action"),
              run: () => requestShare(a.location, "artifacts"),
            },
          ]
        : []),
      ...(a.kind === "link"
        ? [
            {
              label: t("phase5.copy"),
              run: () =>
                void navigator.clipboard
                  .writeText(a.location)
                  .then(() => showInfo(t("phase5.copied")))
                  .catch(() => showError(t("phase5.failed"))),
            },
          ]
        : []),
      ...(!IS_ELECTRON || a.kind === "link" || a.keptId != null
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
  const menu = (a: ListedRow, className: string) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="secondary"
            className={className}
            aria-label={t("artifacts.gallery.more", { title: nameOf(a) })}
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
  const withContextMenu = (a: ListedRow, element: React.ReactElement) => (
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
  const chatOf = (a: ListedRow) => sources.get(a.id)?.label ?? "";
  const renderCard = (a: ListedRow) =>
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
              <ArtifactBadge
                artifact={a}
                twins={twins.get(a.id)}
                app={appOf(a)?.kind === "app"}
              />
            </span>
          </span>
          <span className="mt-2 block truncate text-[13px] font-medium">
            {nameOf(a)}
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
                  (now.getTime() -
                    (Date.parse(app.openedAt) || now.getTime())) /
                    DAY
                )
              ),
              "day"
            ),
          })
        : "";
  const renderAppTile = ({ row, app }: { row: ListedRow; app: KeptApp }) =>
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
              {nameOf(row)}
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
                    set({ q: undefined, from: undefined, type: undefined })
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
                    <div
                      role="list"
                      className="grid gap-2.5"
                      style={{
                        gridTemplateColumns: `repeat(auto-fill,minmax(${width < NARROW ? APP_TILE_MIN.narrow : APP_TILE_MIN.wide}px,1fr))`,
                      }}
                    >
                      {yourApps.map(renderAppTile)}
                    </div>
                  </div>
                )}
              </div>
              <div style={{ height: window.before }} />
              {/* Per date section: its heading, then its cards as one list. */}
              {bySection(gridRows.slice(window.start, window.end)).map(
                ([bucket, part]) => (
                  <Fragment key={bucket}>
                    {part.map((row) =>
                      row.kind === "heading" ? (
                        <h2
                          key={row.key}
                          className="flex items-end pb-2 text-sm font-semibold"
                          style={{ height: HEADING }}
                        >
                          {sectionLabel(row.bucket)}
                        </h2>
                      ) : null
                    )}
                    <div role="list" className="flex flex-col">
                      {part.map((row) =>
                        row.kind === "cards" ? (
                          <div
                            key={row.key}
                            role="none"
                            className="grid"
                            style={{
                              gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
                              columnGap: GAP,
                              height: cardHeight,
                            }}
                          >
                            {row.cards.map(renderCard)}
                          </div>
                        ) : null
                      )}
                    </div>
                  </Fragment>
                )
              )}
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
                {selected ? nameOf(selected) : t("phase5.artifactGone")}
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
