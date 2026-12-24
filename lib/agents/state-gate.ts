import {
  headNoun, heldBy, holderStated, isWorn, nobody, samePerson, sameThing, stateWords, type ResolvedState,
} from "@/lib/agents/scene-state";
import { POSE_CODES } from "@/lib/schemas/pose-review";
import type { FrameState, HandState, ObjectState, PersonState, StateChange } from "@/lib/schemas/scene-state";

/**
 * What is wrong with a scene's physical state, checked in code.
 *
 * Every rule needs both sides stated: "unstated" never raises a finding. All of
 * them are warnings, so none holds a render. The reading passed its trial on a
 * small, easy set; `restraint_lost`, `object_moved` and `hand_conflict` are
 * meant to become errors once at most 1 in 20 proves wrong on real use.
 */

export const STATE_GATE_CODES = [
  /** Held at the start and free, or held by something else, at the end, with no cause. */
  "restraint_lost",
  /** An object has a different holder at the end, with no cause. */
  "object_moved",
  /** A tied hand has something in it, or one hand has two things. */
  "hand_conflict",
  /** Hands above the head reach for something at chest height or below. */
  "reach_mismatch",
  /** The card opens differently from how the scene before it ended. */
  "state_seam_conflict",
] as const;
export type StateGateCode = (typeof STATE_GATE_CODES)[number];

/** What a look at the rendered frames can report against the recorded state. */
export const KEYFRAME_STATE_CODES: ReadonlySet<string> = new Set(["restraint_broken", "object_misplaced"]);

const PHYSICAL_CODES: ReadonlySet<string> = new Set([...STATE_GATE_CODES, ...KEYFRAME_STATE_CODES, ...POSE_CODES, "state_missing_in_prompt"]);

/** Whether a scene check finding comes from the physical checks: a rule on the recorded state, or one quoting it. */
export const isPhysicalFinding = (finding: { code: string; evidence: readonly { source: string }[] }): boolean =>
  PHYSICAL_CODES.has(finding.code) || finding.evidence.some((item) => item.source === "state");

export type StateIssue = {
  code: StateGateCode;
  /** Who or what it is about, which keeps two findings of one code apart. */
  subject: string;
  explanation: string;
  suggestedFix: string;
  /** Lines of the recorded state it rests on. */
  evidence: string[];
};

const filled = (text: string): boolean => Boolean(text.trim()) && text.trim().toLocaleLowerCase() !== "unstated";
const words = (text: string): string[] => text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
const find = <T extends { name: string }>(list: readonly T[], name: string, same: (a: string, b: string) => boolean) =>
  list.find((item) => same(item.name, name));

const FREES = /\b(?:free[ds]?|freeing|releas\w+|unlock\w*|unclip\w*|uncuff\w*|unhook\w*|unstrap\w*|unfasten\w*|unti\w+|unbuckl\w+|undo(?:es|ne|ing)?|undid|detach\w*|remov\w+|loosen\w*|loose|slip\w*|wriggl\w+|break\w*|broke\w*|snap\w*|cut\w*|open\w*|escap\w+|lets? \w*\s?go|letting go|takes? \w+ \w*\s?off|pulls? (?:out|away|free))\b/i;
/** Something is done to an object, as against it simply being somewhere. */
const MOVES = /\b(?:tak(?:es?|en|ing)|took|giv(?:es?|en|ing)|gave|hand(?:ed|ing)|hands? (?:it|him|her|them|over|back|the|an?)|pass(?:es|ed|ing)?|pick\w*|puts?|putting|plac(?:es|ed|ing)|sets?|setting|drop\w*|catch\w*|caught|grab\w*|snatch\w*|seiz\w+|pull\w*|push\w*|slid\w*|slip\w*|slot\w*|insert\w*|lay(?:s|ing)?|laid|throw\w*|threw|toss\w*|lets?|letting|fall\w*|fell|tumbl\w+|roll\w*|knock\w*|kick\w*|t(?:ies|ied|ying)|hangs?|hung|hook\w*|clip\w*|steal\w*|stole\w*|lift\w*|rais\w+|lower\w*|receiv\w+|accept\w*|collect\w*|gather\w*|draw\w*|drew|leav\w+|left (?:it|the|her|his|on|behind)|fetch\w*|carr\w+|bring\w*|brought|tuck\w*|pocket(?:s|ed) (?:it|the)|return\w*|offer\w*|los(?:es|t|ing)|retriev\w+|remov\w+|releas\w+|swap\w*|trad\w+|fl(?:y|ies|ew)|land\w*|pour\w*|empt(?:y|ies|ied)|open\w*)\b/i;
const HOW_THINGS_ARE = /\b(?:is|are|was|were|has|have|with|holds?|holding|stands?|standing|sits?|sitting|lies|lying|rests?|resting|wears?|reads?|looks?|nothing|now|still|already)\b/i;

