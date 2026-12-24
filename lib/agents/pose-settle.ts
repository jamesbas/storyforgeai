import { randomUUID } from "node:crypto";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import {
  actionPoseOptions, cardPoseOptions, mayMakeUnasked, promptPoseOptions, promptsFollowing, withCardChanges,
  type CardPoseChange, type CardPoseOption, type FixableScene, type FollowedField,
} from "@/lib/agents/pose-fix-agent";
import { cardPoseKey, currentPoseReview, mayBePlain, partOf, PLACE_FIELDS, poseConflicts, promptPoseKey, type PoseProject } from "@/lib/agents/pose-review";
import { ensurePoseReviews, isQuoted, poseCaller, type PoseCaller } from "@/lib/agents/pose-review-agent";
import type { ExecutionCollector } from "@/lib/agents/provenance";
import { physicalChecksOn } from "@/lib/agents/scene-state";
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

/** The problem a correction answers, as much of it as whoever asks for the correction knows. */
export type Problem = Pick<PoseConflict, "where" | "why"> & Partial<Pick<PoseConflict, "code" | "statements">>;

export const poseFixMade = (by: PoseFix["by"], sceneId: string, { where, why, code, statements }: Problem, label: string, changes: PoseFix["changes"]): PoseFix => ({
  id: randomUUID(), at: new Date().toISOString(), sceneId, where, by, problem: why, ...(code ? { code } : {}), ...(statements?.length ? { statements } : {}), label, changes,
});

/**
 * The problems left once one of them is settled: those whose words still stand.
 * The corrected text was read again, so one whose words are gone went with them.
 */
const stillThere = (conflicts: readonly PoseConflict[], settled: Pick<PoseConflict, "where" | "why"> | undefined, textOf: (where: PoseConflict["where"]) => string): PoseConflict[] =>
  conflicts.filter((conflict) => !(settled && conflict.where === settled.where && conflict.why === settled.why) &&
    (conflict.kept || isQuoted(textOf(conflict.where), conflict.statements)));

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
  place: number,
  settled: Pick<PoseConflict, "where" | "why">,
): PoseReviews {
  const next: PoseReviews = { ...reviews };
  const text = after.slice(0, place + 1).map((scene) => [scene.title, scene.storyBeat, scene.visualDescription, scene.actionDescription].join("\n")).join("\n");
  after.forEach((scene, i) => {
    const card = currentPoseReview(project, before, reviews, scene.id).card;
    if (card) {
      next[scene.id] = {
        ...next[scene.id],
        card: { key: cardPoseKey(project, after, i), conflicts: i === place ? stillThere(card.conflicts, settled, () => text) : card.conflicts },
      };
    }
  });
  return next;
}

/** The same for a corrected prompt. The scenes it reached into keep their own problems, where the words still stand. */
export function reviewsAfterPromptFix(
  project: PoseProject,
  before: readonly PromptFixScene[],
  after: readonly PromptFixScene[],
  reviews: PoseReviews,
  sceneId: string,
  settled: Pick<PoseConflict, "where" | "why"> | undefined,
): PoseReviews {
  const next: PoseReviews = { ...reviews };
  for (const scene of after) {
    const known = currentPoseReview(project, before, reviews, scene.id).prompts;
    const key = promptPoseKey(scene);
    if (known && key) {
      const textOf = (where: PoseConflict["where"]) => (where === "card" ? "" : scene.prompts[PLACE_FIELDS[where]] ?? "");
      next[scene.id] = {
        ...next[scene.id],
        prompts: { key, conflicts: stillThere(known.conflicts, scene.id === sceneId ? settled : undefined, textOf) },
      };
    }
  }
  return next;
}

