import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, type RefObject } from "react";

/** One row of the grid: a date heading, or a row of cards. */
export type ArtifactWindowRow = { key: string; height: number };

// Keep the virtualizer's mutable instance outside React Compiler's cached render.
export const useArtifactWindow = (
  rows: ArtifactWindowRow[],
  viewport: RefObject<HTMLDivElement | null>,
  /** The row holding the selected card, kept in view. */
  selectedRow = -1,
  /** The height of what sits above the grid in the same scroller. */
  scrollMargin = 0
) => {
  "use no memo";
  // oxlint-disable-next-line incompatible-library -- This hook explicitly opts out of compiler caching.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => viewport.current,
    estimateSize: (index) => rows[index]?.height ?? 200,
    overscan: 4,
    initialRect: { width: 800, height: 800 },
    scrollMargin,
    getItemKey: (index) => rows[index]?.key ?? index,
  });
  const virtualRows = virtualizer.getVirtualItems();
  const firstRow = virtualRows[0];
  const lastRow = virtualRows.at(-1);
  useEffect(() => {
    if (selectedRow >= 0)
      virtualizer.scrollToIndex(selectedRow, { align: "auto" });
  }, [selectedRow, virtualizer]);
  // Heights change with the column width: measured again.
  const signature = rows.map((row) => row.height).join(",");
  useEffect(() => {
    virtualizer.measure();
  }, [signature, virtualizer]);
  return {
    start: firstRow?.index ?? 0,
    end: (lastRow?.index ?? -1) + 1,
    before: (firstRow?.start ?? scrollMargin) - scrollMargin,
    after:
      virtualizer.getTotalSize() -
      ((lastRow?.end ?? scrollMargin) - scrollMargin),
  };
};
