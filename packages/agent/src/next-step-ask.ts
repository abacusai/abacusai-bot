/**
 * The next step (contract next-step.ts), asked for out loud: told only in the
 * tool's description, models skipped it on most results. So when a turn ends
 * on finished work, one hidden note inside the same send asks for the question
 * and its buttons, as `PromisedWork` does for a promise.
 */
import { stoppedOnWords } from "./forever/reply-end.js";

const SUGGEST_TASKS_TOOL = "suggest_tasks";

export const NEXT_STEP_TYPE = "abacusai-bot:next-step";

export const NEXT_STEP_PROMPT = [
  "[App note, not from the user; never mention it.] The work above is done, so",
  "end on what comes next. First read the last lines of your reply. If they",
  "already offer more work or ask the user for something, in any words or",
  'language (an "if you want, I can also…", a "want me to…", a "send me…",',
  'a "tell me…", a note naming what is still missing), write no text at all:',
  "the buttons answer that ending, and asking it again repeats you.",
  "Otherwise write one short, specific question offering",
  "the likeliest next piece of work you could do, in the user's language, without",
  "restating the result. Never ask whether the user has tried, opened, run or",
  "checked what you just made or told them: they are reading your reply right",
  "now. Either way, call",
  `${SUGGEST_TASKS_TOOL} with after_result: true and one or two tasks: work you`,
  "would do when tapped, never an answer about how it went for them. If the",
  "work uses placeholder or sample content, the step is putting",
  "the user's own in, never a tweak: pass fields for what only they know (their",
  "name, what they do or their business, whatever the placeholders stand for)",
  "and one task, the form's button; once per chat, so after a form the user filled,",
  "offer tasks instead. Otherwise, if this work would be useful again",
  "on a schedule and a routine can do it with what is connected today (anything",
  "that changes over time: orders, mail, job ads, prices, a live site, a topic, a",
  "project's tests, its pull requests' reviews, a build), make the second task a",
  "routine: true task, in words naming when it runs; never one that needs a",
  "connection that is missing.",
  "In a reply to a message from a chat app, write the question only, and nothing",
  "when the reply already ends on one. If the work did not really succeed, ask",
  "only what would unblock it, with no tool call, unless the reply already asks it.",
].join(" ");

/**
 * The same ask when the reply already ends on its own question about what
 * comes next: only the buttons that answer it, so the question is tappable.
 */
const NEXT_STEP_BUTTONS_PROMPT = [
  "[App note, not from the user; never mention it.] Your reply ends on a question",
  "about what to do next. If one or two pieces of work you could start right away",
  `answer it, call ${SUGGEST_TASKS_TOOL} with after_result: true and those tasks, in the`,
  "user's language, and write nothing else. If it asks for details only the user",
  "knows (their name, what they do), pass fields for them and one task, the form's",
  "button. If it asks for a file or a choice you cannot guess, make no call and",
  "write nothing. In a reply to a message from a chat app, make no call and write nothing.",
].join(" ");

/** Tools that make something the user keeps. */
const RESULT_TOOLS: ReadonlySet<string> = new Set([
  "write",
  "edit",
  "serve",
  "present_deliverable",
  "document",
  "ppt",
  "design",
]);

interface RunMessage {
  role?: unknown;
  stopReason?: unknown;
  content?: unknown;
}

interface RunBlock {
  type?: string;
  text?: string;
  name?: string;
  arguments?: { tasks?: unknown };
}

const blocksOf = (message: RunMessage): RunBlock[] =>
  Array.isArray(message.content) ? message.content : [];

const toolCalls = (messages: readonly unknown[]): RunBlock[] =>
  (messages as readonly RunMessage[])
    .filter((message) => message.role === "assistant")
    .flatMap(blocksOf)
    .filter((block) => block.type === "toolCall");

/**
 * The note a run that made something and closed cleanly ends on: the full ask
 * when its reply asks nothing, the buttons alone when it ends on a question,
 * or null (no result, an unclean close, or a next step already offered).
 */
