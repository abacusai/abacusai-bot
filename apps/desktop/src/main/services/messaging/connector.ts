import fs from "fs";
import { randomBytes } from "node:crypto";
import path from "path";

import type {
  MessagingChatKind,
  MessagingPlatformId,
  MessagingPlatformState,
} from "@abacus-ai/contract/messaging";
import type { BrowserWindow, WebContents } from "electron";

import { abacusBotHome } from "../../paths";
import type { LaneFailure } from "./lane-supervisor";

/**
 * The contract every platform connector implements: receive text, send text,
 * report state. Pairing, routing to an agent session and collecting the reply
 * are platform-independent and live in `messaging-gateway-service.ts`, so a
 * new platform is one of these and nothing else.
 */

/** One inbound message, normalised across platforms. */
export type InboundMessage = {
  /** Platform-native sender id. Stable, and what pairing is keyed on. */
  userId: string;
  userName: string | null;
  /** Where a reply goes. Not always equal to userId (groups, threads, email). */
  chatId: string;
  /** A group or channel, or one person. Left out when the platform cannot tell. */
  kind?: MessagingChatKind;
  /** The chat's own name where userName is the person who posted (a group's). */
  chatName?: string;
  text: string;
  /**
   * Media that arrived with the message, already saved to disk by the
   * connector; the gateway frames each path into the prompt.
   */
  attachments?: Array<{
    /** Absolute path under the messaging-media directory. */
    path: string;
    /** The sender's filename, or a made-up one for unnamed media. */
    name: string;
    mimeType: string | null;
  }>;
  /** Per-platform context a reply needs: an email Message-ID, a thread_ts. */
  replyContext?: Record<string, string>;
  /** The platform's own message id, where it has one: catch-up dedupes on it. */
  id?: string;
};

/** A chat `backlog` may read, as the answer rule judges it. */
export type BacklogCandidate = {
  chatId: string;
  userId: string;
  kind?: MessagingChatKind;
  /** The user's own chat on the lane. */
  own: boolean;
};

/** One chat's traffic since the lane last watched, as `backlog` reads it. */
export type BacklogChat = {
  chatId: string;
  userId: string;
  userName: string | null;
  kind?: MessagingChatKind;
  /** Messages from the other side after `since`, oldest first. */
  messages: Array<{ id: string; at: number; text: string }>;
  /** The chat's newest message is the user's own: answered from the phone. */
  answered: boolean;
  /** Past `maxChats`: not opened, so nothing was read. */
  unread?: true;
};

/**
 * Read a backlog the same way on every lane: the chats the answer rule wants
 * (the user's own first), capped, then each opened for what came in after
 * `since`. Over the cap a wanted chat is only reported, never read.
 */
export const collectBacklog = async (
  candidates: ReadonlyArray<{
    chatId: string;
    userId?: string;
    name: string | null;
    kind?: MessagingChatKind;
    own: boolean;
  }>,
  read: (
    chatId: string
  ) => Promise<
    Array<{ id?: string; at: number; text: string; direction: "in" | "out" }>
  >,
  sinceMs: number,
  maxChats: number,
  wanted: (chat: BacklogCandidate) => boolean
): Promise<BacklogChat[]> => {
  const chats = candidates
    .filter((chat) =>
      wanted({
        chatId: chat.chatId,
        userId: chat.userId ?? chat.chatId,
        own: chat.own,
        ...(chat.kind != null ? { kind: chat.kind } : {}),
      })
    )
    .sort((a, b) => Number(b.own) - Number(a.own));
  const out: BacklogChat[] = [];
  for (const [index, chat] of chats.entries()) {
    const base = {
      chatId: chat.chatId,
      userId: chat.userId ?? chat.chatId,
      userName: chat.name,
      ...(chat.kind != null ? { kind: chat.kind } : {}),
    };
    if (index >= maxChats) {
      out.push({ ...base, messages: [], answered: false, unread: true });
      continue;
    }
    const rows = (await read(chat.chatId)).filter(
      (row) => row.text.trim().length > 0
    );
    const newest = rows.at(-1);
    out.push({
      ...base,
      answered: newest?.direction === "out",
      messages: rows
        .filter((row) => row.direction === "in" && row.at > sinceMs)
        .map((row) => ({
          id: row.id ?? `${chat.chatId}:${row.at}:${row.text.slice(0, 40)}`,
          at: row.at,
          text: row.text,
        })),
    });
  }
  return out;
};

