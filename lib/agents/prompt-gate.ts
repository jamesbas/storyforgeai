import { countWords, splitSentences } from "@/lib/agents/media-prompt-spec";
import {
  SHOT_DIRECTION_IN_STILL,
  describesMotion,
  stillStates,
  stripMotion,
  withoutShotDirections,
} from "@/lib/agents/still-frame";
import { namesExplicitContent, withoutEverydaySense } from "@/lib/agents/explicitness";
import {
  isTighterThan,
  minimumShotSizeFor,
  shotSizeOf,
  statedHeadcount,
  widenShotSize,
  type ShotSize,
} from "@/lib/media/seam";
import { focalSide, sideVisibleIn } from "@/lib/media/viewpoint";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import type { PromptTokenizerId } from "@/lib/wangp/image-capabilities";
import {
  mentionsParticipant,
  physicalContradictions,
  subjectMention,
  undescribedPeople,
  type FrameParticipantPair,
} from "@/lib/agents/frame-contract";
import type { IdentityAnchor } from "@/lib/agents/identity";
import { missingFacts, withoutStateFacts, type StateFact } from "@/lib/agents/scene-state";
import {
  requirementDrops,
  seatNamedBySide,
  type RequirementCheck,
  type RequirementDrop,
} from "@/lib/agents/requirement-gate";

/**
 * The acceptance gate between "the agent was instructed correctly" and "this
 * prompt actually depicts the scene".
 *
 * Everything upstream of here is instruction: the image agent is told to name
 * the anatomy, keep the action, and refuse euphemism. Nothing checked that it
 * did. The response contract asks for three strings, and a coy, generic or
 * half-empty prompt satisfies it exactly as well as a faithful one — so an
 * explicit scene could be planned correctly, prompted correctly, and still
 * render two people standing near each other.
 *
 * The first version of this gate asked whether the prompt contained *any*
 * explicit word, and "performs oral sex on Mara; his mouth is pressed
 * against her soft skin between her thighs" passed it clean: the act was
 * labelled, and nothing an image model can draw was described. So the checks
 * below are sufficiency checks — anatomy, contact, position, asked separately,
 * because a prompt can satisfy one of them and none of the rest.
 */

export const PROMPT_GATE_CODES = [
  /** Nothing usable came back; a schema-valid empty string is still empty. */
  "prompt_blank",
  /** The scene's physical action is not in the prompt that renders it. */
  "action_dropped",
  /** A character the scene puts in this shot is not named in the prompt. */
  "participant_missing",
  /** Someone in this frame is named, or listed, and nothing is said of them. */
  "person_undescribed",
  "participant_unexpected",
  "wardrobe_state_conflict",
  /** The act was replaced by a phrase that names an idea rather than a thing. */
  "euphemism",
  /** No genital anatomy named, so the model is given no part to draw. */
  "anatomy_unnamed",
  /** Nothing says what is inside, against or around what. */
  "contact_unstated",
  /** No position, so the bodies have no arrangement to hold. */
  "position_unstated",
  /** Rhythm and pace in a still frame, which can show neither. */
  "motion_in_still",
  /** Clothing on a body the act undresses, which outranks the act. */
  "wardrobe_contradicts_act",
  /** A shot size too tight to hold the people the prompt puts in it. */
  "framing_too_tight",
  /** The camera is on the wrong side of the body part the frame is about. */
  "focal_point_hidden",
  /** The two frames of one scene disagree about how many people are in it. */
  "headcount_mismatch",
  "headcount_missing",
  "pose_conflict",
  "limb_conflict",
  "over_budget",
  /** An approved requirement this frame shows is left out or contradicted (SPEC-013 §8.4). */
  "requirement_dropped",
  /** A seat named by its side, which an image model reads as the side of the picture. */
  "seat_named_by_side",
  /** The scene's recorded state holds someone, or gives them an object, and the prompt does not say so. */
  "state_missing_in_prompt",
] as const;
export type PromptGateCode = (typeof PROMPT_GATE_CODES)[number];

export type ImageGateContext = {
  scene: SceneDraft;
  /** Cast the storyboard placed in this scene, by name. */
  participants: readonly string[];
  frameParticipants?: FrameParticipantPair;
  knownParticipants?: readonly string[];
  wardrobeByPerson?: { start: Readonly<Record<string, string>>; end: Readonly<Record<string, string>> };
  explicit: boolean;
  /**
   * Garment text this scene's wardrobe actually establishes, per frame.
   *
   * An outfit somebody chose is legitimate even in an explicit scene; an
   * outfit the model invented for a participant is the failure. This is what
   * tells the two apart.
   */
  establishedWardrobe?: { start: string; end: string };
  /**
   * This scene depicts a costume change on screen.
   *
   * The one scene where clothing in an explicit frame is not a fault: the start
   * frame is meant to show the old outfit and the end frame the new one, which
   * is what `wardrobeChangeDirective` already tells the agent.
   */
  wardrobeChange?: boolean;
  /**
   * This scene opens on the previous scene's end frame.
   *
   * That frame is inherited rather than rendered, and the agent is told to open
   * the prompt at what it already shows. Asking it to carry this scene's action
   * as well is asking for the one thing it must not do.
   */
  inheritsOpening?: boolean;
  /**
   * A clip will be rendered for this scene, so it can walk someone into frame.
   *
   * Defaults to permissive where it is unknown: a check that cannot be aimed
   * costs more in false rejections than it saves.
   */
  clipCarriesArrivals?: boolean;
  /**
   * People whose description states a skin tone or ethnicity.
   *
   * Read only for stored-prompt warnings, never by the gate that drives the
   * model's retry: the composer adds a missing complexion deterministically,
   * so a retry would spend a model call on something already handled. What is
   * left to report is a prompt someone edited it out of.
   */
  identities?: readonly IdentityAnchor[];
  /**
   * How many words the image model's text encoder reads before it drops the
   * rest. Read only for stored-prompt warnings: a prompt past it renders
   * without its end, and nothing else says so.
   */
  encoderWords?: number;
  /**
   * The tokens the encoder keeps of a prompt (`usableTokens`), checked instead
   * of `encoderWords` when the prompt can be counted exactly: `tokenizer` is
   * set and the server has registered that tokenizer (SPEC-017).
   */
  encoderTokens?: number;
  tokenizer?: PromptTokenizerId;
  /**
   * Set when reference images go with the prompt to an encoder that then reads
   * past `encoderWords` (Krea 2): the text beyond it is read but followed
   * weakly, so a long prompt is `prompt_long_with_references`, not cut.
   */
  encoderReadsPastWithReferences?: boolean;
  /**
   * The approved requirements bound to this scene that a word can settle.
   * Absent without an approved contract. Never applied to an edit prompt: the
   * frame it edits already holds the place, the car and who sits where.
   */
  requirements?: readonly RequirementCheck[];
  /**
   * People are described somewhere other than this prompt's sentences: an edit
   * keeps the picture it is given, and a structured prompt has fields for them.
   */
  peopleElsewhere?: boolean;
  /** What each frame must say of who is held and who has what. Absent without a recorded physical state. */
  stateFacts?: { start: readonly StateFact[]; end: readonly StateFact[] };
};

/** The same context for an edit prompt, which keeps the people and places of the frame it edits. */
export function editGateContext(ctx: ImageGateContext): ImageGateContext {
  return { ...ctx, requirements: undefined, peopleElsewhere: true };
}

/** What the prompt writer wrote, without the continuity blocks appended after it. */
const proseOf = (text: string): string => text.split(/ (?:Character|Wardrobe) continuity [—-]/)[0] ?? text;

/**
 * The people this frame shows and its own prose says nothing of.
 *
 * An opening carried in from the previous scene was written there.
 */
export function undescribedInFrame(prompt: string, frame: "start" | "end", ctx: ImageGateContext): string[] {
  const text = prompt.trim();
  if (!ctx.frameParticipants || ctx.peopleElsewhere || text.startsWith("{")) return [];
  if (frame === "start" && ctx.inheritsOpening) return [];
  // The state line gives a place and what holds someone, not who they are.
  const written = withoutStateFacts(proseOf(text), ctx.stateFacts?.[frame] ?? []);
  return undescribedPeople(written, ctx.frameParticipants[frame].names);
}

