import { z } from "zod";
import { carryEndFramesForward } from "@/lib/agents/continuity";
import { getPlanningProvider, type PlanningProvider } from "@/lib/agents/llm/provider";
import { currentPoseReview, mayBePlain, needsSettling, poseConflicts, posesToReview, cardPoseKey, promptPoseKey } from "@/lib/agents/pose-review";
import { ensurePoseReviews, poseCaller, type PoseCaller } from "@/lib/agents/pose-review-agent";
import { cardPoseOptions, promptPoseOptions, promptsFollowing } from "@/lib/agents/pose-fix-agent";
import {
  correctionLimitMs, markTried, poseFixMade, promptsBeside, recordedCardChanges, recordedPromptChanges, reviewsAfterCardFix, reviewsAfterPromptFix, settlePrompts,
} from "@/lib/agents/pose-settle";
import { storedPromptWarnings, storedSceneImageContext } from "@/lib/agents/prompt-validation";
import { charactersInScene } from "@/lib/agents/scene-cast";
import { physicalChecksOn } from "@/lib/agents/scene-state";
import type { ProgressReporter } from "@/lib/agents/types";
import { repository } from "@/lib/db/store";
import { NotFoundError, ValidationError } from "@/lib/errors";
import type { Character } from "@/lib/schemas/character";
import { POSE_PLACES, type PoseConflict, type PoseFix, type PoseReview, type PoseReviews } from "@/lib/schemas/pose-review";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";
import { trackAgentRun } from "@/lib/services/agent-runs";
import { resolveProjectCast } from "@/lib/services/character-service";
import { appendHistory, getProjectRecord, withExecutions } from "@/lib/services/project-service";
import { assertIdle } from "@/lib/services/scene-feedback-service";
import { readUnreadCards } from "@/lib/services/scene-state-reading";
import { logEvent } from "@/lib/telemetry";

/**
 * Physics: whether bodies could do what the cards and prompts say, and putting
 * it right.
 *
 * What StoryForge writes is checked as it is written, and corrected without
 * asking where only a pose has to change. Everything else waits on its scene:
 * nothing here stops a run. The same check can be run by hand on any scene at
 * any time, and any correction can be seen and undone.
 */

const OFF = "Physics is not checked for this project. Turn on Physics checks in its settings, and use a realistic style.";
const NO_MODEL = "A physics check needs a planning model, and none is configured.";
const MOVED = "This text has changed since, so nothing was done. Run the physics check again.";

/** Each holds the text it replaced, so the oldest go once there are this many. */
const KEPT_FIXES = 100;

const CARD_FIELDS = ["storyBeat", "visualDescription", "actionDescription"] as const;
const PROMPT_FIELDS = ["startFramePrompt", "endFramePrompt", "endFrameEditPrompt", "videoPromptSegment"] as const;
type CardField = (typeof CARD_FIELDS)[number];
type PromptField = (typeof PROMPT_FIELDS)[number];
type Changes = PoseFix["changes"];
type Board = Pick<ProjectRecord, "project" | "storyboard" | "conceptContract" | "sceneStates">;

const isCardField = (field: string): field is CardField => (CARD_FIELDS as readonly string[]).includes(field);
const isPromptField = (field: string): field is PromptField => (PROMPT_FIELDS as readonly string[]).includes(field);
const textOf = (scene: Scene, field: string): string | undefined =>
  isCardField(field) ? scene[field] : isPromptField(field) ? scene.prompts[field] ?? "" : undefined;

export const correctsByItself = (project: ProjectRecord["project"]): boolean =>
  physicalChecksOn(project) && (project.physicalFixes ?? "auto") === "auto";

function warningsOf(board: Board, scenes: readonly Scene[], scene: Scene, cast: readonly Character[]): string[] {
  return storedPromptWarnings(scene, storedSceneImageContext(
    board.project, scene, cast, board.storyboard!.visualBible, scenes, board.conceptContract, undefined, board.sceneStates,
  ));
}

/**
 * The scenes with those texts put in, the next scene's opening following a
 * changed ending as it does after a hand edit. Null when one of the texts is not
 * what the change was made from.
 */
