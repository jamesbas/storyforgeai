import { physicalChecksOn } from "@/lib/agents/scene-state";
import { isNewShotTransition, statedHeadcount } from "@/lib/media/seam";
import { DEFERRED_VIDEO_PROMPT } from "@/lib/agents/prompt-family";
import type { PoseConflict, PosePart, PosePlace, PoseReview, PoseReviews, PoseSuggestion } from "@/lib/schemas/pose-review";
import type { Project } from "@/lib/schemas/project";
import type { SceneDraft, ScenePrompts } from "@/lib/schemas/storyboard";
import { DEFAULT_SCENE_CONTINUITY, generationStages } from "@/lib/types";

/**
 * Which pose reviews still hold, and which cards and prompts need one. Pure, so
 * the browser can tell too: the reviewing itself is `pose-review-agent.ts`.
 */

export type PoseProject = Pick<Project, "physicalChecks" | "style" | "sceneContinuity"> & Partial<Pick<Project, "generationMode">>;
export type PoseScene = Pick<SceneDraft, "id" | "title" | "storyBeat" | "actionDescription" | "frameVisibility" | "transitionIn"> & {
  visualDescription?: string;
  prompts?: Pick<ScenePrompts, "startFramePrompt" | "endFramePrompt"> &
    Partial<Pick<ScenePrompts, "endFrameEditPrompt" | "videoPromptSegment" | "videoPromptFamily">>;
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

/** Whether the scene opens on the picture the one before it ends on, which that scene then answers for. */
export function opensOnLastPicture(project: PoseProject, scenes: readonly PoseScene[], index: number): boolean {
  const scene = scenes[index];
  const before = scenes[index - 1];
  return Boolean(scene?.prompts && before?.prompts) && !opensNewShot(project, scene!) &&
    (project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "reuse_end_frame" &&
    scene!.prompts!.startFramePrompt === before!.prompts!.endFramePrompt;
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
  return hashOf(scenes.slice(readFrom(project, scenes, index), index + 1).flatMap((scene) => [
    scene.title, scene.storyBeat, scene.visualDescription ?? "", scene.actionDescription, JSON.stringify(scene.frameVisibility ?? null),
  ]));
}

/**
 * What a card was keyed by before 3.67, when it was reviewed without what it says
 * we see. Such a review stands until its card changes: dropping them all would
 * throw away every suggestion and decision a project already holds.
 */
const cardPoseKeyBefore367 = (project: PoseProject, scenes: readonly PoseScene[], index: number): string =>
  hashOf(scenes.slice(readFrom(project, scenes, index), index + 1)
    .flatMap((scene) => [scene.title, scene.storyBeat, scene.actionDescription]));

export function promptPoseKey(scene: PoseScene): string | undefined {
  const { startFramePrompt = "", endFramePrompt = "" } = scene.prompts ?? {};
  return startFramePrompt.trim() || endFramePrompt.trim() ? hashOf([startFramePrompt, endFramePrompt]) : undefined;
}

/** The prompt each place outside the card stands for. */
export const PLACE_FIELDS = {
  start: "startFramePrompt", end: "endFramePrompt", edit: "endFrameEditPrompt", clip: "videoPromptSegment",
} as const satisfies Record<Exclude<PosePlace, "card">, keyof ScenePrompts>;

/** The edit and the clip a scene renders from, leaving out a clip nobody will render. */
export function playedTexts(project: PoseProject, scene: PoseScene): { edit?: string; clip?: string } {
  const { endFrameEditPrompt: edit = "", videoPromptSegment: clip = "", videoPromptFamily } = scene.prompts ?? {};
  const rendersClip = videoPromptFamily !== DEFERRED_VIDEO_PROMPT &&
    (project.generationMode === undefined || generationStages(project.generationMode).video);
  return { ...(edit.trim() ? { edit } : {}), ...(clip.trim() && rendersClip ? { clip } : {}) };
}

/**
 * Of everything the scene is played from. Undefined where there is nothing to
 * compare: no pictures, nobody in them, or one person in two stills and no more.
 */
export function actionPoseKey(project: PoseProject, scene: PoseScene): string | undefined {
  if (promptPoseKey(scene) === undefined) return undefined;
  const { edit = "", clip = "" } = playedTexts(project, scene);
  const { startFramePrompt, endFramePrompt } = scene.prompts!;
  const seen = scene.frameVisibility && new Set([...scene.frameVisibility.start, ...scene.frameVisibility.end]).size;
  // Nobody listed may be somebody without a name, so only a prompt that says it is empty counts as empty.
  if (seen === 0 && statedHeadcount(startFramePrompt) === 0 && statedHeadcount(endFramePrompt) === 0) return undefined;
  if (!edit && !clip && seen !== undefined && seen < 2) return undefined;
  return hashOf([scene.actionDescription, startFramePrompt, endFramePrompt, edit, clip]);
}

/** Which reading a finding came from, and so where it is kept. */
export const partOf = ({ code, where }: Pick<PoseConflict, "code" | "where">): PosePart =>
  code === "action_order" || code === "action_who" ? "action" : where === "card" ? "card" : "prompts";

const LITTLE_WORDS = new Set((
  "the and her his him she with from that this are not for its their they them into over both one has have was were been but who " +
  "which while where than then there out off all any can cannot"
).split(" "));
const wordsOf = (text: string): Set<string> =>
  new Set(text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 2 && !LITTLE_WORDS.has(word)));
function shared(a: string, b: string): number {
  const [one, other] = [wordsOf(a), wordsOf(b)];
  const least = Math.min(one.size, other.size);
  return least ? [...one].filter((word) => other.has(word)).length / least : 0;
}
const MOSTLY_THE_SAME = 0.6;
const SAME_REASON = 0.4;

/**
 * Whether two findings in one text are of one problem.
 *
 * By the words they quote: over 536 repeated readings of the same fault, all
 * shared a quotation and 97% shared two. Two different faults can share one, a
 * fact both rest on, so with only one in common they must also give one reason.
 */
export function sameConflict(a: Pick<PoseConflict, "statements" | "why">, b: Pick<PoseConflict, "statements" | "why">): boolean {
  const found = (from: readonly string[], to: readonly string[]) =>
    from.filter((words) => to.some((other) => shared(words, other) >= MOSTLY_THE_SAME)).length;
  const matches = Math.max(found(a.statements, b.statements), found(b.statements, a.statements));
  if (matches >= 2) return true;
  return matches === 1 && (Math.min(a.statements.length, b.statements.length) === 1 || shared(a.why, b.why) >= SAME_REASON);
}

const holds = (review: PoseReview | undefined, key: string | undefined): PoseReview | undefined =>
  review && key !== undefined && review.key === key ? review : undefined;

/** A scene's reviews, leaving out any made of text that has changed since. */
export function currentPoseReview(
  project: PoseProject,
  scenes: readonly PoseScene[],
  reviews: PoseReviews | undefined,
  sceneId: string,
): Partial<Record<PosePart, PoseReview>> {
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const stored = reviews?.[sceneId];
  if (index < 0 || !stored || !physicalChecksOn(project)) return {};
  return {
    card: holds(stored.card, cardPoseKey(project, scenes, index)) ?? holds(stored.card, cardPoseKeyBefore367(project, scenes, index)),
    prompts: holds(stored.prompts, promptPoseKey(scenes[index]!)),
    action: holds(stored.action, actionPoseKey(project, scenes[index]!)),
  };
}

/** Places in the list whose card, prompts, and whole action nobody has reviewed as they now stand. */
export function posesToReview(
  project: PoseProject,
  scenes: readonly PoseScene[],
  reviews: PoseReviews | undefined,
): { cards: number[]; prompts: number[]; actions: number[] } {
  if (!physicalChecksOn(project)) return { cards: [], prompts: [], actions: [] };
  const cards: number[] = [];
  const prompts: number[] = [];
  const actions: number[] = [];
  scenes.forEach((scene, index) => {
    const current = currentPoseReview(project, scenes, reviews, scene.id);
    if (!current.card) cards.push(index);
    if (!current.prompts && promptPoseKey(scene) !== undefined) prompts.push(index);
    if (!current.action && actionPoseKey(project, scene) !== undefined) actions.push(index);
  });
  return { cards, prompts, actions };
}

/** Which scenes have a part nobody has reviewed as it now stands. */
export function uncheckedScenes(project: PoseProject, scenes: readonly PoseScene[], reviews: PoseReviews | undefined): Set<number> {
  const { cards, prompts, actions } = posesToReview(project, scenes, reviews);
  return new Set([...cards, ...prompts, ...actions]);
}

/** Everything known to be wrong with a scene's poses as it now stands, leaving out what the writer means to keep. */
export function poseConflicts(
  project: PoseProject,
  scenes: readonly PoseScene[],
  reviews: PoseReviews | undefined,
  sceneId: string,
): PoseConflict[] {
  const { card, prompts, action } = currentPoseReview(project, scenes, reviews, sceneId);
  // The scene before answers for an opening that is its own closing picture.
  const carried = opensOnLastPicture(project, scenes, scenes.findIndex((scene) => scene.id === sceneId));
  return [card, prompts, action].flatMap((review) => review?.conflicts ?? [])
    .filter((conflict) => !conflict.kept && !(carried && conflict.where === "start"));
}

/** One the writer has to settle, rather than one that may not be a problem at all. */
export const needsSettling = (conflict: PoseConflict): boolean => conflict.sure !== false;

/**
 * One StoryForge may still be able to correct without asking, or find a way to.
 * A search made before suggestions were kept threw away what it found, so it is
 * made again.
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
