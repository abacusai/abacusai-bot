import type { SessionRow } from "@abacus-ai/contract/contract/rows";
import type { FunnelStep } from "@abacus-ai/contract/funnel";
import { eq } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { useQuery } from "@tanstack/react-query";
import { File, Folder, GitBranch, Link } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { useCollections } from "#renderer/data/db";
/**
 * The dock's "This chat" tab: what the chat made (its files and links) and
 * what it runs or ran (background jobs, the last few that ended), and in a
 * code chat its folder, branch, changes and PR. Everything here is already
 * known elsewhere (the files card, the running strip, the tray); this puts it
 * in one place.
 */
import { isHandedOver } from "#renderer/lib/bot-turns/deliverables";
import { updateDraft } from "#renderer/lib/continuity/composer-drafts";
import { formatWhen } from "#renderer/lib/format-time";
import { showError } from "#renderer/lib/toast";
import { Button } from "#renderer/ui/button";

import type { ThreadSession } from "../../chat/runtime/session";
import { useThreadStore } from "../../chat/store/selectors";
import {
  useCheckoutQueries,
  useGithubIntegration,
  useSessionsTransport,
  useWorkspace,
} from "../data/queries";
import { takeActivityAsk } from "../dock/panel-tabs-store";
import { PrChip } from "../pr/pr-chip";

/** Files shown before "Show all". */
const FILES_SHOWN = 8;
/** Opened and closed again this fast: it showed nothing useful. */
const CLOSED_FAST_MS = 3000;
/** A remount (switching chats) shows it again within this; a close does not. */
const REMOUNT_MS = 500;
/**
 * The tab being shown right now, across remounts: switching chats remounts it
 * (the panel is keyed per chat), which is not a new opening.
 */
let showing: { at: number; mounted: number } | null = null;

