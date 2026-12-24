import type { Project } from "@/lib/schemas/project";
import type { Character } from "@/lib/schemas/character";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import type { SceneWardrobe, WardrobeChange } from "@/lib/schemas/wardrobe";
import { wardrobeKeyOf } from "@/lib/schemas/wardrobe";
import { isContinuousTake } from "@/lib/agents/continuity";
import { charactersInScene } from "@/lib/agents/scene-cast";

/** Wording that says a description is about a change of clothes, not a standing outfit. */
const OUTFIT_CHANGES =
  /\b(?:initially|at first|removes?|strips?|undress\w*|takes? off|then|later|until|by segment|naked|nude)\b/i;

/**
 * What the visual bible says people who are not in the cast wear.
 *
 * The bible is the project's continuity guide and states a patron's clothing
 * once, but only the storyboard's declared changes ever reached the timeline,
 * so an unnamed man's outfit was in no frame unless the model chose to repeat
 * it — and the model, told to be concise, did not. A man left undescribed
 * beside a bare woman, in a prompt that says "explicit", is drawn bare.
 *
 * Only a standing outfit is taken. A description that walks through a change
 * ("wearing sweatpants initially; he removes them") is left to the storyboard's
 * own declared changes, because pinning the first outfit for the whole piece
 * would dress him in the scene where he is meant to be naked.
 */
/** A garment, as opposed to jewellery or an accessory, which is not an outfit. */
const GARMENT_WORD =
  /\b(?:shirt|t-?shirt|tee|polo|henley|blouse|top|tank|jacket|coat|blazer|suit|sweater|jumper|hoodie|cardigan|vest|dress|sundress|gown|skirt|trousers|pants|slacks|chinos|jeans|denim|shorts|leggings|scrubs|overalls|uniform|robe|jumpsuit|tunic|button-?(?:up|down)|bra|panties|briefs|boxers|lingerie|pajamas?|pyjamas?|apron|kilt|swimsuit|bikini|trunks)\b/i;

/**
 * What stays on a body that is otherwise bare: a mask, a hood, a collar.
 *
 * Not an outfit, so `GARMENT_WORD` rightly ignores it, and a description that
 * also says the man is naked reads as a change of clothes. Between the two, a
 * man "naked but for a plain black leather mask" lost the mask everywhere: six
 * frames of one live project named him and never said it, and the mask the
 * concept required came out missing in render after render.
 */
const KEPT_ON =
  /\b(?:masks?|hoods?|balaclavas?|blindfolds?|veils?|helmets?|goggles|collars?|harness(?:es)?|cuffs|gloves?)\b/i;
/** The description says this is all he wears. */
const NOTHING_ELSE =
  /\b(?:naked|nude|no other (?:clothing|clothes|garments?)|nothing (?:else|but)|wears nothing)\b/i;
/**
 * A change of state, narrower than `OUTFIT_CHANGES`: "then" and a "strip" of
 * cloth are not someone undressing, and a mask that never comes off is not a
 * change at all.
 */
const ACCESSORY_CHANGES = /\b(?:initially|at first|removes?|takes? off|undress\w*|later|until|by segment)\b/i;

/** Only things that stay on a bare body: no garment among them. */
export function keptOnOnly(text: string): boolean {
  return KEPT_ON.test(text) && !GARMENT_WORD.test(text);
}

export function outfitsFromBible(
  bible: { characters: readonly { name: string; description: string }[] } | undefined,
  cast: readonly Character[],
): Record<string, string> {
  const pinned = new Set(cast.map((c) => c.name.trim().toLocaleLowerCase()));
  const outfits: Record<string, string> = {};
  for (const character of bible?.characters ?? []) {
    const name = character.name.trim();
    if (!name || pinned.has(name.toLocaleLowerCase())) continue;
    const openingDescription = character.description.replace(
      /\s+which\s+(?:he|she|they)\s+(?:later\s+)?(?:removes?|strips?|takes? off)\b[\s\S]*/i, "",
    );
    const worn = /\b(?:wears?|wearing|dressed in|clad in)\s+([^.;]+)/i.exec(openingDescription);
    const outfit = worn?.[1]?.trim().replace(/[,\s]+$/, "");
    // Bare but for what stays on: a nude state with that detail, which the
    // timeline carries and a card's "naked" does not overwrite.
    if (outfit && keptOnOnly(outfit) && NOTHING_ELSE.test(character.description) &&
        !ACCESSORY_CHANGES.test(openingDescription)) {
      outfits[name] = `nude, ${outfit}`;
      continue;
    }
    if (OUTFIT_CHANGES.test(openingDescription)) continue;
    if (!outfit || isNudeState(outfit) || !GARMENT_WORD.test(outfit)) continue;
    // "Dressed in a gold chain" is nudity with jewellery, and "no shirt" is
    // an absence a text encoder reads as a shirt.
    if (/\b(?:bare|shirtless|topless|nothing)\b|\bno\s+(?:shirt|top|pants|trousers|clothes)\b/i.test(outfit)) {
      continue;
    }
    outfits[name] = outfit;
  }
  return outfits;
}

function subjectWords(subject: string): string[] {
  return subject
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !SUBJECT_STOP_WORDS.has(word));
}

/** The existing label for the same person, however the prompt phrases them. */
function sameSubjectKey(keys: readonly string[], subject: string): string | undefined {
  const wanted = subjectWords(subject);
  if (!wanted.length) return undefined;
  return keys.find((key) => {
    const known = subjectWords(key);
    return (
      known.length > 0 &&
      (known.every((word) => wanted.includes(word)) || wanted.every((word) => known.includes(word)))
    );
  });
}

type TimelineScene = {
  id: string;
  visualDescription?: string;
  actionDescription?: string;
  continuityNotes?: string[];
};

/** Whether a sentence of the card says this subject is unclothed. */
function cardUndresses(scene: TimelineScene, subject: string): boolean {
  const words = subjectWords(subject);
  if (!words.length) return false;
  const text = [scene.visualDescription, scene.actionDescription, ...(scene.continuityNotes ?? [])]
    .filter(Boolean)
    .join(" ");
  return text
    .split(/(?<=[.!?])\s+/)
    .some(
      (sentence) =>
        NUDITY_STATE.test(sentence) &&
        words.every((word) => sentence.toLocaleLowerCase().includes(word)),
    );
}

