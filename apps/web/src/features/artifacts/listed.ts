/**
 * What the Artifacts page and its sidebar list, from one pipeline so their
 * counts agree: the chats' rows, the kept apps whose chat row is gone, each
 * row's one name, one card per thing. One list of kept apps, one batched
 * status call and one batched title call, shared through the query cache.
 */
import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { useLiveQuery } from "@tanstack/react-db";
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";

import { INSTALLED_APPS_CHANGED } from "#renderer/components/file-preview/install-app-button";
import { useCollections } from "#renderer/data/db";
import { IS_ELECTRON } from "#renderer/lib/platform";
import { useAppContext } from "#renderer/lib/use-app-context";

import {
  dirname,
  LOOPBACK,
  mergeFormats,
  sourceFor,
  type ListedRow,
} from "./data";

/** A row's page, by chat: two chats' rows of one path can differ. */
export const rowKey = (a: ArtifactRow): string =>
  `${a.sessionId}\t${a.location}`;

export type KeptApp = {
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

const isPage = (a: ArtifactRow): boolean =>
  a.kind === "file" ? /\.html?$/i.test(a.location) : LOOPBACK.test(a.location);

/**
 * Each row's name: the first of what its page calls itself and its app's
 * title that is its own, else the label it was handed over with. A title the
 * pages of more than one chat share ("Vite + React", "Presentation
 * Template") is the template's, not the thing's, and is passed over.
 */
export const withNames = <T extends ArtifactRow>(
  rows: readonly T[],
  titlesOf: (row: T) => Array<string | null | undefined>
): Array<T & { name: string }> => {
  const chatsBy = new Map<string, Set<string>>();
  for (const row of rows)
    for (const title of new Set(titlesOf(row)))
      if (title)
        chatsBy.set(
          title,
          (chatsBy.get(title) ?? new Set()).add(row.sessionId || row.id)
        );
  return rows.map((row) => ({
    ...row,
    name:
      titlesOf(row).find(
        (title): title is string =>
          !!title && (chatsBy.get(title)?.size ?? 0) <= 1
      ) ?? row.title,
  }));
};

export const useListedArtifacts = (fixtureRows?: readonly ArtifactRow[]) => {
  const c = useCollections();
  const { transport } = useAppContext();
  const queryClient = useQueryClient();
  const appsApi = transport.orpc.system.artifactApps;
  const liveRows = useLiveQuery(c.artifacts).data ?? [];
  const chatRows = fixtureRows ?? liveRows;
  const desktop = IS_ELECTRON && fixtureRows == null;
  // Every kept app is listed, its chat deleted or its page no longer served
  // included: keeping it is the promise (artifact-apps registry).
  const kept: KeptApp[] =
    useQuery({
      ...appsApi.list.queryOptions({ input: {} }),
      enabled: desktop,
    }).data ?? [];
  // Pages the agent made, and which of them are apps: the host decides.
  const pageRows = chatRows.filter(isPage);
  const statuses = useQuery({
    ...appsApi.statuses.queryOptions({
      input: {
        items: pageRows.map((a) => ({
          target: a.location,
          sessionId: a.sessionId || null,
        })),
      },
    }),
    enabled: IS_ELECTRON && pageRows.length > 0,
    placeholderData: keepPreviousData,
  }).data;
  // An install or uninstall here or elsewhere (the app's own window).
  useEffect(() => {
    const changed = () =>
      void queryClient.invalidateQueries({ queryKey: appsApi.key() });
    globalThis.addEventListener(INSTALLED_APPS_CHANGED, changed);
    return () =>
      globalThis.removeEventListener(INSTALLED_APPS_CHANGED, changed);
  }, [queryClient, appsApi]);
  const apps = new Map<string, { id: string; installed: boolean }>();
  const installable = new Set<string>();
  // A result for an older list of pages (kept while the new one comes) is
  // read only when it matches row for row.
  if (statuses?.length === pageRows.length)
    pageRows.forEach((row, i) => {
      const status = statuses[i]!;
      if (status.installable) installable.add(rowKey(row));
      if (status.appId != null)
        apps.set(rowKey(row), {
          id: status.appId,
          installed: status.installed,
        });
    });
  // A kept app's own row stays out while a chat's row stands for it.
  const shownByChat = new Set([...apps.values()].map((app) => app.id));
  const workspaces = useLiveQuery(c.workspaces).data ?? [];
  // A kept app's row belongs to the workspace that holds its page.
  const workspaceOf = (page: string): string =>
    workspaces
      .filter(
        (w) =>
          w.path != null &&
          (page.startsWith(`${w.path}/`) || page.startsWith(`${w.path}\\`))
      )
      .sort((a, b) => (b.path?.length ?? 0) - (a.path?.length ?? 0))[0]?.id ??
    "";
  const keptRows: ListedRow[] = kept
    .filter((app) => !shownByChat.has(app.id))
    .map((app) => ({
      id: `kept:${app.id}`,
      keptId: app.id,
      workspaceId: workspaceOf(app.page),
      sessionId: app.sessionId ?? "",
      kind: "file" as const,
      title: app.title,
      location: app.page,
      toolName: "present_deliverable",
      createdAt: app.installedAt,
      updatedAt: app.updatedAt,
    }));
  const all: ListedRow[] = [...chatRows, ...keptRows];
  // What each page or document calls itself, read by main in one call.
  const files = [
    ...new Set(all.filter((a) => a.kind === "file").map((a) => a.location)),
  ];
  const titles = useQuery({
    ...transport.orpc.files.titles.queryOptions({
      input: {
        files: files.map((filePath) => ({
          filePath,
          hostRoot: dirname(filePath),
        })),
      },
    }),
    enabled: IS_ELECTRON && files.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  }).data;
  const titleOf = new Map<string, string>();
  if (titles?.length === files.length)
    files.forEach((file, i) => {
      if (titles[i]) titleOf.set(file, titles[i]);
    });
  const keptById = new Map(kept.map((app) => [app.id, app]));
  const appOf = (row: ListedRow): KeptApp | undefined =>
    keptById.get(row.keptId ?? apps.get(rowKey(row))?.id ?? "");
  const named = withNames(all, (row) => [
    titleOf.get(row.location),
    appOf(row)?.title,
  ]);
  // Everything the chats handed over is listed, helper scripts and local
  // addresses included: the user may be looking for exactly that.
  const { rows, twins } = mergeFormats(named);
  const sessions = useLiveQuery(c.sessions).data ?? [];
  const bots = useLiveQuery(c.bots).data ?? [];
  const routines = useLiveQuery(c.routines).data ?? [];
  return {
    rows,
    twins,
    kept,
    apps,
    installable,
    appOf,
    /** Ask the host again (after an install, uninstall or delete here). */
    refresh: () =>
      void queryClient.invalidateQueries({ queryKey: appsApi.key() }),
    sources: new Map(
      rows.map((a) => [
        a.id,
        sourceFor(a, sessions, routines, bots, workspaces),
      ])
    ),
  };
};
