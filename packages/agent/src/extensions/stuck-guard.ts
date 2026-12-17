/**
 * Stuck guard: what a model needs when a fix keeps not working.
 *
 * Across turns, the user saying the last change did not work (after a turn that
 * changed something) is one more attempt at the same problem:
 * - 2nd attempt: step back before editing (re-read what actually runs, list
 *   what was tried, causes, one check that tells them apart);
 * - 3rd: no edit until a check has run this turn;
 * - 4th: edits are off for the turn and the reply is an honest account.
 * Within a turn, the same error three times or one file changed six times gets
 * a step-back note once each. That note says what happened in the turn: the
 * user said nothing, so it must not claim they did. A command whose non-zero
 * exit is an answer, not a failure (grep with no match, `test` false, diff
 * finding a difference), is not an error. A change that would drop many
 * existing lines the user never asked to remove is refused once; sending it
 * again goes through.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { abacusV1BaseUrl } from "../abacus-endpoint.js";
import { TURN_END_JUDGE_MODEL } from "../promised-work.js";
import { ownWords } from "../user-text.js";

export const STUCK_GUARD_TYPE = "abacusai-bot-stuck-guard";

const EDIT_TOOLS = new Set(["edit", "batch_edit", "write", "ast_edit"]);
const CHECK_TOOLS = new Set([
  "read",
  "batch_file_read",
  "bash",
  "grep",
  "glob",
  "ls",
  "code_map",
]);

const DELETE_LINES_FLOOR = 40;
const DELETE_SHARE_FLOOR = 0.3;
const SAME_ERROR_LIMIT = 3;
const SAME_FILE_EDIT_LIMIT = 6;
const JUDGE_TIMEOUT_MS = 3_000;
const JUDGE_ASK_CHARS = 600;
const JUDGE_REPLY_CHARS = 600;

/** The user asked to remove or rewrite something: a big deletion is the task. */
const ASKED_TO_REMOVE =
  /(remove|delete|drop|strip|rewrite|replace (all|everything)|start over|from scratch|clean ?up|tira|retira|apaga|remov|elimin|borra|quita|\bsil|kaldır|entfern|lösch|supprim|usuń|smaž|odstraň|удал|видал)/iu;

export const STEP_BACK_NOTE = [
  "This message comes from the app, not the user. The user says your last change did not fix it, so do not make the same kind of change again. Before you edit anything:",
  "1. Re-read the files you changed and the code path that actually runs for what the user sees (the entry point, build output, cache, the other copy of the file).",
  "2. In one line each: what you changed so far, and why it did not work.",
  "3. Name 2-3 different causes, including 'my change never reaches what runs'.",
  "4. Run one check that tells them apart (print, log, run the user's command). Then make the smallest change for the cause it points to.",
  "Do not say it is fixed unless you ran it and saw it work. Otherwise say what you changed and what the user should look for.",
].join("\n");

/**
 * The within-turn note: the agent's own tool calls keep failing or it keeps
 * changing one file. The user has said nothing new, so unlike
 * {@link STEP_BACK_NOTE} this one says so instead of putting words in their mouth.
 */
const withinTurnNote = (what: string): string =>
  [
    `This message comes from the app, not the user. ${what} The user has not said anything new: do not apologise to them or mention this message.`,
    "Do not try the same thing again. Before the next attempt:",
    "1. Re-read the error and what produces it (the command, the file, the input, where it runs from).",
    "2. In one line: what you tried so far and what each showed.",
    "3. Name 2-3 different causes.",
    "4. Run one check that tells them apart. Then make the smallest change for the cause it points to.",
  ].join("\n");

export const CHECK_FIRST_NOTE = [
  "Third attempt at the same problem: edits are refused until you have run a check this turn that shows the cause (read what actually runs, run a command, add a log line).",
  STEP_BACK_NOTE,
].join("\n");