/**
 * Resolve what each character wears at each end of every scene.
 *
 * Wardrobe is a timeline rather than a constant: the effective outfit for a
 * scene is the last change at or before it, which is how costume continuity
 * actually works. A `between` change is already done when the scene opens; a
 * `within` change is depicted, so that one scene has a different outfit at each
 * end and the clip renders the act of changing.
 *
 * Scenes must be supplied in running order — the walk carries state forward, so
 * a change in scene 7 has no way to reach scene 9 if 8 is missing from the
 * sequence.
 */
export function wardrobeTimeline(
  project: Project,
  scenes: readonly TimelineScene[],
  cast: readonly Character[],
  bible?: { characters: readonly { name: string; description: string }[] },
): Map<string, SceneWardrobe> {
  const current: Record<string, string> = {};
  for (const character of cast) {
    const wardrobe = wardrobeOf(project, character);
    if (wardrobe) current[character.id] = wardrobe;
  }
  // Unnamed people start from what the visual bible says they wear, and from
  // then on it is carried like anyone else's.
  const others: Record<string, string> = outfitsFromBible(bible, cast);

  const byId = new Map(cast.map((c) => [c.id, c] as const));
  const timeline = new Map<string, SceneWardrobe>();

  for (const scene of scenes) {
    // A card that says somebody is bare outranks the standing outfit, and the
    // state carries forward like any other change.
    for (const key of Object.keys(others)) {
      if (!isNudeState(others[key]!) && cardUndresses(scene, key)) others[key] = "nude";
    }
    const changes = (project.wardrobeChanges?.[scene.id] ?? []).filter(
      (c) => !c.characterId || byId.has(c.characterId),
    );
    const start = { ...current };
    const othersStart = { ...others };
    const within: WardrobeChange[] = [];

    for (const change of changes) {
      const wardrobe = change.wardrobe.trim();
      if (!wardrobe) continue;
      const target = change.characterId ? current : others;
      const opening = change.characterId ? start : othersStart;
      // The same man is "the large black man" in one place and "Large Black Man"
      // in another; two labels would put two outfits on him.
      const key = change.characterId
        ? change.characterId
        : (sameSubjectKey(Object.keys(others), change.subject!) ?? change.subject!.trim());

      if (change.mode === "within") {
        within.push(change);
      } else {
        // Already changed by the time the scene opens, so both frames wear it.
        opening[key] = wardrobe;
      }
      target[key] = wardrobe;
    }

    timeline.set(scene.id, {
      start,
      end: { ...current },
      othersStart,
      othersEnd: { ...others },
      within,
    });
  }

  return timeline;
}

export function frameWardrobeByName(
  wardrobe: SceneWardrobe | undefined,
  frame: "start" | "end",
  cast: readonly Character[],
  visibleNames?: readonly string[],
): Record<string, string> {
  const outfits = {
    ...(frame === "start" ? wardrobe?.othersStart : wardrobe?.othersEnd),
    ...Object.fromEntries(cast.flatMap((person) => {
      const outfit = wardrobe?.[frame][person.id] ?? person.wardrobe;
      return outfit ? [[person.name, outfit]] : [];
    })),
  };
  return Object.fromEntries(Object.entries(outfits).filter(([name]) =>
    visibleNames === undefined || visibleNames.some((visible) => visible.toLowerCase() === name.toLowerCase())));
}

/**
 * Garments stated as absences, rewritten as the thing to draw instead.
 *
 * A text encoder has no operator for "no" — the project already knows this
 * about negative prompts and states it in `negative-prompt.ts`, but a wardrobe
 * string carrying "no shirt" goes into the *positive* prompt, where the same
 * rule applies and nobody was applying it. "black silk trousers, no shirt"
 * embeds `shirt`, and the render duly produced a man in a maroon polo. Worse,
 * the invented garment then travelled: the next frame, conditioned on that one,
 * put the maroon shirt on a different character entirely.
 *
 * An absence is only bare skin when nothing else covers that part of the body.
 * "Only the blue bikini — no shirt" became "bare chest", which told the image
 * model a woman in a bikini top was topless. Where another garment covers the
 * area, the absence is simply dropped: the garment already says what is worn.
 *
 * Render prompts only. The stored wardrobe keeps the wording a person wrote.
 */
const COVERS_UPPER =
  /\b(?:bras?|bralettes?|bikini tops?|bikinis?(?!\s+(?:bottoms?|briefs|pants))|swimsuits?|one-pieces?|leotards?|lingerie|corsets?|bustiers?|bodysuits?|teddy|camisoles?|crop tops?|tube tops?|tank tops?|tanks?|tops?|tees?|t-?shirts?|shirts?|blouses?|polos?|henleys?|sweaters?|jumpers?|hoodies?|sweatshirts?|dress(?:es)?|sundress(?:es)?|gowns?|halters?|bodices?|tunics?|jumpsuits?|overalls|pajamas?|pyjamas?|uniforms?)\b/i;
const COVERS_LOWER =
  /\b(?:trousers|pants|jeans|slacks|chinos|joggers|sweatpants|leggings|tights|shorts|skirts?|kilts?|sarongs?|dress(?:es)?|sundress(?:es)?|gowns?|bikinis?(?!\s+tops?)|bikini bottoms?|swimsuits?|swim trunks|one-pieces?|leotards?|bodysuits?|jumpsuits?|overalls|boxers|briefs|panties|knickers|thongs?|g-strings?|underwear|pajamas?|pyjamas?|uniforms?)\b/i;
const COVERS_FEET =
  /\b(?:shoes|sneakers|trainers|boots|sandals|flip-?flops|heels|stilettos|pumps|flats|loafers|slippers|clogs|mules|moccasins|socks|stockings)\b/i;

const NEGATED_GARMENTS: ReadonlyArray<readonly [RegExp, string, RegExp?]> = [
  [/\bno (?:shirt|top|upper garments?)\b/gi, "bare chest", COVERS_UPPER],
  [/\bshirtless\b/gi, "bare chest"],
  [/\bno (?:bra|brassiere)\b/gi, "bare breasts", COVERS_UPPER],
  [/\bno (?:briefs|panties|knickers|underwear|undergarments)\b/gi, "bare hips", COVERS_LOWER],
  [/\bno (?:shoes|footwear|socks)\b/gi, "bare feet", COVERS_FEET],
  [/\bno other (?:garments?|clothing|clothes)\b/gi, "and nothing else"],
];

/** Every "no X" or "without X" phrase, which names a garment without anyone wearing it. */
const ABSENCE = /\b(?:no|without)\s+(?:other\s+)?[\w-]+(?:\s+(?:tops?|bottoms?|garments?|up))?/gi;

