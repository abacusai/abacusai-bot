/**
 * The voice layer's side of a voice session in the page: its transcript (the
 * user's words, its own replies, its actions and their results, news from
 * the work agent) and the loop of one reply. The talker answers; each action
 * it calls runs on the chat, and its result goes back to it, until it has
 * nothing more to do. Every action answers: a result, or why it could not
 * (so a question is never left on a promise).
 *
 * Cutting in ends only the talker's call and speech, never the work: the
 * cut reply keeps what the user heard of it, marked, so the talker knows.
 */
import type {
  VoiceTalk,
  VoiceTalkInput,
  VoiceTalkMessage,
} from "@abacus-ai/contract/contract/voice";
import type { VoiceSessionEntry } from "@abacus-ai/contract/voice-session";

export type Talk = (
  input: VoiceTalkInput,
  signal: AbortSignal
) => Promise<AsyncIterable<VoiceTalk>>;

/** Runs one of the talker's actions on the chat: its result, in words. */
export type RunAction = (
  name: string,
  args: Record<string, string>
) => Promise<string | { prompt: string }>;

/** Calls in one reply, so a talker that keeps calling actions still ends. */
const MAX_CALLS = 4;
/** Entries the talker is sent: the session's latest. */
const KEPT = 12;

/**
 * Said the moment the talker calls an action with no words of its own (its
 * prompt asks it to stay quiet with an action): the user hears at once that it is on it. Words
 * of the talker's that only say the same (its own "On it.") are dropped for
 * it, so it is never said twice nor late.
 */
export const ACTION_LINES: Record<string, string> = {
  start_task: "On it.",
  steer_task: "Got it.",
  stop_task: "Stopping it.",
  task_status: "Let me check.",
  show_preview: "Opening it.",
  get_account: "Checking your account.",
};

/** Words, lowercase letters only: "On it." and "on it" are the same line. */
const bare = (text: string): string =>
  text.toLowerCase().replace(/[^\p{L}]/gu, "");
const STOCK = Object.values(ACTION_LINES).map(bare);
/** Words that may still turn out to be only a stock line: held until they do not. */
const mayBeStock = (text: string): boolean => {
  const words = bare(text);
  return STOCK.some((line) => line.startsWith(words));
};

export const CUT_MARK =
  "[cut off here by the user: they did not hear the rest]";

export class VoiceLayer {
  readonly messages: VoiceTalkMessage[] = [];
  /** A cut reply's whole text: the transcript shows all of it, the talker only what was heard. */
  readonly #whole = new Map<VoiceTalkMessage, string>();

  constructor(
    readonly talk: Talk,
    readonly runAction: RunAction,
    readonly status: () => string,
    readonly log: (line: string) => void = () => undefined,
    readonly awaitingConfirmation: () => boolean = () => false
  ) {}