export const STOP_NOTE = [
  "This message comes from the app, not the user. Several attempts at this problem have not worked, so edits are off for this reply.",
  "Answer the user in their language, plainly and briefly:",
  "- what you tried, one line per attempt, and what each showed;",
  "- what you now think the cause is, and how sure you are;",
  "- what you still do not know, and one thing they can check or send (a screenshot, a log, the exact steps);",
  "- that you can try a different approach next if they want.",
  "Do not claim anything is fixed. Do not apologise at length.",
].join("\n");

const nonEmptyLines = (text: string): string[] =>
  text.split(/\r?\n/).filter((line) => line.trim().length > 0);

/** Lines of `before` missing from `after`, matched by content so moves do not count. */
export const droppedLines = (before: string, after: string): string[] => {
  const left = new Map<string, number>();
  for (const line of nonEmptyLines(after))
    left.set(line.trim(), (left.get(line.trim()) ?? 0) + 1);
  const dropped: string[] = [];
  for (const line of nonEmptyLines(before)) {
    const count = left.get(line.trim()) ?? 0;
    if (count > 0) left.set(line.trim(), count - 1);
    else dropped.push(line);
  }
  return dropped;
};

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((part) => (part as { text?: unknown }).text)
        .filter((text): text is string => typeof text === "string")
        .join("\n")
    : String(content ?? "");

const EXIT_STATUS = /^Command exited with code (\d+)$/;

/**
 * The failure's last two lines, numbers masked: the same failure with another
 * line number matches. For bash the exit-status line is left out (every failed
 * command has one); when what is left says nothing (empty, a `===` separator)
 * the command itself is the fingerprint, so unrelated commands that both print
 * nothing are not "the same error".
 */
export const errorFingerprint = (content: unknown, command = ""): string => {
  const lines = textOf(content)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const status = EXIT_STATUS.exec(lines.at(-1) ?? "");
  const tail = (status ? lines.slice(0, -1) : lines).slice(-2);
  if (status) {
    if (!tail.some((line) => /[\p{L}\p{N}]/u.test(line)))
      tail.splice(0, tail.length, command.trim());
    tail.push(`exit ${status[1]}`);
  }
  return tail.join(" | ").replace(/\d+/g, "#").slice(0, 200);
};

/** Shell words that only wrap the command that decides the exit status. */
const WRAPPERS = new Set([
  "sudo",
  "command",
  "builtin",
  "exec",
  "time",
  "nice",
]);

/**
 * Commands whose exit 1 is an answer, not a failure: grep/rg found no match,
 * `test` was false, diff/cmp found a difference, `which` found nothing.
 */
const ANSWER_ON_EXIT_1 = new Set([
  "grep",
  "egrep",
  "fgrep",
  "zgrep",
  "rg",
  "ag",
  "ack",
  "findstr",
  "pgrep",
  "test",
  "[",
  "[[",
  "diff",
  "cmp",
  "which",
]);

/** Fail only with an error line {@link REAL_FAILURE} sees (`cd` to a missing folder). */
const SAYS_WHY = new Set([
  "cd",
  "pushd",
  "echo",
  "printf",
  "true",
  "export",
  "ls",
  "cat",
  "head",
  "tail",
  "wc",
]);

/** A line another command in the chain printed when it really failed. */
const REAL_FAILURE =
  /no such file or directory|command not found|permission denied|not a directory|is a directory|cannot access|syntax error|traceback|exception|\berror:/i;

interface ShellPart {
  /** The last pipeline stage's words, quotes removed. */
  words: string[];
  /** What follows the part: `&&`, `||`, `;` or "" at the end. */
  next: string;
}

/**
 * A shell line split into its `&&`/`||`/`;` parts, keeping only each part's
 * last pipeline stage (its exit status is the part's). Quotes are honoured so
 * `grep -E "a|b"` stays one command; anything fancier only makes a part's
 * first word unknown, which counts as a real failure.
 */
