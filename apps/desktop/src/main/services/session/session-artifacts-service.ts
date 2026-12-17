import fs from "fs";
import path from "path";

import { isLoopbackUrl } from "@abacus-ai/agent/deliverable-url";
import type { SessionArtifact } from "@abacus-ai/contract/contracts";

import { previewDirectories } from "../agent-tools/served-previews";
import { boundedFileCheck } from "../workspace/bounded-file-check";
import { artifactPreview } from "./artifact-preview";
import { canonicalPath } from "./canonical-path";
import { extractArtifacts, wasShown } from "./session-artifacts.utils";
import { workspaceStore } from "./workspace-store";

const ARTIFACTS_STORAGE_KEY = "localCode.sessionArtifacts";

/** Oldest entries are dropped past this; the list is not an audit log. */
const MAX_ARTIFACTS = 2000;

// Writes and change notifications are coalesced over this window: a turn that
// edits thirty files must not rewrite the store and wake the renderer thirty
// times.
const COALESCE_MS = 250;

/** Files asked about at once whether they are still there: a drive that does
 * not answer holds a file-system thread until it does, so few at a time. */
const PRESENCE_CHECKS_AT_ONCE = 2;
/** How long a check waits on one file before going on without its answer. */
const PRESENCE_WAIT_MS = 1_500;
/** Files asked about at most, answered or not: a drive that does not answer
 * holds a file-system thread each. */
const PRESENCE_QUESTIONS_OPEN = 8;

const checkPreviewFile = boundedFileCheck(
  PRESENCE_CHECKS_AT_ONCE,
  PRESENCE_WAIT_MS
);

/** Give other drives a turn before a stalled share consumes every slot.
 * On POSIX, use common mount prefixes without probing the filesystem. */
const scanOrder = (files: string[]): string[] => {
  const groups = new Map<string, string[]>();
  for (const file of files) {
    const volume =
      process.platform === "win32"
        ? path.parse(file).root.toLowerCase()
        : (/^\/(?:Volumes|mnt|media)\/[^/]+/.exec(file)?.[0] ?? "/");
    const group = groups.get(volume) ?? [];
    group.push(file);
    groups.set(volume, group);
  }
  const ordered: string[] = [];
  for (let i = 0; groups.size; i++) {
    for (const [volume, group] of groups) {
      ordered.push(group[i]!);
      if (i + 1 === group.length) groups.delete(volume);
    }
  }
  return ordered;
};

/** "gone" only when the file system says so; a file that cannot be read for
 * another reason (a permission wall, a dead mount) is not called deleted. */
