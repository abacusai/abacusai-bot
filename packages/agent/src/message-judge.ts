/**
 * For the usage counts only: one small model call on each new message of the
 * user's, made when it is counted, against the reply before it. Does it say
 * the last change did not work, and does it ask what this app spends? No
 * answer (no key, a timeout, an error, an answer it cannot read) is null, and
 * null counts nothing: it can miss, never invent. The stuck guard keeps its
 * own one-letter call (stuck-guard.ts); this never feeds it.
 *
 * The complaint rule is the guard's, word for word; a blind eval found this
 * prompt's first letter agreeing with the guard's on 98.7% and 98.8% of two
 * sets of messages, with no new complaint.
 */
import { abacusV1BaseUrl } from "./abacus-endpoint.js";
import { TURN_END_JUDGE_MODEL } from "./promised-work.js";
import { asksAboutSpend } from "./usage-words.js";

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
 * The verdict for a chat running on `provider`. Only a chat that already goes
 * through the Abacus key makes the call: the user's message (its first 600
 * characters) and the end of the reply before it (600) go to the Abacus
 * endpoint the chat itself uses, on the same key and the same plan's credits.
 * Any other provider (the user's own key, another service) sends nothing
 * more: the spend question is read by the word rule, and no complaint counts.
 */
export const judgeFor = (
  provider: string | undefined,
  ask: string,
  reply: string,
  judge: typeof judgeMessage = judgeMessage
): Promise<MessageVerdict | null> =>
  provider === "abacus"
    ? judge(ask, reply)
    : Promise.resolve({ complaint: false, spend: asksAboutSpend(ask) });

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((part) => (part as { text?: unknown }).text)
        .filter((text): text is string => typeof text === "string")
        .join("\n")
    : String(content ?? "");

/** The last assistant message with words, as text: the reply a message answers. */
export const lastAssistantText = (messages: readonly unknown[]): string => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: unknown; content?: unknown };
    if (message.role !== "assistant") continue;
    const text = textOf(message.content).trim();
    if (text.length > 0) return text;
  }
  return "";
};
