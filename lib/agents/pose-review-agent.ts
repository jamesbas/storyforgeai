import { composeExecution, providerCall, type ExecutionCollector } from "@/lib/agents/provenance";
import type { PlanningProvider, ProviderResult } from "@/lib/agents/llm/provider";
import {
  actionPoseKey, cardPoseKey, opensNewShot, playedTexts, posesToReview, promptPoseKey, readFrom, sameConflict,
  type PoseProject, type PoseScene,
} from "@/lib/agents/pose-review";
import { PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import { framePromptBody } from "@/lib/agents/scene-cast";
import type { ProgressReporter } from "@/lib/agents/types";
import { containsQuote } from "@/lib/schemas/concept-contract";
import {
  actionAnswerSchema, poseAnswerSchema,
  type ActionAnswer, type PoseAnswer, type PoseCode, type PoseConflict, type PosePart, type PosePlace, type PoseReviews, type ScenePoseReview,
} from "@/lib/schemas/pose-review";
import type { FailureReason } from "@/lib/schemas/provenance";
import type { ZodType, ZodTypeDef } from "zod";

/**
 * Asks whether the people in a card or a prompt could be as it says.
 *
 * An image model never refuses an impossible pose. It draws a gap, an object
 * floating where a hand should be, or a third arm, and the text that asked for
 * it looks fine. Rules written for particular cases only find those cases: a
 * version of this built on them found two thirds of the faults in its trial and
 * none that turned on something being shut. So the reviewer is asked questions
 * that hold for any body, and what it answers is made to earn its place: it must
 * quote the words, and a second reading must agree.
 *
 * An opponent asked to argue each finding away was tried and left out. It
 * removed most false alarms and more than a third of the real faults with them.
 */

/** Cards or prompts per call: the size the wording was tried at. */
export const POSE_BATCH = 6;
/** Scenes per call when each is read as it plays, with every text it renders from. */
export const ACTION_BATCH = 4;
/** One quotation is enough only when it is long enough to hold both halves of a contradiction. */
const LONE_QUOTE_WORDS = 8;

const QUESTIONS = [
  "- Hold: what ties, traps or injures this person, and what does that stop them doing? It goes on",
  "  stopping it until the words show it removed. A hand tied in one place, or already gripping one thing,",
  "  cannot do something somewhere else. A person has two hands: they conflict only when the words give the",
  "  same hand, or both hands, two places at one instant. 'Her hand' and 'her palm' may be her two hands.",
  "- Reach: how high is each of the two parts that touch, in the pose given to each person, and how far",
  "  apart are they? Head height is a standing person's own height, about chest height on a chair, about",
  "  waist height sitting on the ground or kneeling. A child or a much shorter person is lower still.",
  "- Pose: can ordinary joints make this shape? Backs, knees and necks bend only so far: a chin turns to",
  "  the shoulder, never to the spine. Is the part being touched open, or is it closed, crossed, folded",
  "  away, turned the other way or lain on?",
  "- Room: is that place already full? Two bodies or two things cannot fill one spot, nothing fits",
  "  between two things that touch, and nothing fits inside what is smaller than it.",
  "- Cover: is anything closed or in the way: clothing, a lid, a lock, a wall, glass?",
  "- Support: what carries the weight of each body and each loose thing? A body off the ground, or",
  "  leaning far out past its own feet, needs a hand, a rope or a surface holding it. Liquid and loose",
  "  things fall down.",
  "- View: only where the words say where the camera stands or how much the picture holds. A part on the",
  "  far side of a body from the camera, or outside the picture, cannot be seen in it.",
];
/** The same questions a proposed fix is asked to pass before it is offered. */
export const POSE_QUESTIONS: readonly string[] = QUESTIONS;

/** The wordings that passed their trial. A change to one needs the trial run again. */
export const POSE_CARD_SYSTEM = [
  "You are the Feasibility Reviewer for a film storyboarding system. The user message holds consecutive",
  "scene cards in order (cards: number, title, beat, visual, action, visible, transitionIn; visual is what",
  "is seen, action what happens, and both are true of the same card). Find what a card",
  "shows that could not physically be so, from the pose, place and things the cards give, so the writer",
  "can decide before anything is drawn. You decide nothing about the film.",
  "",
  "Return JSON with conflicts: a list, empty when there are none. For each give:",
  "- number: the card in which the impossible thing happens;",
  "- statements: the exact words of the cards that cannot all be true together, copied character for",
  "  character, one entry per statement, at least two;",
  "- why: one or two plain sentences saying what makes them impossible together.",
  "",
  "Go through the cards one at a time. For every person, and for every touch between a person and a",
  "person or a thing, ask:",
  ...QUESTIONS,
  "",
  "Rules:",
  "- Report only what is impossible for ordinary bodies and objects, not what is difficult, unwise,",
  "  unlikely, cramped or left unexplained.",
  "- People bend, turn and step closer to each other without being told. That is not a conflict, unless",
  "  the words keep them from it: held, upright, straight, flat-footed, unable to rise.",
  "- An attempt that the card shows failing is not a conflict, unless the pose would plainly have reached:",
  "  a hand held overhead is already above a chest, a pocket or a belt, so it cannot stop short below one.",
  "- Things that happen one after another are not a conflict: someone may be tied and later untied.",
  "- A card whose transitionIn is a cut does not continue the card before it.",
  "- Never report where someone looks, how a distance is measured or a figure of speech.",
  "- Never add a fact the cards do not state. If a missing detail could make it possible, it is not a",
  "  conflict, except where the words say nothing holds, joins or helps, or where someone who cannot rise",
  "  touches someone the card keeps upright.",
  "Return only valid JSON.",
].join("\n");

export const POSE_PROMPT_SYSTEM = [
  "You are the Pose Reviewer for a film storyboarding system. The user message holds image prompts",
  "(frames: number, prompt). Each describes one still picture, drawn by an image model that takes every",
  "word literally. Where the words do not fit together it draws floating objects, stretched or extra",
  "limbs, or leaves the contact out. Find those places. You decide nothing about the film.",
  "",
  "Return JSON with conflicts: a list, empty when there are none. For each give:",
  "- number: the prompt it is in;",
  "- kind: impossible, when the words cannot all be true in one picture; or pose_missing, when the",
  "  contact could happen but only in a pose the prompt does not give;",
  "- statements: the exact words of that prompt that do not fit together, copied character for character,",
  "  one entry per statement, at least two;",
  "- why: one or two plain sentences saying what does not fit, or which pose is missing.",
  "",
  "Take the prompts one at a time. For every person, and for every touch between a person and a person",
  "or a thing, ask:",
  ...QUESTIONS,
  "",
  "Rules:",
  "- The model will not work out a bend, a crouch or a supporting hand that is not written. Where two",
  "  parts that touch are at clearly different heights in the poses written, or a body off the ground has",
  "  nothing written that holds it, report pose_missing. Where the pose that brings them together is",
  "  written, report nothing.",
  "- Report only bodies, objects and what the picture can show. Not style, light, mood, wording, or",
  "  what is difficult, unwise or unlikely.",
  "- What people wear and how many people there are is checked elsewhere. Never report clothing that is",
  "  described two ways, somebody both dressed and not, or a count that does not match. Clothing matters",
  "  here only where it lies between two things that touch.",
  "- Never add a fact the prompt does not state.",
  "Return only valid JSON.",
].join("\n");

/**
 * Asked of a whole scene as it plays, where the other two are asked of one text.
 *
 * A still can be sound and be of the wrong pair, and two sound stills can have a
 * clip between them that uses a hand before it is untied. The edit is here too:
 * where there is one, it is all the image editor is told of the closing picture.
 */
export const POSE_ACTION_SYSTEM = [
  "You are the Action Reviewer for a film storyboarding system. The user message holds scenes (scenes:",
  "number, card, opening, closing and, where a scene has them, edit and clip). card says what happens and",
  "is always right. opening and closing are the prompts for the still pictures the scene starts and ends",
  "on. edit tells an image editor how to turn the opening picture into the closing one. clip is the prompt",
  "for the film that runs from the one to the other. Each is drawn by a model that takes every word",
  "literally. Find where one of them has bodies or things do what they could not, or gives a touch to the",
  "wrong person. You decide nothing about the film.",
  "",
  "Return JSON with conflicts: a list, empty when there are none. For each give:",
  "- number: the scene;",
  "- in: the text that has to change: opening, closing, edit or clip;",
  "- kind: who, when a touch, a hold or a thing is with somebody other than the card says; order, for",
  "  anything else;",
  "- statements: the exact words that cannot be true together, copied character for character, one entry",
  "  per statement, at least two, the first from the text that has to change;",
  "- why: one or two plain sentences saying what is wrong.",
  "",
  "Take the scenes one at a time and ask:",
  "- Who: for every touch, hold, support and handover the card names, who does it, with what, and to whom?",
  "  Do the opening, the closing, the edit and the clip give it to those same people?",
  "- Order: in the clip, does what makes an act possible come before it? Somebody comes within reach before",
  "  touching, is let go before using a tied hand, puts a thing down before that hand takes another, has a",
  "  thing before using it, and a door, a lid or a coat is open before what is behind it is reached.",
  "- Support: from the first moment of the clip to the last, does something carry each body and each thing?",
  "- Speech: could whoever speaks aloud do so at that moment, or are their lips on something, or shut?",
  "- Change: does the edit leave each person in one place, and each hand with one thing to do?",
  "",
  "Rules:",
  "- Report only what the words make impossible or give to the wrong person. Never report what a text",
  "  leaves out: the pictures and the clip are read together, and each may leave detail to the others.",
  "- The opening is the first instant. That it does not show yet what the card brings about later is right.",
  "- People walk, turn, bend and reach without being told, unless the words keep them where they are.",
  "- Things that happen one after another are not a conflict, and neither is an attempt that fails.",
  "- A voice-over needs nobody's lips.",
  "- Camera, light, looks, clothing and how many people there are is checked elsewhere.",
  "- Never add a fact the texts do not state.",
  "Return only valid JSON.",
].join("\n");

/** Whether the words it rests on are really there. */
export function isQuoted(text: string, statements: readonly string[]): boolean {
  const real = [...new Set(statements.map((s) => s.trim()).filter((s) => containsQuote(text, s)))];
  return real.length >= 2 || (real.length === 1 && real[0]!.split(/\s+/).length >= LONE_QUOTE_WORDS);
}

export type PoseHit = { number: number; code: PoseCode; where?: PosePlace; statements: string[]; why: string; sure?: boolean };
/** Numbers a reading made a claim about that rests on words that are not there, or not of that card. */
export type Unfounded = Set<number>;
type Failure = { reason: FailureReason; detail?: string };
export type PoseCaller = {
  ask<T>(system: string, user: unknown, schema: ZodType<T, ZodTypeDef, unknown>): Promise<T | null>;
  calls: number;
  model?: string;
  format?: string;
  failure?: Failure;
};

/**
 * The planning model, asked again once when an answer cannot be used: now and
 * then it writes its reasoning where the answer should be.
 */
export function poseCaller(provider: PlanningProvider): PoseCaller {
  const caller: PoseCaller = {
    calls: 0,
    async ask(system, user, schema) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        caller.calls += 1;
        let result: ProviderResult<unknown>;
        try {
          result = await providerCall(provider, system, JSON.stringify(user), schema, { systemPromptScope: "storyboard" })();
        } catch (error) {
          result = {
            ok: false, provider: provider.name, reason: "request_failed",
            detail: error instanceof Error ? error.message : String(error),
          };
        }
        caller.model = result.model ?? caller.model;
        caller.format = result.format ?? caller.format;
        if (result.ok) return result.value as never;
        caller.failure = { reason: result.reason, detail: result.detail };
      }
      return null;
    },
  };
  return caller;
}

