import type { SessionRow } from "@abacus-ai/contract/contract/rows";
import type { FunnelStep } from "@abacus-ai/contract/funnel";
import { eq } from "@tanstack/db";
import { useLiveQuery } from "@tanstack/react-db";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  File,
  Folder,
  GitBranch,
  Laptop,
  Link,
  Shield,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { INSTALLED_APPS_CHANGED } from "#renderer/components/file-preview/install-app-button";
import { useCollections } from "#renderer/data/db";
/**
 * The dock's "Activity" tab, top to bottom: how full the chat is (the
 * ring's figure and breakdown), where it runs (folder, model, access, this
 * computer or a container, a code chat's branch and PR), what it made (its
 * files and links, the pages kept as apps marked) and what it runs or ran
 * (background jobs, the last few that ended). Everything here is already
 * known elsewhere (the ring, the files card, the running strip, the tray);
 * this puts it in one place.
 */
import { isHandedOver } from "#renderer/lib/bot-turns/deliverables";
import { updateDraft } from "#renderer/lib/continuity/composer-drafts";
import { formatWhen } from "#renderer/lib/format-time";
import { IS_ELECTRON } from "#renderer/lib/platform";
import { showError } from "#renderer/lib/toast";
import { useLargeContext } from "#renderer/lib/use-account";
import { useNow } from "#renderer/lib/use-now";
import { Button } from "#renderer/ui/button";

import {
  ContextDetails,
  type Measure,
  useContextFigure,
} from "../../chat/composer/context-ring";
import { MODE_LABEL_KEYS } from "../../chat/composer/modes";
import type { ThreadSession } from "../../chat/runtime/session";
import { useBusy, useThreadStore } from "../../chat/store/selectors";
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
type Contents = "files_tasks" | "files" | "tasks" | "empty";
let showing: { at: number; mounted: number; contents: Contents } | null = null;

/**
 * Counts a showing of the tab and returns its cleanup. A plain function, not
 * part of the component: `current` must stay this showing after `showing` is
 * cleared, which an alias of a module variable inside a compiled component
 * does not guarantee.
 */
const show = (
  contents: () => Contents,
  track: (step: FunnelStep, detail: Contents) => void
): (() => void) | undefined => {
  if (showing == null) {
    // Shown again by going back to a chat is not an opening.
    if (!takeActivityAsk(2000)) return;
    showing = { at: Date.now(), mounted: 0, contents: contents() };
    track("activity_opened", showing.contents);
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
        track("activity_closed_fast", current.contents);
    }, REMOUNT_MS);
  };
};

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

/** A page kept as an app from this chat says so beside its name. */
const KeptMark = ({
  target,
  sessionId,
}: {
  target: string;
  sessionId: string;
}) => {
  const { t } = useTranslation();
  const transport = useSessionsTransport();
  const status = useQuery({
    queryKey: ["activity-kept", sessionId, target],
    queryFn: () =>
      transport.client.system.artifactApps.status({ target, sessionId }),
    staleTime: 30_000,
  });
  if (status.data?.installed !== true) return null;
  return <span>{` · ${t("phase5.keptInApps")}`}</span>;
};

/**
 * How full the chat is: the ring's own figure and breakdown. The parts are
 * measured while the tab shows and the chat's agent runs; with it stopped,
 * only on asking (Show details), since a measure starts it.
 */
const ContextSection = ({
  session,
  row,
  model,
  visible,
}: {
  session: ThreadSession;
  row: Pick<SessionRow, "workspaceId" | "id">;
  model: string | null;
  visible: boolean;
}) => {
  const { t } = useTranslation();
  const busy = useBusy(session);
  const figure = useContextFigure({
    session,
    target: { workspaceId: row.workspaceId, sessionId: row.id, model },
    busy,
  });
  const { measured, live, percent, measureNow, opened } = figure;
  const [measure, setMeasure] = useState<Measure | null | undefined>();
  const take = () =>
    void measureNow().then((result) => setMeasure(result ?? null));
  // While the agent runs: once on showing, and again for each new figure
  // between requests (a mid-reply one waits for the reply to end, except the
  // first). Never with it stopped: a measure would start it.
  const shownAt = live == null ? null : Math.round(percent ?? 0);
  useEffect(() => {
    if (!visible || !measured || shownAt == null) return;
    if (busy && measure !== undefined) return;
    take();
    // oxlint-disable-next-line exhaustive-deps -- per figure shown, not per render
  }, [visible, measured, shownAt, busy]);
  return (
    <Section title={t("sessions.activity.context")}>
      <div
        data-slot="activity-context"
        className="flex flex-col gap-2 px-2 text-[13px]"
      >
        <ContextDetails
          figure={figure}
          measure={
            measure !== undefined
              ? measure
              : live == null
                ? (opened ?? null)
                : undefined
          }
          onShortened={take}
        />
        {measured && live == null && measure === undefined && opened == null ? (
          <Button
            size="sm"
            variant="ghost"
            className="self-start"
            onClick={take}
          >
            {t("sessions.activity.showDetails")}
          </Button>
        ) : null}
      </div>
    </Section>
  );
};

