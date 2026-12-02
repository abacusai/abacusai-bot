/**
 * `abacusaibot://open` links (contract open-link.ts), once the user is signed
 * in: main holds the latest link and this takes it, at mount and whenever
 * main says one arrived. A chat this app has opens with the link's text in
 * its composer, never sent; text with no chat starts a new one with it in the
 * box (an email's first task); the upgrade page's link reads the account where
 * the app is; anything else opens home.
 */
import type { SessionRow } from "@abacus-ai/contract/contract/rows";
import {
  OPEN_LINK_UPGRADE_SRC,
  type OpenLink,
} from "@abacus-ai/contract/open-link";
import { useEffect } from "react";

import type { Db } from "#renderer/data/db";
import { followNotice } from "#renderer/data/queries/notices";
import type { Transport } from "#renderer/data/transport";
import {
  type Draft,
  updateDraft,
} from "#renderer/lib/continuity/composer-drafts";
import { markExternalOpen } from "#renderer/lib/navigation/external-open";
import { useAppNavigate } from "#renderer/lib/navigation/use-app-navigate";
import { planReturned } from "#renderer/lib/upgrade";

import { notificationOptions, withOwner } from "./notification-clicks";

const HOME = { to: "/bots/new" } as const;

/** A chat a link may open: one the user has, not a routine's run or an editor turn. */
const openable = (row: SessionRow | undefined): boolean =>
  row != null && row.routineId == null && row.editorFor == null;

/** Where a link to `sessionId` lands: its chat (a bot's opens in its bot), else home. */
export const chatTarget = (
  sessionId: string | null,
  db: Pick<Db, "collections">
) => {
  const row =
    sessionId == null ? undefined : db.collections.sessions.get(sessionId);
  const options =
    sessionId != null && openable(row)
      ? notificationOptions(withOwner({ sessionId }, db))
      : null;
  return options == null
    ? { options: HOME, sessionId: null }
    : { options, sessionId: sessionId! };
};

/** The composer with `text` in it, or null when the user already typed there. */
export const draftWithText = (
  current: Draft | undefined,
  text: string
): Draft | null =>
  current != null && current.text.trim().length > 0
    ? null
    : {
        ...(current ?? { attachments: [] }),
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      };

/**
 * Opens the chat (else home), with `text` waiting in its composer. With no
 * chat named, `text` starts a new chat: a fresh draft, so nothing the user
 * left half-written is replaced, taken once per link.
 */
export const openChatWithText = (
  sessionId: string | null,
  text: string | null,
  db: Pick<Db, "collections">,
  navigate: ReturnType<typeof useAppNavigate>,
  workspaceId?: string
): void => {
  if (sessionId == null && text != null) {
    void navigate({
      to: "/sessions/new",
      search: {
        prompt: text,
        offer: `open-link-${crypto.randomUUID()}`,
        ...(workspaceId != null && { workspace: workspaceId }),
      },
      transition: "nav-lateral",
    });
    return;
  }
  const target = chatTarget(sessionId, db);
  // Only an empty composer takes it: what the user wrote there stays.
  if (target.sessionId != null && text != null)
    updateDraft(
      target.sessionId,
      (draft) => draftWithText(draft, text) ?? draft
    );
  void navigate({ ...target.options, transition: "nav-lateral" });
};

export const OpenLinkHost = ({
  transport,
  db,
}: {
  transport: Transport;
  db: Pick<Db, "collections">;
}): null => {
  const navigate = useAppNavigate();
  useEffect(() => {
    const abort = new AbortController();
    const take = async (): Promise<void> => {
      const link: OpenLink | null = await transport.client.system
        .takeOpenLink({})
        .catch(() => null);
      if (link == null) return;
      markExternalOpen();
      // Back from paying in the browser: the screen that sent the user there
      // is still up, and hears the plan land.
      if (link.sessionId == null && link.src === OPEN_LINK_UPGRADE_SRC) {
        planReturned(transport.client);
        return;
      }
      await db.collections.sessions.preload().catch(() => undefined);
      // An installed app's folder main just added: the new chat may pick it.
      if (link.workspaceId != null)
        await db.collections.workspaces.utils.resync().catch(() => undefined);
      openChatWithText(
        link.sessionId,
        link.draft,
        db,
        navigate,
        link.workspaceId
      );
    };
    void take();
    followNotice(
      "system",
      transport,
      (event) => {
        if (event.type !== "open-link") return;
        markExternalOpen();
        void take();
      },
      abort.signal
    );
    return () => abort.abort();
  }, [transport, db, navigate]);
  return null;
};