const cardText = (scene: PoseScene): string =>
  [scene.title, scene.storyBeat, scene.visualDescription ?? "", scene.actionDescription].join("\n");

/** One reading of some cards. `keep` is the number of the first that is not only there for context. */
export async function readCards(
  caller: PoseCaller, project: PoseProject, scenes: readonly PoseScene[], from: number, keep: number, to: number, unfounded?: Unfounded,
): Promise<PoseHit[] | null> {
  const answer: PoseAnswer | null = await caller.ask(POSE_CARD_SYSTEM, {
    cards: scenes.slice(from, to).map((scene, i) => ({
      number: from + i + 1,
      title: scene.title,
      beat: scene.storyBeat,
      visual: scene.visualDescription ?? "",
      action: scene.actionDescription,
      visible: scene.frameVisibility ?? null,
      transitionIn: opensNewShot(project, scene) ? "Cut to" : "Continuous",
    })),
  }, poseAnswerSchema);
  if (!answer) return null;
  /** What still holds in a card: its own words, and those of the cards it carries on from. */
  const founded = ({ number, statements }: { number: number; statements: string[] }): boolean => {
    const own = cardText(scenes[number - 1]!);
    const before = scenes.slice(readFrom(project, scenes, number - 1), number).map(cardText).join("\n");
    return isQuoted(before, statements) && statements.some((words) => containsQuote(own, words));
  };
  return answer.conflicts
    .filter((c) => Number.isInteger(c.number) && c.number > keep && c.number <= to)
    .filter((c) => founded(c) || (unfounded?.add(c.number), false))
    .map((c) => ({ number: c.number, code: "pose_impossible", statements: c.statements, why: c.why }));
}