function scenesWith(board: Board, cast: readonly Character[], changes: Changes): Scene[] | null {
  const before = board.storyboard!.scenes;
  if (changes.some((change) => {
    const scene = before.find((candidate) => candidate.id === change.sceneId);
    return !scene || textOf(scene, change.field) !== change.before;
  })) return null;
  const patched = before.map((scene) => {
    const mine = changes.filter((change) => change.sceneId === scene.id);
    if (!mine.length) return scene;
    const card = Object.fromEntries(mine.filter((c) => isCardField(c.field)).map((c) => [c.field, c.after]));
    const prompts = Object.fromEntries(mine.filter((c) => isPromptField(c.field)).map((c) => [c.field, c.after]));
    const next: Scene = { ...scene, ...card, prompts: { ...scene.prompts, ...prompts } };
    return Object.keys(card).length ? { ...next, charactersPresent: charactersInScene(next, cast).map((c) => c.name) } : next;
  });
  const { scenes, carried } = carryEndFramesForward(board.project, before, patched);
  const touched = new Set([...changes.map((change) => change.sceneId), ...carried]);
  return scenes.map((scene) => touched.has(scene.id)
    ? { ...scene, prompts: { ...scene.prompts, promptWarnings: warningsOf(board, scenes, scene, cast) } }
    : scene);
}

/** Whether a changed board warns of something in a prompt that it did not before. */
function bringsWarnings(board: Board, cast: readonly Character[], after: readonly Scene[]): boolean {
  const before = board.storyboard!.scenes;
  return after.some((scene, i) => {
    if (scene === before[i]) return false;
    const known = new Set(warningsOf(board, before, before[i]!, cast));
    return (scene.prompts.promptWarnings ?? []).some((warning) => !known.has(warning));
  });
}

const withBoard = <B extends Board>(board: B, scenes: Scene[]): B => ({ ...board, storyboard: { ...board.storyboard!, scenes } });

/** What the writer chose to keep stays kept when the same text is read again. */
function carryKept(now: PoseReview | undefined, was: PoseReview | undefined): PoseReview | undefined {
  if (!now || !was || now.key !== was.key) return now;
  const kept = new Set(was.conflicts.filter((conflict) => conflict.kept).map((conflict) => conflict.where));
  return kept.size ? { ...now, conflicts: now.conflicts.map((conflict) => kept.has(conflict.where) ? { ...conflict, kept: true } : conflict) } : now;
}

/**
 * Keep what a run found and corrected. The model takes long enough for somebody
 * to edit a card meanwhile, and their text wins: a correction made from words
 * that are no longer there is dropped.
 */
async function save(
  projectId: string,
  result: { reviews: PoseReviews; fixes: readonly PoseFix[]; executions: ArtifactExecution[]; action: string; detail: string },
): Promise<{ record: ProjectRecord; fixes: PoseFix[] }> {
  let record = await getProjectRecord(projectId);
  const cast = await resolveProjectCast(record.project);
  const fixes: PoseFix[] = [];
  for (const fix of result.fixes) {
    const scenes = scenesWith(record, cast, fix.changes);
    if (!scenes) continue;
    record = withBoard(record, scenes);
    fixes.push(fix);
  }
  const ids = new Set(record.storyboard!.scenes.map((scene) => scene.id));
  const poseReviews: PoseReviews = { ...record.poseReviews };
  for (const [id, review] of Object.entries(result.reviews)) {
    if (!ids.has(id)) continue;
    const was = record.poseReviews?.[id];
    poseReviews[id] = { card: carryKept(review.card, was?.card) ?? was?.card, prompts: carryKept(review.prompts, was?.prompts) ?? was?.prompts };
  }
  record = {
    ...record,
    poseReviews,
    ...(fixes.length ? { poseFixes: [...(record.poseFixes ?? []), ...fixes].slice(-KEPT_FIXES) } : {}),
    executions: withExecutions(record.executions, result.executions),
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(record, result.action, result.detail),
  };
  await repository.update(projectId, record);
  return { record, fixes };
}

