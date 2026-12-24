import { randomUUID } from "node:crypto";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import {
  cardPoseOptions, mayMakeUnasked, promptPoseOptions, promptsFollowing, withCardChanges,
  type CardPoseChange, type CardPoseOption, type FixableScene, type FollowedField,
} from "@/lib/agents/pose-fix-agent";
import { cardPoseKey, currentPoseReview, mayBePlain, promptPoseKey, type PoseProject } from "@/lib/agents/pose-review";
import { ensurePoseReviews, poseCaller } from "@/lib/agents/pose-review-agent";
import type { ExecutionCollector } from "@/lib/agents/provenance";
import type { ProgressReporter } from "@/lib/agents/types";
import type { PoseConflict, PoseFix, PoseReviews, PoseSuggestion } from "@/lib/schemas/pose-review";
import type { ScenePrompts } from "@/lib/schemas/storyboard";

/**
 * Corrects the poses StoryForge has just written and got wrong, where the
 * correction is plain, and leaves the rest for the writer.
 *
 * Only ever given text that was written in this run. What somebody edited by
 * hand is reviewed and never changed without them.
 */

type Options = {
  onExecution?: ExecutionCollector;
  correlationId?: string;
  onProgress?: ProgressReporter;
  shouldStop?: () => boolean;
  /** The most agreement a correction may need and still be made without asking. */
  upTo?: "none" | "small";
};
/** What a problem came to: a correction made, or ways to settle it kept for the writer. */
export type Settled = { reviews: PoseReviews; fix?: PoseFix };
const FIXING = "Fixing poses";
export type PromptChanges = Partial<Record<FollowedField, string>>;
const PROMPT_FIELDS = ["startFramePrompt", "endFramePrompt", "endFrameEditPrompt", "videoPromptSegment"] as const;

export const poseFixMade = (by: PoseFix["by"], sceneId: string, conflict: Pick<PoseConflict, "where" | "why">, label: string, changes: PoseFix["changes"]): PoseFix => ({
  id: randomUUID(), at: new Date().toISOString(), sceneId, where: conflict.where, by, problem: conflict.why, label, changes,
});

/** Those card changes as the record keeps them. */
export const recordedCardChanges = (scenes: readonly { id: string }[], changes: readonly CardPoseChange[]): PoseFix["changes"] =>
  changes.map(({ index, field, before, after }) => ({ sceneId: scenes[index]!.id, field, before, after }));

/** Every prompt that is not what it was, wherever in the board it is. */
export const recordedPromptChanges = (before: readonly PromptFixScene[], after: readonly PromptFixScene[]): PoseFix["changes"] =>
  after.flatMap((now) => {
    const was = before.find((scene) => scene.id === now.id)?.prompts;
    return PROMPT_FIELDS.flatMap((field) => {
      const [old, text] = [was?.[field] ?? "", now.prompts[field] ?? ""];
      return old === text ? [] : [{ sceneId: now.id, field, before: old, after: text }];
    });
  });

/**
 * The reviews as they stand once a card has been corrected. The correction was
 * reviewed with the cards around it, so they are carried to the new text rather
 * than made again.
 */
export function reviewsAfterCardFix(
  project: PoseProject,
  before: readonly FixableScene[],
  after: readonly FixableScene[],
  reviews: PoseReviews,
  settled: number,
): PoseReviews {
  const next: PoseReviews = { ...reviews };
  after.forEach((scene, i) => {
    const card = currentPoseReview(project, before, reviews, scene.id).card;
    if (card) next[scene.id] = { ...next[scene.id], card: { key: cardPoseKey(project, after, i), conflicts: i === settled ? [] : card.conflicts } };
  });
  return next;
}

/** The same for a corrected prompt, whose own conflict is the only one it settles. */
export function reviewsAfterPromptFix(
  project: PoseProject,
  before: readonly PromptFixScene[],
  after: readonly PromptFixScene[],
  reviews: PoseReviews,
  settled: PoseConflict | undefined,
): PoseReviews {
  const next: PoseReviews = { ...reviews };
  for (const scene of after) {
    const known = currentPoseReview(project, before, reviews, scene.id).prompts;
    const key = promptPoseKey(scene);
    if (known && key) next[scene.id] = { ...next[scene.id], prompts: { key, conflicts: known.conflicts.filter((c) => c !== settled) } };
  }
  return next;
}