/** A missing part with a one-word positive. */
const NEGATED_FEATURES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\s*,?\s*\b(?:with\s+)?(?:no|without)\s+sleeves\b/gi, ", sleeveless"],
  [/\s*,?\s*\b(?:with\s+)?(?:no|without)\s+straps\b/gi, ", strapless"],
  [/\s*,?\s*\b(?:with\s+)?(?:no|without)\s+(?:a\s+)?back\b/gi, ", backless"],
];

/**
 * A feature stated as missing, mid-description: "with no eye holes", ", no
 * stitching and no ornament". Not one that opens the string, which is the
 * whole state ("no shoes" has its own replacement above).
 */
const FEATURE_ABSENCE =
  /(?:(?:\s*,\s*|\s+)(?:(?:and|or)\s+)?(?:with\s+no|without(?:\s+any)?)|(?:\s*,\s*|\s+(?:and|or)\s+)no)\s+[a-z][\w'-]*(?:\s+(?!and\b|or\b|with\b|but\b|no\b)[a-z][\w'-]*){0,2}/gi;

export function positiveGarments(wardrobe: string): string {
  const worn = wardrobe.replace(ABSENCE, " ");
  let text = wardrobe;
  for (const [pattern, replacement, covered] of NEGATED_GARMENTS) {
    text = text.replace(pattern, covered?.test(worn) ? "" : replacement);
  }
  for (const [pattern, replacement] of NEGATED_FEATURES) text = text.replace(pattern, replacement);
  // Any absence still standing names a feature the garment does not have, and
  // the encoder draws what it names: "cut smooth over the eyes with no eye
  // holes" came back with eye holes. What it is made of stays; what it lacks goes.
  const withoutAbsences = text.replace(FEATURE_ABSENCE, "");
  if (withoutAbsences.trim()) text = withoutAbsences;
  return text
    .replace(/,\s*and nothing else/gi, " and nothing else")
    // Dropped absences leave their separators behind: ", ," and "— ,".
    .replace(/(?:\s*,\s*){2,}/g, ", ")
    .replace(/([—–])\s*,\s*/g, "$1 ")
    .replace(/\s*,\s*([—–])/g, " $1")
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/(?:\s*[—–]\s*){2,}/g, " — ")
    .replace(/^[,\s—–]+|[,\s—–]+$/g, "")
    .trim();
}

/** Words naming something worn, or the state of being without it. */
const WORN_WORD =
  /\b(?:masks?|hoods?|balaclavas?|blindfolds?|veils?|helmets?|goggles|collars?|harness(?:es)?|cuffs|bikinis?|swim\w*|one-pieces?|bras?|bralettes?|lingerie|corsets?|bustiers?|bodysuits?|leotards?|teddy|camisoles?|tops?|tanks?|tees?|t-?shirts?|shirts?|blouses?|polos?|henleys?|dress(?:es)?|sundress(?:es)?|gowns?|robes?|jackets?|coats?|blazers?|sweaters?|jumpers?|hoodies?|sweatshirts?|cardigans?|vests?|bodices?|halters?|tunics?|uniforms?|jumpsuits?|overalls|pajamas?|pyjamas?|trousers|pants|jeans|slacks|chinos|joggers|sweatpants|leggings|tights|stockings|shorts|skirts?|kilts?|sarongs?|briefs|panties|knickers|thongs?|g-strings?|boxers|underwear|bottoms?|shoes|sneakers|trainers|boots|sandals|flip-?flops|heels|loafers|slippers|socks|hats?|caps?|beanies?|headbands?|bandanas?|scarf|scarves|gloves|belts?|ties?|jewell?ery|necklaces?|earrings?|bracelets?|rings?|watch(?:es)?|sunglasses|glasses|towels?|cover-ups?|straps?|fabric|cloth(?:es|ing)?|garments?|outfit|nothing|nude|naked|topless|shirtless|barefoot|bare[-\s](?:feet|chest(?:ed)?|breasts?|breasted))\b/i;
/** Words about the body, hair or skin rather than what covers it. */
const BODY_WORD =
  /\b(?:hair|hairline|skin|complexion|eyes?|freckles?|makeup|lips|sweat\w*|sheen|shoulders?|ribs?|thighs?|arms?|legs?|stomach|belly|waist|sternum|collarbones?|neck|face|jaw|build|muscles?|figure|texture)\b/i;

/** A clause saying where the garment before it sits or how it is made to fit. */
const HOW_IT_SITS =
  /^(?:cut|fitted|covering|covers|pulled|drawn|wrapped|tied|laced|buckled|strapped|stretched|sitting|sits|worn|moulded|molded|shaped)\b/i;

/**
 * The garments of a wardrobe string, without the body it describes.
 *
 * Stored wardrobe states carry whatever the writer put in them — hair, skin,
 * sweat, which shoulders are bare — and the continuity sentence appended to a
 * render prompt carried all of it. One live outfit ran to 700 characters, the
 * cast sheet already described the same person, and the appended text alone
 * outgrew the prompt's word budget. A clause about the body with no garment in
 * it goes; a clause naming a garment or its state stays, however long.
 */
export function garmentsOnly(wardrobe: string): string {
  const parts = wardrobe.trim().split(/(\s*[—–;]\s*|\s*,\s*|(?<=\.)\s+)/);
  const kept: string[] = [];
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i]!;
    if (!clause.trim()) continue;
    // "cut smooth over the eyes and nose" is how the mask before it sits, not the body.
    if (BODY_WORD.test(clause) && !WORN_WORD.test(clause) && !(kept.length && HOW_IT_SITS.test(clause))) continue;
    if (kept.length) kept.push(parts[i - 1] ?? ", ");
    kept.push(clause);
  }
  const condensed = kept.join("").replace(/[,;\s—–]+$/, "").trim();
  return condensed || wardrobe.trim();
}

/** "Wearing only the bikini" as an outfit, so "dressed in" does not read "dressed in Wearing". */
function withoutWearingVerb(wardrobe: string): string {
  return wardrobe.trim().replace(/^(?:is\s+)?(?:wearing|wears|dressed in|clad in|clothed in|in(?=\s+(?:a|an|the|her|his|their|only|just|nothing)\b))\s+/i, "");
}

/** A wardrobe string as the render prompt should state it: garments only, positively worded. */
export function renderedOutfit(wardrobe: string): string {
  return positiveGarments(garmentsOnly(withoutWearingVerb(wardrobe)));
}

