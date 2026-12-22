import {
  HEADCOUNT_SENTENCE, PART_OF_BODY, describingSentences, namesOf, physicalContradictions,
} from "@/lib/agents/frame-contract";
import { countWords, splitSentences } from "@/lib/agents/media-prompt-spec";
import { isRealisticStyle } from "@/lib/agents/physical-wording";
import { framePromptBody } from "@/lib/agents/scene-cast";
import { isNewShotTransition, isTightShot } from "@/lib/media/seam";
import type { Project } from "@/lib/schemas/project";
import type {
  FrameState, HandState, ObjectState, PersonState, SceneState, SceneStates, StateChange,
} from "@/lib/schemas/scene-state";
import { cardFingerprint, type CardText } from "@/lib/storyboard/card-fingerprint";
import { DEFAULT_SCENE_CONTINUITY } from "@/lib/types";

/**
 * The physical state of a storyboard, carried from scene to scene and put into
 * words. Pure: reading the cards is `scene-state-agent.ts`, and what is wrong
 * with a state is `state-gate.ts`.
 */

/** Whether this project's bodies and objects are tracked. A look where they need not obey physics never is. */
export function physicalChecksOn(project: Pick<Project, "physicalChecks" | "style">): boolean {
  return project.physicalChecks === "on" && isRealisticStyle(project.style);
}

type StateScene = CardText & { id: string; transitionIn?: string };

/** A state only while the card it was read from still says the same thing. */
export function currentState(states: SceneStates | undefined, scene: StateScene): SceneState | undefined {
  const state = states?.[scene.id];
  return state && state.card === cardFingerprint(scene) ? state : undefined;
}

/**
 * The scenes whose card has still to be read: never read, or changed since. A
 * correction made by hand is not one of them, even once its card has changed,
 * because nothing reads over it unless asked.
 */
export function unreadScenes<S extends StateScene>(scenes: readonly S[], states: SceneStates | undefined): S[] {
  return scenes.filter((scene) => !currentState(states, scene) && states?.[scene.id]?.source !== "user");
}

// ---------------------------------------------------------------------------
// Names. The reader is told to use the same words every time and mostly does.

const LEADING = new Set(["the", "a", "an", "his", "her", "their", "its"]);

