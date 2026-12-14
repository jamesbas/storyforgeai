import { referenceImagesOf } from "@/lib/schemas/character";
import { nudeWithDetail, positiveGarments, renderedOutfit, wardrobeSentence } from "@/lib/agents/wardrobe";
import { complexionOf, complexionPhrase, conveysComplexion, hasComplexion } from "@/lib/agents/identity";
import type { Character } from "@/lib/schemas/character";

/**
 * Turns library characters into prompt fragments.
 *
 * Character consistency across independently generated clips is the hardest
 * part of this pipeline: each scene is a separate render, so the only thing
 * holding a face together is that every prompt describes it identically. These
 * helpers produce that identical text once and reuse it everywhere, rather than
 * letting each agent paraphrase the description in its own words.
 *
 * That reasoning holds only while text is the *sole* identity signal. Once a
 * reference photo is supplied the two compete, and under classifier-free
 * guidance the text wins — a written face overrides a photographed one, which is
 * exactly backwards. So `facialDescription` is withheld from render prompts when
 * a photo exists, while everything a headshot cannot convey keeps its place.
 */

/** The description text a render prompt should carry for one character. */
function appearanceFor(character: Character, forRender: boolean, faceVisible: boolean): string {
  const description = stripLeadingName(character.description, character.name);
  const facial = character.facialDescription?.trim().replace(/\s+/g, " ");
  if (!facial) return description;

  // Planning agents still see the face: they write prose, not pixels, and the
  // Visual Bible should record what the character looks like either way.
  //
  // A shot with no face in it is the other reason to withhold it: a written
  // face competes with the framing, and the model resolves the contradiction by
  // widening the shot until there is a face to show.
  const suppress = forRender && (referenceImagesOf(character).length > 0 || !faceVisible);
  return suppress ? description : `${description} ${facial}`;
}

/** Character descriptions often open with the name, which the sheet adds again. */
function stripLeadingName(description: string, name: string): string {
  const text = description.trim().replace(/\s+/g, " ");
  const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`^${escaped}\\s*[:\\-–—]\\s*`, "i"), "");
}

/**
 * Nudity is a wardrobe state, not an outfit.
 *
 * `Wearing exactly: nude` is a sentence a model has to reconcile, and the
 * "wearing" is the part it acts on. Stating the absence directly removes the
 * contradiction — and without a way to say it at all, the last line of a
 * prompt for an explicit scene was an instruction to put her clothes back on.
 */
const NUDE = /^(?:fully\s+|completely\s+|entirely\s+)?(?:nude|naked|undressed|bare|nothing|none|no\s+clothes|no\s+clothing)\.?$/i;

function wardrobeClause(wardrobe: string): string {
  if (NUDE.test(wardrobe)) return "Fully nude, wearing nothing.";
  const detail = nudeWithDetail(wardrobe);
  return detail ? `Nude; ${positiveGarments(detail)}.` : `Wearing exactly: ${wardrobe}.`;
}

/**
 * How much description the whole cast may contribute to one render prompt.
 *
 * A model divides its attention roughly by how much is written about each
 * person. One character's stored description ran to 966 characters against 183
 * for the man the shot was actually about, and the render obliged: it drew the
 * character it had been told most about twice and left the other out. The same
 * scene, cut to a compact description per person, came back correct first time.
 *
 * The budget is for the sheet rather than per character, because a per-person
 * allowance grows with the cast: at 220 each, a six-hander is back to the 1500
 * characters that failed. Sharing a fixed total means a crowd gets terse
 * descriptions and a two-hander gets generous ones, and the prompt as a whole
 * stays the size that works.
 *
 * Render prompts only. A planning agent is writing the document that records
 * what someone looks like and needs all of it.
 */
const RENDER_SHEET_BUDGET = 620;
/** Generous enough for one or two people without letting either run away. */
const RENDER_APPEARANCE_CEILING = 240;
/** Below this a description identifies nobody, so a crowd is trimmed no further. */
const RENDER_APPEARANCE_FLOOR = 110;

/** The share of the sheet budget each character in this shot may spend. */
function appearanceBudgetFor(castSize: number): number {
  if (castSize <= 0) return RENDER_APPEARANCE_CEILING;
  const share = Math.floor(RENDER_SHEET_BUDGET / castSize);
  return Math.min(RENDER_APPEARANCE_CEILING, Math.max(RENDER_APPEARANCE_FLOOR, share));
}

