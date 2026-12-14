import { Reply } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";

import { cn } from "#renderer/lib/cn";
import { Button } from "#renderer/ui/button";

import { selectedText } from "../markdown/selection";
import { useChatView } from "./context";
import { startReply } from "./message-actions";
import type { ReplyTarget } from "./reply";

const ITEM = '[data-slot="message-scroller-item"][data-message-id]';
const GAP_PX = 6;
const EDGE_PX = 48;

const elementOf = (node: Node | null): Element | null =>
  node instanceof Element ? node : (node?.parentElement ?? null);

/**
 * What a reply to the selection quotes: the selected text, when the
 * selection lies wholly inside one message of `root`; otherwise null.
 */
const selectionReply = (
  selection: Selection | null,
  root: Element
): { target: ReplyTarget; range: Range } | null => {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0)
    return null;
  const item = elementOf(selection.anchorNode)?.closest<HTMLElement>(ITEM);
  if (
    item?.dataset.messageId == null ||
    !root.contains(item) ||
    !item.contains(selection.focusNode)
  )
    return null;
  const range = selection.getRangeAt(0);
  const excerpt = selectedText(range.cloneContents()).trim();
  if (excerpt === "") return null;
  const role =
    elementOf(selection.anchorNode)
      ?.closest("[data-role]")
      ?.getAttribute("data-role") === "user"
      ? "user"
      : "assistant";
  return {
    target: { messageId: item.dataset.messageId, role, excerpt },
    range,
  };
};

/**
 * A floating Reply over text selected in one message: it opens the reply
 * card with the whole selection. Tab from the message reaches it; it goes
 * away when the selection does, and on scroll.
 */
export const SelectionReply = ({
  root,
}: {
  root: RefObject<HTMLElement | null>;
}) => {
  const { t } = useTranslation();
  const { threadId, composer } = useChatView();
  const readOnly = composer.readOnly != null;
  const [shown, setShown] = useState<{
    target: ReplyTarget;
    rect: DOMRect;
  } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (readOnly) return;
    const update = () => {
      const found =
        root.current && selectionReply(document.getSelection(), root.current);
      setShown(
        found
          ? { target: found.target, rect: found.range.getBoundingClientRect() }
          : null
      );
    };
    const hide = () => setShown(null);
    document.addEventListener("selectionchange", update);
    document.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      setShown(null);
    };
  }, [readOnly, root]);

  useEffect(() => {
    if (shown == null) return;
    const tab = (event: KeyboardEvent) => {
      const active = document.activeElement;
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.defaultPrevented ||
        !(active instanceof HTMLElement) ||
        active.closest<HTMLElement>(ITEM)?.dataset.messageId !==
          shown.target.messageId
      )
        return;
      event.preventDefault();
      returnTo.current = active;
      button.current?.focus();
    };
    document.addEventListener("keydown", tab, true);
    return () => document.removeEventListener("keydown", tab, true);
  }, [shown]);

  if (shown == null) return null;
  const { rect } = shown;
  const below = rect.top < EDGE_PX;
  return createPortal(
    <Button
      ref={button}
      type="button"
      variant="outline"
      size="lg"
      data-slot="selection-reply"
      className={cn(
        "bg-popover text-popover-foreground fixed z-50 -translate-x-1/2 shadow-md",
        !below && "-translate-y-full"
      )}
      style={{
        left: Math.min(
          Math.max(rect.left + rect.width / 2, EDGE_PX),
          window.innerWidth - EDGE_PX
        ),
        top: below ? rect.bottom + GAP_PX : rect.top - GAP_PX,
      }}
      // Keep the selection while the pointer presses the button.
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        setShown(null);
        returnTo.current?.focus();
      }}
      onClick={() => {
        document.getSelection()?.removeAllRanges();
        setShown(null);
        startReply(threadId, shown.target);
      }}
    >
      <Reply aria-hidden />
      {t("chat.actions.reply")}
    </Button>,
    document.body
  );
};
