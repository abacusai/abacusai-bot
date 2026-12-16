import fs from "fs";
import path from "path";

import type { SessionArtifact } from "@abacus-ai/contract/contracts";

import { canonicalPath } from "./canonical-path";
import {
  extractArtifacts,
  isDocumentTool,
  wasShown,
} from "./session-artifacts.utils";
import { workspaceStore } from "./workspace-store";

const ARTIFACTS_STORAGE_KEY = "localCode.sessionArtifacts";

/** Oldest entries are dropped past this; the list is not an audit log. */
const MAX_ARTIFACTS = 2000;

// Writes and change notifications are coalesced over this window: a turn that
// edits thirty files must not rewrite the store and wake the renderer thirty
// times.
const COALESCE_MS = 250;

/** A file a tool wrote is stamped at most this long before its row is. */
const SETTLE_MS = 120_000;

const REPAIR_KEY = "localCode.sessionArtifactsRepaired";
/** The document-row repair's version: a later repair bumps it to run once more. */
const REPAIR_VERSION = 1;
/** How long one file may take to answer (an offline network drive can take many seconds). */
const FILE_CHECK_MS = 1_500;

/** `promise`'s value, or undefined when it takes longer than FILE_CHECK_MS. */
const inTime = async <T>(promise: Promise<T>): Promise<T | undefined> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((done) => {
        timer = setTimeout(() => done(undefined), FILE_CHECK_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** A file's mtime (ms); null: not there; undefined: it did not answer. */
const mtimeOf = (file: string): Promise<number | null | undefined> =>
  inTime(
    fs.promises.stat(file).then(
      (stat) => stat.mtimeMs,
      () => null
    )
  );

/**
 * The `<name>-N.pdf` beside `file` written closest before `made` (within
 * SETTLE_MS); null: none; undefined: the folder did not answer.
 */
const printedBeside = async (
  file: string,
  made: number
): Promise<string | null | undefined> => {
  const { dir, name, ext } = path.parse(file);
  const names = await inTime(fs.promises.readdir(dir).catch(() => []));
  if (names === undefined) return undefined;
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const twin = new RegExp(`^${escape(name)}-\\d+${escape(ext)}$`, "i");
  let best: { other: string; at: number } | null = null;
  for (const other of names.filter((n) => twin.test(n))) {
    const at = await mtimeOf(path.join(dir, other));
    if (at === undefined) return undefined;
    if (at == null || at < made - SETTLE_MS || at > made + 5_000) continue;
    if (best == null || at > best.at)
      best = { other: path.join(dir, other), at };
  }
  return best?.other ?? null;
};

/**
 * The session -> artifacts ledger behind the Artifacts view. Fed off the
 * agent's NDJSON stream rather than the transcript, which does not survive a
 * restart. What counts lives in `session-artifacts.utils`; this stores,
 * dedupes, and prunes.
 */
export class SessionArtifactsService {
  private artifacts: SessionArtifact[] = [];
  private readonly store = workspaceStore;
  private persistTimer: NodeJS.Timeout | null = null;
  private notifyTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly deps: {
      resolveWorkspacePath: (workspaceId: string) => string | null;
      /** Remote workspaces have no host paths to record. See recordFromNdjson. */
      isWorkspaceRemote: (workspaceId: string) => boolean;
      onChanged: () => void;
    }
  ) {}

  initialize(allowedWorkspaceIds: string[]): void {
    const allowed = new Set(allowedWorkspaceIds);
    const stored = this.store.get(ARTIFACTS_STORAGE_KEY);
    this.artifacts = Array.isArray(stored)
      ? stored
          .map((entry) => this.normalizeStored(entry))
          .filter(
            (entry): entry is SessionArtifact =>
              entry != null && allowed.has(entry.workspaceId)
          )
      : [];
    this.repaired = this.repairDocumentRowsOnce();
  }

  /** The one-time repair's run (tests await it). */
  repaired: Promise<void> = Promise.resolve();

  /**
   * Document rows recorded before rows named the file written: when a file of
   * the asked-for name was there, `document` printed `<name>-N.pdf` beside it
   * and the row named the older file. A row moves to that twin only when the
   * twin proves it: the row's own file is older than the row, and a
   * `<name>-N.pdf` beside it was written just before the row was made. A file
   * that is only old (a restore, a sync that keeps times, a share's clock) is
   * left as it is. Run once per ledger, off the main thread, a few files at a
   * time; a file that does not answer in time leaves the repair for the next
   * start.
   */
  private async repairDocumentRowsOnce(): Promise<void> {
    if ((this.store.get(REPAIR_KEY) ?? 0) >= REPAIR_VERSION) return;
    const rows = this.artifacts.filter(
      (row) =>
        row.kind === "file" &&
        isDocumentTool(row.toolName) &&
        !Number.isNaN(Date.parse(row.createdAt))
    );
    let unanswered = false;
    const moves = new Map<string, string>();
    const claimed = (file: string, sessionId: string) =>
      this.artifacts.some(
        (other) => other.location === file && other.sessionId !== sessionId
      );
    let next = 0;
    const worker = async () => {
      while (next < rows.length) {
        const row = rows[next++]!;
        const made = Date.parse(row.createdAt);
        const own = await mtimeOf(row.location);
        if (own === undefined) unanswered = true;
        if (own == null || own >= made - SETTLE_MS) continue;
        const twin = await printedBeside(row.location, made);
        if (twin === undefined) unanswered = true;
        // A twin another chat has a row for is that chat's (two chats
        // printing the same name): no proof for this one.
        else if (twin != null && !claimed(twin, row.sessionId))
          moves.set(row.id, twin);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, rows.length) }, worker));
    if (moves.size > 0) {
      const ids = new Set(this.artifacts.map((artifact) => artifact.id));
      const next: SessionArtifact[] = [];
      for (const row of this.artifacts) {
        const written = moves.get(row.id);
        if (written == null) {
          next.push(row);
          continue;
        }
        const id = `${row.sessionId}::${written}`;
        // The chat's row of the file it wrote is there already: this one goes.
        if (ids.has(id)) continue;
        ids.add(id);
        next.push({
          ...row,
          id,
          location: written,
          title: path.basename(written),
        });
      }
      this.artifacts = next;
      this.persist();
      this.deps.onChanged();
    }
    if (!unanswered) this.store.set(REPAIR_KEY, REPAIR_VERSION);
  }

  /** Every file a chat's rows name, deleted since or not. */
  filesOf(sessionId: string): string[] {
    return this.artifacts
      .filter((a) => a.sessionId === sessionId && a.kind === "file")
      .map((a) => a.location);
  }

  /**
   * The artifacts that still exist, newest first. One `existsSync` per file
   * is fine here: `list` runs on an IPC request, not the event path.
   */
  list(): SessionArtifact[] {
    return this.artifacts
      .filter(
        (artifact) => artifact.kind === "link" || this.exists(artifact.location)
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  private exists(location: string): boolean {
    try {
      return fs.existsSync(location);
    } catch {
      // A path we cannot stat (permission wall, dead mount) is not worth a row.
      return false;
    }
  }

  removeForSession(sessionId: string): void {
    const next = this.artifacts.filter(
      (artifact) => artifact.sessionId !== sessionId
    );
    if (next.length === this.artifacts.length) return;
    this.artifacts = next;
    this.persist();
    this.deps.onChanged();
  }

  removeForWorkspace(workspaceId: string): void {
    const next = this.artifacts.filter(
      (artifact) => artifact.workspaceId !== workspaceId
    );
    if (next.length === this.artifacts.length) return;
    this.artifacts = next;
    this.persist();
    this.deps.onChanged();
  }

  /**
   * Record anything one agent NDJSON message produced. Hot path: a message
   * that is not a settled tool call costs two property reads and returns.
   */
  recordFromNdjson(
    workspaceId: string,
    sessionId: string,
    payload: unknown
  ): void {
    // A remote workspace's tool paths are guest paths; an absolute one would be
    // stored verbatim as a host row that cannot open. Record nothing instead.
    if (this.deps.isWorkspaceRemote(workspaceId)) return;

    const drafts = extractArtifacts(
      payload,
      this.deps.resolveWorkspacePath(workspaceId)
    );
    if (drafts.length === 0) return;

    const now = new Date().toISOString();
    let changed = false;

    for (const draft of drafts) {
      const location =
        draft.kind === "link" ? draft.location : this.canonical(draft.location);
      const id = `${sessionId}::${location}`;
      const existingIndex = this.artifacts.findIndex(
        (artifact) => artifact.id === id
      );

      if (existingIndex >= 0) {
        // Same file touched twice in one session is one artifact, freshly
        // stamped. Edited after it was handed over, it is still what was
        // handed over (its tool and label), so it stays on the Artifacts page.
        const before = this.artifacts[existingIndex]!;
        const keep = before.handedOver === true && !draft.handedOver;
        this.artifacts[existingIndex] = {
          ...before,
          ...(keep ? {} : draft),
          location,
          updatedAt: now,
        };
      } else {
        this.artifacts.push({
          ...draft,
          location,
          id,
          workspaceId,
          sessionId,
          createdAt: now,
          updatedAt: now,
        });
        if (this.artifacts.length > MAX_ARTIFACTS) {
          // Pruned by age, not insertion order: slicing as stored would drop
          // the entry touched a second ago and keep one from last month.
          this.artifacts = this.artifacts
            .sort((left, right) =>
              left.updatedAt.localeCompare(right.updatedAt)
            )
            .slice(this.artifacts.length - MAX_ARTIFACTS);
        }
      }
      changed = true;
    }

    if (!changed) return;
    this.schedulePersist();
    this.scheduleChanged();
  }

  /**
   * The path with symlinks resolved, so `/tmp/x` and `/private/tmp/x` are one
   * row. A path that does not exist yet keeps the string it came with.
   */
  private canonical(location: string): string {
    return canonicalPath(location);
  }

  private normalizeStored(value: unknown): SessionArtifact | null {
    if (typeof value !== "object" || value == null) return null;
    const candidate = value as Record<string, unknown>;
    const {
      id,
      workspaceId,
      sessionId,
      kind,
      title,
      location,
      toolName,
      createdAt,
      updatedAt,
    } = candidate;
    if (
      typeof id !== "string" ||
      typeof workspaceId !== "string" ||
      typeof sessionId !== "string" ||
      typeof location !== "string" ||
      (kind !== "file" && kind !== "image" && kind !== "link")
    ) {
      return null;
    }
    return {
      id,
      workspaceId,
      sessionId,
      kind,
      title: typeof title === "string" && title.length > 0 ? title : location,
      location,
      toolName: typeof toolName === "string" ? toolName : "",
      handedOver:
        typeof candidate.handedOver === "boolean"
          ? candidate.handedOver
          : wasShown(
              kind,
              location,
              typeof toolName === "string" ? toolName : ""
            ),
      createdAt:
        typeof createdAt === "string" ? createdAt : new Date(0).toISOString(),
      updatedAt:
        typeof updatedAt === "string" ? updatedAt : new Date(0).toISOString(),
    };
  }

  /** Write now, cancelling any pending coalesced write. */
  private persist(): void {
    if (this.persistTimer != null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.store.set(ARTIFACTS_STORAGE_KEY, this.artifacts);
  }

  private schedulePersist(): void {
    if (this.persistTimer != null) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.store.set(ARTIFACTS_STORAGE_KEY, this.artifacts);
    }, COALESCE_MS);
  }

  private scheduleChanged(): void {
    if (this.notifyTimer != null) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = null;
      this.deps.onChanged();
    }, COALESCE_MS);
  }

  /** Write anything still coalesced; on shutdown there is no renderer left. */
  dispose(): void {
    if (this.notifyTimer != null) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = null;
    }
    this.persist();
  }
}
