/**
 * `ChatLayout` (spec 02 §5.1): the transcript, notices, the permission list
 * (bots), the queue slot and the input slot, which is the composer or, in
 * sessions, the permission tray taking it over (§6.2, motion §9.1). Plus the
 * status region that announces run milestones once each (§12.1).
 */
import type { PermissionRequest } from "@abacus-ai/agent";
import type { UIMessage } from "@tanstack/ai-client";
import type { LayoutProps } from "@tanstack/ai-react/ui";
import { useSelector } from "@tanstack/react-store";
import {
  AnimatePresence,
  animate,
  motion,
  motionValue,
  type AnimationPlaybackControls,
} from "motion/react";
import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";

import { Spinner } from "#renderer/components/spinner";
import { useAppHotkey } from "#renderer/lib/hotkeys";
import {
  springs,
  useMotionPreference,
  type MotionPreference,
} from "#renderer/lib/motion";
import { hiddenUserMessage } from "#renderer/lib/user-message";
import { Button } from "#renderer/ui/button";
import {
  MessageScrollerProvider,
  useMessageScrollerScrollable,
} from "#renderer/ui/message-scroller";

import { ThreadComposer, voiceThreads } from "../composer/composer";
import { queueEditing, setQueueEditing } from "../composer/queue-editing";
import { cardEnter } from "../motion";
import { Transcript } from "../scroller/transcript";
import { useBusy, useHost, useThreadStore } from "../store/selectors";
import type { RunOutcomeRecord } from "../store/thread-store";
import { useChatView } from "./context";
import { MessageActionBar } from "./message-actions";
import { PermissionList, PermissionTray } from "./permissions/permission-list";
import { present } from "./permissions/presenters";
import { QueueSlot } from "./queue-slot";
import { RunningStrip } from "./running-strip";
import { SelectionReply } from "./selection-reply";
import { failureLine, type TurnFailureView } from "./status/failure-line";
import { NoticeRow } from "./status/status";

/** The skin's message widget, for the transcript's rows. */
const MessageComponentContext = createContext<ComponentType<{
  message: UIMessage;
}> | null>(null);
export const MessageComponentProvider = MessageComponentContext.Provider;

type MessagesSlot = ComponentType<{
  children?: (messages: UIMessage[]) => ReactNode;
}>;

const Notices = () => {
  const { session } = useChatView();
  const notices = useThreadStore(session, (state) => state.notices);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const shown = notices.filter(
    (notice) => !dismissed.has(`${notice.key}:${notice.seq}`)
  );
  if (shown.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 px-4" data-slot="notices">
      {shown.map((notice) => (
        <NoticeRow
          key={notice.key}
          notice={notice}
          onDismiss={() =>
            setDismissed(
              (set) => new Set([...set, `${notice.key}:${notice.seq}`])
            )
          }
        />
      ))}
    </div>
  );
};

/** Recorded by the live post-hook, not merged from a hydrate or a page. */
const isLive = (outcome: RunOutcomeRecord): boolean =>
  (outcome as RunOutcomeRecord & { live?: boolean }).live === true;

const ANNOUNCE_GAP_MS = 500;
/** How long a failure's announcement waits for its card: 6 × 500 ms. */
const CARD_WAIT_TRIES = 6;

/**
 * What a failed run's card says, read from the card itself: its title, else
 * its text (a one-line card, or the marker it gives way to). The card is the
 * one owner of what a failure says (credit wall, payment, phone, model or
 * the generic line), so the screen reader hears exactly what is on screen.
 * `marker`: a run marker ("You have credits again"), not a failure.
 *
 * This reads the run's row from the DOM, so it relies on the transcript
 * keeping every row mounted. TODO(windowing): if the transcript windows its
 * rows again (see the "re-enable with windowing" tests), the latest run's
 * row must stay mounted, or this falls back to `failureLine` for every
 * failure.
 */