/** Trim to a budget on a sentence boundary where possible, a word boundary otherwise. */
function compactForRender(text: string, budget: number): string {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= budget) return clean;

  const window = clean.slice(0, budget + 1);
  const sentence = window.lastIndexOf(". ");
  if (sentence > budget / 2) return clean.slice(0, sentence + 1);
  const word = window.lastIndexOf(" ");
  return clean.slice(0, word > 0 ? word : budget);
}

/**
 * A trimmed description that still says what colour the person's skin is.
 *
 * Trimming keeps the front of a description, and skin tone is often stated
 * last — after build, age and hair. A sheet that cut it rendered a dark-skinned
 * man light, with every other detail correct.
 */
function keepComplexion(compacted: string, full: string): string {
  const complexion = complexionOf(full);
  if (!hasComplexion(complexion) || conveysComplexion(compacted, complexion)) return compacted;
  const missing = complexion.skin ?? complexionPhrase(complexion);
  if (!missing) return compacted;
  return `${compacted.replace(/[.,;\s]+$/, "")}, ${missing}`;
}

function compactAppearance(text: string, budget: number): string {
  return keepComplexion(compactForRender(text, budget), text);
}

/**
 * Attach the wardrobe to the person rather than stating it afterwards.
 *
 * `Wearing exactly: <outfit>` as its own sentence is an attribute with nothing
 * to anchor it: on a three-person prompt the outfit landed on whichever body
 * could wear it, putting a husband's polo shirt and jeans on a man who was
 * supposed to be naked. Inside the same clause as the description it belongs
 * to, it stays with him.
 */
function boundAppearance(appearance: string, wardrobe: string | undefined): string {
  const body = appearance.trim().replace(/[.,;\s]+$/, "");
  if (!wardrobe) return `${body}.`;
  // "dressed in" rather than "wearing": a description trimmed to a sentence
  // boundary often already ends on one of the character's own garments, and
  // "she wears small gold hoop earrings, wearing a bra" reads as two outfits.
  if (NUDE.test(wardrobe)) return `${body}, completely naked with no clothing.`;
  const detail = nudeWithDetail(wardrobe);
  return detail
    ? `${body}, nude; ${renderedOutfit(detail)}.`
    : `${body}, dressed in ${renderedOutfit(wardrobe)}.`;
}

/** How much of a character's sheet a shot can actually use. */
export type SheetOptions = {
  /** False when the shot crops the head, so a written face only misleads. */
  faceVisible?: boolean;
  /** True for a close-up or tighter, where a full-body inventory fights the framing. */
  tightShot?: boolean;
};

/**
 * Compact, prompt-ready cast sheet. Empty string when no cast is pinned.
 *
 * `forRender` distinguishes text destined for an image or video prompt, where a
 * reference photo may already be carrying the face, from text destined for a
 * planning agent, which has no photo and needs the full description.
 */
export function castSheet(
  cast: readonly Character[],
  forRender = false,
  wardrobeAt?: Record<string, string>,
  options: SheetOptions = {},
): string {
  if (cast.length === 0) return "";
  const faceVisible = options.faceVisible !== false;
  const budget = appearanceBudgetFor(cast.length);
  return cast
    .map((c) => {
      // Wardrobe is stated with the person rather than after them: an outfit on
      // its own is an attribute the model attaches to whichever body suits it.
      //
      // `wardrobeAt` is this scene's point on the wardrobe timeline. Without one
      // the project constant applies, which is every project that has no
      // costume change.
      const wardrobe = (wardrobeAt?.[c.id] ?? c.wardrobe)?.trim().replace(/\s+/g, " ");

      // On a tight shot the photograph is already carrying the likeness, so a
      // head-to-toe inventory of hair, nails and jewellery describes things
      // outside the frame and crowds out the shot itself. Only when there is a
      // photograph: with text as the sole identity signal, trimming it is how
      // faces start drifting between scenes.
      if (forRender && options.tightShot && referenceImagesOf(c).length > 0) {
        return wardrobe ? `${c.name}: ${wardrobeClause(wardrobe)}` : `${c.name}.`;
      }

      const appearance = appearanceFor(c, forRender, faceVisible);
      if (!forRender) {
        const clause = wardrobe ? ` ${wardrobeClause(wardrobe)}` : "";
        return `${c.name}: ${appearance}${clause}`;
      }
      return `${c.name}: ${boundAppearance(compactAppearance(appearance, budget), wardrobe)}`;
    })
    .join(" ");
}

