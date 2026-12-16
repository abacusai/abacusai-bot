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
/** How long the page stays still after a scroll or resize before the button comes back. */
const SETTLE_MS = 150;
/** The most of a selection the quote holds. */
const MAX_CHARS = 300;
/** Who wrote the words: a quote card's author, else the message's. */
const AUTHOR = "[data-quoted-role], [data-role]";
/** Focus here is not the selected text: Tab keeps its own way. */
const CONTROL =
  'a,button,input,textarea,select,[role="button"],[contenteditable="true"]';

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
  // One author for the whole selection, whichever way it was dragged: both
  // ends under the same innermost author, and no quote card of another
  // author's inside it (a quoted message is its author's, not this one's).
  const authorOf = (node: Node | null) =>
    elementOf(node)?.closest<HTMLElement>(AUTHOR) ?? null;
  const author = authorOf(selection.anchorNode);
  if (author == null || author !== authorOf(selection.focusNode)) return null;
  const crossed = Array.from(
    item.querySelectorAll<HTMLElement>("[data-quoted-role]")
  ).some(
    (quote) =>
      quote !== author && range.intersectsNode(quote) && !quote.contains(author)
  );
  if (crossed) return null;
  const text = selectedText(range.cloneContents()).trim();
  if (text === "") return null;
  // A long selection is quoted in part, as the menu's Reply quotes a line,
  // cut between characters (an emoji stays whole).
  // (Firefox before 125 has no Segmenter: code points, so no half emoji.)
  const characters =
    typeof Intl.Segmenter === "function"
      ? Array.from(
          new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(
            text
          ),
          (part) => part.segment
        )
      : Array.from(text);
  const excerpt =
    characters.length > MAX_CHARS
      ? `${characters.slice(0, MAX_CHARS).join("").trimEnd()}…`
      : text;
  const role =
    (author?.dataset.quotedRole ?? author?.dataset.role) === "user"
      ? "user"
      : "assistant";
  const messageId = author?.dataset.quotedId ?? item.dataset.messageId;
  return { target: { messageId, role, excerpt }, range };
};

/**
 * A floating Reply over text selected in one message: it opens the reply
 * card with the whole selection. Tab from the selected text reaches it, and
 * Shift+Tab goes back; it goes away when the selection does, and while the
 * page scrolls or resizes, coming back where the selection is once it stops.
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
    let settle: ReturnType<typeof setTimeout> | undefined;
    const moved = () => {
      setShown(null);
      clearTimeout(settle);
      settle = setTimeout(update, SETTLE_MS);
    };
    const resized = new ResizeObserver(moved);
    if (root.current) resized.observe(root.current);
    document.addEventListener("selectionchange", update);
    document.addEventListener("scroll", moved, true);
    window.addEventListener("resize", moved);
    return () => {
      clearTimeout(settle);
      resized.disconnect();
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("scroll", moved, true);
      window.removeEventListener("resize", moved);
      setShown(null);
    };
  }, [readOnly, root]);

  useEffect(() => {
    if (shown == null) return;
    const tab = (event: KeyboardEvent) => {
      const active = document.activeElement;
      const anchor = document.getSelection()?.anchorNode ?? null;
      // Only from the selected text itself: a link or button in the message keeps Tab.
      if (
        event.key !== "Tab" ||
        event.shiftKey ||
        event.defaultPrevented ||
        !(active instanceof HTMLElement) ||
        active.closest(CONTROL) != null ||
        !active.contains(anchor)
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
        // On screen even for a selection taller than the window.
        top: Math.min(
          Math.max(below ? rect.bottom + GAP_PX : rect.top - GAP_PX, EDGE_PX),
          window.innerHeight - EDGE_PX
        ),
      }}
      // Keep the selection while the pointer presses the button.
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Tab" && event.shiftKey) {
          event.preventDefault();
          returnTo.current?.focus();
          return;
        }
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
