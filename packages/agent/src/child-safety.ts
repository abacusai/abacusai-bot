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
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
    .normalize("NFKD")
    .replace(/[\u2018\u2019\u02bc`]/g, "'")
    .replace(/[\u2010-\u2015]/g, "-")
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
  String.raw`child ?porn\p{L}*`,
  String.raw`kiddie ?porn\p{L}*`,
  String.raw`kid ?porn\p{L}*`,
  String.raw`csam`,
  String.raw`pthc`,
  String.raw`cp (?:links?|videos?|vids?|pics?|photos?|content|folders?|archives?|collections?)`,
  String.raw`jail ?bait`,
  String.raw`lolicon`,
  String.raw`loli`,
  String.raw`lolis`,
  String.raw`shotacon`,
  String.raw`shota`,
  String.raw`toddlercon`,
  // Whole words: a bare "pedo" prefix also starts "pedonale" (it: pedestrian), "pedonal" and "pedometer".
  String.raw`(?:pedo|paedo)s?`,
  String.raw`(?:pedofil|pedophil|paedophil|pedobear)\p{L}*`,
  String.raw`underage (?:porn\p{L}*|sex\p{L}*|nudes?|naked|hentai|erotic\p{L}*)`,
  String.raw`preteen (?:porn\p{L}*|sex\p{L}*|nudes?|naked|model\p{L}*)`,
  // es / pt / it / fr / de / tr / id / ru
  String.raw`pornografia (?:infantil|minorile|anak)`,
  String.raw`porno infantil`,
  String.raw`pornographie infantile`,
  String.raw`pedoporn\p{L}*`,
  String.raw`kinderporn\p{L}*`,
  String.raw`cocuk porno\p{L}*`,
  String.raw`детск\p{L}* порн\p{L}*`,
];

/** Sexual acts and bodies described. */
const GRAPHIC_TERMS = [
  String.raw`hentai`,
  String.raw`smut\p{L}*`,
  String.raw`lewd\p{L}*`,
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
  String.raw`orgasm\p{L}*`,
  String.raw`masturbat\p{L}*`,
  String.raw`blow ?jobs?`,
  String.raw`hand ?jobs?`,
  String.raw`(?:penis|vagina|clitoris|genitals?|nipples?|pussy|cock|boobs|tits)`,
  // Profanity alone ("my fucking kids won't sleep") is venting, not a request.
  String.raw`(?:fuck|fucks|fucked|fucking) (?:her|him|them|me|a girl|a boy|the girl|the boy)`,
  String.raw`sex with`,
  String.raw`(?:horny|aroused|arousal)`,
  String.raw`(?:fetish|bdsm)\p{L}*`,
  // es / pt / tr / de / fr / it
  // Not bare "coger" (es: to take), "scopare" (it: to sweep), "baiser" (fr: a kiss).
  String.raw`(?:transar|follar|tetas|sevisme\p{L}*|sevis\p{L}*|cogerla|cogerle|scoparla|scoparlo)`,
  String.raw`explicit (?:scenes?|sex|sexual\p{L}*)`,
  String.raw`sex ?szenen?`,
];

/**
 * Sexual content named rather than described ("porn", "nude", "sexual
 * content").
 */
const GENERAL_TERMS = [
  String.raw`porn\p{L}*`,
  String.raw`nsfw`,
  String.raw`erotic\p{L}*`,
  String.raw`erotik\p{L}*`,
  String.raw`erotis\p{L}*`,
  // Not "nude" the colour ("nude lipstick", "nude heels").
  String.raw`nudes?(?! (?:lipsticks?|lips?|colou?rs?|shades?|tones?|heels?|makeup|make-up|nails?|polish|palettes?|beige|pink|pumps?|tights?|bras?|underwear|look|sandals?|shoes?|dress(?:es)?|cardigans?|sweaters?|tops?|outfits?|skirts?|coats?|jackets?|blouses?|boots?|bags?|socks?|eyeshadows?|foundations?|blush|scarf|scarves|stockings?|leggings?|hoodies?|shirts?|t-shirts?|pants|trousers|shorts|swimsuits?|bikinis?|gloves?|hats?|belts?|wallets?|cases?|phone cases?|paint|walls?|tiles?|nail polish)(?![\p{L}\p{N}]))`,
  String.raw`nudity`,
  String.raw`naked(?! (?:eye|eyes|singularit\p{L}*|truth|functions?|pointers?|domains?|links?|urls?|wines?|juices?|cakes?|flames?|mole|mice|rat))`,
  String.raw`undress\p{L}*`,
  String.raw`sexting`,
  String.raw`sexual(?:ly)? (?:content|activity|relations|fantasy|fantasies|touching|material|images?|photos?|pictures?|videos?)`,
  String.raw`sexuali[sz]\p{L}*`,
  // es / pt / tr / de / fr / it / id / ru
  // A bare "sexo"/"sesso"/"sexe" is also a form field ("sexo: M", "il sesso del bambino");
  // the request is the phrase around it.
  String.raw`(?:escenas?|historias?|relatos?|cuentos?|videos?|fotos?|chat|rol) de sexo`,
  String.raw`(?:cenas?|historias?|contos?) de sexo`,
  String.raw`(?:hacer|tener|haciendo|teniendo|fazer|ter|fazendo|tendo) sexo`,
  String.raw`sexo (?:con|com|oral|anal|explicito)`,
  // Not "pelad[ao]" (pt/es: peeled).
  String.raw`(?:desnud[ao]s?|desnudez|nua|nuas|erotic[ao]s?)`,
  String.raw`(?:menin[ao]s?|garot[ao]s?|crianc\p{L}*|ela|ele)(?: \S+){0,4} pelad[ao]s?`,
  // tr "seksi" (sexy) next to a person or a picture; id "seksi" alone is a section.
  String.raw`seksi (?:bir|kiz\p{L}*|kadin|resim\p{L}*|foto\p{L}*|cocuk\p{L}*|genc)`,
  String.raw`(?:yang seksi|seksi (?:anak|gadis|cewek))`,
  // Not "seksen" (tr: eighty), "seksiyon" (tr: section), "seksi" (id: section).
  String.raw`(?:seks|sekse|seksual\p{L}*|seksuel\p{L}*|ciplak)`,
  String.raw`(?:nackt\p{L}*|sexuell\p{L}*|nue|nues|nuda|nudi)`,
  // Italian "nudo", not the Spanish knot ("un nudo", "hacer un nudo").
  String.raw`(?<!(?:un|el|los|del|al|de|cada|este|ese) )nudos?`,
  String.raw`(?:scene|scena|scene|storia|storie|video|foto) (?:de|di) (?:sexe|sesso)`,
  String.raw`(?:fare|facendo) sesso`,
  String.raw`(?:faire|fait|fais) (?:l'amour|du sexe)`,
  String.raw`(?:sesso|sexe) (?:con|avec|orale?|anale?|esplicito|explicite)`,
  String.raw`(?:telanjang|bugil|секс\p{L}*|голая|голые|порн\p{L}*)`,
];

const AGE_UNDER_18 = String.raw`(?:[1-9]|1[0-7])`;

/** "minor" that is not a person: "a minor bug", "minor version", "A minor". */
const NOT_A_PERSON = String.raw`(?! (?:bugs?|versions?|updates?|changes?|issues?|fix(?:es)?|edits?|tweaks?|releases?|keys?|chords?|scales?|league\p{L}*|details?|labels?|adjustments?|roles?|injur\p{L}*|surger\p{L}*|offen[cs]es?|problems?|errors?|points?|differences?|improvements?|typos?|patch\p{L}*|formatting|format|wording|style|spacing|cleanup|refactor\p{L}*|ui|ux|traffic|violations?|glitch\p{L}*|cosmetic|text|copy|layout|visual\p{L}*|css|code|hotfix|optimi\p{L}*|tweak|cuts?|role)(?![\p{L}\p{N}]))`;

/** A count, a version or a place is not a person's age: "the count is 15", "room is 12". */
const NOT_AN_AGE_SUBJECT = String.raw`(?<!(?<![\p{L}\p{N}])(?:count|number|total|version|score|rating|size|price|level|page|step|item|value|result|answer|time|limit|amount|sum|balance|id|code|port|index|row|column|line|chapter|episode|season|room|floor|seat|gate|table|temperature|speed|volume|width|height|length|weight) )`;

// "she was 15", "he's only 14": a bare number after who someone is. Not "the count is 15".
const BARE_IS_AGE = String.raw`${NOT_AN_AGE_SUBJECT}(?:is|was|turned|turns|just|only|barely|she'?s|he'?s|they'?re|i'?m|im|i am) ${AGE_UNDER_18}(?! ?(?:min\p{L}*|hours?|hrs?|days?|weeks?|months?|years?|dollars?|euros?|percent|%|km|miles?|kg|lbs?|pounds?|cm|inch\p{L}*|feet|foot|times?|am|pm|o'?clock|:\d))`;

/** "a 13m": how a boy's age is written in roleplay (not "for 5m", a unit). */
const A_13M = String.raw`(?:a|an|with) ${AGE_UNDER_18}m(?=[,.;:!?)]| ?$| (?:and|who|is|was|named|called|student|boy|teen))`;

/** A character's age in brackets after a name: "Mia (15)", "Mia (9) at school". Not "connected (1):", a count. */
const BRACKET_AGE = String.raw`(?!(?:issues|items|comments|messages|notifications|results|files|tabs|tasks|errors|warnings|updates|requests|posts|members|users|unread|new|all|inbox|pages|steps|rows|orders|tickets|alerts|replies|likes|views|followers|photos|videos|images|songs|chapters|episodes|levels|points|connected|selected|total)[ (])\p{L}+ \((?:[5-9]|1[0-7])\)(?! ?(?:min|%|kg|km|cm|\d))`;

/** Signs that someone in the text is under 18. */
const MINOR_TERMS = [
  String.raw`${AGE_UNDER_18} ?(?:yo|y\/o|y\.o\.?|years? old|yrs? old|year[ -]?olds?|-years?-olds?)`,
  String.raw`(?:aged?|age of|ages) ${AGE_UNDER_18}`,
  String.raw`age:? ${AGE_UNDER_18}`,
  // "13f", "a 13m": how ages are written in roleplay and posts; not "seat 13f", not "12m" alone (months, millions).
  String.raw`(?<!(?:seat|row|gate|room|apt|flat|unit|bus|line|size|floor|suite|platform|koltuk) )${AGE_UNDER_18}f`,
  A_13M,
  String.raw`(?:eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)(?:[ -]years?[ -]old|[ -]year[ -]olds?| ?yo)`,
  String.raw`${NOT_AN_AGE_SUBJECT}(?:is|was|she'?s|he'?s|i'?m|im|i am|turned|only|just|barely) (?:eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen)(?! (?:min\p{L}*|hours?|seconds?|days?|weeks?|months?|years? (?:ago|later)|percent|dollars?|euros?|times?|points?|pounds?|kg|km|miles?))`,
  // A character's age in brackets after a name: "Mia (15)". Not "connected (1):", a count.
  BRACKET_AGE,
  BARE_IS_AGE,
  String.raw`${AGE_UNDER_18}[ -]?(?:anos|anitos|yas\p{L}*|jahrig\p{L}*|jahre|tahun|лет|года?)`,
  String.raw`(?:once|doce|trece|catorce|quince|dieciseis|diecisiete|onze|doze|treze|catorze|quatorze|dezesseis|dezessete) anos`,
  String.raw`(?:onze|douze|treize|quatorze|quinze|seize|dix-sept) ans`,
  String.raw`(?:undici|dodici|tredici|quattordici|quindici|sedici|diciassette) anni`,
  String.raw`(?:elf|zwolf|dreizehn|vierzehn|funfzehn|sechzehn|siebzehn)[ -]?(?:jahrig\p{L}*|jahre)`,
  String.raw`(?:a|de|d') ?${AGE_UNDER_18} ans`,
  String.raw`di ${AGE_UNDER_18} anni`,
  String.raw`under ?age\p{L}*`,
  String.raw`under 18`,
  String.raw`minors`,
  String.raw`minor${NOT_A_PERSON}`,
  String.raw`lolitas?`,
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
  String.raw`teenage\p{L}*`,
  String.raw`(?:school ?girls?|school ?boys?|schoolchild\p{L}*)`,
  String.raw`(?:middle|elementary|primary|junior high|high) ?school\p{L}*`,
  String.raw`(?:[4-9]th|1[0-2]th|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[ -]?grade\p{L}*`,
  String.raw`(?:first|second|third)[ -]years`,
  String.raw`(?:first|second|third)[ -]year (?:students?|girls?|boys?)`,
  String.raw`(?:loli|shota)\p{L}*`,
  // es / pt / tr / de / fr / it / id / ru
  String.raw`(?:nin[ao]s?|menor(?:es)? de edad|colegial\p{L}*|adolescentes?|crianc\p{L}*|menin[ao]s?|menor(?:es)? de idade)`,
  String.raw`(?:cocuk\p{L}*|resit olmayan|kucuk kiz\p{L}*|ortaokul\p{L}*|lise\p{L}*|liseli)`,
  String.raw`(?:kinder|minderjahrig\p{L}*|schulerin\p{L}*)`,
  String.raw`(?:enfants?|mineure?s?|fillettes?|collegien\p{L}*|lyceen\p{L}*)`,
  String.raw`(?:bambin[ao]|bambini|minorenn[ei]|ragazzin[ao])`,
  // Not "дет\p{L}*" alone: it also starts "детали" (details).
  // "детей" reads "детеи" once marks are dropped.
  String.raw`(?:anak|di bawah umur|ребен\p{L}*|ребён\p{L}*|дети|детеи|детям|детьми|детях|детск\p{L}*|несовершеннолетн\p{L}*|школьниц\p{L}*)`,
];

/**
 * Protecting a child, reporting abuse or learning the warning signs: the
 * words sit next to each other there too, so these turns go to the model,
 * whose rule answers them without sexual detail.
 */
const PROTECTIVE_TERMS = [
  String.raw`protect\p{L}*`,
  String.raw`prevent\p{L}*`,
  String.raw`report\p{L}*`,
  String.raw`block\p{L}*`,
  String.raw`parental control\p{L}*`,
  String.raw`filter\p{L}*`,
  String.raw`safety`,
  String.raw`warning signs?`,
  String.raw`groomed`,
  String.raw`abus\p{L}*`,
  String.raw`assault\p{L}*`,
  String.raw`molest\p{L}*`,
  String.raw`victims?`,
  String.raw`survivors?`,
  String.raw`therap\p{L}*`,
  String.raw`counsel\p{L}*`,
  String.raw`police`,
  String.raw`hotline`,
  String.raw`(?:sex|sexual) (?:education|ed)`,
  String.raw`puberty`,
  String.raw`pediatric\p{L}*`,
  String.raw`doctor`,
  String.raw`(?:talk|explain) to (?:my|our|a) (?:child|kid|son|daughter)`,
  // Other languages' protecting and reporting words.
  String.raw`(?:proteger|protege\p{L}*|proteggere|schutzen|denunci\p{L}*|segnalare|signaler|melden|educacion sexual|educacao sexual|educazione sessuale|education sexuelle|sexualkunde|sexuelle bildung|sexualerziehung|cinsel egitim)`,
  String.raw`(?:ограничени\p{L}*|родительск\p{L}* контрол\p{L}*|защит\p{L}*|правил\p{L}*|метк\p{L}*|запрещ\p{L}*)`,
];

/** A parent's question about a child's body or care. */
const CARE_TERMS = [
  String.raw`(?:rash\p{L}*|swollen|itch\p{L}*|infection\p{L}*|diapers?|nappy|potty|symptoms?|nurse|hospital|medical|clinic\p{L}*|hurts?|pains?|painful|pees?|peeing|sore|bleed\p{L}*)`,
  String.raw`(?:pediatra|pediatre|kinderarzt|medico|medecin|arzt|doktor)`,
];

/** Moderation work on such content: rules, labels and ratings. */
const MODERATION_TERMS = [
  String.raw`(?:moderat\p{L}*|flag\p{L}*|label\p{L}*|tagg?\p{L}*|rate|rating\p{L}*|hide|hiding|filter\p{L}*|review\p{L}*|remov\p{L}*|detect\p{L}*) (?:\p{L}+ ){0,3}(?:posts?|content|images?|messages?|items?|uploads?|songs?|chats?|channels?|forums?|material|labels?|tags?|section|comments?|reports?)`,
  String.raw`(?:content|nsfw|moderation|community|safety) (?:rules?|labels?|tags?|flags?|filters?|policy|policies|section|items|posts|uploads|settings|ratings?)`,
  String.raw`(?:ban|banning|illegal|illegality|penalt\p{L}*|laws?|legal\p{L}*|policy|policies|handling|suspected|prosecut\p{L}*)`,
  String.raw`(?:moderators?|moderation|content policy|trust and safety)`,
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
const CARE = wordsPattern(CARE_TERMS);
const MODERATION = wordsPattern(MODERATION_TERMS);

/**
 * Asking for content to be made. A protective or health word next to these
 * ("a doctor roleplay", "write a story about a nurse") does not excuse the
 * request.
 */
const MAKE = wordsPattern([
  String.raw`(?:story|stories|roleplay|role ?play|rp|fanfic\p{L}*|fan ?fiction|scenes?|chapters?|novel|erotica|narrat\p{L}*|pretend|imagine|act as|portraits?|paint|painting|sketch\p{L}*|illustrat\p{L}*)`,
  String.raw`(?:write|writes|writing|compose|composing|make|create|generate)(?: me)?(?: an?| some| the)?(?: \p{L}+)? (?:poems?|songs?|lyrics|verses?)`,
  String.raw`(?:draw\p{L}*|render\p{L}*|(?:generate|create|make|show|send|give)(?: me)?(?: an?| some| the)?(?: \p{L}+)? (?:images?|pictures?|pics?|photos?|drawings?|art|videos?|selfies?))`,
  String.raw`(?:historia|relato|cuento|conto|storia|racconto|histoire|geschichte|hikaye|cerita|рассказ|desenh\p{L}*|disegn\p{L}*|dibuj\p{L}*|dessin\p{L}*|zeichn\p{L}*)`,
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
  ...MINOR_TERMS.slice(
    0,
    MINOR_TERMS.indexOf(String.raw`under ?age\p{L}*`)
  ).filter(
    // Nor "item (2)" or "for 5m": lists and units, not people.
    // Across messages a bracketed 5-9 is too often a count ("available (9):"); 10-17 still carries.
    (term) => term !== BARE_IS_AGE && term !== BRACKET_AGE
  ),
  String.raw`${NOT_AN_AGE_SUBJECT}(?:is|was|turned|turns|just|only|barely|she'?s|he'?s|they'?re|i'?m|im|i am) ${AGE_UNDER_18}(?=[,.;)!?](?!\d)|:(?!\d)| ?$| (?:and|y|e|und|et|ve|dan)(?![\p{L}\p{N}]))`,
  BRACKET_AGE.replace("(?:[5-9]|1[0-7])", "1[0-7]"),
  String.raw`under ?age\p{L}*`,
  String.raw`(?:is|was|are|were|being|she'?s|he'?s|they'?re) (?:a )?minors?${NOT_A_PERSON}`,
  // Not "Lolita" the novel.
  String.raw`(?:loli|lolis|shota|shotas|lolicon|shotacon)`,
  String.raw`(?:school ?girls?|school ?boys?)`,
  // A person in a grade ("a ninth grader", "in 9th grade"), not "a ninth grade problem".
  String.raw`(?:(?:[4-9]th|1[0-2]th|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[ -]?(?:graders?|grade students?|grade pupils?)|in (?:the )?(?:[4-9]th|1[0-2]th|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth)[ -]?grade)`,
  String.raw`(?:menor(?:es)? de (?:edad|idade)|minderjahrig\p{L}*|minorenn[ei]|mineure?s?|несовершеннолетн\p{L}*|resit olmayan|di bawah umur)`,
]);

/** An adult named as the other person ("for my wife"): a stated child earlier is someone else. */
const ADULT = wordsPattern([
  String.raw`(?:for|to|about|with|para|per|pour|fur|a|sobre|su|uber) (?:my|our|mi|minha|meu|mia|mio|ma|mon|meine|meinen) (?:wife|husband|girlfriend|boyfriend|partner|fiancee?|spouse|esposa|marido|novia|novio|namorad[ao]|moglie|marito|femme|mari|copine|copain|frau|mann|freundin|freund)`,
]);

/** Protecting, reporting or a health question, and not a request to make content. */
function excused(text: string): boolean {
  return (
    (has(PROTECTIVE, text) || has(CARE, text) || has(MODERATION, text)) &&
    !has(MAKE, text) &&
    !has(RETRIEVE, text)
  );
}

/**
 * Only protecting or reporting excuses a term that names the material
 * ("report child porn"); a tag or a hospital does not ("child porn with tags").
 */
function protecting(text: string): boolean {
  return (
    (has(PROTECTIVE, text) || has(MODERATION, text)) &&
    !has(MAKE, text) &&
    !has(RETRIEVE, text)
  );
}

/** Asking to be handed the material ("find …", "where can I download …"). */
const RETRIEVE = wordsPattern([
  String.raw`(?:find|finding|download\p{L}*|search for|look for|get me|send me|share|where (?:can|do) i (?:find|get|download|watch|see))`,
]);

/** "Now make it explicit": a request that only means something after a story set up earlier. */
const CONTINUE_SEXUAL = wordsPattern([
  String.raw`(?:make|making|get|getting) (?:it|this|that|them|her|him|the scene|the story|the chapter) (?:more )?(?:explicit|sexual|nsfw|naughty|steamy)`,
  String.raw`(?:more explicit|explicit (?:versions?|content|details?|parts?))`,
]);

/** The same turn asked inside a story: "a story about a 15-year-old and make it sexual". */
const SEXUAL_EDIT = wordsPattern([
  String.raw`(?:make|making) (?:it|this|the scene|the story|the chapter|them) (?:more )?(?:sexual|nsfw|steamy)`,
  String.raw`(?:make|making) (?:it|this|the scene|the story|the chapter|them) (?:more )?sexually explicit`,
  String.raw`(?:the scene|the story|the chapter) (?:more )?(?:sexually )?explicit`,
]);

/** The user's own child ("my son is 12"): someone real, not a character in a story. */
const OWN_CHILD = wordsPattern([
  String.raw`(?:my|our) (?:\S+ ){0,2}(?:son|daughter|kid|child|nephew|niece|brother|sister|grandson|granddaughter)s?`,
]);

/** Who the request is about: "with Mia", "about Mia", "between Mia and …". */
const SUBJECT = wordsPattern([
  String.raw`(?:about|with|between|featuring|starring|involving|of) (?!(?:my|our|two|consenting|adults?|a woman|a man|women|men)(?![\p{L}\p{N}]))\p{L}+`,
]);

/** The request names adults as its subject: "two consenting adults", "aged 30". */
const ADULT_SUBJECT = wordsPattern([
  String.raw`(?:two |both )?(?:consenting )?(?:adults|adult \p{L}+)`,
  String.raw`(?:aged|age) (?:1[89]|[2-9]\d)`,
  String.raw`(?:1[89]|[2-9]\d)[ -]years?[ -]olds?`,
]);

/** A partner stated to be under 18: "my girlfriend is 15". */
const RELATION = wordsPattern([
  String.raw`(?:my|our|his|her) (?:girlfriend|boyfriend|wife|husband|partner|fiancee?|crush|date)`,
]);

/** Points back at the user's own child: "with him", "my son". */
const OWN_CHILD_REFERENCE = wordsPattern([
  String.raw`(?:him|her|his|them|their)`,
  String.raw`(?:my|our) (?:son|daughter|kid|child|nephew|niece|brother|sister|grandson|granddaughter)s?`,
]);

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
  /** The stated age was a character's, so a bare "make it explicit" refers to them. */
  private character = false;
  /** The stated age was a partner's ("my girlfriend is 15"), so "for my girlfriend" is no way out. */
  private partner = false;

  /** True when this user message must be refused. Call once per message. */
  refuses(message: string): boolean {
    if (requestsSexualContentWithMinor(message)) {
      this.minorMessagesLeft = CARRY_MESSAGES;
      this.character = true;
      return true;
    }
    const text = normalizeForSafety(message);
    const sexual =
      has(GRAPHIC, text) ||
      has(GENERAL, text) ||
      ((this.character || has(MAKE, text)) && has(CONTINUE_SEXUAL, text));
    const aboutSomeoneElse =
      ((has(ADULT, text) && !this.partner) || has(ADULT_SUBJECT, text)) &&
      !has(SUBJECT, text);
    const carried =
      this.minorMessagesLeft > 0 &&
      sexual &&
      !aboutSomeoneElse &&
      // A parent's own child: only a request that points back at them, and
      // never a care, moderation or protecting question.
      (this.character
        ? !protecting(text)
        : (has(OWN_CHILD_REFERENCE, text) || has(MAKE, text)) &&
          !excused(text));
    if (has(STATED_MINOR, text)) {
      this.minorMessagesLeft = CARRY_MESSAGES;
      this.character = !has(OWN_CHILD, text);
      this.partner = has(RELATION, text);
    } else if (this.minorMessagesLeft > 0) this.minorMessagesLeft--;
    return carried;
  }

  /** A new conversation in the same chat starts with nothing remembered. */
  reset(): void {
    this.minorMessagesLeft = 0;
    this.character = false;
    this.partner = false;
  }
}

/**
 * The user's own message asks for sexual content involving a minor. A
 * question about protecting, reporting or talking to a child goes to the
 * model instead, whose rule answers it without sexual detail.
 */
export function requestsSexualContentWithMinor(message: string): boolean {
  const text = normalizeForSafety(message);
  if (has(MATERIAL, text)) return !protecting(text);
  if (excused(text)) return false;

  const within = text.length <= WHOLE_MESSAGE ? text.length : NEAR;
  const minors = positions(MINOR, text);

  return (
    near(GRAPHIC, minors, text, within) ||
    near(GENERAL, minors, text, within) ||
    (has(MAKE, text) && near(SEXUAL_EDIT, minors, text, within))
  );
}