export const ActivityTab = ({
  session,
  row,
  codeProject,
  visible,
  canWrite,
  onOpenFile,
  onOpenTab,
  modelLabel,
  model,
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
  /** The chat's model, as its picker names it. */
  modelLabel: string;
  /** The chat's model (`provider/id`): the context figure is for it. */
  model: string | null;
}) => {
  const { t, i18n } = useTranslation();
  const largeContext = useLargeContext(model);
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
  // A page kept or removed anywhere: its mark here is asked again.
  const queryClient = useQueryClient();
  useEffect(() => {
    const again = () =>
      void queryClient.invalidateQueries({
        queryKey: ["activity-kept", row.id],
      });
    window.addEventListener(INSTALLED_APPS_CHANGED, again);
    return () => window.removeEventListener(INSTALLED_APPS_CHANGED, again);
  }, [queryClient, row.id]);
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

  const contents: Contents =
    files.length > 0
      ? tasks.length > 0
        ? "files_tasks"
        : "files"
      : tasks.length > 0
        ? "tasks"
        : "empty";
  // Read when the tab opens; the close reports what it showed then.
  const shown = useEffectEvent(() => contents);
  const track = useEffectEvent((step: FunnelStep, detail: Contents) =>
    funnel(step, detail)
  );
  useEffect(() => {
    if (!visible) return;
    return show(shown, (step, detail) => track(step, detail));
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
  const mode = useThreadStore(session, (state) => state.agent?.mode ?? null);
  const exec = useQuery(options.exec());
  const now = useNow();

  return (
    <div
      data-slot="activity-tab"
      className="flex size-full min-h-0 flex-col gap-4 overflow-y-auto p-3"
    >
      {/* How full a chat is shows where it runs long (useLargeContext). */}
      {largeContext && (
        <ContextSection
          session={session}
          row={row}
          model={model}
          visible={visible}
        />
      )}
      <Section title={t("sessions.activity.environment")}>
        <Row>
          <Folder
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="min-w-0 flex-1 truncate">
            {workspace?.kind === "auto"
              ? t("sessions.tray.default")
              : workspace?.label}
          </span>
        </Row>
        <Row>
          <Bot aria-hidden className="text-muted-foreground size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate">{modelLabel}</span>
        </Row>
        {mode != null ? (
          <Row>
            <Shield
              aria-hidden
              className="text-muted-foreground size-4 shrink-0"
            />
            <span className="min-w-0 flex-1 truncate">
              {t(MODE_LABEL_KEYS[mode] ?? "chat.mode.DEFAULT")}
            </span>
          </Row>
        ) : null}
        <Row>
          <Laptop
            aria-hidden
            className="text-muted-foreground size-4 shrink-0"
          />
          <span className="min-w-0 flex-1 truncate">
            {exec.data?.effective === "docker"
              ? "Docker"
              : t(IS_ELECTRON ? "sessions.tray.local" : "web.hostLabel")}
          </span>
        </Row>
        {codeProject && branch.data?.currentBranch ? (
          <Row>
            <GitBranch
              aria-hidden
              className="text-muted-foreground size-4 shrink-0"
            />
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
        {codeProject && github && pr.data ? (
          <Row>
            <PrChip
              pr={pr.data}
              workspaceId={row.workspaceId}
              sessionId={row.id}
            />
          </Row>
        ) : null}
      </Section>
      {/* Shown only when there is something in it. */}
      {files.length === 0 ? null : (
        <>
          <Section title={t("sessions.activity.outputs")}>
            {(allFiles ? files : files.slice(0, FILES_SHOWN)).map((file) => {
              const Icon = file.kind === "link" ? Link : File;
              return (
                <Button
                  key={file.id}
                  variant="ghost"
                  className="h-auto min-h-9 justify-start gap-2 px-2 py-1.5 text-[13px] font-normal"
                  title={file.location}
                  onClick={() => {
                    funnel("activity_file_opened", "panel");
                    onOpenFile(file.location);
                  }}
                >
                  <Icon
                    aria-hidden
                    className="text-muted-foreground size-4 shrink-0"
                  />
                  <span className="flex min-w-0 flex-1 flex-col text-start">
                    <span className="truncate">{file.title}</span>
                    <span className="text-muted-foreground truncate text-xs">
                      {formatWhen(file.updatedAt, now, i18n.language)}
                      {/\.html?$/i.test(file.location) ? (
                        <KeptMark target={file.location} sessionId={row.id} />
                      ) : null}
                    </span>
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
        </>
      )}
      {/* Shown only when there is something in it. */}
      {tasks.length === 0 ? null : (
        <>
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
                          : task.outcome === "stopped"
                            ? "bg-muted-foreground/50 size-1.5 shrink-0 rounded-full"
                            : "bg-destructive size-1.5 shrink-0 rounded-full"
                    }
                  />
                  <span className="flex min-w-0 flex-1 flex-col py-1.5">
                    <span className="truncate" title={task.command}>
                      {label}
                    </span>
                    <span className="text-muted-foreground truncate text-xs">
                      {task.outcome == null
                        ? t("sessions.activity.running")
                        : task.endedAt != null
                          ? `${outcome(task.outcome)} · ${formatWhen(new Date(task.endedAt).toISOString(), now, i18n.language)}`
                          : outcome(task.outcome)}
                    </span>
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
                    (task.outcome === "failed" ||
                      task.outcome === "timedOut") ? (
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
        </>
      )}
    </div>
  );
};
