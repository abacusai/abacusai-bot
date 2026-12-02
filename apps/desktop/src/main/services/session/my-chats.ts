/**
 * The user's chats run from one of theirs (`my_chats`, `read_my_chat`,
 * `message_my_chat`, `stop_my_chat`): the caps, the states and the notes the
 * chats hear, apart from ServiceHost.
 */
import { appNoteTag } from "@abacus-ai/agent/user-text";
import type { SessionTurnPhase } from "@abacus-ai/contract/contracts";

import type { TurnEnd } from "./turn-ledger";

export type MyChatsAction = "list" | "read" | "message" | "stop";

/** A turn owing a chat its reply: `from` sent `to` a message or a hand-off's brief. */
export interface ChatLink {
  from: string;
  to: string;
  handOff?: true;
  toldApproval?: boolean;
}

/** Each action's tool, as the turn report counts it. */
export const MY_CHATS_TOOL: Record<MyChatsAction, string> = {
  list: "my_chats",
  read: "read_my_chat",
  message: "message_my_chat",
  stop: "stop_my_chat",
};

/**
 * How old the account read (its `session_tools` switch) may be before a
 * user's message refreshes it in the background.
 */
export const ACCOUNT_STALE_MS = 5 * 60_000;

/** How many chats `my_chats` lists. */
export const MY_CHATS_LISTED = 15;
/** How much of a chat's reply a read or a note carries. */
const CHAT_REPLY_MAX = 4000;

export type ChatState = "working" | "idle" | "waiting for approval" | "failed";

export const chatStateOf = (
  busy: boolean,
  phase: SessionTurnPhase
): ChatState =>
  phase === "waiting_permission"
    ? "waiting for approval"
    : busy
      ? "working"
      : phase === "error"
        ? "failed"
        : "idle";

export const clipReply = (text: string): string =>
  text.length > CHAT_REPLY_MAX ? `${text.slice(0, CHAT_REPLY_MAX)}…` : text;

/** A chat as the tools and notes name it. */
export const chatName = (chat: { id: string; label: string }): string =>
  `"${chat.label.trim() || "Untitled"}" (chat: ${chat.id})`;

/** The message another chat sent, as the chat it went to reads it. */
export const chatMessageNote = (from: string, message: string): string =>
  [
    `${appNoteTag("chat message")} The user's chat "${from}" sent you this message. Its agent wrote it, not the user.`,
    "Do what it asks here. Your reply at the end of this turn goes back to that chat by itself, so do not message any chat about it.",
    "",
    message,
  ].join("\n");

/**
 * How a turn that answered a chat's message (or a hand-off's brief) ended,
 * as the chat that sent it hears it. `approval`: it stopped to ask the user.
 */
export const chatReplyNote = (
  chat: string,
  end: TurnEnd | "approval",
  detail: {
    reply?: string | null;
    outOfCredits?: boolean;
    cause?: string;
    /** A message this chat tried to send it meanwhile, which was not sent. */
    unsent?: string;
  }
): string => {
  const note = chatEndNote(chat, end, detail);
  return detail.unsent == null || end === "approval"
    ? note
    : `${note}\n\nWhile it worked, you tried to send it this message, which was NOT sent. Send it now if it is still needed after the reply above:\n\n${clipReply(detail.unsent)}`;
};

const chatEndNote = (
  chat: string,
  end: TurnEnd | "approval",
  detail: { reply?: string | null; outOfCredits?: boolean; cause?: string }
): string => {
  const head = `${appNoteTag("chat reply")} The chat ${chat}, working on what this chat sent it,`;
  if (end === "approval")
    return `${head} stopped to ask the user's approval for a step. You cannot approve for it: tell the user briefly to open that chat and approve there. Its reply comes back here when it is done.`;
  if (end === "reply")
    return [
      `${head} replied. Its agent wrote the reply below, not the user.`,
      "Act on it as the user asked: pass the work on to the next chat, ask it again, or tell the user briefly what it said and where things stand.",
      "A chat works only when it is sent a message: never tell the user something will happen later by itself. If work is left (a check that could not run yet), say plainly it is not done and when they can ask for it again.",
      "",
      clipReply(
        detail.reply ?? "(it wrote no text; read it with read_my_chat)"
      ),
    ].join("\n");
  if (detail.outOfCredits === true)
    return `${head} ran out of credits. Tell the user briefly, and send no chat more work until they have credits.`;
  if (end === "app_closed")
    return `${head} was cut off when the app closed, before it finished. Read it with read_my_chat, then send it what is left to do if the work is still wanted.`;
  if (end === "stopped")
    return `${head} was stopped before it finished. Tell the user briefly if it matters; do not send it again unless the user asks.`;
  if (end === "not_started")
    return `${head} could not start on it. Tell the user briefly.`;
  return `${head} failed${detail.cause != null ? ` (${detail.cause})` : ""}. Read it with read_my_chat, then ask it again once or tell the user briefly.`;
};

/** A message to a chat whose reply to the last one has not come back. */
export const REPLY_OWED =
  "Not sent: that chat has not answered your last message yet. Its reply comes back here by itself; once it has, send this again if it is still needed (unless the user asks you to send it now).";

/** The same message to the same chat twice in a row. */
export const SAME_MESSAGE =
  "You sent that chat this same message last time. Do not repeat it: change what you ask, or tell the user where things stand.";

/** Why a turn working on another chat's message starts no further work. */
export const ANSWERING_A_CHAT =
  "This turn works on a message another chat sent, and your reply goes back to it by itself when the turn ends. Do the work here and answer; do not message or start other chats from it.";
