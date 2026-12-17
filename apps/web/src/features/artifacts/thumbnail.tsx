import type { ArtifactRow } from "@abacus-ai/contract/contract/rows";
import { useQuery } from "@tanstack/react-query";
import {
  AppWindow,
  File,
  FileSpreadsheet,
  FileText,
  Image,
  Link,
  Presentation,
} from "lucide-react";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";

import { IS_ELECTRON } from "#renderer/lib/platform";
import { useAppContext } from "#renderer/lib/use-app-context";

import { dirname, itemFormat, kindOf } from "./data";

/** A format's glyph and tint, for the badge and for a card with no picture. */
const LOOK: Record<string, { Icon: ComponentType; tint: string }> = {
  page: { Icon: AppWindow, tint: "oklch(0.55 0.15 250)" },
  pdf: { Icon: FileText, tint: "oklch(0.55 0.19 25)" },
  word: { Icon: FileText, tint: "oklch(0.5 0.15 260)" },
  slides: { Icon: Presentation, tint: "oklch(0.6 0.16 55)" },
  spreadsheet: { Icon: FileSpreadsheet, tint: "oklch(0.55 0.14 150)" },
  image: { Icon: Image, tint: "oklch(0.55 0.15 300)" },
  web: { Icon: Link, tint: "oklch(0.5 0.02 260)" },
};
const lookOf = (format: string) =>
  LOOK[format] ?? { Icon: File, tint: "oklch(0.55 0.02 260)" };

/**
 * The file a card's picture is drawn from: its page when it has one (an
 * address's, its server running or not; a deleted app's kept copy), else the
 * row's own file; null: none.
 */
const drawnFile = (artifact: ArtifactRow & { page?: string }): string | null =>
  artifact.page ??
  (artifact.kind === "file" || artifact.kind === "image"
    ? artifact.location
    : null);

/** The picture main draws for a file (files.thumbnail), by URL; null: none. */
const pictureQuery = (
  transport: ReturnType<typeof useAppContext>["transport"],
  artifact: ArtifactRow,
  file: string
) => ({
  ...transport.orpc.files.thumbnail.queryOptions({
    input: { filePath: file, hostRoot: dirname(file) },
  }),
  // A changed file is a new picture: its time is in the key.
  queryKey: ["artifact-thumbnail", file, artifact.updatedAt],
});

/**
 * The small badge: a tinted glyph for its format and one word for what the
 * item is (Page, App, Document, Slides, Image, Link); its formats are in its menu.
 */
export const ArtifactBadge = ({
  artifact,
  twins,
  app = false,
}: {
  artifact: ArtifactRow;
  twins?: readonly ArtifactRow[];
  /** A kept tool or game. */
  app?: boolean;
}) => {
  const { t } = useTranslation();
  const format = itemFormat(artifact, twins);
  const { Icon, tint } = lookOf(format);
  return (
    <span
      data-slot="artifact-badge"
      className="bg-background/95 text-foreground inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium shadow-xs"
    >
      <span aria-hidden style={{ color: tint }} className="[&_svg]:size-3.5">
        <Icon />
      </span>
      {t(`artifacts.gallery.kinds.${kindOf(format, app)}`)}
    </span>
  );
};

/**
 * A card's picture (16:10): an image scaled down, a page or a printed
 * document as main draws it (files.thumbnail), else its tinted glyph. Asked
 * for only once the card is near the screen; a card scrolled past stops
 * asking (main drops its draw).
 */
export const ArtifactThumbnail = ({
  artifact,
  twins,
  className = "aspect-[16/10] w-full",
}: {
  artifact: ArtifactRow & { page?: string };
  /** Its other formats: the glyph, like the badge, is what the item is. */
  twins?: readonly ArtifactRow[];
  className?: string;
}) => {
  const { transport } = useAppContext();
  const ref = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  // On the desktop main draws every picture and says which files have one.
  const file = drawnFile(artifact);
  const drawn = IS_ELECTRON && file != null;
  // In a browser an image is read as it is.
  const isImage = !IS_ELECTRON && artifact.kind === "image";
  useEffect(() => {
    const element = ref.current;
    if (!element || (!isImage && !drawn)) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [isImage, drawn]);
  const input = {
    filePath: artifact.location,
    hostRoot: dirname(artifact.location),
  };
  const image = useQuery({
    ...transport.orpc.files.readImageAsDataUrl.queryOptions({ input }),
    enabled: near && isImage,
    staleTime: 300000,
    retry: false,
  });
  const picture = useQuery({
    ...pictureQuery(transport, artifact, file ?? artifact.location),
    enabled: near && drawn,
    // Main keeps the picture by the file and its source; a look changed
    // under the same file comes in on the next ask.
    staleTime: 60_000,
    retry: false,
  });
  const src = isImage ? image.data?.dataUrl : picture.data?.url;
  const { Icon, tint } = lookOf(itemFormat(artifact, twins));
  return (
    <div
      ref={ref}
      data-artifact-thumbnail={artifact.kind}
      data-requested={near ? "true" : "false"}
      className={`bg-muted flex items-center justify-center overflow-hidden ${className}`}
      style={
        src
          ? undefined
          : { background: `color-mix(in oklch, ${tint} 12%, var(--muted))` }
      }
    >
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          className="size-full object-cover object-top"
        />
      ) : (
        <span aria-hidden style={{ color: tint }} className="[&_svg]:size-7">
          <Icon />
        </span>
      )}
    </div>
  );
};
