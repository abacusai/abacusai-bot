import { draftConversationKey } from "@abacus-ai/contract/conversation-scope";
import { createFileRoute } from "@tanstack/react-router";
import { useSelector } from "@tanstack/react-store";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { usePrefs } from "#renderer/data/db/prefs";
import { StartComposer } from "#renderer/features/chat/composer/start-composer";
import { COMPOSER_CONNECTORS } from "#renderer/features/library/composer-connectors";
import { ContinuationStartLine } from "#renderer/features/sessions/continuation-links";
import { useSessionComposerModel } from "#renderer/features/sessions/data/composer-model";
import { restoreSessionDraft } from "#renderer/features/sessions/start/session-drafts";
import {
  QueuedPrompt,
  SessionStartPage,
} from "#renderer/features/sessions/start/session-start-page";
import { SessionStartResources } from "#renderer/features/sessions/start/start-resources";
import {
  newStartDraft,
  prepareStartDraft,
  rejectStartSubmission,
  startDraftStore,
} from "#renderer/features/sessions/start/start-session";
import {
  APP_HOTKEYS,
  dispatchAppHotkey,
  useAppHotkey,
} from "#renderer/features/shell/hotkeys";
import { nativePresenterFor } from "#renderer/features/shell/platform-presenter";
import { registerPreviewConsumer } from "#renderer/features/shell/preview-consumers";
import {
  closeFloating,
  shellStore,
} from "#renderer/features/shell/shell-store";
import { TopBarSlot } from "#renderer/features/shell/top-bar-slots";
import { TemplatesStarter } from "#renderer/features/templates";
import { useTourState } from "#renderer/features/tour";
import { useChatCommands } from "#renderer/lib/chat-commands";
import { updateDraft } from "#renderer/lib/continuity/composer-drafts";
import { UserFacingError } from "#renderer/lib/error-text";
import { NewSessionSearch } from "#renderer/lib/navigation/search";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { IS_ELECTRON } from "#renderer/lib/platform";
/** The dock's keys, as an open chat has them (sessions.$sessionId). */
const DraftDockHotkeys = ({
  next,
  previous,
  close,
  newTerminal,
}: {
  next: () => void;
  previous: () => void;
  close: () => void;
  newTerminal: () => void;
}) => {
  useAppHotkey("Mod+`", newTerminal, { actionId: "new-terminal-tab" });
  useAppHotkey(APP_HOTKEYS.nextTab, next, { actionId: "next-tab" });
  useAppHotkey(APP_HOTKEYS.previousTab, previous, { actionId: "previous-tab" });
  useAppHotkey(APP_HOTKEYS.closeTab, close, { actionId: "close-tab" });
  return null;
};
/** Offers already turned into a draft: a reload or a revisit never starts another. */
const offersTaken = new Set<string>();
const SessionsNewRoute = () => {
  const commands = useChatCommands(null);
  const { t } = useTranslation();
  const { transport, chat } = Route.useRouteContext();
  const { workspaceId, draftId } = Route.useLoaderData();
  const draft = useSelector(startDraftStore, (s) => s);
  const search = Route.useSearch();
  const navigate = useAppNavigate();
  const model = useSessionComposerModel(undefined, `draft:${draft.id}`);
  useEffect(() => {
    if (
      draftId === startDraftStore.state.id &&
      (search.draft !== draftId || search.prompt != null)
    )
      void navigate({
        to: "/sessions/new",
        // The handed-over task now lives in the draft, not the URL.
        search: { workspace: search.workspace, draft: draftId },
        replace: true,
        transition: "none",
      });
  }, [draftId, search, navigate]);
  useEffect(() => closeFloating(), [draft.id]);
  const prefs = usePrefs();
  const tour = useTourState();
  return (
    <>
      <TopBarSlot>
        <span className="font-medium">{t("sessions.page.newTitle")}</span>
      </TopBarSlot>
      <SessionStartResources
        workspaceId={workspaceId}
        register={(key, open) =>
          registerPreviewConsumer({
            owns: (scope) => scope === undefined || scope === key,
            open,
          })
        }
        presenter={nativePresenterFor(transport.client)}
        dispatch={dispatchAppHotkey}
        registerHotkeys={(next, previous, close, newTerminal) => (
          <DraftDockHotkeys
            next={next}
            previous={previous}
            close={close}
            newTerminal={newTerminal}
          />
        )}
        blocked={(rect) =>
          shellStore.state.occlusion.rects.some(
            (r) =>
              r.x < rect.right &&
              r.x + r.width > rect.left &&
              r.y < rect.bottom &&
              r.y + r.height > rect.top
          )
        }
      >
        <SessionStartPage
          key={draft.id}
          templates={(props) => <TemplatesStarter {...props} />}
          workspaceId={workspaceId}
          hintHeld={tour != null}
          handoff={async (id, envelope) => {
            // This window sent it: a run that fails before the chat's view
            // loads is still this person's moment (UpgradeTriggers).
            chat.session(id).noteSent(envelope.runId);
            const ack = await transport.client.ai.send({
              threadId: id,
              startId: id,
              runId: envelope.runId,
              messages: [
                {
                  id: envelope.messageId,
                  role: "user",
                  parts: envelope.parts.map((part) => ({ ...part })),
                  ...(envelope.userText
                    ? { metadata: { abacus: { userText: envelope.userText } } }
                    : {}),
                },
              ],
              forwardedProps: envelope.forwardedProps,
            });
            if (ack.status === "rejected" || ack.original === "rejected") {
              rejectStartSubmission(id);
              throw new UserFacingError(t("chat.composer.rejected"));
            }
          }}
          prefill={(id, text) => updateDraft(id, (d) => ({ ...d, text }))}
          renderComposer={(binding) => (
            <>
              <QueuedPrompt
                threadId={binding.threadId}
                ready={!binding.blocked && model.blocked == null}
                forwardedProps={{
                  ...(prefs.defaultMode != null
                    ? { mode: prefs.defaultMode }
                    : {}),
                  model: model.model?.value ?? null,
                }}
                submit={binding.submit}
              />
              {draft.continuation != null && (
                <ContinuationStartLine
                  sessionId={draft.continuation.sessionId}
                  onDrop={() =>
                    startDraftStore.setState(
                      ({ continuation: _dropped, ...rest }) => rest
                    )
                  }
                />
              )}
              <StartComposer
                key={binding.threadId}
                threadId={binding.threadId}
                runtime={chat}
                context={binding.context}
                config={{
                  mode: "full",
                  pending: binding.pending,
                  placeholder:
                    draft.starters === "build"
                      ? t("sessions.start.buildPlaceholder")
                      : t("sessions.start.placeholder"),
                  attachmentsBase: binding.root,
                  attachmentContext: binding.attachmentContext,
                  showModeChip: true,
                  connectors: COMPOSER_CONNECTORS,
                  commands,
                  model: model.model,
                  availableModes: model.availableModes,
                  defaultMode: prefs.defaultMode,
                  blocked: binding.blocked ? "loading" : model.blocked,
                  mentions: {
                    search: async (query) =>
                      binding.workspaceId
                        ? (
                            await transport.client.files.search({
                              checkout: { workspaceId: binding.workspaceId },
                              query,
                            })
                          ).items.map((item) => item.relativePath)
                        : [],
                  },
                  history: binding.workspaceId
                    ? {
                        list: () =>
                          transport.client.settings.promptHistory.list({
                            scope: draftConversationKey(
                              binding.workspaceId!,
                              draft.id
                            ),
                          }),
                        add: async (prompt) => {
                          await transport.client.settings.promptHistory.add({
                            scope: draftConversationKey(
                              binding.workspaceId!,
                              draft.id
                            ),
                            prompt,
                          });
                        },
                      }
                    : undefined,
                  onSubmitEnvelope: binding.submit,
                  onStartVoice: IS_ELECTRON ? binding.startVoice : undefined,
                }}
              />
            </>
          )}
        />
      </SessionStartResources>
    </>
  );
};
export const Route = createFileRoute("/_shell/(sessions)/sessions/new")({
  validateSearch: NewSessionSearch,
  loaderDeps: ({ search }) => ({
    workspace: search.workspace,
    draft: search.draft,
    prompt: search.prompt,
    offer: search.offer,
  }),
  loader: async ({ context, deps, preload }) => {
    const { sessions, workspaces } = context.db.collections;
    await Promise.all([
      sessions.preload(),
      workspaces.preload(),
      // The composer starts a thread through the chat runtime.
      preload ? undefined : context.prepareChat(),
    ]);
    const pickable = [...workspaces.values()].filter(
      (w) => w.status !== "deleted" && (w.kind == null || w.kind === "auto")
    );
    const prefs = context.db.collections.prefs.get("app");
    let workspaceId =
      pickable.find((w) => w.id === deps.workspace)?.id ??
      pickable.find((w) => w.id === prefs?.lastPickedWorkspaceId)?.id ??
      pickable.find((w) => w.kind === "auto")?.id ??
      null;
    if (!workspaceId && !preload) {
      const result =
        await context.transport.client.workspaces.ensureSessionHome({});
      await workspaces.utils.resync();
      workspaceId = result.workspaceId;
    }
    if (!preload) {
      if (deps.prompt && deps.offer && !offersTaken.has(deps.offer)) {
        // A fresh draft, so a half-written one is never overwritten.
        offersTaken.add(deps.offer);
        startDraftStore.setState(newStartDraft);
        const text = deps.prompt;
        updateDraft(`draft:${startDraftStore.state.id}`, (d) => ({
          ...d,
          text,
        }));
      } else if (deps.draft && deps.draft !== startDraftStore.state.id) {
        const saved = restoreSessionDraft(deps.draft);
        if (saved) startDraftStore.setState(() => saved);
      }
      prepareStartDraft(context.db, workspaceId);
    }
    return { workspaceId, draftId: startDraftStore.state.id };
  },
  component: SessionsNewRoute,
});
