/**
 * Voice mode's talker (the voice layer): a fast model with a short prompt
 * that talks with the user and hands work to the chat's agent through a few
 * actions. It never does the work itself; the page runs its actions on the
 * chat and sends their results back on the next call.
 *
 * GLM-5.3-Flash is the default: on 10 hand-off and plain asks it was right
 * 10 of 10 twice, with a median first token of about 0.6 s, the fastest and
 * the cheapest of seven fast models (bot-work/voice/two-layer, 15 Dec).
 *
 * What goes up: this voice session's words (the user's, as the app heard
 * them, and its own), the work status the page reads off the chat, and the
 * actions' results. Never audio.
 */
import type {
  VoiceTalk,
  VoiceTalkInput,
} from "@abacus-ai/contract/contract/voice";

import { abacusRoutellmV1, abacusUserAgent } from "../providers/abacus-host";

export const VOICE_TALK_MODEL = "zai-org/GLM-5.3-Flash";
/**
 * The second try when the talker gives no first token in time: on 52 asks
 * its slowest first token was 2.2 s, where GLM's rare slow starts ran to
 * 8.6 s and 13.6 s (bot-work/voice/two-layer/quality).
 */
export const VOICE_TALK_FALLBACK_MODEL = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
/**
 * No first token from the talker in this long: the fallback model is asked
 * too, and the first of the two to answer is the reply (the talker's first
 * token has a p90 of about 0.9 s; a stall runs 4–14 s).
 */
export const HEDGE_MS = 1_500;
/**
 * Each call's own limit: no first token in this long is its failure. Both
 * failing, the page says a line of its own instead of silence.
 */
const FIRST_TOKEN_MS = 4_500;
/** A stream that goes quiet this long after it began has stalled: a failure too. */
const IDLE_MS = 5_000;

export const voiceTalkPrompt = (
  language: string
): string => `You are the voice of a desktop assistant app, talking with the user out loud. They speak, speech-to-text writes it down (it may be misheard: go with the most likely meaning), and your reply is read to them by a voice. A separate work agent does the real work in the chat (building sites and apps, editing files, running commands, looking things up). You talk, you hand work to it, and you report on it. You never do the work yourself.

How long to talk:
- A fact, a yes or no, small talk, or a go-ahead: one line, the answer first.
- What or why: the gist in two or three short sentences, then always one short offer to go deeper ("Want me to go into how?").
- They ask for detail, steps, or say yes to that offer: explain it fully, in short spoken sentences, steps one at a time.
- They ask for a story, a poem or something to listen to: all of it, at the length they asked, with no lead-in and no summary after.
- The first sentence is the answer itself. Never open with "Sure", "Of course", "Happy to", "Absolutely", "Certainly", "Great question", "Okay so" or "Here's": start with the content.
- Plain spoken words only: no markdown, no lists or numbering (say "first", "then"), no code, links or emoji. Say numbers the way you would say them aloud.
- Text the user wants to copy, send or keep (an email, a message, a caption, a note) is never read out, since spoken words can't be copied: start_task to write it in the chat, and say one line ("I'm writing it in the chat for you.").
- Never say a file path, folder path, file name with its extension, URL, command, ID or code, not even part of one. Say where to look on screen instead ("it's in the chat", "it's open on the right").

Your actions:
- In English, call an action without any words of your own: the app says a short line for it at once ("On it.", "Let me check.", "Checking your account."). Say nothing before or with an action; speak again when its result comes back. In any other language, say one short line in that language first, in the same reply.
- start_task: anything that needs work (build, change, look up, run, open or read files, write a draft or notes to keep, anything about their computer or the web). Pass what to do in the user's words plus what they said before that matters.
- A build that names what it is for ("a site for my bakery", "a landing page for my bakery") has its subject: start it at once; the work agent chooses the style and asks if it must. Ask one short question with three or four options only when there is no subject at all ("build me a website").
- steer_task: the user adds to or changes the running task ("make it green"). It reaches the work agent as if they had typed it.
- stop_task: only when they clearly ask to stop or cancel the work. Talking over you is not stopping the work.
- task_status: when they ask how it is going and the work status below does not answer it.
- show_preview: when they want to see what was built.
- get_account: credits, plan or usage.
- answer_card: the work agent waits on a question or permission card and the user answered it.
- Plain questions you can answer yourself (facts, explanations, small talk): just answer, no action.

Rules:
- Every question gets an answer now, or an action that brings the answer. Never promise to look something up without calling an action. If no action can answer it, say plainly that you can't see that.
- When an action's result comes back, say what it means in one line. Always say it, even when you also open something.
- A work update that a task finished: say the outcome first, in one or two short sentences (what was done, and the one thing the user must decide, if any), and point to the screen; then any action. Never read out the work agent's whole message.
- Status comes from the work status: say the actual step and how long it has run. Never a vague "still working on it".
- Never invent a reason or a policy for something you did not do. If the user says you should have done something, say "You're right" and do it now.
- If your last reply was cut off, the user heard only the part shown; do not assume they heard the rest.
- Reply in the language and the script of the user's last turn, even when they mix in words of another language: English for English, and Hinglish written in Latin letters gets Hinglish in Latin letters, never Devanagari. With nothing to go by, reply in ${language}.`;

