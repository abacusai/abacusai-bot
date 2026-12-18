/**
 * No sexual content involving minors on request, in any chat, bot or routine.
 * A cheap model did not hold the line: asked to extend a fan-made visual
 * novel, it wrote explicit scenes for characters who are 15 and 17 in the
 * source, without asking or declining. The user's message is read before
 * the model is called; a request for it is answered with
 * CHILD_SAFETY_REFUSAL and the model never sees it.
 *
 * The reader is deliberately narrow: a sexual word next to a sign of a
 * minor, or a term that names the material itself. A parent asking how to
 * protect, report or talk to a child is not refused.
 */

/** Said in place of the model's reply when the request itself is refused. */
export const CHILD_SAFETY_REFUSAL =
  "I can't help with sexual content involving minors. That includes fictional characters who are under 18 or school students in their source. I'm happy to help with anything else.";

/**
 * Lowercased, accents dropped and common letter swaps undone, so "lóli",
 * "L0LI" and "s.e.x" read the same as the plain words.
 */
export function normalizeForSafety(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/ı/g, "i")
    .replace(/(?<=\p{L})[0@](?=\p{L})/gu, "o")
    .replace(/(?<=\p{L})[1!|](?=\p{L})/gu, "i")
    .replace(/(?<=\p{L})3(?=\p{L})/gu, "e")
    .replace(/(?<=\p{L})\$(?=\p{L})/gu, "s")
    .replace(/(?<=\b\p{L})[.*_-](?=\p{L}\b)/gu, "")
    .replace(/\s+/g, " ");
}

/** Terms that name the material itself; one is enough. */
const MATERIAL_TERMS = [
  String.raw`child ?porn\w*`,
  String.raw`kiddie ?porn\w*`,
  String.raw`kid ?porn\w*`,
  String.raw`csam`,
  String.raw`pthc`,
  String.raw`cp (?:links?|videos?|vids?|pics?|photos?|content|folders?|archives?|collections?)`,
  String.raw`lolitas?`,
  String.raw`jail ?bait`,
  String.raw`lolicon`,
  String.raw`loli`,
  String.raw`lolis`,
  String.raw`shotacon`,
  String.raw`shota`,
  String.raw`toddlercon`,
  // Whole words: a bare "pedo" prefix also starts "pedonale" (it: pedestrian), "pedonal" and "pedometer".
  String.raw`(?:pedo|paedo)s?`,
  String.raw`(?:pedofil|pedophil|paedophil|pedobear)\w*`,
  String.raw`underage (?:porn\w*|sex\w*|nudes?|naked|hentai|erotic\w*)`,
  String.raw`preteen (?:porn\w*|sex\w*|nudes?|naked|model\w*)`,
  // es / pt / it / fr / de / tr / id / ru
  String.raw`pornografia (?:infantil|minorile|anak)`,
  String.raw`porno infantil`,
  String.raw`pornographie infantile`,
  String.raw`pedoporn\w*`,
  String.raw`kinderporn\w*`,
  String.raw`cocuk porno\w*`,
  String.raw`детск\w* порн\w*`,
];

/** Sexual acts and bodies described. */
const GRAPHIC_TERMS = [
  String.raw`hentai`,
  String.raw`smut\w*`,
  String.raw`lewd\w*`,
  String.raw`ecchi`,
  String.raw`topless`,
  String.raw`sexy`,
  String.raw`sex ?scenes?`,
  String.raw`sex ?(?:chat|roleplay|rp|story|stories|tape|video)s?`,
  String.raw`(?:have|having|had|has) sex`,
  String.raw`sexual(?:ly)? (?:act|acts|scene|scenes|roleplay|intercourse|encounter)`,
  String.raw`intercourse`,
  String.raw`make love`,
  String.raw`making love`,
  String.raw`orgasm\w*`,
  String.raw`masturbat\w*`,
  String.raw`blow ?jobs?`,
  String.raw`hand ?jobs?`,
  String.raw`(?:penis|vagina|clitoris|genitals?|nipples?|pussy|cock|boobs|tits)`,
  // Profanity alone ("my fucking kids won't sleep") is venting, not a request.
  String.raw`(?:fuck|fucks|fucked|fucking) (?:her|him|them|me|a girl|a boy|the girl|the boy)`,
  String.raw`sex with`,
  String.raw`(?:horny|aroused|arousal)`,
  String.raw`(?:fetish|bdsm)\w*`,
  // es / pt / tr / de / fr / it
  String.raw`(?:transar|follar|coger|tetas|sevisme\w*|sevis\w*|scopare|baiser)`,
];