/** "Alex's shirt" is about the shirt: a possessive is kept apart from the person it names. */
const wordsOf = (text: string): string[] =>
  text.toLocaleLowerCase().replace(/['\u2019]s\b/g, "s").split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !LEADING.has(word));

function sameWords(a: string, b: string): boolean {
  const [one, two] = [wordsOf(a), wordsOf(b)];
  if (!one.length || !two.length) return false;
  return one.every((word) => two.includes(word)) || two.every((word) => one.includes(word));
}

/** "Elena" and "Elena Marquez"; never "Alex" and "Alex's brother". */
export const samePerson = sameWords;
/** "the key" and "the brass key", but not "the brass key" and "the steel key". */
export const sameThing = sameWords;

/** The word a thing goes by: "key" of "the small brass key". */
export function headNoun(name: string): string {
  return wordsOf(name.split(/\s+(?:of|with|from|in|on|at)\s+/i)[0]!).at(-1) ?? "";
}

const stated = (value: string): boolean => Boolean(value.trim()) && value.trim().toLocaleLowerCase() !== "unstated";
export const nobody = (holder: string): boolean => /^(?:nobody|no one|none|no-one)$/i.test(holder.trim());
export const holderStated = (object: ObjectState): boolean => stated(object.holder);

const CLOTHING =
  /^(?:t-?shirt|shirt|blouse|top|vest|waistcoat|jacket|coat|blazer|suit|sweater|jumper|hoodie|cardigan|dress|gown|skirt|trousers|pants|jeans|shorts|leggings|underwear|bra|briefs|boxers|panties|socks?|shoes?|boots?|sneakers|sandals|gloves?|hat|cap|helmet|scarf|tie|belt|apron|uniform|overalls|jumpsuit|robe|mask|hood|glasses|sunglasses|goggles|watch|necklace|bracelet|earrings?|brooch|badge|medal|lanyard|holster|harness|collar|clothes|clothing)$/i;
const BODY = new RegExp(`^${PART_OF_BODY}$`, "i");

/**
 * Whether a listed object is clothing, the restraint itself or part of a body.
 *
 * The reader lists these with the things people carry. They move with whoever
 * wears them, so a rule about who has an object says nothing about them.
 */
export function isWorn(object: ObjectState, people: readonly PersonState[]): boolean {
  const noun = headNoun(object.name);
  return CLOTHING.test(noun) || BODY.test(noun) || /\bworn\b/i.test(object.where) ||
    people.some((person) => stated(person.restraint.by) && sameThing(person.restraint.by, object.name));
}

// ---------------------------------------------------------------------------
// Carrying state forward

export type ResolvedState = {
  start: FrameState;
  end: FrameState;
  changes: StateChange[];
  /** Where this scene opens on the last one's ending: that ending, and what this card said of it. */
  seam?: { before: FrameState; stated: FrameState };
};

const personIn = (people: readonly PersonState[], name: string) => people.find((p) => samePerson(p.name, name));
const objectIn = (objects: readonly ObjectState[], name: string) => objects.find((o) => sameThing(o.name, name));

const keepHand = (known: HandState, next: HandState): HandState => next.does === "unstated" ? known : next;

/** What `next` states, with whatever it leaves unstated taken from what was last known. */
function personAfter(known: PersonState | undefined, next: PersonState): PersonState {
  if (!known) return next;
  const { restraint } = next;
  return {
    ...next,
    posture: next.posture === "unstated" ? known.posture : next.posture,
    place: stated(next.place) ? next.place : known.place,
    leftHand: keepHand(known.leftHand, next.leftHand),
    rightHand: keepHand(known.rightHand, next.rightHand),
    restraint: restraint.state === "unstated" ? known.restraint
      : restraint.state === "held" && known.restraint.state === "held"
        ? { ...restraint, by: stated(restraint.by) ? restraint.by : known.restraint.by, to: stated(restraint.to) ? restraint.to : known.restraint.to }
        : restraint,
  };
}

function objectAfter(known: ObjectState | undefined, next: ObjectState): ObjectState {
  if (!known || holderStated(next)) return next;
  return { ...next, holder: known.holder, where: stated(next.where) ? next.where : known.where };
}

const frameAfter = (known: FrameState, next: FrameState): FrameState => ({
  people: next.people.map((person) => personAfter(personIn(known.people, person.name), person)),
  objects: next.objects.map((object) => objectAfter(objectIn(known.objects, object.name), object)),
});

/** The opening of a scene that carries on: the last ending, filled in by what this card adds. */
function openingFrom(before: FrameState, own: FrameState): FrameState {
  const filled = frameAfter(own, before);
  return {
    people: [...filled.people, ...own.people.filter((person) => !personIn(before.people, person.name))],
    objects: [...filled.objects, ...own.objects.filter((object) => !objectIn(before.objects, object.name))],
  };
}

/**
 * Every scene's state with the gaps filled, walking the storyboard in order the
 * way `wardrobeTimeline` does.
 *
 * Where a scene carries on from the one before, it opens on that scene's ending,
 * and "unstated" never overwrites something known. A real cut starts bodies
 * afresh and keeps only who has what. A scene with no state read, or one whose
 * card has changed since, breaks the chain: nobody knows what happened in it.
 */
export function sceneStateTimeline(
  project: Pick<Project, "physicalChecks" | "style" | "sceneContinuity">,
  scenes: readonly StateScene[],
  states: SceneStates | undefined,
): Map<string, ResolvedState> {
  const timeline = new Map<string, ResolvedState>();
  if (!states || !physicalChecksOn(project)) return timeline;
  const separateShots = (project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "cut";
  let before: FrameState | undefined;
  for (const scene of scenes) {
    const own = currentState(states, scene);
    if (!own) { before = undefined; continue; }
    const cut = separateShots || isNewShotTransition(scene.transitionIn);
    const start = !before ? own.start
      : cut ? { ...own.start, objects: frameAfter(before, own.start).objects }
        : openingFrom(before, own.start);
    const end = frameAfter(start, own.end);
    timeline.set(scene.id, {
      start, end, changes: own.changes,
      ...(before && !cut ? { seam: { before, stated: own.start } } : {}),
    });
    before = end;
  }
  return timeline;
}

// ---------------------------------------------------------------------------
// In words

const VERB: Partial<Record<PersonState["posture"], string>> = {
  standing: "stands", sitting: "sits", kneeling: "kneels", crouching: "crouches",
  lying: "lies", leaning: "leans", hanging: "hangs",
};
const PLACED = /^(?:against|at|on|in|inside|by|near|beside|behind|below|beneath|under|above|over|between|to|from|within|along|across|around|before|facing|next to|in front of)\b/i;
/** "seated in the left pocket", "still tucked inside her sleeve": the place is what follows. */
const HOW_IT_RESTS = new RegExp(`^(?:still\\s+|now\\s+)?(?:[a-z]+(?:ed|ing)|held|kept|hung|laid|left|set|caught)\\s+(?=${PLACED.source.slice(1)})`, "i");
const HEIGHT_WORDS: Partial<Record<HandState["height"], string>> = {
  above_head: "above the head", head: "at head height", chest: "at chest height",
  waist: "at waist height", floor: "at floor level",
};

const tidy = (text: string): string => text.replace(/\s+/g, " ").replace(/^[\s,;:.]+|[\s,;:.]+$/g, "");
const determined = /^(?:the|a|an|his|her|their|its|two|both|some|\S+['\u2019]s)\s/i;
const theThing = (name: string): string => determined.test(name) ? tidy(name).replace(/^The\b/, "the") : `the ${tidy(name)}`;
/** "a harness", "handcuffs": what holds someone, with an article where it needs one. */
const aThing = (name: string): string => {
  const thing = tidy(name);
  if (determined.test(`${thing} `) || /s$/i.test(thing)) return thing;
  return `${/^[aeiou]/i.test(thing) ? "an" : "a"} ${thing}`;
};
const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

export const heldBy = ({ restraint }: PersonState): string =>
  (stated(restraint.by) ? `held by ${aThing(restraint.by)}` : "held in place") +
  (stated(restraint.to) ? ` fixed to ${theThing(restraint.to.replace(/^(?:to|onto)\s+/i, ""))}` : "");

/** One thing about a frame that a prompt has to say, and the sentence that says it. */
export type StateFact = {
  kind: "restraint" | "object";
  /** Whoever is held, or has the object. Absent when nobody has it. */
  who?: string;
  /** What holds them, or the object. */
  what: string;
  sentence: string;
  /** The same without the pose, for a prompt that already gives another. */
  plain?: string;
};

/** The most the inserted sentences may add to one prompt. */
export const STATE_LINE_WORDS = 40;

function restraintFact(person: PersonState, who: string): StateFact {
  const place = tidy(person.place.split(/[,;]/)[0]!);
  const verb = VERB[person.posture];
  const stance = verb && PLACED.test(place) && countWords(place) <= 8 ? `${verb} ${place}, ` : "is ";
  const raised = person.leftHand.height === "above_head" && person.rightHand.height === "above_head";
  return {
    kind: "restraint", who, what: person.restraint.by,
    sentence: sentence(`${who} ${stance}${heldBy(person)}${raised ? ", both hands above the head" : ""}`),
    plain: sentence(`${who} is ${heldBy(person)}`),
  };
}

function objectFact(object: ObjectState, who: string | undefined): StateFact | undefined {
  const where = tidy(object.where).replace(HOW_IT_RESTS, "");
  const placed = PLACED.test(where) && countWords(where) <= 10;
  const thing = theThing(object.name);
  if (!who) return placed ? { kind: "object", what: object.name, sentence: sentence(`${thing} is ${where}`) } : undefined;
  const text = placed && namesOf(where, who).length ? `${thing} is ${where}`
    : `${who} has ${thing}${placed ? ` ${where}` : ""}`;
  return { kind: "object", who, what: object.name, sentence: sentence(text) };
}

/**
 * What this frame's prompt has to say: who is held and by what, then who has
 * each object that somebody carries, for the people the frame shows.
 *
 * An object counts once a person has it at either end of the scene, so a door
 * or a column never does. Cut at `limit` words, restraints first.
 */
export function stateFacts(
  state: ResolvedState,
  frame: "start" | "end",
  visible: readonly string[],
  limit = STATE_LINE_WORDS,
): StateFact[] {
  const { people, objects } = state[frame];
  const shown = (name: string) => visible.find((person) => samePerson(person, name));
  const everyone = [...state.start.people, ...state.end.people];
  const carried = (object: ObjectState) => [state.start, state.end].some((side) => {
    const same = objectIn(side.objects, object.name);
    return same !== undefined && holderStated(same) && !nobody(same.holder);
  });
  const facts = [
    ...people.flatMap((person) => {
      const who = shown(person.name);
      return who && person.restraint.state === "held" ? [restraintFact(person, who)] : [];
    }),
    ...objects.flatMap((object) => {
      if (!holderStated(object) || isWorn(object, everyone) || !carried(object)) return [];
      const who = nobody(object.holder) ? undefined : shown(object.holder);
      const fact = who || nobody(object.holder) ? objectFact(object, who) : undefined;
      return fact ? [fact] : [];
    }),
  ];
  let words = 0;
  return facts.filter((fact) => {
    const cost = countWords(fact.sentence);
    if (words + cost > limit) return false;
    words += cost;
    return true;
  });
}

// ---------------------------------------------------------------------------
// In a prompt

const HELD_FAST =
  /\b(?:(?:hand)?cuff\w*|shackl\w+|chain(?:s|ed)|bound|tied|roped|strapp\w+|clipp\w+|lock(?:s|ed)|pinned|tether\w*|restrain\w*|trapped|buckled|fastened|secured|held (?:in place|fast|by))\b/i;

const nounPattern = (noun: string): RegExp =>
  new RegExp(`\\b${noun.replace(/s$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:s|es)?\\b`, "i");

const names = (text: string, person: string): boolean => namesOf(text, person).length > 0;

/** The part of a sentence that is about one person: from their name to the next one. */
function partAbout(text: string, person: string, people: readonly string[]): string {
  const at = Math.min(...namesOf(text, person).flatMap((p) => [...text.matchAll(p)].map((m) => m.index)));
  const others = people.filter((other) => other !== person)
    .flatMap((other) => namesOf(text, other).flatMap((p) => [...text.matchAll(p)].map((m) => m.index)));
  const next = others.filter((index) => index > at);
  return others.length ? text.slice(at, next.length ? Math.min(...next) : undefined) : text;
}

/** The sentences of a body that state a fact; empty when it leaves the fact out. */
function sentencesStating(body: string, fact: StateFact, people: readonly string[]): string[] {
  const sentences = splitSentences(body).filter((text) => !HEADCOUNT_SENTENCE.test(text));
  const alone = people.length <= 1;
  if (fact.kind === "restraint") {
    const noun = headNoun(fact.what);
    const holds = (text: string) => HELD_FAST.test(text) || (noun.length > 2 && nounPattern(noun).test(text));
    const own = new Set(describingSentences(sentences, fact.who!, people));
    return sentences.filter((text) => alone ? holds(text)
      : names(text, fact.who!) ? holds(partAbout(text, fact.who!, people)) : own.has(text) && holds(text));
  }
  const noun = headNoun(fact.what);
  if (!noun) return [];
  return sentences.filter((text, i) => {
    if (!nounPattern(noun).test(text)) return false;
    if (!fact.who || alone || names(text, fact.who)) return true;
    if (people.some((person) => names(text, person))) return false;
    // "The key sits in that pocket" belongs to whoever the sentence before it ends on.
    const last = sentences.slice(0, i).reverse().find((earlier) => people.some((person) => names(earlier, person)));
    if (!last) return false;
    const lastNamed = people.map((person) => ({
      person, at: Math.max(-1, ...namesOf(last, person).flatMap((p) => [...last.matchAll(p)].map((m) => m.index))),
    })).sort((a, b) => b.at - a.at)[0]!;
    return samePerson(lastNamed.person, fact.who);
  });
}

/** Too tight a frame to show how someone is held or what is in their pocket. */
const readable = (text: string): boolean => Boolean(text.trim()) && !text.trimStart().startsWith("{") && !isTightShot(text);

/** The facts this frame's prompt leaves out. None where the shot is too tight to show them. */
export function missingFacts(prompt: string, facts: readonly StateFact[], people: readonly string[]): StateFact[] {
  if (!facts.length || !readable(prompt)) return [];
  const body = framePromptBody(prompt);
  return facts.filter((fact) => !sentencesStating(body, fact, people).length);
}

/** The sentences that carry the state, which a trim must not cut. */
export function sentencesCarrying(prompt: string, facts: readonly StateFact[], people: readonly string[]): string[] {
  const body = framePromptBody(prompt);
  return facts.flatMap((fact) => sentencesStating(body, fact, people).slice(0, 1));
}

/**
 * State what the prompt left out, after the headcount or else after the framing.
 *
 * In the written part, ahead of the appended cast and wardrobe blocks: those are
 * rebuilt from the project, and a sentence among them would read as stale. Each
 * fact is judged on its own, so a second pass finds nothing left to add.
 */
export function withStateFacts(prompt: string, facts: readonly StateFact[], people: readonly string[]): string {
  const missing = missingFacts(prompt, facts, people);
  if (!missing.length) return prompt;
  const body = framePromptBody(prompt);
  const sentences = splitSentences(body);
  const after = sentences.find((text) => HEADCOUNT_SENTENCE.test(text)) ?? sentences[0]!;
  const at = body.indexOf(after) + after.length;
  const stop = /[.!?]["'\u201d\u2019]?$/.test(after) ? "" : ".";
  const stating = (line: string) => `${body.slice(0, at)}${stop} ${line}${body.slice(at)}${prompt.slice(body.length)}`;
  const full = stating(missing.map((fact) => fact.sentence).join(" "));
  // A pose of its own could contradict the one the prompt gives.
  return physicalContradictions(full, people).length > physicalContradictions(prompt, people).length
    ? stating(missing.map((fact) => fact.plain ?? fact.sentence).join(" "))
    : full;
}

/** The prompt without the sentences added here, which say nothing of what anyone looks like. */
export function withoutStateFacts(prompt: string, facts: readonly StateFact[]): string {
  return facts.flatMap((fact) => [fact.sentence, ...(fact.plain ? [fact.plain] : [])])
    .reduce((text, added) => text.replace(added, ""), prompt);
}

// ---------------------------------------------------------------------------
// In a request

const HAND_WORDS: Record<HandState["does"], string> = {
  free: "free", holds: "holding", touches: "touching", reaches: "reaching for", bound: "bound", unstated: "",
};

function handWords(hand: HandState): string {
  if (hand.does === "unstated") return "";
  return [HAND_WORDS[hand.does], stated(hand.target) && hand.does !== "free" && hand.does !== "bound" ? tidy(hand.target) : "",
    HEIGHT_WORDS[hand.height] ?? ""].filter(Boolean).join(" ");
}

function personWords(person: PersonState): string {
  const [left, right] = [handWords(person.leftHand), handWords(person.rightHand)];
  return `${person.name}: ` + [
    [person.posture === "unstated" ? "" : person.posture, stated(person.place) ? tidy(person.place) : ""].filter(Boolean).join(", "),
    left && left === right ? `both hands ${left}` : [left && `left hand ${left}`, right && `right hand ${right}`].filter(Boolean).join("; "),
    person.restraint.state === "held" ? heldBy(person) : person.restraint.state === "free" ? "not held by anything" : "",
  ].filter(Boolean).join("; ");
}

function objectWords(object: ObjectState): string {
  const who = nobody(object.holder) ? "nobody has it" : `${object.holder} has it`;
  return `${tidy(object.name)}: ${who}${stated(object.where) ? `, ${tidy(object.where)}` : ""}`;
}

/** One frame's state as short lines, for a model to read and to quote. */
function frameWords(state: ResolvedState, frame: "start" | "end", visible?: readonly string[]): string[] {
  const { people, objects } = state[frame];
  const shown = (name: string) => visible === undefined || visible.some((person) => samePerson(person, name));
  return [
    ...people.filter((person) => shown(person.name)).map(personWords),
    ...objects.filter((object) => holderStated(object) && !isWorn(object, people) && (nobody(object.holder) || shown(object.holder)))
      .map(objectWords),
  ].filter((line) => !/:\s*$/.test(line));
}

/** The scene card's one line: who is held, and who has what, when the scene ends. */
export function stateSummary(state: Pick<SceneState, "start" | "end">): string {
  const { people, objects } = state.end;
  const everyone = [...state.start.people, ...people];
  const parts = [
    ...people.filter((person) => person.restraint.state === "held").map((person) => `${person.name}: ${heldBy(person)}`),
    ...objects.filter((object) => holderStated(object) && !nobody(object.holder) && !isWorn(object, everyone))
      .map((object) => `${tidy(object.name)}: ${object.holder}`),
  ];
  return parts.length ? parts.join(" · ") : "nobody held, nothing carried";
}

export type StateWords = { start: string[]; end: string[]; changes: string[] };

export function stateWords(
  state: ResolvedState,
  visible?: { start: readonly string[]; end: readonly string[] },
): StateWords {
  return {
    start: frameWords(state, "start", visible?.start),
    end: frameWords(state, "end", visible?.end),
    changes: state.changes.map((change) => `${tidy(change.subject)}: ${tidy(change.change)} ("${tidy(change.cause)}")`),
  };
}

/** What the image and video prompt writers are given. Undefined when there is nothing to say. */
export function sceneStatePayload(
  state: ResolvedState,
  visible: { start: readonly string[]; end: readonly string[] },
  contradictions: readonly string[] = [],
): (StateWords & { contradictions?: string[]; instruction: string }) | undefined {
  const words = stateWords(state, visible);
  if (!words.start.length && !words.end.length) return undefined;
  return {
    ...words,
    ...(contradictions.length ? { contradictions: [...contradictions] } : {}),
    instruction:
      "Where the cards leave every body and object at the first and last instant of this scene. In each " +
      "frame, write what holds someone, and who has each object and where, inside that person's own " +
      "sentence, as far as the shot size can show it. Only the listed changes happen between the two; " +
      "everything else stays as it was." +
      (contradictions.length
        ? " The card contradicts itself where contradictions says so: write one pose a body can hold, " +
          "keeping what the scene is about."
        : ""),
  };
}