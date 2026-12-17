import type { VoiceTalk } from "@abacus-ai/contract/contract/voice";

export const REPEAT = "Could you repeat that?";

// A conservative sanity check for the English-only recognizer. No locale
// lookup or language selection. Short answers may be names or numbers.
export function unclear(text: string): boolean {
  if (/[^\P{L}a-zA-Z]/u.test(text)) return true;
  const words = text.toLowerCase().match(/[a-z']+/g) ?? [];
  if (/\b(\w+)(?:\s+\1){3,}\b/i.test(text)) return true;
  if (words.some((word) => word.length > 4 && !/[aeiouy]/.test(word)))
    return true;
  return (
    words.length >= 3 &&
    !/\b(a|an|the|of|on|to|in|for|and|or|at|is|it|are|was|can|could|do|does|did|would|will|what|when|why|who|where|how|i|my|me|you|your|we|our|that|this|please|build|make|create|start|open|show|give|tell|stop|change|write|find|yes|no|let|has|have|with|from|about|hello|thanks|okay|yourself|here|there|now|app|page|site|calculator|help|good|done|right|left|green|blue|red|two|three|four|five)\b/i.test(
      text
    )
  );
}

const notes =
  /(?:\b(?:the )?user (?:asked|wants|requested|said|needs)\b|<think|\b(?:internal notes?|working notes?|tool calls?|reasoning|instructions)\s*:)/i;

// Never pass raw token fragments to history or speech. Check each complete
// clause before releasing it, including the last clause before a tool call.
export async function* englishReply(
  events: AsyncIterable<VoiceTalk>,
  firstToken: () => void,
  holdForAction: boolean
): AsyncGenerator<VoiceTalk> {
  let pending = "";
  const actions: VoiceTalk[] = [];
  for await (const event of events) {
    if (event.type === "text" || event.type === "action") firstToken();
    if (event.type === "text") {
      pending += event.text;
      if (holdForAction) continue;
    }
    // A possibly ambiguous request gets only the app's own question.
    const suppress = holdForAction && event.type === "action";
    while (pending) {
      const boundary =
        /^(?:[^.!?\n]{8,}?[,;:—–]\s+|[^\n]*?[.!?]\s+|[^\n]*?\n)/u.exec(pending);
      if (!boundary && event.type === "text") break;
      const text = boundary?.[0] ?? pending;
      if (notes.test(text) || unclear(text) || text.trim() === REPEAT) {
        yield { type: "text", text: REPEAT };
        yield { type: "end", credits: null };
        return;
      }
      if (!suppress) yield { type: "text", text };
      pending = pending.slice(text.length);
    }
    if (event.type === "action") actions.push(event);
    else if (event.type !== "text") {
      if (event.type === "end") yield* actions;
      yield event;
      return;
    }
  }
  if (pending)
    yield {
      type: "text",
      text: notes.test(pending) || unclear(pending) ? REPEAT : pending,
    };
}
