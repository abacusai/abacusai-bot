import { describe, expect, it } from "vitest";

import {
  asksQuestion,
  NEXT_STEP_PROMPT,
  NextStepAsk,
  nextStepNote,
  NextStepWords,
} from "./next-step-ask.js";

const said = (
  content: unknown[],
  stopReason = "stop"
): Record<string, unknown> => ({ role: "assistant", stopReason, content });
const text = (value: string) => ({ type: "text", text: value });
const call = (name: string) => ({ type: "toolCall", name });
const made = said([call("write")], "toolUse");

describe("nextStepNote", () => {
  it("asks for the next step after finished work", () => {
    expect(nextStepNote([made, said([text("Saved your plan.")])])).toBe(
      NEXT_STEP_PROMPT
    );
  });

  it("asks it too when the reply ended on a reaction, which ends the run", () => {
    expect(
      nextStepNote([
        made,
        said([text("Saved your plan."), call("react_to_message")], "toolUse"),
      ])
    ).toBe(NEXT_STEP_PROMPT);
  });

  it.each([
    [
      "work beside the reaction",
      [
        made,
        said(
          [text("Saving."), call("react_to_message"), call("write")],
          "toolUse"
        ),
      ],
    ],
    [
      "work in the last message",
      [made, said([text("Saving."), call("write")], "toolUse")],
    ],
    [
      "a stopped reply",
      [made, said([text("Saved"), call("react_to_message")], "aborted")],
    ],
  ])("asks nothing for %s", (_kind, messages) => {
    expect(nextStepNote(messages)).toBeNull();
  });
});

describe("asksQuestion", () => {
  it("is a question in any script, wherever its mark falls", () => {
    for (const text of [
      "Want me to add a contact form?",
      "¿Te preparo el PDF definitivo?",
      "What's your bakery's real name? I'll swap out the sample text.",
      "هل تريد أن أضيف نموذج اتصال؟",
      "要我加上联系表单吗？",
    ])
      expect(asksQuestion(text)).toBe(true);
  });

  it("is never the model's talk about its reply or the buttons", () => {
    for (const text of [
      "My reply already ends by asking whether to retry the XML fix, so nothing more to add.",
      "A resposta já pede a linha do F8 — os botões respondem isso.",
      "La domanda in fondo già chiede cosa vuoi come prossimo passo, quindi non la ripeto.",
      "Mi pregunta final ya te la he lanzado: dime si el examen es de preguntas cortas o de desarrollo.",
      "",
    ])
      expect(asksQuestion(text)).toBe(false);
  });
});

describe("NextStepWords", () => {
  it("streams as it comes outside the note's run", () => {
    const words = new NextStepWords();
    expect(words.text("Hello")).toBe("Hello");
    expect(words.settle()).toBe("");
  });

  it("holds a message's words and shows them once they ask the question", () => {
    const words = new NextStepWords();
    words.begin(false);
    expect(words.text("Want me to ")).toBe("");
    expect(words.text("add a form?")).toBe("");
    expect(words.settle()).toBe("Want me to add a form?");
    expect(words.settle()).toBe("");
  });

  it("drops talk about the reply, and anything after a reply that ended on its own question", () => {
    const words = new NextStepWords();
    words.begin(false);
    words.text(
      "My reply already asks for the log, so the buttons answer that."
    );
    expect(words.settle()).toBe("");
    words.begin(true);
    words.text("Want me to add a form?");
    expect(words.settle()).toBe("");
    words.end();
    expect(words.text("Next turn.")).toBe("Next turn.");
  });
});

describe("NextStepAsk", () => {
  const finished = (reply: string): unknown[] => [
    {
      role: "assistant",
      stopReason: "toolUse",
      content: [{ type: "toolCall", name: "write", arguments: {} }],
    },
    {
      role: "assistant",
      stopReason: "stop",
      content: [{ type: "text", text: reply }],
    },
  ];

  it("holds the words of the run its note starts, until the turn ends or a new send begins", () => {
    const ask = new NextStepAsk();
    ask.begin("build it");
    expect(ask.answering).toBe(false);
    expect(ask.claim(finished("Done: site.html is ready."))).toBe(true);
    ask.sent();
    expect(ask.answering).toBe(true);
    ask.close();
    expect(ask.answering).toBe(false);

    ask.sent();
    ask.begin("next");
    expect(ask.answering).toBe(false);
  });

  it("shows nothing of the run after a reply that ended on its own question", () => {
    const ask = new NextStepAsk();
    ask.begin("build it");
    expect(ask.claim(finished("Done. Want your real name in?"))).toBe(true);
    ask.sent();
    ask.words.text("Want me to put your real name in?");
    expect(ask.words.settle()).toBe("");
  });
});