/** One reading of some image prompts, numbered from 1. */
export async function readPrompts(caller: PoseCaller, whole: readonly string[], unfounded?: Unfounded): Promise<PoseHit[] | null> {
  // The cast and wardrobe blocks StoryForge adds hold no pose, and no correction may touch them.
  const prompts = whole.map(framePromptBody);
  const answer: PoseAnswer | null = await caller.ask(POSE_PROMPT_SYSTEM, {
    frames: prompts.map((prompt, i) => ({ number: i + 1, prompt })),
  }, poseAnswerSchema);
  return answer && answer.conflicts
    .filter((c) => prompts[c.number - 1] !== undefined)
    .filter((c) => isQuoted(prompts[c.number - 1]!, c.statements) || (unfounded?.add(c.number), false))
    .map((c) => ({ number: c.number, code: c.kind === "pose_missing" ? "pose_missing" : "pose_impossible", statements: c.statements, why: c.why }));
}

const ACTION_PLACES = { opening: "start", closing: "end", edit: "edit", clip: "clip" } as const;

/** One reading of some scenes as they play, numbered from 1. */
export async function readActions(
  caller: PoseCaller, project: PoseProject, scenes: readonly PoseScene[], unfounded?: Unfounded,
): Promise<PoseHit[] | null> {
  const played = scenes.map((scene) => {
    const { edit, clip } = playedTexts(project, scene);
    return {
      card: scene.actionDescription,
      opening: framePromptBody(scene.prompts?.startFramePrompt ?? ""),
      closing: framePromptBody(scene.prompts?.endFramePrompt ?? ""),
      ...(edit ? { edit: framePromptBody(edit) } : {}),
      ...(clip ? { clip: framePromptBody(clip) } : {}),
    };
  });
  const answer: ActionAnswer | null = await caller.ask(POSE_ACTION_SYSTEM, {
    scenes: played.map((texts, i) => ({ number: i + 1, ...texts })),
  }, actionAnswerSchema);
  return answer && answer.conflicts.flatMap((c): PoseHit[] => {
    const texts: Record<string, string | undefined> | undefined = played[c.number - 1];
    if (!texts) return [];
    // The text it has to be put right in must be one it quotes.
    const place = [c.in, "clip", "edit", "closing", "opening"].find((name) =>
      c.statements.some((words) => containsQuote(texts[name] ?? "", words))) as keyof typeof ACTION_PLACES | undefined;
    if (!place || !isQuoted(Object.values(texts).join("\n"), c.statements)) {
      unfounded?.add(c.number);
      return [];
    }
    return [{ number: c.number, code: c.kind === "who" ? "action_who" : "action_order", where: ACTION_PLACES[place], statements: c.statements, why: c.why }];
  });
}