/**
 * Instruction appended to an agent's system prompt. Stated as a hard constraint
 * because models otherwise treat a supplied description as a suggestion and
 * drift after the first scene.
 *
 * `forRender` flips what the agent is asked to do with the description, and the
 * two cases genuinely differ. A planning agent — the Visual Bible, the
 * Storyboard Artist — is writing the document that records what a character
 * looks like, so it carries the description as reference prose. A prompt agent
 * is writing for an image model, which needs the description bound to the body
 * it belongs to.
 *
 * Render agents were once told the opposite — name the character and never
 * describe them, because `castPromptSuffix` appends the canonical sheet. The
 * reasoning was that two descriptions render two people, which is true; the
 * error was not seeing that the appended sheet is itself the second mention. A
 * text encoder has never heard of "Mara", so a name in one sentence and an
 * appearance in another do not corefer — they are two subjects. A live scene
 * placing a sleeping woman in prose and describing her in the appended sheet
 * rendered both: a generic woman in the bed and a second, on-model one sitting
 * in the foreground.
 */
export function castSystemDirective(cast: readonly Character[], forRender = false): string {
  // Everyone in a shot needs describing; only the pinned ones have that done
  // for them. Returning nothing here once meant a scene with no pinned cast
  // lost the instruction to describe anybody, and four men at a table became
  // a pair of hands.
  const describeOthers =
    " Any person in the shot who is not in the pinned cast must be described in your own " +
    "prompt: age, build, hair, skin and specific named garments with colours, in one compact " +
    "clause of roughly twenty-five words rather than a paragraph. A fallback description is " +
    "appended only for people the visual bible names, and only when you leave them " +
    "undescribed; everyone else you leave undescribed is reinvented on every render, or " +
    "dressed in whatever clothing a carried-over reference frame happens to show, which is " +
    "how a new character arrives wearing another character's outfit. " +
    // A Black lead described by build, age and gut — and nothing else — was
    // rendered white in scene after scene; the model fills an unstated skin
    // tone with its own default.
    "Where a description states someone's skin tone or ethnicity, it is never optional: " +
    "write it beside their name in every frame they appear in, however tight the shot, " +
    "because an image model fills an unstated skin tone with its own default. " +
    "Length is not safety: a model divides its " +
    "attention by how much is written about each person, so describing one at four times the " +
    "length of another renders that one twice and drops the other. Keep every person in a shot " +
    "described to roughly the same length, and state each one's clothing in the same clause as " +
    "the person, never as a separate sentence afterwards. " +
    // Two men written as "a heavy-set black man in his 40s" and "the second
    // heavy-set black man" gave the model nothing to tell them apart, and a
    // three-person frame came back with four people in it.
    "Where two people in a shot would otherwise read the same, give each of them one detail " +
    "that separates them \u2014 a beard, a shaved head, a tattoo, a scar, a different hairline. Two " +
    "people described identically are one description to a model, which renders it twice and " +
    "then has no idea how many people you asked for.";

  if (cast.length === 0) return forRender ? describeOthers : "";
  const names = cast.map((c) => c.name).join(", ");
  const locked =
    " A fixed cast is supplied in the `cast` field of the user message: " +
    `${names}. These descriptions are locked: never invent an alternative ` +
    "appearance, never rename them, and never contradict a detail given.";

  if (!forRender) {
    return (
      locked +
      " Reuse each character's exact physical description whenever that character " +
      "appears. A stated wardrobe is what that character is wearing until the story " +
      "changes it: describe that exact clothing, and never substitute or vary it for " +
      "effect. A costume change belongs to the one scene where it happens, states the " +
      "complete resulting outfit, and holds for every scene after it. Introduce new " +
      "characters only when the story needs someone who is not in the cast."
    );
  }

  return (
    locked +
    " In the prompts you write, describe each of these characters inline, in the " +
    "same clause as the words that place them in the shot: age, build, hair, skin " +
    "and their specific named garments with colours, in roughly twenty-five words. " +
    "Use the supplied description and invent nothing it does not give. Attach the " +
    "description to the name as a phrase inside the sentence that places them, " +
    "never as a sentence of its own: write 'Mara, a 52-year-old woman with " +
    "honey-blonde wavy hair in cream silk pyjamas, lies asleep under the blankets', " +
    "and never 'Mara lies asleep under the blankets. Mara is a 52-year-old " +
    "woman with honey-blonde wavy hair.' The second shape names the character " +
    "twice, and an image model has never heard of her, so the two mentions are two " +
    "separate people to it and it draws both. Mention each character exactly once. " +
    "Do not add a separate list of names and attributes afterwards. Name a cast " +
    "character only in the prompts for shots they actually appear in." +
    describeOthers
  );
}

