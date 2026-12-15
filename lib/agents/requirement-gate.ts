import { splitSentences } from "@/lib/agents/media-prompt-spec";
import { shotSizeOf } from "@/lib/media/seam";
import {
  approvedContract,
  type ConceptContract,
  type ContractEntity,
  type Requirement,
  type RequirementBinding,
} from "@/lib/schemas/concept-contract";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import { sceneRequirements } from "@/lib/agents/requirement-binding";

/**
 * The requirement gate on a written frame prompt (SPEC-013 §8.4).
 *
 * The handoff gives each prompt writer the requirements its scene must keep;
 * nothing checked that the prompt it wrote kept them. Live, a frame told the
 * wife sits in the passenger seat came back with her in "the right-hand seat",
 * which an image model reads as the right of the picture, and frames told the
 * place is a parking lot described sand and rendered a beach.
 *
 * Only what a word can settle is checked here: that the vehicle is named by
 * what makes it that vehicle, that the place is named, and that a seated person
 * is put in their own seat by its role. Events, states and relationships other
 * than seating are left to the semantic checks — a keyword is not an entailment.
 * People are not checked by name: a story names them its own way ("Danny" for
 * "the husband"), and adding someone to a frame because an alias is missing is
 * how a frame gets a duplicate.
 */

type NamedCheck = {
  kind: "named";
  id: string;
  strength: Requirement["strength"];
  what: "vehicle" | "location";
  /** Any one of these, as whole words, names it. */
  names: string[];
  /** Any one of these means the vehicle is in the frame. Unused for a place, which always is. */
  cues: string[];
  clause: string;
};

type SeatCheck = {
  kind: "seat";
  id: string;
  strength: Requirement["strength"];
  /** Any one of these names the seated person. */
  subjects: string[];
  /** Their own seat, by role. */
  seats: string[];
  /** Every other seat in the contract, by role. */
  otherSeats: string[];
  clause: string;
};

export type RequirementCheck = NamedCheck | SeatCheck;

export type RequirementDrop = {
  id: string;
  strength: Requirement["strength"];
  /** `missing`: not named at all. `contradicted`: the frame puts them somewhere else. */
  reason: "missing" | "contradicted";
  /** What a repair appends; only ever used for a missing one. */
  clause: string;
  statement: string;
};

const LEADING_DETERMINER = /^(?:the|a|an|his|her|their|its|our|my|your|this|that)\s+/;
const SEAT_WORD = /\b(?:seat|seats|armchair|chair|bench|stool|sofa|couch|saddle)\b/;
const VEHICLE_CUES = [
  "car", "sedan", "coupe", "hatchback", "suv", "truck", "van", "vehicle", "cabin", "dashboard",
  "windshield", "windscreen", "steering wheel", "car door", "car window",
];
/** Words that make a statement narration rather than something a frame shows. */
const NARRATIVE = /\b(?:film|story|movie|video|scene|episode|shot|footage)\b/i;
/** Close enough that the place is out of the picture. */
const NO_PLACE_IN_SHOT = new Set(["close", "extreme_close"]);
/**
 * Close enough that nothing else is either. Live, an extreme close-up of a
 * hand on the seat fabric was flagged for not naming the car or her seat, and
 * stating both would have asked the model to widen the one shot that is about
 * the hand.
 */
const DETAIL_ONLY = new Set(["extreme_close"]);