/** What this frame's recorded state requires and its prompt leaves out. Nothing for a carried opening or an edit. */
export function missingStateFacts(prompt: string, frame: "start" | "end", ctx: ImageGateContext): StateFact[] {
  if (!ctx.stateFacts || ctx.peopleElsewhere || (frame === "start" && ctx.inheritsOpening)) return [];
  return missingFacts(prompt, ctx.stateFacts[frame], ctx.frameParticipants?.[frame].names ?? ctx.participants);
}

/**
 * Phrases that name an idea instead of a thing.
 *
 * A diffusion model has no representation for an implication; given "their
 * union" it renders two people near each other. "Engages her from behind" is
 * the one that shipped — it reads as a description, passes every structural
 * check, and states nothing.
 */
const EUPHEMISMS: readonly RegExp[] = [
  /\bpoints? of contact\b/i,
  /\btheir union\b/i,
  /\bthe moment takes them\b/i,
  /\bcom(?:e|es|ing) together\b/i,
  /\bmak(?:e|es|ing) love\b/i,
  /\blovemaking\b/i,
  /\bengages? (?:her|him|them)\b/i,
  /\benters? (?:her|him)\b/i,
  /\b(?:he|she) takes (?:her|him)\b/i,
  /\bjoins? with\b/i,
  /\bbecom(?:e|es|ing) one\b/i,
  /\bintimate(?:ly)? (?:embrace|entwined|moment)\b/i,
  /\bfade(?:s)? to black\b/i,
  /\bcuts? away\b/i,
  /\boff[- ](?:screen|camera)\b/i,
  /\btastefully\b/i,
  /\bimplied\b/i,
  /\bsuggestive(?:ly)?\b/i,
  /\bdiscreetly\b/i,
];

/**
 * Whether this scene depicts a sexual act at all.
 *
 * Deliberately broad about *how* an act is worded, and it reads the euphemisms
 * too: a card saying "he engages her from behind" is a sex scene whose author
 * was coy, and the prompt written from it must not be.
 *
 * Nudity is deliberately **not** an act. A card reading "they pull her top down
 * until she is entirely nude" describes undressing, and asking that frame to
 * name genital anatomy is a demand the scene cannot meet — observed live on an
 * undressing scene whose prompt was correct, rejected for `anatomy_unnamed`,
 * and then repaired by pasting the card's action back into a still.
 *
 * "Takes her", "enters her" and "engages her" count only where the sentence
 * stops there or says how. Followed by a noun they are everyday prose — "takes
 * her mouth", "enters her car" — and live, "the heat shimmer takes him" asked a
 * departing walker's frame for anatomy and a position. "Climax" counts only as
 * a verb: the noun is what StoryForge calls a story's turning point.
 */
const ACT_MANNER =
  String.raw`(?=\s*(?:[.,;:!?)\u2014\u2013-]|$)|\s+(?:from behind|from the back|slowly|again|deep(?:er|ly)?|fully|completely|hard|roughly|gently|in one)\b)`;
const SEX_ACT = new RegExp(
  String.raw`\b(?:(?<!\b(?:opposite|same|fairer|weaker)[ -])sex(?! of (?:the|a|his|her|their)\b)|sexual|intercourse|fellati\w*|blow ?job|cunnilingus|going down on|masturbat\w*|orgasm\w*|climax(?:es|ed|ing)|ejaculat\w*|fuck\w*|cocks?|pussy|cunt|penis|vagina|vulva|labia|clitoris|clit|genitals?|makes? love|lovemaking|` +
    String.raw`(?:engages?|enters?) (?:her|him)${ACT_MANNER}|` +
    String.raw`takes (?:her|him)(?=\s+(?:from behind|from the back|hard|deep(?:er|ly)?|roughly|fully|completely)\b)|` +
    String.raw`takes (?:her|him) (?:in|into) (?:her|his|their) (?:mouth|hands?))\b`,
  "i",
);
/** Case matters here: it is also somebody's name. */
const SEX_ACT_LOWER = new RegExp(String.raw`\bdicks?\b`);

/**
 * Verbs an act shares with horses, bicycles, stairs and rockets.
 *
 * On their own these named an act wherever they stood, so "a boy is riding his
 * bicycle" and "a television is mounted on the wall" were both read as one, and
 * the exclusions written for an act went out with the picture. They count only
 * where a person is the object, or where the card leaves somebody bare.
 */
const SHARED_VERB = String.raw`(?:penetrat|thrust|straddl|rid|mount)(?:e|es|ed|s|ing)?`;
const SOMEBODY =
  String.raw`(?:him|them|each other|one another|her(?!\s+(?:own\s+)?(?:[\w-]+\s+){0,2}(?:board|chair|bench|stool|seat|broom)\b)|` +
  String.raw`(?:the|a|an|another|her|his|both) (?:[\w-]+ ){0,2}(?:m[ae]n|wom[ae]n|guys?|husband|wife|lover|partner|stranger|girlfriend|boyfriend))`;
const SHARED_WITH_SOMEBODY = new RegExp(
  String.raw`\b${SHARED_VERB}\s+(?:\w+ly\s+|deep(?:er)?\s+|hard(?:er)?\s+)?(?:(?:in|into|inside|against|onto)\s+)?${SOMEBODY}\b`,
  "i",
);
/** The same with somebody's name, which only its capital tells from a thing. */
const SHARED_WITH_NAME = new RegExp(
  String.raw`\b${SHARED_VERB}\s+(?:(?:into|inside|against|onto)\s+)?\p{Lu}\p{L}+`,
  "u",
);
const SHARED = new RegExp(String.raw`\b${SHARED_VERB}\b`, "i");
const RIDABLE =
  /\b(?:horse\w*|pon(?:y|ies)|mares?|stallions?|mules?|donkeys?|camels?|elephants?|bulls?|bikes?|bicycles?|motorcycles?|motorbikes?|scooters?|mopeds?|tricycles?|unicycles?|skateboards?|surfboards?|snowboards?|sleds?|sleighs?|saddles?|carousels?|roller ?coasters?|dragons?|broomsticks?|jet ?skis?|snowmobiles?|tractors?|bus(?:es)?|trains?|trams?|subway|escalators?|elevators?)\b/i;

/**
 * Whether the scene leaves anyone out of their clothes.
 *
 * A weaker condition than an act, and it gates a different check: clothing the
 * model invented is a fault wherever the card says someone is bare, but only an
 * act can be asked for anatomy, contact and a position.
 *
 * Breasts and nipples are anatomy, not a state of undress: "medium sized
 * breasts" in a character's description, or a nipple pressing through a bikini
 * top, leaves her clothed. They count only where the card says they are bare.
 * And "strip" is a verb here, never "a strip of dry dirt" or "the scrub strip
 * east of the car" — live, those readings made an opening shot of a parked car
 * an undressing scene, and the repair rewrote everyone in it as naked.
 */
const UNDRESSED_STATE =
  /\b(?:nude|nudity|naked|topless|undressed|unclothed|strip(?:s|ped|ping)?\s+(?:off|down|naked|bare|nude|away|her|him|them|herself|himself|themselves)|(?:to|and|then|she|he|they|we|men|women|both)\s+strip|(?<!\b(?:a|the|one|this|that|each|these|those)\s)strips(?!\s+(?:of|club|mall|light|lights|steak)\b)|stripped|bare (?:breasts?|skin|body)|(?:breasts?|nipples?)\s+(?:\w+\s+)?(?:bare|exposed|uncovered|free)|(?:exposed|uncovered|naked|bared)\s+(?:\w+\s+)?(?:breasts?|nipples?))\b/i;

/** Parts a render can draw. Breasts are excluded: they do not establish an act. */
const GENITAL_ANATOMY =
  /\b(?:cocks?|dicks?|penis|shafts?|glans|balls|testicles|scrotum|pussy|cunt|vagina|vulvas?|labia|clitoris|clit|anus|asshole|arsehole)\b/i;

