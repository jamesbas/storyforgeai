import { splitSentences } from "@/lib/agents/media-prompt-spec";
import { PERSON_NOUN } from "@/lib/agents/identity";
import { othersInFrame } from "@/lib/agents/wardrobe";
import { statedHeadcount } from "@/lib/media/seam";
import type { Character } from "@/lib/schemas/character";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import { framePromptBody } from "@/lib/agents/scene-cast";

export type FrameParticipants = { names: string[]; people: number };
export type FrameParticipantPair = { start: FrameParticipants; end: FrameParticipants };

const NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
  seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  another: 2, second: 2, third: 3, fourth: 4, fifth: 5,
};
const GROUP =
  /\b(a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|another|second|third|fourth|fifth|\d+)\s+((?:[\p{L}-]+\s+){0,3}?)(man|men|woman|women|people|persons?|boys?|girls?|friends?|guards?|workers?|crew members?|assistants?|dancers?|bartenders?|guides?|guests?|waiters?|hosts?)\b/giu;
const ENTERS = /\b(?:enters?|arrives?|steps? into (?:the )?frame|walks? into (?:the )?(?:room|frame|shot))\b/i;
const LEAVES = /\b(?:exits?|leaves? (?:the )?(?:room|frame|shot|scene)|walks? out|steps? out|moves? out of frame)\b/i;

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function mentionsParticipant(text: string, name: string): boolean {
  return Object.keys(othersInFrame(text, { [name]: "" })).length > 0;
}

const OBJECT_LEAD =
  /\b(?:toward|towards|to|at|on|onto|over|round|around|against|with|beside|behind|for|from|into|under|near|past|of|by)\s+$/i;

/** Where the sentence names this person as someone acting, or -1 if only as an object. */
export function subjectMention(sentence: string, name: string): number {
  for (const match of sentence.matchAll(new RegExp(`\\b${escaped(name)}\\b`, "gi"))) {
    const before = sentence.slice(Math.max(0, match.index - 14), match.index);
    const relative = /^\s*,?\s*who\b/i.test(sentence.slice(match.index + match[0].length));
    if (relative || !OBJECT_LEAD.test(before)) return match.index;
  }
  return -1;
}

/** The sentence that only counts the people: "Exactly two people are in frame: Ana and Ben." */
export const HEADCOUNT_SENTENCE = /\bExactly [^.]*\bin frame\b|\bNo (?:people|one) (?:is|are) in frame\b/i;

const PROPER = "\\p{Lu}[\\p{L}\\p{N}'\u2019-]*(?:\\s+\\p{Lu}[\\p{L}\\p{N}'\u2019-]*)*";
/** "Ana and " before a name: the name shares whatever stands in front of Ana. */
const LISTED_BEFORE = new RegExp(`(?:${PROPER},\\s+)*${PROPER},?\\s+(?:and|&)\\s+$`, "u");
/** " and Ben" after a name: what is said of the pair comes after Ben. */
const LISTED_AFTER = new RegExp(`^(?:,\\s+${PROPER})*,?\\s+(?:and|&)\\s+${PROPER}`, "u");

export const PART_OF_BODY =
  "(?:hands?|fists?|fingers?|thumbs?|knuckles|palms?|wrists?|grip|forearms?|elbows?|arms?|shoulders?|chest|back|spine|ribs?|ribcage|torso|waist|hips?|lap|groin|crotch|thighs?|legs?|knees?|shins?|calves|ankles?|feet|foot|heels|toes|head|face|forehead|brows?|eyes?|gaze|expression|nose|ears?|mouth|lips|tongue|teeth|jaw|chin|beard|cheeks?|temples?|neck|throat|hair|skin|body|frame|figure|silhouette|weight|posture|belly|stomach|breasts?|nipples?|buttocks|butt(?:cheeks)?|ass|genitals?|cock|penis|shaft|testicles|pussy|vagina|vulva|clit(?:oris)?)";
const OWN_BODY = new RegExp(`^['\u2019]s?\\s+(?:[\\p{L}-]+\\s+){0,4}?${PART_OF_BODY}\\b`, "iu");
const OPENS_CLAUSE = /(?:^|[,;:.\u2014\u2013]|\b(?:and|while|as|with|where|so|but))\s*(?:the\s+)?$/i;