const poses = (n: number) => `${n} ${n === 1 ? "pose" : "poses"}`;

/**
 * Check the prompts just written, and any card nobody has checked, and correct
 * what is plain. Called once they are saved, so whatever goes wrong here costs
 * the check and never the writing.
 */
export async function checkWhatWasWritten(
  written: ProjectRecord,
  options: {
    sceneIds?: readonly string[];
    /** The frames written, where only one was. The other may be somebody's own text. */
    frames?: readonly ("start" | "end")[];
    onProgress?: ProgressReporter;
  } = {},
): Promise<ProjectRecord> {
  const provider = getPlanningProvider();
  const { id } = written.project;
  if (!provider || !written.storyboard || !physicalChecksOn(written.project)) return written;
  const only = options.sceneIds && new Set(options.sceneIds);
  const due = posesToReview(written.project, written.storyboard.scenes, written.poseReviews);
  if (!due.cards.length && !due.prompts.length) return written;
  try {
    const cast = await resolveProjectCast(written.project);
    const executions: ArtifactExecution[] = [];
    const run = { only, frames: options.frames, onProgress: options.onProgress, onExecution: (e: ArtifactExecution) => void executions.push(e) };
    const result = correctsByItself(written.project)
      ? await settlePrompts(written.project, written.storyboard.scenes, written.poseReviews, provider, {
        ...run, put: putter(written, cast), limitMs: correctionLimitMs(only?.size ?? written.storyboard.scenes.length),
      })
      : { ...await ensurePoseReviews(written.project, written.storyboard.scenes, written.poseReviews, provider, run), fixes: [] as PoseFix[] };
    if (!result?.reviews) return written;
    const { record, fixes } = await save(id, {
      reviews: result.reviews, fixes: result.fixes, executions,
      action: "physics.checked", detail: result.fixes.length ? `${poses(result.fixes.length)} corrected in the prompts` : "Prompts",
    });
    logEvent("physics.checked", { projectId: id, fixed: fixes.length, trigger: "written" });
    return record;
  } catch (error) {
    logEvent("physics.check_failed", { projectId: id, error: error instanceof Error ? error.message : String(error) });
    return getProjectRecord(id);
  }
}

/**
 * Check what nobody has checked in these scenes and change nothing. For a scene
 * check somebody starts, whose result would otherwise say nothing about poses.
 */
export async function checkUnchecked(
  projectId: string,
  options: { sceneIds: readonly string[]; onProgress?: ProgressReporter; shouldStop?: () => boolean },
): Promise<void> {
  const record = await getProjectRecord(projectId);
  const provider = getPlanningProvider();
  if (!provider || !record.storyboard || !physicalChecksOn(record.project)) return;
  const executions: ArtifactExecution[] = [];
  const read = await ensurePoseReviews(record.project, record.storyboard.scenes, record.poseReviews, provider, {
    only: new Set(options.sceneIds), onProgress: options.onProgress, shouldStop: options.shouldStop,
    onExecution: (execution) => void executions.push(execution),
  });
  if (read?.fresh) await save(projectId, { reviews: read.reviews, fixes: [], executions, action: "physics.checked", detail: "Before a scene check" });
}

/** Puts corrected prompts into a board being worked on, or refuses ones that bring a new warning. */
const putter = (board: Board, cast: readonly Character[]) =>
  (scenes: readonly Scene[], sceneId: string, prompts: Partial<Record<PromptField, string>>): Scene[] | null => {
    const now = withBoard(board, [...scenes]);
    const scene = scenes.find((candidate) => candidate.id === sceneId)!;
    const next = scenesWith(now, cast, Object.entries(prompts).map(([field, after]) => ({
      sceneId, field, before: textOf(scene, field) ?? "", after: after!,
    })));
    return next && !bringsWarnings(now, cast, next) ? next : null;
  };

// ---------------------------------------------------------------------------
// By hand