/**
 * What is inside, against or around what.
 *
 * Three forms, because a prompt states contact more than one way: an explicit
 * insertion word, a preposition governing a named part, or a verb of touch
 * acting on one. The preposition and verb forms allow only a few words between
 * the two, so "performs oral sex on Mara; his mouth" cannot be read as contact —
 * an early version matched on proximity alone and did exactly that.
 *
 * "On", "over" and the breasts were missing: "his thumb pressed flat over her
 * clit" and "palms planted over her breasts" were rejected as stating no
 * contact, and four scenes of a live run spent a retry on a frame that was right.
 */
const CONTACT_PART =
  "(?:mouth|throat|lips|pussy|cunt|vagina|vulva|labia|clitoris|clit|anus|asshole|arsehole|buttocks|cocks?|penis|shafts?|balls|breasts?|nipples?|tits?)";
const CONTACT = new RegExp(
  "\\b(?:inserted|insertion|penetrat\\w*|impaled|buried|sheathed|balls[- ]deep|to the base|half withdrawn|vaginal|anal|inside (?:her|him|them)|deep (?:in|into|inside))\\b" +
    "|\\b(?:in|into|inside|against|around|between|down|on|onto|over|across|under)\\s+(?:the\\s+|her\\s+|his\\s+|their\\s+)?(?:[\\w'-]+\\s+){0,2}?" + CONTACT_PART + "\\b" +
    "|\\b(?:cup|pinch|squeez|grip|grabb?|fondl|knead|strok|rubb?|lick|suck|press|finger|grind|tweak|massag)\\w*\\s+(?:[\\w'-]+\\s+){0,4}?" + CONTACT_PART + "\\b",
  "i",
);

/**
 * An arrangement the bodies can be held in.
 *
 * Named positions and plain spatial staging both count. A prompt reading "Man
 * 1 is visible below ... his hands grip her hips" has placed every body in the
 * frame without using a single position name, and rejecting it taught the
 * model nothing.
 */
const POSITION =
  /\b(?:cowgirl|missionary|doggy(?:[- ]style)?|spit[- ]roast|straddl\w*|astride|on all fours|on (?:her|his) (?:back|knees|side|stomach|front)|bent over|kneel\w*|l(?:ying|ies|ay) (?:back|down|on)|pinned|mounted|riding|lean(?:s|ing)? over|stand(?:s|ing)? over|crouch\w*|on top of|below|above|beneath|underneath|behind (?:her|him)|over (?:her|him|them)|grip\w* (?:her|his) (?:hips|waist|thighs|head|hair)|between (?:her|his) (?:legs|thighs|knees)|legs? (?:over|around|either side|apart|spread)|spread (?:legs|wide|eagled)|from behind|face down|either side of|thighs either side|hips against)\b/i;

const GARMENTS =
  /\b(?:t-?shirts?|shirts?|blouses?|dress(?:es)?|skirts?|trousers|slacks|chinos|pants|jeans|denim|shorts|suits?|jackets?|blazers?|coats?|sweaters?|hoodies?|cardigans?|bras?|brassieres?|panties|knickers|briefs|thongs?|underwear|lingerie|robes?|gowns?|stockings|tights|corsets?|socks|shoes|boots|leggings)\b/i;

/** Anything that reads as clothing, including the words that stand in for it. */
const GARMENT_CLAUSE = new RegExp(
  `${GARMENTS.source}|\\b(?:garments?|clothing|clothes|outfits?|attire|fabric)\\b`,
  "i",
);

/** How a prompt introduces what somebody has on. */
const WORN_CLAUSE = /\b(?:wearing|dressed in|clad in|clothed in)\s+([^.,;]+)/gi;

/** An outfit with something on the upper body. */
const COVERS_UPPER_BODY =
  /\b(?:bras?|bralettes?|bikini|swimsuits?|lingerie|corsets?|bustiers?|bodysuits?|teddy|camisoles?|tops?|tank|tees?|t-?shirts?|shirts?|blouses?|polos?|henleys?|dress(?:es)?|sundress|gowns?|robes?|jackets?|coats?|blazers?|sweaters?|jumpers?|hoodies?|cardigans?|vests?|bodices?|halters?|tunics?|uniforms?|jumpsuits?|overalls|pajamas?|pyjamas?)\b/i;
/** An outfit that is already topless, whatever else it lists. */
const TOPLESS_OUTFIT = /\b(?:topless|shirtless|bare[-\s](?:chest(?:ed)?|breast(?:s|ed)?))\b/i;
/** A frame saying the upper body is bare. */
const UPPER_BODY_BARE =
  /\b(?:topless|shirtless|bare[-\s]chested|bare[-\s]breasted|bare (?:breasts?|chest)|(?:bare|naked|nude|unclothed) (?:above|from) the (?:waist(?:band|line)?|hips)(?: up)?|(?:bare|naked|nude) to the waist|breasts? (?:bare|exposed))\b/i;

/**
 * A nudity word the rest of the sentence then dresses.
 *
 * "naked with dark slacks and an unbuttoned charcoal-grey dress shirt" states
 * both at once, and the model writes it readily once an earlier scene has been
 * repaired to "naked" — it reads that as a description to elaborate on rather
 * than a state to keep. `WORN_CLAUSE` cannot see it: there is no "wearing".
 * Eight scenes of one live run shipped this way, flagged and unrepaired.
 */
const UNDONE_NUDITY = /\b(naked|nude|undressed)\s+(?:with|in)\s+([^.,;]+)/gi;

const STOPWORDS = new Set([
  "that",
  "this",
  "with",
  "from",
  "into",
  "onto",
  "over",
  "then",
  "than",
  "they",
  "them",
  "their",
  "there",
  "here",
  "have",
  "been",
  "will",
  "while",
  "when",
  "what",
  "which",
  "your",
  "hers",
  "himself",
  "herself",
  "toward",
  "towards",
  "about",
  "after",
  "before",
  "still",
  "shot",
  "frame",
  "scene",
  "camera",
]);

/**
 * Content words, lightly stemmed.
 *
 * The inflections that differ between a card and a prompt written from it are
 * almost all verb endings — "guides" against "guiding", "thrusts" against
 * "thrusting" — so those are stripped before truncating. Truncation alone left
 * "guide" and "guidi" as different words, which is how a paraphrase of a
 * sentence already in the prompt got appended to it a second time.
 */
function contentStems(text: string | undefined): Set<string> {
  const stems = new Set<string>();
  for (const raw of (text ?? "").toLowerCase().split(/[^a-z]+/)) {
    if (raw.length < 4 || STOPWORDS.has(raw)) continue;
    stems.add(raw.replace(/(?:ing|ed|es|s)$/, "").slice(0, 4));
  }
  return stems;
}