/** Remember that no plain correction was found, so the same search is not made again, and what was found instead. */
export function markTried(reviews: PoseReviews, sceneId: string, conflict: PoseConflict, options: readonly PoseSuggestion[] = []): PoseReviews {
  const part = partOf(conflict);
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

const PLACE_NAMES = {
  card: "the scene card", start: "the start frame prompt", end: "the end frame prompt", edit: "the end-frame edit", clip: "the clip prompt",
} as const;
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
  const read = await ensurePoseReviews(project, scenes, undefined, provider, { ...options, parts: ["card"] });
  if (!read) return null;
  const upTo = options.upTo ?? "none";
  let working = [...scenes];
  let reviews = read.reviews;
  const fixes: PoseFix[] = [];
  const caller = poseCaller(provider);
  const problems = (i: number) => currentPoseReview(project, working, reviews, working[i]!.id).card?.conflicts ?? [];
  const total = working.reduce((n, _, i) => n + problems(i).filter(mayBePlain).length, 0);
  let done = 0;
  for (let i = 0; i < working.length; i += 1) {
    const seen = new Set<string>();
    for (;;) {
      const conflict = problems(i).find((c) => mayBePlain(c) && !seen.has(c.why));
      if (!conflict) break;
      if (options.shouldStop?.()) return { scenes: working, reviews, fixes };
      seen.add(conflict.why);
      const known = problems(i).filter((c) => c !== conflict);
      const onStep = (detail: string) => options.onProgress?.({ phase: FIXING, done: Math.min(done, total), total, sceneNumber: i + 1, detail: stepOn("card", detail) });
      const found = await cardPoseOptions(caller, project, working, i, conflict.why, { upTo, known, onStep });
      done += 1;
      const option = found.find((candidate) => mayMakeUnasked(candidate, upTo));
      if (!option) {
        reviews = markTried(reviews, working[i]!.id, conflict, found.map((candidate) => cardSuggestion(working, candidate)));
        continue;
      }
      const corrected = withCardChanges(working, option.changes);
      reviews = reviewsAfterCardFix(project, working, corrected, reviews, i, conflict);
      fixes.push(poseFixMade("auto", working[i]!.id, conflict, option.label, recordedCardChanges(working, option.changes)));
      working = corrected;
    }
  }
  return { scenes: working, reviews, fixes };
}
export type PromptFixScene = FixableScene & {
  prompts: Pick<ScenePrompts, "startFramePrompt" | "endFramePrompt" | "endFrameEditPrompt" | "videoPromptSegment"> & Partial<Pick<ScenePrompts, "videoPromptFamily">>;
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

/** What is wrong with a scene's two pictures, taken one at a time. */
const inPictures = (conflict: PoseConflict): conflict is PoseConflict & { where: "start" | "end" } =>
  partOf(conflict) === "prompts" && (conflict.where === "start" || conflict.where === "end");

/**
 * Look for ways to put right how these scenes play and keep them to be offered.
 * None is made here, so it changes only the reviews.
 */
async function suggestForActions(
  caller: PoseCaller, project: PoseProject, scenes: readonly PromptFixScene[], stored: PoseReviews, only: ReadonlySet<string> | undefined,
  { onProgress, shouldStop, onSettled }: Pick<Options, "onProgress" | "shouldStop"> & { onSettled?: (settled: Settled) => Promise<void> },
): Promise<PoseReviews> {
  let reviews = stored;
  const due = scenes.flatMap((scene, i) => only && !only.has(scene.id) ? [] : poseConflicts(project, scenes, reviews, scene.id)
    .filter((conflict) => partOf(conflict) === "action" && mayBePlain(conflict)).map((conflict) => ({ scene, i, conflict })));
  for (const [done, { scene, i, conflict }] of due.entries()) {
    if (conflict.where === "card") continue;
    if (shouldStop?.()) break;
    const field = PLACE_FIELDS[conflict.where];
    const known = due.filter((other) => other.scene === scene && other.conflict !== conflict).map((other) => other.conflict);
    const found = await actionPoseOptions(caller, project, scene, conflict.where, conflict.why, {
      known, onStep: (detail) => onProgress?.({ phase: "Finding fixes", done, total: due.length, sceneNumber: i + 1, detail: stepOn(conflict.where, detail) }),
    });
    reviews = markTried(reviews, scene.id, conflict, found.map(({ label, after }) => ({
      label, changes: [{ sceneId: scene.id, field, before: scene.prompts[field] ?? "", after }],
    })));
    await onSettled?.({ reviews });
  }
  return reviews;
}

/**
 * Review the prompts of the scenes just written and correct what is plain, then
 * read each scene as it plays and keep a way to settle what is found.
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
  // How a scene plays is read last, from prompts nothing here will change again.
  const read = await ensurePoseReviews(project, scenes, stored, provider, { ...options, parts: ["card", "prompts"] });
  if (!read && !physicalChecksOn(project)) return null;
  const upTo = options.upTo ?? "none";
  let working = [...scenes];
  let reviews = read?.reviews ?? { ...stored };
  const fixes: PoseFix[] = [];
  const caller = poseCaller(provider);
  const problems = (id: string) => poseConflicts(project, working, reviews, id).filter(inPictures)
    .filter((conflict) => mayBePlain(conflict) && (!options.frames || options.frames.includes(conflict.where)));
  const wanted = working.filter(({ id }) => !options.only || options.only.has(id));
  const total = wanted.reduce((n, { id }) => n + problems(id).length, 0);
  let done = 0;
  for (let i = 0; i < working.length; i += 1) {
    const { id } = working[i]!;
    if (options.only && !options.only.has(id)) continue;
    const seen = new Set<string>();
    for (;;) {
      const conflict = problems(id).find((c) => !seen.has(`${c.where}:${c.why}`));
      if (!conflict) break;
      if (options.shouldStop?.()) return { scenes: working, reviews, fixes };
      const { where } = conflict;
      seen.add(`${where}:${conflict.why}`);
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
            reviews = reviewsAfterPromptFix(project, working, corrected, reviews, id, conflict);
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
  const { onExecution, correlationId, onProgress, shouldStop, only, onSettled } = options;
  if (shouldStop?.()) return { scenes: working, reviews, fixes };
  const played = await ensurePoseReviews(project, working, reviews, provider, { onExecution, correlationId, onProgress, shouldStop, only, parts: ["action"] });
  if (played?.fresh) await onSettled?.({ reviews: played.reviews });
  reviews = await suggestForActions(caller, project, working, played?.reviews ?? reviews, only, { onProgress, shouldStop, onSettled });
  return { scenes: working, reviews, fixes };
}