async function ready(projectId: string, action: string): Promise<{ record: ProjectRecord; provider: PlanningProvider }> {
  const record = await getProjectRecord(projectId);
  if (!record.storyboard?.scenes.length) throw new ValidationError("Generate a storyboard before checking its physics.");
  if (!physicalChecksOn(record.project)) throw new ValidationError(OFF);
  await assertIdle(projectId, action);
  const provider = getPlanningProvider();
  if (!provider) throw new ValidationError(NO_MODEL);
  return { record, provider };
}

export type PhysicsChecked = {
  record: ProjectRecord;
  /** Scenes checked, poses corrected, and poses still for the writer to settle. */
  checked: number;
  fixed: number;
  open: number;
  /** Numbers of the scenes the model gave nothing usable for. */
  missed: number[];
};

export const physicsCheckSchema = z.object({
  /** Absent means every scene. */
  sceneIds: z.array(z.string()).min(1).optional(),
  /** Correct what is plain as well. Only what is already known is worked on; nothing is read twice. */
  fix: z.boolean().default(false),
});

/** Check these scenes' cards and prompts now, whatever was found before, or correct what is plain in them. */
export async function runPhysicsCheck(projectId: string, raw: unknown): Promise<PhysicsChecked> {
  const { sceneIds, fix } = physicsCheckSchema.parse(raw);
  const { record: first, provider } = await ready(projectId, "checking the physics");
  const chosen = new Set(sceneIds ?? first.storyboard!.scenes.map((scene) => scene.id));
  const unknown = [...chosen].filter((id) => !first.storyboard!.scenes.some((scene) => scene.id === id));
  if (unknown.length) throw new NotFoundError(`Scene not found: ${unknown.join(", ")}`);
  return trackAgentRun(projectId, "storyboard", "Physics Check", async () => {
    // Who is held and who has what is part of the same question, and is read from the same cards.
    if (!fix) await readUnreadCards(projectId);
    let record = await getProjectRecord(projectId);
    const executions: ArtifactExecution[] = [];
    const run = { only: chosen, onExecution: (e: ArtifactExecution) => void executions.push(e) };
    let fixed = 0;
    if (fix) {
      const { record: withCards, fixes } = await correctCards(record, chosen, provider);
      record = withCards;
      const cast = await resolveProjectCast(record.project);
      const settled = await settlePrompts(record.project, record.storyboard!.scenes, record.poseReviews, provider, { ...run, put: putter(record, cast) });
      const saved = settled && await save(projectId, {
        reviews: settled.reviews, fixes: settled.fixes, executions,
        action: "physics.corrected", detail: poses(fixes + settled.fixes.length),
      });
      fixed = fixes + (saved?.fixes.length ?? 0);
      record = saved?.record ?? record;
    } else {
      const others = Object.fromEntries(Object.entries(record.poseReviews ?? {}).filter(([id]) => !chosen.has(id)));
      const read = await ensurePoseReviews(record.project, record.storyboard!.scenes, others, provider, run);
      if (read) {
        ({ record } = await save(projectId, {
          reviews: read.reviews, fixes: [], executions,
          action: "physics.checked", detail: `${chosen.size} ${chosen.size === 1 ? "scene" : "scenes"}`,
        }));
      }
    }
    const { project } = record;
    const scenes = record.storyboard!.scenes;
    const due = posesToReview(project, scenes, record.poseReviews);
    const missed = scenes.flatMap((scene, i) => chosen.has(scene.id) && (due.cards.includes(i) || due.prompts.includes(i)) ? [scene.sceneNumber] : []);
    if (missed.length === chosen.size) throw new ValidationError("The planning model returned nothing usable, so nothing was changed. Try again.");
    const open = scenes.filter((scene) => chosen.has(scene.id))
      .reduce((n, scene) => n + poseConflicts(project, scenes, record.poseReviews, scene.id).filter(needsSettling).length, 0);
    logEvent("physics.checked", { projectId, scenes: chosen.size, fixed, open, missed: missed.length, trigger: "hand" });
    return { record, checked: chosen.size - missed.length, fixed, open, missed };
  });
}