export type ConnectorCallbacks = {
  onMessage: (message: InboundMessage) => void;
  /**
   * `failure` labels an `error`: whether the gateway's LaneSupervisor may
   * retry it. Left out, an error waits for the user.
   */
  onState: (
    state: MessagingPlatformState,
    errorMessage?: string,
    failure?: LaneFailure
  ) => void;
  /** The platform has just proven which chat is the user's own. */
  onSelfLinked?: () => void;
  /** Diagnostics; surfaced in the main-process log, not the UI. */
  onLog: (line: string) => void;
  /**
   * This computer has no internet (the connectivity owner says so): a page
   * that will not load is that, not a lost link.
   */
  internetDown?: () => boolean;
  /** Ask the connectivity owner again now, before something only the internet could explain is believed. */
  checkInternet?: () => Promise<void>;
};

export interface MessagingConnector {
  readonly id: MessagingPlatformId;
  /**
   * Resolves once connected (or the poll loop is running); a later failure is
   * reported through `onState`, not by rejecting.
   */
  start(): Promise<void>;
  stop(): Promise<void>;
  /**
   * Re-read the login state from the platform right now and report any change
   * through `onState`. Optional: web-driven connectors answer off their page;
   * token platforms have nothing fresher than their socket.
   */
  probeLive?(): Promise<boolean>;
  sendText(
    chatId: string,
    text: string,
    replyContext?: Record<string, string>
  ): Promise<void>;
  /**
   * The platform's address book, for "send this to Mom". Optional: token
   * platforms know nobody until somebody writes in, which pairing covers.
   */
  listContacts?(): Array<{ chatId: string; name: string; isGroup?: boolean }>;
  /**
   * Chats with messages waiting, read fresh from the platform's own store.
   * Optional: a scrape of unread badges is a guess, and this must not be one.
   * Throws when the platform cannot say right now.
   */
  unreadChats?(): Promise<
    Array<{ chatId: string; name: string; unreadCount: number }>
  >;
  /**
   * The chat id that means "me" on this platform. Null until connected; the
   * one address the user must never be asked for, since connecting set it.
   */
  selfChatId?(): string | null;
  /**
   * A chat only the user reads that the app may write to but never answers
   * (Telegram's Saved Messages): a way to reach "me" when the preferred one
   * is down. Never `selfChatId`, which the inbound gate treats as the owner.
   */
  ownChatForSend?(): string | null;
  /**
   * What arrived while the lane was not watching: chats with activity after
   * `sinceMs` that `wanted` keeps (the gateway's answer rule), the user's own
   * first, then newest; at most `maxChats` opened. Optional: a lane that
   * cannot date its chats without opening them (marking them read) has none.
   */
  backlog?(
    sinceMs: number,
    maxChats: number,
    wanted: (chat: BacklogCandidate) => boolean
  ): Promise<BacklogChat[]>;
  /**
   * Whether the chat list has actually been read. A page reports `connected`
   * before its DM rail renders, so the gateway treats a connected platform as
   * still starting until this says otherwise.
   */
  contactsReady?(): boolean;
  /**
   * A chat's real recent history, opening it if need be. The gateway's log
   * only holds what arrived while the app ran; optional because only a live
   * client can answer, and the gateway falls back to its log.
   */
  readChat?(
    chatId: string,
    limit: number
  ): Promise<
    Array<{
      userName: string | null;
      text: string;
      direction: "in" | "out";
      at: string;
    }>
  >;
  /**
   * Search the platform's own history by message content ("which chat
   * mentioned X?" when no name lookup lands). Returns matching chats with a
   * snippet each: a pointer for readChat, not the thread. `scope` narrows to
   * one chat where search is per-chat (Discord); global search ignores it.
   */
  searchMessages?(
    query: string,
    limit: number,
    scope?: string
  ): Promise<
    Array<{ chatId: string; name: string; snippet: string; when: string }>
  >;
  /**
   * Send a file with an optional caption. Optional: a platform without it
   * answers the tool with a clear "not supported here".
   */
  sendFile?(chatId: string, filePath: string, caption?: string): Promise<void>;
}

/** Files larger than this are refused rather than half-uploaded. */
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

