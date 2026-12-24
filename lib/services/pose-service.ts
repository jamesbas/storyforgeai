import { z } from "zod";
import { carryEndFramesForward } from "@/lib/agents/continuity";
import { getPlanningProvider, type PlanningProvider } from "@/lib/agents/llm/provider";
import {
  actionPoseKey, cardPoseKey, currentPoseReview, mayBePlain, needsSettling, partOf, PLACE_FIELDS, poseConflicts, promptPoseKey, sameConflict, uncheckedScenes, usableSuggestions,
} from "@/lib/agents/pose-review";
import { ensurePoseReviews, poseCaller, type PoseCaller } from "@/lib/agents/pose-review-agent";
import { actionPoseOptions, cardPoseOptions, mayMakeUnasked, promptPoseOptions, promptsFollowing } from "@/lib/agents/pose-fix-agent";
import {
  cardSuggestion, markTried, poseFixMade, promptContext, promptsBeside, recordedCardChanges, recordedPromptChanges, reviewsAfterCardFix, reviewsAfterPromptFix, settlePrompts, stepOn, type Problem, type Settled,
} from "@/lib/agents/pose-settle";
import { storedPromptWarnings, storedSceneImageContext } from "@/lib/agents/prompt-validation";
import { charactersInScene } from "@/lib/agents/scene-cast";
import { physicalChecksOn, sceneStateTimeline } from "@/lib/agents/scene-state";
import { sceneList as sceneRuns } from "@/lib/agents/storyboard-agent";
import type { AgentProgress, ProgressReporter } from "@/lib/agents/types";
import { repository } from "@/lib/db/store";
import { NotFoundError, ValidationError } from "@/lib/errors";
import type { Character } from "@/lib/schemas/character";
import {
  POSE_PARTS, POSE_PLACES, type PoseConflict, type PoseFix, type PosePlace, type PoseReview, type PoseReviews, type PoseSuggestion,
} from "@/lib/schemas/pose-review";
import { stateIssues } from "@/lib/agents/state-gate";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";
import { framesOutOfDate } from "@/lib/media/frame-staleness";
import { runInBackground, trackAgentRun } from "@/lib/services/agent-runs";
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

/** A scene whose card has not been read for who is held and who has what. */
const NOTHING_RECORDED = { start: { people: [], objects: [] }, end: { people: [], objects: [] }, changes: [] };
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
  physicalChecksOn(project) && project.physicalFixes !== "flag";
/** How much agreement a correction may need and still be made without asking, by the project's own choice. */
const unasked = (project: ProjectRecord["project"]): "none" | "small" => project.physicalFixes === "all" ? "small" : "none";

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

/**
 * What the writer chose to keep stays kept when the same text is read again.
 * Only that problem: another found beside it is new to them. One kept before
 * problems carried their words is known by its place alone.
 */
function carryKept(now: PoseReview | undefined, was: PoseReview | undefined, sameText: boolean): PoseReview | undefined {
  const kept = was?.conflicts.filter((conflict) => conflict.kept) ?? [];
  if (!now || !kept.length || !sameText) return now;
  const isKept = (conflict: PoseConflict) => kept.some((old) => old.where === conflict.where && (!old.statements.length || sameConflict(old, conflict)));
  return { ...now, conflicts: now.conflicts.map((conflict) => isKept(conflict) ? { ...conflict, kept: true } : conflict) };
}

/**
 * Keep what a run found and corrected. The model takes long enough for somebody
 * to edit a card meanwhile, and their text wins: a correction made from words
 * that are no longer there is dropped.
 */