/**
 * Whether the words quoted as the cause say how it happened.
 *
 * Asked for the words that make a change happen, the reader sometimes quotes the
 * ones that show it has: "stands at the window with nothing on her wrists" frees
 * nobody. Only a quotation that is plainly a description is turned down; any
 * other verb gets the benefit of the doubt.
 */
export const saysHow = (cause: string, act: RegExp): boolean => act.test(cause) || !HOW_THINGS_ARE.test(cause);

/** Whether a change is about any of these, in whatever words it uses for them. */
function mentions(change: StateChange, subjects: readonly string[]): boolean {
  const said = new Set(words(`${change.subject} ${change.change} ${change.cause}`));
  return subjects.some((subject) => filled(subject) && words(subject).some((word) => said.has(word)));
}

const differs = (a: string, b: string): boolean => filled(a) && filled(b) && !sameThing(a, b);

/** Held one moment and free, or held by something clearly different, the next. */
const restraintDiffers = (a: PersonState, b: PersonState): boolean =>
  a.restraint.state === "held" &&
  (b.restraint.state === "free" ||
    (b.restraint.state === "held" && differs(a.restraint.by, b.restraint.by) && differs(a.restraint.to, b.restraint.to)));

/** Who has it, only where that is somebody the scene shows, or plainly nobody. */
function holderOf(object: ObjectState, people: readonly PersonState[]): string | undefined {
  if (!holderStated(object)) return undefined;
  if (nobody(object.holder)) return "nobody";
  return find(people, object.holder, samePerson)?.name;
}

function heldElsewhere(a: ObjectState, b: ObjectState, people: readonly PersonState[]): [string, string] | undefined {
  if (isWorn(a, people) || isWorn(b, people)) return undefined;
  const [from, to] = [holderOf(a, people), holderOf(b, people)];
  return from && to && from !== to && !samePerson(from, to) ? [from, to] : undefined;
}

/** The other objects this one is said to be in: "tin cup" for tea "in the tin cup". */
function holdersOf(object: ObjectState, objects: readonly ObjectState[]): string[] {
  const where = new Set(words(object.where));
  return objects
    .filter((other) => !sameThing(other.name, object.name))
    .map((other) => other.name)
    .filter((name) => words(name).length > 0 && words(name).every((word) => where.has(word)));
}

/** The word before the side is whose hand it is, and never the side itself: "in left hand" is the left one. */
const PLACED_IN_HAND = /\b(?:in|inside|clutched in|gripped in)\s+(?:(?!left\b|right\b|both\b)\S+\s+)?(?:(left|right|both)\s+)?(?:hands?|fists?|palms?)\b/i;

/** Which of a person's hands something is said to be in. */
function handOf(object: ObjectState): "left" | "right" | "both" | "either" | undefined {
  const match = PLACED_IN_HAND.exec(object.where);
  if (!match) return undefined;
  return (match[1]?.toLocaleLowerCase() as "left" | "right" | "both" | undefined) ?? "either";
}

const LOW = /\b(?:chest|breast|back|hip|trouser|side|front)?\s*pockets?\b|\b(?:chest|belt|waist(?:band)?|hips?|lap|thighs?|knees?|shins?|ankles?|boots?|feet|floor|ground)\b/i;
const HIGH = /\b(?:above|overhead|over (?:his|her|their|the) head)\b/i;
/** Bodies whose raised arms are plainly above their own chest, belt and the floor. */
const UPRIGHT = new Set<PersonState["posture"]>(["standing", "leaning", "moving"]);

/** Off the ground, or below it, so that somebody's chest need not be at chest height. */
const OTHER_LEVEL = /\b(?:platform|stage|ladder|stairs?|steps?|stairway|balcony|ledge|roof|crates?|box|table|wall|tree|branch|horse\w*|shoulders|scaffold\w*|upstairs|raised|higher|up on|loft|bunk|truck|pit|hole|trench|below)\b/i;
/** Whether what is reached for is on somebody else whose height nobody has said is the same. */
function onAnotherLevel(person: PersonState, target: string, holder: string, people: readonly PersonState[]): boolean {
  const said = target.toLocaleLowerCase();
  const other = people.find((candidate) => !samePerson(candidate.name, person.name) &&
    (samePerson(candidate.name, holder) || said.includes(candidate.name.trim().toLocaleLowerCase())));
  return other !== undefined && (OTHER_LEVEL.test(other.place) || other.posture === "hanging");
}