/** Lower case, straight quotes, possessives and hyphens folded, so "passenger's seat" is "passenger seat". */
function fold(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/'s\b/g, "")
    .replace(/[-\u2010-\u2014]/g, " ")
    .replace(/[^\p{L}\p{N}' ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A name as the words that identify it, without the article in front. */
function core(name: string): string {
  return fold(name).replace(LEADING_DETERMINER, "").trim();
}

function containsWords(haystack: string, needle: string): boolean {
  if (!needle) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

function namesOf(entity: ContractEntity): string[] {
  return [...new Set([entity.label, ...entity.aliases].map(core).filter(Boolean))];
}

/**
 * The names that can only mean this entity. "The seat" is dropped when the
 * contract also has a driver seat; "the car" when a car window is an entity of
 * its own — either would let a frame that names the wrong one pass.
 */
function distinctiveNames(entity: ContractEntity, entities: readonly ContractEntity[]): string[] {
  const others = entities.filter((other) => other.id !== entity.id).flatMap(namesOf);
  return namesOf(entity).filter((name) => !others.some((other) => containsWords(other, name)));
}

/** The longest way the user named it, with an article an image prompt can read. */
function phraseFor(entity: ContractEntity, distinct: readonly string[]): string {
  const written = [entity.label, ...entity.aliases]
    .filter((name) => distinct.includes(core(name)))
    .sort((a, b) => core(b).split(" ").length - core(a).split(" ").length);
  const best = (written[0] ?? entity.label).trim();
  if (/^(?:the|a|an)\s/i.test(best)) return best.replace(/^(?:The|A|An)\s/, (m) => m.toLowerCase());
  // "Blue BMW m340" mid-sentence is "the blue BMW m340"; an acronym keeps its case.
  return `the ${/^\p{Lu}\p{Ll}/u.test(best) ? best[0]!.toLowerCase() + best.slice(1) : best}`;
}

function sentenceFor(text: string): string {
  const trimmed = text.trim().replace(/\s+/g, " ");
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function descendants(id: string, entities: readonly ContractEntity[]): ContractEntity[] {
  const found: ContractEntity[] = [];
  const queue = [id];
  const seen = new Set(queue);
  while (queue.length) {
    const at = queue.shift()!;
    for (const child of entities.filter((entity) => entity.parentId === at && !seen.has(entity.id))) {
      seen.add(child.id);
      found.push(child);
      queue.push(child.id);
    }
  }
  return found;
}

function isSeat(entity: ContractEntity): boolean {
  return namesOf(entity).some((name) => SEAT_WORD.test(name));
}

function vehicleCheck(requirement: Requirement, vehicle: ContractEntity, entities: readonly ContractEntity[]): NamedCheck | undefined {
  const distinct = distinctiveNames(vehicle, entities);
  // A make or model is what makes a car this car; "the car" names any of them.
  const identity = ["make", "model"]
    .map((key) => vehicle.attributes[key])
    .filter((value): value is string => Boolean(value?.trim()))
    .map(core);
  const names = identity.length ? identity : distinct;
  if (!names.length) return undefined;
  return {
    kind: "named",
    id: requirement.id,
    strength: requirement.strength,
    what: "vehicle",
    names,
    cues: [...new Set([...namesOf(vehicle), ...descendants(vehicle.id, entities).flatMap(namesOf), ...VEHICLE_CUES])],
    clause: NARRATIVE.test(requirement.statement)
      ? `The vehicle is ${phraseFor(vehicle, distinct)}.`
      : sentenceFor(requirement.statement),
  };
}

function locationCheck(requirement: Requirement, places: readonly ContractEntity[], entities: readonly ContractEntity[]): NamedCheck | undefined {
  // The most specific place: naming the trail is not naming the lot on it.
  const leaves = places.filter((place) =>
    !places.some((other) => other.id !== place.id && descendants(place.id, entities).some((d) => d.id === other.id)));
  const leaf = leaves[0];
  if (!leaf) return undefined;
  const within = descendants(leaf.id, entities).filter((entity) => entity.kind === "location");
  const distinct = distinctiveNames(leaf, entities);
  const names = [...new Set([...distinct, ...within.flatMap((entity) => distinctiveNames(entity, entities))])];
  if (!names.length) return undefined;
  return {
    kind: "named",
    id: requirement.id,
    strength: requirement.strength,
    what: "location",
    names,
    cues: [],
    clause: NARRATIVE.test(requirement.statement)
      ? `The setting is ${phraseFor(leaf, distinct)}.`
      : sentenceFor(requirement.statement),
  };
}

function seatCheck(requirement: Requirement, entities: readonly ContractEntity[]): SeatCheck | undefined {
  const relation = requirement.relation;
  if (!relation || relation.predicate !== "seated_in") return undefined;
  const subject = entities.find((entity) => entity.id === relation.subject);
  const seat = entities.find((entity) => entity.id === relation.object);
  if (!subject || !seat || !isSeat(seat)) return undefined;
  const subjects = distinctiveNames(subject, entities);
  const seats = distinctiveNames(seat, entities);
  if (!subjects.length || !seats.length) return undefined;
  return {
    kind: "seat",
    id: requirement.id,
    strength: requirement.strength,
    subjects,
    seats,
    otherSeats: entities
      .filter((entity) => entity.id !== seat.id && isSeat(entity))
      .flatMap((entity) => distinctiveNames(entity, entities)),
    clause: sentenceFor(requirement.statement),
  };
}

/**
 * The checks a word can settle for the requirements bound to this scene.
 * Empty without an approved contract, so a project without one is gated
 * exactly as before.
 */
export function sceneRequirementChecks(
  contract: ConceptContract | undefined,
  binding: RequirementBinding | undefined,
  scene: Pick<SceneDraft, "id" | "sceneNumber" | "title" | "storyBeat" | "actionDescription" | "visualDescription">,
): RequirementCheck[] {
  const approved = approvedContract(contract);
  if (!approved) return [];
  const entities = approved.entities;
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const checks: RequirementCheck[] = [];
  for (const requirement of sceneRequirements(approved, binding, scene)) {
    const named = requirement.entityIds.map((id) => byId.get(id)).filter((e): e is ContractEntity => Boolean(e));
    if (requirement.kind === "relationship") {
      const seat = seatCheck(requirement, entities);
      if (seat) checks.push(seat);
      continue;
    }
    if (requirement.kind !== "entity" && requirement.kind !== "location") continue;
    for (const vehicle of named.filter((entity) => entity.kind === "vehicle")) {
      const check = vehicleCheck(requirement, vehicle, entities);
      if (check) checks.push(check);
    }
    const places = named.filter((entity) => entity.kind === "location");
    if (places.length) {
      const check = locationCheck(requirement, places, entities);
      if (check) checks.push(check);
    }
  }
  return checks;
}

/** The requirements this frame's text leaves out or contradicts. */
export function requirementDrops(text: string, checks: readonly RequirementCheck[]): RequirementDrop[] {
  if (!checks.length || !text.trim()) return [];
  const folded = fold(text);
  const sentences = splitSentences(text).map(fold);
  const any = (names: readonly string[], within = folded) => names.some((name) => containsWords(within, name));
  const size = shotSizeOf(text) ?? "";
  const placeInShot = !NO_PLACE_IN_SHOT.has(size);
  if (DETAIL_ONLY.has(size)) return [];
  const drops = new Map<string, RequirementDrop>();
  const drop = (check: RequirementCheck, reason: RequirementDrop["reason"], statement: string) => {
    if (!drops.has(check.id)) drops.set(check.id, { id: check.id, strength: check.strength, reason, clause: check.clause, statement });
  };
  for (const check of checks) {
    if (check.kind === "named") {
      const inShot = check.what === "location" ? placeInShot : any(check.cues);
      if (inShot && !any(check.names)) drop(check, "missing", check.clause);
      continue;
    }
    if (!any(check.subjects)) continue;
    // A wrong seat first: appending the right one to it would state both.
    const together = (seats: readonly string[]) =>
      sentences.some((sentence) => any(check.subjects, sentence) && any(seats, sentence));
    if (!together(check.seats) && together(check.otherSeats)) drop(check, "contradicted", check.clause);
    else if (!any(check.seats)) drop(check, "missing", check.clause);
  }
  return [...drops.values()];
}

/**
 * "The right-hand seat". The writer means the car's right; an image model
 * reads the picture's, and the side of the picture a seat is on turns with the
 * camera. Seats are named by role.
 */
const SEAT_BY_SIDE = /\b(?:left|right)(?:[-\s]hand)?\s+(?:(?:front|rear|back)\s+)?seats?\b/i;

export function seatNamedBySide(text: string, checks: readonly RequirementCheck[]): boolean {
  return checks.some((check) => check.kind === "seat") && SEAT_BY_SIDE.test(text);
}

/**
 * The sentences of a prompt that carry a requirement, which a trim must not cut:
 * the first that names each one. Every sentence that mentions the car or the
 * seat is not needed — in a story set in a car that is nearly all of them, and
 * protecting them all left a prompt that could not be shortened at all.
 */
export function requirementSentences(text: string, checks: readonly RequirementCheck[]): string[] {
  if (!checks.length) return [];
  const sentences = splitSentences(text);
  const folded = sentences.map(fold);
  const kept = new Set<number>();
  for (const check of checks) {
    const names = check.kind === "named" ? check.names : check.seats;
    const at = folded.findIndex((sentence) => names.some((name) => containsWords(sentence, name)));
    if (at >= 0) kept.add(at);
  }
  return [...kept].sort((a, b) => a - b).map((index) => sentences[index]!);
}

/**
 * Append what a frame left out, once. Only a missing requirement is repaired:
 * appending "she sits in the passenger seat" to a frame that also seats her in
 * the driver's seat would give the model both, so a contradiction stays a
 * finding for the retry or a person.
 */
export function withRequirementClauses(text: string, drops: readonly RequirementDrop[]): string {
  const said = new Set(splitSentences(text).map((sentence) => fold(sentence)));
  const additions = drops
    .filter((dropped) => dropped.reason === "missing")
    .map((dropped) => dropped.clause)
    .filter((clause) => !said.has(fold(clause)) && said.add(fold(clause)));
  return additions.length ? [text.trim(), ...additions].filter(Boolean).join(" ") : text;
}
