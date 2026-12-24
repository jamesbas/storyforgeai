import { composeExecution, providerCall, type ExecutionCollector } from "@/lib/agents/provenance";
import type { PlanningProvider, ProviderResult } from "@/lib/agents/llm/provider";
import {
  cardPoseKey, posesToReview, promptPoseKey, readFrom, opensNewShot, type PoseProject, type PoseScene,
} from "@/lib/agents/pose-review";
import { PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import { framePromptBody } from "@/lib/agents/scene-cast";
import type { ProgressReporter } from "@/lib/agents/types";
import { containsQuote } from "@/lib/schemas/concept-contract";
import {
  poseAnswerSchema,
  type PoseAnswer, type PoseCode, type PoseConflict, type PoseReviews, type ScenePoseReview,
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
  "scene cards in order (cards: number, title, beat, action, visible, transitionIn). Find what a card",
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

/** Whether the words it rests on are really there. */
export function isQuoted(text: string, statements: readonly string[]): boolean {
  const real = [...new Set(statements.map((s) => s.trim()).filter((s) => containsQuote(text, s)))];
  return real.length >= 2 || (real.length === 1 && real[0]!.split(/\s+/).length >= LONE_QUOTE_WORDS);
}

export type PoseHit = { number: number; code: PoseCode; statements: string[]; why: string; sure?: boolean };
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

/** One reading of some cards. `keep` is the number of the first that is not only there for context. */
export async function readCards(caller: PoseCaller, project: PoseProject, scenes: readonly PoseScene[], from: number, keep: number, to: number): Promise<PoseHit[] | null> {
  const cards = scenes.slice(from, to);
  const answer: PoseAnswer | null = await caller.ask(POSE_CARD_SYSTEM, {
    cards: cards.map((scene, i) => ({
      number: from + i + 1,
      title: scene.title,
      beat: scene.storyBeat,
      action: scene.actionDescription,
      visible: scene.frameVisibility ?? null,
      transitionIn: opensNewShot(project, scene) ? "Cut to" : "Continuous",
    })),
  }, poseAnswerSchema);
  if (!answer) return null;
  const text = cards.map((scene) => [scene.title, scene.storyBeat, scene.actionDescription].join("\n")).join("\n");
  return answer.conflicts
    .filter((c) => c.number > keep && c.number <= to && isQuoted(text, c.statements))
    .map((c) => ({ number: c.number, code: "pose_impossible", statements: c.statements, why: c.why }));
}

/** One reading of some image prompts, numbered from 1. */
export async function readPrompts(caller: PoseCaller, whole: readonly string[]): Promise<PoseHit[] | null> {
  // The cast and wardrobe blocks StoryForge adds hold no pose, and no correction may touch them.
  const prompts = whole.map(framePromptBody);
  const answer: PoseAnswer | null = await caller.ask(POSE_PROMPT_SYSTEM, {
    frames: prompts.map((prompt, i) => ({ number: i + 1, prompt })),
  }, poseAnswerSchema);
  return answer && answer.conflicts
    .filter((c) => isQuoted(prompts[c.number - 1] ?? "", c.statements))
    .map((c) => ({ number: c.number, code: c.kind === "pose_missing" ? "pose_missing" : "pose_impossible", statements: c.statements, why: c.why }));
}

export type Agreed = { hits: PoseHit[]; undecided: ReadonlySet<number> };

/**
 * What two readings agree on. One reading finds about three quarters of the
 * faults and now and then invents one; two that agree do better at both. A third
 * is read only where the first two differ.
 */
export async function agreedHits(read: () => Promise<PoseHit[] | null>): Promise<Agreed | null> {
  const numbers = (pass: readonly PoseHit[]) => [...new Set(pass.map((hit) => hit.number))].sort((a, b) => a - b).join();
  const passes: PoseHit[][] = [];
  for (let i = 0; i < 3; i += 1) {
    if (i === 2 && (!passes.length || (passes.length === 2 && numbers(passes[0]!) === numbers(passes[1]!)))) break;
    const pass = await read();
    if (pass) passes.push(pass);
  }
  if (passes.length < 2) return null;
  const hits: PoseHit[] = [];
  const undecided = new Set<number>();
  for (const number of new Set(passes.flat().map((hit) => hit.number))) {
    const found = passes.flatMap((pass) => pass.find((hit) => hit.number === number) ?? []);
    if (found.length >= 2) hits.push({ ...found[0]!, sure: passes.slice(0, 2).every((pass) => pass.some((hit) => hit.number === number)) });
    else if (passes.length === 2) undecided.add(number);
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
 * Review every card and prompt that has not been reviewed as it now stands.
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
    /** Asked before each batch. What was reviewed by then is kept. */
    shouldStop?: () => boolean;
  } = {},
): Promise<{ reviews: PoseReviews; fresh: boolean } | undefined> {
  const all = posesToReview(project, scenes, stored);
  const wanted = (index: number) => !options.only || options.only.has(scenes[index]!.id);
  const due = { cards: all.cards.filter(wanted), prompts: all.prompts.filter(wanted) };
  if (!due.cards.length && !due.prompts.length) return stored ? { reviews: stored, fresh: false } : undefined;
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
  const total = cardRuns.length + promptRuns.length;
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
    const agreed = await agreedHits(() => readCards(caller, project, scenes, from, first, last + 1));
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
    const agreed = await agreedHits(() => readPrompts(caller, batch));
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
          // The scene before answers for an opening that is its own closing picture.
          ...(startFramePrompt === scenes[index - 1]?.prompts?.endFramePrompt ? [] : start.map((c): PoseConflict => ({ ...c, where: "start" }))),
          ...end.map((c): PoseConflict => ({ ...c, where: "end" })),
        ],
      },
    });
  }

  const attempted = due.cards.length + due.prompts.length;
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