/** Remember that no plain correction was found, so the same search is not made again, and what was found instead. */
export function markTried(reviews: PoseReviews, sceneId: string, conflict: PoseConflict, options: readonly PoseSuggestion[] = []): PoseReviews {
  const part = conflict.where === "card" ? "card" : "prompts";
  const review = reviews[sceneId]?.[part];
  if (!review) return reviews;
  const conflicts = review.conflicts.map((c) => c.where === conflict.where && c.why === conflict.why
    ? { ...c, tried: true, options: [...options] } : c);
  return { ...reviews, [sceneId]: { ...reviews[sceneId], [part]: { ...review, conflicts } } };
}

/** A way to settle a card, as it is kept to be offered. */
export const cardSuggestion = (scenes: readonly { id: string }[], { label, why, story, changes }: CardPoseOption): PoseSuggestion => ({
  label, ...(why ? { why } : {}), ...(story ? { story } : {}), changes: recordedCardChanges(scenes, changes),
});

const PLACE_NAMES = { card: "the scene card", start: "the start frame prompt", end: "the end frame prompt" } as const;
/** "The end frame prompt: looking for a way to fix it". */
export const stepOn = (where: PoseConflict["where"], detail: string): string => {
  const place = PLACE_NAMES[where];
  return `${place.charAt(0).toUpperCase()}${place.slice(1)}: ${detail.charAt(0).toLowerCase()}${detail.slice(1)}`;
};

/** Review the cards just written and correct what is plain. Null when physical checks are off or nobody can be asked. */
export async function settleCards<S extends FixableScene>(
  project: PoseProject,
  scenes: readonly S[],
  provider: PlanningProvider | null,
  options: Options = {},
): Promise<{ scenes: S[]; reviews: PoseReviews; fixes: PoseFix[] } | null> {
  if (!provider) return null;
  const read = await ensurePoseReviews(project, scenes, undefined, provider, options);
  if (!read) return null;
  const upTo = options.upTo ?? "none";
  let working = [...scenes];
  let reviews = read.reviews;
  const fixes: PoseFix[] = [];
  const caller = poseCaller(provider);
  const problem = (i: number) => currentPoseReview(project, working, reviews, working[i]!.id).card?.conflicts.find(mayBePlain);
  const total = working.filter((_, i) => problem(i)).length;
  let done = 0;
  for (let i = 0; i < working.length; i += 1) {
    const conflict = problem(i);
    if (!conflict) continue;
    if (options.shouldStop?.()) break;
    const onStep = (detail: string) => options.onProgress?.({ phase: FIXING, done: Math.min(done, total), total, sceneNumber: i + 1, detail: stepOn("card", detail) });
    const found = await cardPoseOptions(caller, project, working, i, conflict.why, { upTo, onStep });
    done += 1;
    const option = found.find((candidate) => mayMakeUnasked(candidate, upTo));
    if (!option) {
      reviews = markTried(reviews, working[i]!.id, conflict, found.map((candidate) => cardSuggestion(working, candidate)));
      continue;
    }
    const corrected = withCardChanges(working, option.changes);
    reviews = reviewsAfterCardFix(project, working, corrected, reviews, i);
    fixes.push(poseFixMade("auto", working[i]!.id, conflict, option.label, recordedCardChanges(working, option.changes)));
    working = corrected;
  }
  return { scenes: working, reviews, fixes };
}
export type PromptFixScene = FixableScene & {
  prompts: Pick<ScenePrompts, "startFramePrompt" | "endFramePrompt" | "endFrameEditPrompt" | "videoPromptSegment">;
};

/** What a correction of one of a scene's frames is given to stay true to. The opening is settled first. */
export const promptContext = (scene: PromptFixScene, where: "start" | "end"): { frame: "start" | "end"; card: string; opening?: string } => ({
  frame: where, card: scene.actionDescription, ...(where === "end" ? { opening: scene.prompts.startFramePrompt } : {}),
});

