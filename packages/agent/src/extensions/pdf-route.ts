/**
 * A new PDF goes through the document tool. The prompt says not to build one
 * by hand, and the desktop chat still did (a certificate with the user's
 * logo: its own HTML printed with weasyprint, 2 of 3 runs). A shell command
 * or script that makes a PDF is blocked with the way to do it; reading,
 * checking and converting what exists are not.
 */
import path from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { chatOf } from "../docs-system-task.js";

const MAKES_PDF =
  /\b(weasyprint|reportlab|wkhtmltopdf|xhtml2pdf|fpdf2?|pdfkit)\b|--print-to-pdf|\.write_pdf\(|\.pdf\(\s*(path\s*=|\{\s*path)/i;

/** A new deck made by script: python-pptx with no file, or pptxgenjs. */
const MAKES_DECK = /\bPresentation\(\s*\)|\bnew\s+(PptxGenJS|pptxgen)\s*\(/i;

/**
 * The script also names the file it makes. A one-off build does
 * (`write_pdf("certificate.pdf")`, `prs.save("deck.pptx")`); app code that
 * renders into a buffer, an install, or a search of the code does not, and a
 * coding session must be able to write those.
 */
const NAMES_PDF = /\.pdf\b/i;
const NAMES_PPTX = /\.pptx\b/i;

const scriptText = (toolName: string, input: unknown): string | null => {
  const i = (input ?? {}) as {
    command?: unknown;
    content?: unknown;
    path?: unknown;
  };
  if (toolName === "bash") return String(i.command ?? "");
  if (
    toolName === "write" &&
    /\.(py|js|mjs|cjs|ts|sh)$/i.test(String(i.path ?? ""))
  )
    return String(i.content ?? "");
  return null;
};

/** A browser printing a web page (`--print-to-pdf … https://…`): a page saved as it is, not a document made. */
const PRINTS_URL = /--print-to-pdf\S*/g;

export const handBuiltPdf = (toolName: string, input: unknown): boolean => {
  const given = scriptText(toolName, input) ?? "";
  const text = /\bhttps?:\/\//i.test(given)
    ? given.replace(PRINTS_URL, "")
    : given;
  return MAKES_PDF.test(text) && NAMES_PDF.test(text);
};

/**
 * Live (chat, "improve my presentation"): a new deck built with python-pptx,
 * so the ppt tool and its checks never ran. Opening the user's own file to
 * change something they named is not caught.
 */
export const handBuiltDeck = (toolName: string, input: unknown): boolean => {
  const text = scriptText(toolName, input) ?? "";
  return MAKES_DECK.test(text) && NAMES_PPTX.test(text);
};

/**
 * Files in a present_deliverable call that another chat made with the
 * document or ppt tool. A new chat handed over an earlier chat's guide as its
 * own, so no checks ran (Mac and Windows, 30 Nov).
 */
export const otherChatsFiles = async (
  input: unknown,
  cwd: string,
  chat: string
): Promise<string[]> => {
  const items = (input as { items?: unknown } | null)?.items;
  const out: string[] = [];
  for (const item of Array.isArray(items) ? items : []) {
    const raw = String((item as { path?: unknown } | null)?.path ?? "").trim();
    if (raw.length === 0 || /^https?:\/\//i.test(raw)) continue;
    const made = await chatOf(path.resolve(cwd, raw));
    if (made != null && made !== chat) out.push(raw);
  }
  return out;
};

/** Registered where the document or ppt tool is (session.ts, forever/components.ts). */
export default (tools: {
  document?: string;
  ppt?: string;
  /** The chat calling and its folder: another chat's document is held back once. */
  chat?: () => string | undefined;
  cwd?: string;
}) =>
  (pi: ExtensionAPI): void => {
    const heldBack = new Set<string>();
    pi.on("tool_call", async (event) => {
      const chat = tools.chat?.();
      if (
        chat != null &&
        tools.cwd != null &&
        event.toolName.endsWith("present_deliverable")
      ) {
        const theirs = (
          await otherChatsFiles(event.input, tools.cwd, chat)
        ).filter((raw) => !heldBack.has(raw));
        if (theirs.length > 0) {
          for (const raw of theirs) heldBack.add(raw);
          return {
            block: true,
            reason: `${theirs.join(", ")}: made in another chat, not by this one. For a new request, make it now with \`${tools.document ?? tools.ppt}\`; present that earlier file only if the user asked for it, by presenting it again.`,
          };
        }
      }
      if (tools.document != null && handBuiltPdf(event.toolName, event.input))
        return {
          block: true,
          reason: `Make a new PDF with \`${tools.document}\`: it lays out the page, places the user's own pictures and logo (give their paths in the brief) and checks the print. To add pages to an existing PDF (a cover), make them with \`${tools.document}\` and join the files with the pdf tool's merge action. Do not build a PDF by hand.`,
        };
      if (tools.ppt != null && handBuiltDeck(event.toolName, event.input))
        return {
          block: true,
          reason: `Make a new deck with \`${tools.ppt}\`: give it every slide's words and figures and the paths of the pictures to keep (from the user's own deck, if they gave one). Do not build a deck by script.`,
        };
      return undefined;
    });
  };