/**
 * The clause carrying non-cast wardrobe into a prompt.
 *
 * Pinned characters get the cast sheet; everyone else had nothing at all, so
 * an unnamed man's shirt could drift from grey to blue between scenes with
 * nothing to stop it. Empty when no unnamed subject has an established outfit.
 *
 * Written as a sentence binding the subject to the garments, for the same
 * reason the cast sheet was: a bare `subject: outfit` pair is an attribute the
 * model attaches to whichever body suits it.
 */
export function othersWardrobeSuffix(others: Record<string, string>, body = ""): string {
  const entries = Object.entries(others).filter(([subject, outfit]) => {
    if (!outfit.trim()) return false;
    const garments = renderedOutfit(outfit.trim()).toLocaleLowerCase();
    // Bare but for a mask: said already when his sentence carries most of the
    // mask's own words, however the prompt phrased the rest of him.
    const detail = nudeWithDetail(outfit.trim());
    const keptOn = detail && keptOnOnly(detail) ? renderedOutfit(detail) : undefined;
    return !body.split(/[.!?]/).some((sentence) =>
      Object.keys(othersInFrame(sentence, { [subject]: outfit })).length > 0 &&
      (sentence.toLocaleLowerCase().includes(garments) || (keptOn !== undefined && wordsCovered(sentence, keptOn) >= 0.5)),
    );
  });
  if (entries.length === 0) return "";
  const sheet = entries
    .map(([subject, outfit]) => wardrobeSentence(subject, outfit.trim()))
    .join(" ");
  return ` Wardrobe continuity — ${sheet}`;
}

const SUBJECT_STOP_WORDS = new Set(["the", "a", "an", "and", "of", "in", "on", "at", "with"]);

/** Share of a description's own words, three letters or more, that `text` repeats. */
export function wordsCovered(text: string, description: string): number {
  const words = [...new Set(description.toLocaleLowerCase().match(/[a-z]{3,}/g) ?? [])]
    .filter((word) => !COVERAGE_FILLER.has(word));
  if (!words.length) return 1;
  const said = text.toLocaleLowerCase();
  return words.filter((word) => said.includes(word)).length / words.length;
}
const COVERAGE_FILLER = new Set(["and", "with", "the", "his", "her", "their", "over", "into", "from", "for", "except"]);

/**
 * The unnamed subjects one frame actually shows.
 *
 * Narrowed per frame for the same reason the cast sheet is: the clause ends on
 * an outfit, and an outfit stated into a shot the person is not in is an
 * invitation to draw them there. A subject is free text and prompts vary the
 * wording — "a muscular Black man" against "the muscular Black man" — so this
 * matches on the describing words rather than the phrase.
 *
 * No fallback when nothing matches, unlike the cast sheet: a pinned character
 * has a face to keep consistent and is worth carrying on a maybe, while an
 * unnamed subject the frame never mentions is simply not in it.
 */
export function othersInFrame(
  prompt: string,
  others: Record<string, string>,
): Record<string, string> {
  const haystack = prompt.toLocaleLowerCase();
  return Object.fromEntries(
    Object.entries(others).filter(([subject]) => {
      const words = subject
        .toLocaleLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word && !SUBJECT_STOP_WORDS.has(word));
      return words.length > 0 && words.every((word) => new RegExp(`\\b${word}\\b`, "u").test(haystack));
    }),
  );
}

/**
 * Vocabulary that only appears when someone is already out of their clothes.
 *
 * Deliberately narrow. Kissing, undressing and stripping are excluded because
 * a scene can contain all three with the clothes still on at the end of it; a
 * false positive here would put someone in the wrong state for every scene
 * after, since a change carries forward.
 */
const UNDRESSED_ACT =
  /\b(?:nude|naked|undressed|bare[-\s](?:skin|body)|penetrat\w*|thrust\w*|straddl\w*|riding\s+him|intercourse|fellati\w*|cunnilingus|oral\s+sex|going\s+down\s+on|climax\w*|orgasm\w*|fucking|cock|pussy|genital\w*)\b/i;

/**
 * A bare chest, which only contradicts an outfit that covers one.
 *
 * Read apart from `UNDRESSED_ACT` because "topless in white shorts" is a
 * complete wardrobe: flagging it offered to set the character nude, which
 * would undo the shorts in every scene after.
 */
const TOPLESS = /\b(?:topless|bare[-\s](?:breasts?|chest)|nipples?)\b/i;
const COVERS_CHEST =
  /\b(?:bras?|bralettes?|bikinis?|swimsuits?|lingerie|corsets?|bustiers?|bodysuits?|teddy|camisoles?|tops?|tank|tees?|t-?shirts?|shirts?|blouses?|dress(?:es)?|gowns?|robes?|jackets?|coats?|sweaters?|hoodies?|cardigans?|vests?|bodices?|halters?)\b/i;

/**
 * Scenes whose action reads as already undressed while the wardrobe still says
 * otherwise.
 *
 * Advisory only. A stated outfit is appended last and is the strongest single
 * instruction in the prompt, so a sex scene with a robe on the sheet renders
 * the robe — but which scenes those are is a judgement, so this reports rather
 * than decides.
 *
 * A scene that already carries a wardrobe change is skipped. The act is
 * scene-level but the undressing is per character, and this cannot tell which
 * one the act belongs to: in a scene written around a watcher it would go on
 * naming the clothed observer forever. An existing change means a person has
 * already ruled on that scene, and the bulk action skips it for the same
 * reason — so flagging it would offer a fix that does nothing.
 */
export function wardrobeContradictions(
  project: Project,
  scenes: readonly SceneLike[],
  cast: readonly Character[],
): { sceneId: string; sceneNumber: number; title: string; characters: string[] }[] {
  if (cast.length === 0) return [];
  const timeline = wardrobeTimeline(project, scenes, cast);

  return scenes.flatMap((scene) => {
    if (project.wardrobeChanges?.[scene.id]?.length) return [];

    const text = `${scene.visualDescription} ${scene.actionDescription} ${scene.storyBeat}`;
    const whole = UNDRESSED_ACT.test(text);
    if (!whole && !TOPLESS.test(text)) return [];

    const wardrobe = timeline.get(scene.id);
    const dressed = cast.filter((c) => {
      const outfit = wardrobe?.end[c.id];
      return Boolean(outfit) && !isNudeState(outfit!) && (whole || COVERS_CHEST.test(outfit!));
    });
    if (dressed.length === 0) return [];

    return [
      {
        sceneId: scene.id,
        sceneNumber: scene.sceneNumber,
        title: scene.title,
        characters: dressed.map((c) => c.name),
      },
    ];
  });
}

