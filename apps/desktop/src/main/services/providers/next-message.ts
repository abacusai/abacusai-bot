/**
 * The chat box's suggested next message: after a reply in the user's own
 * chat, one small call on their Abacus key guesses what they will write next.
 * The turn-end judge's pattern (the agent package's promised-work check): a
 * few hundred tokens, a short timeout, and it never throws.
 */
import { abacusRoutellmV1 } from "./abacus-host";

export const NEXT_MESSAGE_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash";

/**
 * The model the guess runs on. A paid plan: NEXT_MESSAGE_MODEL. A free plan,
 * or one not known yet: a model the account's catalog marks free (a Flash
 * one first), never one that spends credits; none, no guess (null).
 */
export const nextMessageModel = (
  plan: "free" | "basic" | "paid" | "unknown",
  freeModels: readonly string[]
): string | null => {
  if (plan === "paid" || plan === "basic") return NEXT_MESSAGE_MODEL;
  return freeModels.find((id) => /flash/i.test(id)) ?? freeModels[0] ?? null;
};
const TIMEOUT_MS = 3_000;
const ASK_CHARS = 400;
const REPLY_CHARS = 1_500;
const MAX_CHARS = 80;

/** The part of the turn the model reads; the guess is checked against the same. */
const seenOf = (turn: { ask: string; reply: string }) => ({
  ask: turn.ask
    .replace(/<<<|>>>/g, "")
    .trim()
    .slice(0, ASK_CHARS),
  reply: turn.reply.replace(/<<<|>>>/g, "").slice(-REPLY_CHARS),
});

const prompt = ({ ask, reply }: { ask: string; reply: string }): string =>
  [
    "A person is chatting with an assistant that does work on their computer. Below are the person's last message and the end of the assistant's reply.",
    'Guess the one short message the person is most likely to send next to get more done: a request to the assistant (do, make, change, add) or a yes that names the offer it takes up ("Yes, add the photo"). Write it as the person, in the language of their message, in at most 60 characters, with no quotes.',
    "The message never gives the assistant a fact the turn does not already hold: a name, a place, a price, a number, a date, or details about the person, their business or their taste. Only the person knows those. If the reply is waiting for such facts, take up an offer that needs none of them, or write NONE. Never write that the person attaches or has sent a file.",
    "Name only things the turn mentions (in any language). Write NONE when the natural next message is only a bare yes, thanks, ok, or no.",
    "",
    `The person wrote: ${ask}`,
    "",
    "The assistant's reply (end):",
    "<<<",
    reply,
    ">>>",
  ].join("\n");

const pieces = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/**
 * The words in a line that state a fact: any number, and any capitalised
 * word past the start of a sentence (a name, a place, a brand). "I" and its
 * contractions are not facts.
 */
const factWords = (line: string): string[] =>
  line.split(/(?<=[.!?:;])\s+/).flatMap((sentence) =>
    sentence
      .trim()
      .split(/\s+/)
      .map((word) =>
        word
          .replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "")
          // A name's possessive or contraction (Mom's, Priya'll) is the name.
          .replace(/['’](?:s|ll|re|ve|d|m)$/iu, "")
      )
      .filter(
        (word, index) =>
          word !== "" &&
          (/\p{N}/u.test(word) ||
            (index > 0 && /^\p{Lu}/u.test(word) && !/^I(?:['’]|$)/.test(word)))
      )
  );

/**
 * The guess speaks for the user, so it may only repeat facts they or the
 * reply already wrote: a number or a name from anywhere else is made up (a
 * shop name never given, a cost the reply asked for). Known limits: a name
 * that starts a sentence, one written in lower case, or in a script without
 * capitals is not checked, and each word of a name is checked on its own.
 */
const onlyKnownFacts = (line: string, turn: { ask: string; reply: string }) => {
  const known = new Set(pieces(`${turn.ask}\n${turn.reply}`));
  return factWords(line).every((word) =>
    pieces(word).every((piece) => known.has(piece))
  );
};

/** One line, or null: NONE, too long, a copy of the ask, a made-up fact, a timeout or any error. */
export async function suggestNextMessage(
  turn: { ask: string; reply: string },
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  /** nextMessageModel's pick. */
  model: string = NEXT_MESSAGE_MODEL,
  /**
   * A call that brought nothing to show, and why: the model said NONE, a
   * check dropped its line, or it failed (an error, a timeout). Each one
   * cost a call: counted beside the guesses shown.
   */
  onNothing: (why: "none" | "filtered" | "failed") => void = () => undefined
): Promise<string | null> {
  if (apiKey.length === 0 || turn.reply.trim().length === 0) return null;
  const seen = seenOf(turn);
  try {
    const response = await fetchImpl(`${abacusRoutellmV1()}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt(seen) }],
        max_tokens: 40,
        temperature: 0.3,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      onNothing("failed");
      return null;
    }
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const answer = body.choices?.[0]?.message?.content;
    if (typeof answer !== "string") {
      onNothing("failed");
      return null;
    }
    // The first line that is not a lead-in ("Here's my guess:").
    const first =
      answer
        .split("\n")
        .map((text) =>
          text
            // Markdown, a list mark or a role label around it is not part of it.
            .replace(/\*\*/g, "")
            .replace(/^\s*(?:[-*>]\s+|\d+[.)]\s+)?/, "")
            .replace(/^(?:the\s+)?(?:person|user)\s*:\s*/i, "")
            .trim()
        )
        .find((text) => text !== "" && !text.endsWith(":")) ?? "";
    // Quotes around the whole line, as a matching pair.
    const quoted = /^(["'“‘«])(.*)(["'”’»])$/u.exec(first);
    const pairs: Record<string, string> = {
      '"': '"',
      "'": "'",
      "“": "”",
      "‘": "’",
      "«": "»",
    };
    const line = (
      quoted != null && pairs[quoted[1]!] === quoted[3] ? quoted[2]! : first
    ).trim();
    const same = (a: string) => a.trim().toLowerCase();
    if (line.length === 0 || /^none\W*$/i.test(line) || /\bNONE\b/.test(line)) {
      onNothing("none");
      return null;
    }
    if (
      line.length > MAX_CHARS ||
      line.startsWith("<") ||
      same(line) === same(turn.ask) ||
      !onlyKnownFacts(line, seen)
    ) {
      onNothing("filtered");
      return null;
    }
    return line;
  } catch {
    onNothing("failed");
    return null;
  }
}
