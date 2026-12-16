import { type Paper, SHEETS } from "../paper";

/**
 * The sheet a document prints on, and the window it is laid out in: the
 * user's paper (paper.ts) with margins and page numbers; a poster to the edge
 * (body.bleed); a certificate to the edge and turned sideways
 * (body.bleed.landscape). Laid out at the printed width (the sheet less the
 * margins, or the whole sheet).
 */
export const pageFor = (o: {
  bleed: boolean;
  landscape: boolean;
  paper: Paper;
}): {
  print: {
    cssPageNumbers?: true;
    fullBleed?: true;
    landscape?: true;
    pageSize: Paper;
  };
  window: { width: number; height: number };
} => {
  const { px, inches } = SHEETS[o.paper];
  return !o.bleed
    ? {
        print: { cssPageNumbers: true, pageSize: o.paper },
        // Less 0.75 in each side, the margins the page prints with.
        window: {
          width: Math.round((inches.width - 1.5) * 96),
          height: px.height,
        },
      }
    : o.landscape
      ? {
          print: { fullBleed: true, landscape: true, pageSize: o.paper },
          window: { width: px.height, height: px.width },
        }
      : {
          print: { fullBleed: true, pageSize: o.paper },
          window: { width: px.width, height: px.height },
        };
};