const Section = ({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) => (
  <section className="flex flex-col gap-0.5">
    <h3 className="text-muted-foreground px-2 pb-1 text-xs font-medium">
      {title}
    </h3>
    {children}
  </section>
);

const Row = ({ children }: { children: ReactNode }) => (
  <div className="flex min-h-9 min-w-0 items-center gap-2 rounded-lg px-2 text-[13px]">
    {children}
  </div>
);

export const ActivityTab = ({
  session,
  row,
  codeProject,
  visible,
  canWrite,
  onOpenFile,
  onOpenTab,
}: {
  session: ThreadSession;
  row: Pick<SessionRow, "workspaceId" | "id">;
  codeProject: boolean;
  visible: boolean;
  /** False where the chat box is read-only (a routine's run, a deleted folder). */
  canWrite: boolean;
  /** Opens a path or a URL in the panel (or the OS when it has no viewer). */
  onOpenFile: (path: string) => void;
  onOpenTab: (ref: string) => void;
}) => {
  const { t, i18n } = useTranslation();
  const transport = useSessionsTransport();
  const collections = useCollections();
  const [allFiles, setAllFiles] = useState(false);
  const funnel = (step: FunnelStep, detail?: string) =>
    void transport.client.system
      .funnelStep({ step, ...(detail != null ? { detail } : {}) })
      .catch(() => {});

  const { data: artifacts } = useLiveQuery(
    (q) =>
      q
        .from({ a: collections.artifacts })
        .where(({ a }) => eq(a.sessionId, row.id)),
    [collections, row.id]
  );
  const files = (artifacts ?? [])
    .filter((a) => isHandedOver(a.toolName, a.location))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const tasks = useThreadStore(session, (state) => state.backgroundTasks);
  const checkout = { workspaceId: row.workspaceId, sessionId: row.id };
  const options = useCheckoutQueries(checkout);
  const branch = useQuery({
    ...options.branch(checkout),
    enabled: codeProject,
  });
  const github = useGithubIntegration();
  const pr = useQuery({
    ...options.pr(checkout),
    enabled: codeProject && github,
  });
  const workspace = useWorkspace(row.workspaceId);

  const contents =
    files.length > 0
      ? tasks.length > 0
        ? "files_tasks"
        : "files"
      : tasks.length > 0
        ? "tasks"
        : "empty";
  useEffect(() => {
    if (!visible) return;
    if (showing == null) {
      // Shown again by going back to a chat is not an opening.
      if (!takeActivityAsk(2000)) return;
      showing = { at: Date.now(), mounted: 0 };
      funnel("activity_opened", contents);
    }
    const current = showing;
    current.mounted++;
    return () => {
      current.mounted--;
      // A remount shows it again before this runs; only a real close is left.
      setTimeout(() => {
        if (showing !== current || current.mounted > 0) return;
        showing = null;
        if (Date.now() - current.at < CLOSED_FAST_MS + REMOUNT_MS)
          funnel("activity_closed_fast", contents);
      }, REMOUNT_MS);
    };
    // Once per showing, with what it showed then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const retry = (label: string) => {
    funnel("activity_task_action", "retry");
    const ask = t("sessions.activity.retryText", { task: label });
    // Whatever the user already typed stays; the ask goes on a new line.
    updateDraft(row.id, (draft) => ({
      ...draft,
      text:
        draft.text.trim() === ""
          ? ask
          : draft.text.includes(ask)
            ? draft.text
            : `${draft.text.trimEnd()}\n${ask}`,
    }));
    const box = document.querySelector<HTMLTextAreaElement>(
      '[data-slot="session-dock"] [data-slot="composer"] textarea'
    );
    if (box == null) return;
    box.focus();
    // After the draft reaches the box: the cursor at the end, no old selection.
    requestAnimationFrame(() =>
      box.setSelectionRange(box.value.length, box.value.length)
    );
  };
  const stop = (id: string) => {
    funnel("activity_task_action", "stop");
    void session
      .stopTask(id)
      .catch(() => showError(t("chat.tasks.stopFailed")));
  };
  const outcome = (o: NonNullable<(typeof tasks)[number]["outcome"]>) =>
    t(`sessions.activity.${o}`);

  const empty = files.length === 0 && tasks.length === 0 && !codeProject;
  if (empty)
    return (
      <p className="text-muted-foreground m-auto max-w-xs p-6 text-center text-[13px]">
        {t("sessions.activity.empty")}
      </p>
    );
  return (
    <div
      data-slot="activity-tab"
      className="flex size-full min-h-0 flex-col gap-4 overflow-y-auto p-3"
    >
      {files.length > 0 ? (
        <Section title={t("sessions.activity.files")}>
          {(allFiles ? files : files.slice(0, FILES_SHOWN)).map((file) => {
            const Icon = file.kind === "link" ? Link : File;
            return (
              <Button
                key={file.id}
                variant="ghost"
                className="h-9 justify-start gap-2 px-2 text-[13px] font-normal"
                title={file.location}
                onClick={() => {
                  funnel("activity_file_opened", "panel");
                  onOpenFile(file.location);
                }}
              >
                <Icon aria-hidden className="text-muted-foreground size-4" />
                <span className="min-w-0 flex-1 truncate text-start">
                  {file.title}
                </span>
                <span className="text-muted-foreground shrink-0 text-xs">
                  {formatWhen(file.updatedAt, Date.now(), i18n.language)}
                </span>
              </Button>
            );
          })}
          {!allFiles && files.length > FILES_SHOWN ? (
            <Button
              variant="link"
              size="sm"
              className="self-start"
              onClick={() => setAllFiles(true)}
            >
              {t("sessions.activity.showAll", { n: files.length })}
            </Button>
          ) : null}
        </Section>
      ) : null}
      {tasks.length > 0 ? (
        <Section title={t("sessions.activity.tasks")}>
          {tasks.map((task) => {
            const label =
              task.kind === "serve"
                ? t("chat.tasks.serving", { url: task.command })
                : (task.label ?? task.command);
            return (
              <Row key={task.id}>
                <span
                  aria-hidden
                  className={
                    task.outcome == null
                      ? "size-1.5 shrink-0 animate-pulse rounded-full bg-[var(--chat-status-running)]"
                      : task.outcome === "finished"
                        ? "size-1.5 shrink-0 rounded-full bg-[var(--bots-done)]"
                        : "bg-destructive size-1.5 shrink-0 rounded-full"
                  }
                />
                <span className="min-w-0 flex-1 truncate" title={task.command}>
                  {label}
                </span>
                <span className="text-muted-foreground shrink-0 text-xs">
                  {task.outcome == null
                    ? t("sessions.activity.running")
                    : outcome(task.outcome)}
                </span>
                {task.outcome == null ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => stop(task.id)}
                  >
                    {t("chat.tasks.stop")}
                  </Button>
                ) : canWrite &&
                  (task.outcome === "failed" || task.outcome === "timedOut") ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => retry(label)}
                  >
                    {t("sessions.activity.retry")}
                  </Button>
                ) : null}
              </Row>
            );
          })}
        </Section>
      ) : null}
      {/* Slot: the context row (how full this chat is) goes here once the ring ships; shown always, as the ring is, from 0%. */}
      {codeProject ? (
        <Section title={t("sessions.activity.code")}>
          <Row>
            <Folder aria-hidden className="text-muted-foreground size-4" />
            <span className="min-w-0 flex-1 truncate">
              {workspace?.kind === "auto"
                ? t("sessions.tray.default")
                : workspace?.label}
            </span>
          </Row>
          {branch.data?.currentBranch ? (
            <Row>
              <GitBranch aria-hidden className="text-muted-foreground size-4" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {branch.data.currentBranch}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => onOpenTab("changes")}
              >
                {t("sessions.dock.changes")}
              </Button>
            </Row>
          ) : null}
          {github && pr.data ? (
            <Row>
              <PrChip
                pr={pr.data}
                workspaceId={row.workspaceId}
                sessionId={row.id}
              />
            </Row>
          ) : null}
        </Section>
      ) : null}
    </div>
  );
};