const shellParts = (command: string): ShellPart[] => {
  const parts: ShellPart[] = [];
  let words: string[] = [];
  let word = "";
  let quote: string | null = null;
  const endWord = () => {
    if (word.length > 0) words.push(word);
    word = "";
  };
  const endPart = (next: string) => {
    endWord();
    if (words.length > 0) parts.push({ words, next });
    words = [];
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i] ?? "";
    const pair = command.slice(i, i + 2);
    if (quote != null) {
      if (ch === quote) quote = null;
      else word += ch;
    } else if (ch === "'" || ch === '"') quote = ch;
    else if (ch === "\\") word += command[++i] ?? "";
    else if (pair === "&&" || pair === "||") {
      endPart(pair);
      i++;
    } else if (
      ch === ";" ||
      ch === "\n" ||
      (ch === "&" &&
        !/[<>]/.test(command[i - 1] ?? "") &&
        command[i + 1] !== ">")
    )
      endPart(";");
    else if (ch === "|") {
      endWord();
      words = [];
    } else if (/[\s()]/.test(ch)) endWord();
    else word += ch;
  }
  endPart("");
  return parts;
};

const commandName = (words: string[]): { name: string; rest: string[] } => {
  const rest = [...words];
  const wraps = (word: string | undefined): boolean =>
    word != null &&
    (WRAPPERS.has(word) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  while (wraps(rest[0])) rest.shift();
  const name = (rest.shift() ?? "")
    .split(/[\\/]/)
    .at(-1)!
    .replace(/\.exe$/i, "");
  return { name, rest };
};

/**
 * What exit 1 from these words means. "answer": "no"; "diff": "they differ",
 * with the difference printed; "says_why": it failed and printed why; null: a
 * real failure.
 */
const exitOneMeans = (
  words: string[]
): "answer" | "diff" | "says_why" | null => {
  const { name, rest } = commandName(words);
  if (name === "diff" || name === "cmp") return "diff";
  if (name === "git" && rest[0] === "grep") return "answer";
  if (
    name === "git" &&
    rest[0] === "diff" &&
    rest.some((word) => ["--quiet", "--exit-code", "--no-index"].includes(word))
  )
    return "diff";
  if (ANSWER_ON_EXIT_1.has(name)) return "answer";
  if (SAYS_WHY.has(name)) return "says_why";
  return null;
};

/**
 * True when a failed bash call is a command answering "no" (exit 1 from grep,
 * rg, test, diff and the like) rather than something going wrong. Every part
 * that could have set the status (the last, and any before an `&&`) must be
 * such a command or one that prints why it failed; exit 1 with an error line
 * in the output, or any other exit code, still counts.
 */
export const expectedExit = (command: string, content: unknown): boolean => {
  const lines = textOf(content)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (EXIT_STATUS.exec(lines.at(-1) ?? "")?.[1] !== "1") return false;
  const parts = shellParts(command);
  if (parts.length === 0) return false;
  const kinds = parts
    .filter((part, i) => i === parts.length - 1 || part.next === "&&")
    .map((part) => exitOneMeans(part.words));
  if (kinds.some((kind) => kind == null)) return false;
  if (!kinds.some((kind) => kind === "answer" || kind === "diff")) return false;
  // diff's output is the difference, which may well quote an error line.
  if (kinds.every((kind) => kind === "diff")) return true;
  return !lines.slice(0, -1).some((line) => REAL_FAILURE.test(line));
};

export type StuckStage = "none" | "step_back" | "check_first" | "stop";

export const stageFor = (attempts: number): StuckStage =>
  attempts >= 4
    ? "stop"
    : attempts === 3
      ? "check_first"
      : attempts === 2
        ? "step_back"
        : "none";

const noteFor = (stage: StuckStage): string | null =>
  stage === "stop"
    ? STOP_NOTE
    : stage === "check_first"
      ? CHECK_FIRST_NOTE
      : stage === "step_back"
        ? STEP_BACK_NOTE
        : null;

const judgePrompt = (ask: string, reply: string): string =>
  [
    "An assistant just changed files or ran commands for the user. Its last message ended:",
    "<<<",
    reply.replace(/<<<|>>>/g, "").slice(-JUDGE_REPLY_CHARS),
    ">>>",
    "The user then wrote:",
    "<<<",
    ask.replace(/<<<|>>>/g, "").slice(0, JUDGE_ASK_CHARS),
    ">>>",
    "Answer A if the user says it did not work, nothing changed, it got worse, or something broke or disappeared. Answer B for anything else (a new request, a question, more changes, thanks, continue). One letter only.",
  ].join("\n");

/**
 * One-letter call: does this message say the last change did not work? Null
 * when there is no answer (no key, an error, a timeout, neither letter); the
 * guard reads that as "no", the retry offer as not judged.
 */
export async function judgeComplaint(
  ask: string,
  reply: string,
  apiKey: string = (process.env.ABACUS_API_KEY ?? "").trim(),
  fetchImpl: typeof fetch = fetch
): Promise<boolean | null> {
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
        max_tokens: 3,
        temperature: 0,
      }),
      signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: unknown } }>;
    };
    const answer = body.choices?.[0]?.message?.content;
    if (typeof answer !== "string") return null;
    if (/^\W*A\W*$/i.test(answer)) return true;
    if (/^\W*B\W*$/i.test(answer)) return false;
    return null;
  } catch {
    return null;
  }
}