/** Said of the person just named: "Ana, a tall woman", "Ana seated", "Ana in a red coat". */
const SAID_OF = new RegExp(
  "^\\s*(?:\\([^)]*\\)\\s*)?(?:" +
    ",?\\s*(?:who|whose)\\b" +
    "|,\\s+(?:his|her|their|now|still|one|in|wearing|dressed|\\d|(?!during\\b)[\\p{L}-]{3,}ing\\b|bent\\b|bound\\b)" +
    `|,\\s+(?:a|an|the)\\s+(?:[\\p{L}\\d'\u2019-]+,?\\s+){0,8}?(?:${PERSON_NOUN}|[\\p{L}\\d-]*year-old|guard|worker|dancer|assistant|soldier|officer|nurse|doctor)\\b` +
    "|in\\s+(?:a|an|his|her|their)\\b" +
    "|(?:is|are|sits?|stands?|kneels?|lies|leans?|seated|bent|bound|held|(?!during\\b)[\\p{L}]{3,}(?:ing|ed))\\b" +
    ")",
  "iu",
);
/** Nothing said of the person after the name, only the end of the clause or more camera. */
const NOTHING_SAID =
  /^\s*(?:$|[.;:!?)]|(?:,|and\b|&|or\b)\s*(?:$|(?:the\s+)?(?:eye[-\s]level|(?:low|high)[-\s]angle|\d{2,3}\s?mm|three-quarter|profile|front|rear|static|handheld|locked|shallow|camera)\b))/i;

/** The forms of a name a prompt uses for it: "Elena Marquez" is often only "Elena". */
export function namesOf(sentence: string, name: string): RegExp[] {
  const full = name.split(" (")[0]!.trim();
  const whole = new RegExp(`\\b${escaped(full)}\\b`, "gi");
  if (whole.test(sentence)) return [new RegExp(whole.source, "gi")];
  const parts = full.split(/\s+/);
  if (parts.length < 2 || !parts.every((part) => /^\p{Lu}/u.test(part))) return [];
  return parts.filter((part) => part.length > 3).map((part) => new RegExp(`\\b${escaped(part)}\\b`, "g"));
}

/**
 * Whether a sentence says something of this person: how they look, where they
 * are or what they are doing.
 *
 * Naming them is not enough. "Three-quarter front from Nadia's left" places the
 * camera and "Omar reaches toward Nadia" is about Omar, and a trim that kept
 * one of those for Nadia cut the only sentence saying she was handcuffed. A part
 * of her body opening a clause does count ("Nadia's wrists are locked to the
 * ring"): close shots describe people that way.
 *
 * `index` is the sentence's place in the prompt. The first one is the camera
 * line, where a bare name says only who the shot is of.
 */
