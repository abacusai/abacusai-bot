import { describe, expect, it } from "vitest";

import { identifyLanguage, loadLanguageModel } from "./language-id.js";
import { turnLanguageCueText, turnLanguageName } from "./turn-language-cue.js";

const HINDI =
  "कृपया मेरे लिए एक छोटी सी वेबसाइट बनाकर दिखाओ और उसे चलाने का तरीका बताओ।";
const PORTUGUESE =
  "Analise meu projeto e corrija o erro que aparece quando eu clico em salvar.";
const ENGLISH =
  "Please look at my project and fix the error when I click save.";

/** What the device reads: these tests' words, by their first letters. */
const identify = (text: string): string | null =>
  text.startsWith("Analise") ? "pt" : text.startsWith("Please") ? "en" : null;

const account = (name: string, chosen = false) => ({ name, chosen });

describe("the language a turn is cued in", () => {
  it("is the language of the user's words", () => {
    expect(turnLanguageName(PORTUGUESE, account("English"), [], identify)).toBe(
      "Portuguese"
    );
  });

  it("is nothing for English words, so an English chat gets nothing new", () => {
    expect(
      turnLanguageName(ENGLISH, account("Turkish"), [], identify)
    ).toBeNull();
  });

  it("is nothing for an English account the app started a turn for", () => {
    expect(turnLanguageName("", account("English"), [], identify)).toBeNull();
  });

  it("is the saved language for a turn the app started (a routine, a first run)", () => {
    expect(turnLanguageName("", account("Turkish"), [], identify)).toBe(
      "Turkish"
    );
  });

  it("is the saved language for words too short to read", () => {
    expect(
      turnLanguageName("ok", account("Brazilian Portuguese"), [], identify)
    ).toBe("Brazilian Portuguese");
  });

  it("is the language the user chose, whatever they typed", () => {
    expect(
      turnLanguageName(ENGLISH, account("Turkish", true), [], identify)
    ).toBe("Turkish");
  });

  it("uses a close same-script result only for the turn cue", async () => {
    await loadLanguageModel();
    for (const [words, language] of [
      ["मेरे लिए एक कार्य-सूची ऐप बनाकर तैयार करो और मुझे उपलब्ध कराओ।", "Hindi"],
      ["मेरे लिए एक छोटी सी वेबसाइट बनाओ जिसमें मेरी बेकरी का मेनू हो।", "Hindi"],
      ["माझ्यासाठी आजच्या कामांची यादी तयार करा आणि ती मला दाखवा.", "Marathi"],
    ] as const) {
      expect(identifyLanguage(words)).toBeNull();
      expect(turnLanguageName(words, account("English"))).toBe(language);
      expect(turnLanguageName(words, account("French", true))).toBe(language);
    }
    // Spanish leads Catalan by less than 0.1, so Latin still abstains.
    const latin = "El sistema de control de la temperatura funciona.";
    expect(turnLanguageName(latin, account("English"))).toBeNull();
    expect(turnLanguageName(HINDI, account("English"), [], () => "fr")).toBe(
      "the language of the user's message above"
    );
  });

  it("cues Hindi for Devanagari even when the account chose French", () => {
    const french = account("French", true);
    expect(turnLanguageName(HINDI, french, [], () => "hi")).toBe("Hindi");
    expect(
      turnLanguageName(HINDI, french, ["Reply in French"], () => "hi")
    ).toBeNull();
  });

  it("cues the message language when the detector is unavailable", () => {
    for (const saved of [account("English"), account("French", true)]) {
      const name = turnLanguageName(HINDI, saved, [], () => null);
      expect(name).toBe("the language of the user's message above");
      expect(
        turnLanguageName(HINDI + " उत्तर अंग्रेज़ी में दो।", saved, [], () => null)
      ).toBeNull();
      expect(
        turnLanguageName(HINDI, saved, ["Reply in English"], () => null)
      ).toBeNull();
    }
  });

  it("is nothing for words typed in another script than the saved language's", () => {
    expect(
      turnLanguageName(
        "mujhe kal ki meeting ke baare mein batao",
        account("Hindi"),
        [],
        identify
      )
    ).toBeNull();
  });

  it("is nothing when the user asks for another language in their own words", () => {
    expect(
      turnLanguageName(
        "Analise meu projeto e responda em inglês, por favor.",
        account("Portuguese"),
        [],
        identify
      )
    ).toBeNull();
  });

  it("is nothing when the user asked for another language a turn ago", () => {
    expect(
      turnLanguageName(
        PORTUGUESE,
        account("Portuguese"),
        ["answer in English from now on"],
        identify
      )
    ).toBeNull();
  });

  it("is nothing when their standing instructions name another language", () => {
    expect(
      turnLanguageName(
        PORTUGUESE,
        account("Portuguese"),
        ["Always write to me in Spanish."],
        identify
      )
    ).toBeNull();
  });

  it("still cues when the only language named is their own", () => {
    expect(
      turnLanguageName(
        "Analise meu projeto e corrija o texto em português.",
        account("Portuguese"),
        [],
        identify
      )
    ).toBe("Portuguese");
  });

  it("is one short instruction in a system reminder", () => {
    const cue = turnLanguageCueText("Turkish");
    expect(cue).toBe(
      "<system_reminder>\nReply in Turkish, starting with your first line, notes beside tool calls included.\n</system_reminder>"
    );
  });
});
