import type { PermissionDecision } from "@abacus-ai/agent";

import { encodeAnswers, isAllowed } from "../kit/permissions/decisions";
import type { PermissionDescriptor } from "../store/thread-store";

export interface SpokenCard {
  key: string;
  prompt: string;
  answer(text: string): PermissionDecision | null;
}

const normalize = (text: string) =>
  text.trim().toLowerCase().replace(/[.!]$/, "");

// Only a single, fully describable request can be answered hands-free.
// Never infer a decision from a model's choice, or default to acceptance.
export const spokenCard = (
  items: readonly PermissionDescriptor[]
): SpokenCard | null => {
  const item = items[0];
  if (items.length !== 1 || !item) return null;
  const { request, allowed } = item.metadata.abacus;
  if (!Array.isArray(allowed)) return null;
  const key = JSON.stringify([
    item.id,
    item.metadata.abacus.lineage,
    request,
    allowed,
  ]);
  if (request.type === "ask_user_question") {
    const q = request.questions[0];
    if (
      request.questions.length !== 1 ||
      !q ||
      q.multiSelect ||
      !q.options.length ||
      !isAllowed(item, { type: "question_answers", answers: {} })
    )
      return null;
    const labels = q.options.map((option) => option.label);
    const prompt = q.question + " Choose one. " + labels.join(", ") + ".";
    if (prompt.length > 300 || labels.some((label) => !normalize(label)))
      return null;
    return {
      key,
      prompt,
      answer(text) {
        const matches = labels.flatMap((label, index) =>
          normalize(label) === normalize(text) ? [index] : []
        );
        if (matches.length !== 1) return null;
        return {
          type: "question_answers",
          answers: encodeAnswers(
            [q],
            new Map([[0, new Set(matches)]]),
            new Map()
          ),
        };
      },
    };
  }
  if (
    request.type !== "run_terminal" ||
    request.background ||
    request.guard != null ||
    request.credentialPaths?.length ||
    request.unmatchedPatterns?.length ||
    !isAllowed(item, "accept") ||
    !isAllowed(item, "reject") ||
    !request.command?.trim() ||
    !request.cwd?.trim() ||
    !/^[\w./ -]{1,80}$/.test(request.command) ||
    !/^[\w./ :\\-]{1,100}$/.test(request.cwd)
  )
    return null;
  return {
    key,
    prompt: `Run the command ${request.command} in ${request.cwd}? To approve, say I approve this command. Otherwise say deny or use the card.`,
    answer(text) {
      switch (normalize(text)) {
        case "i approve this command":
          return "accept";
        case "deny":
        case "no":
          return "reject";
        default:
          return null;
      }
    },
  };
};