/** The scene's other prompts that describe the same moment, or the way to it. */
export function promptsBeside(prompts: PromptFixScene["prompts"], where: "start" | "end"): PromptChanges {
  return {
    ...(where === "end" && prompts.endFrameEditPrompt ? { endFrameEditPrompt: prompts.endFrameEditPrompt } : {}),
    ...(prompts.videoPromptSegment ? { videoPromptSegment: prompts.videoPromptSegment } : {}),
  };
}

/**
 * Review the prompts of the scenes just written and correct what is plain.
 * `put` places a correction in the board, letting the next scene's opening
 * follow, or refuses one that brings a warning the prompt did not have.
 */
export async function settlePrompts<S extends PromptFixScene>(
  project: PoseProject,
  scenes: readonly S[],
  stored: PoseReviews | undefined,
  provider: PlanningProvider | null,
  options: Options & {
    /** Scenes whose prompts were written in this run, and which of their two frames. */
    only?: ReadonlySet<string>;
    frames?: readonly ("start" | "end")[];
    put: (scenes: readonly S[], sceneId: string, prompts: PromptChanges) => S[] | null;
    /** Told as each problem is dealt with, so a long run can be saved as it goes. */
    onSettled?: (settled: Settled) => Promise<void>;
  },
): Promise<{ scenes: S[]; reviews: PoseReviews; fixes: PoseFix[] } | null> {
  if (!provider) return null;
  const read = await ensurePoseReviews(project, scenes, stored, provider, options);
  if (!read) return null;
  const upTo = options.upTo ?? "none";
  let working = [...scenes];
  let reviews = read.reviews;
  const fixes: PoseFix[] = [];
  const caller = poseCaller(provider);
  const problems = (id: string) => (currentPoseReview(project, working, reviews, id).prompts?.conflicts ?? []).filter((conflict) =>
    mayBePlain(conflict) && !conflict.kept && conflict.where !== "card" && (!options.frames || options.frames.includes(conflict.where)));
  const wanted = working.filter(({ id }) => !options.only || options.only.has(id));
  const total = wanted.reduce((n, { id }) => n + problems(id).length, 0);
  let done = 0;
  for (let i = 0; i < working.length; i += 1) {
    const { id } = working[i]!;
    if (options.only && !options.only.has(id)) continue;
    for (const conflict of problems(id)) {
      if (conflict.where === "card") continue;
      if (options.shouldStop?.()) return { scenes: working, reviews, fixes };
      const { where } = conflict;
      const scene = working[i]!;
      const field = where === "start" ? "startFramePrompt" : "endFramePrompt";
      const before = scene.prompts[field];
      const onStep = (detail: string) => options.onProgress?.({ phase: FIXING, done: Math.min(done, total), total, sceneNumber: i + 1, detail: stepOn(where, detail) });
      const found = await promptPoseOptions(
        caller, before, conflict.why, promptContext(scene, where), scene.frameVisibility?.[where] ?? [], { upTo, onStep },
      );
      let fix: PoseFix | undefined;
      const offered: PoseSuggestion[] = [];
      for (const option of found) {
        if (!fix && mayMakeUnasked(option, upTo)) {
          onStep(`Bringing the scene's other prompts into line: ${option.label}`);
          // Half a correction would leave the clip or the edit asking for the pose just taken out.
          const beside = await promptsFollowing(caller, before, option.after, promptsBeside(scene.prompts, where));
          const corrected = beside && options.put(working, id, { [field]: option.after, ...beside });
          if (corrected) {
            fix = poseFixMade("auto", id, conflict, option.label, recordedPromptChanges(working, corrected));
            reviews = reviewsAfterPromptFix(project, working, corrected, reviews, conflict);
            working = corrected;
            break;
          }
        }
        offered.push({
          label: option.label,
          ...(option.story ? { story: option.story } : mayMakeUnasked(option, "none") ? { story: "needs a look at the scene's other prompts" } : {}),
          changes: [{ sceneId: id, field, before, after: option.after }],
        });
      }
      done += 1;
      if (fix) fixes.push(fix);
      else reviews = markTried(reviews, id, conflict, offered);
      await options.onSettled?.({ reviews, ...(fix ? { fix } : {}) });
    }
  }
  return { scenes: working, reviews, fixes };
}