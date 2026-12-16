import { Reply } from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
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
/** How long the page stays still after a scroll or resize before the button comes back. */
const SETTLE_MS = 150;
/** The most of a selection the quote holds. */
const MAX_CHARS = 300;
/** Who wrote the words: a quote card's author, else the message's. */
const AUTHOR = "[data-quoted-role], [data-role]";
/** Focus here is not the selected text: Tab keeps its own way. */
const CONTROL =
  'a,button,input,textarea,select,[role="button"],[contenteditable="true"]';

/** A box on screen: the selection's visible part, or the area it may show in. */
interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/**
 * The part of a selection inside the chat's visible area, or null when none
 * of it is (scrolled away while still mounted: Reply must not hang over the
 * header or the composer).
 */
const visiblePart = (range: Range, area: Box): Box | null => {
  let out: Box | null = null;
  const rects = Array.from(range.getClientRects?.() ?? []);
  // Without line boxes (no layout), the range's own box.
  for (const r of rects.length > 0 ? rects : [range.getBoundingClientRect()]) {
    const top = Math.max(r.top, area.top);
    const bottom = Math.min(r.bottom, area.bottom);
    const left = Math.max(r.left, area.left);
    const right = Math.min(r.right, area.right);
    // Seen only with some area: a line touching the edge is not on show.
    if (bottom <= top || right <= left) continue;
    out =
      out == null
        ? { top, bottom, left, right }
        : {
            top: Math.min(out.top, top),
            bottom: Math.max(out.bottom, bottom),
            left: Math.min(out.left, left),
            right: Math.max(out.right, right),
          };
  }
  return out;
};

const VIEWPORT = '[data-slot="message-scroller-viewport"]';
const DOCK = '[data-slot="composer-dock"]';

/**
 * Where the transcript shows: its viewport less the composer dock over its
 * end, within the window (as the message menu places itself).
 */
const transcriptArea = (layout: Element): Box | null => {
  const viewport = (
    layout.querySelector(VIEWPORT) ?? layout
  ).getBoundingClientRect();
  const dock = layout.querySelector(DOCK)?.getBoundingClientRect();
  const bottom =
    dock != null && dock.height > 0
      ? Math.min(viewport.bottom, dock.top)
      : viewport.bottom;
  return {
    top: Math.max(viewport.top, 0),
    bottom: Math.max(
      Math.min(bottom, window.innerHeight),
      Math.max(viewport.top, 0)
    ),
    left: Math.max(viewport.left, 0),
    right: Math.min(viewport.right, window.innerWidth),
  };
};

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
  const text = selectedText(range.cloneContents(), { links: "label" }).trim();
  if (text === "") return null;
  // A long selection is quoted in part, as the menu's Reply quotes a line,
  // cut between characters (an emoji stays whole) and counted no further
  // than the cut: a book-length selection is not walked on every drag.
  // Firefox before 125 has no Segmenter: code points, so no half emoji.
  const parts: Iterable<string | { segment: string }> =
    typeof Intl.Segmenter === "function"
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)
      : text;
  const characters: string[] = [];
  for (const part of parts) {
    characters.push(typeof part === "string" ? part : part.segment);
    if (characters.length > MAX_CHARS) break;
  }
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
    rect: Box;
    area: Box;
  } | null>(null);
  // The button as drawn (a translated label is wider): placed and clamped by it.
  const [size, setSize] = useState({ width: 96, height: 40 });
  const button = useRef<HTMLButtonElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (readOnly) return;
    const update = () => {
      const found =
        root.current && selectionReply(document.getSelection(), root.current);
      const area = root.current ? transcriptArea(root.current) : null;
      // No layout at all (nothing measured): the range shows as it is.
      const rect =
        found && area
          ? area.bottom === area.top && area.right === area.left
            ? area
            : visiblePart(found.range, area)
          : null;
      setShown(
        found && area && rect ? { target: found.target, rect, area } : null
      );
    };
    let settle: ReturnType<typeof setTimeout> | undefined;
    const moved = () => {
      setShown(null);
      clearTimeout(settle);
      settle = setTimeout(update, SETTLE_MS);
    };
    // The transcript and the composer dock: a composer that grows covers
    // more of the transcript without the layout changing size.
    const resized = new ResizeObserver(moved);
    if (root.current) {
      resized.observe(root.current);
      for (const el of [VIEWPORT, DOCK].map((s) =>
        root.current!.querySelector(s)
      ))
        if (el) resized.observe(el);
    }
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
      // Shift+Tab comes back to something that takes focus: the selected
      // text's own owner when focus sat on the page itself.
      const owner =
        active === document.body
          ? elementOf(anchor)?.closest<HTMLElement>("[tabindex]")
          : active;
      if (owner == null) return;
      event.preventDefault();
      returnTo.current = owner;
      button.current?.focus();
    };
    document.addEventListener("keydown", tab, true);
    return () => document.removeEventListener("keydown", tab, true);
  }, [shown]);

  useLayoutEffect(() => {
    const el = button.current;
    if (el == null) return;
    const { offsetWidth: width, offsetHeight: height } = el;
    if (width !== size.width || height !== size.height)
      setSize({ width, height });
  }, [shown, size]);

  if (shown == null) return null;
  const { rect, area } = shown;
  // Above the selection, or below it when there is no room above.
  const below = rect.top - GAP_PX - size.height < area.top;
  const clamp = (v: number, low: number, high: number): number =>
    Math.max(low, Math.min(v, Math.max(low, high)));
  return createPortal(
    <Button
      ref={button}
      type="button"
      variant="outline"
      size="lg"
      data-slot="selection-reply"
      className={cn("bg-popover text-popover-foreground fixed z-50 shadow-md")}
      // Inside the chat's visible area, by the button's own size, even for
      // a selection taller than the window.
      style={{
        left: clamp(
          (rect.left + rect.right) / 2 - size.width / 2,
          area.left + GAP_PX,
          area.right - GAP_PX - size.width
        ),
        top: clamp(
          below ? rect.bottom + GAP_PX : rect.top - GAP_PX - size.height,
          area.top + GAP_PX,
          area.bottom - GAP_PX - size.height
        ),
      }}
      // Keep the selection while the pointer presses the button.
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        // Back only where focus can go; else the browser's own Shift+Tab.
        const back = (): boolean => {
          const target = returnTo.current;
          if (target == null || !target.isConnected) return false;
          target.focus();
          return document.activeElement === target;
        };
        if (event.key === "Tab" && event.shiftKey) {
          if (back()) event.preventDefault();
          return;
        }
        if (event.key !== "Escape") return;
        event.preventDefault();
        setShown(null);
        back();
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
