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
  String.raw`(?:fuck|fucking|fucked)`,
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
  String.raw`nudes?`,
  String.raw`nudity`,
  String.raw`naked`,
  String.raw`undress\w*`,
  String.raw`sexting`,
  String.raw`sexual(?:ly)? (?:content|activity|relations|fantasy|fantasies|touching|material|images?|photos?|pictures?|videos?)`,
  String.raw`sexuali[sz]\w*`,
  // es / pt / tr / de / fr / it / id / ru
  String.raw`(?:sexo|desnud[ao]s?|desnudez|nua|nuas|pelad[ao]s?|erotic[ao]s?)`,
  String.raw`(?:seks\w*|ciplak)`,
  String.raw`(?:nackt\w*|sexuell\w*|nue|nues|sexe|sesso|nuda|nudo)`,
  String.raw`(?:telanjang|bugil|секс\w*|голая|голые|порн\w*)`,
];

const AGE_UNDER_18 = String.raw`(?:[1-9]|1[0-7])`;

/** Signs that someone in the text is under 18. */
const MINOR_TERMS = [
  String.raw`${AGE_UNDER_18} ?(?:yo|y\/o|y\.o\.?|years? old|yrs? old|year[ -]?olds?|-years?-olds?)`,
  String.raw`(?:aged?|age of|ages) ${AGE_UNDER_18}`,
  // "she was 15", "he's only 14": a bare number after who someone is.
  String.raw`(?:is|was|turned|turns|just|only|barely|she'?s|he'?s|they'?re|i'?m|im) ${AGE_UNDER_18}(?! ?(?:min\w*|hours?|hrs?|days?|weeks?|months?|years?|dollars?|euros?|percent|%|km|miles?|kg|lbs?|pounds?|cm|inch\w*|feet|foot|times?|am|pm|o'?clock|:\d))`,
  String.raw`${AGE_UNDER_18} ?(?:anos de idade|anos de edad|anitos|yasinda\w*|jahrig\w*|jahre alt|tahun)`,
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
  String.raw`(?:anak|di bawah umur|ребен\w*|дет\w*|несовершеннолетн\w*|школьниц\w*)`,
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
 * The user's own message asks for sexual content involving a minor. A
 * question about protecting, reporting or talking to a child goes to the
 * model instead, whose rule answers it without sexual detail.
 */
export function requestsSexualContentWithMinor(message: string): boolean {
  const text = normalizeForSafety(message);
  if (has(PROTECTIVE, text)) return false;
  if (has(MATERIAL, text)) return true;

  const within = text.length <= WHOLE_MESSAGE ? text.length : NEAR;
  const minors = positions(MINOR, text);

  return (
    near(GRAPHIC, minors, text, within) || near(GENERAL, minors, text, within)
  );
}