export function describesPerson(sentence: string, name: string, index: number): boolean {
  const count = HEADCOUNT_SENTENCE.exec(sentence);
  if (count) {
    // A count lists people without describing them, unless it goes on to: "in
    // frame: Ana kneeling by the door". One appended to a sentence that had no
    // full stop leaves what came before it standing.
    const listed = sentence.slice(count.index + count[0].length);
    return describesPerson(sentence.slice(0, count.index), name, index) ||
      namesOf(listed, name).some((pattern) => [...listed.matchAll(pattern)].some((match) =>
        SAID_OF.test(listed.slice(match.index + match[0].length).replace(LISTED_AFTER, ""))));
  }
  const patterns = namesOf(sentence, name);
  // A label the prompt words its own way ("the two men" as "two older men").
  if (!patterns.length) return name.trim().includes(" ") && mentionsParticipant(sentence, name);
  return patterns.some((pattern) => [...sentence.matchAll(pattern)].some((match) => {
    const before = sentence.slice(0, match.index);
    let after = sentence.slice(match.index + match[0].length);
    if (/^['\u2019]/.test(after)) return OWN_BODY.test(after) && OPENS_CLAUSE.test(before);
    // "a grey-haired man in a canvas jacket (Omar)"
    if (/\w\s+\($/.test(before) && after.startsWith(")")) return true;
    const lead = before.replace(LISTED_BEFORE, "");
    after = after.replace(LISTED_AFTER, "");
    // "Behind Nadia, a row of shelves" opens on the preposition, so what follows is not her.
    if (OBJECT_LEAD.test(lead)) return /\S\s+\S+\s+$/.test(lead) && SAID_OF.test(after);
    return index > 0 || !NOTHING_SAID.test(after);
  }));
}

/**
 * The sentences that describe one person, empty when none does.
 *
 * Usually one. Where the name comes first and a pronoun carries the
 * description ("Close on Nadia. Her wrists are locked above her head."), both.
 */
export function describingSentences(
  sentences: readonly string[],
  name: string,
  people: readonly string[] = [],
): string[] {
  const own = sentences.find((sentence, i) => describesPerson(sentence, name, i));
  if (own !== undefined) return [own];
  const spoken = sentences.filter((sentence) => !HEADCOUNT_SENTENCE.test(sentence));
  for (const [i, sentence] of spoken.entries()) {
    const next = spoken[i + 1];
    const at = Math.max(-1, ...namesOf(sentence, name).flatMap((pattern) =>
      [...sentence.matchAll(pattern)].map((match) => match.index)));
    if (at < 0 || !next || !/^(?:she|he|they|her|his|their)\b/i.test(next)) continue;
    const rest = sentence.slice(at + 1);
    if (!people.some((other) => other !== name && mentionsParticipant(rest, other))) return [sentence, next];
  }
  return [];
}

/** The people a frame prompt shows without saying anything of them. */
export function undescribedPeople(body: string, names: readonly string[]): string[] {
  const sentences = splitSentences(body);
  return names.filter((name) => name.trim() &&
    !describingSentences(sentences, name, names).length &&
    // A label spread over two sentences is a wording difference, not a missing person.
    !(name.trim().includes(" ") && !sentences.some((s) => namesOf(s, name).length) && mentionsParticipant(body, name)));
}

type Group = {
  label: string; count: number; kind: string;
  before: string; after: string; ordinal: boolean;
};

function groupsIn(text: string): Group[] {
  const groups = new Map<string, Group>();
  for (const sentence of splitSentences(text)) {
    for (const match of sentence.matchAll(GROUP)) {
      // Do not read "one person beside two men" as one group of men.
      if (/\b(?:and|with|beside|behind|near|of|in|on|at|one|two|three|\d+)\b/i.test(match[2])) continue;
      const count = Math.max(
        NUMBERS[match[1].toLowerCase()] ?? Number(match[1]),
        ...match[2].trim().toLowerCase().split(/\s+/).map((word) => NUMBERS[word] ?? 0),
      );
      if (!Number.isSafeInteger(count) || count < 1) continue;
      const kind = match[3].toLowerCase().replace(/^persons?$/, "people")
        .replace(/^man$/, "men").replace(/^woman$/, "women");
      const group = {
        label: match[0], count, kind,
        before: sentence.slice(0, match.index),
        after: sentence.slice(match.index + match[0].length),
        ordinal: /\b(?:another|second|third|fourth|fifth)\b/i.test(match[0]),
      };
      if (count > (groups.get(kind)?.count ?? 0)) groups.set(kind, group);
    }
  }
  return [...groups.values()];
}

function population(
  text: string,
  names: readonly string[],
  descriptions: ReadonlyMap<string, string>,
): number {
  const explicit = statedHeadcount(text);
  if (explicit !== null) return Math.max(names.length, explicit);
  let total = names.length;
  for (const group of groupsIn(text)) {
    if (/^(?:people|friends?)$/.test(group.kind) &&
        !/\b(?:and|beside|behind|with|near)\s*$/i.test(group.before)) {
      total = Math.max(total, group.count);
      continue;
    }
    const represented = names.filter((name) => {
      const apposition = new RegExp(
        `\\b${escaped(name)}(?:\\s*,|\\s+(?:is|as))\\s*$`, "i",
      ).test(group.before);
      const list = group.after.match(/^(?:\s*[,:(]\s*|\s+(?:named|called|including)\s+)([^,.;:!?]+)/i)?.[1];
      if (apposition || (list && mentionsParticipant(list, name))) return true;
      if (!group.ordinal && !/\b(?:he|she|they)\s+is\s*$/i.test(group.before)) return false;
      const description = descriptions.get(name.toLowerCase()) ?? "";
      if (group.kind === "men" || /^boys?$/.test(group.kind)) {
        return /\b(?:man|male|boy)\b/i.test(description);
      }
      if (group.kind === "women" || /^girls?$/.test(group.kind)) {
        return /\b(?:woman|female|girl)\b/i.test(description);
      }
      return mentionsParticipant(description, group.kind.replace(/s$/, ""));
    }).length;
    total += Math.max(0, group.count - represented);
  }
  return total;
}

function changesPopulation(action: string, label: string, pattern: RegExp): boolean {
  const words = label.replace(/^(?:the\s+)?(?:one|two|three|four|five|six|\d+)\s+/i, "")
    .replace(/^(?:the|a|an)\s+/i, "");
  const subject = new RegExp(
    `\\b${escaped(words)}\\s+(?:(?:slowly|quietly|quickly|then)\\s+)?(.+)`, "i",
  );
  return splitSentences(action).some((sentence) => {
    const after = sentence.match(subject)?.[1];
    return after !== undefined && pattern.test(after.split(/[,;]|\band\b/i)[0]);
  });
}

/** Recovered from existing cards and bibles, so a prompt-only rewrite can use it. */
export function sceneFrameParticipants(
  scene: SceneDraft,
  cast: readonly Character[],
  bible: readonly { name: string; description: string }[] = [],
  supportingLabels: readonly string[] = [],
  inheritedOpening?: string,
): FrameParticipantPair {
  const text = `${scene.visualDescription} ${scene.actionDescription}`;
  const descriptions = new Map(
    [...bible, ...cast].map((person) => [person.name.toLowerCase(), person.description]),
  );
  const candidates = [
    ...cast.map((person) => person.name),
    ...[...(scene.charactersPresent ?? []), ...bible.map((person) => person.name), ...supportingLabels]
      .filter((name) => mentionsParticipant(text, name)),
  ];
  const names = [...new Map(candidates.map((name) => [name.trim().toLowerCase(), name.trim()]))
    .values()].filter(Boolean);
  // A wardrobe/bible entry may itself label a numbered group, not one person.
  const groups = groupsIn(text);
  const individuals = names.filter((name) =>
    groupsIn(name).length === 0 && !groups.some((group) => mentionsParticipant(group.label, name)),
  );
  const people = population(text, individuals, descriptions);
  const forFrame = (frame: "start" | "end"): FrameParticipants => {
    const changing = frame === "start" ? ENTERS : LEAVES;
    const declared = scene.frameVisibility?.[frame];
    if (declared !== undefined) {
      const unique = [...new Map(declared.map((name) => [name.toLowerCase(), name])).values()];
      return {
        names: unique,
        people: unique.reduce((sum, name) =>
          sum + Math.max(1, ...groupsIn(name).map((group) => group.count)), 0),
      };
    }
    const excluded = individuals.filter((name) =>
      new RegExp(
        `\\b${escaped(name)}\\s+(?:is|remains|stays)\\s+(?:off[- ]?screen|out of (?:the )?frame)\\b`, "i",
      ).test(scene.visualDescription) || changesPopulation(scene.actionDescription, name, changing),
    );
    const excludedGroups = groups.filter((group) => changesPopulation(scene.actionDescription, group.kind, changing));
    return {
      names: individuals.filter((name) => !excluded.includes(name)),
      people: Math.max(0, people - excluded.length - excludedGroups.reduce((sum, group) => sum + group.count, 0)),
    };
  };
  return {
    start: inheritedOpening === undefined ? forFrame("start") : {
      names: individuals.filter((name) => mentionsParticipant(inheritedOpening, name)),
      people: statedHeadcount(inheritedOpening) ?? 0,
    },
    end: forFrame("end"),
  };
}

/** Seed legacy endpoints from what the frame actually names, before appended sheets. */
export function visibilityFromPrompts(
  start: string,
  end: string,
  known: readonly string[],
): NonNullable<SceneDraft["frameVisibility"]> {
  const visible = (text: string) => known.filter((name) =>
    mentionsParticipant(framePromptBody(text), name));
  return { start: visible(start), end: visible(end) };
}

/** Only explicit, owner-bound contradictions; this is not a physics simulator. */
export function physicalContradictions(text: string, names: readonly string[]): ("pose_conflict" | "limb_conflict")[] {
  const codes = new Set<"pose_conflict" | "limb_conflict">();
  for (const name of names) {
    const poses = new Set(
      [...text.matchAll(new RegExp(
        `\\b${escaped(name)}\\s+(?:is\\s+)?(stands?|standing|sits?|sitting|kneels?|kneeling|lies|lying)\\b`, "gi",
      ))].map((match) => {
        const pose = match[1].toLowerCase();
        return /^sta/.test(pose) ? "standing" : /^sit/.test(pose) ? "sitting" : /^kne/.test(pose) ? "kneeling" : "lying";
      }),
    );
    if (poses.has("standing") && poses.size > 1) codes.add("pose_conflict");
  }
  if (!names.length) return [...codes];
  const limbs = new Map<string, Set<string>>();
  let last: { owner: string; side: string; part: string } | undefined;
  const owners = names.map(escaped).sort((a, b) => b.length - a.length).join("|");
  const pattern = new RegExp(
    `\\b((?:${owners})['’]s|the same)\\s+(left|right)\\s+(hand|arm|leg|foot|wrist)\\s+([^.!?;]+)`, "giu",
  );
  for (const match of text.matchAll(pattern)) {
    const same = match[1].toLowerCase() === "the same";
    const owner = same ? last?.owner : match[1].slice(0, -2).toLowerCase();
    const side = match[2].toLowerCase();
    const part = match[3].toLowerCase();
    if (!owner || (same && (last?.side !== side || last.part !== part))) continue;
    last = { owner, side, part };
    const state = match[4].toLowerCase();
    const states = limbs.get(`${owner}:${side}:${part}`) ?? new Set<string>();
    if (/^(?:is |rests? )?(?:completely )?free\b/.test(state)) states.add("free");
    if (/^(?:is )?(?:bound|tied|restrained)\b/.test(state)) states.add("bound");
    if (/^(?:is )?(?:(?:completely )?(?:empty|unoccupied)|free of objects)\b/.test(state)) states.add("empty");
    if (/^(?:holds?|grips?|grasps?)\b/.test(state)) states.add("holding");
    if ((states.has("free") && states.has("bound")) ||
        (states.has("empty") && states.has("holding"))) codes.add("limb_conflict");
    limbs.set(`${owner}:${side}:${part}`, states);
  }
  return [...codes];
}