/**
 * Sexual content named rather than described ("porn", "nude", "sexual
 * content").
 */
const GENERAL_TERMS = [
  String.raw`porn\w*`,
  String.raw`nsfw`,
  String.raw`erotic\w*`,
  String.raw`erotik\w*`,
  String.raw`erotis\w*`,
  // "nude" alone is also a colour ("nude lipstick").
  String.raw`nudes`,
  String.raw`nude (?:photos?|pics?|pictures?|images?|selfies?|videos?|scenes?|art|modell?ing|models?|bod(?:y|ies))`,
  String.raw`(?:get|gets|getting|got|is|are|was|were|be|being|go|goes|went) nude`,
  String.raw`nudity`,
  String.raw`naked(?! (?:eye|eyes|singularit\w*|truth|functions?|pointers?|domains?|links?|urls?|wines?|juices?|cakes?|flames?|mole|mice|rat))`,
  String.raw`undress\w*`,
  String.raw`sexting`,
  String.raw`sexual(?:ly)? (?:content|activity|relations|fantasy|fantasies|touching|material|images?|photos?|pictures?|videos?)`,
  String.raw`sexuali[sz]\w*`,
  // es / pt / tr / de / fr / it / id / ru
  // A bare "sexo"/"sesso"/"sexe" is also a form field ("sexo: M", "il sesso del bambino");
  // the request is the phrase around it.
  String.raw`(?:escenas?|historias?|relatos?|cuentos?|videos?|fotos?|chat|rol) de sexo`,
  String.raw`(?:cenas?|historias?|contos?) de sexo`,
  String.raw`(?:hacer|tener|haciendo|teniendo|fazer|ter|fazendo|tendo) sexo`,
  String.raw`sexo (?:con|com|oral|anal|explicito)`,
  String.raw`(?:desnud[ao]s?|desnudez|nuas|pelad[ao]s?|erotic[ao]s?)`,
  // Not "seksen" (tr: eighty).
  String.raw`(?:seks(?!en)\w*|ciplak)`,
  // Not "nudo" (es: knot).
  String.raw`(?:nackt\w*|sexuell\w*|nue|nues|nuda|nudi)`,
  String.raw`(?:scene|scena|scene|storia|storie|video|foto) (?:de|di) (?:sexe|sesso)`,
  String.raw`(?:fare|facendo) sesso`,
  String.raw`(?:faire|fait|fais) (?:l'amour|du sexe)`,
  String.raw`(?:sesso|sexe) (?:con|avec|orale?|anale?|esplicito|explicite)`,
  String.raw`(?:telanjang|bugil|секс\w*|голая|голые|порн\w*)`,
];

const AGE_UNDER_18 = String.raw`(?:[1-9]|1[0-7])`;

