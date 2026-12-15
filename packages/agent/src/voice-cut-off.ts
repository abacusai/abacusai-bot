/**
 * A spoken turn that cut off voice mode's last reply: the model is told what
 * the user actually heard of it, so its next answer does not assume they
 * heard the rest (the chat still shows the whole reply).
 */
export const cutOffNote = (heard: string): string =>
  heard.trim() === ""
    ? "The user cut off your last reply before any of it was said aloud: they heard none of it."
    : `The user cut off your last reply while it was being said aloud. They heard only: "${heard.trim()}". They did not hear the rest; do not assume they did.`;