const failureHeadline = (
  runId: string
): { text: string; marker: boolean } | null => {
  const row = [...document.querySelectorAll<HTMLElement>("[data-run-id]")].find(
    (node) => node.dataset.runId === runId
  );
  // The card, or the marker a card gives way to (credits already back).
  const card = row?.querySelector<HTMLElement>(
    '[data-slot="error-card"], [data-slot="run-marker"]'
  );
  if (card == null) return null;
  const marker = card.dataset.slot === "run-marker";
  const title = card.querySelector("h2");
  if (title != null) {
    const text = title.textContent?.trim() ?? "";
    return text === "" ? null : { text, marker };
  }
  // A one-line card or a marker: its words, not its buttons' labels.
  const words: string[] = [];
  const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node != null; node = walker.nextNode())
    if (node.parentElement?.closest("button") == null)
      words.push(node.textContent ?? "");
  const text = words.join("").trim();
  return text === "" ? null : { text, marker };
};

/**
 * One status line per milestone, each announced once, at most one per
 * 500 ms (§12.1): a live run's terminal (never the old runs a history page
 * or a new generation's snapshot brings in, review r1 #21), a new approval,
 * and "{n} new messages" for messages that arrive while the reader is away
 * from the end. A burst of new messages is one announcement with the latest
 * count.
 */
