import { AgentMode } from "@abacus-ai/contract/agent-types";
/**
 * The composer (spec 02 §8): a compound around the draft store. The bot pill
 * grows into a box on focus, text or attachments; the session box has two
 * rows; the mini (FullView) pill grows on focus. Submit routing is §8.3:
 * send (outbox admission), enqueue while busy, or blocked. Keyboard is
 * element-level, except Stop (`Mod+.`), the one global shortcut.
 */
import { Store, useSelector } from "@tanstack/react-store";
import {
  ArrowUp,
  AudioLines,
  FileText,
  Folder,
  Mic,
  Plug,
  Plus,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import {
  createContext,
  use,
  useId,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { useConnectivity } from "#renderer/components/connectivity";
import { SendError } from "#renderer/components/send-error";
import { Spinner } from "#renderer/components/spinner";
import { isNotFound } from "#renderer/data/ai";
import { isRpcError } from "#renderer/data/query-client";
import type { ComposerCommand } from "#renderer/lib/chat-commands";
import { cn } from "#renderer/lib/cn";
import {
  clearDraft,
  draftStore,
  draftRevision,
  restoreDraft,
  EMPTY_DRAFT,
  updateDraft,
  type Draft,
} from "#renderer/lib/continuity/composer-drafts";
import { documentSoundPlayer } from "#renderer/lib/document-sound";
import { failureText } from "#renderer/lib/error-text";
import { useMotionPreference } from "#renderer/lib/motion";
import { useSharedElementName } from "#renderer/lib/navigation/shared-element";
import { useAppContext } from "#renderer/lib/use-app-context";
import { useMediaQuery } from "#renderer/lib/use-media-query";
import {
  VOICE_ERROR_KEYS,
  type VoiceError,
  type VoiceState,
} from "#renderer/lib/voice/operation";
import { useConnectedDictation } from "#renderer/lib/voice/use-dictation";
import { useDictationDownload } from "#renderer/lib/voice/use-dictation-download";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "#renderer/ui/alert-dialog";
import { AttachmentGroup } from "#renderer/ui/attachment";
import { Button } from "#renderer/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "#renderer/ui/dropdown-menu";
import { Popover, PopoverContent } from "#renderer/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "#renderer/ui/tooltip";

import { useChatView } from "../kit/context";
import { messageMarkdown } from "../kit/message-actions";
import { composeReply, ReplyQuote } from "../kit/reply";
import {
  composerChildren,
  composerMorph,
  composerReveal,
  composerSurface,
} from "../motion";
import { routeSubmit } from "../runtime/send";
import {
  isBusy,
  questionPending,
  useBusy,
  useHost,
  useThreadStore,
} from "../store/selectors";
import { AttachmentChip } from "./attachment-chip";
import {
  addFiles,
  addDroppedFiles,
  addPaths,
  longPasteFile,
  removeAttachment,
  retryAttachment,
} from "./attachments";
import { ModeChip, ModelChip, type ModelChipHandle } from "./chips";
import { composerCommands } from "./commands";
import { ContextRing } from "./context-ring";
import { firstShown, useNextSuggestion } from "./next-suggestion";
import { OtherProviderNotice } from "./other-provider-notice";
import { setQueueEditing } from "./queue-editing";
import { TopModelHint } from "./top-model-hint";
import {
  matchCommand,
  TriggerMenu,
  triggerAt,
  type TriggerState,
} from "./triggers";
import { spokenCard } from "./voice-card";
import {
  useVoiceMode,
  VOICE_MODE_ERROR_KEYS,
  type VoiceModeState,
  type VoiceSent,
} from "./voice-mode";

/** The composer's max height before it scrolls (today's `COMPOSER_MAX_HEIGHT`). */
const COMPOSER_MAX_HEIGHT = 200;

/**
 * The surface's corner radius per shape (ComposerStates): the 48 px pill,
 * the bot's typing box and the session box. A `style`, never a class, so
 * motion's layout projection corrects it mid-morph instead of stretching it
 * with the surface's scale.
 */
export const SURFACE_RADIUS = { pill: 24, bot: 22, session: 20 } as const;

/**
 * Focus events that land on a collapsed pill's own buttons (+, Dictate,
 * Send/Stop) or in a menu one of them opens. Those buttons exist only in the
 * pill; expanding it renders them anew in the toolbar, so the press, the
 * menu or the keyboard focus would end on nothing. Such focus leaves the
 * pill as it is.
 */
const pillControlFocus = new WeakSet<Event>();

/**
 * A child of the surface that must keep its size while the surface morphs
 * (icons, chips, buttons, text): `layout="position"` lets motion counter the
 * surface's scale and slide the child into place, so only the surface
 * itself animates its shape. `pillControls` marks the pill-only button
 * groups (see `pillControlFocus`).
 */
const Still = ({
  layout,
  className,
  children,
  pillControls = false,
}: {
  layout: "position" | false;
  className?: string;
  children: ReactNode;
  pillControls?: boolean;
}) => (
  <motion.div
    layout={layout}
    data-layout="position"
    className={className}
    onFocus={
      pillControls
        ? (event: FocusEvent<HTMLDivElement>) =>
            pillControlFocus.add(event.nativeEvent)
        : undefined
    }
  >
    {children}
  </motion.div>
);

type ComposerState =
  | "resting"
  | "focused"
  | "typing"
  | "busy"
  | "blocked"
  | "dictating";

/** The dictation plumbing (`useConnectedDictation`), as the composer sees it. */
interface ComposerVoice {
  state: VoiceState;
  /** Why the last try stopped, while `state` is "error". */
  error: VoiceError | null;
  level: number;
  start(): Promise<void>;
  end(): Promise<void>;
  cancel(): void;
}

interface ComposerContextValue {
  threadId: string;
  draft: Draft;
  expanded: boolean;
  busy: boolean;
  state: ComposerState;
  submit(): void;
  stop(): void;
  cancelling: boolean;
  error: string | null;
  voice: ComposerVoice;
  /** Talk and listen, hands free (voice-mode.ts). */
  voiceMode: ReturnType<typeof useVoiceMode>;
  /** `layout` for the surface's children while it morphs (`Still`). */
  still: "position" | false;
}

const ComposerContext = createContext<ComposerContextValue | null>(null);
const useComposer = (): ComposerContextValue => {
  const value = use(ComposerContext);
  if (value == null)
    throw new Error("chat: a composer part rendered outside Composer.Root");
  return value;
};

const focusedThreads = new Store<ReadonlySet<string>>(new Set<string>());
/**
 * Chats whose voice mode is on: the input slot keeps their composer (and so
 * voice mode) shown under a permission card, so talking goes on through it.
 */
export const voiceThreads = new Store<ReadonlySet<string>>(new Set<string>());
/**
 * The toolbar popups that hold the box open while they are open (the model
 * menu, the + menu and its connectors panel), keyed `<menu>:<threadId>`.
 * Their content is portaled, so focus moving within it reads as leaving the
 * composer; without the hold the box would collapse and unmount the popup
 * under the press.
 */
type ComposerMenu = "model" | "attach";
const composerMenus = new Store<ReadonlySet<string>>(new Set<string>());
const setComposerMenu = (
  threadId: string,
  menu: ComposerMenu,
  open: boolean
): void => {
  const key = `${menu}:${threadId}`;
  composerMenus.setState((state) => {
    if (state.has(key) === open) return state;
    const next = new Set(state);
    if (open) next.add(key);
    else next.delete(key);
    return next;
  });
};
const menuHolds = (state: ReadonlySet<string>, threadId: string): boolean =>
  state.has(`model:${threadId}`) || state.has(`attach:${threadId}`);
const setThreadFocus = (threadId: string, focused: boolean): void => {
  focusedThreads.setState((state) => {
    if (state.has(threadId) === focused) return state;
    const next = new Set(state);
    if (focused) next.add(threadId);
    else next.delete(threadId);
    return next;
  });
};
/** The bot pill is expanded with focus or a non-empty draft (§8.7, 03 §16.3). */
export const useComposerExpanded = (threadId: string): boolean => {
  const focused = useSelector(focusedThreads, (state) => state.has(threadId));
  const drafted = useSelector(draftStore, (state) => {
    const draft = state[threadId];
    return (
      draft != null &&
      (draft.text !== "" ||
        draft.attachments.length > 0 ||
        draft.replyTo != null)
    );
  });
  const menu = useSelector(composerMenus, (state) =>
    menuHolds(state, threadId)
  );
  return focused || drafted || menu;
};

const Attachments = () => {
  const { threadId, draft } = useComposer();
  const { runtime, composer: config } = useChatView();
  const pref = useMotionPreference();
  const morph = composerMorph(pref, threadId);
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      {draft.attachments.length === 0 ? null : (
        <motion.div
          key="attachments"
          data-slot="composer-attachments"
          data-layout="position"
          className="w-full"
          layout={morph.layout ? "position" : false}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={composerReveal(pref)}
        >
          <AttachmentGroup
            className="scroll-fade-x gap-1.5 py-0.5"
            tabIndex={0}
          >
            {draft.attachments.map((attachment) => (
              <AttachmentChip
                key={attachment.id}
                attachment={attachment}
                host={runtime.host}
                root={config.attachmentsBase ?? null}
                onRemove={() => removeAttachment(threadId, attachment.id)}
                onRetry={() =>
                  void retryAttachment(
                    threadId,
                    attachment.id,
                    runtime.host,
                    config.attachmentContext
                  )
                }
              />
            ))}
          </AttachmentGroup>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

const Attach = () => {
  const { t } = useTranslation();
  const { runtime, composer: config } = useChatView();
  const { threadId, expanded } = useComposer();
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // null until first opened: nothing of the panel loads before it is asked for.
  const [connectors, setConnectors] = useState<boolean | null>(null);
  // The toolbar's + holds the box open while its menu or panel is open. The
  // pill's + never mounts in the box, so it holds nothing: its popups keep
  // the pill as it is (pillControlFocus).
  const open = menuOpen || connectors === true;
  useEffect(() => {
    if (!expanded) return;
    setComposerMenu(threadId, "attach", open);
    return () => setComposerMenu(threadId, "attach", false);
  }, [expanded, open, threadId]);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger
          render={
            <Button
              ref={button}
              variant="secondary"
              size="icon-lg"
              aria-label={t("chat.composer.attach")}
              className="size-9 shrink-0 rounded-full"
            />
          }
        >
          <Plus aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="top"
          align="start"
          className={runtime.host.pickLocalFiles ? "w-64" : undefined}
        >
          <DropdownMenuItem
            onClick={async () => {
              setError(null);
              try {
                if (runtime.host.pickLocalFiles) {
                  const files = await runtime.host.pickLocalFiles();
                  if (files?.length) {
                    if (!config.attachmentsBase && !runtime.host.uploadFile) {
                      setError(t("chat.composer.pasteUnavailable"));
                      return;
                    }
                    await addFiles(
                      threadId,
                      files,
                      runtime.host,
                      config.attachmentsBase,
                      config.attachmentContext
                    );
                  }
                  return;
                }
                const files = await runtime.host.pickFiles(
                  config.attachmentContext
                );
                if (files != null) addPaths(threadId, files);
              } catch (e) {
                setError(failureText(e));
              }
            }}
          >
            <FileText aria-hidden />
            {t(
              runtime.host.pickLocalFiles
                ? "web.files.uploadComputer"
                : "chat.composer.attachFiles"
            )}
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={async () => {
              setError(null);
              try {
                if (runtime.host.pickLocalFiles) {
                  const files = await runtime.host.pickLocalFiles(true);
                  if (files?.length)
                    await addFiles(
                      threadId,
                      files,
                      runtime.host,
                      config.attachmentsBase,
                      config.attachmentContext
                    );
                  return;
                }
                const folder = await runtime.host.pickFolder();
                if (folder != null) {
                  const count = await runtime.host
                    .folderCount?.(folder, config.attachmentContext)
                    .catch(() => undefined);
                  addPaths(threadId, [{ path: folder, kind: "folder", count }]);
                }
              } catch {
                setError(t("web.files.failed"));
              }
            }}
          >
            <Folder aria-hidden />
            {t(
              runtime.host.pickLocalFiles
                ? "web.files.uploadFolder"
                : "chat.composer.attachFolder"
            )}
          </DropdownMenuItem>
          {runtime.host.pickVmFiles && (
            <DropdownMenuItem
              onClick={async () => {
                setError(null);
                try {
                  const files = await runtime.host.pickVmFiles!();
                  if (files)
                    addPaths(
                      threadId,
                      files.map((file) => ({ ...file, source: "vm" }))
                    );
                } catch {
                  setError(t("web.files.failed"));
                }
              }}
            >
              <FileText aria-hidden />
              {t("web.files.vmFiles")}
            </DropdownMenuItem>
          )}
          {config.connectors && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => setConnectors(true)}>
                <Plug aria-hidden />
                {t("chat.composer.addConnectors")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {config.connectors && connectors != null && (
        <>
          <Popover open={connectors} onOpenChange={setConnectors}>
            <PopoverContent
              anchor={button}
              side="top"
              align="start"
              className="w-80 gap-1 p-1.5"
            >
              {config.connectors.panel}
            </PopoverContent>
          </Popover>
          {config.connectors.overlay}
        </>
      )}
    </>
  );
};

const Dictate = () => {
  const { t } = useTranslation();
  const { voice, voiceMode } = useComposer();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={t("chat.composer.dictate")}
            disabled={
              voice.state === "starting" ||
              voice.state === "transcribing" ||
              // One user of the microphone at a time.
              voiceMode.state !== "off"
            }
            onClick={() => void voice.start()}
            className="size-9 rounded-full"
          />
        }
      >
        <Mic aria-hidden />
      </TooltipTrigger>
      <TooltipContent>
        {t(
          voice.state === "error" && voice.error != null
            ? VOICE_ERROR_KEYS[voice.error]
            : "chat.composer.dictate"
        )}
      </TooltipContent>
    </Tooltip>
  );
};

/** `m:ss` for the dictation timer. */
export const formatElapsed = (seconds: number): string =>
  `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

const ELAPSED_TICK_MS = 1000;

/** Seconds since the row mounted (recording started), ticking once a second. */
const Elapsed = () => {
  const { t } = useTranslation();
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(started);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ELAPSED_TICK_MS);
    return () => clearInterval(id);
  }, []);
  return (
    <span
      role="timer"
      aria-label={t("chat.composer.recordingTime")}
      data-slot="composer-elapsed"
      className="text-muted-foreground shrink-0 text-[13px] tabular-nums"
    >
      {formatElapsed(Math.max(0, Math.floor((now - started) / 1000)))}
    </span>
  );
};

/**
 * The waveform (ComposerStates "Dictating"): seven 3 px bars. Live, each bar
 * scales with the recorder's level through its own weight, so the shape
 * breathes with the voice; without a level source (the gallery preview, a
 * reply being spoken) a CSS keyframe sways them. Reduced motion holds them
 * still (chat.css). The bars take the text colour: `className` sets it.
 */
const WAVE_WEIGHTS = [0.4, 0.7, 1, 0.55, 0.85, 0.3, 0.65] as const;
const WAVE_REST = 0.3;
const Waveform = ({
  level,
  live,
  className,
}: {
  level: number;
  live: boolean;
  className?: string;
}) => {
  const pref = useMotionPreference();
  const quiet = pref === "reduced";
  return (
    <span
      aria-hidden
      data-slot="composer-wave"
      data-live={live ? "" : undefined}
      data-motion={pref}
      className={cn(
        "text-foreground flex h-[26px] min-w-0 flex-1 items-center gap-[3px]",
        className
      )}
    >
      {WAVE_WEIGHTS.map((weight, index) => (
        <span
          key={index}
          className="block h-full w-[3px] origin-center rounded-[2px] bg-current"
          style={{
            transform: `scaleY(${(quiet || !live
              ? WAVE_REST + weight * 0.5
              : WAVE_REST +
                Math.min(1, Math.max(0, level)) * weight * (1 - WAVE_REST)
            ).toFixed(2)})`,
            ...(live || quiet ? {} : { animationDelay: `${index * -140}ms` }),
          }}
        />
      ))}
    </span>
  );
};

/**
 * The pill's content while dictating: a red dot, the live waveform, the
 * elapsed time and Stop in the send slot. Starting and transcribing show a
 * spinner with their line instead. Escape (the composer root) cancels.
 */
const DictationRow = ({ preview }: { preview: boolean }) => {
  const { t } = useTranslation();
  const { voice, still } = useComposer();
  const state: VoiceState = preview ? "recording" : voice.state;
  if (state === "starting" || state === "transcribing")
    return (
      <Still
        layout={still}
        className="text-muted-foreground flex min-h-9 min-w-0 flex-1 items-center gap-3 ps-2 text-sm"
      >
        <Spinner aria-hidden />
        <span role="status" data-slot="composer-dictation" data-state={state}>
          {t(
            state === "starting"
              ? "chat.composer.dictationStarting"
              : "chat.composer.transcribing"
          )}
        </span>
      </Still>
    );
  return (
    <>
      <Still
        layout={still}
        className="flex min-h-9 min-w-0 flex-1 items-center gap-3 ps-2"
      >
        <span
          aria-hidden
          className="bg-destructive size-2 shrink-0 rounded-full"
        />
        <span
          role="status"
          className="sr-only"
          data-slot="composer-dictation"
          data-state="recording"
        >
          {t("chat.composer.listening")}
        </span>
        <Waveform level={voice.level} live={!preview} />
        <Elapsed />
      </Still>
      <Still layout={still} className="flex shrink-0">
        <Button
          size="icon-lg"
          autoFocus
          aria-label={t("chat.composer.stopDictation")}
          className="bg-foreground text-background hover:bg-foreground/90 concentric size-(--composer-button-size)"
          onClick={() => void voice.end()}
        >
          <span aria-hidden className="size-2.5 rounded-[2px] bg-current" />
        </Button>
      </Still>
    </>
  );
};

/**
 * Under the box while a dictation model downloads: what is getting ready and
 * how far along, that a clip meanwhile ran in quick mode, then "ready".
 */
const DictationDownload = () => {
  const { t, i18n } = useTranslation();
  const view = useDictationDownload();
  if (view == null) return null;
  let language: string | null = null;
  if (view.language != null) {
    try {
      language =
        new Intl.DisplayNames([i18n.resolvedLanguage ?? "en"], {
          type: "language",
        }).of(view.language) ?? null;
    } catch {
      language = null;
    }
  }
  const line =
    view.kind === "ready"
      ? language == null
        ? t("chat.composer.dictationReady")
        : t("chat.composer.dictationReadyFor", { language })
      : language == null
        ? t("chat.composer.dictationDownloading", { percent: view.percent })
        : t("chat.composer.dictationDownloadingFor", {
            language,
            percent: view.percent,
          });
  return (
    <p
      role="status"
      data-slot="composer-dictation-download"
      data-state={view.kind}
      className="text-muted-foreground px-4 pt-2 text-xs"
    >
      {line}
      {view.kind === "downloading" && view.quick
        ? ` ${t("chat.composer.dictationQuickMode")}`
        : null}
    </p>
  );
};

/** Under the box after a dictation that stopped: why, until the next try. */
const DictationError = () => {
  const { t } = useTranslation();
  const { voice } = useComposer();
  if (voice.state !== "error" || voice.error == null) return null;
  return (
    <p
      role="alert"
      data-slot="composer-dictation-error"
      className="text-destructive px-4 pt-2 text-xs"
    >
      {t(VOICE_ERROR_KEYS[voice.error])}
    </p>
  );
};

/** Voice mode on and off: talk with the chat and hear it answer. */
let voiceDisclosureSeen = false;
const VoiceModeButton = () => {
  const [disclose, setDisclose] = useState(false);
  const { t } = useTranslation();
  const { voiceMode, voice } = useComposer();
  const on = voiceMode.state !== "off";
  // A new chat's makes the chat first: its first send opens another page.
  if (!voiceMode.available) return null;
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant={on ? "secondary" : "ghost"}
              size="icon-lg"
              aria-label={t(
                on
                  ? "chat.composer.voiceMode.stop"
                  : "chat.composer.voiceMode.start"
              )}
              aria-pressed={on}
              data-slot="voice-mode-button"
              disabled={
                voice.state === "recording" || voice.state === "starting"
              }
              onClick={() => {
                if (on) voiceMode.stop();
                else if (voiceDisclosureSeen) voiceMode.start();
                else setDisclose(true);
              }}
              className="size-9 rounded-full"
            />
          }
        >
          <AudioLines aria-hidden />
        </TooltipTrigger>
        <TooltipContent>
          {t(
            on
              ? "chat.composer.voiceMode.stop"
              : "chat.composer.voiceMode.start"
          )}
        </TooltipContent>
      </Tooltip>
      <AlertDialog open={disclose} onOpenChange={setDisclose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("chat.composer.voiceMode.start")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("phase5.settings.voiceCloudHearingDetail")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus>
              {t("common.cancel")}
            </AlertDialogCancel>
            <Button
              onClick={() => {
                voiceDisclosureSeen = true;
                setDisclose(false);
                voiceMode.start();
              }}
            >
              {t("chat.composer.voiceMode.start")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

/**
 * What voice mode is doing, at a glance: the microphone's live waveform
 * while it listens (faint) and hears the user (full), a spinner while the
 * reply is on its way, and the accent's waveform swaying while it speaks.
 */
const VoiceModeSign = ({
  state,
  level,
}: {
  state: VoiceModeState;
  level: number;
}) => (
  <span
    aria-hidden
    data-slot="voice-mode-sign"
    className="flex h-[26px] w-[46px] shrink-0 items-center justify-center"
  >
    {state === "listening" || state === "hearing" ? (
      <Waveform
        level={level}
        live
        className={state === "listening" ? "text-muted-foreground" : undefined}
      />
    ) : state === "speaking" ? (
      <Waveform level={0} live={false} className="text-primary" />
    ) : (
      <Spinner className="size-5" />
    )}
  </span>
);

/** Under the box in voice mode: what it is doing now, a way to cut the reply short, and what went wrong. */
const VoiceModeBar = () => {
  const { t } = useTranslation();
  const { voiceMode } = useComposer();
  const error =
    voiceMode.error == null ? null : (
      <p
        role="alert"
        data-slot="voice-mode-error"
        className="text-destructive px-4 pt-2 text-xs"
      >
        {t(VOICE_MODE_ERROR_KEYS[voiceMode.error])}
      </p>
    );
  if (voiceMode.state === "off") return error;
  return (
    <>
      <div
        role="status"
        data-slot="voice-mode-bar"
        data-state={voiceMode.state}
        className="text-muted-foreground flex min-h-9 items-center gap-3 px-4 pt-2 text-sm"
      >
        <VoiceModeSign state={voiceMode.state} level={voiceMode.level} />
        <span
          data-slot="voice-mode-words"
          className={cn(
            "line-clamp-2 flex-1",
            voiceMode.state === "hearing" && "text-foreground"
          )}
        >
          {(voiceMode.state === "hearing" || voiceMode.state === "thinking") &&
          voiceMode.words != null
            ? voiceMode.words
            : voiceMode.state === "starting" && voiceMode.progress != null
              ? t("chat.composer.voiceMode.downloading", {
                  percent: voiceMode.progress,
                })
              : t(`chat.composer.voiceMode.${voiceMode.state}`)}
        </span>
        {voiceMode.state === "speaking" || voiceMode.state === "thinking" ? (
          <Button size="sm" variant="ghost" onClick={voiceMode.interrupt}>
            {t("chat.composer.voiceMode.interrupt")}
          </Button>
        ) : null}
      </div>
      {error}
    </>
  );
};

const SendOrStop = () => {
  const { t } = useTranslation();
  const { skin, composer: config } = useChatView();
  const { draft, busy, submit, stop, cancelling, voiceMode } = useComposer();
  const hasText = draft.text.trim() !== "" || draft.attachments.length > 0;
  // Voice mode sends by voice and stops from its bar: the button shows only for typed words.
  if (voiceMode.state !== "off" && !hasText) return null;
  if (busy && !hasText)
    return (
      <Button
        size="icon-lg"
        aria-label={t("chat.composer.stop")}
        className="bg-foreground text-background hover:bg-foreground/90 concentric size-(--composer-button-size)"
        onClick={stop}
        disabled={cancelling}
      >
        {cancelling ? (
          <Spinner aria-hidden />
        ) : (
          <span aria-hidden className="size-2.5 rounded-[2px] bg-current" />
        )}
      </Button>
    );
  return (
    <Button
      size="icon-lg"
      data-slot="composer-send"
      aria-label={busy ? t("chat.composer.queue") : t("chat.composer.send")}
      disabled={config.pending || !hasText || config.blocked === "loading"}
      aria-disabled={!!config.blocked}
      className={cn(
        "concentric size-(--composer-button-size)",
        skin === "bot" &&
          hasText &&
          "bg-[var(--bot-accent,var(--primary))] text-[var(--bot-accent-foreground,var(--primary-foreground))]",
        (!hasText || !!config.blocked) && "bg-secondary text-muted-foreground"
      )}
      onClick={submit}
    >
      {config.pending ? <Spinner aria-hidden /> : <ArrowUp aria-hidden />}
    </Button>
  );
};

/** The whole thread composer the chat view places in its input slot. */
export const ThreadComposer = () => {
  const { t } = useTranslation();
  const view = useChatView();
  const { session, threadId, skin, composer: config, runtime } = view;
  const draft = useSelector(
    draftStore,
    (state) => state[threadId] ?? EMPTY_DRAFT
  );
  const busy = useBusy(session, config.turnBusy === true);
  const hydrated = useHost(session, (state) => state.ready);
  const gone = useHost(session, (state) => state.notFound);
  const cancelling = useHost(session, (state) => state.cancelling);
  const question = useThreadStore(session, questionPending);
  const liveMode = useThreadStore(
    session,
    (state) => state.agent?.mode ?? null
  );
  const incarnation = useThreadStore(session, (state) => state.incarnation);
  const queue = useThreadStore(session, (state) => state.queue);
  const liveSkills = useThreadStore(session, (state) => state.skills);
  const skills =
    liveSkills.length > 0 ? liveSkills : (config.skillsBaseline ?? []);
  const focused = useSelector(focusedThreads, (state) => state.has(threadId));
  const setFocused = (value: boolean): void => setThreadFocus(threadId, value);
  const menuHeld = useSelector(composerMenus, (state) =>
    menuHolds(state, threadId)
  );
  useEffect(
    () => () => {
      setThreadFocus(threadId, false);
      setComposerMenu(threadId, "model", false);
      setComposerMenu(threadId, "attach", false);
    },
    [threadId]
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const modelChip = useRef<ModelChipHandle>(null);

  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trigger, setTrigger] = useState<TriggerState | null>(() =>
    triggerAt(draft.text, draft.text.length, {
      mentions: config.mentions != null,
      skills: true,
    })
  );
  const field = useRef<HTMLTextAreaElement>(null);
  const submitting = useRef(false);
  const { transport } = useAppContext();
  // Offline, typing still works: what is sent waits for the connection.
  const offline = useConnectivity().state === "offline";
  const suggestion = useNextSuggestion({
    session,
    threadId,
    suggest: config.suggestNext,
    // A queued message starts the next turn at once. (Busy can lag the
    // run's end, so it only hides it.)
    blocked: queue.length > 0 || offline || config.readOnly != null || gone,
  });
  const suggesting =
    suggestion.text != null &&
    draft.text === "" &&
    draft.attachments.length === 0 &&
    draft.replyTo == null &&
    !busy &&
    !offline;
  // Counted once, when it is first on screen (not again on a chat's return).
  useEffect(() => {
    if (!suggesting || suggestion.key == null || !firstShown(suggestion.key))
      return;
    void transport.client.system
      .funnelStep({ step: "suggest_shown" })
      .catch(() => undefined);
  }, [suggesting, suggestion.key, transport]);
  useEffect(() => {
    const saved = draftStore.state[threadId];
    if (field.current && saved) {
      field.current.setSelectionRange(
        saved.selectionStart ?? saved.text.length,
        saved.selectionEnd ?? saved.text.length
      );
      field.current.scrollTop = saved.scrollTop ?? 0;
    }
  }, [threadId]);
  const pref = useMotionPreference();
  const fieldId = useId();

  const voice: ComposerVoice = useConnectedDictation(threadId, (text) => {
    updateDraft(threadId, (current) => ({
      ...current,
      text: `${current.text}${current.text ? " " : ""}${text}`,
    }));
  });
  // Dictation (ComposerStates "Dictating"): the host's preview flag or a
  // live recording swaps the surface's content for the dictation row, in
  // the pill shape whatever the skin; the text area returns on stop.
  const listening =
    config.dictating === true ||
    voice.state === "starting" ||
    voice.state === "recording" ||
    voice.state === "transcribing";

  const hasDraft =
    draft.text !== "" || draft.attachments.length > 0 || draft.replyTo != null;
  const expanded = listening
    ? false
    : config.mode === "full" && skin === "session"
      ? true
      : focused || hasDraft || menuOpen || menuHeld;
  const state: ComposerState =
    config.readOnly != null
      ? "blocked"
      : listening
        ? "dictating"
        : busy
          ? "busy"
          : draft.text !== ""
            ? "typing"
            : focused
              ? "focused"
              : "resting";

  const [modePicks, setModePicks] = useState(0);
  const [modelPicks, setModelPicks] = useState(0);
  useEffect(() => {
    if (modelPicks > 0) modelChip.current?.openMenu();
  }, [modelPicks]);
  const commands = [
    ...composerCommands(t, {
      ...(config.onNewChat != null ? { newChat: config.onNewChat } : {}),
      ...(config.model != null
        ? { chooseModel: () => setModelPicks((picks) => picks + 1) }
        : {}),
      ...(config.showModeChip
        ? {
            plan: () => {
              if (config.setMode != null)
                return config.setMode(AgentMode.PlanMode);
              updateDraft(threadId, (current) => ({
                ...current,
                mode: AgentMode.PlanMode,
              }));
            },
            chooseMode: () => setModePicks((picks) => picks + 1),
          }
        : {}),
      copyLast: () => {
        const last = session.hostStore.state.messages.findLast(
          (message) => message.role === "assistant"
        );
        if (last == null) return;
        return navigator.clipboard.writeText(messageMarkdown(last));
      },
      help: () => {
        setText("/", 1);
        field.current?.focus();
      },
    }),
    ...(config.commands ?? []),
  ];
  const runCommand = (command: ComposerCommand, value: string): void => {
    setError(null);
    setTrigger(null);
    updateDraft(threadId, (current) => ({ ...current, text: "" }));
    void Promise.resolve()
      .then(() => command.run?.(value))
      .catch(() => setError(t("chat.composer.commandFailed")));
  };

  /** Where a send goes: one rule for typed and spoken words. */
  const routeOf = (
    text: string,
    attachments: typeof draft.attachments,
    now: { busy: boolean; question: boolean; hydrated: boolean }
  ) =>
    routeSubmit({
      text,
      attachments,
      busy: now.busy,
      readOnly: config.readOnly != null || gone,
      questionPending: now.question,
      preStart: config.preStart === true,
      hydrated: now.hydrated || config.preStart === true,
      ...((draft.mode ?? config.defaultMode) != null
        ? { mode: draft.mode ?? config.defaultMode }
        : {}),
      ...(draft.model != null ? { model: draft.model } : {}),
      ...(config.fixedMode != null ? { fixedMode: config.fixedMode } : {}),
    });

  const submit = (): void => {
    if (submitting.current || config.pending) return;
    const typed =
      config.readOnly == null && draft.attachments.length === 0
        ? matchCommand(draft.text, commands)
        : null;
    if (typed?.command.valueRequired === true && typed.value === "") return;
    if (typed?.command.run != null) {
      runCommand(typed.command, typed.value);
      return;
    }
    if (config.blocked) {
      if (config.model != null) modelChip.current?.requestModel();
      else config.onBlocked?.();
      return;
    }
    const route = routeOf(
      typed?.command.expand?.(typed.value) ?? draft.text,
      draft.attachments,
      { busy, question, hydrated }
    );
    const composed =
      "text" in route
        ? composeReply(route.text, draft.replyTo, view.authorName)
        : null;
    setError(null);
    const playSent = () =>
      documentSoundPlayer().play("sent", { threadId, botId: config.botId });
    switch (route.kind) {
      case "noop":
        return;
      case "blocked":
        if (route.reason === "uploading")
          setError(t("chat.composer.uploading"));
        if (route.reason === "attachment-error")
          setError(t("web.files.failedBeforeSend"));
        return;
      case "enqueue": {
        const saved = draft;
        clearDraft(threadId);
        const clearedRevision = draftRevision(threadId);
        runtime.queue
          .enqueue(threadId, composed!.text, composed!.userText)
          .then(playSent)
          .catch(() => {
            restoreDraft(threadId, clearedRevision, saved);
            setError(t("chat.composer.queueFailed"));
          });
        return;
      }
      case "send": {
        const saved = draft;
        if (!config.onSubmitEnvelope) clearDraft(threadId);
        const clearedRevision = draftRevision(threadId);
        const restore = (message: string) => {
          restoreDraft(threadId, clearedRevision, saved);
          setError(message);
        };
        void config.history?.add(route.text).catch(() => {});
        historyIndex.current = -1;
        submitting.current = config.onSubmitEnvelope != null;
        const admission = config.onSubmitEnvelope
          ? config
              .onSubmitEnvelope({
                runId: crypto.randomUUID(),
                messageId: crypto.randomUUID(),
                parts: [{ type: "text", content: composed!.text }],
                userText: composed!.userText,
                forwardedProps: {
                  ...route.forwardedProps,
                  model: config.model?.value ?? null,
                },
              })
              .then(() => ({ kind: "started" as const }))
          : session.submit(
              composed!.text,
              route.forwardedProps,
              composed!.userText
            );
        admission
          .then((result) => {
            if (result.kind === "rejected")
              restore(t("chat.composer.rejected"));
            else if (result.kind === "stale")
              restoreDraft(threadId, clearedRevision, saved);
            else if (result.kind === "started" || result.kind === "queued") {
              playSent();
              if (
                config.onSubmitEnvelope &&
                draftRevision(threadId) === clearedRevision
              )
                clearDraft(threadId);
              config.onFirstSend?.(route.text);
            }
          })
          .catch((thrown: unknown) => {
            if (config.onSubmitEnvelope) return;
            if (isRpcError(thrown) && thrown.code === "CONFLICT") {
              void runtime.queue
                .enqueue(threadId, composed!.text, composed!.userText)
                .then(playSent)
                .catch(() => restore(t("chat.composer.queueFailed")));
              return;
            }
            if (isNotFound(thrown)) {
              restore(t("chat.composer.gone"));
              return;
            }
            restore(t("chat.composer.notReady"));
          })
          .finally(() => {
            submitting.current = false;
          });
        return;
      }
    }
  };
  const stop = (): void => void session.cancel().catch(() => {});

  // A model handoff can only start work. Cards have a separate user-only path.
  const sendVoice = async (text: string): Promise<VoiceSent> => {
    const host = session.hostStore.state;
    const store = host.store.state;
    if (store.permissions.items.length) return { kind: "not-sent" };
    if (config.blocked) return { kind: "not-sent" };
    const route = routeOf(text, [], {
      // The live store only: the turn column comes from the last render and
      // lags a run that has just ended.
      busy: isBusy({
        turnBusy: false,
        activeRun: store.runs.active != null,
        outbox: host.outbox.length,
      }),
      question: false,
      hydrated: host.ready,
    });
    if (route.kind !== "send") return { kind: "not-sent" };
    // The talker's hand-off: the work agent works as for a typed message
    // (nobody hears its reply; the talker says the outcome).
    const sent = session.submitTracked(route.text, route.forwardedProps);
    const result = await sent.result.catch(() => null);
    // Started, or not confirmed yet (it is retried under the same ids): the
    // turn follows it. Anything else never went.
    return result?.kind === "started" ||
      result?.kind === "unconfirmed" ||
      result?.kind === "reconcile"
      ? { kind: "started", messageId: sent.messageId, runId: sent.runId }
      : { kind: "not-sent" };
  };
  const voiceMode = useVoiceMode({
    session,
    threadId,
    transport: config.onSubmitEnvelope == null ? transport : null,
    begin: config.onStartVoice,
    send: sendVoice,
    // The talker's steer during a run: queued as typing during it would be.
    steer: (text) =>
      runtime.queue
        .enqueue(threadId, text, undefined)
        .then(() => true)
        .catch(() => false),
    decide: async (key, text) => {
      const { items, answering } =
        session.hostStore.state.store.state.permissions;
      const card = items[0];
      const current = spokenCard(items);
      if (
        !card ||
        answering[card.id] != null ||
        current?.key !== key ||
        config.readOnly != null ||
        gone
      )
        return false;
      const decision = current.answer(text);
      if (!decision) return false;
      return runtime
        .respondPermission(threadId, card, decision)
        .then(() => true)
        .catch(() => false);
    },
  });
  const voiceOn = voiceMode.state !== "off";
  useEffect(() => {
    const set = (on: boolean) =>
      voiceThreads.setState((state) => {
        if (state.has(threadId) === on) return state;
        const next = new Set(state);
        if (on) next.add(threadId);
        else next.delete(threadId);
        return next;
      });
    set(voiceOn);
    return () => set(false);
  }, [threadId, voiceOn]);

  const setText = (text: string, caret: number | null) => {
    setError(null);
    updateDraft(threadId, (current) => ({ ...current, text }));
    setTrigger(
      caret == null
        ? null
        : triggerAt(text, caret, {
            mentions: config.mentions != null,
            skills: true,
          })
    );
  };

  const historyIndex = useRef(-1);
  const historyItems = useRef<string[]>([]);
  const historyStash = useRef("");
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (config.pending) {
      event.preventDefault();
      return;
    }
    if (event.nativeEvent.isComposing) return;
    const mod = event.metaKey || event.ctrlKey;
    if (suggesting && suggestion.text != null) {
      const tab =
        event.key === "Tab" && !event.shiftKey && !mod && !event.altKey;
      const arrow =
        event.key === "ArrowRight" && !event.shiftKey && !mod && !event.altKey;
      if (tab || arrow) {
        event.preventDefault();
        const text = suggestion.text;
        setText(text, text.length);
        suggestion.clear();
        requestAnimationFrame(() =>
          field.current?.setSelectionRange(text.length, text.length)
        );
        void transport.client.system
          .funnelStep({
            step: "suggest_accepted",
            detail: tab ? "tab" : "arrow",
          })
          .catch(() => undefined);
        return;
      }
      if (event.key === "Escape") {
        // Only the suggestion goes: focus and a quoted reply stay.
        event.preventDefault();
        suggestion.clear();
        return;
      }
    }
    if (event.key === "Enter" && (mod || !event.shiftKey)) {
      // An open trigger menu with options handles Enter itself (capture
      // listener); one with no options must not turn Enter into a newline.
      event.preventDefault();
      submit();
      return;
    }
    if (event.key === "ArrowUp" && draft.text === "" && queue.length > 0) {
      event.preventDefault();
      setQueueEditing(threadId, queue.at(-1)!.id);
      return;
    }
    if (
      config.history &&
      queue.length === 0 &&
      (event.key === "ArrowUp" || event.key === "ArrowDown")
    ) {
      const field = event.currentTarget;
      const collapsed = field.selectionStart === field.selectionEnd;
      const up = event.key === "ArrowUp";
      const browsing = historyIndex.current >= 0;
      // Up from the first line (start when not browsing), Down only from the
      // end of the text while browsing; otherwise the arrows move the caret.
      const caret = field.selectionStart;
      const firstLine = !field.value.slice(0, caret).includes("\n");
      if (
        !collapsed ||
        (up && (browsing ? !firstLine : caret !== 0)) ||
        (!up && (!browsing || caret !== field.value.length))
      )
        return;
      event.preventDefault();
      void config.history.list().then((items) => {
        const next = Math.min(
          items.length - 1,
          historyIndex.current + (up ? 1 : -1)
        );
        if (next < 0 && !up) {
          historyIndex.current = -1;
          setText(historyStash.current, null);
          return;
        }
        if (next < 0) return;
        if (historyIndex.current < 0) historyStash.current = draft.text;
        historyIndex.current = next;
        historyItems.current = items;
        // The list is newest first: Up walks toward older entries.
        setText(items[next] ?? "", null);
      });
      return;
    }
    if (event.key === "Escape") {
      if (trigger != null) {
        event.preventDefault();
        setTrigger(null);
        return;
      }
      if (draft.replyTo) {
        event.preventDefault();
        updateDraft(threadId, (current) => ({
          ...current,
          replyTo: undefined,
        }));
        return;
      }
      event.currentTarget.blur();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (config.pending) {
      event.preventDefault();
      return;
    }
    const files = [...event.clipboardData.files];
    // Very long text is attached as a file, where there is a place to save it.
    const long =
      files.length === 0 &&
      (runtime.host.uploadFile != null || config.attachmentsBase != null)
        ? longPasteFile(event.clipboardData.getData("text/plain"))
        : null;
    if (long != null) files.push(long);
    if (files.length === 0) return;
    event.preventDefault();
    void addFiles(
      threadId,
      files,
      runtime.host,
      config.attachmentsBase,
      config.attachmentContext
    );
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    setDragging(false);
    if (config.pending) {
      event.preventDefault();
      return;
    }
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    const transfer = event.dataTransfer;
    void (
      runtime.host.uploadFile
        ? addDroppedFiles(
            threadId,
            transfer,
            runtime.host,
            config.attachmentsBase,
            config.attachmentContext
          )
        : addFiles(
            threadId,
            [...transfer.files],
            runtime.host,
            config.attachmentsBase,
            config.attachmentContext
          )
    ).catch(() => setError(t("web.files.uploadFailed")));
  };

  // The 800 px band and phones (chat-kit W800): the model chip is an icon
  // button. So too in any composer squeezed under 560 px (a side panel beside
  // the chat in a wide window), or Dictate and Send fall off its edge.
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [cramped, setCramped] = useState(false);
  useEffect(() => {
    if (!box) return;
    const observer = new ResizeObserver(() => {
      const width = box.clientWidth;
      if (width > 0) setCramped(width < 560);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
  const narrow = useMediaQuery("(max-width: 899px)") || cramped;
  // Cross-route morph (shared-element.ts): the surface is `composer` on the
  // pages whose composers pair up. Unconditional: it sits above the early
  // returns, and a read-only page carries no name (nothing to morph into).
  const sharedStyle = useSharedElementName(
    config.sharedElement && config.readOnly == null && !gone
      ? "composer"
      : null,
    "composer"
  );

  if (config.readOnly != null || gone)
    return (
      <div
        className="text-muted-foreground flex min-h-13 items-center gap-3 rounded-[20px] bg-[var(--chat-surface-2)] px-4 py-3 text-sm"
        data-slot="composer-readonly"
        role="status"
      >
        <span className="flex-1">
          {config.readOnly?.reason ?? t("chat.composer.gone")}
        </span>
        {config.readOnly?.action}
      </div>
    );

  const placeholder = offline
    ? t("chat.composer.offline")
    : suggesting
      ? t("chat.composer.suggestion", { text: suggestion.text })
      : busy
        ? skin === "bot"
          ? t("chat.composer.busyBot")
          : t("chat.composer.busySession")
        : config.mode === "mini" && !expanded
          ? t("chat.composer.mini")
          : config.placeholder;

  const surfaceTransition = composerSurface(pref);
  const childFade = composerChildren(pref);
  const morph = composerMorph(pref, threadId);
  const reveal = composerReveal(pref);
  const still = morph.layout ? ("position" as const) : false;
  const radius = expanded
    ? skin === "session"
      ? SURFACE_RADIUS.session
      : SURFACE_RADIUS.bot
    : SURFACE_RADIUS.pill;

  const value: ComposerContextValue = {
    threadId,
    draft,
    expanded,
    busy,
    state,
    submit,
    stop,
    cancelling,
    error,
    voice,
    voiceMode,
    still,
  };
  const mode = config.showModeChip ? (
    <ModeChip
      key={modePicks}
      defaultOpen={modePicks > 0}
      availableModes={config.availableModes}
      value={liveMode}
      draft={draft.mode ?? config.defaultMode}
      live={incarnation != null}
      onDraft={(next: AgentMode) =>
        updateDraft(threadId, (current) => ({ ...current, mode: next }))
      }
      {...(config.setMode != null ? { setMode: config.setMode } : {})}
      onOpenChange={setMenuOpen}
      onRevert={() => setError(t("chat.composer.modeFailed"))}
    />
  ) : null;
  const model =
    config.model != null ? (
      <ModelChip
        binding={config.model}
        ref={modelChip}
        compact={narrow}
        onOpenChange={(open) => setComposerMenu(threadId, "model", open)}
      />
    ) : null;

  return (
    <ComposerContext value={value}>
      <div
        ref={setBox}
        className="flex flex-col"
        data-slot="composer"

        data-state={state}
        aria-busy={config.pending || undefined}
        data-expanded={expanded ? "" : undefined}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.defaultPrevented) return;
          // Escape cancels a dictation, then the reply, from anywhere in the
          // composer, but not from a portaled popover (a chip menu, a
          // tooltip) closing itself.
          if (listening && config.dictating !== true) {
            event.preventDefault();
            voice.cancel();
            return;
          }
          if (
            draft.replyTo &&
            event.currentTarget.contains(event.target as Node)
          ) {
            event.preventDefault();
            updateDraft(threadId, (current) => ({
              ...current,
              replyTo: undefined,
            }));
          }
        }}
        // Bubble phase, so the pill's button groups mark their focus first.
        onFocus={(event) => {
          if (!pillControlFocus.has(event.nativeEvent)) setFocused(true);
        }}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setFocused(false);
        }}
      >
        {trigger != null ? (
          <TriggerMenu
            trigger={trigger}
            field={field}
            commands={config.readOnly == null ? commands : []}
            skills={skills}
            mentions={config.mentions}
            onCommand={(command) => {
              if (command.run != null) runCommand(command, "");
              else {
                setText(`/${command.name}`, null);
                field.current?.focus();
              }
            }}
            onPick={(insert) => {
              const next =
                draft.text.slice(0, trigger.start) +
                insert +
                draft.text.slice(trigger.end);
              setText(next, null);
              field.current?.focus();
            }}
            onClose={() => setTrigger(null)}
          />
        ) : null}
        {!config.preStart && <SendError error={error} reserve={false} />}
        {view.slots.composerNotice}
        {/* One model line at a time: the two are for different plans anyway. */}
        {config.model?.otherProvider != null ? (
          <OtherProviderNotice
            key={threadId}
            threadId={threadId}
            notice={config.model.otherProvider}
          />
        ) : config.model?.topModels != null ? (
          <TopModelHint
            key={threadId}
            threadId={threadId}
            tier={config.model.topModels.tier}
          />
        ) : null}
        <label htmlFor={fieldId} className="sr-only">
          {config.placeholder}
        </label>
        {view.slots.composerTasks != null ? (
          // The tab rises from the box's top edge: centred, inset past the
          // box's rounded corners, one px under the box so no seam shows.
          <div
            data-slot="composer-tab"
            className="phone:mx-0 relative z-20 mx-3 -mb-px empty:hidden"
          >
            {view.slots.composerTasks}
          </div>
        ) : null}
        <motion.div
          {...morph}
          transition={surfaceTransition}
          onDragOver={(event: DragEvent<HTMLDivElement>) => {
            if (event.dataTransfer.types.includes("Files")) {
              event.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            )
              setDragging(false);
          }}
          onDrop={onDrop}
          style={
            {
              ...sharedStyle,
              borderRadius: radius,
              "--composer-radius": `${radius}px`,
              "--composer-inset": expanded ? "8px" : "6px",
            } as CSSProperties
          }
          data-dragging={dragging || undefined}
          data-slot="composer-surface"
          data-layout={morph.layout ? "layout" : undefined}
          data-radius={radius}
          className={cn(
            // `overflow-clip`: while the surface morphs, motion projects it
            // with a transform, and the clip follows that visual box, so a
            // revealed row (reply, attachments, the toolbar) is uncovered by
            // the surface rather than drawn ahead of it. Clip, not hidden:
            // no scroll container, so focus never scrolls the surface.
            "relative z-10 flex flex-col overflow-clip bg-[var(--chat-surface)]",
            dragging && "ring-primary/40 ring-2",
            // ComposerStates: the pill is 48 px; the typing box is the text
            // area over the toolbar row with 8 px under it, nothing else.
            expanded
              ? "gap-2 ps-3 pe-2 pt-3 pb-2"
              : "min-h-(--composer-pill-h) flex-row items-center gap-2 px-(--composer-inset)",
            // The session box (100 px, 14/8/8/16): the text area takes the
            // spare height, so the toolbar sits on the box's bottom edge.
            skin === "session" &&
              expanded &&
              "phone:[--composer-border:1px] phone:border phone:border-foreground/[0.08] phone:shadow-[0_8px_30px_-12px_rgb(0_0_0/0.35)] min-h-[100px] ps-4 pt-3.5 [&>textarea]:flex-1"
          )}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            {draft.replyTo ? (
              <motion.div
                key="reply"
                data-slot="reply-preview"
                data-layout="position"
                className="w-full"
                layout={morph.layout ? "position" : false}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={reveal}
              >
                <ReplyQuote
                  target={draft.replyTo}
                  onCancel={() => {
                    updateDraft(threadId, (current) => ({
                      ...current,
                      replyTo: undefined,
                    }));
                    field.current?.focus();
                  }}
                />
              </motion.div>
            ) : null}
          </AnimatePresence>
          {listening ? (
            <DictationRow preview={config.dictating === true} />
          ) : (
            <>
              {expanded ? (
                <fieldset
                  disabled={config.pending}
                  className="contents"
                  data-layout="position"
                >
                  <Attachments />
                </fieldset>
              ) : null}
              {expanded ? null : (
                <Still layout={still} className="flex shrink-0" pillControls>
                  <Attach />
                </Still>
              )}
              <motion.textarea
                layout={still}
                data-layout="position"
                ref={field}
                data-continuity-id={`composer:${threadId}`}
                id={fieldId}
                aria-label={config.placeholder}
                title={
                  config.attachmentsBase == null
                    ? t("chat.composer.pasteUnavailable")
                    : undefined
                }
                value={draft.text}
                readOnly={config.pending}
                placeholder={placeholder}
                rows={1}
                onChange={(event) => {
                  historyIndex.current = -1;
                  // Typing replaces the suggestion for good.
                  if (event.target.value !== "") suggestion.clear();
                  setText(event.target.value, event.target.selectionStart);
                }}
                onSelect={(event) => {
                  const target = event.currentTarget;
                  updateDraft(threadId, (d) => ({
                    ...d,
                    selectionStart: target.selectionStart,
                    selectionEnd: target.selectionEnd,
                  }));
                }}
                onScroll={(event) => {
                  const scrollTop = event.currentTarget.scrollTop;
                  updateDraft(threadId, (d) => ({ ...d, scrollTop }));
                }}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                style={
                  {
                    maxHeight: COMPOSER_MAX_HEIGHT,
                    fieldSizing: "content",
                  } as React.CSSProperties
                }
                className={cn(
                  "placeholder:text-muted-foreground min-w-0 resize-none bg-transparent text-sm leading-5 outline-none",
                  expanded ? "w-full px-1" : "flex-1 py-2"
                )}
              />
              {expanded ? (
                <motion.fieldset
                  disabled={config.pending}
                  className="flex items-center gap-1.5"
                  layout={still}
                  data-layout="position"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={childFade}
                >
                  <Attach />
                  {mode}
                  <span className="flex-1" />
                  {model}
                  {config.contextRing != null ? (
                    <ContextRing
                      key={config.contextRing.sessionId}
                      session={session}
                      target={config.contextRing}
                      busy={busy}
                    />
                  ) : null}
                  <VoiceModeButton />
                  <Dictate />
                  <SendOrStop />
                </motion.fieldset>
              ) : (
                <Still
                  layout={still}
                  className="flex shrink-0 items-center gap-2"
                  pillControls
                >
                  <VoiceModeButton />
                  <Dictate />
                  <SendOrStop />
                </Still>
              )}
            </>
          )}
        </motion.div>
        {view.slots.composerContext != null ? (
          // The context bar (repo · branch · worktree) hangs under the box
          // as its own 48 px strip: inset 12 px, bottom corners 14 px, tucked
          // 16 px under the box with the same 16 px of top padding, so it
          // reads as attached. Phones stack it plainly below.
          <fieldset
            disabled={config.pending}
            className="phone:mx-0 phone:mt-2 phone:min-h-0 phone:rounded-none phone:bg-transparent phone:px-1 phone:pt-0 mx-3 -mt-4 flex min-h-12 flex-col justify-center rounded-b-[14px] bg-[var(--chat-surface-2)] px-3.5 pt-4 text-[13px]"
            data-slot="composer-context"
          >
            {view.slots.composerContext}
          </fieldset>
        ) : null}
        {/* Under the context strip, which tucks under the box and would cover them. */}
        <DictationDownload />
        <DictationError />
        <VoiceModeBar />
      </div>
    </ComposerContext>
  );
};

/** Compound parts for pages that compose their own composer (§8.1). */