/**
 * Save inbound media under `messaging-media/<platform>/<chat>/<stamp>-<name>`
 * in the app home. Chat ids are display names on the web platforms, so they
 * are sanitized rather than trusted. An album arrives in one burst under one
 * name (WhatsApp's are all image.jpg), so the stamp alone can repeat: the random
 * part keeps every file, and `wx` fails rather than overwrite one.
 */
export const saveInboundMedia = (
  platform: MessagingPlatformId,
  chatId: string,
  name: string,
  data: Buffer
): string => {
  const safeChat =
    chatId
      .replace(/[^\p{L}\p{N}._ -]+/gu, "_")
      .trim()
      .slice(0, 60) || "chat";
  const safeName =
    path
      .basename(name)
      .replace(/[^\p{L}\p{N}._ -]+/gu, "_")
      .slice(0, 80) || "file";
  const dir = path.join(abacusBotHome(), "messaging-media", platform, safeChat);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = `${Date.now()}-${randomBytes(4).toString("hex")}`;
  const file = path.join(dir, `${stamp}-${safeName}`);
  fs.writeFileSync(file, data, { flag: "wx" });
  return file;
};

/**
 * Reconnect backoff for the socket connectors, capped at 60s and jittered so
 * every running copy does not retry a platform in lockstep after an outage.
 */
export const backoffDelayMs = (attempt: number): number => {
  const base = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6));
  return base / 2 + Math.random() * (base / 2);
};

declare const pageScriptBrand: unique symbol;
/** Page code from this repo. Only `pageScript` makes one, and it splices in
 * nothing but other page scripts, so data can never become code. */
export type PageScript = string & { readonly [pageScriptBrand]: true };

export const pageScript = (
  strings: TemplateStringsArray,
  ...parts: PageScript[]
): PageScript =>
  strings.reduce(
    (code, text, i) => code + (i > 0 ? parts[i - 1] : "") + text,
    ""
  ) as PageScript;

/** Data as a script literal: JSON with the characters that could end a
 * string, a line or a <script> escaped (only ever inside JSON strings). */
