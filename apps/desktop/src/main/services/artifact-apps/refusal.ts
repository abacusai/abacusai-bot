/**
 * The funnel's detail for an install or keep refused: the old prefix
 * ("too_broad", "keep_too_broad"), which the dashboards count, then what
 * was found, so each cause is counted apart ("keep_too_broad__outside_chat":
 * the beacon keeps only letters, digits and "_", 40 of them).
 */
export type RefusalCause =
  /** Outside the chat's own folder, and not a page the chat made there. */
  | "outside_chat"
  /** The page file itself is a link out of its folder. */
  | "page_link"
  /** A file the page uses is outside its folder ("../x", "/x", file:). */
  | "uses_outside"
  /** The page itself may not be sent (a key file, a left-out folder). */
  | "not_sent"
  /** The page went missing between being shown and being kept. */
  | "missing"
  /** The page lies in another chat's folder. */
  | "other_chat"
  /** Changed since it was handed over. */
  | "changed"
  /** It needs a server running on this computer (needs-server.ts). */
  | "needs_server";

/** The walk's problem kind (site-pack.ts PageProblem), as a cause. */
export const walkCause = (
  kind: "outside" | "not-sent" | "missing" | "other-chat" | "changed"
): RefusalCause =>
  kind === "outside"
    ? "uses_outside"
    : kind === "not-sent"
      ? "not_sent"
      : kind === "other-chat"
        ? "other_chat"
        : kind;

export const refusalDetail = (
  launcher: boolean,
  reason: "too_broad" | "too_big",
  cause?: RefusalCause
): string =>
  `${launcher ? "" : "keep_"}${reason}${cause != null ? `__${cause}` : ""}`;

/**
 * Whether a refusal is told (the funnel, the agent's line). Kept on its own,
 * a page the chat did not make is not refused, it is just not the chat's:
 * the user's own project it showed or edited. Asked to install it, it is.
 */
export const refusalTold = (
  launcher: boolean,
  cause: RefusalCause | "too_big"
): boolean => launcher || cause !== "outside_chat";

/** Why an install or keep was refused, and the file it named, if any. */
export interface Refusal {
  cause: RefusalCause | "too_big";
  file?: string;
}

/** One plain line for the agent: why a page it presented was not kept as an app, and what to do. */
export const notKeptLine = (refusal: Refusal): string => {
  const file = refusal.file ?? "a file";
  const why: Record<Refusal["cause"], string> = {
    outside_chat: "it is not a page this chat made",
    page_link:
      "the page file is a link to somewhere outside its folder; save the page itself",
    uses_outside: `it uses ${file}, which is outside its folder; put that file inside the page's folder and link it from there`,
    not_sent: `the page (${file}) is a link, a protected file, or in a folder that is never copied; save it as an ordinary file in an ordinary folder`,
    missing: "the page is gone",
    other_chat: "it lies in another chat's folder",
    changed: "it changed since it was shown",
    needs_server: `it needs a server running on this computer (${file}), and an app opens with none behind it; make the page work by itself, keeping its data in the page, and present it without the server's address`,
    too_big: "it and the files it uses are over 100 MB (or 5,000 files)",
  };
  return `Not kept as an app: ${why[refusal.cause]}. Fix that and present it again.`;
};
