import {
  castContinuityClause,
  castPromptSuffix,
  describedInline,
  describesAppearance,
  storyCharacters,
  storySheetEntry,
  type StoryCharacter,
} from "@/lib/agents/cast";
import {
  complexionOf,
  complexionPhrase,
  complexionStatedFor,
  hasComplexion,
  sentencesNamingPerson,
  withComplexionBesideName,
} from "@/lib/agents/identity";
import { describingSentences } from "@/lib/agents/frame-contract";
import { countWords, splitSentences } from "@/lib/agents/media-prompt-spec";
import { frameCast, charactersInScene } from "@/lib/agents/scene-cast";
import {
  isNudeState,
  othersInFrame,
  othersWardrobeSuffix,
  renderedOutfit,
  wardrobeChangeClause,
  wordsCovered,
} from "@/lib/agents/wardrobe";
import { isTightShot } from "@/lib/media/seam";
import type { Character } from "@/lib/schemas/character";
import type { Scene } from "@/lib/schemas/storyboard";
import type { SceneWardrobe } from "@/lib/schemas/wardrobe";

type Bible = { characters: readonly { name: string; description: string }[] };

const CHARACTER_MARKER = " Character continuity — ";
const WARDROBE_MARKER = " Wardrobe continuity — ";

/** A person's reflection, as opposed to light glancing off chrome. */
const PERSON_REFLECTION =
  /\b(?:(?:her|his|their|its)\s+(?:own\s+)?(?:mirror(?:ed)?\s+)?reflection|mirror(?:'s|\u2019s)?\s+reflect(?:ion|ed\s+(?:face|figure|image|body|self))|reflection\s+of\s+(?:her|him|them)|reflected\s+(?:face|figure|image|body|self))\b/i;
const MIRROR_CLAUSE = /\bThe mirror shows [^.]*own reflection|\bEvery reflection appears inside the mirror's glass/;
const HEADCOUNT_SENTENCE = /\bExactly [^.]*\bin frame\b[^.]*\./i;

/**
 * Say that a person's mirror reflection is them.
 *
 * Krea read "her face and its mirror reflection" beside "Exactly one person is
 * in frame" as a second woman: standing in the room with no mirror around her,
 * in a different top, both holding the same box. Stated positively, because an
 * encoder has no operator for "not a second person", and placed after the
 * headcount it qualifies. Only where a mirror is in the prompt at all, so a
 * lamp's reflection in a window is left alone.
 */
function withMirrorReflection(body: string, owner: string | undefined): string {
  if (MIRROR_CLAUSE.test(body) || !/\bmirror/i.test(body)) return body;
  const names = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}['\u2019]s\\s+(?:own\\s+)?reflection\\b`, "u");
  if (!PERSON_REFLECTION.test(body) && !(owner && names(owner).test(body))) return body;
  const clause = owner
    ? ` The mirror shows ${owner}'s own reflection, mirror-reversed inside the glass and bounded by the mirror's frame, with the same face, hair and clothing as ${owner}.`
    : " Every reflection appears inside the mirror's glass, bounded by its frame, and shows the person in front of it mirror-reversed with the same face, hair and clothing.";
  const headcount = HEADCOUNT_SENTENCE.exec(body);
  if (!headcount) return `${body.trimEnd()}${clause}`;
  const at = headcount.index + headcount[0].length;
  return `${body.slice(0, at)}${clause}${body.slice(at)}`;
}

/** What makes an outfit. A belt or a button is detail a sentence may leave out. */
const GARMENT =
  /\b(?:bras?|bikinis?|swimsuits?|lingerie|corsets?|bodysuits?|camisoles?|tops?(?!\s+of)|tanks?|tees?|t-?shirts?|shirts?|blouses?|polos?|henleys?|dress(?:es)?|gowns?|robes?|jackets?|coats?|blazers?|suits?|sweaters?|jumpers?|hoodies?|cardigans?|vests?|waistcoats?|aprons?|uniforms?|overalls|jumpsuits?|trousers|pants|jeans|slacks|chinos|leggings|shorts|skirts?|briefs|boxers|panties|thongs?|underwear|shoes|sneakers|trainers|boots|sandals|heels|loafers|slippers|socks|stockings|hats?|caps?|gloves?|scar(?:f|ves)|ties?|masks?|hoods?)\b/gi;
const COLOUR =
  /\b(?:black|white|gr[ae]y|red|crimson|blue|navy|green|yellow|purple|pink|orange|brown|tan|cream|beige|khaki|olive|charcoal|maroon|burgundy|gold(?:en)?|silver|teal|ivory|turquoise)\b/gi;
/** The state a garment is in, which a scene changes as readily as the garment. */
const STATE =
  /\b(?:open|unbuttoned|undone|lowered|loosened|unzipped|unfastened|torn|ripped|wet|soaked|stained|muddy|bloody|off|down|aside|bare|exposed)\b/gi;

const wordsMatching = (text: string, pattern: RegExp): string[] =>
  [...text.matchAll(pattern)].map((match) => match[0].toLocaleLowerCase());

/** Each garment with the colours written in front of it, so "a Black man in white trousers" is not black trousers. */
function garmentsIn(text: string): { name: string; colours: string[] }[] {
  return [...text.matchAll(GARMENT)].map((match) => ({
    name: match[0].toLocaleLowerCase().replace(/s$/, ""),
    colours: wordsMatching(text.slice(0, match.index).split(/[,;.()]|\band\b/i).at(-1)!.split(/\s+/).slice(-6).join(" "), COLOUR),
  }));
}

/** Whether what is said of someone already gives this outfit, and nothing that is not in it. */
function statesOutfit(said: string, outfit: string): boolean {
  const wanted = garmentsIn(outfit);
  const worn = garmentsIn(said);
  const includesAll = (from: readonly string[], all: readonly string[]) => all.every((word) => from.includes(word));
  return wanted.length > 0 && wordsCovered(said, outfit) >= 0.6 &&
    wanted.every(({ name, colours }) => worn.some((garment) =>
      garment.name === name && includesAll(garment.colours, colours))) &&
    worn.every(({ name }) => wanted.some((garment) => garment.name === name)) &&
    includesAll(wordsMatching(said, COLOUR), wordsMatching(outfit, COLOUR)) &&
    includesAll(wordsMatching(said, STATE), wordsMatching(outfit, STATE));
}

/**
 * The outfits the prompt's own sentence about the person does not already state.
 *
 * Appended clothing was a third to a half of some prompts and mostly repeated
 * the prose, so on a prompt over its limit it is the first thing to go. "Already
 * states" is strict on what a costume change would alter: every garment and
 * colour has to be in the sentence and no other garment may be, or a change made
 * later would leave the old outfit in the prose with nothing to correct it.
 */
function unrepeatedOutfits(
  body: string,
  others: Readonly<Record<string, string>>,
  people: readonly string[],
): Record<string, string> {
  const sentences = splitSentences(body);
  return Object.fromEntries(Object.entries(others).filter(([subject, outfit]) => {
    if (!outfit.trim() || isNudeState(outfit)) return true;
    return !statesOutfit(describingSentences(sentences, subject, people).join(" "), renderedOutfit(outfit));
  }));
}

/**
 * Everything appended to one keyframe prompt for the people in it.
 *
 * Library cast get their sheet, story characters (people the visual bible
 * introduced) get the same fallback, and anyone whose description states a skin
 * tone or ethnicity the prompt left out has it stated beside their name. One
 * function for the prompt writer, the stored-prompt rebuild and the
 * deterministic builder, so the three cannot disagree about what a prompt
 * should end with — the rebuild compares against exactly this.
 */
export function composeFrameCast(args: {
  body: string;
  cast: readonly Character[];
  wardrobeAt?: Record<string, string>;
  options: { faceVisible?: boolean; tightShot?: boolean };
  story: readonly StoryCharacter[];
  /** This frame's visibility list; undefined means "whoever the body names". */
  visible?: readonly string[];
  /** Outfits of non-library people in this frame, already narrowed to it. */
  others: Record<string, string>;
  /** Leave out clothing the body already states, for a prompt over its word limit. */
  compact?: boolean;
}): string {
  const { cast, story, visible } = args;
  // A structured (Fibo JSON) prompt is composed exactly as it always was:
  // nothing new is inserted into it or appended after it, which would leave
  // text outside the JSON and fail to parse at render time.
  if (args.body.trimStart().startsWith("{")) {
    return `${args.body}${castPromptSuffix(cast, args.wardrobeAt, args.options, args.body)}` +
      othersWardrobeSuffix(args.others, args.body);
  }
  const pinned = new Set(cast.map((c) => c.name.trim().toLocaleLowerCase()));
  const named = (name: string) => sentencesNamingPerson(args.body, name).length > 0;
  const storyHere = story.filter((person) =>
    !pinned.has(person.name.toLocaleLowerCase()) &&
    (visible === undefined || visible.some((v) => v.toLocaleLowerCase() === person.name.toLocaleLowerCase())) &&
    named(person.name));
  const castSize = Math.max(1, cast.length + storyHere.length);
  const present = visible ?? [...cast.map((c) => c.name), ...storyHere.map((p) => p.name)].filter(named);

  // Complexion first, beside the name, for everyone the body already describes.
  // Someone it does not describe gets the whole sheet, which carries it. Where
  // the only mentions are possessive ("Leroy's forearm") there is no grammatical
  // place beside the name, so a one-line entry in the sheet carries it instead.
  let body = withMirrorReflection(args.body, present.length === 1 ? present[0]!.trim() : undefined);
  const complexionNotes: string[] = [];
  const stateComplexion = (name: string, complexion: ReturnType<typeof complexionOf>) => {
    const next = withComplexionBesideName(body, name, complexion);
    const phrase = complexionPhrase(complexion);
    if (next === body && phrase && !complexionStatedFor(body, name, complexion)) {
      complexionNotes.push(`${name}: ${phrase}.`);
    }
    body = next;
  };
  for (const person of cast) {
    const complexion = complexionOf(`${person.description} ${person.facialDescription ?? ""}`);
    // Judged at the library's own cast size — the one `castPromptSuffix` uses to
    // decide whether to append the sheet — so a person is never "described"
    // for one decision and "not described" for the other, and left with neither.
    if (hasComplexion(complexion) && named(person.name) && describedInline(body, person, cast.length)) {
      stateComplexion(person.name, complexion);
    }
  }
  for (const person of storyHere) {
    const complexion = complexionOf(person.identity);
    if (hasComplexion(complexion) &&
      describesAppearance(body, person.name, person.identity, castSize, { complexionSuffices: true })) {
      stateComplexion(person.name, complexion);
    }
  }

  // Read from the finished body: recomposing a stored prompt starts from it.
  const others = args.compact
    ? unrepeatedOutfits(body, args.others,
        [...new Set([...cast.map((c) => c.name), ...story.map((p) => p.name), ...Object.keys(args.others)])])
    : args.others;
  const library = castPromptSuffix(cast, args.wardrobeAt, args.options, body);
  const outfitOf = (name: string) => Object.entries(others)
    .find(([subject]) => subject.toLocaleLowerCase() === name.toLocaleLowerCase())?.[1];
  const undescribed = storyHere.filter((person) =>
    !describesAppearance(body, person.name, person.identity, castSize, { complexionSuffices: true }));
  const storySheet = [
    ...undescribed.map((person) => storySheetEntry(person, outfitOf(person.name), castSize)),
    ...complexionNotes,
  ].join(" ");
  const covered = new Set(undescribed.map((person) => person.name.toLocaleLowerCase()));
  const remaining = Object.fromEntries(Object.entries(others)
    .filter(([subject]) => !covered.has(subject.toLocaleLowerCase())));

  return `${body}${mergeCharacterSheets(library, storySheet)}${othersWardrobeSuffix(remaining, body)}`;
}

/**
 * The same text within a word limit: in full where it fits, otherwise without
 * the clothing the prompt already states.
 */
export function composeFrameCastWithin(
  args: Omit<Parameters<typeof composeFrameCast>[0], "compact">,
  limit: (text: string) => number,
): string {
  const full = composeFrameCast(args);
  return countWords(full) <= limit(full) ? full : composeFrameCast({ ...args, compact: true });
}

/** One "Character continuity" block, however many kinds of people are in it. */
function mergeCharacterSheets(library: string, storySheet: string): string {
  if (!storySheet) return library;
  if (!library.startsWith(CHARACTER_MARKER)) return `${CHARACTER_MARKER}${storySheet}${library}`;
  const wardrobeAt = library.indexOf(WARDROBE_MARKER);
  return wardrobeAt < 0
    ? `${library} ${storySheet}`
    : `${library.slice(0, wardrobeAt)} ${storySheet}${library.slice(wardrobeAt)}`;
}

/**
 * Rebuild the parts of a stored prompt that were appended rather than written.
 *
 * The cast sheet, the wardrobe line and the clip's continuity clause are all
 * derived from the cast and the wardrobe timeline, so they can be recomputed
 * from scratch and swapped in — no model, no regeneration. That is what makes a
 * costume change applied after the prompts were written a mechanical repair
 * rather than a rewrite. The one edit inside the written text is a stated skin
 * tone or ethnicity placed beside a name the text describes without it, which
 * only ever adds words.
 *
 * Shared so the screen that offers the repair decides it is needed by the same
 * comparison the repair itself performs.
 */
export function rebuiltPrompts(
  scene: Scene,
  cast: readonly Character[],
  wardrobe: SceneWardrobe | undefined,
  bible?: Bible,
): { startFramePrompt: string; endFramePrompt: string; videoPromptSegment: string } {
  const sceneCast = charactersInScene(scene, cast);
  const story = storyCharacters(bible, cast);
  return {
    startFramePrompt: withCastSheet(
      scene.prompts.startFramePrompt,
      sceneCast,
      wardrobe?.start,
      wardrobe?.othersStart,
      scene,
      "start",
      story,
    ),
    endFramePrompt: withCastSheet(
      scene.prompts.endFramePrompt,
      sceneCast,
      wardrobe?.end,
      wardrobe?.othersEnd,
      scene,
      "end",
      story,
    ),
    videoPromptSegment: withVideoCastClause(
      scene.prompts.videoPromptSegment,
      sceneCast,
      wardrobeChangeClause(
        wardrobe?.within ?? [],
        sceneCast,
        wardrobe?.start ?? {},
        wardrobe?.othersStart ?? {},
      ),
    ),
  };
}

/** Whether any appended text on this scene no longer matches the cast or wardrobe. */
export function sheetIsStale(
  scene: Scene,
  cast: readonly Character[],
  wardrobe: SceneWardrobe | undefined,
  bible?: Bible,
): boolean {
  const next = rebuiltPrompts(scene, cast, wardrobe, bible);
  return (
    next.startFramePrompt !== scene.prompts.startFramePrompt ||
    next.endFramePrompt !== scene.prompts.endFramePrompt ||
    next.videoPromptSegment !== scene.prompts.videoPromptSegment
  );
}

function withCastSheet(
  prompt: string,
  sceneCast: readonly Character[],
  wardrobeAt: Record<string, string> | undefined,
  others: Record<string, string> | undefined,
  scene: Scene,
  frame: "start" | "end",
  story: readonly StoryCharacter[] = [],
): string {
  const cut = prompt.indexOf(CHARACTER_MARKER);
  const body = cut >= 0 ? prompt.slice(0, cut) : stripOthers(prompt);
  const options = {
    faceVisible: scene.subjectFaceVisible !== false,
    tightShot: isTightShot(body),
  };
  const selected = frameCast(scene, frame, body, sceneCast);
  const visible = scene.frameVisibility?.[frame];
  const outfits = visible === undefined ? othersInFrame(body, others ?? {}) :
    Object.fromEntries(Object.entries(others ?? {}).filter(([name]) => visible.includes(name)));
  const args = { body, cast: selected, wardrobeAt, options, story, visible, others: outfits };
  // A prompt written over its limit was stored without the clothing its prose
  // already states. That is current, not stale: nothing it left out is missing.
  if (composeFrameCast({ ...args, compact: true }) === prompt) return prompt;
  return composeFrameCastWithin(args, () => scene.prompts.imagePromptCeiling ?? Infinity);
}

function stripOthers(prompt: string): string {
  const cut = prompt.indexOf(WARDROBE_MARKER);
  return cut >= 0 ? prompt.slice(0, cut) : prompt;
}

/**
 * Two markers because the format changed: prompts written before the clip
 * stopped re-describing the cast end with the full sheet, later ones with the
 * short preservation clause.
 */
function withVideoCastClause(
  prompt: string,
  sceneCast: readonly Character[],
  change: string,
): string {
  const markers = [" Character continuity — ", " The start frame fixes how "];
  let body = prompt;
  for (const marker of markers) {
    const cut = body.indexOf(marker);
    if (cut >= 0) body = body.slice(0, cut);
  }
  return `${body}${castContinuityClause(sceneCast, change)}`;
}
