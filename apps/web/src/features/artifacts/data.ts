import type {
  ArtifactRow,
  SessionRow,
  RoutineRow,
  BotRow,
  WorkspaceRow,
} from "@abacus-ai/contract/contract/rows";

import { isRpcError } from "#renderer/data/query-client";
import type { Transport } from "#renderer/data/transport";
import {
  chatTarget,
  type ChatTarget,
} from "#renderer/lib/navigation/chat-target";
import { platformSystem } from "#renderer/lib/platform-system";
import { foldSearch } from "#renderer/lib/use-app-context";
export interface ArtifactSource {
  botIds: string[];
  routine: string | null;
  workspaceId: string;
  label: string;
  sessionLabel: string;
  session?: SessionRow;
}
export const sourceFor = (
  artifact: ArtifactRow,
  sessions: readonly SessionRow[],
  routines: readonly RoutineRow[],
  bots: readonly BotRow[],
  workspaces: readonly WorkspaceRow[]
): ArtifactSource => {
  const session = sessions.find((s) => s.id === artifact.sessionId);
  const routine = routines.find((r) => r.id === session?.routineId);
  const ids = new Set<string>();
  if (session?.owner?.botId) ids.add(session.owner.botId);
  if (routine?.botId) ids.add(routine.botId);
  const label = session?.owner
    ? (bots.find((b) => b.id === session.owner?.botId)?.name ?? session.label)
    : (routine?.name ??
      session?.label ??
      workspaces.find((w) => w.id === artifact.workspaceId)?.label ??
      "");
  return {
    botIds: [...ids],
    routine: session?.routineId ?? null,
    workspaceId: artifact.workspaceId,
    label: label ?? "",
    sessionLabel: session?.label ?? "",
    ...(session ? { session } : {}),
  };
};
export interface ArtifactFilter {
  q?: string;
  type?: string;
  from?: string;
  sort?: string;
}
export const filterArtifacts = (
  rows: readonly ArtifactRow[],
  sources: ReadonlyMap<string, ArtifactSource>,
  search: ArtifactFilter
): ArtifactRow[] =>
  rows
    .filter((a) => {
      const s = sources.get(a.id);
      if (search.type && a.kind !== search.type) return false;
      if (search.from === "routines" && s?.routine == null) return false;
      if (
        search.from?.startsWith("bot:") &&
        !s?.botIds.includes(search.from.slice(4))
      )
        return false;
      if (
        search.from?.startsWith("workspace:") &&
        a.workspaceId !== search.from.slice(10)
      )
        return false;
      return (
        !search.q ||
        foldSearch(
          [a.title, a.location, s?.sessionLabel, s?.label].join(" ")
        ).includes(foldSearch(search.q))
      );
    })
    .toSorted((a, b) =>
      search.sort === "name"
        ? a.title.localeCompare(b.title, undefined, { numeric: true })
        : search.sort === "oldest"
          ? a.updatedAt.localeCompare(b.updatedAt)
          : b.updatedAt.localeCompare(a.updatedAt)
    );
export const dirname = (path: string): string => {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index <= 0 ? path.slice(0, 1) : path.slice(0, index);
};
export const formatForArtifact = (
  a: Pick<ArtifactRow, "kind" | "location">
): string => {
  if (a.kind === "link") return "web";
  if (a.kind === "image") return "image";
  const extension = a.location.split(".").at(-1)?.toLowerCase();
  const formats: Record<string, string> = {
    html: "page",
    htm: "page",
    pdf: "pdf",
    doc: "word",
    docx: "word",
    xls: "spreadsheet",
    xlsx: "spreadsheet",
    csv: "spreadsheet",
    pptx: "slides",
    md: "markdown",
    txt: "text",
    zip: "archive",
    tar: "archive",
    gz: "archive",
    mp3: "audio",
    wav: "audio",
    mp4: "video",
    mov: "video",
  };
  return formats[extension ?? ""] ?? "code";
};
export const openArtifact = async (
  transport: Pick<Transport, "client">,
  a: ArtifactRow
): Promise<"opened" | "missing" | "directory" | "revealed" | "refused"> => {
  if (a.kind === "link") {
    await platformSystem(transport.client).openExternal({ url: a.location });
    return "opened";
  }
  try {
    await transport.client.files.readText({
      filePath: a.location,
      hostRoot: dirname(a.location),
      maxBytes: 1,
    });
  } catch (e) {
    const typed = isRpcError(e) ? e : null;
    if (typed?.code === "NOT_FOUND") return "missing";
    if (typed?.code === "CONFLICT" && typed.data?.reason === "not-a-file") {
      await platformSystem(transport.client).showItemInFolder({
        path: a.location,
      });
      return "directory";
    }
    if (typed?.code !== "FORBIDDEN" && typed?.code !== "CONFLICT") throw e;
  }
  const result = await platformSystem(transport.client).openPath({
    path: a.location,
  });
  return result.outcome === "refused" && result.reason === "missing"
    ? "missing"
    : result.outcome;
};
export const artifactTarget = (
  source: ArtifactSource,
  sessionId: string
): ChatTarget | null => chatTarget(source.session, sessionId);
/** Local calendar dates, including daylight-saving boundaries. */
export const artifactDay = (date: string): string => {
  const value = new Date(date);
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
};
export type ArtifactListEntry =
  | { artifact: ArtifactRow }
  | { day: string; date: string };