export type Agreed = { hits: PoseHit[]; undecided: ReadonlySet<number> };

/**
 * What two readings agree on. One reading finds about three quarters of the
 * faults and now and then invents one; two that agree do better at both. A third
 * is read only where the first two differ.
 *
 * Agreement is on the problem, not on where it is: two readings that each find
 * something else in one prompt have not confirmed either. Those are kept as
 * notes, because both say it is not sound, and corrected by nobody unasked.
 */
export async function agreedHits(read: (unfounded: Unfounded) => Promise<PoseHit[] | null>): Promise<Agreed | null> {
  const same = (a: PoseHit, b: PoseHit) => a.number === b.number && sameConflict(a, b);
  const passes: PoseHit[][] = [];
  const baseless: Unfounded[] = [];
  const alike = ([a, b]: PoseHit[][]) =>
    a!.every((hit) => b!.some((other) => same(hit, other))) && b!.every((hit) => a!.some((other) => same(hit, other)));
  for (let i = 0; i < 3; i += 1) {
    if (i === 2 && (!passes.length || (passes.length === 2 && alike(passes)))) break;
    const unfounded: Unfounded = new Set();
    const pass = await read(unfounded);
    if (pass) { passes.push(pass); baseless.push(unfounded); }
  }
  if (passes.length < 2) return null;
  const problems: { hit: PoseHit; by: Set<number> }[] = [];
  passes.forEach((pass, i) => pass.forEach((hit) => {
    const known = problems.find((problem) => same(problem.hit, hit));
    if (known) known.by.add(i); else problems.push({ hit, by: new Set([i]) });
  }));
  const hits: PoseHit[] = [];
  const undecided = new Set<number>();
  for (const number of new Set(problems.map(({ hit }) => hit.number))) {
    const here = problems.filter(({ hit }) => hit.number === number);
    const agreed = here.filter(({ by }) => by.size >= 2);
    if (agreed.length) hits.push(...agreed.map(({ hit, by }) => ({ ...hit, sure: by.has(0) && by.has(1) })));
    else if (new Set(here.flatMap(({ by }) => [...by])).size >= 2) hits.push(...here.map(({ hit }) => ({ ...hit, sure: false })));
    else if (passes.length === 2) undecided.add(number);
  }
  // A claim made twice on words nobody wrote settles nothing, and is not a clean bill either.
  for (const number of new Set(baseless.flatMap((numbers) => [...numbers]))) {
    if (baseless.filter((numbers) => numbers.has(number)).length >= 2 && !hits.some((hit) => hit.number === number)) undecided.add(number);
  }
  return { hits, undecided };
}