/** Words that carry no identity, so a body repeating them proves nothing. */
const GENERIC_APPEARANCE =
  /^(?:with|and|the|her|his|their|she|he|they|wears|wearing|dressed|year|years|old|tall|about|around|beautiful|attractive|woman|women|man|men|person|people|medium|shoulder|shoulders|skin|natural|texture|hair|eyes?|face|body|length|sized|long|short|wide|close|light|dark|large|small|soft|hands?|arms?|legs?|feet|build|breasts?|age|aged|appropriate)$/i;

function identityWords(text: string): string[] {
  const words = text.toLocaleLowerCase().match(/[a-z]{4,}/g) ?? [];
  return [...new Set(words)].filter((word) => !GENERIC_APPEARANCE.test(word));
}

function sentencesNaming(body: string, name: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return body.split(/(?<=[.!?])\s+/).filter((sentence) =>
    new RegExp(`\\b${escaped}\\b`, "i").test(sentence)).join(" ");
}

/**
 * Whether a prompt body already carries a character's appearance.
 *
 * The sheet is a fallback now rather than the primary channel, so it is
 * appended only where the agent did not follow the instruction to describe the
 * character inline. Losing the description entirely is the worse failure, so
 * the bar is deliberately low: a quarter of the distinguishing words is enough
 * to conclude the body is describing this person rather than merely naming
 * them.
 *
 * Measured against the text the sheet would actually print, which is why
 * `castSize` is needed — `castSheet` compacts a description to a per-character
 * budget, and a live record ran to a hundred and fifty words of build, skin,
 * nails and jewellery that the sheet truncates away. Compared against the full
 * record, a prompt reproducing every word the sheet would have emitted still
 * scored below the bar and got the sheet appended anyway.
 *
 * Reads the canonical appearance, not the wardrobe, because a character's
 * clothing changes between scenes and their face does not.
 *
 * Counts only words that tell one person from another. "Medium", "shoulder",
 * "skin", "natural" and "texture" are in every description and every prompt —
 * a medium wide shot with soft neon on someone's skin shares half of a library
 * entry without saying she is blonde — and a frame that merely shared them was
 * judged to describe her, so her sheet was skipped and she rendered as a
 * red-haired stranger. Two distinguishing words are required, not one.
 */
export function describedInline(body: string, character: Character, castSize = 1): boolean {
  return describesAppearance(body, character.name, appearanceFor(character, true, true), castSize);
}

/**
 * The same test for anyone, given the appearance text their sheet would carry.
 *
 * A description that omits a stated complexion is not a description of this
 * person: "a heavyset man in his fifties with a thick gut" shares enough words
 * with a Black man's description to clear the bar while drawing a white one.
 * Those prompts are then caught by `withComplexionInline` rather than by a
 * second, full description — the second mention is what makes a model draw
 * the person twice.
 */
export function describesAppearance(
  body: string,
  name: string,
  appearance: string,
  castSize = 1,
  options: { complexionSuffices?: boolean } = {},
): boolean {
  const words = identityWords(compactForRender(appearance, appearanceBudgetFor(castSize)));
  if (words.length < 3) return false;
  const named = sentencesNaming(body, name);
  const lower = named.toLocaleLowerCase();
  const hits = words.filter((word) => lower.includes(word)).length;
  if (hits >= 2 && hits / words.length >= 0.25) return true;
  // A visual-bible entry runs long, so a quarter of it is a high bar; a prompt
  // that states the person's complexion and something else about them has said
  // the part a viewer reads first, and a second full description would only
  // render him twice.
  if (!options.complexionSuffices || hits < 2) return false;
  const complexion = complexionOf(appearance);
  return hasComplexion(complexion) && conveysComplexion(named, complexion);
}