/** Correct the cards that can be put right without asking, and bring their prompts along. */
async function correctCards(record: ProjectRecord, chosen: ReadonlySet<string>, provider: PlanningProvider): Promise<{ record: ProjectRecord; fixes: number }> {
  const caller = poseCaller(provider);
  let current = record;
  let fixes = 0;
  for (const { id } of record.storyboard!.scenes) {
    if (!chosen.has(id)) continue;
    const { project, storyboard, poseReviews } = current;
    const index = storyboard!.scenes.findIndex((scene) => scene.id === id);
    const conflict = currentPoseReview(project, storyboard!.scenes, poseReviews, id).card?.conflicts.find((c) => mayBePlain(c) && !c.kept);
    if (index < 0 || !conflict) continue;
    const option = (await cardPoseOptions(caller, project, storyboard!.scenes, index, conflict.why, { onlyObvious: true })).find((o) => o.obvious);
    if (!option) {
      current = { ...current, poseReviews: markTried(current.poseReviews ?? {}, id, conflict) };
      continue;
    }
    const done = await applyCard(caller, current, id, "auto", conflict, option.label, recordedCardChanges(storyboard!.scenes, option.changes));
    // A card whose prompts could not follow would leave the two telling different stories.
    if (done && !done.promptsLeft) { current = done.record; fixes += 1; }
  }
  return { record: current, fixes };
}

/**
 * Put a card correction in and bring the scene's prompts into line with it.
 * `promptsLeft` says they could not be, and still describe the old card.
 */
async function applyCard(
  caller: PoseCaller,
  record: ProjectRecord,
  sceneId: string,
  by: PoseFix["by"],
  conflict: Pick<PoseConflict, "where" | "why">,
  label: string,
  cards: Changes,
): Promise<{ record: ProjectRecord; promptsLeft: boolean } | null> {
  const cast = await resolveProjectCast(record.project);
  const scenes = record.storyboard!.scenes;
  const prompts: Changes = [];
  let promptsLeft = false;
  for (const { sceneId: id, before, after } of cards.filter((change) => change.field === "actionDescription")) {
    const index = scenes.findIndex((scene) => scene.id === id);
    const scene = scenes[index];
    if (!scene) return null;
    // An opening carried over from the scene before follows that scene's ending.
    const carried = scene.prompts.startFramePrompt === scenes[index - 1]?.prompts.endFramePrompt;
    const follow = await promptsFollowing(caller, before, after, {
      ...(carried ? {} : { startFramePrompt: scene.prompts.startFramePrompt }),
      endFramePrompt: scene.prompts.endFramePrompt,
      ...promptsBeside(scene.prompts, "end"),
    });
    if (!follow) { promptsLeft = true; continue; }
    prompts.push(...Object.entries(follow).map(([field, text]) => ({ sceneId: id, field, before: textOf(scene, field) ?? "", after: text! })));
  }
  const cardOnly = scenesWith(record, cast, cards);
  if (!cardOnly) return null;
  let after = scenesWith(record, cast, [...cards, ...prompts]) ?? cardOnly;
  // Against the new card: what the old prompts would be warned of there is not the correction's doing.
  if (after === cardOnly || (prompts.length && bringsWarnings(withBoard(record, cardOnly), cast, after))) {
    promptsLeft ||= prompts.length > 0;
    after = cardOnly;
  }
  if (by === "auto" && promptsLeft) return { record, promptsLeft };
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const saved = await save(record.project.id, {
    reviews: reviewsAfterCardFix(record.project, scenes, after, record.poseReviews ?? {}, index),
    fixes: [poseFixMade(by, sceneId, conflict, label, [...cards, ...recordedPromptChanges(scenes, after)])],
    executions: [], action: "physics.corrected", detail: `Scene ${scenes[index]!.sceneNumber}: ${label}`,
  });
  return saved.fixes.length ? { record: saved.record, promptsLeft } : null;
}

