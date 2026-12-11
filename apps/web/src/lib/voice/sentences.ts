/**
 * The reply as it streams, cut into sentences to speak: the first one can be
 * spoken while the rest is still being written. Markdown and links are read
 * as plain words; code and paths are left out of what is said.
 */
export class SentenceSplitter {
  #pending = "";
  /** Nothing given yet: the first piece may end at a comma, to be said sooner. */
  #first = true;

  /** New text of the reply; the sentences it completed. */
  push(text: string): string[] {
    this.#pending += text;
    const out: string[] = [];
    if (this.#first) {
      const comma = /^([^.!?\n]{20,}?[,;:—–])\s/u.exec(this.#pending);
      if (comma != null) {
        const piece = spoken(comma[1]!);
        if (piece !== "") out.push(piece);
        this.#pending = this.#pending.slice(comma[0].length);
        this.#first = false;
      }
    }
    // A sentence ends at . ! ? followed by a space, or at a line break
    // ("3.5" stays whole); a list's number ("2. ") is not a sentence.
    const boundary = /([.!?]+["'”’)\]]*)(\s+)|\n+/gu;
    let start = 0;
    let match: RegExpExecArray | null;
    while ((match = boundary.exec(this.#pending)) != null) {
      const end = match.index + (match[1]?.length ?? 0);
      const piece = this.#pending.slice(start, end);
      if (/^\s*\d+\.$/.test(piece)) continue;
      const sentence = spoken(piece);
      if (sentence !== "") out.push(sentence);
      start = match.index + match[0].length;
    }
    this.#pending = this.#pending.slice(start);
    if (out.length > 0) this.#first = false;
    return out;
  }

  /** The reply ended: whatever is left. */
  flush(): string[] {
    const rest = spoken(this.#pending);
    this.#pending = "";
    return rest === "" ? [] : [rest];
  }
}

/** What a voice should say for a piece of markdown. */
export const spoken = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/(?:^|\s)(?:~|\.{1,2})?\/[\w.\-/]+/g, " ")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "")
    .replace(/[*_#>|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