type SceneLike = {
  id: string;
  sceneNumber: number;
  title: string;
  visualDescription: string;
  actionDescription: string;
  storyBeat: string;
};

/**
 * Words that state someone is already unclothed.
 *
 * Narrower than `UNDRESSED_ACT`, which also reads sex-act vocabulary: that list
 * exists to raise a warning for a person to rule on, while this one decides
 * something on its own. "Climax" or "thrust" in a scene proves nothing about
 * what anyone is wearing; "nude" does.
 *
 * Only *whole* nudity. "Topless", a bare chest and "half-naked" leave the rest
 * of an outfit on, and recording them as "nude" erased it: a card reading
 * "topless in white shorts" made the character nude from that scene on, so
 * her shorts read as invented clothing in every later prompt — sent to the
 * negative prompt, stripped by the repair, and answered with a sentence saying
 * everyone in the act was naked.
 */
const NUDITY_STATE =
  /(?<!\b(?:half|semi|partly|partially)[-\s]?)\b(?:(?:nude|naked)(?!\s+(?:ass|arse|buttocks|bottom|backside|hips?|thighs?|legs?|groin|crotch|lower|breasts?|chest|torso|shoulders?|back|arms?|belly|stomach|feet|from|below|above|under|underneath|beneath)\b)|undressed|bare[-\s]body)\b/i;

/**
 * Words for the lower half uncovered, which is somebody undressed only where
 * nothing is still on them.
 *
 * Live, a card pushed a dress up and said so — the dress stayed on, straps and
 * all — and one phrase for what that left bare was read as the whole body. She
 * was recorded as "nude" from there to the last scene, twelve in all, while
 * every card and every written prompt kept the dress.
 */
const PARTLY_BARE =
  /(?<!\b(?:half|semi|partly|partially)[-\s]?)\b(?:(?:nude|naked)\s+(?:ass|arse|buttocks|bottom|backside|hips?|thighs?|legs?|groin|crotch|lower|from|below|under|underneath|beneath)|fully\s+exposed|bare[-\s](?:ass|arse|buttocks)|pubic\s+hair)\b/i;

/** A clause that takes a garment off rather than moving it. */
const TAKEN_OFF =
  /\boff\b(?!\s+(?:one|her|his|their|the)\s+shoulders?)|\b(?:remov\w*|discard\w*|sheds?|strip(?:s|ped|ping)?|peel\w*|drop(?:s|ped|ping)?|toss\w*|gone|without|no|out\s+of)\b|\bfalls?\s+(?:to|away)\b|\bon\s+the\s+(?:floor|ground|bed|seat|carpet)\b|\baround\s+(?:her|his|their)\s+ankles\b/i;

/** "Top" said of a place or a part rather than of something worn. */
const NOT_A_TOP = /\b(?:on|bar|table|counter|desk|piano|very)[-\s]+top\b|\btop\s+(?:of|lip|edge|step|floor|half|rail|button)\b/g;

/** Whether the card still has them in something the outfit names, however it now sits. */
function keepsOn(text: string, outfit: string): boolean {
  const clauses = text.toLocaleLowerCase().replace(NOT_A_TOP, " ").split(/[.,;:!?()\u2014\u2013]|\band\b|\bthen\b/);
  return [...garmentsOf(outfit).keys()]
    .filter((garment) => GARMENT_TOKEN.test(garment) || LOWER_GARMENT_TOKEN.test(garment))
    .some((garment) => {
      const named = clauses.filter((clause) => garmentsOf(clause).has(garment));
      return named.length > 0 && !named.some((clause) => TAKEN_OFF.test(clause));
    });
}

const cardText = (scene: Pick<SceneDraft, "visualDescription" | "actionDescription" | "storyBeat">): string =>
  `${scene.visualDescription} ${scene.actionDescription} ${scene.storyBeat}`;

/**
 * Record the undressing the Storyboard Artist left out.
 *
 * A model asked for wardrobe changes tends to restate the opening outfit and
 * miss the one that matters, so the timeline said "lingerie" through the whole
 * piece while the cards read "nude" from the middle on, and every prompt after
 * that carried the cast sheet's "dressed in black lace" beside "fully naked".
 *
 * Conservative on purpose, because a wrong inference carries forward into every
 * later scene. Only the first scene that states nudity is marked, only where
 * exactly one pinned character is present (with two or more, the card cannot say
 * who is bare, and the contradiction check on the storyboard screen is the place
 * for that call), only where that character is currently dressed and the card
 * does not keep any of it on them, and never over a scene that already has a
 * change of any origin. Marked `story` like the changes it
 * stands beside, so a regeneration rebuilds it from the new cards instead of
 * letting it outlive them.
 */
export function inferUndressChanges(
  project: Project,
  scenes: readonly Pick<
    SceneDraft,
    | "id"
    | "title"
    | "sceneObjective"
    | "visualDescription"
    | "actionDescription"
    | "storyBeat"
    | "dialogue"
    | "continuityNotes"
    | "charactersPresent"
  >[],
  cast: readonly Character[],
): Project {
  if (cast.length === 0) return project;
  let working = project;

  for (const scene of scenes) {
    if (working.wardrobeChanges?.[scene.id]?.length) continue;
    const text = cardText(scene);
    const whole = NUDITY_STATE.test(text);
    if (!whole && !PARTLY_BARE.test(text)) continue;

    const present = charactersInScene(scene, cast);
    if (present.length !== 1) continue;
    const character = present[0]!;
    const outfit = wardrobeTimeline(working, scenes, cast).get(scene.id)?.start[character.id];
    if (!outfit || isNudeState(outfit)) continue;
    if (!whole && keepsOn(text, outfit)) continue;

    working = {
      ...working,
      wardrobeChanges: {
        ...(working.wardrobeChanges ?? {}),
        [scene.id]: [
          { characterId: character.id, wardrobe: "nude", mode: "between", origin: "story" },
        ],
      },
    };
  }
  return working;
}

/** Matches the wardrobe states the cast sheet renders as nudity. */
export function isUndressed(wardrobe: string): boolean {
  return /^(?:fully\s+|completely\s+|entirely\s+)?(?:nude|naked|undressed|bare|nothing|none|no\s+clothes|no\s+clothing)\.?$/i.test(
    wardrobe.trim(),
  );
}