/** A person the story introduced, as opposed to one pinned from the library. */
export type StoryCharacter = {
  name: string;
  /** Stable identity only: what does not change from scene to scene. */
  identity: string;
};

/** Wording that marks a state that changes over the piece, not a trait. */
const CHANGING_STATE =
  /\b(?:initially|at first|then|before|after|until|later|by segment|which (?:he|she|they) (?:later )?(?:strips?|removes?|takes? off))\b/i;
/**
 * Clothing and nudity: carried by the wardrobe timeline, not by identity.
 *
 * "Wear" as a noun is not dressing anyone — "whisker-wear at the elbows",
 * "shiny at the chest from wear" — and reading it as the verb threw away the
 * whole sentence that said what the man looked like.
 */
const NOT_IDENTITY =
  /(?<!-|\b(?:from|of|with|signs of)\s)\bwears?\b|\b(?:wearing|dressed|clad|naked|nude|undressed|clothing|clothes|garments?|outfit|throughout|segments?|scenes?|at (?:the )?(?:start|finish|end|beginning))\b/i;

/**
 * A sentence that says what someone does rather than what they look like —
 * "Approaches head-on at an unhurried pace", "Plants both hands on her hips",
 * "Does not rush the touch". A planning model writes the role into the bible
 * entry beside the look, and an action appended to every frame the person is
 * in is a future event the frame must not anticipate.
 *
 * Read from how the sentence opens: a third-person verb followed by a
 * direction, an object or an adverb. A plural noun can open an appearance
 * sentence the same way ("Freckles across his nose", "Braids down to her
 * waist"), so the nouns a description leads with are excluded.
 */