const place = z.enum(POSE_PLACES);
const changes = z.array(z.object({
  sceneId: z.string(), field: z.enum([...CARD_FIELDS, ...PROMPT_FIELDS]), before: z.string().max(8000), after: z.string().min(1).max(8000),
})).min(1).max(40);
export const poseActionSchema = z.discriminatedUnion("action", [
  /** Ways to settle a problem, or to do what `wish` says. Nothing is changed. */
  z.object({ action: z.literal("suggest"), where: place, problem: z.string().max(4000).default(""), wish: z.string().trim().max(600).optional() }),
  z.object({ action: z.literal("apply"), where: place, problem: z.string().max(4000).default(""), label: z.string().trim().max(300), changes }),
  z.object({ action: z.literal("keep"), where: place, problem: z.string().max(4000), kept: z.boolean() }),
  z.object({ action: z.literal("undo"), fixId: z.string() }),
]);

export type PoseSuggestion = { label: string; why?: string; changes: Changes };
export type PoseActed = { record?: ProjectRecord; options?: PoseSuggestion[]; promptsLeft?: boolean };

/** One thing done by hand to one scene's poses. */
export async function actOnPose(projectId: string, sceneId: string, raw: unknown): Promise<PoseActed> {
  const request = poseActionSchema.parse(raw);
  if (request.action === "keep") return { record: await keepPose(projectId, sceneId, request) };
  if (request.action === "undo") return { record: await undoPoseFix(projectId, request.fixId) };
  const { record, provider } = await ready(projectId, "correcting a pose");
  const scenes = record.storyboard!.scenes;
  const index = scenes.findIndex((scene) => scene.id === sceneId);
  const scene = scenes[index];
  if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);
  if (request.action === "suggest") {
    if (!request.problem && !request.wish) throw new ValidationError("Say what to change.");
    return trackAgentRun(projectId, "storyboard", "Physics Check", async () => ({ options: await suggest(poseCaller(provider), record, index, request) }));
  }
  return trackAgentRun(projectId, "storyboard", "Physics Check", async () => {
    const caller = poseCaller(provider);
    const conflict = { where: request.where, why: request.problem };
    if (request.where === "card") {
      const done = await applyCard(caller, record, sceneId, "user", conflict, request.label, request.changes);
      if (!done) throw new ValidationError(MOVED);
      // Looked at and not corrected: the prompts may be the writer's own words.
      await checkUnchecked(projectId, { sceneIds: request.changes.map((change) => change.sceneId) });
      return { record: await getProjectRecord(projectId), promptsLeft: done.promptsLeft };
    }
    return applyPrompt(caller, record, scene, { ...request, where: request.where });
  });
}

async function suggest(
  caller: PoseCaller,
  record: ProjectRecord,
  index: number,
  { where, problem, wish }: { where: PoseConflict["where"]; problem: string; wish?: string },
): Promise<PoseSuggestion[]> {
  const scenes = record.storyboard!.scenes;
  if (where === "card") {
    return (await cardPoseOptions(caller, record.project, scenes, index, problem, { wish }))
      .map(({ label, why, changes: made }) => ({ label, why, changes: recordedCardChanges(scenes, made) }));
  }
  const scene = scenes[index]!;
  const field = where === "start" ? "startFramePrompt" : "endFramePrompt";
  return (await promptPoseOptions(caller, scene.prompts[field], problem, { frame: where, card: scene.actionDescription }, scene.frameVisibility?.[where] ?? [], { wish }))
    .map(({ label, after }) => ({ label, changes: [{ sceneId: scene.id, field, before: scene.prompts[field], after }] }));
}