/**
 * The detail after a nude state — "nude, white towel wrapped around her
 * shoulders", "nude, black lace bra and panties pooled on the tile behind her".
 *
 * A model writing the wardrobe timeline states where the clothes went and what
 * still covers her, and only a bare "nude" was recognised. Everything else read
 * as an outfit, so the render was told she "is dressed in nude, black lace bra
 * and panties pooled on marble tile" — an instruction to put them back on —
 * and the prompt check flagged StoryForge's own sentence on every later scene.
 */
export function nudeWithDetail(wardrobe: string): string | undefined {
  const found = wardrobe.trim().match(
    /^(?:fully\s+|completely\s+|entirely\s+)?(?:nude|naked|undressed)\s*[,;:\u2014\u2013-]\s*(.+?)\.?$/i,
  );
  return found?.[1]?.trim() || undefined;
}

/** Undressed, with or without detail about what lies around or covers her. */
export function isNudeState(wardrobe: string): boolean {
  return isUndressed(wardrobe) || nudeWithDetail(wardrobe) !== undefined;
}

/** One render-prompt sentence binding a person to their wardrobe state. */
export function wardrobeSentence(subject: string, wardrobe: string): string {
  if (isUndressed(wardrobe)) return `${subject} is completely naked with no clothing.`;
  const detail = nudeWithDetail(wardrobe);
  if (detail && keptOnOnly(detail)) return `${subject} is nude except for ${renderedOutfit(detail)}.`;
  if (detail) return `${subject} is nude; ${renderedOutfit(detail)}.`;
  return `${subject} is dressed in ${renderedOutfit(wardrobe)}.`;
}

/** The project's wardrobe for a character, falling back to the library default. */
export function wardrobeOf(project: Project, character: Character): string | undefined {
  const override = project.characterWardrobe?.[character.id]?.trim();
  return override || character.wardrobe?.trim() || undefined;
}

/**
 * Merge costume changes the Storyboard Artist wrote into the project's map.
 *
 * A name the cast recognises becomes a change for that character; anything else
 * becomes a change for an unnamed subject rather than being discarded, since
 * "the two men" is a perfectly good way to refer to people who were never
 * pinned.
 *
 * Scene ids are deterministic, so regenerating a storyboard reuses them for
 * whatever scene now occupies each slot. An entry folded from an older draft
 * therefore re-attaches to a scene that may have nothing to do with it — live,
 * a scene rewritten into a clothed conversation kept an undress folded in when
 * it had been the scene where she undressed, and every prompt written for it
 * afterwards was corrected against a wardrobe the card no longer described.
 *
 * So what this folded is rebuilt from the current drafts, and what a person set
 * is not: `origin` is the only thing that can tell them apart, and a change
 * with no draft behind it cannot be re-derived. A subject someone dressed by
 * hand keeps that outfit even when the story proposes another.
 */
export function foldWardrobeChanges(
  project: Project,
  drafts: readonly { id: string; wardrobeChanges?: DraftWardrobeChange[] }[],
  cast: readonly Character[],
): Project {
  const byName = new Map(cast.map((c) => [c.name.trim().toLocaleLowerCase(), c] as const));
  const merged: Record<string, WardrobeChange[]> = { ...(project.wardrobeChanges ?? {}) };
  let changed = false;

  // What each subject is already wearing at this point in the walk, so a
  // "change" that only restates it can be recognised and left out. The model
  // proposed the opening outfit again on four consecutive scenes, which put a
  // change badge on each and exempted all four from the contradiction check.
  const wearing = new Map<string, string>();
  for (const character of cast) {
    const outfit = wardrobeOf(project, character);
    if (outfit) wearing.set(character.id, outfit);
  }

  for (const draft of drafts) {
    const existing = merged[draft.id] ?? [];
    const byHand = existing.filter((change) => change.origin !== "story");
    const spokenFor = new Set(byHand.map(wardrobeKeyOf));
    for (const change of byHand) wearing.set(wardrobeKeyOf(change), change.wardrobe);
    const fromStory = (draft.wardrobeChanges ?? []).flatMap<WardrobeChange>((proposed) => {
      const subject = proposed.character.trim();
      const wardrobe = proposed.newWardrobe.trim();
      if (!subject || !wardrobe) return [];
      const character = byName.get(subject.toLocaleLowerCase());
      const mode = proposed.depictedOnScreen ? ("within" as const) : ("between" as const);
      const change: WardrobeChange = character
        ? { characterId: character.id, wardrobe, mode, origin: "story" }
        : { subject, wardrobe, mode, origin: "story" };
      if (spokenFor.has(wardrobeKeyOf(change))) return [];
      const current = wearing.get(wardrobeKeyOf(change));
      if (current !== undefined && restatesOutfit(current, wardrobe)) return [];
      wearing.set(wardrobeKeyOf(change), wardrobe);
      return [change];
    });

    const next = [...byHand, ...fromStory];
    if (sameChanges(existing, next)) continue;
    changed = true;
    if (next.length) merged[draft.id] = next;
    else delete merged[draft.id];
  }

  if (!changed) return project;
  return { ...project, wardrobeChanges: merged };
}

/**
 * Put right a "nude" recorded for a card that keeps their clothes on, before
 * its prompts are written again.
 *
 * `inferUndressChanges` used to record one, and it carries to every later scene
 * of a storyboard written then. Only what that rule could have written is
 * looked at: the story's own plain "nude", on a card that says no more than
 * that a part is bare and still has them dressed. What the storyboard proposed
 * for the scene takes its place, or nothing does and the outfit before it
 * carries on. A change somebody made by hand is never touched.
 */
export function mendInferredUndress<S extends Parameters<typeof inferUndressChanges>[1][number] & { wardrobeChanges?: DraftWardrobeChange[] }>(
  project: Project,
  scenes: readonly S[],
  cast: readonly Character[],
): Project {
  let working = project;
  for (const scene of scenes) {
    const text = cardText(scene);
    if (NUDITY_STATE.test(text) || !PARTLY_BARE.test(text)) continue;
    const changes = working.wardrobeChanges?.[scene.id] ?? [];
    const wrong = changes.find((change) => change.origin === "story" && change.characterId && isUndressed(change.wardrobe));
    if (!wrong) continue;
    const rest = changes.filter((change) => change !== wrong);
    const without: Project = { ...working, wardrobeChanges: { ...working.wardrobeChanges, [scene.id]: rest } };
    const outfit = wardrobeTimeline(without, scenes, cast).get(scene.id)?.start[wrong.characterId!];
    if (!outfit || !keepsOn(text, outfit)) continue;
    const proposed = (foldWardrobeChanges(without, scenes, cast).wardrobeChanges?.[scene.id] ?? [])
      .filter((change) => change.characterId === wrong.characterId && !isUndressed(change.wardrobe));
    working = { ...without, wardrobeChanges: { ...without.wardrobeChanges, [scene.id]: [...rest, ...proposed] } };
    if (!rest.length && !proposed.length) delete working.wardrobeChanges![scene.id];
  }
  // The wrong one may have stood in for a later card that says it outright.
  return working === project ? project : inferUndressChanges(working, scenes, cast);
}