const ACTION_OPENING =
  /^(?:does(?:n't|\s+not)\b|(?!(?:eyes|lips|ears|hands|arms|legs|shoulders|cheeks|teeth|brows|eyebrows|lashes|freckles|glasses|spectacles|tattoos|scars|piercings|earrings|braids|dreadlocks|locks|curls|bangs|sideburns|whiskers|wrinkles|muscles|veins|breasts|hips|thighs|nails|knuckles)\b)[a-z]+s\s+(?:up|back|in|out|close|closer|behind|forward|toward|towards|to|both|his|her|their|its|the|a|an|at|with|head-on|around|into|onto|little|slowly|away|off|aside|near|between|across)\b)/i;

/** The parts of one clause that describe the person, minus clothing and nudity. */
function identityPhrases(clause: string): string {
  return clause
    .split(/\s*,\s*/)
    .filter((phrase) => /\p{L}/u.test(phrase) && !NOT_IDENTITY.test(phrase))
    .join(", ");
}

/**
 * The part of a visual-bible description that identifies the person.
 *
 * A bible entry mixes identity with the story's progress — "uncut cock (soft at
 * start, hard by the spooning phase)", "wears nothing throughout segments
 * 1–50" — and often with what the person does in it. Only the identity belongs
 * on every frame; the rest is either a wardrobe state, which the wardrobe
 * timeline carries, or an event a frame must not anticipate. A clause stating
 * skin tone is cut back to the skin itself — "dark espresso-brown skin reads
 * thick and soft under hard light" is lighting direction after the first four
 * words.
 *
 * Each cut is as narrow as its reason. An action is a whole sentence; a state
 * that changes is a whole clause, so an outfit that later comes off never stays
 * behind; a clothing word costs only its own phrase. Cutting the sentence for
 * one clothing word — "…, matte unremarkable clothing that lets his bulk carry
 * the frame" — took "heavyset man over forty, bald head" with it, and the man
 * rendered as whatever the action sentences left.
 */
export function storyIdentity(description: string): string {
  const text = description.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  const clauses = text
    .split(/\s*(?:\.\s+|\.$)\s*/)
    .filter((sentence) => !ACTION_OPENING.test(sentence.trim()))
    // An en dash inside "segments 1–50" is a range, not a clause break.
    .flatMap((sentence) => sentence.split(/\s*(?:;|\u2014|\s\u2013\s)\s*/))
    .map((clause) => clause.trim())
    .filter((clause) => /\p{L}/u.test(clause) && !CHANGING_STATE.test(clause))
    .map(identityPhrases)
    .filter(Boolean)
    .map((clause) => {
      const skin = complexionOf(clause).skin;
      if (!skin) return clause;
      const at = clause.indexOf(skin);
      return at >= 0 ? clause.slice(0, at + skin.length) : clause;
    });
  const identity = clauses.join(", ").replace(/\s*,\s*/g, ", ").replace(/^[,\s]+|[,\s]+$/g, "");
  return keepComplexion(identity, text);
}

/** Visual-bible characters who are not pinned from the library. */
export function storyCharacters(
  bible: { characters: readonly { name: string; description: string }[] } | undefined,
  cast: readonly Pick<Character, "name">[],
): StoryCharacter[] {
  const pinned = new Set(cast.map((c) => c.name.trim().toLocaleLowerCase()));
  return (bible?.characters ?? []).flatMap((person) => {
    const name = person.name.trim();
    if (!name || pinned.has(name.toLocaleLowerCase())) return [];
    const identity = storyIdentity(person.description);
    return identity ? [{ name, identity }] : [];
  });
}

/**
 * The sheet entry for a story character the prompt names but does not describe.
 *
 * Library characters have always had this fallback; a person the story
 * introduced had none, so when the prompt writer described him by name alone
 * the render invented him. Bound to the wardrobe in the same clause, for the
 * same reason the library sheet is.
 */
export function storySheetEntry(
  person: StoryCharacter,
  outfit: string | undefined,
  castSize: number,
): string {
  const appearance = compactAppearance(person.identity, appearanceBudgetFor(castSize));
  return `${person.name}: ${boundAppearance(appearance, outfit?.trim() || undefined)}`;
}

/** Words that name a garment's role rather than the garment. */
const WARDROBE_FILLER = new Set(["and", "with", "the", "her", "his", "matching", "plus", "except", "for", "wearing"]);

/** Share of a wardrobe's distinctive words that appear in `text`. */
function wardrobeCoverage(text: string, wardrobe: string): number {
  const words = [...new Set(wardrobe.toLocaleLowerCase().match(/[a-z]{3,}/g) ?? [])].filter(
    (word) => !WARDROBE_FILLER.has(word),
  );
  if (!words.length) return 1;
  const lower = text.toLocaleLowerCase();
  return words.filter((word) => lower.includes(word)).length / words.length;
}

/**
 * Whether a prompt body already says what somebody is wearing, or that they are bare.
 *
 * `named` is the sentences naming the person; `body` is the whole prompt. A
 * nude state's detail — clothes pooled on the floor, a towel — is usually its
 * own sentence that does not repeat her name, so it is looked for anywhere.
 */
function wardrobeStated(named: string, wardrobe: string, body = named): boolean {
  if (NUDE.test(wardrobe)) return /\b(?:nude|naked|topless|bare)\b/i.test(named);
  const detail = nudeWithDetail(wardrobe);
  if (detail) {
    return /\b(?:nude|naked|topless|bare)\b/i.test(named) && wardrobeCoverage(body, detail) >= 0.5;
  }
  return wardrobeCoverage(named, wardrobe) >= 0.5;
}

/**
 * Sentence appended to an image or video prompt so the render itself carries
 * the description, not just the plan.
 *
 * Uses the render-facing cast sheet, which withholds the facial description
 * from characters that have a reference photo.
 *
 * `body` is the prompt this will be appended to. A character it already
 * describes is skipped: appending the sheet as well is the second mention that
 * makes the model draw them twice.
 */
export function castPromptSuffix(
  cast: readonly Character[],
  wardrobeAt?: Record<string, string>,
  options: SheetOptions = {},
  body?: string,
): string {
  const missing = body ? cast.filter((c) => !describedInline(body, c, cast.length)) : cast;
  const wardrobe = wardrobeAt;
  const sheet = castSheet(missing, true, wardrobe, options);
  return `${sheet ? ` Character continuity — ${sheet}` : ""}${unstatedWardrobe(body, cast, missing, wardrobe)}`;
}

/**
 * Wardrobe for the people whose appearance is already in the prompt.
 *
 * The sheet carries the wardrobe along with the description, so skipping it for
 * someone the body describes also skipped what she is wearing. A frame that
 * names no clothing at all, on a prompt that says "explicit content", is
 * drawn with none. The description is not repeated — that is the second mention
 * that makes the model draw her twice — only the one sentence the body left out.
 */
function unstatedWardrobe(
  body: string | undefined,
  cast: readonly Character[],
  missing: readonly Character[],
  wardrobeAt: Record<string, string> | undefined,
): string {
  if (!body) return "";
  const sentences = cast
    .filter((c) => !missing.includes(c))
    .flatMap((c) => {
      const outfit = (wardrobeAt?.[c.id] ?? c.wardrobe)?.trim().replace(/\s+/g, " ");
      if (!outfit || wardrobeStated(sentencesNaming(body, c.name), outfit, body)) return [];
      return [wardrobeSentence(c.name, outfit)];
    });
  return sentences.length ? ` Wardrobe continuity — ${sentences.join(" ")}` : "";
}

/**
 * Name every library character an edit prompt leaves unnamed.
 *
 * An edit prompt carries no appended character sheet — it describes what
 * changes, not who everyone is — so a person is named only if the model wrote
 * the name. Scene 1's came back as "a middle-aged blonde woman", and with the
 * character LoRA keyed to the name and no trigger words configured, nothing
 * else in the end-frame render would have named her. The name is stated right
 * after the edit's opening sentence, where it also gives "the named
 * characters" in the template someone to refer to.
 */
export function withCastNamed(prompt: string, names: readonly string[]): string {
  const text = prompt.trim();
  if (!text || text.startsWith("{")) return prompt;
  const missing = [...new Set(names.map((name) => name.trim()).filter(Boolean))].filter((name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return !new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "iu").test(text);
  });
  if (!missing.length) return prompt;
  const list = missing.length === 1
    ? missing[0]
    : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  const sentence = names.length === 1
    ? `The person in this frame is ${list}.`
    : `The people in this frame include ${list}.`;
  const firstEnd = text.search(/[.!?](?:\s|$)/);
  return firstEnd < 0
    ? `${text} ${sentence}`
    : `${text.slice(0, firstEnd + 1)} ${sentence}${text.slice(firstEnd + 1)}`;
}

/**
 * The video-prompt equivalent: names and one preservation instruction.
 *
 * A clip is rendered from its start frame, which already fixes every face,
 * garment and lighting choice the sheet would describe. Repeating the sheet
 * here spends the prompt on appearance the model can already see, at the cost
 * of the motion description it cannot — both LTX and Wan warn against it — and
 * a second textual description of a subject already present in the image is how
 * a clip ends up rendering that subject twice.
 */
export function castContinuityClause(
  cast: readonly Character[],
  wardrobeChange = "",
): string {
  if (cast.length === 0) return "";
  const names = cast.map((c) => c.name).join(", ");
  // A scene that depicts a costume change must not also be told to hold the
  // wardrobe still; the two instructions cannot both be obeyed.
  if (wardrobeChange) {
    return (
      ` The start frame fixes how ${names} look. Keep face, hair and lighting unchanged.` +
      wardrobeChange
    );
  }
  return (
    ` The start frame fixes how ${names} look. Keep face, hair, wardrobe and lighting ` +
    "unchanged throughout."
  );
}

/**
 * Character-specific traits to suppress, merged into a negative prompt.
 *
 * `existing` is the negative prompt the terms are about to be appended to.
 * Terms already in it are dropped: two cast members can share a suppression, and
 * a model that echoed the list despite being told not to would otherwise have it
 * repeated back. A negative prompt is a weighted list, so a duplicated term is
 * not merely untidy — it doubles that term's pull on the render.
 */
export function castNegativeSuffix(cast: readonly Character[], existing = ""): string {
  const present = existing.toLowerCase();
  const seen = new Set<string>();
  const terms: string[] = [];

  for (const character of cast) {
    for (const raw of (character.negativePrompt ?? "").split(",")) {
      const term = raw.trim();
      if (!term) continue;
      const key = term.toLowerCase();
      if (seen.has(key) || present.includes(key)) continue;
      seen.add(key);
      terms.push(term);
    }
  }

  return terms.length ? `, ${terms.join(", ")}` : "";
}
