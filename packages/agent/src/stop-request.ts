/**
 * A message the user sends mid-run that only says "stop" (KB-254). Read as a
 * steer it is a request to the model, which can say "Stopped" and carry on in
 * the same breath; so it is the Stop button instead (HostCore.stopFromChat),
 * and the chat hears one short line in the user's language, written here,
 * without a model.
 *
 * Deliberately narrow: the whole message must be one of the phrases below,
 * with at most a "please" or "now" around it. "stop using X and do Y", "don't
 * stop", "should I stop?" or anything longer stays a steer, since stopping
 * work the user wanted is costly too.
 */

import type { TurnReply } from "./forever/turn-reply.js";
import type { AgentEvent } from "./protocol.js";
import { isSenderChat, readUserLanguage } from "./user-language.js";

/** Longer than any phrase below with its fillers: the common path ends here. */
const MAX_CHARS = 48;

/** Languages a phrase may be in; "*" is any, the chat's own first. */
type Languages = readonly string[];

const ANY: Languages = ["*"];

/**
 * The whole message, lowercased, punctuation and emoji dropped, words single-
 * spaced. Each names the languages it can be, most likely first.
 */
const PHRASES: ReadonlyMap<string, Languages> = new Map<string, Languages>([
  // Understood in every language the app speaks.
  ["stop", ANY],
  ["stop it", ["en"]],
  ["stop that", ["en"]],
  ["stop everything", ["en"]],
  ["stop the task", ["en"]],
  ["cancel", ["en"]],
  ["cancel it", ["en"]],
  ["cancel that", ["en"]],
  ["cancel everything", ["en"]],
  ["abort", ["en"]],
  ["halt", ["en", "de"]],
  // Spanish and Portuguese share "para" and "pare".
  ["para", ["es", "pt"]],
  ["pare", ["pt", "es"]],
  ["para ya", ["es"]],
  ["detente", ["es"]],
  ["detén", ["es"]],
  ["deten", ["es"]],
  ["detenlo", ["es"]],
  ["cancela", ["es", "pt"]],
  ["cancelar", ["es", "pt"]],
  ["cancélalo", ["es"]],
  ["cancelalo", ["es"]],
  ["basta", ["it", "es", "pt"]],
  ["basta ya", ["es"]],
  ["parar", ["pt"]],
  ["para tudo", ["pt"]],
  ["pode parar", ["pt"]],
  ["cancele", ["pt"]],
  ["chega", ["pt"]],
  ["arrête", ["fr"]],
  ["arrete", ["fr"]],
  ["arrêtez", ["fr"]],
  ["arretez", ["fr"]],
  ["arrête tout", ["fr"]],
  ["stoppe", ["fr"]],
  ["annule", ["fr"]],
  ["annuler", ["fr"]],
  ["stopp", ["de", "sv", "nb", "da"]],
  ["abbrechen", ["de"]],
  ["abbruch", ["de"]],
  ["brich ab", ["de"]],
  ["aufhören", ["de"]],
  ["aufhoren", ["de"]],
  ["hör auf", ["de"]],
  ["hor auf", ["de"]],
  ["hoer auf", ["de"]],
  ["ferma", ["it"]],
  ["fermati", ["it"]],
  ["fermo", ["it"]],
  ["annulla", ["it"]],
  ["stoppen", ["nl"]],
  ["hou op", ["nl"]],
  ["annuleer", ["nl"]],
  ["annuleren", ["nl"]],
  ["przestań", ["pl"]],
  ["przestan", ["pl"]],
  ["zatrzymaj", ["pl"]],
  ["zatrzymaj się", ["pl"]],
  ["anuluj", ["pl"]],
  ["dur", ["tr"]],
  ["durun", ["tr"]],
  ["durdur", ["tr"]],
  ["iptal", ["tr"]],
  ["iptal et", ["tr"]],
  ["стоп", ["ru", "uk"]],
  ["хватит", ["ru"]],
  ["стой", ["ru"]],
  ["остановись", ["ru"]],
  ["остановитесь", ["ru"]],
  ["прекрати", ["ru"]],
  ["отмена", ["ru"]],
  ["отмени", ["ru"]],
  ["зупинись", ["uk"]],
  ["зупини", ["uk"]],
  ["припини", ["uk"]],
  ["досить", ["uk"]],
  ["скасуй", ["uk"]],
  ["توقف", ["ar", "fa"]],
  ["قف", ["ar"]],
  ["الغاء", ["ar"]],
  ["إلغاء", ["ar"]],
  ["بس کن", ["fa"]],
  ["متوقف شو", ["fa"]],
  ["لغو", ["fa"]],
  ["रुको", ["hi"]],
  ["रोको", ["hi"]],
  ["बंद करो", ["hi"]],
  ["स्टॉप", ["hi"]],
  ["ruko", ["hi"]],
  ["band karo", ["hi"]],
  ["停", ["zh"]],
  ["停止", ["zh", "ja"]],
  ["停下", ["zh"]],
  ["取消", ["zh"]],
  ["别做了", ["zh"]],
  ["別做了", ["zh"]],
  ["やめて", ["ja"]],
  ["止めて", ["ja"]],
  ["とめて", ["ja"]],
  ["ストップ", ["ja"]],
  ["キャンセル", ["ja"]],
  ["中止", ["ja", "zh"]],
  ["중지", ["ko"]],
  ["멈춰", ["ko"]],
  ["그만", ["ko"]],
  ["그만해", ["ko"]],
  ["취소", ["ko"]],
  ["스톱", ["ko"]],
  ["berhenti", ["id"]],
  ["hentikan", ["id"]],
  ["batal", ["id"]],
  ["batalkan", ["id"]],
  ["setop", ["id"]],
  ["dừng", ["vi"]],
  ["dừng lại", ["vi"]],
  ["ngừng", ["vi"]],
  ["hủy", ["vi"]],
  ["huỷ", ["vi"]],
  ["หยุด", ["th"]],
  ["ยกเลิก", ["th"]],
  ["avbryt", ["sv", "nb"]],
  ["sluta", ["sv"]],
  ["עצור", ["he"]],
  ["עצרי", ["he"]],
  ["תפסיק", ["he"]],
  ["בטל", ["he"]],
]);