async function save(
  projectId: string,
  /** Without an `action` nothing goes in the history: one step of a run that will say so itself. */
  result: { reviews: PoseReviews; fixes: readonly PoseFix[]; executions?: ArtifactExecution[]; action?: string; detail?: string },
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
  const { project, storyboard } = record;
  for (const [id, review] of Object.entries(result.reviews)) {
    if (!ids.has(id)) continue;
    const was = record.poseReviews?.[id];
    // Two keys can stand for one text: a card reviewed before 3.67 is keyed by less of it.
    const current = currentPoseReview(project, storyboard!.scenes, record.poseReviews, id);
    const read = currentPoseReview(project, storyboard!.scenes, result.reviews, id);
    poseReviews[id] = Object.fromEntries(POSE_PARTS.flatMap((part) => {
      const kept = carryKept(review[part], was?.[part], Boolean(current[part] && read[part])) ?? was?.[part];
      return kept ? [[part, kept]] : [];
    }));
  }
  record = {
    ...record,
    poseReviews,
    ...(fixes.length ? { poseFixes: [...(record.poseFixes ?? []), ...fixes].slice(-KEPT_FIXES) } : {}),
    ...(result.executions?.length ? { executions: withExecutions(record.executions, result.executions) } : {}),
    project: { ...record.project, updatedAt: new Date().toISOString() },
    ...(result.action ? { history: appendHistory(record, result.action, result.detail) } : {}),
  };
  await repository.update(projectId, record);
  return { record, fixes };
}

