/**
 * A bot's first run is one reply stitched from several messages: text, a tool
 * call, more text after its result. Told to introduce itself once, a cheap
 * model still opens each new message with a fresh greeting ("Hi, I'm Chief of
 * Staff…"), so the user reads two or three introductions in one reply. Once
 * the run has shown the bot's name, a later message's opening sentence that
 * introduces the bot again is not shown. The model keeps every word in its
 * context; only the display (and the reply a chat app is sent) changes.
 */

/**
 * Text held at a message's start until its opening sentences are known. A
 * re-introduction is one or two sentences; past this the text is shown.
 */
export const GREETING_HOLD_CHARS = 400;
/** The name must come this early in a sentence for it to be an introduction. */
const NAME_WITHIN_CHARS = 60;
/** A longer sentence carries more than a greeting: it is kept. */
const INTRO_MAX_CHARS = 300;
/** "Hi!", "Merhaba!", "Ciao Roberto,": a greeting on its own, ahead of the name. */
const GREETING_MAX_WORDS = 3;

const SENTENCE_END = /[.!?…。！？]+["'”’)\]*_]*(?=\s|$)/gu;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;

/** Case, width and markdown emphasis aside: "**Chief of Staff**" is the name. */
const normalize = (text: string): string =>
  text.normalize("NFKC").toLowerCase().replace(/[*_`]/g, "");

/** Where `name` stands as a whole name in `text` (normalized), or -1. */
function nameAt(text: string, name: string): number {
  let from = 0;
  for (;;) {
    const at = text.indexOf(name, from);
    if (at < 0) return -1;
    const before = at > 0 ? (text[at - 1] ?? "") : "";
    const after = text[at + name.length] ?? "";
    if (!LETTER_OR_DIGIT.test(before) && !LETTER_OR_DIGIT.test(after))
      return at;
    from = at + 1;
  }
}

/** Whether `text` names the bot anywhere. */
export const namesBot = (text: string, name: string): boolean =>
  name.length > 0 && nameAt(normalize(text), normalize(name)) >= 0;

/** The sentences of one line, each with its trailing space; the last may be unfinished. */
function sentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const match of line.matchAll(SENTENCE_END)) {
    let end = match.index + match[0].length;
    while (end < line.length && /\s/u.test(line[end] ?? "")) end++;
    out.push(line.slice(start, end));
    start = end;
  }
  if (start < line.length) out.push(line.slice(start));
  return out;
}

const finished = (sentence: string): boolean =>
  new RegExp(`${SENTENCE_END.source}\\s*$`, "u").test(sentence.trimEnd());

/** A sentence that introduces the bot: its name near the start, and no result in it. */
function introduces(sentence: string, name: string): boolean {
  const text = normalize(sentence.trim());
  if (text.length === 0 || text.length > INTRO_MAX_CHARS) return false;
  // A number is a result ("3 unread emails"), never only a greeting.
  if (DIGIT.test(text)) return false;
  const at = nameAt(text, name);
  return at >= 0 && at <= NAME_WITHIN_CHARS;
}

const greetingOnly = (sentence: string): boolean => {
  const words = sentence.trim().split(/\s+/u).filter(Boolean);
  return (
    words.length > 0 &&
    words.length <= GREETING_MAX_WORDS &&
    !DIGIT.test(sentence)
  );
};

/**
 * `text` without its opening re-introduction: a first sentence that names the
 * bot, or a short greeting and then such a sentence. `complete`: the message
 * is over, so an unfinished last sentence is whole.
 */
export function withoutReintroduction(
  text: string,
  name: string,
  complete = true
): string {
  const key = normalize(name).trim();
  if (key.length === 0) return text;
  const body = text.trimStart();
  const lineEnd = body.indexOf("\n");
  const line = lineEnd < 0 ? body : body.slice(0, lineEnd);
  const rest = lineEnd < 0 ? "" : body.slice(lineEnd);
  const parts = sentences(line);
  // A sentence still streaming may yet carry a result: only whole ones go.
  const whole = (index: number): boolean =>
    complete ||
    lineEnd >= 0 ||
    index < parts.length - 1 ||
    finished(parts[index] ?? "");
  let drop = 0;
  if (parts[0] != null && whole(0) && introduces(parts[0], key)) drop = 1;
  else if (
    parts[0] != null &&
    parts[1] != null &&
    whole(1) &&
    greetingOnly(parts[0]) &&
    introduces(parts[1], key)
  )
    drop = 2;
  if (drop === 0) return text;
  return (parts.slice(drop).join("") + rest).trimStart();
}

/**
 * The display side, for one turn: a first run's later messages are held until
 * their opening is known, then shown without a repeated introduction.
 */
export class GreetingGate {
  private name: string | null = null;
  private introduced = false;
  private held = "";
  private holding = false;
  private shown = "";

  /** A new turn; `name` is the bot's on a first run, null otherwise. */
  beginTurn(name: string | null): void {
    this.name = name != null && name.trim().length > 0 ? name.trim() : null;
    this.introduced = false;
    this.beginMessage();
  }

  beginMessage(): void {
    this.held = "";
    this.shown = "";
    this.holding = this.name != null && this.introduced;
  }

  /** Streamed text in; the text to show now out. */
  text(delta: string): string {
    if (!this.holding) return this.show(delta);
    this.held += delta;
    if (!this.decidable()) return "";
    return this.release(false);
  }

  /**
   * The message's text is over (a tool call starts, or the message ends):
   * what was held, decided now.
   */
  endText(): string {
    return this.holding ? this.release(true) : "";
  }

  /** The message ended: what was held, and whether it introduced the bot. */
  endMessage(): string {
    const out = this.endText();
    if (this.name != null && namesBot(this.shown, this.name))
      this.introduced = true;
    this.shown = "";
    return out;
  }

  private decidable(): boolean {
    const body = this.held.trimStart();
    if (body.length >= GREETING_HOLD_CHARS || body.includes("\n")) return true;
    const ends = [...body.matchAll(SENTENCE_END)].filter(
      (match) => match.index + match[0].length < body.length
    );
    return ends.length >= 2;
  }

  private release(complete: boolean): string {
    const held = this.held;
    this.held = "";
    this.holding = false;
    return this.show(
      this.name == null
        ? held
        : withoutReintroduction(held, this.name, complete)
    );
  }

  private show(text: string): string {
    // Only the start of a message matters for the next one's check.
    if (this.shown.length < GREETING_HOLD_CHARS * 4) this.shown += text;
    return text;
  }
}

/** The bot's name from its persona file, which opens with "# <name>". */
export function botNameFromPersona(persona: string): string | null {
  const first = persona.trimStart().split("\n", 1)[0] ?? "";
  const match = /^#\s+(.+?)\s*$/u.exec(first);
  return match?.[1] != null && match[1].length > 0 ? match[1] : null;
}
