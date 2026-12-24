import { randomUUID } from "node:crypto";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import {
  cardPoseOptions, promptPoseOptions, promptsFollowing, withCardChanges, type CardPoseChange, type FixableScene, type FollowedField,
} from "@/lib/agents/pose-fix-agent";
import { cardPoseKey, currentPoseReview, mayBePlain, promptPoseKey, type PoseProject } from "@/lib/agents/pose-review";
import { ensurePoseReviews, poseCaller, type PoseCaller } from "@/lib/agents/pose-review-agent";
import type { ExecutionCollector } from "@/lib/agents/provenance";
import type { ProgressReporter } from "@/lib/agents/types";
import type { PoseConflict, PoseFix, PoseReviews } from "@/lib/schemas/pose-review";
import type { ScenePrompts } from "@/lib/schemas/storyboard";

/**
 * Corrects the poses StoryForge has just written and got wrong, where the
 * correction is plain, and leaves the rest for the writer.
 *
 * Only ever given text that was written in this run. What somebody edited by
 * hand is reviewed and never changed without them.
 */

/**
 * Longest StoryForge spends looking for corrections nobody asked for, on top of
 * the reading. A minute for every three scenes: on a long story whose problems
 * are not plain ones, trying each of them once took the best part of an hour.
 * What it does not get to waits on its scene with the rest.
 */
export const correctionLimitMs = (scenes: number): number => Math.max(2, Math.ceil(scenes / 3)) * 60_000;

type Options = {
  onExecution?: ExecutionCollector;
  correlationId?: string;
  onProgress?: ProgressReporter;
  shouldStop?: () => boolean;
  /** Stop starting corrections after this long. Absent means none is left untried. */
  limitMs?: number;
};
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

/** Remember that no plain correction was found, so the same search is not made again. */
export function markTried(reviews: PoseReviews, sceneId: string, conflict: PoseConflict): PoseReviews {
  const part = conflict.where === "card" ? "card" : "prompts";
  const review = reviews[sceneId]?.[part];
  if (!review) return reviews;
  const conflicts = review.conflicts.map((c) => c.where === conflict.where && c.why === conflict.why ? { ...c, tried: true } : c);
  return { ...reviews, [sceneId]: { ...reviews[sceneId], [part]: { ...review, conflicts } } };
}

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
  let working = [...scenes];
  let reviews = read.reviews;
  const fixes: PoseFix[] = [];
  const caller = poseCaller(provider);
  const until = Date.now() + (options.limitMs ?? Infinity);
  for (let i = 0; i < working.length; i += 1) {
    const conflict = currentPoseReview(project, working, reviews, working[i]!.id).card?.conflicts[0];
    if (!conflict || !mayBePlain(conflict)) continue;
    if (options.shouldStop?.() || Date.now() >= until) break;
    options.onProgress?.({ phase: "Correcting impossible poses", done: i, total: working.length });
    const option = (await cardPoseOptions(caller, project, working, i, conflict.why, { onlyObvious: true })).find((o) => o.obvious);
    if (!option) {
      reviews = markTried(reviews, working[i]!.id, conflict);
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

/** The scene's other prompts that describe the same moment, or the way to it. */
export function promptsBeside(prompts: PromptFixScene["prompts"], where: "start" | "end"): PromptChanges {
  return {
    ...(where === "end" && prompts.endFrameEditPrompt ? { endFrameEditPrompt: prompts.endFrameEditPrompt } : {}),
    ...(prompts.videoPromptSegment ? { videoPromptSegment: prompts.videoPromptSegment } : {}),
  };
}

/** The plain correction of one prompt, with what it changes beside it. Null when there is none. */
async function settlePrompt(
  caller: PoseCaller,
  scene: PromptFixScene,
  conflict: PoseConflict,
): Promise<{ label: string; prompts: PromptChanges } | null> {
  if (conflict.where === "card") return null;
  const field = conflict.where === "start" ? "startFramePrompt" : "endFramePrompt";
  const before = scene.prompts[field];
  const people = scene.frameVisibility?.[conflict.where] ?? [];
  const option = (await promptPoseOptions(caller, before, conflict.why, { frame: conflict.where, card: scene.actionDescription }, people, { onlyObvious: true })).find((o) => o.obvious);
  if (!option) return null;
  // Half a correction would leave the clip or the edit asking for the pose just taken out.
  const beside = await promptsFollowing(caller, before, option.after, promptsBeside(scene.prompts, conflict.where));
  return beside && { label: option.label, prompts: { [field]: option.after, ...beside } };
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
  },
): Promise<{ scenes: S[]; reviews: PoseReviews; fixes: PoseFix[] } | null> {
  if (!provider) return null;
  const read = await ensurePoseReviews(project, scenes, stored, provider, options);
  if (!read) return null;
  let working = [...scenes];
  let reviews = read.reviews;
  const fixes: PoseFix[] = [];
  const caller = poseCaller(provider);
  const until = Date.now() + (options.limitMs ?? Infinity);
  for (let i = 0; i < working.length; i += 1) {
    const { id } = working[i]!;
    if (options.only && !options.only.has(id)) continue;
    for (const conflict of currentPoseReview(project, working, reviews, id).prompts?.conflicts ?? []) {
      if (!mayBePlain(conflict) || conflict.kept || (options.frames && conflict.where !== "card" && !options.frames.includes(conflict.where))) continue;
      if (options.shouldStop?.() || Date.now() >= until) return { scenes: working, reviews, fixes };
      options.onProgress?.({ phase: "Correcting impossible poses", done: i, total: working.length });
      const found = await settlePrompt(caller, working[i]!, conflict);
      const corrected = found && options.put(working, id, found.prompts);
      if (!corrected) {
        reviews = markTried(reviews, id, conflict);
        continue;
      }
      fixes.push(poseFixMade("auto", id, conflict, found.label, recordedPromptChanges(working, corrected)));
      reviews = reviewsAfterPromptFix(project, working, corrected, reviews, conflict);
      working = corrected;
    }
  }
  return { scenes: working, reviews, fixes };
}