/** Consecutive places in the list, in runs of at most `POSE_BATCH`. */
function runsOf(places: readonly number[]): number[][] {
  const runs: number[][] = [];
  for (const place of places) {
    const last = runs.at(-1);
    if (last && last.length < POSE_BATCH && last.at(-1) === place - 1) last.push(place);
    else runs.push([place]);
  }
  return runs;
}

const chunks = <T,>(list: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/**
 * Review every card, prompt and scene that has not been reviewed as it now stands.
 * Undefined, and no call, unless the project has physical checks on.
 *
 * What cannot be read, or cannot be agreed on, is left without a review rather
 * than recorded as clean, and is tried again the next time. `fresh` is true when
 * something was reviewed, which is when the result is worth saving.
 */
export async function ensurePoseReviews(
  project: PoseProject,
  scenes: readonly PoseScene[],
  stored: PoseReviews | undefined,
  provider: PlanningProvider | null,
  options: {
    onExecution?: ExecutionCollector;
    correlationId?: string;
    onProgress?: ProgressReporter;
    /** Review only these scenes, leaving any other that is out of date. */
    only?: ReadonlySet<string>;
    /** And only these parts of them. */
    parts?: readonly PosePart[];
    /** Asked before each batch. What was reviewed by then is kept. */
    shouldStop?: () => boolean;
  } = {},
): Promise<{ reviews: PoseReviews; fresh: boolean } | undefined> {
  const all = posesToReview(project, scenes, stored);
  const wanted = (index: number) => !options.only || options.only.has(scenes[index]!.id);
  const asked = (part: PosePart, places: readonly number[]) => !options.parts || options.parts.includes(part) ? places.filter(wanted) : [];
  const due = { cards: asked("card", all.cards), prompts: asked("prompts", all.prompts), actions: asked("action", all.actions) };
  if (!due.cards.length && !due.prompts.length && !due.actions.length) return stored ? { reviews: stored, fresh: false } : undefined;
  if (!provider) return { reviews: { ...stored }, fresh: false };

  const reviews: PoseReviews = { ...stored };
  const put = (index: number, part: ScenePoseReview) => {
    const { id } = scenes[index]!;
    reviews[id] = { ...reviews[id], ...part };
    reviewed += 1;
  };
  const caller = poseCaller(provider);
  const startedAt = new Date();
  let reviewed = 0;

  // A prompt the next scene opens on is the same text, and is read once.
  const texts = [...new Set(due.prompts.flatMap((index) => {
    const { startFramePrompt = "", endFramePrompt = "" } = scenes[index]!.prompts ?? {};
    return [startFramePrompt, endFramePrompt].filter((text) => text.trim());
  }))];
  const cardRuns = runsOf(due.cards);
  const promptRuns = chunks(texts, POSE_BATCH);
  const actionRuns = chunks(due.actions, ACTION_BATCH);
  const total = cardRuns.length + promptRuns.length + actionRuns.length;
  let done = 0;
  const next = (what: string) => {
    if (options.shouldStop?.()) return false;
    options.onProgress?.({ phase: "Checking poses", done, total, detail: `Reading ${what}, at least twice` });
    done += 1;
    return true;
  };

  for (const run of cardRuns) {
    const [first, last] = [run[0]!, run.at(-1)!];
    if (!next(first === last ? `scene card ${first + 1}` : `scene cards ${first + 1}–${last + 1}`)) break;
    const from = readFrom(project, scenes, first);
    const agreed = await agreedHits((unfounded) => readCards(caller, project, scenes, from, first, last + 1, unfounded));
    if (!agreed) continue;
    for (const index of run) {
      if (agreed.undecided.has(index + 1)) continue;
      const conflicts = agreed.hits.filter((hit) => hit.number === index + 1)
        .map(({ code, statements, why, sure }): PoseConflict => ({ code, where: "card", statements, why, sure }));
      put(index, { card: { key: cardPoseKey(project, scenes, index), conflicts } });
    }
  }

  const found = new Map<string, Omit<PoseConflict, "where">[]>();
  for (const batch of promptRuns) {
    if (!next(`${batch.length} keyframe ${batch.length === 1 ? "prompt" : "prompts"}`)) break;
    const agreed = await agreedHits((unfounded) => readPrompts(caller, batch, unfounded));
    if (!agreed) continue;
    batch.forEach((text, i) => {
      if (agreed.undecided.has(i + 1)) return;
      found.set(text, agreed.hits.filter((hit) => hit.number === i + 1)
        .map(({ code, statements, why, sure }) => ({ code, statements, why, sure })));
    });
  }
  for (const index of due.prompts) {
    const { startFramePrompt = "", endFramePrompt = "" } = scenes[index]!.prompts ?? {};
    const start = startFramePrompt.trim() ? found.get(startFramePrompt) : [];
    const end = endFramePrompt.trim() ? found.get(endFramePrompt) : [];
    if (!start || !end) continue;
    put(index, {
      prompts: {
        key: promptPoseKey(scenes[index]!)!,
        conflicts: [
          ...start.map((c): PoseConflict => ({ ...c, where: "start" })),
          ...end.map((c): PoseConflict => ({ ...c, where: "end" })),
        ],
      },
    });
  }

  for (const run of actionRuns) {
    if (!next(`how ${run.length === 1 ? "a scene plays" : `${run.length} scenes play`}`)) break;
    const agreed = await agreedHits((unfounded) => readActions(caller, project, run.map((index) => scenes[index]!), unfounded));
    if (!agreed) continue;
    run.forEach((index, i) => {
      if (agreed.undecided.has(i + 1)) return;
      const conflicts = agreed.hits.filter((hit) => hit.number === i + 1)
        .map(({ code, where = "clip", statements, why, sure }): PoseConflict => ({ code, where, statements, why, sure }));
      put(index, { action: { key: actionPoseKey(project, scenes[index]!)!, conflicts } });
    });
  }

  const attempted = due.cards.length + due.prompts.length + due.actions.length;
  options.onExecution?.(composeExecution({
    artifact: "pose_reviews",
    scope: "project",
    correlationId: options.correlationId,
    promptVersion: PROMPT_VERSIONS.poseReview,
    provider: provider.name,
    model: caller.model,
    format: caller.format,
    source: reviewed === attempted ? "llm" : reviewed ? "hybrid" : "deterministic",
    fallbackReason: reviewed === attempted ? undefined : caller.failure?.reason ?? "short_collection",
    detail: reviewed === attempted ? undefined
      : [`${attempted - reviewed} of ${attempted} left without a pose review`, caller.failure?.detail].filter(Boolean).join("; "),
    attempted: { total: attempted, fromLlm: reviewed },
    startedAt,
  }));
  return { reviews, fresh: reviewed > 0 };
}