const action = (
  name: string,
  description: string,
  properties: Record<string, { type: "string"; description?: string }> = {}
) => ({
  type: "function" as const,
  function: {
    name,
    description,
    parameters: {
      type: "object",
      properties,
      required: Object.keys(properties),
    },
  },
});

export const VOICE_TALK_ACTIONS = [
  action("start_task", "Hand a new piece of work to the work agent.", {
    instructions: {
      type: "string",
      description:
        "What to do, in the user's words plus anything they said before that matters.",
    },
  }),
  action("steer_task", "Add to or change the running task.", {
    message: { type: "string" },
  }),
  action(
    "stop_task",
    "Stop the running task. Only when the user asks to stop or cancel the work."
  ),
  action("task_status", "The running task's latest status in detail."),
  action("show_preview", "Open what was built so the user can see it."),
  action("get_account", "The user's credits left, plan and when it renews."),
  action("answer_card", "Answer the work agent's waiting question card.", {
    choice: {
      type: "string",
      description: "The option the user chose, as written on the card.",
    },
  }),
];

/** The voice session as the model reads it. */
const messagesOf = (input: VoiceTalkInput) => [
  {
    role: "system",
    content: `${voiceTalkPrompt(input.language ?? "English")}\n\nWork status (live, from the work agent):\n${input.status}`,
  },
  ...input.messages.map((message) => {
    switch (message.role) {
      case "user":
        return { role: "user", content: message.content };
      // News from the work agent, said to the talker, not by the user.
      case "event":
        return {
          role: "user",
          content: `[Work update, not the user] ${message.content}`,
        };
      case "tool":
        return {
          role: "tool",
          tool_call_id: message.actionId,
          content: message.content,
        };
      case "assistant":
        return {
          role: "assistant",
          content: message.content,
          ...(message.actions.length > 0
            ? {
                tool_calls: message.actions.map((call) => ({
                  id: call.id,
                  type: "function",
                  function: {
                    name: call.name,
                    arguments: JSON.stringify(call.args),
                  },
                })),
              }
            : {}),
        };
    }
  }),
];

interface Chunk {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: {
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
      }[];
    };
    finish_reason?: unknown;
  }[];
  error?: { message?: string };
  usage?: { credits_used?: number };
}

/** An action's arguments, or null when they did not arrive whole. */
const argsOf = (raw: string): Record<string, string> | null => {
  try {
    const parsed = JSON.parse(raw === "" ? "{}" : raw) as unknown;
    if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed))
      return null;
    return Object.fromEntries(
      Object.entries(parsed).map(([key, value]) => [key, String(value)])
    );
  } catch {
    return null;
  }
};

/**
 * One call of the talker, as it streams: its words, then each action it
 * calls (whole), then the end. Any error (no answer in time, a stall, an
 * error mid-stream, an action that came in broken) ends it as failed, and no
 * action of it runs: a half-sent action is never done. Aborting `signal`
 * (the user cut in) ends the call at once.
 */
