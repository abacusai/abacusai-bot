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
import type { Transport } from "#renderer/data/transport";
import { IS_ELECTRON } from "#renderer/lib/platform";
import { useAppContext } from "#renderer/lib/use-app-context";

import {
  dirname,
  LOOPBACK,
  mergeFormats,
  sourceFor,
  typeOf,
  type ArtifactType,
  type ListedRow,
} from "./data";

/** How long a row's app status (and whether its file is gone) is trusted. */
const STATUS_FRESH_MS = 30_000;
type RowStatus = Awaited<
  ReturnType<Transport["client"]["system"]["artifactApps"]["statuses"]>
>[number];
/** Each row's last answer and when it came, shared by the page and its sidebar. */
const rowAnswers = new Map<string, { at: number; status: RowStatus }>();

/** A short signature of a list of row keys (FNV-1a), for a query key. */
const listSignature = (keys: readonly string[]): string => {
  let hash = 0x811c9dc5;
  for (const key of keys) {
    for (let i = 0; i < key.length; i++)
      hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    hash = Math.imul(hash ^ 10, 0x01000193);
  }
  return `${keys.length}:${(hash >>> 0).toString(36)}`;
};

/**
 * The rows' statuses: those answered within STATUS_FRESH_MS from rowAnswers,
 * the rest asked of main in one call (and kept there).
 */
const askStatuses = async (
  transport: Pick<Transport, "client">,
  rows: readonly ArtifactRow[],
  signal: AbortSignal
): Promise<Map<string, RowStatus>> => {
  const at = Date.now();
  const ask = rows.filter(
    (row) => !(at - (rowAnswers.get(rowKey(row))?.at ?? 0) < STATUS_FRESH_MS)
  );
  if (ask.length > 0) {
    const answers = await transport.client.system.artifactApps.statuses(
      {
        items: ask.map((a) => ({
          target: a.location,
          sessionId: a.sessionId || null,
        })),
      },
      { signal }
    );
    ask.forEach((row, i) =>
      rowAnswers.set(rowKey(row), { at, status: answers[i]! })
    );
  }
  return new Map(
    rows.flatMap((row) => {
      const answer = rowAnswers.get(rowKey(row));
      return answer ? [[rowKey(row), answer.status] as const] : [];
    })
  );
};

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
  gone: boolean;
  copy: string;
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

/** A page: a page file, or one served on this computer. */
const isPage = (a: Pick<ArtifactRow, "kind" | "location">): boolean =>
  a.kind === "file"
    ? /\.html?$/i.test(a.location)
    : a.kind === "link" && LOOPBACK.test(a.location);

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
  pageOf: (row: T) => string | null | undefined,
  /** The kept app a row is (its chat knows it there): one card per app, two apps at one path two cards. */
  appIdOf: (row: T) => string | undefined = () => undefined
): T[] => {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const app = appIdOf(row);
    const key =
      app != null
        ? `app:${app}`
        : (row.kind === "link" && pageOf(row)) || row.location;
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
  const kept: KeptApp[] =
    useQuery({
      ...appsApi.list.queryOptions({ input: {} }),
      enabled: desktop,
    }).data ?? [];
  // What is shown; which of its pages are apps, the host decides.
  const shown = shownRows(chatRows);
  const pageRows = shown.filter(isPage);
  // Pages for what they are, and every file for whether it is still there.
  const statusRows = shown.filter((a) => isPage(a) || a.kind === "file");
  // Each answer kept by its row's page for STATUS_FRESH_MS: a new row, or
  // one answered long ago, is asked about, never the whole list again. The
  // key is the list's short signature, so a changed list asks at once.
  const statuses = useQuery({
    queryKey: [
      ...appsApi.statuses.key(),
      listSignature(statusRows.map(rowKey)),
    ],
    queryFn: ({ signal }) => askStatuses(transport, statusRows, signal),
    enabled: IS_ELECTRON && statusRows.length > 0,
    staleTime: STATUS_FRESH_MS,
    placeholderData: keepPreviousData,
  }).data;
  // An install or uninstall here or elsewhere (the app's own window).
  useEffect(() => {
    const changed = () => {
      rowAnswers.clear();
      void queryClient.invalidateQueries({ queryKey: appsApi.key() });
    };
    globalThis.addEventListener(INSTALLED_APPS_CHANGED, changed);
    return () =>
      globalThis.removeEventListener(INSTALLED_APPS_CHANGED, changed);
  }, [queryClient, appsApi]);
  const apps = new Map<string, { id: string; installed: boolean }>();
  const installable = new Set<string>();
  for (const row of pageRows) {
    const status = statuses?.get(rowKey(row));
    if (status?.installable) installable.add(rowKey(row));
    if (status?.appId != null)
      apps.set(rowKey(row), { id: status.appId, installed: status.installed });
  }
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
  // A deleted file has no card: a kept app whose page was deleted is listed
  // only if the user installed it. Its card is its kept copy, drawn, named and
  // sent from there: its old path may hold another page now.
  const keptRows: ListedRow[] = kept
    .filter((app) => !shownByChat.has(app.id) && (app.installed || !app.gone))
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
  // A file deleted since, or an address served here whose page was, has
  // nothing to open or draw.
  const copyOf = new Map(kept.map((app) => [app.id, app.copy]));
  const all: ListedRow[] = [
    ...oneCardEach(
      shown.filter((a) => !statuses?.get(rowKey(a))?.gone),
      (a) => statuses?.get(rowKey(a))?.page,
      (a) => apps.get(rowKey(a))?.id
    ).map((a) => {
      const page = statuses?.get(rowKey(a))?.page;
      // A chat's row of a kept app is that app: opened and sent by its id,
      // drawn and named from its kept copy, never by a path another page may
      // hold now (no Share, Save or folder for it).
      const app = apps.get(rowKey(a));
      if (app != null) {
        const copy = copyOf.get(app.id);
        return { ...a, keptId: app.id, ...(copy != null && { page: copy }) };
      }
      return a.kind === "link" && page != null ? { ...a, page } : a;
    }),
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
  const titleOf =
    useQuery({
      ...transport.orpc.files.titles.queryOptions({ input: titleInput }),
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
    keptById.get(row.keptId ?? apps.get(rowKey(row))?.id ?? "");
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
    apps,
    installable,
    appOf,
    /** A row's type as its card's badge shows it. */
    typeOfRow: (row: ListedRow): ArtifactType =>
      typeOf(row, twins.get(row.id), appOf(row)?.kind === "app"),
    /** Ask the host again (after an install, uninstall or delete here). */
    refresh: () => {
      rowAnswers.clear();
      void queryClient.invalidateQueries({ queryKey: appsApi.key() });
    },
    sources: new Map(
      rows.map((a) => [
        a.id,
        sourceFor(a, sessions, routines, bots, workspaces),
      ])
    ),
  };
};