const presenceOf = (file: string): Promise<"there" | "gone" | "unknown"> =>
  fs.promises.stat(file).then(
    () => "there" as const,
    (error: NodeJS.ErrnoException) =>
      error.code === "ENOENT" || error.code === "ENOTDIR" ? "gone" : "unknown"
  );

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
  }

  /**
   * The artifacts that still exist, newest first: what the ledger holds less
   * the files known deleted. No file is asked about here (this answers the
   * renderer's table feed on the main thread); each call starts a check in the
   * background, and a file found deleted or back again updates the list.
   */
  list(): SessionArtifact[] {
    this.checkPresence();
    return this.artifacts
      .filter(
        (artifact) =>
          artifact.kind === "link" || !this.missing.has(artifact.location)
      )
      .map((row) =>
        row.kind === "link" && this.previews.has(row.location)
          ? { ...row, previewPage: this.previews.get(row.location) }
          : row
      )
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  /**
   * The files a chat made that are there now, for what it may preview: each
   * asked of the file system here (only this chat's), never the list's
   * background answer, so a file deleted since grants nothing.
   */
  async madeFiles(sessionId: string): Promise<string[]> {
    const candidates = this.artifacts.filter(
      (artifact) => artifact.sessionId === sessionId && artifact.kind !== "link"
    );
    const verified = await Promise.all(
      candidates.map(({ location }) =>
        checkPreviewFile(async () =>
          (await fs.promises.stat(location)).isFile() ? location : null
        )
      )
    );
    return verified.filter((file) => file != null);
  }

  // Display metadata only. Keep the original URLs in chat and on disk.
  private previews = new Map<string, string | null>();
  private checkLink = boundedFileCheck(
    PRESENCE_CHECKS_AT_ONCE,
    PRESENCE_WAIT_MS
  );

  private async checkPreviews(): Promise<void> {
    const urls = new Set(
      this.artifacts
        .filter(
          (row) =>
            row.kind === "link" &&
            row.handedOver !== false &&
            isLoopbackUrl(row.location)
        )
        .map((row) => row.location)
    );
    for (const url of this.previews.keys())
      if (!urls.has(url)) this.previews.delete(url);
    if (!urls.size) return;
    const directories = await this.checkLink(previewDirectories);
    if (!directories) return;
    await Promise.all(
      [...urls].map(async (url) => {
        const result = await this.checkLink(async () => ({
          page: await artifactPreview(url, directories),
        }));
        // A timeout says nothing about presence. Keep an unknown link visible.
        const page = result?.page;
        if (this.previews.get(url) === page) return;
        if (page === undefined) this.previews.delete(url);
        else this.previews.set(url, page);
        this.scheduleChanged();
      })
    );
  }

  /** Files a check found deleted; a file not answered yet is listed. */
  private missing = new Set<string>();
  /** Files asked about and not answered yet (a drive that does not answer keeps its own here). */
  private asking = new Set<string>();
  /** Their answers, settled or not: a check at the limit waits for one. */
  private answers = new Set<Promise<void>>();
  /** The running check (tests await it); one at a time, one more queued. */
  presenceChecked: Promise<void> = Promise.resolve();
  private checking = false;
  private checkAgain = false;

  private checkPresence(): void {
    if (this.checking) {
      this.checkAgain = true;
      return;
    }
    this.checking = true;
    this.presenceChecked = (async () => {
      do {
        this.checkAgain = false;
        const previews = this.checkPreviews();
        const listed = new Set(
          this.artifacts
            .filter((artifact) => artifact.kind !== "link")
            .map((artifact) => artifact.location)
        );
        // Rows removed since are not remembered.
        for (const file of this.missing)
          if (!listed.has(file)) this.missing.delete(file);
        // A file still being asked about is not asked again: a later check
        // never waits on a drive that has not answered an earlier one.
        const files = scanOrder(
          [...listed].filter((file) => !this.asking.has(file))
        );
        let next = 0;
        const checker = async () => {
          while (next < files.length) {
            // At the limit, the check waits for any answer and goes on from
            // there: the files after the stalled ones are not dropped.
            if (this.asking.size >= PRESENCE_QUESTIONS_OPEN) {
              await Promise.race(this.answers);
              continue;
            }
            const file = files[next++]!;
            if (this.asking.has(file)) continue;
            this.asking.add(file);
            const answered: Promise<void> = presenceOf(file).then((state) => {
              this.asking.delete(file);
              this.answers.delete(answered);
              this.answer(file, state);
            });
            this.answers.add(answered);
            // One that takes long is left to answer when it does.
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([
              answered,
              new Promise<void>((done) => {
                timer = setTimeout(done, PRESENCE_WAIT_MS);
              }),
            ]);
            clearTimeout(timer);
          }
        };
        await Promise.all([
          previews,
          ...Array.from({ length: PRESENCE_CHECKS_AT_ONCE }, checker),
        ]);
      } while (this.checkAgain);
      this.checking = false;
    })();
  }

  /** A file's answer, listed as it comes; no answer keeps the last one. */
  private answer(file: string, state: "there" | "gone" | "unknown"): void {
    const was = this.missing.has(file);
    if (state === "gone" && !was) this.missing.add(file);
    else if (state === "there" && was) this.missing.delete(file);
    else return;
    this.scheduleChanged();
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
