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

/**
 * A row as the page lists it: its one name (what the page or document calls
 * itself, else the app's, else the label it was handed over with), shown on
 * its card, read by its labels and found by search; and, for a kept app's
 * own row (its chat gone, or never listed), the app's id.
 */
export type ListedRow = ArtifactRow & { name?: string; keptId?: string };

/** The name a row is shown and found by. */
export const nameOf = (a: Pick<ListedRow, "name" | "title">): string =>
  a.name || a.title;

export interface ArtifactSource {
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
  const label = session?.owner
    ? (bots.find((b) => b.id === session.owner?.botId)?.name ?? session.label)
    : (routine?.name ??
      session?.label ??
      workspaces.find((w) => w.id === artifact.workspaceId)?.label ??
      "");
  return {
    label: label ?? "",
    sessionLabel: session?.label ?? "",
    ...(session ? { session } : {}),
  };
};
export const dirname = (path: string): string => {
  const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return index <= 0 ? path.slice(0, 1) : path.slice(0, index);
};
/** A page served on this computer: 127.0.0.1, localhost or [::1]. */
export const LOOPBACK =
  /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/i;
export const formatForArtifact = (
  a: Pick<ArtifactRow, "kind" | "location">
): string => {
  if (a.kind === "link") return LOOPBACK.test(a.location) ? "page" : "web";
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
/**
 * What a card is, for its badge: one in several formats (mergeFormats) is
 * the thing it was made as, its deck or document, never the PDF printed
 * from it that the card opens.
 */
export const itemFormat = (
  a: Pick<ArtifactRow, "kind" | "location">,
  twins: readonly Pick<ArtifactRow, "kind" | "location">[] = []
): string => {
  const formats = [a, ...twins].map(formatForArtifact);
  // A deck printed and saved as a document too is still a deck.
  return (
    ["slides", "spreadsheet", "word"].find((made) => formats.includes(made)) ??
    formats.find((format) => format !== "pdf") ??
    formats[0]!
  );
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
/** The chips above the grid; links (found on the web, not made) are never in All. */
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

const SCRIPT = /\.(py|js|mjs|cjs|ts|sh|bash|ps1|bat|rb|pl)$/i;

/**
 * What the page lists at all: a page's local preview link is the page the
 * same chat also wrote, and a script beside other things the chat made was
 * its helper (a chat that made only a script shows it).
 */
export const listedArtifacts = <T extends ArtifactRow>(
  rows: readonly T[]
): T[] => {
  const pagesBy = new Set(
    rows
      .filter((a) => a.kind === "file" && /\.html?$/i.test(a.location))
      .map((a) => a.sessionId)
  );
  const othersBy = new Map<string, number>();
  // Only what All would show counts as "something else": a link it found
  // does not make the chat's script a helper.
  for (const a of rows)
    if (
      (a.kind === "file" || a.kind === "image") &&
      !(a.kind === "file" && SCRIPT.test(a.location))
    )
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
  /** A chat's id: what that chat made. */
  from?: string;
}

const baseName = (location: string): string =>
  location.slice(
    Math.max(location.lastIndexOf("/"), location.lastIndexOf("\\")) + 1
  );

/** Whether a row is in the view, its chip aside: its chat and the words. */
export const inView =
  (sources: ReadonlyMap<string, ArtifactSource>, view: ArtifactView) =>
  (a: ListedRow): boolean => {
    if (view.from != null && a.sessionId !== view.from) return false;
    if (!view.q) return true;
    const s = sources.get(a.id);
    return foldSearch(
      [nameOf(a), baseName(a.location), s?.sessionLabel, s?.label].join(" ")
    ).includes(foldSearch(view.q));
  };

/** Whether a row is under the chip shown; links are never in All. */
const underChip = (a: ArtifactRow, show: ArtifactShow | undefined) =>
  show != null ? showOf(a) === show : showOf(a) !== "links";

export const viewArtifacts = <T extends ListedRow>(
  rows: readonly T[],
  sources: ReadonlyMap<string, ArtifactSource>,
  view: ArtifactView
): T[] => {
  const matches = inView(sources, view);
  return rows
    .filter((a) => underChip(a, view.show) && matches(a))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
};

/** The chips that have something, in their order. */
export const shownChips = (rows: readonly ArtifactRow[]): ArtifactShow[] => {
  const present = new Set(rows.map(showOf));
  return (["pages", "documents", "images", "links"] as const).filter((show) =>
    present.has(show)
  );
};

const startOfDay = (date: Date): number =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
export const DAY = 86_400_000;

/** Calendar days from `updatedAt` to `now` (0: today). */
const daysAgo = (updatedAt: string, now: Date): number =>
  Math.round((startOfDay(now) - startOfDay(new Date(updatedAt))) / DAY);

/** The day a week starts on where the user is (0: Sunday, 1: Monday). */
const firstDayOfWeek = (language: string): number => {
  try {
    const locale = new Intl.Locale(language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const day = (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay;
    if (day != null) return day % 7;
  } catch {
    // An unknown language: weeks start on Monday.
  }
  return 1;
};

/** Days from the start of this calendar week to `now`'s day. */
const intoWeek = (now: Date, language: string): number =>
  (now.getDay() - firstDayOfWeek(language) + 7) % 7;

/**
 * The section a card sits in: today, yesterday, earlier this calendar week,
 * last calendar week (weeks start where the user's language says), then its
 * month (`2026-11`).
 */
export const dateBucket = (
  updatedAt: string,
  now: Date,
  language: string
): string => {
  const date = new Date(updatedAt);
  const days = daysAgo(updatedAt, now);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  const into = intoWeek(now, language);
  if (days <= into) return "thisWeek";
  if (days <= into + 7) return "lastWeek";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
};

/** The card's time: a time today, a weekday this calendar week, else a date. */
export const cardTime = (
  updatedAt: string,
  now: Date,
  language: string
): string => {
  const date = new Date(updatedAt);
  const days = daysAgo(updatedAt, now);
  if (days <= 0)
    return date.toLocaleTimeString(language, {
      hour: "2-digit",
      minute: "2-digit",
    });
  if (days <= intoWeek(now, language))
    return date.toLocaleDateString(language, { weekday: "short" });
  return date.toLocaleDateString(language, {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
};

export type ArtifactSection<T = ArtifactRow> = { bucket: string; rows: T[] };

/** Newest first, cut into the date sections. */
export const artifactSections = <T extends ArtifactRow>(
  rows: readonly T[],
  now: Date,
  language: string
): ArtifactSection<T>[] => {
  const sections: ArtifactSection<T>[] = [];
  for (const row of rows) {
    const bucket = dateBucket(row.updatedAt, now, language);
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
    // The chat's own title: a bot's or a routine's chats are told apart.
    const source = sources.get(a.id);
    const label = source?.sessionLabel || source?.label || "";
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

const TWIN = /\.(pdf|docx|pptx)$/i;

/**
 * One card per thing: a document or deck in two formats (report.pdf and
 * report.docx from one chat) is one card, the PDF if there is one; the other
 * formats are its twins, offered in its menu.
 */
export const mergeFormats = <T extends ArtifactRow>(
  rows: readonly T[]
): { rows: T[]; twins: Map<string, T[]> } => {
  const groups = new Map<string, T[]>();
  for (const row of rows)
    if (row.kind === "file" && TWIN.test(row.location)) {
      const key = `${row.sessionId}\0${row.location.replace(TWIN, "")}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
  const twins = new Map<string, T[]>();
  const merged = new Set<string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const primary =
      group.find((row) => /\.pdf$/i.test(row.location)) ?? group[0]!;
    const others = group.filter((row) => row !== primary);
    twins.set(primary.id, others);
    for (const other of others) merged.add(other.id);
  }
  return { rows: rows.filter((row) => !merged.has(row.id)), twins };
};