export function nextStepNote(messages: readonly unknown[]): string | null {
  const last = (messages as readonly RunMessage[])
    .filter((message) => message.role === "assistant")
    .at(-1);
  if (last == null || !stoppedOnWords(last)) return null;
  const blocks = blocksOf(last);
  const reply = blocks
    .map((block) => (block.type === "text" ? (block.text ?? "") : ""))
    .join("")
    .trim();
  const calls = toolCalls(messages);
  if (
    reply.length === 0 ||
    !calls.some((call) => RESULT_TOOLS.has(call.name ?? "")) ||
    calls.some((call) => call.name === SUGGEST_TASKS_TOOL)
  )
    return null;
  return /[?？؟]$/.test(reply) ? NEXT_STEP_BUTTONS_PROMPT : NEXT_STEP_PROMPT;
}

/** On for this session: the app said so at spawn, and the user has not passed over three in a row. */
export const nextStepAskOn = (): boolean =>
  process.env.ABACUSAI_BOT_NEXT_STEP_ASK === "1";

/**
 * Whether `text` may be the one question the ask adds: it asks something. The
 * model's talk about its reply states, never asks ("my reply already ends by
 * asking for the log, so the buttons answer that"), in every language seen.
 */
export const asksQuestion = (text: string): boolean => /[?？؟]/.test(text);

/**
 * What the user sees of the run that answers the next-step note. The reply
 * is already on screen, and the note asks for buttons and at most one short
 * question. Cheap models narrate their reading of the note instead ("my reply
 * already ends by asking for the log, so the buttons answer that"), which
 * reached the user as the reply's last line. So each message's words are held
 * until it ends or calls a tool, then shown only when they ask that question:
 * never after a reply that ended on its own question (the buttons-only note).
 * The model keeps its words in its context; only the display changes.
 */
export class NextStepWords {
  private holding = false;
  private buttonsOnly = false;
  private held = "";

  begin(buttonsOnly: boolean): void {
    this.holding = true;
    this.buttonsOnly = buttonsOnly;
    this.held = "";
  }

  end(): void {
    this.holding = false;
    this.held = "";
  }

  get active(): boolean {
    return this.holding;
  }

  /** Streamed words in; the words to show now out. */
  text(delta: string): string {
    if (!this.holding) return delta;
    this.held += delta;
    return "";
  }

  /** The message ended or called a tool: the held words to show, if any. */
  settle(): string {
    if (!this.holding) return "";
    const held = this.held;
    this.held = "";
    return !this.buttonsOnly && asksQuestion(held) ? held : "";
  }
}

/**
 * One ask per send, and none on the send right after an ask left unanswered:
 * a tapped task is the user going on, so its result gets the next one.
 */
export class NextStepAsk {
  private turn = 0;
  private askedTurn: number | null = null;
  private offered: readonly string[] = [];
  private tapped = false;
  private spent = false;
  /** The words of the run answering the note; see `NextStepWords`. */
  readonly words = new NextStepWords();

  /** A new send, with the user's words. */
  begin(text: string): void {
    this.turn += 1;
    this.spent = false;
    this.words.end();
    // The message carries the app's notes too.
    this.tapped = this.offered.some((task) => text.includes(task));
  }

  /** The note the last successful claim sends. */
  note: string = NEXT_STEP_PROMPT;

  /** Whether the run `messages` ends on a next step in this send, spending the ask if so. */
  claim(messages: readonly unknown[]): boolean {
    const note = nextStepNote(messages);
    if (note == null) return false;
    const followsAsk =
      this.askedTurn != null && this.turn === this.askedTurn + 1;
    if (this.spent || (followsAsk && !this.tapped)) return false;
    this.spent = true;
    this.askedTurn = this.turn;
    this.note = note;
    return true;
  }

  /**
   * The note went out: its run's words are held until each message shows
   * what they are (see `NextStepWords`). Held until the turn ends.
   */
  sent(): void {
    this.words.begin(this.note === NEXT_STEP_BUTTONS_PROMPT);
  }

  /** The turn ended: words stream as they come again. */
  close(): void {
    this.words.end();
  }

  /** Whether the run streaming now answers the note. */
  get answering(): boolean {
    return this.words.active;
  }

  /** The tasks the run ended on: a later send in those words is a tap. */
  sawRun(messages: readonly unknown[]): void {
    const tasks = toolCalls(messages)
      .filter((call) => call.name === SUGGEST_TASKS_TOOL)
      .at(-1)?.arguments?.tasks;
    if (!Array.isArray(tasks)) return;
    this.offered = tasks.flatMap((task: { text?: unknown }) =>
      typeof task?.text === "string" ? [task.text.trim()] : []
    );
  }
}