export const scriptLiteral = (value: unknown): string =>
  (JSON.stringify(value) ?? "null").replace(
    /[<>/&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`
  );

/** Run one of our page scripts as an async function of `args`, which reach it
 * as data. Top-level `await` works inside. */
export const runPageScript = (
  contents: Pick<WebContents, "executeJavaScript">,
  script: PageScript,
  args: Record<string, unknown>
): Promise<unknown> =>
  contents.executeJavaScript(
    `(async function(args){ ${script} })(${scriptLiteral(args)})`,
    true
  );

/**
 * A page poll that never piles up: the next run is armed only once the last
 * one settled, and none runs while paused. A page that answers slowly (after
 * a sleep, say) gets polled less often, never queued behind itself.
 */
export class PollScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight = false;
  private active = false;
  private paused = false;

  constructor(
    private readonly task: () => Promise<void>,
    private readonly everyMs: number,
    private readonly onError: (error: unknown) => void
  ) {}

  /** (Re)start: the first run comes one interval from now. */
  start(): void {
    this.active = true;
    this.paused = false;
    this.arm(this.everyMs);
  }

  stop(): void {
    this.active = false;
    this.disarm();
  }

  pause(): void {
    this.paused = true;
    this.disarm();
  }

  /** Run again now, unless one is still in flight (it re-arms when done). */
  resume(): void {
    if (!this.active || !this.paused) return;
    this.paused = false;
    if (!this.inFlight) this.arm(0);
  }

  private disarm(): void {
    if (this.timer != null) clearTimeout(this.timer);
    this.timer = null;
  }

  private arm(ms: number): void {
    this.disarm();
    if (!this.active || this.paused) return;
    this.timer = setTimeout(() => void this.tick(), ms);
  }

  private async tick(): Promise<void> {
    this.timer = null;
    if (this.inFlight || !this.active || this.paused) return;
    this.inFlight = true;
    try {
      await this.task();
    } catch (error) {
      this.onError(error);
    } finally {
      this.inFlight = false;
      this.arm(this.everyMs);
    }
  }
}

/**
 * A send to a chat that can never take a message, such as a WhatsApp Status.
 * Final: the send is dropped, never retried and never kept to retry.
 */
export class UndeliverableChatError extends Error {}

/**
 * The user's own chat on a shared bot refused the message until the user
 * messages the bot there once (Discord's rule for an app it shares no
 * server with). Nothing went; it can go once they have.
 */
export class FirstMessageNeededError extends Error {}

/** A chat or person a name that did not resolve might have meant. */
export type RecipientCandidate = {
  name: string;
  /** The `to:` value that reaches it. */
  to: string;
  isGroup?: boolean;
  /** A person with no chat yet: the groups they are in with the user. */
  groups?: string[];
};

/**
 * A name that is not exactly one chat. Final, like any undeliverable send:
 * nothing went, and the only fix is the user saying who they meant. The
 * message is the one every chat app hands the model.
 */
export class RecipientNotFoundError extends UndeliverableChatError {
  constructor(
    readonly platformLabel: string,
    readonly asked: string,
    readonly candidates: RecipientCandidate[],
    readonly ambiguous: boolean,
    /** A read says so, rather than talk of a send nobody asked for. */
    purpose: "send" | "read" = "send"
  ) {
    super(
      recipientMissMessage(platformLabel, asked, candidates, ambiguous, purpose)
    );
    this.name = "RecipientNotFoundError";
  }
}

const describeCandidate = (row: RecipientCandidate): string => {
  const notes = [
    row.isGroup === true ? "a group" : null,
    row.groups != null && row.groups.length > 0
      ? `no chat yet, a member of ${row.groups
          .slice(0, 3)
          .map((group) => `"${group}"`)
          .join(" and ")}`
      : null,
    row.to !== row.name ? `to: "${row.to}"` : null,
  ].filter((note) => note != null);
  return notes.length > 0
    ? `"${row.name}" (${notes.join(", ")})`
    : `"${row.name}"`;
};

const recipientMissMessage = (
  platformLabel: string,
  asked: string,
  candidates: RecipientCandidate[],
  ambiguous: boolean,
  purpose: "send" | "read"
): string =>
  [
    `${purpose === "send" ? "Not sent" : "Not read"}: ${
      ambiguous
        ? `"${asked}" matches more than one ${platformLabel} chat or person.`
        : `no ${platformLabel} chat or person is called "${asked}".`
    }`,
    candidates.length > 0
      ? `Closest: ${candidates.slice(0, 8).map(describeCandidate).join("; ")}.`
      : "Nothing close either.",
    ...(purpose === "send"
      ? [
          "Nothing went to anyone. Ask the user who they meant (or for a phone number), and send only once they say.",
          "Never send it to a group, or to someone else, in that person's place.",
        ]
      : ["Ask the user which chat they mean."]),
  ].join(" ");

/** Whether `name` is close to what the user typed: a word of one starts a word of the other. */
export const nameIsClose = (asked: string, name: string): boolean => {
  const words = (text: string): string[] =>
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 2);
  const wanted = words(asked);
  const have = words(name);
  return wanted.some((a) =>
    have.some(
      (b) =>
        (b.startsWith(a) || a.startsWith(b)) &&
        Math.min(a.length, b.length) >= 3
    )
  );
};

/**
 * A send refused before it began, because the link was down: nothing went,
 * so it is safe to keep and send once the link is back.
 */
export class LinkDownError extends Error {}

/** What `boundedWait` rejects with when the page took longer than allowed. */
export class PageStalledError extends Error {}

/** `work`, but given up on after `ms` or once `signal` aborts. The work itself
 * keeps running; only the wait for it ends. */
export const boundedWait = <T>(
  work: Promise<T>,
  ms: number,
  signal?: AbortSignal
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const onAbort = (): void => finish(() => reject(signal?.reason));
    const timer = setTimeout(
      () =>
        finish(() =>
          reject(new PageStalledError(`no answer within ${ms / 1000}s`))
        ),
      ms
    );
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      settle();
    };
    if (signal?.aborted === true) return finish(() => reject(signal.reason));
    signal?.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error))
    );
  });

export type PageLockOptions = {
  /** A user's call: goes ahead of queued background work. */
  user?: boolean;
  /** Given up after this long. Before its turn the call just leaves the queue. */
  deadlineMs?: number;
  /** Also cut short once running: its signal aborts and the caller is answered. */
  interruptible?: boolean;
  /** What the caller gets at the deadline. */
  timeoutError?: () => Error;
};

type PageLockWaiter = { user: boolean; start: () => void };

/**
 * One thing drives a page at a time: a sweep's search typing replaces the
 * conversation a send just opened. User calls go ahead of background work,
 * and a call with a deadline gives up its place when the deadline passes.
 * Never claimed from inside a task: a nested claim waits on its own caller.
 */
export class PageLock {
  private holder: AbortController | null = null;
  private readonly waiting: PageLockWaiter[] = [];

  /** Something holds the page or waits for it. */
  get busy(): boolean {
    return this.holder != null || this.waiting.length > 0;
  }

  /** The running task's signal: page calls made inside it end when it is cut short. */
  get signal(): AbortSignal | undefined {
    return this.holder?.signal;
  }

  run<T>(
    task: (signal: AbortSignal) => Promise<T>,
    options: PageLockOptions = {}
  ): Promise<T> {
    const controller = new AbortController();
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      let done = false;
      const settle = (answer: () => void): void => {
        if (done) return;
        done = true;
        if (timer != null) clearTimeout(timer);
        answer();
      };
      const waiter: PageLockWaiter = {
        user: options.user === true,
        start: () => {
          this.holder = controller;
          void (async () => {
            try {
              const value = await task(controller.signal);
              settle(() => resolve(value));
            } catch (error) {
              settle(() => reject(error));
            } finally {
              this.holder = null;
              this.waiting.shift()?.start();
            }
          })();
        },
      };
      if (options.deadlineMs != null)
        timer = setTimeout(() => {
          const queued = this.waiting.indexOf(waiter);
          if (queued >= 0) this.waiting.splice(queued, 1);
          else if (options.interruptible !== true) return;
          const error =
            options.timeoutError?.() ?? new Error("The page did not answer.");
          controller.abort(error);
          settle(() => reject(error));
        }, options.deadlineMs);
      // Behind earlier user calls, ahead of any queued background work.
      const at = waiter.user ? this.waiting.findIndex((w) => !w.user) : -1;
      if (at < 0) this.waiting.push(waiter);
      else this.waiting.splice(at, 0, waiter);
      if (this.holder == null) this.waiting.shift()?.start();
    });
  }
}

/**
 * Split a reply to fit a platform's message cap, preferring paragraph then line
 * boundaries so a long agent answer doesn't get cut mid-word.
 */
export const chunkMessage = (text: string, limit: number): string[] => {
  if (text.length <= limit) return [text];

  const chunks: string[] = [];
  let rest = text;

  while (rest.length > limit) {
    const window = rest.slice(0, limit);
    // Prefer the last paragraph break, then the last line break, then a hard
    // cut. `lastIndexOf` on the window means we never split past the limit.
    const breakAt = Math.max(
      window.lastIndexOf("\n\n"),
      window.lastIndexOf("\n")
    );
    const cut = breakAt > limit * 0.5 ? breakAt : limit;
    chunks.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }

  if (rest.length > 0) chunks.push(rest);
  return chunks;
};

/**
 * Chat-list previews that are presence, not messages: "typing…" would
 * otherwise hand the agent a message nobody sent. English-only; the strings
 * match WhatsApp Web's own locale.
 */
export const isEphemeralPreview = (text: string): boolean =>
  /^(typing|recording audio|recording video|online)(…|\.\.\.)?$/i.test(
    text.trim()
  );

/**
 * The "Alice: " a group preview opens with ("You: " for ours). Bounded and
 * colon-terminated so it takes a speaker, not "Reminder: pick up the keys".
 */
const SPEAKER_PREFIX = /^[^:\n]{1,40}:\s+/;

/**
 * Is this chat-list preview the tail of something we just sent there? A
 * preview sweep cannot tell direction, so our own reply would be read back in
 * and answered. The preview truncates with an ellipsis, so the comparison is
 * prefix-tolerant in both directions.
 */
export const previewMatchesSent = (
  sent: readonly string[] | string | undefined,
  preview: string
): boolean => {
  if (sent == null) return false;
  const clipped = normalizeScrapedText(preview).replace(/…$/, "").trim();
  if (clipped.length === 0) return false;

  // A group preview names its speaker ("You: on my way"), so the raw text
  // matches nothing we sent and the bot would answer itself. Compare with the
  // speaker dropped too; another sender's text stays unmatched without it.
  const candidates = [clipped, clipped.replace(SPEAKER_PREFIX, "")];

  const own = typeof sent === "string" ? [sent] : sent;
  return own.some((entry) => {
    const text = normalizeScrapedText(entry);
    if (text.length === 0) return false;
    return candidates.some(
      (candidate) =>
        candidate.length > 0 &&
        (text.startsWith(candidate) || candidate.startsWith(text))
    );
  });
};

/**
 * Marks text this app sent into a chat where its own messages read back as
 * the user's (WhatsApp's "Message yourself"), so two installs on one phone
 * do not answer each other. Zero-width, and stripped by normalizeScrapedText,
 * so the check must run on the RAW text.
 */
export const BOT_SIGNATURE = "\u2063\u200b\u2063";

/**
 * Did an AbacusBot write this? Our signature, or the auto-reply protocol's
 * tags and preamble leaking from a build that does not strip them.
 */
export const looksLikeBotOutput = (raw: string): boolean =>
  raw.includes(BOT_SIGNATURE) ||
  /<\/?reply>/i.test(raw) ||
  raw.includes("[auto-reply]");

/**
 * One normalization for everything scraped out of a chat app's DOM: bidi
 * embedding marks, zero-width and word-joiner characters, and whitespace runs
 * that were never typed. Every connector runs scraped text through here
 * before anything compares, stores, or shows it.
 */
export const normalizeScrapedText = (text: string): string =>
  text
    // Bidi controls, zero-width spaces/joiners, word joiner, BOM.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();

/** The keys `pressPageKey` presses, as Chromium's debugger names them. */
const PAGE_KEYS = {
  Enter: {
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
    nativeVirtualKeyCode: 13,
    text: "\r",
    unmodifiedText: "\r",
  },
  Escape: {
    key: "Escape",
    code: "Escape",
    windowsVirtualKeyCode: 27,
    nativeVirtualKeyCode: 27,
  },
} as const;

/**
 * Press a key in a hidden page through the debugger's `Input.dispatchKeyEvent`.
 *
 * `sendInputEvent` delivers the key to a page that does not have focus, and
 * an editor that tracks its own focus ignores it: Discord's composer, once
 * its window has been shown and hidden again, kept the text after every
 * Enter. The debugger's key first gives the page focus inside Chromium (the
 * OS focus stays with whatever window has it; the hidden window stays
 * hidden), so the editor takes the key as a person's.
 *
 * Attached per call and detached after; a debugger someone else attached is
 * reused and left alone. Returns "input" when no debugger could be attached
 * and the key went through `sendInputEvent` instead.
 */
export const pressPageKey = async (
  win: BrowserWindow,
  name: keyof typeof PAGE_KEYS
): Promise<"debugger" | "input"> => {
  const dbg = win.webContents.debugger;
  const attachedHere = !dbg.isAttached();
  if (attachedHere) {
    try {
      dbg.attach("1.3");
    } catch {
      const keyCode = name === "Enter" ? "Return" : name;
      win.webContents.sendInputEvent({ type: "keyDown", keyCode });
      if (name === "Enter")
        win.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
      win.webContents.sendInputEvent({ type: "keyUp", keyCode });
      return "input";
    }
  }
  try {
    const key = PAGE_KEYS[name];
    await dbg.sendCommand("Input.dispatchKeyEvent", {
      type: "keyDown",
      ...key,
    });
    // The text belongs to the press alone.
    await dbg.sendCommand("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: key.key,
      code: key.code,
      windowsVirtualKeyCode: key.windowsVirtualKeyCode,
      nativeVirtualKeyCode: key.nativeVirtualKeyCode,
    });
  } finally {
    if (attachedHere) dbg.detach();
  }
  return "debugger";
};

/**
 * Put a real file into a page's `<input type="file">`. A file picker is native
 * UI no click can drive, so this uses the debugger's `DOM.setFileInputFiles`.
 * Attached per call and detached after; a debugger someone else attached is
 * reused and left alone.
 */
export const setFileInput = async (
  win: BrowserWindow,
  selector: string,
  filePath: string
): Promise<void> => {
  const dbg = win.webContents.debugger;
  const attachedHere = !dbg.isAttached();
  if (attachedHere) dbg.attach("1.3");
  try {
    const { root } = (await dbg.sendCommand("DOM.getDocument")) as {
      root: { nodeId: number };
    };
    const { nodeId } = (await dbg.sendCommand("DOM.querySelector", {
      nodeId: root.nodeId,
      selector,
    })) as { nodeId: number };
    if (nodeId === 0)
      throw new Error(`No file input on the page matched ${selector}.`);
    await dbg.sendCommand("DOM.setFileInputFiles", {
      nodeId,
      files: [filePath],
    });
  } finally {
    if (attachedHere) dbg.detach();
  }
};