function sameOutfitKey(outfit: string): string {
  return outfit.toLocaleLowerCase().replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim();
}

const GARMENT_TOKEN = new RegExp(`^${GARMENT_WORD.source.replace(/\\b/g, "")}$`, "i");
/**
 * Not an outfit on their own, so `GARMENT_WORD` leaves them out — but adding a
 * garter belt or heels is a visible change, not a restatement.
 */
const ACCESSORY_TOKEN =
  /^(?:garters?|suspenders|belts?|heels|shoes|sneakers|trainers|boots|sandals|slippers|stockings|tights|socks|hats?|caps?|beanies?|scarf|scarves|gloves|ties?|necklaces?|earrings?|bracelets?|chokers?|bandanas?|masks?|sunglasses|glasses)$/i;
/**
 * Garments `GARMENT_WORD` leaves out because they are ambiguous in a scene
 * description, but which an outfit sentence only ever uses as clothing. Without
 * "bottoms", "bikini bottoms" read as "bikini", and taking them off looked like
 * a restatement of wearing them.
 */
const LOWER_GARMENT_TOKEN = /^(?:bottoms|thong|g-string|knickers|underwear)$/i;
const isOutfitToken = (token: string) =>
  GARMENT_TOKEN.test(token) || ACCESSORY_TOKEN.test(token) || LOWER_GARMENT_TOKEN.test(token);
const GARMENT_SYNONYM: Record<string, string> = {
  tee: "t-shirt", tshirt: "t-shirt", pants: "trousers", slacks: "trousers",
};
const OUTFIT_COLOUR =
  /^(?:black|white|grey|gray|red|blue|green|yellow|purple|pink|orange|brown|navy|cream|beige|tan|khaki|olive|ivory|maroon|burgundy|indigo|silver|gold|charcoal|crimson|teal|turquoise)$/i;

/**
 * Garments in an outfit, each with the colour stated for it.
 *
 * A garment word straight before another is a modifier — "denim jeans", "tank
 * top" — so only the last of a run counts. Colours are read within the
 * garment's own clause, so "white tank top and blue jeans" does not give the
 * jeans a white.
 */
function garmentsOf(outfit: string): Map<string, string | undefined> {
  const garments = new Map<string, string | undefined>();
  for (const clause of outfit.toLocaleLowerCase().split(/[,;.:()\u2014\u2013]|\band\b|\bwith\b|\bover\b|\bunder\b/)) {
    const tokens = clause.match(/[a-z]+(?:-[a-z]+)*/g) ?? [];
    let colour: string | undefined;
    tokens.forEach((token, index) => {
      if (OUTFIT_COLOUR.test(token)) colour = token === "gray" ? "grey" : token;
      if (!isOutfitToken(token) || isOutfitToken(tokens[index + 1] ?? "")) return;
      const base = ACCESSORY_TOKEN.test(token) && !/glasses$/.test(token)
        ? token.replace(/ves$/, "f").replace(/s$/, "")
        : token;
      const garment = GARMENT_SYNONYM[base.replace(/-/g, "")] ?? base;
      garments.set(garment, colour ?? garments.get(garment));
      colour = undefined;
    });
  }
  return garments;
}

/** Wording that leaves part of the body uncovered or a garment out of place. */
const OUTFIT_EXPOSURE =
  /\b(?:topless|shirtless|bottomless|bare[-\s](?:breasts?|breasted|chest(?:ed)?|buttocks|ass|bottom)|nipples?|breasts?\s+(?:bare|exposed|out|visible|free)|naked|nude|undressed|unbuttoned|unzipped|unhooked|unfastened|undone|lowered|removed|open(?:ed)?|(?:pulled|pushed|shoved|hiked|hitched|rucked|rolled|yanked|tugged|slipped|dragged|hooked|bunched|stretched|held)\s+(?:down|up|aside|sideways|off|open)|bunched|around\s+(?:her|his|their)\s+(?:ankles|knees|thighs))\b|(?<![\w-])off(?![\w-])/gi;

function exposureTerms(outfit: string): Set<string> {
  return new Set((outfit.toLocaleLowerCase().match(OUTFIT_EXPOSURE) ?? []).map((term) => term.replace(/\s+/g, " ")));
}

/** A garment described as no longer on the body: in a lap, dropped, on the floor. */
const OFF_BODY =
  /\b(?:lying|lies|dropped|drops|discarded|tossed|thrown|removed|(?:taken|pulled|stripped|peeled|kicked|slipped)\s+off|in\s+(?:her|his|their)\s+lap|on\s+the\s+(?:floor|seat|ground|carpet|bed)|in\s+a\s+heap|hanging\s+from\s+(?:her|his|their)\s+(?:wrists?|hands?|fingers?))\b/i;

/**
 * The garments an outfit still has on the body.
 *
 * `garmentsOf` reads every garment the sentence names, so "the bikini top lying
 * in her lap" counted as wearing it. Live, scene 10 had the bottoms pushed aside
 * on her hips and scene 11 had them dropped in her lap: the same garments named,
 * the same skin described, so scene 11 was folded away as a restatement and
 * every keyframe after it was told she still had them on.
 *
 * A garment is off when the text after it, up to the next garment or the end of
 * the clause, places it off the body. One joined to the next by "and" shares
 * that garment's fate: "the top and the bottoms both lying in a heap".
 */