  /** The latest entries, starting at something said (never at an action's result). */
  #recent(): VoiceTalkMessage[] {
    let from = Math.max(0, this.messages.length - KEPT);
    const said = (at: number) => {
      const role = this.messages[at]!.role;
      return role === "user" || role === "event";
    };
    while (from < this.messages.length && !said(from)) from++;
    return this.messages.slice(from);
  }

  /** The reply before this one: replies run one at a time, so none interleaves. */
  #previous: Promise<void> = Promise.resolve();
  #acting: VoiceTalkMessage | null = null;

  /** Where the last thing said (the user's words, or news from the work) is. */
  #lastSaid(): number {
    for (let at = this.messages.length - 1; at >= 0; at--) {
      const role = this.messages[at]!.role;
      if (role === "user" || role === "event") return at;
    }
    return -1;
  }

  /**
   * The talker's answer to what the user said, or to news from the work:
   * its words as they stream. Throws when it could not answer. Replies run
   * one at a time: a new one starts when the one before (cut, it ends
   * quickly) has recorded its last action's result.
   */
  async *reply(
    entry: { role: "user" | "event"; content: string },
    signal: AbortSignal
  ): AsyncGenerator<string> {
    const before = this.#previous;
    let done!: () => void;
    this.#previous = new Promise((resolve) => (done = resolve));
    try {
      await before;
      if (signal.aborted) return;
      this.messages.push(entry);
      /** Something of this reply has been said: a silent action needs no line. */
      let spoke = false;
      // Up to MAX_CALLS calls may act; one more, past them, only talks (it
      // says what the last actions did).
      for (let call = 0; call <= MAX_CALLS && !signal.aborted; call++) {
        const final = entry.role === "event" || call === MAX_CALLS;
        const said: VoiceTalkMessage & { role: "assistant" } = {
          role: "assistant",
          content: "",
          actions: [],
        };
        let failed: string | null = null;
        const asked = performance.now();
        let first: number | null = null;
        const events = await this.talk(
          {
            messages: this.#recent(),
            status: this.status(),
            ...(final ? { final } : {}),
          },
          signal
        );
        // Cut before it opened: cut() has recorded that nothing was heard.
        if (signal.aborted) return;
        this.messages.push(said);
        /** The reply's opening words while they may be only a stock line. */
        let held: string | null = spoke ? null : "";
        for await (const event of events) {
          first ??= performance.now();
          if (event.type === "text") {
            if (held != null) {
              held += event.text;
              if (mayBeStock(held)) continue;
              said.content += held;
              spoke ||= held.trim() !== "";
              yield held;
              held = null;
              continue;
            }
            said.content += event.text;
            spoke ||= event.text.trim() !== "";
            yield event.text;
          } else if (event.type === "action") {
            if (final || event.name === "answer_card") continue;
            said.actions.push({
              id: event.id,
              name: event.name,
              args: event.args,
            });
            // Nothing said yet (or only a stock line, held): the action's
            // own line is said now, as it arrives, not when the call ends.
            if (!spoke && !this.awaitingConfirmation()) {
              spoke = true;
              held = null;
              const line = ACTION_LINES[event.name] ?? "Okay.";
              said.content = `${line} `;
              yield said.content;
            }
          } else if (event.type === "failed") failed = event.error;
          else
            this.log(
              `talker: first token ${Math.round((first ?? performance.now()) - asked)} ms, credits ${event.credits ?? "not given"}`
            );
        }
        if (signal.aborted) return;
        // Only a stock line, with an action: the action's own is said for it.
        // Without one, they were the reply.
        if (
          held != null &&
          held.trim() !== "" &&
          (said.actions.length === 0 || failed != null)
        ) {
          said.content += held;
          spoke = true;
          yield held;
        }
        // The call's last sentence is whole: said now, not joined to the next call's.
        if (said.content !== "" && !/\s$/.test(said.content)) yield " ";
        if (failed != null) {
          // What it said before failing stays (it was heard); no action of it runs.
          said.actions = [];
          if (said.content === "") this.messages.pop();
          throw new Error(`the voice could not answer: ${failed}`);
        }
        if (said.actions.length === 0) return;
        for (const action of said.actions) {
          // Cut in during the actions: those already done are recorded;
          // the rest are dropped from what it did.
          if (signal.aborted) {
            said.actions = said.actions.filter((done) =>
              this.messages.some(
                (entry) => entry.role === "tool" && entry.actionId === done.id
              )
            );
            return;
          }
          this.#acting = entry;
          const result = await this.runAction(action.name, action.args).catch(
            () => (signal.aborted ? null : "That did not work.")
          );
          this.#acting = null;
          if (result == null) return;
          if (typeof result !== "string") {
            // Only the app supplies a confirmation question. No further model
            // calls or sibling actions can change it before confirmation.
            said.actions = said.actions.slice(0, said.actions.indexOf(action));
            this.messages.push({
              role: "assistant",
              content: result.prompt,
              actions: [],
            });
            yield result.prompt;
            return;
          }

          this.messages.push({
            role: "tool",
            actionId: action.id,
            content: result,
          });
        }
      }
    } finally {
      done();
    }
  }

  /**
   * The user cut in: the reply under way keeps only what they heard,
   * marked. Cut before it said anything (its call not yet open, or running
   * an action), the mark alone records that nothing was heard.
   */
  cut(heard: string): void {
    const from = this.#lastSaid();
    if (from < 0) return;
    const mark = `${heard.trim()} ${CUT_MARK}`.trim();
    const reply = this.messages
      .slice(from + 1)
      .findLast((entry) => entry.role === "assistant");
    if (reply != null) {
      if (!this.#whole.has(reply)) this.#whole.set(reply, reply.content);
      reply.content = mark;
    } else
      this.messages.push({ role: "assistant", content: mark, actions: [] });
  }

  /**
   * The session as the chat's transcript shows it: what the user said, news
   * from the work, and each reply whole (a cut one with what was heard of
   * it) with the work it handed off. The latest 400 entries.
   */
  transcript(): VoiceSessionEntry[] {
    const clip = (text: string) => text.slice(0, 8000);
    const entries: VoiceSessionEntry[] = [];
    for (const message of this.messages) {
      if (message.role === "user" || message.role === "event")
        entries.push({ role: message.role, text: clip(message.content) });
      else if (message.role === "assistant") {
        const whole = this.#whole.get(message);
        const cut = whole != null || message.content.includes(CUT_MARK);
        const heard = message.content.replace(CUT_MARK, "").trim();
        const text = whole ?? (cut ? heard : message.content);
        const actions = [...new Set(message.actions.map((a) => a.name))];
        if (text.trim() === "" && actions.length === 0) continue;
        entries.push({
          role: "assistant",
          text: clip(text.trim()),
          ...(cut ? { heard: clip(heard) } : {}),
          ...(actions.length > 0 ? { actions: actions.slice(0, 8) } : {}),
        });
      }
    }
    return entries.slice(-400);
  }

  /**
   * The user went on before the reply made a sound: their words join the
   * next turn, so this turn and its reply leave the session. False when the
   * last thing said was not the user's (news from the work stays), or its
   * reply already did something (work handed off stays recorded).
   */
  retract(entry?: VoiceTalkMessage): boolean {
    const from = this.#lastSaid();
    if (from < 0 || this.messages[from]!.role !== "user") return false;
    if (entry && this.messages[from] !== entry) return false;
    if (this.messages[from] === this.#acting) return false;
    if (this.messages.slice(from).some((entry) => entry.role === "tool"))
      return false;
    this.messages.splice(from);
    return true;
  }
}
