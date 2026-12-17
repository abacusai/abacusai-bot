/**
 * Knowledge injection, kept small and conditional: a tool usage card
 * appended to a tool's second consecutive failure, so it costs nothing when
 * things work. Ported from codingagent-lite (abacusai/codingagent-lite), MIT.
 *
 * There is no workspace brief at the start of a session any more: an English
 * note after the user's message ("Docs to read before editing: README.md")
 * made the free model open in English for users writing another language,
 * narrating the brief ("I'll start by looking at the project structure and
 * the README."), and the model lists a folder itself in one call.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const TOOL_CARDS: Record<string, string> = {
  edit:
    "edit usage: pass path, oldText and newText. oldText is copied VERBATIM from the file (exact " +
    "whitespace). Read the file first, keep oldText minimal but unique. To change EVERY occurrence, set " +
    "replaceAll: true rather than repeating the edit. For several changes to the SAME file, use " +
    "batch_edit once instead of calling edit repeatedly. If it keeps failing, re-read the file: its " +
    "content is not what you remember.",
  batch_edit:
    "batch_edit usage: pass path and edits[], each with oldText/newText. Every oldText is matched " +
    "against the ORIGINAL file, not against earlier edits, so the edits must not overlap: merge " +
    "nearby changes into one entry. Use it whenever one file needs more than one change.",
  batch_file_read:
    "batch_file_read usage: pass paths[] to read several files in one turn instead of one read per " +
    "file. The batch shares one output budget, so ask for the files you actually need. Use read for " +
    "one file, a region of a file (offset/limit), or an image.",
  write:
    "write replaces a whole file. Prefer edit for a change to part of one (read it first), or ast_edit " +
    "for the same structural change in many places. Replacing an existing file keeps a copy of what was " +
    "there under .abacusai-bot/backups/, and the result tells you the path to restore from.",
  ast_edit:
    "ast_edit usage: pattern must be VALID CODE in the target language, not a regex. $VAR matches one " +
    "syntax node, $$$VAR matches a list. Example: pattern `foo($$$ARGS)`, rewrite `bar($$$ARGS)`. " +
    "If nothing matches, simplify the pattern to the smallest expression that identifies the code.",
  code_map:
    "code_map usage: point it at a DIRECTORY to see what a subsystem defines, or pass query with the " +
    'words you know ("session close"). Several words all have to match, and they are literal text, ' +
    "not a regex. It indexes definitions only, in .ts .tsx .js .jsx .py .css; for a usage, a string, or " +
    "any other language, use grep.",
  run_tests:
    'run_tests usage: call with no arguments to run the whole suite, or filter: "substring" for a ' +
    "subset. Do not pass shell flags: it builds the command itself.",
  bash:
    "bash usage: non-interactive commands only; big outputs get trimmed, so pipe exploration through " +
    "grep/head/tail. For file changes use edit/batch_edit/write/ast_edit, not shell redirects. Sending " +
    "a command's output to a file (`cmd > run.log`) is fine; replacing an existing file that way keeps " +
    "a copy under .abacusai-bot/backups/, as write does, and so does tee, cp or mv onto an existing file.",
};

export default function (pi: ExtensionAPI) {
  const consecutiveErrors = new Map<string, number>();

  pi.on("tool_result", async (event) => {
    if (!event.isError) {
      consecutiveErrors.set(event.toolName, 0);
      return;
    }
    const count = (consecutiveErrors.get(event.toolName) ?? 0) + 1;
    consecutiveErrors.set(event.toolName, count);
    const card = TOOL_CARDS[event.toolName];
    if (count === 2 && card) {
      return {
        content: [
          ...event.content,
          { type: "text" as const, text: `Hint: ${card}` },
        ],
      };
    }
  });
}