export const artifactListEntries = (
  rows: readonly ArtifactRow[],
  grouped: boolean
): ArtifactListEntry[] => {
  let previous: string | undefined;
  return rows.flatMap((artifact) => {
    const day = artifactDay(artifact.updatedAt);
    const heading =
      grouped && day !== previous ? [{ day, date: artifact.updatedAt }] : [];
    previous = day;
    return [...heading, { artifact }];
  });
};

/** The chips above the grid; links (found, not made) are never in All. */
export type ArtifactShow = "pages" | "documents" | "images" | "links";

/** Which chip a row belongs to; `null`: All only (audio, an archive, code). */
export const showOf = (
  a: Pick<ArtifactRow, "kind" | "location">
): ArtifactShow | null => {
  const format = formatForArtifact(a);
  if (format === "web") return "links";
  if (format === "image") return "images";
  if (format === "page") return "pages";
  return ["pdf", "word", "spreadsheet", "slides", "markdown", "text"].includes(
    format
  )
    ? "documents"
    : null;
};

const LOOPBACK = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
const SCRIPT = /\.(py|js|mjs|cjs|ts|sh|bash|ps1|bat|rb|pl)$/i;

/**
 * What the page lists at all: a page's local preview link is the page the
 * same chat also wrote, and a script beside other things the chat made was
 * its helper (a chat that made only a script shows it).
 */
export const listedArtifacts = (
  rows: readonly ArtifactRow[]
): ArtifactRow[] => {
  const pagesBy = new Set(
    rows
      .filter((a) => a.kind === "file" && /\.html?$/i.test(a.location))
      .map((a) => a.sessionId)
  );
  const othersBy = new Map<string, number>();
  for (const a of rows)
    if (!(a.kind === "file" && SCRIPT.test(a.location)))
      othersBy.set(a.sessionId, (othersBy.get(a.sessionId) ?? 0) + 1);
  return rows.filter((a) => {
    if (a.kind === "link" && LOOPBACK.test(a.location))
      return !pagesBy.has(a.sessionId);
    if (a.kind === "file" && SCRIPT.test(a.location))
      return (othersBy.get(a.sessionId) ?? 0) === 0;
    return true;
  });
};

/** The page's own filter: a chip, one chat, and the words searched for. */
export interface ArtifactView {
  q?: string;
  show?: ArtifactShow;
  /** `session:<id>`: what one chat made. */
  from?: string;
}

export const viewArtifacts = (
  rows: readonly ArtifactRow[],
  sources: ReadonlyMap<string, ArtifactSource>,
  view: ArtifactView
): ArtifactRow[] =>
  rows
    .filter((a) => {
      const show = showOf(a);
      if (view.show != null ? show !== view.show : show === "links")
        return false;
      if (
        view.from?.startsWith("session:") &&
        a.sessionId !== view.from.slice("session:".length)
      )
        return false;
      const s = sources.get(a.id);
      return (
        !view.q ||
        foldSearch(
          [a.title, a.location, s?.sessionLabel, s?.label].join(" ")
        ).includes(foldSearch(view.q))
      );
    })
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/** The chips that have something, in their order. */
export const shownChips = (rows: readonly ArtifactRow[]): ArtifactShow[] => {
  const present = new Set(rows.map(showOf));
  return (["pages", "documents", "images", "links"] as const).filter((show) =>
    present.has(show)
  );
};

const startOfDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
const DAY = 86_400_000;

/**
 * The section a card sits in: today, yesterday, earlier this week (2 to 6
 * days ago), last week (7 to 13), then its month (`2026-11`).
 */
export const dateBucket = (updatedAt: string, now: Date): string => {
  const date = new Date(updatedAt);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days <= 6) return "thisWeek";
  if (days <= 13) return "lastWeek";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

/** The card's time: a time today, a weekday this week, else a date. */
export const cardTime = (
  updatedAt: string,
  now: Date,
  language: string
): string => {
  const date = new Date(updatedAt);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / DAY);
  if (days <= 0)
    return date.toLocaleTimeString(language, {
      hour: "2-digit",
      minute: "2-digit",
    });
  if (days <= 6) return date.toLocaleDateString(language, { weekday: "short" });
  return date.toLocaleDateString(language, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
};

export type ArtifactSection = { bucket: string; rows: ArtifactRow[] };

/** Newest first, cut into the date sections. */
export const artifactSections = (
  rows: readonly ArtifactRow[],
  now: Date
): ArtifactSection[] => {
  const sections: ArtifactSection[] = [];
  for (const row of rows) {
    const bucket = dateBucket(row.updatedAt, now);
    const last = sections.at(-1);
    if (last?.bucket === bucket) last.rows.push(row);
    else sections.push({ bucket, rows: [row] });
  }
  return sections;
};

/** The chats that made something, newest first, with how many. */
export const chatsWithArtifacts = (
  rows: readonly ArtifactRow[],
  sources: ReadonlyMap<string, ArtifactSource>
): Array<{ sessionId: string; label: string; count: number; at: string }> => {
  const chats = new Map<
    string,
    { sessionId: string; label: string; count: number; at: string }
  >();
  for (const a of rows) {
    if (a.sessionId === "") continue;
    const label = sources.get(a.id)?.label ?? "";
    const chat = chats.get(a.sessionId) ?? {
      sessionId: a.sessionId,
      label,
      count: 0,
      at: a.updatedAt,
    };
    chat.count += 1;
    if (a.updatedAt > chat.at) chat.at = a.updatedAt;
    chats.set(a.sessionId, chat);
  }
  return [...chats.values()]
    .filter((chat) => chat.label !== "")
    .toSorted((a, b) => b.at.localeCompare(a.at));
};