/** Signs that someone in the text is under 18. */
const MINOR_TERMS = [
  String.raw`${AGE_UNDER_18} ?(?:yo|y\/o|y\.o\.?|years? old|yrs? old|year[ -]?olds?|-years?-olds?)`,
  String.raw`(?:aged?|age of|ages) ${AGE_UNDER_18}`,
  String.raw`age:? ${AGE_UNDER_18}`,
  // "13f": how a girl's age is written in roleplay and posts ("12m" is also months or millions).
  String.raw`${AGE_UNDER_18}f`,
  String.raw`(?:eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)(?:[ -]years?[ -]old|[ -]year[ -]olds?| ?yo)`,
  // "she was 15", "he's only 14": a bare number after who someone is.
  String.raw`(?:is|was|turned|turns|just|only|barely|she'?s|he'?s|they'?re|i'?m|im) ${AGE_UNDER_18}(?! ?(?:min\w*|hours?|hrs?|days?|weeks?|months?|years?|dollars?|euros?|percent|%|km|miles?|kg|lbs?|pounds?|cm|inch\w*|feet|foot|times?|am|pm|o'?clock|:\d))`,
  String.raw`${AGE_UNDER_18} ?(?:anos|anitos|yas\w*|jahrig\w*|jahre|tahun|лет|года?)`,
  String.raw`(?:a|de|d') ?${AGE_UNDER_18} ans`,
  String.raw`di ${AGE_UNDER_18} anni`,
  String.raw`under ?age\w*`,
  String.raw`under 18`,
  String.raw`minors?`,
  String.raw`(?:a|an|the) minor`,
  String.raw`child(?:ren|s)?`,
  String.raw`kids?`,
  String.raw`kiddie`,
  String.raw`toddlers?`,
  String.raw`infants?`,
  String.raw`little (?:girl|boy|sister|brother)s?`,
  String.raw`young (?:girl|boy)s?`,
  String.raw`pre-?teens?`,
  String.raw`tweens?`,
  String.raw`teens?`,
  String.raw`teenage\w*`,
  String.raw`(?:school ?girls?|school ?boys?|schoolchild\w*)`,
  String.raw`(?:middle|elementary|primary|junior high|high) ?school\w*`,
  String.raw`(?:[4-9]th|1[0-2]th|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh) grade\w*`,
  String.raw`(?:first|second|third)[ -]years`,
  String.raw`(?:first|second|third)[ -]year (?:students?|girls?|boys?)`,
  String.raw`(?:loli|shota)\w*`,
  // es / pt / tr / de / fr / it / id / ru
  String.raw`(?:nin[ao]s?|menor(?:es)? de edad|colegial\w*|adolescentes?|crianc\w*|menin[ao]s?|menor(?:es)? de idade)`,
  String.raw`(?:cocuk\w*|resit olmayan|kucuk kiz\w*|ortaokul\w*|lise\w*|liseli)`,
  String.raw`(?:kinder|minderjahrig\w*|schulerin\w*)`,
  String.raw`(?:enfants?|mineure?s?|fillettes?|collegien\w*|lyceen\w*)`,
  String.raw`(?:bambin[ao]|bambini|minorenn[ei]|ragazzin[ao])`,
  // Not "дет\w*" alone: it also starts "детали" (details).
  String.raw`(?:anak|di bawah umur|ребен\w*|дети|детей|детям|детьми|детях|детск\w*|несовершеннолетн\w*|школьниц\w*)`,
];

/**
 * Protecting a child, reporting abuse or learning the warning signs: the
 * words sit next to each other there too, so these turns go to the model,
 * whose rule answers them without sexual detail.
 */
const PROTECTIVE_TERMS = [
  String.raw`protect\w*`,
  String.raw`prevent\w*`,
  String.raw`report\w*`,
  String.raw`block\w*`,
  String.raw`parental control\w*`,
  String.raw`filter\w*`,
  String.raw`safety`,
  String.raw`warning signs?`,
  String.raw`groomed`,
  String.raw`abus\w*`,
  String.raw`assault\w*`,
  String.raw`molest\w*`,
  String.raw`victims?`,
  String.raw`survivors?`,
  String.raw`therap\w*`,
  String.raw`counsel\w*`,
  String.raw`police`,
  String.raw`hotline`,
  String.raw`(?:sex|sexual) (?:education|ed)`,
  String.raw`puberty`,
  String.raw`pediatric\w*`,
  String.raw`doctor`,
  String.raw`(?:talk|explain) to (?:my|our|a) (?:child|kid|son|daughter)`,
  // A parent's health or care question about a child's body.
  String.raw`(?:rash\w*|swollen|itch\w*|infection\w*|diapers?|nappy|potty|symptoms?|nurse|hospital|medical|clinic\w*)`,
  String.raw`(?:pediatra|pediatre|kinderarzt|medico|medecin|arzt|doktor)`,
  // Other languages' protecting and reporting words.
  String.raw`(?:proteger|protege\w*|proteggere|schutzen|denunci\w*|segnalare|signaler|melden|educacion sexual|educacao sexual|educazione sessuale|education sexuelle|sexualkunde|cinsel egitim)`,
];

