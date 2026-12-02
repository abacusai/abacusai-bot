import { Store } from "@tanstack/react-store";

/**
 * A page whose Install button shows itself briefly when it is next on screen
 * (a feature intro's Open it): the page's path or local URL, as the files
 * card passes it to the button. Cleared once shown.
 */
export const installHighlight = new Store<string | null>(null);
