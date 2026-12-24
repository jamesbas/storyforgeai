import { physicalChecksOn } from "@/lib/agents/scene-state";
import { isNewShotTransition } from "@/lib/media/seam";
import type { PoseConflict, PoseReview, PoseReviews, PoseSuggestion } from "@/lib/schemas/pose-review";
import type { Project } from "@/lib/schemas/project";
import type { SceneDraft, ScenePrompts } from "@/lib/schemas/storyboard";
import { DEFAULT_SCENE_CONTINUITY } from "@/lib/types";

/**
 * Which pose reviews still hold, and which cards and prompts need one. Pure, so
 * the browser can tell too: the reviewing itself is `pose-review-agent.ts`.
 */

export type PoseProject = Pick<Project, "physicalChecks" | "style" | "sceneContinuity">;
export type PoseScene = Pick<SceneDraft, "id" | "title" | "storyBeat" | "actionDescription" | "frameVisibility" | "transitionIn"> & {
  prompts?: Pick<ScenePrompts, "startFramePrompt" | "endFramePrompt">;
};

/** How far back a card is read for what still holds somebody. */
export const POSE_CONTEXT_CARDS = 6;

function hashOf(parts: readonly string[]): string {
  const text = parts.join("\u0000");
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = (Math.imul(hash, 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

export function opensNewShot(project: PoseProject, scene: Pick<PoseScene, "transitionIn">): boolean {
  return (project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "cut" || isNewShotTransition(scene.transitionIn);
}

/** Where to start reading for this card: somebody tied two cards ago is still tied, until a cut. */
export function readFrom(project: PoseProject, scenes: readonly PoseScene[], index: number): number {
  let from = index;
  while (from > 0 && index - from < POSE_CONTEXT_CARDS && !opensNewShot(project, scenes[from]!)) from -= 1;
  return from;
}

/**
 * Of the card and of those it carries on from, because untying somebody in one
 * card changes what the next may show them doing.
 */
export function cardPoseKey(project: PoseProject, scenes: readonly PoseScene[], index: number): string {
  return hashOf(scenes.slice(readFrom(project, scenes, index), index + 1)
    .flatMap((scene) => [scene.title, scene.storyBeat, scene.actionDescription]));
}

export function promptPoseKey(scene: PoseScene): string | undefined {
  const { startFramePrompt = "", endFramePrompt = "" } = scene.prompts ?? {};
  return startFramePrompt.trim() || endFramePrompt.trim() ? hashOf([startFramePrompt, endFramePrompt]) : undefined;
}

const holds = (review: PoseReview | undefined, key: string | undefined): PoseReview | undefined =>
  review && key !== undefined && review.key === key ? review : undefined;

/** A scene's reviews, leaving out any made of text that has changed since. */
export function currentPoseReview(
  project: PoseProject,
  scenes: readonly PoseScene[],
  reviews: PoseReviews | undefined,
  sceneId: string,
): { card?: PoseReview; prompts?: PoseReview } {
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const stored = reviews?.[sceneId];
  if (index < 0 || !stored || !physicalChecksOn(project)) return {};
  return {
    card: holds(stored.card, cardPoseKey(project, scenes, index)),
    prompts: holds(stored.prompts, promptPoseKey(scenes[index]!)),
  };
}

/** Places in the list whose card, and whose prompts, nobody has reviewed as they now stand. */
export function posesToReview(
  project: PoseProject,
  scenes: readonly PoseScene[],
  reviews: PoseReviews | undefined,
): { cards: number[]; prompts: number[] } {
  if (!physicalChecksOn(project)) return { cards: [], prompts: [] };
  const cards: number[] = [];
  const prompts: number[] = [];
  scenes.forEach((scene, index) => {
    const current = currentPoseReview(project, scenes, reviews, scene.id);
    if (!current.card) cards.push(index);
    if (!current.prompts && promptPoseKey(scene) !== undefined) prompts.push(index);
  });
  return { cards, prompts };
}

/** Everything known to be wrong with a scene's poses as it now stands, leaving out what the writer means to keep. */
export function poseConflicts(
  project: PoseProject,
  scenes: readonly PoseScene[],
  reviews: PoseReviews | undefined,
  sceneId: string,
): PoseConflict[] {
  const { card, prompts } = currentPoseReview(project, scenes, reviews, sceneId);
  return [...(card?.conflicts ?? []), ...(prompts?.conflicts ?? [])].filter((conflict) => !conflict.kept);
}

/** One the writer has to settle, rather than one that may not be a problem at all. */
export const needsSettling = (conflict: PoseConflict): boolean => conflict.sure !== false;

/**
 * One StoryForge may still be able to correct without asking. A search made
 * before suggestions were kept threw away what it found, so it is made again.
 */
export const mayBePlain = (conflict: PoseConflict): boolean => Boolean(conflict.sure) && !(conflict.tried && conflict.options);

/** The suggestions kept for a problem that still fit the text they were made from. */
export function usableSuggestions(
  scenes: readonly (PoseScene & { visualDescription?: string })[],
  conflict: PoseConflict,
): PoseSuggestion[] {
  const now = (sceneId: string, field: string): unknown => {
    const scene = scenes.find((candidate) => candidate.id === sceneId);
    const all = { ...scene, ...scene?.prompts } as Record<string, unknown>;
    return all[field];
  };
  return (conflict.options ?? []).filter(({ changes }) => changes.length && changes.every((change) => now(change.sceneId, change.field) === change.before));
}
