/**
 * What the Artifacts page and its sidebar list, from one pipeline so their
 * counts agree: the chats' rows, the kept apps (their own cards only), each
 * row's one name, one card per thing. One list of kept apps and one batched
 * title call, shared through the query cache. Nothing here asks about a file:
 * the ledger leaves out files found deleted.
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
  mergeFormats,
  sourceFor,
  typeOf,
  type ArtifactType,
  type ListedRow,
} from "./data";

/** One spelling of a path for comparing: separators folded, and case where the system ignores it (Windows, macOS). */
const samePath = (file: string): string => {
  const plain = file.replaceAll("\\", "/");
  const host = globalThis.document?.documentElement.dataset.platform;
  return host === "win32" || host === "darwin" ? plain.toLowerCase() : plain;
};

/**
 * A chat's rows beside the kept apps: a row at a path a kept app has or had
 * is left out (that path may hold another page now; the app's own card stands
 * for it), and until the kept apps are known (`kept` null: loading, or not
 * readable) no page file is listed. A later plain hand-over at an old app's
 * exact path is left out too: the price of never showing a replaced page.
 */
export const chatRowsBeside = <T extends ArtifactRow>(
  rows: readonly T[],
  kept: ReadonlyArray<Pick<KeptApp, "page" | "realPage">> | null
): T[] => {
  const visible = rows.filter(
    (row) => row.kind !== "link" || row.previewPage !== null
  );
  if (kept == null)
    return visible.filter((a) =>
      a.kind === "link" ? !a.previewPage : !/\.html?$/i.test(a.location)
    );
  const keptPages = new Set(
    kept
      .flatMap((app) => [app.page, ...(app.realPage ? [app.realPage] : [])])
      .map(samePath)
  );
  return visible.filter((a) => {
    const page = a.kind === "link" ? a.previewPage : a.location;
    return !page || !keptPages.has(samePath(page));
  });
};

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
  gone: boolean;
  copy: string;
  realPage: string | null;
};

/**
 * What the page lists: what a chat handed over (a page, a document, a
 * picture, a link it presented), never its work along the way. The ledger
 * marks each row (session-artifacts.utils), an older ledger's rows included.
 */
export const isHandedOver = (a: Pick<ArtifactRow, "handedOver">): boolean =>
  a.handedOver !== false;

/**
 * The rows the page shows: those of a file or address some chat handed over,
 * a chat that only edited it since included, so its card is dated by the
 * last change (oneCardEach picks the hand-over to open).
 */
export const shownRows = <T extends ArtifactRow>(rows: readonly T[]): T[] => {
  const handed = new Set(rows.filter(isHandedOver).map((a) => a.location));
  return rows.filter((a) => handed.has(a.location));
};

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

/**
 * One thing, one card: rows of one file (handed over twice, or by two chats,
 * or edited by another chat since) and an address served here whose page (the
 * host's answer, `pageOf`) is that file are one card. The card is the newest
 * hand-over of the file, else of an address, so it opens the chat that last
 * handed it over with its label; it is dated by the group's newest row.
 */
export const oneCardEach = <T extends ArtifactRow>(
  rows: readonly T[],
  pageOf: (row: T) => string | null | undefined
): T[] => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const file = row.kind === "link" ? pageOf(row) : row.location;
    const key = file ? samePath(file) : row.location;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].map((group) => {
    const newest = (list: T[]) =>
      list.toSorted((x, y) => y.updatedAt.localeCompare(x.updatedAt))[0];
    const handed = group.filter(isHandedOver);
    const card =
      newest(handed.filter((row) => row.kind !== "link")) ??
      newest(handed) ??
      newest(group)!;
    return { ...card, updatedAt: newest(group)!.updatedAt };
  });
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
  const keptQuery = useQuery({
    ...appsApi.list.queryOptions({ input: {} }),
    enabled: desktop,
  });
  const kept: KeptApp[] = keptQuery.data ?? [];
  // Until the kept apps are known (still loading, or not readable), a page a
  // chat handed over may be a kept app's old path: no page is listed yet.
  const keptKnown = !desktop || keptQuery.data != null;
  const shown = shownRows(chatRows);
  // An install or uninstall here or elsewhere (the app's own window).
  useEffect(() => {
    const changed = () =>
      void queryClient.invalidateQueries({ queryKey: appsApi.key() });
    globalThis.addEventListener(INSTALLED_APPS_CHANGED, changed);
    return () =>
      globalThis.removeEventListener(INSTALLED_APPS_CHANGED, changed);
  }, [queryClient, appsApi]);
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
  // A kept app is its own card only: its kept copy, opened and sent by its
  // id. A deleted page's app is listed only if the user installed it.
  const keptRows: ListedRow[] = kept
    .filter((app) => app.installed || !app.gone)
    .map((app) => ({
      id: `kept:${app.id}`,
      keptId: app.id,
      workspaceId: workspaceOf(app.page),
      sessionId: app.sessionId ?? "",
      kind: "file" as const,
      title: app.title,
      location: app.copy,
      toolName: "present_deliverable",
      createdAt: app.installedAt,
      updatedAt: app.updatedAt,
      page: app.copy,
    }));
  const all: ListedRow[] = [
    ...oneCardEach(
      chatRowsBeside(shown, keptKnown ? kept : null),
      (row) => row.previewPage
    ),
    ...keptRows,
  ];
  /** The file a row's card draws and is named by. */
  const fileOf = (a: ListedRow): string | null =>
    a.page ?? (a.kind === "file" ? a.location : null);
  // What each page or document calls itself, read by main in one call.
  const files = [...new Set(all.flatMap((a) => fileOf(a) ?? []))];
  const titleInput = {
    files: files.map((filePath) => ({ filePath, hostRoot: dirname(filePath) })),
  };
  const titles = transport.orpc.files.titles.queryOptions({
    input: titleInput,
  });
  const titleOf =
    useQuery({
      ...titles,
      // A kept version can change in place during a single chat turn.
      queryKey: [...titles.queryKey, keptRows.map((row) => row.updatedAt)],
      queryFn: async ({ signal }) => {
        const titles = await transport.client.files.titles(titleInput, {
          signal,
        });
        return new Map(
          files.flatMap((file, i) => (titles[i] ? [[file, titles[i]]] : []))
        );
      },
      enabled: IS_ELECTRON && files.length > 0,
      placeholderData: keepPreviousData,
      staleTime: 60_000,
    }).data ?? new Map<string, string>();
  const keptById = new Map(kept.map((app) => [app.id, app]));
  const appOf = (row: ListedRow): KeptApp | undefined =>
    row.keptId == null ? undefined : keptById.get(row.keptId);
  const named = withNames(all, (row) => [
    titleOf.get(fileOf(row) ?? row.location),
    appOf(row)?.title,
  ]);
  const { rows, twins } = mergeFormats(named);
  const sessions = useLiveQuery(c.sessions).data ?? [];
  const bots = useLiveQuery(c.bots).data ?? [];
  const routines = useLiveQuery(c.routines).data ?? [];
  return {
    rows,
    twins,
    kept,
    appOf,
    /** A row's type as its card's badge shows it. */
    typeOfRow: (row: ListedRow): ArtifactType =>
      typeOf(row, twins.get(row.id), appOf(row)?.kind === "app"),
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