const Announcer = () => {
  const { t } = useTranslation();
  const { session, runtime } = useChatView();
  const outcomes = useThreadStore(session, (state) => state.runs.outcomes);
  const items = useThreadStore(session, (state) => state.permissions.items);
  const messages = useHost(session, (state) => state.messages);
  const scrollable = useMessageScrollerScrollable();
  const [text, setText] = useState("");
  const seen = useRef<{
    outcomes: Set<string>;
    permissions: Set<string>;
    lastMessageId: string | null;
    count: number;
    unread: number;
  } | null>(null);
  const queue = useRef<
    Array<{
      kind: "milestone" | "new";
      text: string;
      /** A failed run: its text is its card's title, once the card shows. */
      runId?: string;
      tries?: number;
      /** The failure itself: its cause's line when no card shows in time. */
      error?: TurnFailureView;
      /** Whether the account pays, once read: the credit wall's line. */
      account?: { paying?: boolean };
    }>
  >([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const awayFromEnd = scrollable.end;
  useEffect(() => {
    const visibleMessages = messages.filter(
      (message) => !hiddenUserMessage(message)
    );
    const last = visibleMessages.at(-1)?.id ?? null;
    if (seen.current == null) {
      seen.current = {
        outcomes: new Set(outcomes.map((o) => o.runId)),
        permissions: new Set(items.map((i) => i.id)),
        lastMessageId: last,
        count: visibleMessages.length,
        unread: 0,
      };
      return;
    }
    const state = seen.current;
    for (const outcome of outcomes) {
      if (state.outcomes.has(outcome.runId)) continue;
      state.outcomes.add(outcome.runId);
      if (!isLive(outcome)) continue;
      queue.current.push({
        kind: "milestone",
        text:
          outcome.kind === "success"
            ? t("chat.announce.finished")
            : outcome.kind === "cancelled"
              ? t("chat.announce.stopped")
              : "",
        // A failure says what its card says: read from the card itself.
        ...(outcome.kind === "error" && {
          runId: outcome.runId,
          tries: 0,
          error: (outcome.error ?? {}) as TurnFailureView,
          account: accountFor(outcome.error),
        }),
      });
    }
    for (const item of items) {
      if (state.permissions.has(item.id)) continue;
      state.permissions.add(item.id);
      const model = present(item.metadata.abacus.request as PermissionRequest);
      queue.current.push({
        kind: "milestone",
        text: t("chat.announce.approval", {
          title: t(`chat.permission.title.${model.title}`, model.titleValues),
        }),
      });
    }
    // Appended at the end (a page prepends and keeps the last id).
    if (last !== state.lastMessageId) {
      const added = Math.max(0, visibleMessages.length - state.count);
      const fromOthers =
        visibleMessages.at(-1)?.role !== "user" &&
        visibleMessages.at(-1)?.metadata?.abacus?.pending !== true;
      if (added > 0 && fromOthers && awayFromEnd) {
        state.unread += added;
        const next = {
          kind: "new" as const,
          text: t("chat.announce.newMessages", { count: state.unread }),
        };
        const index = queue.current.findIndex((entry) => entry.kind === "new");
        if (index === -1) queue.current.push(next);
        else queue.current[index] = next;
      }
    }
    if (!awayFromEnd) state.unread = 0;
    state.outcomes = new Set(outcomes.map((o) => o.runId));
    state.permissions = new Set(items.map((i) => i.id));
    state.lastMessageId = last;
    state.count = visibleMessages.length;
    // The card reads the account's plan for its wall; the fallback reads the
    // same answer, and says neither "free" nor "this month" until it has it.
    function accountFor(error: unknown): { paying?: boolean } | undefined {
      if (
        (error as { cause?: unknown } | undefined)?.cause !==
        "credits_exhausted"
      )
        return undefined;
      const account: { paying?: boolean } = {};
      void runtime.host
        .accountTier()
        .then((tier) => {
          if (tier === "paid" || tier === "basic") account.paying = true;
          else if (tier === "free") account.paying = false;
        })
        .catch(() => undefined);
      return account;
    }
    const flush = () => {
      const next = queue.current.shift();
      if (next == null) {
        timer.current = null;
        return;
      }
      if (next.runId != null) {
        const headline = failureHeadline(next.runId);
        // A card can wait on the account's plan before it shows: try again.
        if (headline == null && (next.tries ?? 0) < CARD_WAIT_TRIES) {
          queue.current.unshift({ ...next, tries: (next.tries ?? 0) + 1 });
          timer.current = setTimeout(flush, ANNOUNCE_GAP_MS);
          return;
        }
        // A marker is not a failure; a card still not shown is announced
        // by its cause's line, so a failure is never silent.
        setText(
          headline?.marker === true
            ? headline.text
            : t("chat.announce.error", {
                message:
                  headline?.text ??
                  failureLine(t, next.error ?? {}, next.account?.paying),
              })
        );
      } else setText(next.text);
      timer.current = setTimeout(flush, ANNOUNCE_GAP_MS);
    };
    if (timer.current == null && queue.current.length > 0)
      timer.current = setTimeout(flush, ANNOUNCE_GAP_MS);
  }, [outcomes, items, messages, awayFromEnd, t, runtime]);
  useEffect(
    () => () => {
      if (timer.current != null) clearTimeout(timer.current);
    },
    []
  );
  return (
    <div
      role="status"
      aria-live="polite"
      className="sr-only"
      data-slot="chat-announcer"
    >
      {text}
    </div>
  );
};

/**
 * `Mod+.` stops the run (§8.4): one registration per mounted `ChatView`,
 * through the app's hotkey wrapper, enabled only while this view is the
 * focused thread and busy.
 */
const StopHotkey = () => {
  const { session, focused, composer } = useChatView();
  const busy = useBusy(session, composer.turnBusy === true);
  useAppHotkey("Mod+.", () => void session.cancel().catch(() => {}), {
    enabled: busy && focused,
  });
  return null;
};

/** The gap between the last message and the floating composer's top edge. */
export const COMPOSER_DOCK_GAP_PX = 16;

/** What the dock's height places: the scroller's end padding and the jump button. */
const DOCK_CONSUMERS =
  '[data-slot="message-scroller-viewport"], [data-slot="message-scroller-content"], [data-slot="message-scroller-button"][data-direction="end"], [data-slot="chat-empty"]';

/**
 * The composer dock floats over the transcript's bottom edge. Its measured
 * height goes to a custom property on the layout (no React state): the
 * scroller pads its end by it, so the last message and "scroll to bottom"
 * land above the composer, never under it.
 *
 * The dock's layout height changes in one step (the pill becomes the box)
 * while the composer surface animates its shape with `springs.surface`
 * (motion §9.1), so the padding follows the same spring: the transcript's
 * end moves with the surface's visual edge, never ahead of it. Each frame
 * of that spring styles the consumers inline rather than the inherited
 * property: a custom property changing on the layout recalculates style
 * for the whole transcript (4–13 ms a frame), an inline padding only for
 * the one box. The property gets the settled value (the first measurement,
 * reduced motion, the spring's end), so anything else reading it agrees.
 */
const useComposerDockHeight = (
  layout: RefObject<HTMLDivElement | null>,
  dock: RefObject<HTMLDivElement | null>,
  pref: MotionPreference
): void => {
  useEffect(() => {
    const target = dock.current;
    const host = layout.current;
    if (target == null || host == null || typeof ResizeObserver === "undefined")
      return;
    const height = motionValue(target.getBoundingClientRect().height);
    const settle = (value: number) =>
      host.style.setProperty("--composer-dock-h", `${Math.round(value)}px`);
    const place = (value: number) => {
      const px = `${Math.round(value)}px`;
      for (const el of host.querySelectorAll<HTMLElement>(DOCK_CONSUMERS)) {
        if (el.dataset.slot === "message-scroller-viewport")
          el.style.setProperty("--transcript-bottom-inset", px);
        else if (el.dataset.slot === "chat-empty") el.style.paddingBottom = px;
        else if (el.dataset.slot === "message-scroller-button")
          el.style.bottom = `calc(${px} + var(--composer-dock-gap, 16px) + var(--transcript-fade-size, 80px))`;
        else
          el.style.paddingBottom = `calc(${px} + var(--composer-dock-gap, 16px) + var(--transcript-fade-size, 80px))`;
      }
    };
    settle(height.get());
    const unsubscribe = height.on("change", place);
    let running: AnimationPlaybackControls | null = null;
    let measured = false;
    const observer = new ResizeObserver((entries) => {
      const entry = entries.at(-1);
      if (entry == null) return;
      const next =
        entry.borderBoxSize?.[0]?.blockSize ??
        entry.target.getBoundingClientRect().height;
      running?.stop();
      if (!measured || pref === "reduced") {
        measured = true;
        height.set(next);
        settle(next);
        return;
      }
      running = animate(height, next, {
        ...springs.surface,
        onComplete: () => settle(next),
      });
    });
    observer.observe(target);
    return () => {
      running?.stop();
      unsubscribe();
      observer.disconnect();
      host.style.removeProperty("--composer-dock-h");
      for (const el of host.querySelectorAll<HTMLElement>(DOCK_CONSUMERS)) {
        el.style.removeProperty("padding-bottom");
        el.style.removeProperty("bottom");
        el.style.removeProperty("--transcript-bottom-inset");
      }
    };
  }, [layout, dock, pref]);
};

export const ChatLayout = ({ Messages, Input }: LayoutProps<unknown>) => {
  const { skin, slots, threadId } = useChatView();
  const Message = use(MessageComponentContext);
  const MessagesView = Messages as MessagesSlot;
  const InputView = Input as ComponentType;
  const editing = useSelector(queueEditing, (state) => state[threadId] ?? null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const pref = useMotionPreference();
  useComposerDockHeight(layoutRef, dockRef, pref);
  const wallpaper =
    slots.wallpaper != null && slots.wallpaper !== "none"
      ? slots.wallpaper
      : null;
  return (
    <MessageScrollerProvider
      autoScroll
      defaultScrollPosition="end"
      scrollPreviousItemPeek={64}
    >
      <div
        ref={layoutRef}
        className="relative flex size-full min-h-0 min-w-0 flex-col"
        data-slot="chat-layout"
        data-skin={skin}
        data-wallpaper={wallpaper ?? undefined}
        style={
          {
            "--composer-dock-gap": `${COMPOSER_DOCK_GAP_PX}px`,
          } as CSSProperties
        }
      >
        {slots.banner}
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          {wallpaper != null ? (
            <div
              aria-hidden
              data-slot="chat-wallpaper"
              data-wallpaper={wallpaper}
            />
          ) : null}
          <MessageActionBar>
            <MessagesView>
              {(messages) =>
                messages.length === 0 && slots.empty != null ? (
                  <div
                    data-slot="chat-empty"
                    className="flex flex-1 items-center justify-center pb-(--composer-dock-h,0px)"
                  >
                    {slots.empty}
                  </div>
                ) : Message == null ? null : (
                  <Transcript messages={messages} Message={Message} />
                )
              }
            </MessagesView>
          </MessageActionBar>
        </div>
        <div
          ref={dockRef}
          className="pointer-events-none absolute inset-x-0 bottom-0 z-20 mx-auto flex w-full max-w-(--composer-max-w) min-w-0 flex-col gap-1.5 pb-4"
          data-slot="composer-dock"
        >
          <Notices />
          {skin === "bot" ? (
            <div className="px-4">
              <PermissionList />
            </div>
          ) : null}
          <RunningStrip />
          <QueueSlot
            editingId={editing}
            onEditingChange={(id) => setQueueEditing(threadId, id)}
          />
          <div className="px-4">
            <InputView />
          </div>
        </div>
        <Announcer />
        <StopHotkey />
        <SelectionReply root={layoutRef} />
      </div>
    </MessageScrollerProvider>
  );
};

/** Stop while the permission tray has taken the composer's place (§4.5). */
const TrayStop = () => {
  const { t } = useTranslation();
  const { session, composer } = useChatView();
  const busy = useBusy(session, composer.turnBusy === true);
  const cancelling = useHost(session, (state) => state.cancelling);
  if (!busy) return null;
  return (
    <div className="flex justify-end">
      <Button
        variant="ghost"
        size="sm"
        disabled={cancelling}
        onClick={() => void session.cancel().catch(() => {})}
      >
        {cancelling ? (
          <Spinner aria-hidden />
        ) : (
          <span aria-hidden className="size-2 rounded-[2px] bg-current" />
        )}
        {t("chat.composer.stop")}
      </Button>
    </div>
  );
};

/** The input slot: the composer, or (sessions) the tray that takes it over. */
export const ComposerSlot = () => {
  const { skin, session, threadId } = useChatView();
  const voiceOn = useSelector(voiceThreads, (state) => state.has(threadId));
  const pending = useThreadStore(
    session,
    (state) => state.permissions.items.length > 0
  );
  const pref = useMotionPreference();
  const slot = useRef<HTMLDivElement>(null);
  const tray = skin === "session" && pending;
  // Whether the composer had focus when the tray took its place (§6.4): read
  // when the tray appears, not remembered from an earlier focus event.
  const [trayFocus, setTrayFocus] = useState<{
    tray: boolean;
    focus: boolean;
  }>({ tray, focus: false });
  if (trayFocus.tray !== tray) {
    const active =
      typeof document === "undefined" ? null : document.activeElement;
    setTrayFocus({
      tray,
      focus:
        tray &&
        active instanceof HTMLElement &&
        active.closest('[data-slot="composer"]') != null,
    });
  }
  // Only a visible voice bar may keep capture alive. Unmount ordinary
  // dictation immediately, outside the tray’s exit animation.
  return (
    <div ref={slot} className="flex flex-col gap-1.5">
      <AnimatePresence mode="popLayout" initial={false}>
        {tray && (
          <motion.div
            key="tray"
            layout={pref === "full"}
            initial={{ opacity: 0, y: pref === "full" ? 8 : 0 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={cardEnter(pref)}
            className="flex flex-col gap-1.5"
          >
            <PermissionTray autoFocus={trayFocus.focus} />
            <TrayStop />
          </motion.div>
        )}
      </AnimatePresence>
      {/* Its parts never animate in on mount, as under the presence above. */}
      {(!tray || voiceOn) && (
        <AnimatePresence initial={false}>
          <div key="composer">
            <ThreadComposer />
          </div>
        </AnimatePresence>
      )}
    </div>
  );
};
