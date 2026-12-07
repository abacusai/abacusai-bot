/**
 * `serve`: putting a page the agent wrote on a URL. The desktop also serves
 * this over MCP; registering it here means an agent spawned without that server
 * can still open a page, since `bash` runs a command to completion and kills a
 * dev server the moment it reports ready. Name, actions, schema and output
 * match the MCP version in mcp-agent-tools-server.ts.
 */
import path from "path";

import { notifyBackgroundActivity } from "./background-processes.js";
import { modelPath } from "./model-path.js";
import { listServed, serveDirectory, stopDirectory } from "./static-server.js";

interface PiToolDefinitionLike {
  name: string;
  label: string;
  description: string;
  parameters: unknown;
  execute: (
    toolCallId: string,
    params: Record<string, unknown>
  ) => Promise<{
    content: Array<{ type: "text"; text: string }>;
    details: unknown;
    isError?: boolean;
  }>;
}

export const SERVE_TOOL_NAME = "serve";

const text = (body: string, isError = false) => ({
  content: [{ type: "text" as const, text: body }],
  details: null,
  ...(isError ? { isError: true } : {}),
});

export function buildServeTool(
  workspacePath: () => string
): PiToolDefinitionLike {
  const resolve = (raw: string): string =>
    path.isAbsolute(raw) ? raw : path.resolve(workspacePath(), raw);

  return {
    name: SERVE_TOOL_NAME,
    label: SERVE_TOOL_NAME,
    description: [
      "Serve a directory over http and get back a URL, so a web page you wrote can actually",
      "be opened. Static files only: html, css, js, images.",
      "",
      "It is for the user's own project: a site or app in their folder, or one of several files.",
      "A new page or small tool they ask for (a calculator, a tracker, a menu, a one-pager)",
      "is made with `artifact`, however they name it (a page, a website, something to open in",
      "the browser): it brings the look, the dark theme and the phone check.",
      "",
      "Serve such a project page once it is written. `bash` cannot do this: it runs a command",
      "to completion, so a dev server started there is killed as soon as it reports being",
      "ready, and the URL answers nothing.",
      "",
      "Then hand the URL to present_deliverable: that is what records it. A URL in prose is",
      "not recorded.",
      "",
      "A page that keeps what people enter (a tracker, ledger, list, planner, a game's",
      "progress) saves it with localStorage: read on load, write on every change, keep the",
      "same keys across edits. The app keeps it on the user's computer, the same in the",
      "preview and in the installed app. It starts with no rows: no sample, example or demo",
      "entries, not even ones dated today; the empty state says how to add the first. Only a",
      "form's date may start as today.",
      'Never write where data is kept ("saved in this browser only"): the app says that itself.',
      "",
      "Actions:",
      '  "start": serve a directory (directory). Serving it again returns the same URL.',
      '  "stop":  stop serving one (directory).',
      '  "list":  what is being served right now.',
    ].join("\n"),
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["start", "stop", "list"],
          description: "What to do.",
        },
        directory: {
          type: "string",
          description:
            "The directory to serve. A relative path resolves against the workspace directory.",
        },
      },
      required: ["action"],
    },
    execute: async (_toolCallId, params) => {
      const action = String(params.action ?? "").trim();
      const directory = String(params.directory ?? "").trim();

      try {
        if (action === "list") {
          const served = listServed();

          return text(
            served.length === 0
              ? "Nothing is being served."
              : JSON.stringify(served, null, 2)
          );
        }

        if (directory.length === 0)
          return text("A directory is required.", true);

        if (action === "stop") {
          return text(
            stopDirectory(resolve(directory))
              ? "Stopped."
              : "That directory was not being served."
          );
        }

        if (action === "start") {
          const served = await serveDirectory(resolve(directory));

          return text(
            `Serving ${modelPath(served.directory)} at ${served.url}\n\n` +
              `Hand it over: present_deliverable with ${served.url}`
          );
        }

        return text(`Unknown action "${action}".`, true);
      } catch (error) {
        return text(
          `Could not serve that directory: ${(error as Error)?.message ?? "unknown error"}`,
          true
        );
      } finally {
        // A served page dies with this process: the desktop keeps it up.
        if (action !== "list") notifyBackgroundActivity();
      }
    },
  };
}