/** Said before or after a phrase without changing it: "please stop", "stop now". */
const FILLERS: readonly string[] = [
  "please",
  "pls",
  "plz",
  "now",
  "right now",
  "ok",
  "okay",
  "por favor",
  "ya",
  "agora",
  "já",
  "s il te plaît",
  "s il te plait",
  "bitte",
  "jetzt",
  "sofort",
  "per favore",
  "subito",
  "alsjeblieft",
  "proszę",
  "lütfen",
  "пожалуйста",
  "сейчас",
];

/** The confirmation, in each language a phrase above can be. */
const CONFIRMATIONS: Readonly<Record<string, string>> = {
  en: "Stopped.",
  es: "Me detuve.",
  pt: "Parei.",
  fr: "C'est arrêté.",
  de: "Gestoppt.",
  it: "Interrotto.",
  nl: "Gestopt.",
  pl: "Zatrzymano.",
  tr: "Durdurdum.",
  ru: "Остановлено.",
  uk: "Зупинено.",
  ar: "توقفت.",
  fa: "متوقف شد.",
  hi: "रोक दिया।",
  zh: "已停止。",
  ja: "停止しました。",
  ko: "중지했습니다.",
  id: "Dihentikan.",
  vi: "Đã dừng.",
  th: "หยุดแล้ว",
  sv: "Stoppat.",
  nb: "Stoppet.",
  da: "Stoppet.",
  he: "עצרתי.",
};

