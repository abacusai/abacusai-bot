import type { ToolDefinition } from "./definition";

/**
 * `hand_off_session`: a chat moves a task of its own into a new chat that
 * runs beside it, on the same folder, worktree, model and mode. The renderer
 * draws the call as a card that follows the new chat.
 */
const HAND_OFF_SESSION: ToolDefinition = {
  name: "hand_off_session",
  toolsets: "always",
  appChatOnly: true,
  description: (_channel, host) =>
    [
      host.myChats === true
        ? "Start a separate task in a new chat that runs beside this one, in the same project folder with the same model and mode. Both chats edit that folder: say in the brief which files or part the new chat owns, and never let two chats edit the same files at the same time."
        : "Start a separate task in a new chat that runs beside this one, in the same project with the same model and mode (in a git project, on a checkout of its own).",
      "The task starts at once and the user follows it from a card here and from the sidebar, where it sits under this chat.",
      "Call it only when it is needed:",
      "- the user asks for it: to split something off, do it separately, in parallel or in its own chat or session;",
      ...(host.myChats === true
        ? [
            "- or the user asks for chats by role or part (one chat builds, one tests, one writes the guide): start a new chat for every role they named, the builder too. This chat takes none of those roles itself: it runs the work between them and tells the user;",
          ]
        : []),
      "- or a task of its own comes up that does not need this conversation's result and would take long enough to be",
      "  worth running at the same time (another bug, another feature, another document), and the user agreed or asked",
      "  for everything to be done.",
      "Never call it for a step of the current task, for something a few tool calls finish, for a question, or to split",
      `one task into pieces${host.myChats === true ? " the user did not ask chats for" : ""}: do those here (delegate_task is for a helper whose result you need back). Never call it`,
      "twice for the same task. When in doubt, do the work here.",
      "Unless the chat runs with approvals off, the user approves each one first. At most three from one message; a chat that was itself handed off cannot hand off.",
      "The new chat knows nothing of this one: write prompt as a complete brief.",
      "Afterwards tell the user in one short line, in their language, what you started there, and carry on with the rest here.",
      ...(host.myChats === true
        ? [
            "When its turn ends, its reply comes back to you here as a note by itself: do not check on it or wait for it.",
            "Chats you start cannot message each other or you: you pass each result on yourself (the tester's bug list to the builder, the fix back to the tester), so never brief a chat to message another one.",
          ]
        : []),
    ].join("\n"),
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description:
          "The new chat's name in the sidebar: the task in a few words, in the user's language.",
      },
      prompt: {
        type: "string",
        description:
          "The new chat's first message, its whole brief, in the user's language: what to do, every detail the user gave, the files or places involved, what is already known or decided here, and what done looks like.",
      },
    },
    required: ["title", "prompt"],
  },
  run: (host, args, callerSession) => host.handOffSession(args, callerSession),
};

/** The chat another tool acts on: an id from `my_chats`. */
const CHAT_ARG = {
  chat: { type: "string", description: "The chat's id, from my_chats." },
};

/**
 * The user's other chats, run from this one: list them, read one, send one
 * a message (its reply comes back here as a note), stop one.
 */
const MY_CHATS_TOOLS: ToolDefinition[] = [
  {
    name: "my_chats",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.myChats === true,
    description: [
      "List the user's chats in this app, newest first: each one's id, name, folder, state (working, idle, waiting for approval, failed) and how its latest reply starts.",
      "Whenever the user asks where things stand, call it in that same turn (and read_my_chat for detail) and answer only from what it returns, never from memory or earlier notes: chats change on their own (the user works in them too). Also to find a chat to read or message. Not their WhatsApp or other messaging chats.",
    ].join("\n"),
    inputSchema: { type: "object", properties: {} },
    run: (host, _args, callerSession) =>
      host.myChats("list", {}, callerSession),
  },
  {
    name: "read_my_chat",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.myChats === true,
    description:
      "Read one of the user's chats in this app: its state and its latest reply.",
    inputSchema: { type: "object", properties: CHAT_ARG, required: ["chat"] },
    run: (host, args, callerSession) =>
      host.myChats("read", args, callerSession),
  },
  {
    name: "message_my_chat",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.myChats === true,
    description: [
      "Send a message to another of the user's chats in this app, to give it work or pass it another chat's result. It goes in as a new message from this chat once that chat is free.",
      "The other chat has its own context and knows nothing of this one: write the message as a complete brief, with everything it needs (the text or result to work on, what to do, what done looks like).",
      "Its reply comes back to you here as a note by itself when it is done, or a short note if it stops for an approval or fails: do not check on it or wait for it. Send a chat its next message only once its reply to the last one came back, unless the user asks you to.",
      "Chats in one project share its folder: say in the brief which files or part that chat owns, and never let two chats edit the same files at the same time.",
      "Use hand_off_session to start a new chat instead. Notes every chat in a folder shares go in memory (the project's status and journal).",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        ...CHAT_ARG,
        message: {
          type: "string",
          description: "The message, in the user's language: a complete brief.",
        },
      },
      required: ["chat", "message"],
    },
    run: (host, args, callerSession) =>
      host.myChats("message", args, callerSession),
  },
  {
    name: "stop_my_chat",
    toolsets: "always",
    appChatOnly: true,
    offered: (host) => host.myChats === true,
    description:
      "Stop what one of the user's chats in this app is doing now. Only when the user asks, or the work it does is no longer wanted.",
    inputSchema: { type: "object", properties: CHAT_ARG, required: ["chat"] },
    run: (host, args, callerSession) =>
      host.myChats("stop", args, callerSession),
  },
];

/**
 * `offer_session`: a bot asked to build hands the work to a session. The
 * call draws a card in the bot's chat (the renderer reads its arguments);
 * opening it starts a session with the task in its message box.
 */
export const SESSIONS_TOOLS: ToolDefinition[] = [
  HAND_OFF_SESSION,
  ...MY_CHATS_TOOLS,
  {
    name: "offer_session",
    toolsets: "always",
    botsOnly: true,
    appBotChatOnly: true,
    description: [
      "Offer to build something in a session, where you can write files in a folder, run code and show the result in a",
      "preview. Call it when the user asks you to write or fix code across files, build an app, site, page, game, tool or",
      "script, or work on a repository or folder, and when they ask whether you can code or build things. Answer small",
      "code questions (a snippet, a regex, explaining an error) here instead. It shows the user a card with a button that",
      "opens the session with the task ready to send. Then say in one short line, in their language, that it is best",
      "built in a session and they can open it with the button. Do not ask them to describe the project first, and do",
      "not start building here. Offer once for a request: one card, even if the work has several parts.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description:
            "What gets built, in a few words, in the user's language: the card's heading.",
        },
        prompt: {
          type: "string",
          description:
            "The task for the session, written as the user's own request in their language, with every detail they gave. When they only asked whether you can code, a short invitation to describe what to build.",
        },
      },
      required: ["title", "prompt"],
    },
    run: (host, args) =>
      typeof args.prompt === "string" && args.prompt.trim().length > 0
        ? host.ok(
            "The card is in the chat. Tell the user in one short line, in their language, that they can open the session with its button; do not build it here."
          )
        : host.err("Pass prompt: the task for the session."),
  },
];