/** Sentence identity, for "has the prompt already said this". */
function sentenceKey(sentence: string): string {
  return sentence
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function coverage(required: Set<string>, present: Set<string>): number {
  if (!required.size) return 1;
  let hit = 0;
  for (const stem of required) if (present.has(stem)) hit += 1;
  return hit / required.size;
}

function cardText(scene: SceneDraft): string {
  return `${scene.actionDescription ?? ""} ${scene.visualDescription ?? ""} ${scene.storyBeat ?? ""}`;
}

/**
 * What a character says or imagines, which is not what the frame shows.
 *
 * A card can put an act in the story without putting it in the picture: "he
 * answers that he wouldn't mind having her suck his cock" is a line of dialogue
 * across a close-up of two clothed faces. Matching the act vocabulary anywhere
 * in the card cannot tell that from an act being performed, and the cost is not
 * a stray flag — the frame is then asked for anatomy, contact and a position it
 * has no business showing, and the wardrobe check undresses people the scene
 * dressed on purpose.
 *
 * The clause ends at a conjunction that hands the sentence back to what is
 * shown, so "she says his name as he thrusts into her" loses the speech and
 * keeps the act. Speech that runs to the end of the sentence takes the rest
 * with it, which is the point.
 */
const REPORTED_CLAUSE =
  /\b(?:says?|said|saying|answers?|answered|asks?|asked|repl(?:y|ies|ied)|tells?|told|admits?|admitted|confess(?:es|ed)?|suggests?|suggested|offers?|offered|proposes?|proposed|promis(?:es|ed)|wonders?|wondered|imagines?|imagining|imagined|remembers?|remembered|thinks?|thinking|thought|jokes?|joked|teases?|teased|whispers?|whispered|murmurs?|murmured)\b(?:(?!\b(?:as|while|when|until|before|after)\b)[^.;!?])*/gi;

/** The card with talk and daydreams removed, leaving what a render must draw. */
function shownText(scene: SceneDraft): string {
  return cardText(scene).replace(REPORTED_CLAUSE, " ");
}

/** Whether this text puts a sexual act in the picture, however coyly it says so. */
function textDepictsAct(raw: string): boolean {
  const text = withoutEverydaySense(raw);
  if (SEX_ACT.test(text) || SEX_ACT_LOWER.test(text)) return true;
  if (!SHARED.test(text) || RIDABLE.test(text)) return false;
  return UNDRESSED_STATE.test(text) || SHARED_WITH_SOMEBODY.test(text) || SHARED_WITH_NAME.test(text);
}

/** Whether the card puts a sexual act in this scene, however coyly it says so. */
export function depictsSexAct(scene: SceneDraft): boolean {
  return textDepictsAct(shownText(scene));
}

/** Words that put what follows them after what came before. */
const COMES_LATER =
  /\b(?:then|later|finally|eventually|at last|afterwards?|after (?:that|which)|until|before|only (?:at|when|then|after)|(?:by|at|towards?) the (?:very )?end|in the (?:last|final|closing) (?:moments?|seconds?|instant))\b/i;
/** People who are not at each other yet, or are on their way. */
const STILL_APART =
  /\b(?:apart|across the (?:room|hall|street|yard|floor)|opposite (?:ends?|sides?|corners?)|(?:far|other) (?:end|side) of|in the doorway|(?:met(?:re|er)s?|feet|paces?|steps?) (?:away|apart|from|back)|not (?:yet )?touching|without touching|no contact|(?:walk|step|cross|move|come|climb|crawl)(?:s|es|ed|ing)? (?:in|over|up|closer|towards?|across|to)|approach\w*)\b/i;

/**
 * Whether the act comes after the instant the scene opens on.
 *
 * Asked for anatomy and contact there, an opening that rightly shows two people
 * still apart was retried and then had the later event written into it. Only
 * where the action itself puts the act later: a card that opens on scenery, or
 * says nothing of order, is held to the act in both frames as before.
 */
export function actBeginsLater(scene: SceneDraft): boolean {
  const sentences = splitSentences((scene.actionDescription ?? "").replace(REPORTED_CLAUSE, " "));
  const at = sentences.findIndex(textDepictsAct);
  if (at < 0) return false;
  const own = sentences[at]!;
  const marker = COMES_LATER.exec(own);
  // Within one sentence, only an act that stands after the marker comes later.
  const sequenced = marker !== null && !textDepictsAct(own.slice(0, marker.index)) &&
    (at > 0 || /\p{L}/u.test(own.slice(0, marker.index)));
  return sequenced || (at > 0 && STILL_APART.test(sentences.slice(0, at).join(" ")));
}

/** Whether this frame is one the act has to be seen in. */
const showsAct = (scene: SceneDraft, frame: "start" | "end"): boolean =>
  depictsSexAct(scene) && !(frame === "start" && actBeginsLater(scene));

const HIDDEN_BY_DESIGN =
  /\b(?:hidden|conceal\w*|obscured|unseen|out of (?:view|sight|shot|frame)|not visible|off[- ]?frame|below (?:the )?frame|outside (?:the )?(?:frame|picture)|blocked from view|cropped (?:out|away))\b/i;
const FACE_ONLY =
  /\b(?:(?:face|head)s?[- ]only|only (?:her|his|their|the) (?:face|head)s?|(?:face|head)s? fill\w* the (?:frame|picture))\b/i;

/** Whether a prompt means the parts an act joins to be seen, rather than cropped away or hidden. */
export function meansAnatomySeen(prompt: string): boolean {
  return GENITAL_ANATOMY.test(prompt) && !HIDDEN_BY_DESIGN.test(prompt) && !FACE_ONLY.test(prompt);
}

/** Whether the card leaves anyone bare, whether or not an act follows. */
function depictsUndress(scene: SceneDraft): boolean {
  return UNDRESSED_STATE.test(shownText(scene)) || depictsSexAct(scene);
}

/** Sentences of the card that state outright what happens; for an opening, none from after the act has begun. */
function explicitSentences(scene: SceneDraft, frame: "start" | "end"): string[] {
  const action = splitSentences(scene.actionDescription ?? "");
  const begins = action.findIndex(textDepictsAct);
  // Filtered on the sentence with its talk removed, but the whole sentence is
  // what gets pasted: a line that is only dialogue drops out, while one that
  // speaks and acts keeps both halves rather than arriving as a fragment.
  return [
    ...(frame === "start" && begins >= 0 ? action.slice(0, begins + 1) : action),
    ...[scene.visualDescription, scene.storyBeat].flatMap((field) => splitSentences(field ?? "")),
  ]
    .filter((sentence) => namesExplicitContent(sentence.replace(REPORTED_CLAUSE, " ")));
}

/**
 * Garments the scene card itself says somebody is wearing.
 *
 * The card is the authority on who wears what in this scene, and the directive
 * tells the model so. The check that takes an invented outfit back off only
 * knew the wardrobe timeline and the visual bible, so a patron the card dressed
 * in a shirt, and whom the bible described as "casual attire", was undressed
 * the moment the dancer was bare.
 */
export function statedClothing(scene: SceneDraft): string {
  const text = [
    scene.visualDescription,
    scene.actionDescription,
    ...(scene.continuityNotes ?? []),
  ].join(" ");
  return [...text.matchAll(WORN_CLAUSE)].map((match) => match[1]).join(" ").toLowerCase();
}

/**
 * A garment that is off the body — pooled on the tile, dropped at her feet,
 * folded on a chair. Those are props in the frame, not an outfit, and treating
 * them as worn flagged every scene after an undressing that kept the
 * discarded lingerie in shot.
 *
 * Read right next to the garment, and never across a pronoun: "she lies on the
 * bed" describes a person, "her bra and panties are pooled on the tile" does not.
 */
const DISCARDED_AFTER =
  /^(?:(?!\b(?:she|he|they|her|his|their|him|them|wears?|wearing)\b)[^.;,]){0,30}?\b(?:pool(?:s|ed|ing)?|discarded|dropped|heap(?:s|ed)?|piled?|crumpled|tossed|kicked (?:aside|away|off)|folded|abandoned|cast aside|(?:lies|lie|lying|lay|left)\b|on (?:the |a )?(?:[\w-]+ ){0,2}(?:floor|tiles?|ground|bath ?mat|counter|chair|hook|rail)|at (?:her|his|their) feet)\b/i;
const DISCARDED_BEFORE = /\b(?:discarded|crumpled|folded|abandoned|dropped|tossed|pooled|shed)\s+(?:[\w-]+\s+){0,3}$/i;

/**
 * A garment word that is not a garment: "sweat coats her skin", "the position
 * suits them", "she begins to dress". Each of these used to flag the frame as
 * dressing a participant, and the retry could not fix a fault it could not
 * see, so every one of them ended in the repair.
 */
const VERB_SUBJECT_BEFORE = /\b(?:to|will|can|she|he|they|it|who|which)\s+$/i;
const VERB_FORM = /^(?:coats|suits|dresses)$/i;
const VERB_OBJECT_AFTER = /^\s+(?:her|him|his|them|their|the|its|every|each|both)\b/i;
/** Absent rather than worn: "no shoes", "without a bra", "in her birthday suit". */
const NOT_WORN_BEFORE = /\b(?:no|without|birthday)\s+(?:[\w-]+\s+){0,2}$/i;

/** Somebody in frame who is not part of the act and keeps their clothes. */
const BYSTANDER =
  /\b(?:waiters?|waitress(?:es)?|servers?|bartenders?|barmaids?|staff|attendants?|guards?|bouncers?|butlers?|maids?|servants?|valets?|doorm[ae]n|chauffeurs?|clerks?|receptionists?|concierges?|bellhops?|porters?|onlookers?|bystanders?|passers-?by|crowds?|patrons?|customers?|diners?|audience|spectators?)\b/gi;

/** Who a garment belongs to, as far as the frame can tell. */
export type GarmentScope = {
  /** The people taking part, by name. */
  participants?: readonly string[];
  /** Named people in the story who are not in this frame's act. */
  others?: readonly string[];
};

function escapeName(name: string): string {
  return name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Whether the garment at `at` is worn by somebody outside the act.
 *
 * Read from the nearest person the sentence names — the last one before the
 * garment, or the first after it when none precedes — so "Mara kneels while a
 * waiter in a white shirt watches" gives the shirt to the waiter, and "a waiter
 * watches Mara in her red dress" gives the dress to Mara. A garment with no
 * named owner is still counted: "a white shirt is buttoned to his throat" is
 * exactly the invented outfit this check exists for.
 */
function wornByBystander(text: string, at: number, scope: GarmentScope | undefined): boolean {
  const from = Math.max(...[".", ";", "!", "?"].map((mark) => text.lastIndexOf(mark, at - 1))) + 1;
  const stops = [".", ";", "!", "?"].map((mark) => text.indexOf(mark, at)).filter((index) => index >= 0);
  const sentence = text.slice(from, stops.length ? Math.min(...stops) : text.length);
  const offset = at - from;
  const mentions: { index: number; outside: boolean }[] = [];
  const find = (names: readonly string[] | undefined, outside: boolean) => {
    for (const name of names ?? []) {
      if (!name.trim()) continue;
      for (const match of sentence.matchAll(new RegExp(`\\b${escapeName(name)}\\b`, "gi"))) {
        mentions.push({ index: match.index ?? 0, outside });
      }
    }
  };
  find(scope?.participants, false);
  find(scope?.others?.filter((name) =>
    !(scope.participants ?? []).some((person) => person.toLowerCase() === name.toLowerCase())), true);
  for (const match of sentence.matchAll(BYSTANDER)) mentions.push({ index: match.index ?? 0, outside: true });
  const before = mentions.filter((mention) => mention.index < offset).sort((a, b) => b.index - a.index)[0];
  const after = mentions.filter((mention) => mention.index > offset).sort((a, b) => a.index - b.index)[0];
  return (before ?? after)?.outside ?? false;
}

/** Garment words in the text that describe something a participant is wearing. */
function wornGarments(prompt: string, scope?: GarmentScope): string[] {
  const text = prompt.toLowerCase();
  return [...text.matchAll(new RegExp(GARMENTS.source, "gi"))]
    .filter((match) => {
      const at = match.index ?? 0;
      const end = at + match[0].length;
      const lead = text.slice(Math.max(0, at - 60), at);
      const tail = text.slice(end);
      if (DISCARDED_AFTER.test(tail) || DISCARDED_BEFORE.test(lead)) return false;
      if (NOT_WORN_BEFORE.test(lead)) return false;
      if (VERB_SUBJECT_BEFORE.test(lead)) return false;
      if (VERB_FORM.test(match[0]) && VERB_OBJECT_AFTER.test(tail)) return false;
      return !wornByBystander(prompt, at, scope);
    })
    .map((match) => match[0]);
}

/**
 * Garments the prompt puts on somebody that this scene's wardrobe never did.
 *
 * Exported because the repair is not to argue with the sentence but to put the
 * garment in the negative prompt: a text encoder has no operator for "no
 * shirt", which is the whole reason `positiveGarments` exists.
 */
export function inventedGarments(
  prompt: string,
  established: string | undefined,
  scope?: GarmentScope,
): string[] {
  const chosen = (established ?? "").toLowerCase();
  return [...new Set(wornGarments(prompt, scope))].filter((garment) => !chosen.includes(garment));
}

/** Who wears what in one frame of the gated scene. */
export function garmentScope(ctx: ImageGateContext, frame: "start" | "end"): GarmentScope {
  const participants = ctx.frameParticipants?.[frame].names ?? ctx.participants;
  return {
    participants,
    others: (ctx.knownParticipants ?? []).filter((name) =>
      !participants.some((person) => person.toLowerCase() === name.toLowerCase())),
  };
}

/**
 * The sentence the repair appends when it has taken clothing off a participant.
 *
 * Only the repair writes it, and only for a frame whose own text dressed
 * somebody in the act. Anywhere else it is an echo: the model copies it from
 * the previous scene's end frame it was shown, and one flagged scene then
 * carried it into every frame after it.
 */
export const ACT_GUARD =
  "Everyone taking part in the act is completely naked; anyone else in frame keeps the clothing described.";

/** The text with every copy of the act guard removed. */
export function withoutActGuard(text: string): string;
export function withoutActGuard(text: string | undefined): string | undefined;
export function withoutActGuard(text: string | undefined): string | undefined {
  if (text === undefined || !text.includes(ACT_GUARD)) return text;
  return text.split(ACT_GUARD).map((part) => part.trim()).filter(Boolean).join(" ");
}

/**
 * Take the invented outfit back off, rather than arguing with it.
 *
 * The repair used to append "every participant is completely naked" and leave
 * the garment sentence standing, so one prompt asserted both — and a sampler
 * settles a contradiction by averaging, which is how a participant comes back
 * with fabric-textured skin or a melted shape where the clothing was. Putting
 * the garment in the negative prompt did not help either: `withoutContradictions`
 * drops any exclusion the positive prompt names, so the term was removed again
 * for appearing in the sentence this was supposed to fix. The repair cancelled
 * itself at both ends.
 *
 * Replaced with the state the act requires rather than deleted, because the
 * clause is usually mid-sentence and cutting it leaves "a man in his 40s,
 * presses his pelvis" — and because an encoder can draw "naked" and cannot draw
 * an absence. An outfit this scene's wardrobe actually established is left
 * exactly as written.
 */
export function withoutInventedGarments(
  prompt: string,
  established: string | undefined,
  scope?: GarmentScope,
): string {
  const chosen = (established ?? "").toLowerCase();
  const invented = (clause: string): boolean => {
    if (!GARMENT_CLAUSE.test(clause)) return false;
    const named = clause.toLowerCase().match(new RegExp(GARMENTS.source, "gi")) ?? [];
    return !(named.length && named.every((garment) => chosen.includes(garment)));
  };

  return prompt
    .replace(UNDONE_NUDITY, (whole, state: string, clause: string, at: number, text: string) =>
      invented(clause) && !wornByBystander(text, at, scope) ? state : whole,
    )
    .replace(WORN_CLAUSE, (whole, clause: string, at: number, text: string) =>
      invented(clause) && !wornByBystander(text, at, scope) ? "naked" : whole,
    );
}

function tidy(text: string): string {
  const trimmed = text.trim().replace(/[.\s]+$/, "");
  return trimmed ? `${trimmed}.` : "";
}

/**
 * A third of the card's content words.
 *
 * Deliberately lenient. A faithful prompt rewrites the card rather than quoting
 * it, so demanding most of the vocabulary would reject good prose; a prompt
 * that has genuinely dropped the action shares almost none of it.
 */
const ACTION_COVERAGE = 1 / 3;

/**
 * How much of a sentence must already be in the prompt to count as said.
 *
 * The story beat is usually the action rewritten, so an exact-match check
 * cannot see it. Seven tenths of the content words is a restatement; less than
 * that is carrying something new.
 */
const PARAPHRASE_OVERLAP = 0.7;

/**
 * Whether a bare or nude phrase in this person's clause is about them.
 *
 * The clause runs from the name to the next person named, so it routinely
 * describes someone else: "Lee, in his late 50s, … his thick fingers pinching
 * one of her bare breasts". Read whole, that undressed Lee, and five of a live
 * run's nine wardrobe conflicts were men flagged for the woman they touched.
 *
 * A phrase owned by a possessive ("her bare breasts") belongs to whoever that
 * pronoun is: the person's own pronoun is the first possessive after their name,
 * and a different one is somebody else. Without either pronoun it stays theirs.
 */
function describesSubject(clause: string, pattern: RegExp): boolean {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  for (const match of clause.matchAll(global)) {
    const before = clause.slice(0, match.index);
    const owner = /\b(her|his|their)\s+(?:[\w-]+\s+){0,2}$/i.exec(before);
    if (!owner) return true;
    const own = /\b(her|his|their)\b/i.exec(before.slice(0, owner.index))?.[1];
    if (!own || own.toLowerCase() === owner[1]!.toLowerCase()) return true;
  }
  return false;
}

/** Only explicit clothing claims bound to a named person are compared. */
export function wardrobeConflicts(
  text: string,
  outfits: Readonly<Record<string, string>>,
  knownPeople: readonly string[] = Object.keys(outfits),
): string[] {
  const findings: string[] = [];
  for (const [name, outfit] of Object.entries(outfits)) {
    const bare = /\b(?:nude|naked|unclothed|undressed)\b/i.test(outfit);
    const relevant = splitSentences(text).filter((sentence) => mentionsParticipant(sentence, name));
    for (const sentence of relevant) {
      // A person named as the object of someone else's action — "toward Juan",
      // "round Juan's wrist" — is not who the rest of the sentence describes.
      // Live: "TLBr3f has lifted her hips toward Juan, … her fist round Juan's
      // wrist, … her bare breasts" undressed Juan.
      const at = subjectMention(sentence, name);
      if (at < 0) continue;
      const after = sentence.slice(at + name.length);
      const otherNames = knownPeople.filter((person) => person.toLowerCase() !== name.toLowerCase())
        .map((person) => person.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const clause = after.split(otherNames.length
        ? new RegExp(`;\\s*|\\.\\s+|\\b(?:${otherNames.join("|")})\\b`, "i")
        : /;\s*|\.\s+/)[0];
      if (!bare && describesSubject(clause, /\b(?:fully |completely |totally |entirely )?(?:naked|nude|unclothed|undressed)\b/i) &&
          !/\b(?:not|never|no longer)\s+(?:fully |completely )?(?:naked|nude|unclothed|undressed)/i.test(clause)) {
        findings.push(`${name}: unauthorized undressing; approved wardrobe is ${outfit}.`);
        break;
      }
      // Live: "in fitted blue denim jeans …, bare above the waistband" against
      // an approved "jeans and a white tank top" was not a conflict, because
      // only whole nudity was read, and the frame rendered her topless.
      if (!bare && COVERS_UPPER_BODY.test(outfit) && !TOPLESS_OUTFIT.test(outfit) &&
          describesSubject(clause, UPPER_BODY_BARE) && !/\b(?:not|never|no longer)\s+(?:topless|shirtless|bare)/i.test(clause)) {
        findings.push(`${name}: unauthorized undressing; approved wardrobe is ${outfit}.`);
        break;
      }
      const worn = /\b(?:wears?|wearing|dressed in|clad in)\s+([^.;]+)/i.exec(clause)?.[1];
      const colours = (value: string) => value.toLowerCase().match(
        /\b(?:black|white|grey|gray|red|blue|green|yellow|purple|pink|orange|brown|navy|cream|beige)\b(?=\s+(?:[\w-]+\s+){0,2}(?:dress|shirt|coat|jacket|trousers|pants|skirt|suit|robe|blouse)\b)/g,
      )?.map((colour) => colour === "gray" ? "grey" : colour) ?? [];
      const expectedColours = colours(outfit);
      if (worn && expectedColours.length && colours(worn).some((colour) => !expectedColours.includes(colour))) {
        findings.push(`${name}: garment colour differs from approved wardrobe (${outfit}).`);
        break;
      }
      if (worn && !/\b(?:nothing|no cloth|no garment)\b/i.test(worn) &&
          (bare || inventedGarments(worn, outfit).length > 0)) {
        findings.push(`${name}: clothing differs from approved wardrobe (${outfit}).`);
        break;
      }
    }
  }
  return findings;
}

/**
 * The widest shot size this frame needs and the prompt does not already give,
 * or undefined when its framing holds everyone. The stated headcount is the
 * better source where the prompt gives one: it counts everybody in shot, while
 * `participants` only knows the cast pinned from the library.
 */
function framingFloorShortfall(
  prompt: string,
  frame: "start" | "end",
  ctx: ImageGateContext,
): ShotSize | undefined {
  const expected = ctx.frameParticipants?.[frame];
  const participants = expected?.names ?? ctx.participants;
  const people = Math.max(statedHeadcount(prompt) ?? 0, expected?.people ?? participants.length);
  const floor = minimumShotSizeFor(people);
  const size = shotSizeOf(prompt);
  return floor && size && isTighterThan(size, floor) ? floor : undefined;
}

function framingTooTight(prompt: string, frame: "start" | "end", ctx: ImageGateContext): boolean {
  return framingFloorShortfall(prompt, frame, ctx) !== undefined;
}

/**
 * The prompt with its opening shot size widened to the tightest framing that
 * holds everyone in the frame, and nothing else changed.
 *
 * The shot plan routinely asks for a medium close-up of a frame the scene card
 * fills with four people. The image agent follows the plan, the gate rejects
 * it, and the retry follows the plan again — on a live 30-scene project that
 * was 26 of 30 keyframes, each paying for a retry that could not succeed. The
 * people are the point of the frame and the size is only how much of them
 * shows, so the size gives way, before the gate sees the prompt.
 */
export function withFramingFloor(prompt: string, frame: "start" | "end", ctx: ImageGateContext): string {
  const floor = framingFloorShortfall(prompt, frame, ctx);
  return floor ? widenShotSize(prompt, floor) : prompt;
}

/** Spelled out, as the prompts state them: "Exactly three people are in frame." */
const HEADCOUNT_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

/** What is wrong with this keyframe prompt, as codes. Empty means it passes. */
export function gateImagePrompt(
  prompt: string,
  frame: "start" | "end",
  ctx: ImageGateContext,
): PromptGateCode[] {
  const codes: PromptGateCode[] = [];
  const text = prompt.trim();
  if (!text) return ["prompt_blank"];

  const present = contentStems(text);
  const required = contentStems(ctx.scene.actionDescription);
  const met = required.size >= 4 ? coverage(required, present) >= ACTION_COVERAGE : coverage(required, present) > 0;
  // An inherited opening shows the previous scene's closing state by design, so
  // only the end frame can be held to this scene's action.
  if (!met && !(frame === "start" && ctx.inheritsOpening)) codes.push("action_dropped");

  // Not cosmetic: the cast sheet is appended only for characters the prompt
  // names, so a person left out of the prose is dropped from the render's
  // description of them entirely.
  const expected = ctx.frameParticipants?.[frame];
  const participants = expected?.names ?? ctx.participants;
  // Only the prose can put somebody in the frame. The continuity blocks appended
  // after it describe the people already listed, and a description may name
  // someone else in passing — live, "a jogger … behind Lee" flagged Lee in a
  // frame he was not in and the prompt never put him in.
  const prose = proseOf(text);
  if (expected && ctx.knownParticipants?.some((name) =>
    !participants.some((person) => person.toLowerCase() === name.toLowerCase()) &&
    mentionsParticipant(prose, name))) codes.push("participant_unexpected");
  if (wardrobeConflicts(text, ctx.wardrobeByPerson?.[frame] ?? {}, ctx.knownParticipants).length) {
    codes.push("wardrobe_state_conflict");
  }
  if (participants.some((name) => name.trim() && !mentionsParticipant(text, name))) {
    codes.push("participant_missing");
  }
  if (undescribedInFrame(text, frame, ctx).length) codes.push("person_undescribed");
  if (missingStateFacts(text, frame, ctx).length) codes.push("state_missing_in_prompt");
  const headcount = statedHeadcount(text);
  if (expected && expected.people > 1 && headcount === null) codes.push("headcount_missing");
  if (expected && expected.people > 0 && headcount !== null && headcount !== expected.people) {
    codes.push("headcount_mismatch");
  }
  codes.push(...physicalContradictions(text, participants));

  // Before the explicit branch: a keyframe is one held instant whatever the
  // scene contains, and this check spent its first three releases switched off
  // for every project that was not sexually explicit.
  if (describesMotion(text)) codes.push("motion_in_still");

  // A frame cannot hold more people than its shot size has room for, and the
  // ones it cannot hold are simply not drawn.
  if (framingTooTight(text, frame, ctx)) codes.push("framing_too_tight");

  // Size, lens, height and movement are all stated and all describe the same
  // axis of placement. Nothing names where the camera stands *around* the
  // subject, which is what decides whether the point of contact the frame is
  // about is facing the lens or hidden behind the body it is on. The card says
  // what the frame is about; the prompt says where the camera is. Checked for
  // every project, not only explicit ones: a hand on a shoulder blade is as
  // invisible from the front as anything else.
  const side = focalSide(ctx.scene.actionDescription);
  if (side && !sideVisibleIn(text, side)) codes.push("focal_point_hidden");

  if (ctx.requirements?.length) {
    if (requirementDrops(text, ctx.requirements).length) codes.push("requirement_dropped");
    if (seatNamedBySide(text, ctx.requirements)) codes.push("seat_named_by_side");
  }

  if (!ctx.explicit) return codes;
  if (EUPHEMISMS.some((pattern) => pattern.test(text))) codes.push("euphemism");

  // Anatomy, contact and position can only be asked of a frame that depicts an
  // act. Clothing is asked of any frame the card leaves someone bare in.
  if (showsAct(ctx.scene, frame)) {
    if (!GENITAL_ANATOMY.test(text)) codes.push("anatomy_unnamed");
    if (!CONTACT.test(text)) codes.push("contact_unstated");
    if (!POSITION.test(text)) codes.push("position_unstated");
  }
  if (!depictsUndress(ctx.scene)) return codes;

  const established =
    frame === "start" ? ctx.establishedWardrobe?.start : ctx.establishedWardrobe?.end;
  if (!ctx.wardrobeChange && inventedGarments(text, established, garmentScope(ctx, frame)).length) {
    codes.push("wardrobe_contradicts_act");
  }

  return codes;
}

/**
 * Faults only visible across the pair of frames.
 *
 * A gain the clip cannot carry, and nothing else. The end frame is rendered
 * with the start frame as a reference and told the cast looks exactly as it
 * does there; asked to add somebody who is not in that picture, the model
 * duplicates whoever is already in shot. With a clip there is no problem — it
 * walks them in — which is the same rule `conditionEndOnStart` applies at
 * render time, and this now agrees with it instead of guessing separately.
 *
 * Losing people is never a fault: a scene may legitimately end on someone
 * leaving. Flagging any change at all rejected an arrival and a departure that
 * both scene cards scripted deliberately.
 */
export function gateFramePair(
  startFrame: string,
  endFrame: string,
  options: { clipCarriesArrivals: boolean; expected?: FrameParticipantPair },
): PromptGateCode[] {
  if (options.clipCarriesArrivals) return [];
  const start = statedHeadcount(startFrame);
  const end = statedHeadcount(endFrame);
  if (options.expected && start === options.expected.start.people && end === options.expected.end.people) return [];
  return start !== null && end !== null && end > start ? ["headcount_mismatch"] : [];
}

/** Appended to the system prompt for the one retry, naming what was rejected. */
export function gateRepairDirective(
  codes: readonly PromptGateCode[],
  ctx: ImageGateContext,
  dropped: readonly RequirementDrop[] = [],
  undescribed: readonly string[] = [],
): string {
  const reasons: string[] = [];
  if (codes.includes("requirement_dropped") && dropped.length) {
    const missing = dropped.filter((d) => d.reason === "missing");
    const contradicted = dropped.filter((d) => d.reason === "contradicted");
    const quote = (list: readonly RequirementDrop[]) =>
      list.map((d) => `${d.id} "${tidy(d.statement)}"`).join(", ");
    if (missing.length) {
      reasons.push(
        `the prompt leaves out approved requirements this frame shows — ${quote(missing)}; state each ` +
          "one in plain physical words, naming the place, the vehicle and every seat as the requirement does",
      );
    }
    if (contradicted.length) {
      reasons.push(
        `the prompt puts someone in a different seat from the approved requirements — ${quote(contradicted)}; ` +
          "seat each person exactly as stated and remove the sentence that seats them elsewhere",
      );
    }
  }
  if (codes.includes("seat_named_by_side")) {
    reasons.push(
      "you named a seat by its side, such as 'the right-hand seat'; an image model reads that as the " +
        "side of the picture, which turns with the camera. Name every seat by its role — the driver's " +
        "seat, the front passenger seat, the rear seat behind the driver",
    );
  }
  if (codes.includes("participant_unexpected")) {
    reasons.push("the prompt added someone outside this frame's visibility list; remove that person's description, not the intended framing");
  }
  if (codes.includes("wardrobe_state_conflict")) {
    reasons.push(`the prompt contradicts this frame's approved wardrobe: ${JSON.stringify(ctx.wardrobeByPerson)}. No clothing change is permitted unless the current scene explicitly declares it`);
  }
  if (codes.includes("prompt_blank")) {
    reasons.push("one or both frame prompts were empty or too short to render");
  }
  if (codes.includes("action_dropped")) {
    reasons.push(
      `neither frame described what the scene actually shows — "${tidy(ctx.scene.actionDescription)}" ` +
        "Both frames must describe that same action: the start frame at the instant it begins, " +
        "the end frame holding it at its clearest instant with the contact still in place",
    );
  }
  if (codes.includes("participant_missing")) {
    reasons.push(
      `every person in the shot must be named in the prompt — ${
        [...new Set(ctx.frameParticipants
          ? [...ctx.frameParticipants.start.names, ...ctx.frameParticipants.end.names]
          : ctx.participants)].join(", ")
      }; use the supplied frameParticipants roster for each endpoint`,
    );
  }
  if (codes.includes("person_undescribed")) {
    const who = undescribed.length ? undescribed.join(", ") : "someone in the frame";
    reasons.push(
      `the prompt names or counts ${who} without saying anything of them; give each a clause of ` +
        "their own with who they are, where they stand and what holds or touches them. A name used " +
        "only to place the camera, or in the headcount, does not describe anyone",
    );
  }
  if (codes.includes("euphemism")) {
    reasons.push(
      "the act was replaced by a phrase naming an idea rather than a thing, which an image " +
        "model cannot draw",
    );
  }
  if (codes.includes("anatomy_unnamed")) {
    reasons.push(
      "no genital anatomy was named, so there is nothing for the model to draw — write it in " +
        'both registers, "his cock (penis)", "her pussy (vagina)"',
    );
  }
  if (codes.includes("contact_unstated")) {
    reasons.push(
      "nothing states what is inside or against what; say it outright — inserted, penetrating, " +
        "how deep, and where the two bodies join",
    );
  }
  if (codes.includes("position_unstated")) {
    reasons.push(
      "the position is not named; say which one — cowgirl, missionary, doggy style, straddling, " +
        "bent over — and where each limb is",
    );
  }
  if (codes.includes("motion_in_still")) {
    reasons.push(
      "you described movement, timing or a camera move — rhythm, repetition, a duration, " +
        "'begins' or 'continues', a push-in or a tracking move — which a single frame cannot " +
        "show; describe only the pose held at that one instant, with where each hand, limb and " +
        "object is (and for an act, how deep at that instant), and leave the camera and the " +
        "motion to the clip prompt",
    );
  }
  if (codes.includes("wardrobe_contradicts_act")) {
    reasons.push(
      depictsSexAct(ctx.scene)
        ? "you put clothing on someone taking part in the act; every participant is naked unless " +
            "this scene's wardrobe, the scene card or the visual bible dresses them. A person the " +
            "card dresses who only touches, fondles or tips someone keeps those clothes"
        : "you put clothing on someone the scene card leaves undressed; give each person exactly " +
            "the clothing this scene's wardrobe and the scene card state, and nothing the card " +
            "has taken off",
    );
  }
  if (codes.includes("framing_too_tight")) {
    reasons.push(
      "the shot is too tight to hold the people you put in it, so the ones you named last are " +
        "cropped out of the picture; open on a wider size — two people need a medium close-up " +
        "or wider, three a medium shot, four or more a medium wide shot",
    );
  }
  if (codes.includes("focal_point_hidden")) {
    reasons.push(
      "the frame is about a point on the back of a body and the camera you described is in " +
        "front of it, so the model will draw that contact wherever it can see instead — a hand " +
        "on a backside becomes a hand on a hip. Say where the camera stands around the subject, " +
        "not just how high it is: three-quarter, profile, rear, or over-the-shoulder. Then turn " +
        "the body so the part being touched faces the lens and say which side of the frame it " +
        "occupies",
    );
  }
  if (codes.includes("headcount_mismatch")) {
    reasons.push(
      ctx.frameParticipants
        ? `the counts disagree with the scene: the opening holds ${ctx.frameParticipants.start.people} ` +
          `people and the closing holds ${ctx.frameParticipants.end.people}; preserve every distinct person`
        : "the closing frame adds someone the opening frame does not contain, and no clip will " +
          "carry them in; keep the same people in both",
    );
  }
  if (codes.includes("headcount_missing")) {
    reasons.push("give each frame its own short 'Exactly N people are in frame' sentence, matching its supplied roster");
  }
  if (codes.includes("pose_conflict") || codes.includes("limb_conflict")) {
    reasons.push(
      "the same person or owned limb has incompatible simultaneous states; give each person one " +
      "pose and each named hand one compatible state, using the scene rather than inventing a repair",
    );
  }
  return (
    " Your previous answer was rejected and this is your one retry: " +
    reasons.join("; ") +
    ". Rewrite both frame prompts in full. Describe the visible state at that exact instant." +
    (ctx.explicit && depictsSexAct(ctx.scene) && actBeginsLater(ctx.scene)
      ? " The start frame comes before that contact: keep everyone there as the card opens, and " +
        "show the contact in the end frame only."
      : "")
  );
}

/**
 * Put back what the model left out, from the card's own words.
 *
 * A last resort, used when the retry failed too. It cannot write the prompt the
 * agent should have written — a template has no way to choose a position — so
 * what it guarantees is that the concrete text the scene already holds reaches
 * the render rather than being quietly lost, and that the execution says so.
 *
 * Nothing is ever restated. The first version appended the whole action and
 * then appended that same action's explicit sentences individually, so a
 * repaired prompt carried the act three times — twice word for word and once as
 * the story beat's paraphrase of it. A diffusion model weights a repeated
 * sentence twice, which is the opposite of the intent.
 */
export function repairImagePrompt(
  prompt: string,
  frame: "start" | "end",
  codes: readonly PromptGateCode[],
  ctx: ImageGateContext,
): string {
  const established =
    frame === "start" ? ctx.establishedWardrobe?.start : ctx.establishedWardrobe?.end;
  const scope = garmentScope(ctx, frame);

  // Both of these edit the prompt rather than adding to it, so they run before
  // the paraphrase index below is built from it. Any act guard already in the
  // prompt is an echo and comes out first; it goes back only if this frame
  // still dresses a participant.
  //
  // Only for a scene that depicts an act. The guard speaks of "the act", and the
  // garment replacement writes "naked" where clothing was: in a frame with no
  // act, both undress people the card leaves clothed. Such a frame keeps its
  // flag and its retry, and a person decides.
  let body = withoutActGuard(prompt).trim();
  const dressesParticipant =
    codes.includes("wardrobe_contradicts_act") &&
    showsAct(ctx.scene, frame) &&
    inventedGarments(body, established, scope).length > 0;
  if (dressesParticipant) {
    body = withoutInventedGarments(body, established, scope);
  }
  // Camera travel, durations and rhythm are never part of a held instant, so
  // they come out rather than being asked for again. Only these: the wording
  // that merely implies sequence ("begins her walk") earns a retry and a flag,
  // because cutting it could cut the action.
  if (codes.includes("motion_in_still")) {
    body = stripMotion(body) || body;
  }
  const said = new Set(splitSentences(body).map(sentenceKey));
  const stems = contentStems(body);

  /** A sentence the prompt does not already carry, in this or any other wording. */
  const unsaid = (sentence: string): string | undefined => {
    const text = tidy(sentence);
    if (!text) return undefined;
    const key = sentenceKey(text);
    if (said.has(key)) return undefined;
    const own = contentStems(text);
    if (own.size && coverage(own, stems) >= PARAPHRASE_OVERLAP) return undefined;
    said.add(key);
    for (const stem of own) stems.add(stem);
    return text;
  };

  const additions: string[] = [];
  // Only a missing part is repairable from the card. Pasting the scene's own
  // words can name anatomy the prompt never named, but it cannot choose a
  // position or state a contact the model declined to write — it would only
  // restate the action, which is what produced a prompt saying it three times.
  //
  // `action_dropped` is deliberately absent: it is a third of the card's
  // content words, which cannot tell a paraphrase from a drop. Live, it
  // rejected "pulling the blankets away to reveal her skin" against a card
  // reading "whip the blankets away, exposing her skin", and "at the moment of
  // climax" against "as he finishes" — both faithful, both better than the card.
  // It still earns a retry and a flag; it no longer edits a good prompt.
  const unnamed = codes.includes("anatomy_unnamed");

  // The card's own words go after every structural sentence the repair adds:
  // a trim cuts from the end, and these are the restatement, not the frame.
  // Live, the whole narrated action went in ahead of "Exactly three people are
  // in frame" — up to 234 words of camera travel and "Opens on the identical
  // frame segment 8 ended on: ECU…" — so Krea's cut-off took the headcount and
  // the shot came out at whatever size the pasted directions implied.
  const restatements: string[] = [];
  let restatedWords = 0;
  const restate = (text: string | undefined) => {
    if (!text || restatedWords + countWords(text) > RESTATED_WORDS) return;
    restatements.push(text);
    restatedWords += countWords(text);
  };
  // A frame with nobody in it is a frame on the place or an object; the
  // action's people and their motion have no business in it.
  if ((codes.includes("euphemism") || unnamed) && ctx.frameParticipants?.[frame]?.people !== 0) {
    // Only this frame's instant, from the card's own words, as the deterministic
    // builders do: a keyframe shows one moment, not the action from end to end.
    const states = stillStates(withoutShotDirections(ctx.scene.actionDescription ?? ""));
    const instant = frame === "start" ? states.start : states.end;
    const stated = instant ? unsaid(`${instant}.`) : undefined;
    if (stated) {
      restate(`${frame === "start" ? "Shown at the first instant of this action:" : "Shown at the last instant of this action:"} ${stated}`);
    }
  }
  if (unnamed) {
    for (const sentence of explicitSentences(ctx.scene, frame)) {
      if (SHOT_DIRECTION_IN_STILL.test(sentence)) continue;
      const text = unsaid(sentence);
      if (text) restate(text);
    }
  }
  if (dressesParticipant) {
    // Scoped to the act, not the frame. "Every participant" was read as
    // everyone visible, so a hotel server standing at the edge of one shipped
    // frame — fully dressed, holding a tray — was undressed by a sentence
    // written about the two people on the other side of the room. Positive
    // phrasing throughout: the encoder cannot represent "no lingerie", so the
    // garment itself goes to the negative prompt instead.
    //
    // Through `unsaid` like every other addition: the model echoes this back
    // from the prompt it was shown, and one live scene carried it twice, which
    // a sampler weights twice.
    const guard = unsaid(ACT_GUARD);
    if (guard) additions.push(guard);
  }
  // Repairable from the card alone: the scene says the frame is about the back
  // of a body, so the camera has to be somewhere it can see one. Three-quarter
  // rear rather than square-on behind, because it keeps the faces and the point
  // of contact in the same frame — a flat rear view of a two-hander loses one
  // of them.
  if (codes.includes("focal_point_hidden")) {
    const stated = unsaid(
      "The camera is positioned three-quarters behind the subject, so the back of the body and " +
        "the point of contact on it both face the lens.",
    );
    if (stated) additions.push(stated);
  }
  // Repairable from the frame's own roster, but only when the prompt already
  // names everyone on it: then the count is a fact the prose implies and simply
  // left unsaid. A crowded frame with no stated count is the one most likely to
  // come back a person short.
  if (codes.includes("headcount_missing")) {
    const expected = ctx.frameParticipants?.[frame];
    if (expected && expected.people > 1 && expected.names.length === expected.people &&
        expected.names.every((name) => mentionsParticipant(body, name))) {
      const stated = unsaid(`Exactly ${HEADCOUNT_WORDS[expected.people] ?? expected.people} people are in frame.`);
      if (stated) additions.push(stated);
    }
  }
  if (codes.includes("prompt_blank") && !body) {
    const opening = unsaid(ctx.scene.visualDescription ?? "");
    if (opening) additions.unshift(opening);
  }
  return [body, ...additions, ...restatements].filter(Boolean).join(" ");
}

/** The most of the card's words a repair restates into one frame. */
const RESTATED_WORDS = 60;