type Hand = { side: "left" | "right"; hand: HandState };
const handsOf = (person: PersonState): Hand[] => [
  { side: "left", hand: person.leftHand }, { side: "right", hand: person.rightHand },
];

function handIssues(frame: FrameState, moment: string, lines: (name: string) => string[]): StateIssue[] {
  return frame.people.flatMap((person): StateIssue[] => {
    const own = frame.objects.filter((object) =>
      holderStated(object) && samePerson(object.holder, person.name) && !isWorn(object, frame.people));
    const issues: StateIssue[] = [];
    for (const { side, hand } of handsOf(person)) {
      const here = own.filter((object) => handOf(object) === side);
      const tied = person.leftHand.does === "bound" && person.rightHand.does === "bound"
        ? own.filter((object) => handOf(object) !== undefined)
        : here;
      if (hand.does === "bound" && tied.length && !issues.length) {
        issues.push({
          code: "hand_conflict", subject: `${person.name}:${tied[0]!.name}`,
          explanation: `${moment} ${person.name}'s ${side} hand is tied or cuffed, and ${tied[0]!.name} is in it.`,
          suggestedFix: "Say in the card how they come to be holding it, or put it somewhere else.",
          evidence: [...lines(person.name), ...lines(tied[0]!.name)],
        });
      }
      const holding = hand.does === "holds" && filled(hand.target) ? hand.target : here[0]?.name;
      const second = here.find((object) => holding && !sameThing(object.name, holding));
      if (holding && second) {
        issues.push({
          code: "hand_conflict", subject: `${person.name}:${side}`,
          explanation: `${moment} ${person.name}'s ${side} hand has both ${holding} and ${second.name} in it.`,
          suggestedFix: "Give one of them to the other hand, or put it down first.",
          evidence: [...lines(person.name), ...lines(second.name)],
        });
      }
      if (hand.height === "above_head" && (hand.does === "reaches" || hand.does === "touches") && UPRIGHT.has(person.posture) &&
          !issues.some((issue) => issue.code === "reach_mismatch")) {
        const target = find(frame.objects, hand.target, sameThing);
        const where = `${hand.target} ${target?.where ?? ""}`;
        if (LOW.test(where) && !HIGH.test(where) && !onAnotherLevel(person, where, target?.holder ?? "", frame.people)) {
          issues.push({
            code: "reach_mismatch", subject: person.name,
            explanation:
              `${moment} ${person.name}'s ${side} hand is raised above their head to reach ${hand.target}, which is at chest height or below. The raised hand is already past it.`,
            suggestedFix: "Have them lower the arm or have someone else reach it, or say why it is higher up than usual.",
            evidence: [...lines(person.name), ...(target ? lines(target.name) : [])],
          });
        }
      }
    }
    return issues;
  });
}

const POSTURE_GROUP: Partial<Record<PersonState["posture"], string>> = {
  standing: "upright", leaning: "upright", sitting: "low", kneeling: "low", crouching: "low",
  lying: "lying", hanging: "hanging",
};

function changeIssues(state: ResolvedState, start: (n: string) => string[], end: (n: string) => string[]): StateIssue[] {
  const people = [...state.start.people, ...state.end.people];
  const held = state.start.people.filter((person) => person.restraint.state === "held");
  return [
    ...held.flatMap((before): StateIssue[] => {
      const after = find(state.end.people, before.name, samePerson);
      if (!after || !restraintDiffers(before, after)) return [];
      const explained = state.changes.some((change) => saysHow(change.cause, FREES) &&
        (mentions(change, [before.name, before.restraint.by, before.restraint.to]) ||
          (held.length === 1 && FREES.test(`${change.change} ${change.cause}`))));
      if (explained) return [];
      return [{
        code: "restraint_lost", subject: before.name,
        explanation:
          `${before.name} is ${heldBy(before)} when the scene opens and ` +
          `${after.restraint.state === "free" ? "free" : heldBy(after)} when it ends, and nothing in the card says how.`,
        suggestedFix: "Say in the card what frees them, or keep them held to the end.",
        evidence: [...start(before.name), ...end(after.name)],
      }];
    }),
    ...state.start.objects.flatMap((before): StateIssue[] => {
      const after = find(state.end.objects, before.name, sameThing);
      const moved = after && heldElsewhere(before, after, people);
      // Tea in a cup goes where the cup goes, and the card only says the cup was handed over.
      const containers = moved ? holdersOf(after, state.end.objects) : [];
      if (!moved || state.changes.some((change) => saysHow(change.cause, MOVES) &&
        mentions(change, [before.name, headNoun(before.name), ...containers]))) return [];
      return [{
        code: "object_moved", subject: before.name,
        explanation:
          `${before.name} is with ${moved[0]} when the scene opens and with ${moved[1]} when it ends, and nothing in the card moves it.`,
        suggestedFix: "Say in the card who takes it or puts it down, or leave it where it was.",
        evidence: [...start(before.name), ...end(after.name)],
      }];
    }),
  ];
}

