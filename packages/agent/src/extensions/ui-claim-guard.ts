/**
 * UI claim guard: a page the turn changed is not "on screen" until something
 * looked at it.
 *
 * The bot edited a page, checked it with node, curl or a syntax parse (or
 * present_deliverable's load check, which only sees that the page loads
 * without throwing) and told the user the button was there and worked; the
 * user found it missing or dead (KB-014, dozens of chats on 1.1.25). Nothing
 * stopped the claim: the one tool that looks at a page, browser_task, is a
 * separate run the model skips, and the reply rule "never claim more than
 * your tools did" did not reach this case.
 *
 * This costs no extra call. It tracks the page files the run changed since
 * the last time something looked at the page (browser_task, a screenshot,
 * vision), and while any are unlooked:
 * - the first such edit gets one line reminding how to word the reply;
 * - handing a page over (present_deliverable) gets a note saying what its
 *   check did not cover, and the two honest ways to close: look once, or say
 *   what changed in the code and ask the user to check it.
 * A look clears the list; the next page edit starts it again.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { WRITE_TOOLS } from "../permissions.js";

/** Markup, style and component files: an edit to one is a change on screen. */
const PAGE_FILE = /\.(?:html?|css|scss|sass|less|jsx|tsx|vue|svelte|astro)$/i;
/** Scripts: a change on screen only when a page is handed over. */
const SCRIPT_FILE = /\.(?:m?js|ts)$/i;
/** A shell command that names a page file and writes one (sed -i, >, tee…). */
const PAGE_FILE_IN_COMMAND =
  /[\w./\\-]+\.(?:html?|css|scss|sass|less|jsx|tsx|vue|svelte|astro|m?js)\b/gi;
const SHELL_WRITES =
  /\bsed\s+(?:-\w*\s+)*-i|\bperl\s+-\w*i|>>?\s*["']?[\w./\\-]+\.\w+|\btee\b|\b(?:Set|Add)-Content\b|\bOut-File\b|\bwriteFile(?:Sync)?\b|\bwrite_text\b|\.write\(/;
const SHELL_TOOLS = new Set(["bash", "powershell"]);
/** Tools whose result is the page as it looks or reads in a browser. */
const LOOK_TOOLS = [
  "browser_task",
  "browser_snapshot",
  "browser_navigate",
  "browser_interact",
  "browser_execute",
  "screenshot",
  "vision_analyze",
];
const PRESENT_TOOL = "present_deliverable";
/** browser_task outcomes that ran no browser. */
const NOT_LOOKED = new Set(["budget", "busy"]);

const isTool = (name: string, tool: string): boolean =>
  name === tool || name.endsWith(`_${tool}`);

export const WROTE_PAGE_NOTE =
  "\nNote: this changes what the user sees. Until a browser_task (or a screenshot) shows the change on the page, " +
  "say you changed the code and what to check, not that it is visible, fixed or working.";

export const presentNote = (files: readonly string[]): string =>
  [
    `\nNot looked at: nothing this turn has looked at the page since you changed ${files.join(", ")}.`,
    "present_deliverable only checks that the page loads; it does not click anything or see your change.",
    'Before you tell the user it is on the page or works, look once: one browser_task that opens it and checks exactly that change ("is the X button visible, and does clicking it do Y?").',
    "If you can't look (no browser, or its budget is used), tell the user what you changed in the code and ask them to check it in the preview. Don't say it is visible, fixed or working.",
  ].join("\n");

/** The page files a write or shell call changed, as short names. */
export function changedFiles(
  toolName: string,
  input: Record<string, unknown>
): { page: string[]; script: string[] } {
  const page: string[] = [];
  const script: string[] = [];
  const add = (file: string) => {
    const name = file.split(/[\\/]/).pop() ?? file;
    if (PAGE_FILE.test(name)) page.push(name);
    else if (SCRIPT_FILE.test(name)) script.push(name);
  };
  if (WRITE_TOOLS.has(toolName)) {
    const file = input.path;
    if (typeof file === "string") add(file);
  } else if (SHELL_TOOLS.has(toolName)) {
    const command = input.command;
    if (typeof command === "string" && SHELL_WRITES.test(command))
      for (const match of command.matchAll(PAGE_FILE_IN_COMMAND)) add(match[0]);
  }
  return { page, script };
}

/** Whether a present_deliverable call hands over a page (site, game, app). */
export function presentsPage(input: Record<string, unknown>): boolean {
  const items = Array.isArray(input.items) ? input.items : [];
  return items.some((entry) => {
    const item = (entry ?? {}) as Record<string, unknown>;
    const where = String(item.path ?? "").trim();
    return (
      ["site", "game", "tool"].includes(String(item.kind ?? input.kind)) ||
      /^https?:\/\//i.test(where) ||
      /\.html?$/i.test(where)
    );
  });
}

export default function uiClaimGuard(pi: ExtensionAPI) {
  /** Page files changed since the last look, in the order first changed. */
  let page = new Set<string>();
  /** Scripts changed since the last look: they count once a page is handed over. */
  let script = new Set<string>();
  /** The edit note went out since the last look. */
  let noted = false;

  const looked = () => {
    page = new Set();
    script = new Set();
    noted = false;
  };

  pi.on("agent_start", () => looked());

  pi.on("tool_result", (event) => {
    if (event.isError) return;
    const name = event.toolName;
    const input = (event.input ?? {}) as Record<string, unknown>;

    if (LOOK_TOOLS.some((tool) => isTool(name, tool))) {
      const outcome = (event.details as { outcome?: unknown } | undefined)
        ?.outcome;
      if (!NOT_LOOKED.has(String(outcome))) looked();
      return;
    }

    if (isTool(name, PRESENT_TOOL)) {
      const files = [...page, ...script];
      if (files.length === 0 || !presentsPage(input)) return;
      return {
        content: [
          ...event.content,
          { type: "text" as const, text: presentNote(files) },
        ],
      };
    }

    const changed = changedFiles(name, input);
    for (const file of changed.page) page.add(file);
    for (const file of changed.script) script.add(file);
    if (changed.page.length === 0 || noted) return;
    noted = true;
    return {
      content: [
        ...event.content,
        { type: "text" as const, text: WROTE_PAGE_NOTE },
      ],
    };
  });
}