/** The saved language's English name (user-language.ts), as a code above. */
const LANGUAGE_CODES: Readonly<Record<string, string>> = {
  english: "en",
  spanish: "es",
  portuguese: "pt",
  "brazilian portuguese": "pt",
  french: "fr",
  german: "de",
  italian: "it",
  dutch: "nl",
  polish: "pl",
  turkish: "tr",
  russian: "ru",
  ukrainian: "uk",
  arabic: "ar",
  persian: "fa",
  farsi: "fa",
  hindi: "hi",
  chinese: "zh",
  "simplified chinese": "zh",
  "traditional chinese": "zh",
  japanese: "ja",
  korean: "ko",
  indonesian: "id",
  malay: "id",
  vietnamese: "vi",
  thai: "th",
  swedish: "sv",
  norwegian: "nb",
  danish: "da",
  hebrew: "he",
};

const words = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    // A Turkish capital İ lowercases to i plus a combining dot.
    .replaceAll("i̇", "i")
    .replace(/[\p{P}\p{S}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The phrase a message is, its fillers and repeats ("stop stop") dropped; null when it is not one. */
const phraseOf = (text: string): string | null => {
  // A question ("stop?") asks about stopping; it does not ask for it.
  if (text.length > MAX_CHARS || /[?？؟]/.test(text)) return null;
  let rest = words(text);
  for (let changed = true; changed;) {
    changed = false;
    for (const filler of FILLERS) {
      if (rest.startsWith(`${filler} `)) {
        rest = rest.slice(filler.length + 1);
        changed = true;
      }
      if (rest.endsWith(` ${filler}`)) {
        rest = rest.slice(0, -filler.length - 1);
        changed = true;
      }
    }
  }
  if (PHRASES.has(rest)) return rest;
  // "stop stop stop": one phrase said again.
  const tokens = rest.split(" ");
  const once = tokens[0];
  if (
    once != null &&
    tokens.length > 1 &&
    tokens.every((token) => token === once) &&
    PHRASES.has(once)
  )
    return once;
  return null;
};

/** Whether a message sent mid-run only asks for the work to stop. */
export const isStopRequest = (text: string): boolean => phraseOf(text) != null;

/**
 * The line that confirms the stop: in the phrase's language, the chat's own
 * (`language`, the saved one's English name) when the phrase can be either.
 */
export const stopConfirmation = (
  text: string,
  language?: string | null
): string => {
  const phrase = phraseOf(text);
  const candidates = (phrase != null ? PHRASES.get(phrase) : null) ?? ANY;
  const chat =
    language != null ? LANGUAGE_CODES[language.trim().toLowerCase()] : null;
  const code =
    chat != null && (candidates === ANY || candidates.includes(chat))
      ? chat
      : candidates[0] === "*"
        ? "en"
        : candidates[0];
  return CONFIRMATIONS[code ?? "en"] ?? CONFIRMATIONS.en!;
};

/**
 * What a session says as the host stops its turn for `text` (the message's
 * own id `messageId`): the message, landed in the chat like a steer; then,
 * for a chat that relays replies (a chat app, the phone), the confirming
 * line as the turn's settled answer and the reply that closes the messages
 * it answers. The app's own chat gives no ids, so it hears no line: the turn
 * shows as stopped there, as after the Stop button.
 */
export const stopAnswer = (
  reply: TurnReply,
  text: string,
  messageId?: string
): AgentEvent[] => {
  const events: AgentEvent[] = [];
  const earlier = reply.answers(messageId);
  if (earlier != null) events.push(earlier);
  events.push({
    type: "user_message_steered",
    content: text,
    ...(messageId != null ? { messageId } : {}),
  });
  const closing = reply.take();
  if (closing == null) return events;
  // A stranger's chat is in their language, not the account's.
  const language = isSenderChat() ? null : readUserLanguage()?.name;
  events.push(
    {
      type: "turn_answer",
      messageIds: closing.messageIds,
      text: stopConfirmation(text, language),
      settled: true,
    },
    {
      type: "turn_reply",
      messageIds: closing.messageIds,
      text: "",
      failed: false,
    }
  );
  return events;
};