function seamIssues(state: ResolvedState): StateIssue[] {
  const { seam } = state;
  if (!seam) return [];
  const { before, stated } = seam;
  const people = [...before.people, ...stated.people];
  const fix = "Say in this card what changed in between, open it as the last scene ended, or mark it as a cut.";
  const issue = (subject: string, explanation: string): StateIssue =>
    ({ code: "state_seam_conflict", subject, explanation, suggestedFix: fix, evidence: [] });
  return [
    ...stated.people.flatMap((now): StateIssue[] => {
      const then = find(before.people, now.name, samePerson);
      if (!then) return [];
      const explained = state.changes.some((change) => saysHow(change.cause, FREES) &&
        mentions(change, [now.name, then.restraint.by, now.restraint.by]));
      if (!explained && (restraintDiffers(then, now) || (then.restraint.state === "free" && now.restraint.state === "held"))) {
        return [issue(now.name, then.restraint.state === "held"
          ? `The scene before this one ends with ${now.name} ${heldBy(then)}, and this card opens with them ${now.restraint.state === "free" ? "free" : heldBy(now)}.`
          : `The scene before this one ends with ${now.name} free, and this card opens with them ${heldBy(now)}.`)];
      }
      const [was, is] = [POSTURE_GROUP[then.posture], POSTURE_GROUP[now.posture]];
      return was && is && was !== is
        ? [issue(now.name, `The scene before this one ends with ${now.name} ${then.posture}, and this card opens with them ${now.posture}.`)]
        : [];
    }),
    ...stated.objects.flatMap((now): StateIssue[] => {
      const then = find(before.objects, now.name, sameThing);
      const moved = then && heldElsewhere(then, now, people);
      if (!moved || state.changes.some((change) => saysHow(change.cause, MOVES) && mentions(change, [headNoun(now.name)]))) return [];
      return [issue(now.name, `The scene before this one ends with ${now.name} with ${moved[0]}, and this card opens with it with ${moved[1]}.`)];
    }),
  ];
}

export function stateIssues(state: ResolvedState): StateIssue[] {
  const spoken = stateWords(state);
  const linesOf = (lines: readonly string[]) => (name: string) =>
    lines.filter((line) => sameThing(line.slice(0, line.indexOf(":")), name)).slice(0, 1);
  const [start, end] = [linesOf(spoken.start), linesOf(spoken.end)];
  // Each thing is said once, where it first goes wrong: a pose carried over from
  // the last scene was reported there, and one still held at the end was reported
  // of the opening.
  const key = (issue: StateIssue) => `${issue.code}:${issue.subject}`;
  const carried = new Set(state.seam ? handIssues(state.seam.before, "", () => []).map(key) : []);
  const opening = handIssues(state.start, "As the scene opens,", start);
  const said = new Set(opening.map(key));
  const seam = seamIssues(state);
  const atSeam = new Set(seam.map((issue) => issue.subject));
  return [
    ...changeIssues(state, start, end).filter((issue) => !atSeam.has(issue.subject)),
    ...opening.filter((issue) => !carried.has(key(issue))),
    ...handIssues(state.end, "As the scene ends,", end).filter((issue) => !said.has(key(issue))),
    ...seam,
  ];
}

/** What the prompt writers are told up front, rather than being asked again afterwards. */
export function poseContradictions(state: ResolvedState): string[] {
  return stateIssues(state)
    .filter((issue) => issue.code === "reach_mismatch" || issue.code === "hand_conflict")
    .map((issue) => issue.explanation);
}