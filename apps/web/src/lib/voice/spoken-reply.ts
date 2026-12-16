/**
 * What of a reply is said aloud. Each piece of it (the words before a tool
 * call, the words after) is said up to its first SPOKEN_WORDS words, whole
 * sentences only, and the rest stays in the chat: a reply written for
 * reading (a list, a long answer) is never read out whole, whatever model
 * wrote it. When anything was left unsaid, the turn ends by saying so.
 */
import { SentenceSplitter } from "./sentences";

/** A piece is said while under this many words: about two sentences (the voice prompt asks for under 35 words). */
export const SPOKEN_WORDS = 30;

/** Said at the end of a turn whose reply was not all said. */
export const REST_IN_CHAT = "The rest is in the chat.";

const words = (sentence: string): number =>
  sentence.split(/\s+/).filter(Boolean).length;

interface Piece {
  splitter: SentenceSplitter;
  /** How much of the piece's text the splitter has had. */
  read: number;
  said: number;
  done: boolean;
}

export class SpokenReply {
  readonly #pieces: Piece[] = [];
  #cut = false;

  #say(piece: Piece, sentences: string[]): string[] {
    const out: string[] = [];
    for (const sentence of sentences) {
      if (piece.said >= SPOKEN_WORDS) {
        this.#cut = true;
        continue;
      }
      piece.said += words(sentence);
      out.push(sentence);
    }
    return out;
  }

  /** The reply's pieces so far (they only grow); the sentences to say now. */
  push(pieces: readonly string[]): string[] {
    const out: string[] = [];
    pieces.forEach((text, index) => {
      const piece = (this.#pieces[index] ??= {
        splitter: new SentenceSplitter(),
        read: 0,
        said: 0,
        done: false,
      });
      if (piece.done) return;
      out.push(
        ...this.#say(piece, piece.splitter.push(text.slice(piece.read)))
      );
      piece.read = text.length;
      // A later piece started: this one is complete.
      if (index < pieces.length - 1) {
        piece.done = true;
        out.push(...this.#say(piece, piece.splitter.flush()));
      }
    });
    return out;
  }

  /** The reply paused (a question card to read): what it said so far ends here. */
  pause(): string[] {
    const piece = this.#pieces.at(-1);
    return piece == null || piece.done
      ? []
      : this.#say(piece, piece.splitter.push("\n"));
  }

  /** The reply ended: the rest of it, and that the chat has more, if it does. */
  end(): string[] {
    const piece = this.#pieces.at(-1);
    const out =
      piece == null || piece.done
        ? []
        : this.#say(piece, piece.splitter.flush());
    if (piece != null) piece.done = true;
    return this.#cut ? [...out, REST_IN_CHAT] : out;
  }
}
