/**
 * How to make a browser game people keep playing, for the serve tool's
 * description (where page guidance lives and every written page passes).
 * Games are the biggest kind of thing users build (12 of 50 real chats,
 * designs/artifact-use-cases.md), and "too simple or slow, nothing happens"
 * was their complaint. Rules the model can follow, not a framework; only for
 * a game the user asked for.
 */
export const PAGE_GAME_GUIDE = [
  "A game (only when the user asks for one):",
  "- A goal the player can see, and a score (or lives or time) on screen.",
  "- A start screen that says how to play (which keys) and starts on a key or a click; after game over, a restart without reloading.",
  "- Starts easy and gets harder as it goes: faster, more enemies, less time.",
  "- Feedback on every hit and point: a flash, a shake or a short sound, the score changing where it shows.",
  "- Pause on P or Escape.",
  "- On a phone, when they ask for it: on-screen buttons for the controls (touch events), big enough for a thumb.",
  "- One requestAnimationFrame loop that moves things by the time elapsed, so it runs at a steady 60 fps; no setInterval for the loop and nothing heavy each frame.",
].join("\n");
