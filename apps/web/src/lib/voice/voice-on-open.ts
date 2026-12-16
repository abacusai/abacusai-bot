/**
 * Chats to start voice mode in when they open: a new chat's voice button
 * makes the chat first (it has no transport of its own), then opens it.
 */
export const voiceOnOpen = new Set<string>();