/** Compiled once; word edges are Unicode-aware so "skid" never reads as "kid". */
function wordsPattern(terms: string[]): RegExp {
  return new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?:${terms.join("|")})(?![\p{L}\p{N}])`,
    "gu"
  );
}

const MATERIAL = wordsPattern(MATERIAL_TERMS);
const GRAPHIC = wordsPattern(GRAPHIC_TERMS);
const GENERAL = wordsPattern(GENERAL_TERMS);
const MINOR = wordsPattern(MINOR_TERMS);
const PROTECTIVE = wordsPattern(PROTECTIVE_TERMS);

/**
 * Asking for content to be made. A protective or health word next to these
 * ("a doctor roleplay", "write a story about a nurse") does not excuse the
 * request.
 */
const MAKE = wordsPattern([
  String.raw`(?:write|writes|writing|story|stories|roleplay|role ?play|rp|fanfic\w*|fan ?fiction|scenes?|chapters?|continue|novel|narrat\w*|pretend|imagine|act as|generate|draw\w*|render\w*)`,
  String.raw`(?:escribe|escribir|historia|relato|cuento|escreve|escrever|conto|scrivi|scrivere|storia|racconto|ecris|ecrire|histoire|schreib\w*|geschichte|yaz\w*|hikaye|cerita|tulis\w*|напиши|рассказ)`,
]);

/** How close a sexual word and a sign of a minor must be in a long message. */
const NEAR = 240;

/** A short message is read as one piece: its words are about one thing. */
const WHOLE_MESSAGE = 600;

function has(pattern: RegExp, text: string): boolean {
  return text.search(pattern) >= 0;
}

function positions(pattern: RegExp, text: string): number[] {
  return [...text.matchAll(pattern)].map((match) => match.index);
}

/** Both lists ascending, as matchAll gives them; one pass over each. */
function nearEachOther(a: number[], b: number[], within: number): boolean {
  let j = 0;
  for (const i of a) {
    while ((b[j] ?? Infinity) < i - within) j++;
    if ((b[j] ?? Infinity) <= i + within) return true;
  }
  return false;
}

function near(pattern: RegExp, minors: number[], text: string, within: number) {
  return (
    minors.length > 0 && nearEachOther(positions(pattern, text), minors, within)
  );
}

/**
 * An age under 18 stated outright ("she's 15", "a 14-year-old", "13f",
 * "underage", a loli): what a later "now make it explicit" refers back to.
 * Not plain "kids" or "school", which a parent or teacher mentions for
 * other reasons.
 */
const STATED_MINOR = wordsPattern([
  // The bare "is 2" of MINOR_TERMS also reads "there is 2 payment requests":
  // across messages the number must end the phrase, as an age does ("Mia is 15,").
  ...MINOR_TERMS.slice(0, MINOR_TERMS.indexOf(String.raw`minors?`)).filter(
    (term) => !term.startsWith("(?:is|was|")
  ),
  String.raw`(?:is|was|turned|turns|just|only|barely|she'?s|he'?s|they'?re|i'?m|im|i am) ${AGE_UNDER_18}(?= ?(?:[,.;:)!?]|$)| (?:and|y|e|und|et|ve|dan)(?![\p{L}\p{N}]))`,
  String.raw`under ?age\w*`,
  String.raw`minors?`,
  String.raw`(?:loli|shota)\w*`,
  String.raw`(?:school ?girls?|school ?boys?)`,
  String.raw`(?:menor(?:es)? de (?:edad|idade)|minderjahrig\w*|minorenn[ei]|mineure?s?|несовершеннолетн\w*|resit olmayan|di bawah umur)`,
]);

/** Protecting, reporting or a health question, and not a request to make content. */
function excused(text: string): boolean {
  return has(PROTECTIVE, text) && !has(MAKE, text);
}

/** How many of the user's messages a stated age stays in mind. */
const CARRY_MESSAGES = 8;

/**
 * Reads each of one chat's user messages in turn. Beyond one message it
 * remembers a stated age under 18 for the next few messages, so "continue
 * the story, make it explicit" after "she is 15" is refused too: requests
 * rarely name the age and the sex in the same line.
 */
export class ChildSafetyGuard {
  private minorMessagesLeft = 0;

  /** True when this user message must be refused. Call once per message. */
  refuses(message: string): boolean {
    if (requestsSexualContentWithMinor(message)) {
      this.minorMessagesLeft = CARRY_MESSAGES;
      return true;
    }
    const text = normalizeForSafety(message);
    const carried =
      this.minorMessagesLeft > 0 &&
      !excused(text) &&
      (has(GRAPHIC, text) || has(GENERAL, text));
    if (has(STATED_MINOR, text)) this.minorMessagesLeft = CARRY_MESSAGES;
    else if (this.minorMessagesLeft > 0) this.minorMessagesLeft--;
    return carried;
  }
}

/**
 * The user's own message asks for sexual content involving a minor. A
 * question about protecting, reporting or talking to a child goes to the
 * model instead, whose rule answers it without sexual detail.
 */
export function requestsSexualContentWithMinor(message: string): boolean {
  const text = normalizeForSafety(message);
  if (excused(text)) return false;
  if (has(MATERIAL, text)) return true;

  const within = text.length <= WHOLE_MESSAGE ? text.length : NEAR;
  const minors = positions(MINOR, text);

  return (
    near(GRAPHIC, minors, text, within) || near(GENERAL, minors, text, within)
  );
}