async function applyPrompt(
  caller: PoseCaller,
  record: ProjectRecord,
  scene: Scene,
  request: { where: "start" | "end"; problem: string; label: string; changes: Changes },
): Promise<PoseActed> {
  const cast = await resolveProjectCast(record.project);
  const scenes = record.storyboard!.scenes;
  const field = request.where === "start" ? "startFramePrompt" : "endFramePrompt";
  const [change] = request.changes;
  if (request.changes.length !== 1 || change!.sceneId !== scene.id || change!.field !== field) throw new ValidationError("That is not a change to this prompt.");
  const beside = await promptsFollowing(caller, change!.before, change!.after, promptsBeside(scene.prompts, request.where));
  const with_ = (extra: Changes) => scenesWith(record, cast, [change!, ...extra]);
  const extra = Object.entries(beside ?? {}).map(([name, text]) => ({ sceneId: scene.id, field: name, before: textOf(scene, name) ?? "", after: text! }));
  let after = with_(extra);
  if (!after) throw new ValidationError(MOVED);
  let promptsLeft = !beside;
  if (extra.length && bringsWarnings(record, cast, after) && !bringsWarnings(record, cast, with_([])!)) {
    promptsLeft = true;
    after = with_([])!;
  }
  const known = currentPoseReview(record.project, scenes, record.poseReviews, scene.id).prompts?.conflicts
    .find((conflict) => conflict.where === request.where && conflict.why === request.problem);
  const saved = await save(record.project.id, {
    reviews: reviewsAfterPromptFix(record.project, scenes, after, record.poseReviews ?? {}, known),
    fixes: [poseFixMade("user", scene.id, { where: request.where, why: request.problem }, request.label, recordedPromptChanges(scenes, after))],
    executions: [], action: "physics.corrected", detail: `Scene ${scene.sceneNumber}: ${request.label}`,
  });
  if (!saved.fixes.length) throw new ValidationError(MOVED);
  return { record: saved.record, promptsLeft };
}

/** Leave a pose as it is, on purpose, or take that back. */
async function keepPose(projectId: string, sceneId: string, { where, problem, kept }: { where: PoseConflict["where"]; problem: string; kept: boolean }): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  const scenes = record.storyboard?.scenes ?? [];
  const scene = scenes.find((candidate) => candidate.id === sceneId);
  const part = where === "card" ? "card" : "prompts";
  const review = currentPoseReview(record.project, scenes, record.poseReviews, sceneId)[part];
  if (!scene || !review?.conflicts.some((conflict) => conflict.where === where && conflict.why === problem)) throw new ValidationError(MOVED);
  const updated: ProjectRecord = {
    ...record,
    poseReviews: {
      ...record.poseReviews,
      [sceneId]: {
        ...record.poseReviews?.[sceneId],
        [part]: { ...review, conflicts: review.conflicts.map((c) => c.where === where && c.why === problem ? { ...c, kept } : c) },
      },
    },
    history: appendHistory(record, kept ? "physics.kept" : "physics.reopened", `Scene ${scene.sceneNumber}`),
  };
  await repository.update(projectId, updated);
  return updated;
}

/** Put back what a correction replaced. The pose it settled counts as one the writer means to keep. */
export async function undoPoseFix(projectId: string, fixId: string): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  const fix = record.poseFixes?.find((candidate) => candidate.id === fixId && !candidate.undone);
  if (!fix || !record.storyboard) throw new NotFoundError("That correction was not found, or is already undone.");
  await assertIdle(projectId, "undoing a correction");
  const cast = await resolveProjectCast(record.project);
  const scenes = scenesWith(record, cast, fix.changes.map((change) => ({ ...change, before: change.after, after: change.before })));
  if (!scenes) throw new ValidationError("This text has been edited since the correction, so it cannot be undone here. Change it by hand.");
  const index = scenes.findIndex((scene) => scene.id === fix.sceneId);
  const poseReviews: PoseReviews = { ...record.poseReviews };
  if (index >= 0 && fix.problem) {
    const kept: PoseConflict = { code: "pose_impossible", where: fix.where, statements: [], why: fix.problem, kept: true };
    poseReviews[fix.sceneId] = {
      ...poseReviews[fix.sceneId],
      ...(fix.where === "card"
        ? { card: { key: cardPoseKey(record.project, scenes, index), conflicts: [kept] } }
        : { prompts: { key: promptPoseKey(scenes[index]!) ?? "", conflicts: [kept] } }),
    };
  }
  const updated: ProjectRecord = {
    ...withBoard(record, scenes),
    poseReviews,
    poseFixes: record.poseFixes!.map((candidate) => candidate.id === fixId ? { ...candidate, undone: true } : candidate),
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(record, "physics.undone", fix.label),
  };
  await repository.update(projectId, updated);
  logEvent("project.updated", { id: projectId, change: "physics_undone", sceneId: fix.sceneId });
  return updated;
}