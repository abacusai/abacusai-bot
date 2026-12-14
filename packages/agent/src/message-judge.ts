/**
 * One small model call on each new message of the user's: does it say the
 * last change did not work (the stuck guard's complaint), and does it ask what
 * this app spends (usage counts)? One call serves both: the usage count starts
 * it when the message is sent, and the stuck guard takes its answer for the
 * same message. No answer (no key, a timeout, an error, an answer it cannot
 * read) is null, and null counts nothing: it can miss, never invent.
 *
 * The complaint rule is the guard's own; a blind eval on two sets of real-style
 * messages found the two-answer prompt's first letter agreeing with the old
 * one-letter prompt on 98.7% and 98.8% of them, with no new complaint.
 */
import { abacusV1BaseUrl } from "./abacus-endpoint.js";
import { TURN_END_JUDGE_MODEL } from "./promised-work.js";

const TIMEOUT_MS = 3_000;
const ASK_CHARS = 600;
const REPLY_CHARS = 600;

export interface MessageVerdict {
  /** It says the last change did not work, nothing changed, or something broke. */
  complaint: boolean;
  /** It asks about what this app or its models cost them. */
  spend: boolean;
}

const fence = (text: string): string => text.replace(/<<<|>>>/g, "");

const judgePrompt = (ask: string, reply: string): string => {
  const complaintRule =
    "Answer A if the user says it did not work, nothing changed, it got worse, or something broke or disappeared. Answer B for anything else (a new request, a question, more changes, thanks, continue).";
  return [
    "An assistant just changed files or ran commands for the user. Its last message ended:",
    "<<<",
    fence(reply).slice(-REPLY_CHARS),
    ">>>",
    "The user then wrote:",
    "<<<",
    fence(ask).slice(0, ASK_CHARS),
    ">>>",
    "Answer with two letters.",
    `First letter: ${complaintRule}`,
    "Second letter: Y if the user asks or complains about what this assistant, its app or its AI models cost them: credits used, left or run out, why it spends so much, the price of a message or a model, or which model is cheaper. N for anything else, including a request to build something about prices, payments or credits for their own site, shop or users.",
    'Reply with the two letters only, like "B N".',
  ].join("\n");
};

/** Exactly the two letters asked for, else null. */
export const parseVerdict = (answer: string): MessageVerdict | null => {
  const letters = /^\W*([AB])[\s,;:/-]*([YN])\W*$/i.exec(answer);
  return letters == null
    ? null
    : {
        complaint: letters[1]!.toUpperCase() === "A",
        spend: letters[2]!.toUpperCase() === "Y",
      };
};

/** The verdict on `ask`, after a reply ending `reply`. Never throws. */
export async function judgeMessage(
  ask: string,
  reply: string,
  apiKey: string = (process.env.ABACUS_API_KEY ?? "").trim(),
  fetchImpl: typeof fetch = fetch
): Promise<MessageVerdict | null> {
  if (apiKey.length === 0 || ask.trim().length === 0) return null;
  try {
    const response = await fetchImpl(`${abacusV1BaseUrl()}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: TURN_END_JUDGE_MODEL,
        messages: [{ role: "user", content: judgePrompt(ask, reply) }],
        max_tokens: 6,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const answer = body.choices?.[0]?.message?.content;
    return typeof answer === "string" ? parseVerdict(answer) : null;
  } catch {
    return null;
  }
}

/**
 * A chat's one call per message. The usage count `start`s it on a new
 * message; the stuck guard `take`s it at the run's start when its words are
 * that message's, else (a resend, a steer, an app turn) asks on its own.
 */
export class SharedJudge {
  private pending: {
    ask: string;
    verdict: Promise<MessageVerdict | null>;
  } | null = null;

  constructor(private readonly judge: typeof judgeMessage = judgeMessage) {}

  start(ask: string, reply: string): Promise<MessageVerdict | null> {
    const verdict = this.judge(ask, reply);
    this.pending = { ask: ask.trim(), verdict };
    return verdict;
  }

  take(ask: string, reply: string): Promise<MessageVerdict | null> {
    const pending = this.pending;
    this.pending = null;
    const words = ask.trim();
    return pending != null &&
      pending.ask !== "" &&
      (words === pending.ask || words.includes(pending.ask))
      ? pending.verdict
      : this.judge(ask, reply);
  }
}