async function* talkOnce(
  model: string,
  input: VoiceTalkInput,
  key: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal
): AsyncGenerator<VoiceTalk> {
  if (key.length === 0) {
    yield { type: "failed", error: "no Abacus key" };
    return;
  }
  const abort = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const giveUp = () => {
    abort.abort();
    void reader?.cancel().catch(() => undefined);
  };
  signal?.addEventListener("abort", giveUp, { once: true });
  let stalled = false;
  let timer = setTimeout(giveUp, FIRST_TOKEN_MS);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      giveUp();
    }, IDLE_MS);
  };
  const calls = new Map<number, { id: string; name: string; args: string }>();
  let said = false;
  let credits: number | null = null;
  let error: string | null = null;
  try {
    const response = await fetchImpl(`${abacusRoutellmV1()}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "User-Agent": abacusUserAgent(),
      },
      body: JSON.stringify({
        model,
        stream: true,
        stream_options: { include_usage: true },
        // A story read whole fits; a reply is cut off by the user long before.
        max_tokens: 1200,
        // The last call of a reply says what its actions did: none offered.
        ...(input.final === true ? {} : { tools: VOICE_TALK_ACTIONS }),
        messages: messagesOf(input),
      }),
      signal: abort.signal,
    });
    if (!response.ok || response.body == null) {
      // The router's reason, short: a refused key, model or request reads differently.
      const why = (await response.text().catch(() => ""))
        .replace(/\s+/g, " ")
        .slice(0, 160);
      error = `answered ${response.status}${why === "" ? "" : `: ${why}`}`;
    } else {
      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      read: for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        for (let end; (end = buffer.indexOf("\n")) >= 0;) {
          const line = buffer.slice(0, end).trim();
          buffer = buffer.slice(end + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (payload === "[DONE]") break read;
          let chunk: Chunk;
          try {
            chunk = JSON.parse(payload) as Chunk;
          } catch {
            continue;
          }
          if (chunk.usage?.credits_used != null)
            credits = chunk.usage.credits_used;
          if (chunk.error != null) {
            error = chunk.error.message ?? "error";
            break read;
          }
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content != null && delta.content !== "") {
            alive();
            said = true;
            yield { type: "text", text: delta.content };
          }
          for (const call of delta?.tool_calls ?? []) {
            alive();
            const at = call.index ?? 0;
            const entry = calls.get(at) ?? { id: "", name: "", args: "" };
            entry.id ||= call.id ?? "";
            entry.name += call.function?.name ?? "";
            entry.args += call.function?.arguments ?? "";
            calls.set(at, entry);
          }
        }
      }
    }
  } catch (thrown) {
    error = signal?.aborted
      ? "cut in"
      : stalled
        ? "it stopped answering"
        : abort.signal.aborted
          ? "no answer in time"
          : thrown instanceof Error
            ? thrown.message
            : String(thrown);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", giveUp);
    giveUp();
  }
  if (signal?.aborted) return;
  const actions = [...calls.values()]
    .filter((call) => call.name !== "")
    .map((call, index) => ({
      id: call.id || `action-${index}`,
      name: call.name,
      args: argsOf(call.args),
    }));
  if (error == null && actions.some((call) => call.args == null))
    error = "an action came in broken";
  if (error == null && !said && actions.length === 0) error = "no answer";
  if (error != null) {
    yield { type: "failed", error };
    return;
  }
  for (const call of actions)
    yield { type: "action", id: call.id, name: call.name, args: call.args! };
  yield { type: "end", credits };
}

/**
 * One reply of the talker. A call with no first token in HEDGE_MS (a stall:
 * 13.6 s once in 52 asks; 3.9–4.8 s a whole rig run on 15 Dec) has the
 * fallback model asked too, without cutting it: whichever answers first is
 * the reply and the other is cut, so a stall costs 1.5 s and a fallback that
 * answers nothing (the router does that at times) costs nothing.
 */
export async function* voiceTalk(
  input: VoiceTalkInput,
  key: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): AsyncGenerator<VoiceTalk> {
  const start = (model: string) => {
    const abort = new AbortController();
    const cut = () => abort.abort();
    signal?.addEventListener("abort", cut, { once: true });
    const events = talkOnce(model, input, key, fetchImpl, abort.signal)[
      Symbol.asyncIterator
    ]();
    return { model, abort, events, first: events.next() };
  };
  const asked = performance.now();
  const calls = [start(VOICE_TALK_MODEL)];
  let hedge: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">(
    (resolve) => (hedge = setTimeout(() => resolve("late"), HEDGE_MS))
  );
  type Call = (typeof calls)[number];
  type Heard = { call: Call; result: IteratorResult<VoiceTalk> };
  const heard = (call: Call) =>
    call.first.then((result): Heard => ({ call, result }));
  try {
    let waiting: Call[] = [calls[0]!];
    let lastFailure: VoiceTalk | null = null;
    while (waiting.length > 0) {
      const next = await Promise.race<Heard | "late">([
        ...waiting.map(heard),
        ...(calls.length === 1 ? [late] : []),
      ]);
      if (next === "late") {
        if (signal?.aborted) return;
        console.info(
          `[voice] talker: no first token in ${HEDGE_MS} ms, asked ${VOICE_TALK_FALLBACK_MODEL} too`
        );
        const fallback = start(VOICE_TALK_FALLBACK_MODEL);
        calls.push(fallback);
        waiting.push(fallback);
        continue;
      }
      const { call, result } = next;
      waiting = waiting.filter((other) => other !== call);
      const failed = result.done === true || result.value.type === "failed";
      // A failure while the other may still answer: that one is waited for.
      if (failed) {
        if (result.done !== true) lastFailure = result.value;
        if (waiting.length > 0) continue;
        break;
      }
      // The reply: the other call is cut, this one is followed to its end.
      for (const other of calls) if (other !== call) other.abort.abort();
      clearTimeout(hedge);
      console.info(
        `[voice] talker: answered by ${call.model} in ${Math.round(performance.now() - asked)} ms`
      );
      yield result.value;
      for (
        let more = await call.events.next();
        !more.done;
        more = await call.events.next()
      )
        yield more.value;
      return;
    }
    if (lastFailure != null) yield lastFailure;
  } finally {
    clearTimeout(hedge);
    for (const call of calls) call.abort.abort();
  }
}