function wornGarmentsOf(outfit: string): Map<string, string | undefined> {
  const text = outfit.toLocaleLowerCase();
  const mentions: { garment: string; end: number; start: number }[] = [];
  const tokens = [...text.matchAll(/[a-z]+(?:-[a-z]+)*/g)];
  tokens.forEach((match, index) => {
    const token = match[0];
    if (!isOutfitToken(token) || isOutfitToken(tokens[index + 1]?.[0] ?? "")) return;
    // "dropped on top of it" places a garment; it does not name one.
    if (token === "top" && tokens[index - 1]?.[0] === "on" && tokens[index + 1]?.[0] === "of") return;
    const base = ACCESSORY_TOKEN.test(token) && !/glasses$/.test(token)
      ? token.replace(/ves$/, "f").replace(/s$/, "")
      : token;
    mentions.push({
      garment: GARMENT_SYNONYM[base.replace(/-/g, "")] ?? base,
      start: match.index!,
      end: match.index! + token.length,
    });
  });
  const off = new Array<boolean>(mentions.length).fill(false);
  const joined = new Array<boolean>(mentions.length).fill(false);
  mentions.forEach((mention, i) => {
    const stop = mentions[i + 1]?.start ?? text.length;
    const window = text.slice(mention.end, Math.min(stop, mention.end + 160)).split(/[.;]/)[0] ?? "";
    off[i] = OFF_BODY.test(window);
    joined[i] = i + 1 < mentions.length && window.length === stop - mention.end &&
      /^[^.;,]*\b(?:and|&)\b[^.;,]*$/.test(window) && !OFF_BODY.test(window);
  });
  for (let i = mentions.length - 2; i >= 0; i -= 1) if (joined[i]) off[i] = off[i + 1]!;

  const all = garmentsOf(outfit);
  const worn = new Map<string, string | undefined>();
  mentions.forEach((mention, i) => {
    if (!off[i] && all.has(mention.garment)) worn.set(mention.garment, all.get(mention.garment));
  });
  return worn;
}

/**
 * Whether a proposed outfit is the one already worn, in other words.
 *
 * The Storyboard Artist rewrites the opening outfit in its own fuller words and
 * declares it a change — live, "jeans and a white tank top" came back as "fitted
 * blue denim jeans … and a white thin-cotton jersey tank top now pulled on",
 * marked as happening on screen. That made the scene a costume change, which
 * lifts the rule that both frames wear the same clothes, and the opening frame
 * was written with her top not yet on. Same garments, no colour stated
 * differently and nothing newly uncovered is the same outfit.
 */
export function restatesOutfit(current: string, proposed: string): boolean {
  if (sameOutfitKey(current) === sameOutfitKey(proposed)) return true;
  if (isNudeState(current) || isNudeState(proposed)) return false;
  const was = wornGarmentsOf(current);
  const now = wornGarmentsOf(proposed);
  // Everything named is off the body in both: the same state, however worded.
  const bothShed = !was.size && !now.size && garmentsOf(current).size > 0 && garmentsOf(proposed).size > 0;
  if (!bothShed && (!was.size || was.size !== now.size)) return false;
  for (const [garment, colour] of now) {
    if (!was.has(garment)) return false;
    const before = was.get(garment);
    if (colour && before && colour !== before) return false;
  }
  const exposedBefore = exposureTerms(current);
  return [...exposureTerms(proposed)].every((term) => exposedBefore.has(term));
}

function sameChanges(a: readonly WardrobeChange[], b: readonly WardrobeChange[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((change, i) => {
    const other = b[i]!;
    return (
      change.characterId === other.characterId &&
      change.subject === other.subject &&
      change.wardrobe === other.wardrobe &&
      change.mode === other.mode &&
      change.origin === other.origin
    );
  });
}

type DraftWardrobeChange = {
  character: string;
  newWardrobe: string;
  depictedOnScreen: boolean;
};

/**
 * The cast, re-dressed to reflect every change declared in the drafts so far.
 *
 * Scene cards are written a few at a time and each batch is handed the cast
 * afresh, so without this the batch after a change is still told the original
 * outfit and writes it straight back into the scene — a character undresses in
 * scene 8 and is described in her lingerie again in scene 13. Unnamed subjects
 * come back separately because they have no cast entry to carry the outfit.
 */
export function castWardrobeAfter(
  cast: readonly Character[],
  drafts: readonly { wardrobeChanges?: DraftWardrobeChange[] }[],
): { cast: Character[]; others: Record<string, string> } {
  const idByName = new Map(cast.map((c) => [c.name.trim().toLocaleLowerCase(), c.id] as const));
  const current: Record<string, string> = {};
  const others: Record<string, string> = {};

  for (const draft of drafts) {
    for (const change of draft.wardrobeChanges ?? []) {
      const subject = change.character.trim();
      const wardrobe = change.newWardrobe.trim();
      if (!subject || !wardrobe) continue;
      const id = idByName.get(subject.toLocaleLowerCase());
      if (id) current[id] = wardrobe;
      else others[subject] = wardrobe;
    }
  }

  return {
    cast: cast.map((c) => (current[c.id] ? { ...c, wardrobe: current[c.id] } : c)),
    others,
  };
}

/**
 * A sentence naming the change, for the prompt of the scene that depicts it.
 *
 * Only `within` changes produce one. A `between` change needs no narration:
 * both frames simply show the new outfit.
 */
export function wardrobeChangeClause(
  within: readonly WardrobeChange[],
  cast: readonly Character[],
  startWardrobe: Record<string, string>,
  othersStart: Record<string, string> = {},
): string {
  if (within.length === 0) return "";
  const byId = new Map(cast.map((c) => [c.id, c] as const));
  const sentences = within.flatMap((change) => {
    const name = change.characterId ? byId.get(change.characterId)?.name : change.subject?.trim();
    if (!name) return [];
    const from = change.characterId
      ? startWardrobe[change.characterId]
      : othersStart[change.subject!.trim()];
    return [
      from
        ? `${name} changes out of ${from} and into ${change.wardrobe} during this segment.`
        : `${name} puts on ${change.wardrobe} during this segment.`,
    ];
  });
  return sentences.length ? ` ${sentences.join(" ")}` : "";
}

/**
 * Why a costume change is harder in a continuous take.
 *
 * There is no cut to hide it in, so the garment has to be seen coming off or
 * going on. A `between` change asks for the impossible: the same subject
 * wearing a different outfit across a seam the audience never looks away from.
 */
export function continuousTakeWardrobeWarning(
  project: Project,
  sceneNumber: number,
  changes: readonly WardrobeChange[],
): string | null {
  if (!isContinuousTake(project) || changes.length === 0) return null;
  const between = changes.filter((c) => c.mode === "between");
  if (between.length === 0) {
    return (
      `Scene ${sceneNumber} is part of a continuous take, so the change has to be visible on ` +
      "screen. Give the segment enough time for it and expect several attempts."
    );
  }
  return (
    `Scene ${sceneNumber} is part of a continuous take, so a change that happens between scenes ` +
    "has no cut to hide in — the outfit will appear to swap itself. Depict it within the scene " +
    "instead, or set this project's continuity to cut."
  );
}
