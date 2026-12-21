import { modelPath } from "@abacus-ai/agent/model-path";
import { freeLimitOf } from "@abacus-ai/contract/billing-plan";
import {
  declaredArtifactTargets,
  isDeliverableUrl,
  presentedDeliverables,
  type DeliverableKind,
} from "@abacus-ai/contract/deliverables";
/**
 * The files a bot turn handed over (spec 03 §11.3a), a port of the old
 * renderer's `components/chat/deliverables.ts` over UIMessages. The scope is
 * the turn: every assistant message between two user messages (pi emits one
 * message per assistant step). `present_deliverable` wins when it accepted
 * anything; otherwise the turn's own user-facing file writes. Only settled
 * calls count.
 */
import type { UIMessage } from "@tanstack/ai-client";

import {
  basename,
  componentOutputPath,
  componentToolBase,
  getFilePath,
} from "./component-tools";
import { messageTools, type MessageTool } from "./tool-parts";

export interface TurnDeliverable {
  /** Absolute or workspace-relative path, or an http(s) URL. */
  path: string;
  /** The agent's own name for it, when it gave one. */
  label?: string;
  /** What the agent said the page is, when it said. */
  kind?: DeliverableKind;
  isUrl: boolean;
}

const FILE_WRITE_TOOLS = new Set([
  "write",
  "edit",
  "write_file",
  "patch",
  "notebook_edit",
  "multi_edit",
]);

/** Tools whose output exists only in the result text's `[artifact]` line. */
const MEDIA_TOOLS = new Set([
  "image_generate",
  "text_to_speech",
  "bfl_flux3_get_result",
]);

const USER_FACING_EXTS = new Set([
  "md",
  "pdf",
  "docx",
  "doc",
  "pptx",
  "xlsx",
  "xls",
  "csv",
  "zip",
  "html",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "mp3",
  "wav",
  "mp4",
]);

const SCRATCH_BASENAMES = new Set(["todo.md", "plan.md", "notes.md"]);

const extensionOf = (filePath: string): string => {
  const name = basename(filePath);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
};

const isUserFacingFile = (filePath: string): boolean =>
  USER_FACING_EXTS.has(extensionOf(filePath)) &&
  !SCRATCH_BASENAMES.has(basename(filePath).toLowerCase());

/**
 * An artifact row worth listing as the chat's file: a plain write or edit
 * only when the file is user-facing (not a helper script or source file).
 */
export const isHandedOver = (toolName: string, location: string): boolean =>
  !FILE_WRITE_TOOLS.has(toolName) || isUserFacingFile(location);

function writtenPaths(tool: MessageTool): string[] {
  const base = componentToolBase(tool.name);
  if (base != null && base !== "present_deliverable") {
    const target = componentOutputPath(base, tool.input);
    if (target == null) return [];
    // A deck or document call that failed names no file in its result (a
    // tool's own isError does not mark it failed), so its planned path was
    // listed as a file that was never made (bug hunt, row 20).
    if (
      (base === "ppt" || base === "document") &&
      !tool.text.includes(basename(target))
    )
      return [];
    return [target];
  }
  if (FILE_WRITE_TOOLS.has(tool.name)) {
    const target = getFilePath(tool.input);
    return target == null ? [] : [target];
  }
  const bare = tool.name.startsWith("agent-tools_")
    ? tool.name.slice("agent-tools_".length)
    : tool.name;
  if (MEDIA_TOOLS.has(bare)) return declaredArtifactTargets(tool.text);
  return [];
}

/** The deliverables of one turn's assistant messages, each path once. */
export function turnDeliverables(
  assistantMessages: readonly UIMessage[]
): TurnDeliverable[] {
  const tools = assistantMessages
    .flatMap((message) => messageTools(message))
    .filter((tool) => tool.settled);
  const seen = new Set<string>();
  const out: TurnDeliverable[] = [];
  const add = (path: string, label?: string, kind?: DeliverableKind): void => {
    // A tool declares `C:\x` where the model, shown `C:/x`, names the same file.
    const key = modelPath(path);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      path,
      ...(label != null ? { label } : {}),
      ...(kind != null ? { kind } : {}),
      isUrl: isDeliverableUrl(path),
    });
  };

  let siteRefused = false;
  for (const tool of tools) {
    if (componentToolBase(tool.name) !== "present_deliverable") continue;
    if (freeLimitOf(tool.text) === "sites") siteRefused = true;
    for (const item of presentedDeliverables(tool.input, tool.text))
      add(item.path, item.label, item.kind);
  }
  // A refused site was written but never delivered. Falling back to writes
  // would offer Share and Install for it. Keep only explicit handovers.
  if (siteRefused || out.length > 0) return out;

  for (const tool of tools)
    for (const path of writtenPaths(tool))
      if (isUserFacingFile(path)) add(path);
  return out;
}

/**
 * What the latest turn that ran a tool handed over: the turn a wall cut off,
 * or the one before it when a retry died before doing anything.
 */
export function latestPresented(
  messages: readonly UIMessage[]
): TurnDeliverable[] {
  let end = messages.length;
  for (let start = messages.length - 1; start >= -1; start--) {
    if (start >= 0 && messages[start]!.role !== "user") continue;
    const assistants = messages
      .slice(start + 1, end)
      .filter((message) => message.role === "assistant");
    if (assistants.some((message) => messageTools(message).length > 0))
      return turnDeliverables(assistants);
    end = start;
  }
  return [];
}