const lastAssistantText = (messages: unknown[]): string => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: unknown; content?: unknown };
    if (message.role !== "assistant") continue;
    const text = textOf(message.content).trim();
    if (text.length > 0) return text;
  }
  return "";
};

/**
 * `onVerdict` hears the judge's answer on a turn's opening message (true: it
 * says the last change did not work), before the run settles. The retry offer
 * reads it off the turn's outcome. Not called when nothing was judged.
 */
export function createStuckGuard(
  judge: typeof judgeComplaint = judgeComplaint,
  onVerdict: (complained: boolean) => void = () => {}
) {
  return function stuckGuard(pi: ExtensionAPI) {
    // Across turns.
    let attempts = 0;
    let lastRanWork = false;
    let lastReply = "";
    // This run.
    let stage: StuckStage = "none";
    let pending: Promise<void> | null = null;
    let running = false;
    let ask = "";
    let ranWork = false;
    let checked = false;
    const errors = new Map<string, number>();
    const editsByFile = new Map<string, number>();
    const noted = new Set<string>();
    const created = new Set<string>();
    const confirmedDeletes = new Set<string>();

    const enter = (next: number): StuckStage => {
      attempts = next;
      stage = stageFor(attempts);
      return stage;
    };

    pi.on("before_agent_start", async (event) => {
      ask = ownWords(event.prompt ?? "");
      running = true;
      ranWork = false;
      checked = false;
      stage = "none";
      errors.clear();
      editsByFile.clear();
      noted.clear();

      if (ask.length === 0) return;
      if (!lastRanWork) {
        attempts = 0;
        return;
      }

      const judged = judge(ask, lastReply).then((complaint) => {
        if (complaint != null) onVerdict(complaint);
        enter(complaint === true ? Math.max(attempts, 1) + 1 : 1);
      });
      // Early in an episode the note can land a moment later as a steer; from
      // the 2nd attempt on, the edit gates need the stage before the first call.
      if (attempts < 2) {
        pending = judged.then(() => {
          const note = noteFor(stage);
          // A reply that already ended needs no note; a late one would land in the next turn.
          if (note != null && running)
            pi.sendMessage(
              {
                customType: STUCK_GUARD_TYPE,
                content: note,
                display: false,
                details: { stage, attempts },
              },
              { deliverAs: "steer" }
            );
        });
        return;
      }
      await judged;
      const note = noteFor(stage);
      if (note == null) return;
      return {
        message: {
          customType: STUCK_GUARD_TYPE,
          content: note,
          display: false,
          details: { stage, attempts },
        },
      };
    });

    pi.on("tool_call", async (event, ctx) => {
      const name = event.toolName;
      if (!EDIT_TOOLS.has(name)) {
        if (CHECK_TOOLS.has(name)) checked = true;
        return;
      }
      if (pending != null) {
        await pending;
        pending = null;
      }
      if (stage === "stop")
        return {
          block: true,
          reason:
            "Edits are off for this reply: several attempts at this have not worked. Give the user the honest account asked for above.",
        };
      if (stage === "check_first" && !checked)
        return {
          block: true,
          reason:
            "Run a check that shows the cause first (read what actually runs, run the command, add a log line). Then edit.",
        };

      const input = event.input as Record<string, unknown>;
      const file = String(input.path ?? "");
      if (file === "") return;
      const full = path.resolve(ctx.cwd, file);
      let before: string;
      try {
        before = fs.readFileSync(full, "utf8");
      } catch {
        if (name === "write") created.add(full);
        return;
      }
      if (created.has(full) || ASKED_TO_REMOVE.test(ask)) return;
      let dropped: string[] = [];
      if (name === "write")
        dropped = droppedLines(before, String(input.content ?? ""));
      else if (name === "edit")
        dropped = droppedLines(
          String(input.oldText ?? ""),
          String(input.newText ?? "")
        );
      else if (name === "batch_edit" && Array.isArray(input.edits))
        dropped = (input.edits as Record<string, unknown>[]).flatMap((one) =>
          droppedLines(String(one.oldText ?? ""), String(one.newText ?? ""))
        );
      const total = nonEmptyLines(before).length;
      if (
        dropped.length < DELETE_LINES_FLOOR ||
        dropped.length / Math.max(total, 1) < DELETE_SHARE_FLOOR
      )
        return;
      const key = `${name}:${full}:${JSON.stringify(input)}`;
      if (confirmedDeletes.has(key)) return;
      confirmedDeletes.add(key);
      const sample = dropped
        .slice(0, 6)
        .map((line) => `  ${line.trim().slice(0, 80)}`)
        .join("\n");
      return {
        block: true,
        reason:
          `This ${name} would remove ${dropped.length} of the ${total} lines in ${file}, and the user did not ask to remove anything. Among them:\n${sample}\n` +
          "Make only the change asked for and keep the rest. If removing them really is what the user wants, send the same call again.",
      };
    });

    pi.on("tool_result", async (event) => {
      const name = event.toolName;
      if ((EDIT_TOOLS.has(name) && !event.isError) || name === "bash")
        ranWork = true;
      let extra: string | null = null;
      const command =
        name === "bash"
          ? String((event.input as Record<string, unknown>)?.command ?? "")
          : "";
      if (
        event.isError &&
        !EDIT_TOOLS.has(name) &&
        !(name === "bash" && expectedExit(command, event.content))
      ) {
        const print = `${name}:${errorFingerprint(event.content, command)}`;
        const count = (errors.get(print) ?? 0) + 1;
        errors.set(print, count);
        if (count >= SAME_ERROR_LIMIT && !noted.has(print)) {
          noted.add(print);
          extra = withinTurnNote(
            name === "bash"
              ? `${count} commands you ran this turn failed with the same error.`
              : `${count} of your ${name} calls this turn failed with the same error.`
          );
        }
      }
      if (EDIT_TOOLS.has(name) && !event.isError) {
        const file = String(
          (event.input as Record<string, unknown>).path ?? ""
        );
        const count = (editsByFile.get(file) ?? 0) + 1;
        editsByFile.set(file, count);
        if (count >= SAME_FILE_EDIT_LIMIT && !noted.has(`file:${file}`)) {
          noted.add(`file:${file}`);
          extra = withinTurnNote(
            `You have changed ${file} ${count} times this turn.`
          );
        }
      }
      if (extra == null) return;
      return {
        // Its own paragraph: glued to "Command exited with code 1" it reads as output.
        content: [
          ...event.content,
          { type: "text" as const, text: `\n\n${extra}` },
        ],
      };
    });

    pi.on("agent_end", async (event) => {
      running = false;
      const reply = lastAssistantText(event.messages as unknown[]);
      if (reply.length > 0) lastReply = reply;
    });

    pi.on("agent_settled", async () => {
      if (pending != null) {
        await pending;
        pending = null;
      }
      // Set once work has run: later turns that only talk (the stop's account, a
      // question) leave it, so the next "still broken" is still judged.
      if (ranWork) lastRanWork = true;
      if (stage === "stop") attempts = 1;
    });
  };
}