/** Saves each problem as it is settled, and says so, so a run that is stopped or lost keeps what it did. */
function savingAsItGoes(projectId: string, onProgress?: ProgressReporter) {
  let saved = 0;
  let fixed = 0;
  let last: AgentProgress | undefined;
  return {
    fixed: () => fixed,
    /** Something was saved without going through `onSettled`. */
    wrote: () => { saved += 1; if (last) onProgress?.({ ...last, saved }); },
    onProgress: (progress: AgentProgress) => { last = progress; onProgress?.({ ...progress, saved }); },
    onSettled: async ({ reviews, fix }: Settled) => {
      const done = await save(projectId, { reviews, fixes: fix ? [fix] : [] });
      fixed += done.fixes.length;
      saved += 1;
      if (last) onProgress?.({ ...last, saved });
    },
  };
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
    /** Only the clip was: how the scenes play is read again, and the pictures are left alone. */
    clipOnly?: boolean;
    onProgress?: ProgressReporter;
    shouldStop?: () => boolean;
  } = {},
): Promise<ProjectRecord> {
  const provider = getPlanningProvider();
  const { id } = written.project;
  if (!provider || !written.storyboard || !physicalChecksOn(written.project)) return written;
  const only = options.sceneIds && new Set(options.sceneIds);
  if (!uncheckedScenes(written.project, written.storyboard.scenes, written.poseReviews).size) return written;
  try {
    const cast = await resolveProjectCast(written.project);
    const executions: ArtifactExecution[] = [];
    const steps = savingAsItGoes(id, options.onProgress);
    const run = {
      only, frames: options.frames, onProgress: steps.onProgress, shouldStop: options.shouldStop,
      onExecution: (e: ArtifactExecution) => void executions.push(e),
    };
    const result = correctsByItself(written.project) && !options.clipOnly
      ? await settlePrompts(written.project, written.storyboard.scenes, written.poseReviews, provider, {
        ...run, put: putter(written, cast), upTo: unasked(written.project), onSettled: steps.onSettled,
      })
      : await ensurePoseReviews(written.project, written.storyboard.scenes, written.poseReviews, provider, {
        ...run, ...(options.clipOnly ? { parts: ["action"] as const } : {}),
      });
    if (!result) return written;
    const { record } = await save(id, {
      reviews: result.reviews, fixes: [], executions,
      action: "physics.checked", detail: steps.fixed() ? `${poses(steps.fixed())} corrected in the prompts` : "Prompts",
    });
    logEvent("physics.checked", { projectId: id, fixed: steps.fixed(), trigger: "written" });
    return steps.fixed() ? await checkAgain(written, { onProgress: options.onProgress, shouldStop: options.shouldStop }) : record;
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

/**
 * Read again what a correction reached into. A changed ending is the next
 * scene's opening, so a scene nobody corrected can be left with a part unread.
 * Only scenes that had nothing unread before: the rest were already waiting.
 */
async function checkAgain(before: ProjectRecord, options: { onProgress?: ProgressReporter; shouldStop?: () => boolean } = {}): Promise<ProjectRecord> {
  const { id } = before.project;
  const now = await getProjectRecord(id);
  const unreadIn = ({ project, storyboard, poseReviews }: ProjectRecord) => {
    const scenes = storyboard?.scenes ?? [];
    return new Set([...uncheckedScenes(project, scenes, poseReviews)].map((i) => scenes[i]!.id));
  };
  const waiting = unreadIn(before);
  const sceneIds = [...unreadIn(now)].filter((sceneId) => !waiting.has(sceneId));
  if (!sceneIds.length || options.shouldStop?.()) return now;
  await checkUnchecked(id, { sceneIds, ...options });
  return getProjectRecord(id);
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
  /** How many of those have a suggestion ready to use. */
  offered: number;
  /** Numbers of the scenes the model gave nothing usable for. */
  missed: number[];
  /** Numbers of the scenes whose card was changed and whose prompts could not follow. */
  behind: number[];
  /** Numbers of the scenes whose recorded holds and objects do not add up, which Scene Check lists. */
  states: number[];
  did: "check" | "fix" | "accept";
  stopped: boolean;
};

export const physicsCheckSchema = z.object({
  /** Absent means every scene. */
  sceneIds: z.array(z.string()).min(1).optional(),
  /** Correct what is plain as well. Only what is already known is worked on; nothing is read twice. */
  fix: z.boolean().default(false),
  /** Use the suggestions already found, the first one for each problem. */
  accept: z.boolean().default(false),
});

/** Check these scenes' cards and prompts now, whatever was found before, or correct what is plain in them. */
export async function runPhysicsCheck(projectId: string, raw: unknown): Promise<PhysicsChecked> {
  return (await physicsJob(projectId, raw)).job();
}

/** The same without waiting for it. What stands in its way is still said at once. */
export async function startPhysicsCheck(projectId: string, raw: unknown): Promise<void> {
  const { name, job } = await physicsJob(projectId, raw);
  runInBackground(projectId, name, job(), physicsSummary);
}

const sceneList = (numbers: readonly number[]) => `${numbers.length === 1 ? "scene" : "scenes"} ${sceneRuns(numbers)}`;

/** What a finished check has to say for itself, in a sentence or three. */
export function physicsSummary({ record, checked, fixed, open, offered, missed, behind, states, did, stopped }: PhysicsChecked): string {
  const stale = (record.storyboard?.scenes ?? []).filter((scene) => framesOutOfDate(record, scene).length).map((scene) => scene.sceneNumber);
  return [
    stopped ? "Stopped early." : "",
    did === "check" ? `Checked ${checked} ${checked === 1 ? "scene" : "scenes"}.` : `Fixed ${poses(fixed)}.`,
    open ? `${open} still ${open === 1 ? "needs" : "need"} you${offered ? `, ${offered} with a fix ready to use` : ""}.` : missed.length || stopped ? "" : "Nothing is left to settle.",
    states.length ? `Who is held or has what does not add up in ${sceneList(states)}: a Scene Check there says how.` : "",
    behind.length ? `The prompts of ${sceneList(behind)} could not follow the changed card, so rewrite them before rendering.` : "",
    missed.length ? `The model gave nothing usable for ${sceneList(missed)}; check again to retry.` : "",
    did !== "check" && stale.length ? `Keyframes are not redone for you: ${sceneList(stale)} ${stale.length === 1 ? "has" : "have"} prompts newer than the picture.` : "",
  ].filter(Boolean).join(" ");
}

async function physicsJob(projectId: string, raw: unknown): Promise<{ name: string; job: () => Promise<PhysicsChecked> }> {
  const { sceneIds, fix, accept } = physicsCheckSchema.parse(raw);
  const { record: first, provider } = await ready(projectId, "checking the physics");
  const chosen = new Set(sceneIds ?? first.storyboard!.scenes.map((scene) => scene.id));
  const unknown = [...chosen].filter((id) => !first.storyboard!.scenes.some((scene) => scene.id === id));
  if (unknown.length) throw new NotFoundError(`Scene not found: ${unknown.join(", ")}`);
  const did = accept ? "accept" as const : fix ? "fix" as const : "check" as const;
  const name = { accept: "Using the suggested fixes", fix: "Fixing physics", check: "Physics check" }[did];
  const job = () => trackAgentRun(projectId, "storyboard", name, async ({ onProgress, shouldStop }) => {
    // Who is held and who has what is part of the same question, and is read from the same cards.
    if (did === "check") await readUnreadCards(projectId, { onProgress, shouldStop });
    let record = await getProjectRecord(projectId);
    const executions: ArtifactExecution[] = [];
    const steps = savingAsItGoes(projectId, onProgress);
    const run = { only: chosen, onProgress: steps.onProgress, shouldStop, onExecution: (e: ArtifactExecution) => void executions.push(e) };
    let fixed = 0;
    let behind: number[] = [];
    let answered = true;
    if (did === "accept") {
      const used = await acceptSuggestions(projectId, chosen, provider, onProgress, shouldStop);
      ({ fixes: fixed, behind } = used);
      // Looked at and not corrected, as after a single one: these prompts were just changed to follow their card.
      if (used.changed.length && !shouldStop()) await checkUnchecked(projectId, { sceneIds: used.changed, onProgress, shouldStop });
      record = await getProjectRecord(projectId);
    } else if (did === "fix") {
      const cards = await correctCards(record, chosen, provider, { ...run, onSaved: steps.wrote });
      record = cards.record;
      const cast = await resolveProjectCast(record.project);
      const settled = await settlePrompts(record.project, record.storyboard!.scenes, record.poseReviews, provider, {
        ...run, put: putter(record, cast), upTo: unasked(record.project), onSettled: steps.onSettled,
      });
      fixed = cards.fixes + steps.fixed();
      if (settled) ({ record } = await save(projectId, { reviews: settled.reviews, fixes: [], executions, action: "physics.corrected", detail: poses(fixed) }));
    } else {
      // A scene with something unread has that read; one with nothing unread is read afresh.
      const all = record.storyboard!.scenes;
      const unread = new Set([...uncheckedScenes(record.project, all, record.poseReviews)].map((i) => all[i]!.id));
      const others = Object.fromEntries(Object.entries(record.poseReviews ?? {}).filter(([id]) => !chosen.has(id) || unread.has(id)));
      const read = await ensurePoseReviews(record.project, record.storyboard!.scenes, others, provider, run);
      answered = read?.fresh ?? true;
      if (read) {
        ({ record } = await save(projectId, {
          reviews: read.reviews, fixes: [], executions,
          action: "physics.checked", detail: `${chosen.size} ${chosen.size === 1 ? "scene" : "scenes"}`,
        }));
      }
    }
    if (did !== "check") record = await checkAgain(first, { onProgress, shouldStop });
    const { project } = record;
    const scenes = record.storyboard!.scenes;
    const due = uncheckedScenes(project, scenes, record.poseReviews);
    const stopped = shouldStop();
    const missed = stopped ? [] : scenes.flatMap((scene, i) => chosen.has(scene.id) && due.has(i) ? [scene.sceneNumber] : []);
    if (!answered && missed.length) throw new ValidationError("The planning model returned nothing usable, so nothing was changed. Try again.");
    const left = scenes.filter((scene) => chosen.has(scene.id))
      .flatMap((scene) => poseConflicts(project, scenes, record.poseReviews, scene.id).filter(needsSettling));
    const offered = left.filter((conflict) => usableSuggestions(scenes, conflict).length).length;
    const timeline = sceneStateTimeline(project, scenes, record.sceneStates);
    const states = scenes.filter((scene) => chosen.has(scene.id) && stateIssues(timeline.get(scene.id) ?? NOTHING_RECORDED).length).map((scene) => scene.sceneNumber);
    logEvent("physics.checked", { projectId, scenes: chosen.size, fixed, open: left.length, offered, missed: missed.length, trigger: "hand" });
    return { record, checked: chosen.size - missed.length, fixed, open: left.length, offered, missed, behind, states, did, stopped };
  }, { canStop: true });
  return { name, job };
}

type Following = { onProgress?: ProgressReporter; shouldStop?: () => boolean; onSaved: () => void };

/** Correct the cards that can be put right without asking, and bring their prompts along. */
async function correctCards(
  record: ProjectRecord, chosen: ReadonlySet<string>, provider: PlanningProvider, { onProgress, shouldStop, onSaved }: Following,
): Promise<{ record: ProjectRecord; fixes: number }> {
  const caller = poseCaller(provider);
  const upTo = unasked(record.project);
  let current = record;
  let fixes = 0;
  const problems = (id: string) => currentPoseReview(current.project, current.storyboard!.scenes, current.poseReviews, id).card?.conflicts ?? [];
  const next = (id: string, seen?: ReadonlySet<string>) => problems(id).find((c) => mayBePlain(c) && !c.kept && !seen?.has(c.why));
  const due = record.storyboard!.scenes.filter(({ id }) => chosen.has(id) && next(id));
  for (const [done, { id }] of due.entries()) {
    const seen = new Set<string>();
    // One before it may have settled this one as well, and it may have more than one of its own.
    for (let conflict = next(id, seen); conflict; conflict = next(id, seen)) {
      if (shouldStop?.()) return { record: current, fixes };
      seen.add(conflict.why);
      const { project, storyboard } = current;
      const scenes = storyboard!.scenes;
      const index = scenes.findIndex((scene) => scene.id === id);
      const onStep = (detail: string) => onProgress?.({
        phase: "Fixing scene cards", done, total: due.length, sceneNumber: scenes[index]!.sceneNumber, detail: stepOn("card", detail),
      });
      const known = problems(id).filter((c) => c !== conflict);
      const found = await cardPoseOptions(caller, project, scenes, index, conflict.why, { upTo, known, onStep });
      const option = found.find((candidate) => mayMakeUnasked(candidate, upTo));
      if (option) onStep(`Bringing the scene's prompts into line: ${option.label}`);
      const applied = option && await applyCard(caller, current, id, "auto", conflict, option.label, recordedCardChanges(scenes, option.changes));
      // A card whose prompts could not follow would leave the two telling different stories.
      if (applied && !applied.promptsLeft) { current = applied.record; fixes += 1; onSaved(); continue; }
      const reviews = markTried(current.poseReviews ?? {}, id, conflict, found.map((candidate) => cardSuggestion(scenes, candidate)));
      ({ record: current } = await save(project.id, { reviews, fixes: [] }));
      onSaved();
    }
  }
  return { record: current, fixes };
}

/**
 * Use the first suggestion for each problem that has one: the writer has looked
 * at them, or has decided not to. One that no longer fits the text is passed over.
 */
async function acceptSuggestions(
  projectId: string, chosen: ReadonlySet<string>, provider: PlanningProvider, onProgress: ProgressReporter, shouldStop: () => boolean,
): Promise<{ fixes: number; changed: string[]; behind: number[] }> {
  const caller = poseCaller(provider);
  let record = await getProjectRecord(projectId);
  const seen = new Set<string>();
  const waiting = () => {
    const scenes = record.storyboard!.scenes;
    return scenes.filter((scene) => chosen.has(scene.id)).flatMap((scene) =>
      poseConflicts(record.project, scenes, record.poseReviews, scene.id).filter(needsSettling).flatMap((conflict) => {
        const key = `${scene.id}:${conflict.where}:${conflict.why}`;
        const [option] = usableSuggestions(scenes, conflict);
        return option && !seen.has(key) ? [{ key, scene, conflict, option }] : [];
      }));
  };
  const total = waiting().length;
  let fixes = 0;
  const changed = new Set<string>();
  const behind = new Set<number>();
  for (let [found] = waiting(); found && !shouldStop(); [found] = waiting()) {
    const { key, scene, conflict, option } = found;
    const { where, why } = conflict;
    onProgress({
      phase: "Changing cards and prompts", done: Math.min(seen.size, total), total, sceneNumber: scene.sceneNumber, detail: stepOn(where, option.label), saved: fixes,
    });
    seen.add(key);
    try {
      const done = where === "card"
        ? await applyCard(caller, record, scene.id, "user", conflict, option.label, option.changes)
        : await applyPrompt(caller, record, scene, { where, problem: why, label: option.label, changes: option.changes });
      if (done?.record) {
        fixes += 1;
        for (const { sceneId } of option.changes) changed.add(sceneId);
        if (done.promptsLeft) behind.add(scene.sceneNumber);
      }
    } catch (error) {
      if (!(error instanceof ValidationError)) throw error;
    }
    record = await getProjectRecord(projectId);
  }
  return { fixes, changed: [...changed], behind: [...behind].sort((a, b) => a - b) };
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
  conflict: Problem,
  label: string,
  cards: Changes,
): Promise<{ record: ProjectRecord; promptsLeft: boolean } | null> {
  const cast = await resolveProjectCast(record.project);
  const scenes = record.storyboard!.scenes;
  const prompts: Changes = [];
  let promptsLeft = false;
  for (const id of new Set(cards.map((change) => change.sceneId))) {
    // Every field that changed: a wall taken out of what we see is a change the prompts have to follow too.
    const mine = cards.filter((change) => change.sceneId === id);
    const [before, after] = (["before", "after"] as const).map((side) => mine.map((change) => change[side]).join("\n")) as [string, string];
    const index = scenes.findIndex((scene) => scene.id === id);
    const scene = scenes[index];
    if (!scene) return null;
    // An opening carried over from the scene before follows that scene's ending.
    const carried = scene.prompts.startFramePrompt === scenes[index - 1]?.prompts.endFramePrompt;
    const own = poseConflicts(record.project, scenes, record.poseReviews, id).filter(mayBePlain)
      .flatMap((c) => (c.where === "card" ? [] : [PLACE_FIELDS[c.where]]));
    const follow = await promptsFollowing(caller, before, after, {
      ...(carried ? {} : { startFramePrompt: scene.prompts.startFramePrompt }),
      endFramePrompt: scene.prompts.endFramePrompt,
      ...promptsBeside(scene.prompts, "end"),
    }, own);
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
    reviews: reviewsAfterCardFix(record.project, scenes, after, record.poseReviews ?? {}, index, conflict),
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
    const conflict = onRecord(record, sceneId, request.where, request.problem) ?? { where: request.where, why: request.problem };
    if (request.where === "card") {
      const done = await applyCard(caller, record, sceneId, "user", conflict, request.label, request.changes);
      if (!done) throw new ValidationError(MOVED);
      // Looked at and not corrected: the prompts may be the writer's own words.
      await checkUnchecked(projectId, { sceneIds: request.changes.map((change) => change.sceneId) });
      return { record: await checkAgain(record), promptsLeft: done.promptsLeft };
    }
    const done = await applyPrompt(caller, record, scene, { ...request, where: request.where });
    await checkUnchecked(projectId, { sceneIds: [sceneId] });
    return { ...done, record: await checkAgain(record) };
  });
}

/** That problem as it was found, wherever it is kept. */
function onRecord({ project, storyboard, poseReviews }: ProjectRecord, sceneId: string, where: PosePlace, why: string): PoseConflict | undefined {
  const review = currentPoseReview(project, storyboard?.scenes ?? [], poseReviews, sceneId);
  return POSE_PARTS.flatMap((part) => review[part]?.conflicts ?? []).find((conflict) => conflict.where === where && conflict.why === why);
}

async function suggest(
  caller: PoseCaller,
  record: ProjectRecord,
  index: number,
  { where, problem, wish }: { where: PoseConflict["where"]; problem: string; wish?: string },
): Promise<PoseSuggestion[]> {
  const scenes = record.storyboard!.scenes;
  const scene = scenes[index]!;
  const conflict = onRecord(record, scene.id, where, problem);
  const known = poseConflicts(record.project, scenes, record.poseReviews, scene.id).filter((c) => c !== conflict);
  if (where === "card") {
    return (await cardPoseOptions(caller, record.project, scenes, index, problem, { wish, known: known.filter((c) => c.where === "card") }))
      .map((option) => cardSuggestion(scenes, option));
  }
  const field = PLACE_FIELDS[where];
  if (where === "edit" || where === "clip" || (conflict && partOf(conflict) === "action")) {
    if (!scene.prompts[field]?.trim()) throw new ValidationError(`This scene has no ${where === "edit" ? "end-frame edit" : "clip"} prompt to change.`);
    return (await actionPoseOptions(caller, record.project, scene, where, problem, { wish, known: known.filter((c) => partOf(c) === "action") }))
      .map(({ label, after }) => ({ label, changes: [{ sceneId: scene.id, field, before: scene.prompts[field] ?? "", after }] }));
  }
  const before = scene.prompts[field] ?? "";
  return (await promptPoseOptions(caller, before, problem, promptContext(scene, where), scene.frameVisibility?.[where] ?? [], { wish }))
    .map(({ label, story, after }) => ({ label, ...(story ? { story } : {}), changes: [{ sceneId: scene.id, field, before, after }] }));
}

async function applyPrompt(
  caller: PoseCaller,
  record: ProjectRecord,
  scene: Scene,
  request: { where: Exclude<PosePlace, "card">; problem: string; label: string; changes: Changes },
): Promise<PoseActed> {
  const cast = await resolveProjectCast(record.project);
  const scenes = record.storyboard!.scenes;
  const { where } = request;
  const field = PLACE_FIELDS[where];
  const [change] = request.changes;
  if (request.changes.length !== 1 || change!.sceneId !== scene.id || change!.field !== field) throw new ValidationError("That is not a change to this prompt.");
  // The edit and the clip are what the two pictures lead to, so nothing follows from them.
  const beside = where === "edit" || where === "clip" ? {} : await promptsFollowing(caller, change!.before, change!.after, promptsBeside(scene.prompts, where));
  const with_ = (extra: Changes) => scenesWith(record, cast, [change!, ...extra]);
  const extra = Object.entries(beside ?? {}).map(([name, text]) => ({ sceneId: scene.id, field: name, before: textOf(scene, name) ?? "", after: text! }));
  let after = with_(extra);
  if (!after) throw new ValidationError(MOVED);
  let promptsLeft = !beside;
  if (extra.length && bringsWarnings(record, cast, after) && !bringsWarnings(record, cast, with_([])!)) {
    promptsLeft = true;
    after = with_([])!;
  }
  const conflict = onRecord(record, scene.id, where, request.problem) ?? { where, why: request.problem };
  const saved = await save(record.project.id, {
    reviews: reviewsAfterPromptFix(record.project, scenes, after, record.poseReviews ?? {}, scene.id, conflict),
    fixes: [poseFixMade("user", scene.id, conflict, request.label, recordedPromptChanges(scenes, after))],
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
  const found = onRecord(record, sceneId, where, problem);
  const part = found && partOf(found);
  const review = part && currentPoseReview(record.project, scenes, record.poseReviews, sceneId)[part];
  if (!scene || !part || !review) throw new ValidationError(MOVED);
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
    const kept: PoseConflict = { code: fix.code ?? "pose_impossible", where: fix.where, statements: fix.statements ?? [], why: fix.problem, kept: true };
    const part = partOf(kept);
    const key = {
      card: cardPoseKey(record.project, scenes, index), prompts: promptPoseKey(scenes[index]!) ?? "", action: actionPoseKey(record.project, scenes[index]!) ?? "",
    }[part];
    // What else is known of the scene stays known: taking one correction back says nothing about the rest.
    const rest = currentPoseReview(record.project, record.storyboard.scenes, record.poseReviews, fix.sceneId)[part]?.conflicts ?? [];
    poseReviews[fix.sceneId] = { ...poseReviews[fix.sceneId], [part]: { key, conflicts: [...rest, kept] } };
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