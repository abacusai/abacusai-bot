import type { ToolDefinition } from "./definition";

const SERVER = {
  type: "string",
  description:
    'Only the saved server\'s name, exactly as server_list shows it (e.g. "web1"): never a command or a path, which go in their own fields. With several saved and the user not saying which ("my server"), ask them which one first, in their language; never run on all of them.',
};

/** Shared by every server_* tool: what the model must and must not claim. */
const HONESTY = [
  "Never say something on a server is done, installed, fixed or running unless a result here shows it. Check after each change (e.g. curl the page, systemctl status) and report what the output says.",
  "Reach a saved server only through these server_* tools: never ssh, scp, sftp or rsync from this computer's shell, and never guess why a tool failed. If the user did not allow it or it failed, stop and tell them exactly what the result said.",
].join("\n");

/**
 * The user's own servers over SSH (services/servers): the user saves them on
 * a card, the first use in a chat asks them, and every command shows in the
 * chat. Plain app chats only: a card has to be clickable.
 */
export const SERVER_TOOLS: ToolDefinition[] = [
  {
    name: "server_list",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.servers === true,
    description:
      "The user's saved servers (their own websites and machines reached over SSH): names, user and address only. Check here before asking the user for a server.",
    inputSchema: { type: "object", properties: {} },
    run: (host, args, callerSession) =>
      host.servers("server_list", args, callerSession),
  },
  {
    name: "server_add",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.servers === true,
    description: [
      "Ask the user to add a server: opens a secure form in the chat where they type its address, user and password or",
      "private key. Waits until they save or close it. Never ask for a password or key in the chat, and never use one",
      "typed there: point them to this form instead. Fill in what you already know (name, host, user, port).",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: 'A short name, e.g. "shop"' },
        host: {
          type: "string",
          description:
            "Only the IP address or domain, e.g. 203.0.113.5: the user and port go in their own fields",
        },
        user: { type: "string" },
        port: { type: "number" },
        reason: {
          type: "string",
          description: "One line for the form: what you will do on it",
        },
      },
    },
    run: (host, args, callerSession) =>
      host.servers("server_add", args, callerSession),
  },
  {
    name: "server_run",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.servers === true,
    description: [
      "Run one shell command on a saved server over SSH and get its exit code and output (capped; long output keeps",
      "its start and end). No interactive programs (editors, top, prompts): use flags like -y, --no-pager. It is stopped",
      "after timeout_seconds (default 60, max 600). For administrator rights set sudo: true and do not write sudo in the",
      "command; the saved password is used if there is one. The first use of a server in a chat asks the user.",
      "Change files only with server_write_file, never here (no sed -i, cp to .bak, echo > or tee): it keeps a private backup.",
      HONESTY,
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        server: SERVER,
        command: { type: "string" },
        sudo: { type: "boolean" },
        timeout_seconds: { type: "number" },
      },
      required: ["server", "command"],
    },
    run: (host, args, callerSession) =>
      host.servers("server_run", args, callerSession),
  },
  {
    name: "server_read_file",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.servers === true,
    description:
      "Read a text file (up to 256 KB) on a saved server, by absolute path.",
    inputSchema: {
      type: "object",
      properties: { server: SERVER, path: { type: "string" } },
      required: ["server", "path"],
    },
    run: (host, args, callerSession) =>
      host.servers("server_read_file", args, callerSession),
  },
  {
    name: "server_write_file",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.servers === true,
    description: [
      "Change or create a text file on a saved server, by absolute path. To change part of a file, give old_text (exact, found once)",
      "and new_text: every other byte stays as it is. Give content only for a new file or a full rewrite the user asked for.",
      "Never remove or change other content (comments included) unless the user asked. It backs the file up privately:",
      "never make backup copies yourself. The result says where the previous version is kept; tell the user that path.",
      "For a file this user cannot write (e.g. owned by root), set sudo: true: the saved password is used, and the file keeps its owner and mode.",
      HONESTY,
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        server: SERVER,
        path: { type: "string" },
        old_text: { type: "string" },
        new_text: { type: "string" },
        content: { type: "string" },
        sudo: { type: "boolean" },
      },
      required: ["server", "path"],
    },
    run: (host, args, callerSession) =>
      host.servers("server_write_file", args, callerSession),
  },
];
