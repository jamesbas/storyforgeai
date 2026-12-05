import { finalCutPlanSchema, type FinalCutPlan } from "@/lib/schemas/assembly";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { SceneAttempt } from "@/lib/schemas/generation";
import { PrerequisiteError } from "@/lib/errors";
import { effectiveTrim, resolveSceneTrim, trimmedSeconds } from "@/lib/media/clip-trim";

/** Why a scene cannot enter the final cut. */
export type MissingApprovalReason =
  | "no_attempt"
  | "no_approved_attempt"
  | "approved_attempt_missing_video";

export type MissingApproval = {
  sceneId: string;
  sceneNumber: number;
  sceneTitle: string;
  reason: MissingApprovalReason;
};

export type AssemblyReadiness = {
  ready: boolean;
  totalScenes: number;
  approvedScenes: number;
  missingApprovals: MissingApproval[];
};

export const ASSEMBLY_PREREQUISITE_MESSAGE =
  "Every scene needs an approved video before assembly.";

/**
 * The attempt a scene may be cut from.
 *
 * Assembly is stricter than display: there is no "approved else latest"
 * fallback here, because an unreviewed or rejected take must never reach the
 * final cut. A newer attempt never displaces an older approved one.
 */
export function selectApprovedAttempt(
  record: ProjectRecord,
  sceneId: string,
): { attempt?: SceneAttempt; reason?: MissingApprovalReason } {
  const attempts = record.attempts?.[sceneId] ?? [];
  if (!attempts.length) return { reason: "no_attempt" };

  const approved = attempts.filter((a) => a.approved);
  if (!approved.length) return { reason: "no_approved_attempt" };

  const usable = approved.find((a) => (a.videoPath ?? "").trim().length > 0);
  if (!usable) return { reason: "approved_attempt_missing_video" };

  return { attempt: usable };
}

/**
 * The newest take of a scene that could be approved, if any.
 *
 * Exported so the screen offering "approve all" and the service performing it
 * answer from the same rule. A button counting scenes the service would then
 * decline is the failure this avoids.
 */
export function bulkApprovableAttempt(
  record: ProjectRecord,
  sceneId: string,
): SceneAttempt | undefined {
  if (!selectApprovedAttempt(record, sceneId).reason) return undefined;
  const attempts = record.attempts?.[sceneId] ?? [];
  return [...attempts].reverse().find((a) => (a.videoPath ?? "").trim().length > 0);
}

/** Scenes `approveAllScenes` would approve, in scene order. */
export function bulkApprovableScenes(record: ProjectRecord): string[] {
  return (record.storyboard?.scenes ?? [])
    .filter((scene) => bulkApprovableAttempt(record, scene.id))
    .map((scene) => scene.id);
}

/**
 * The take to preview and trim on the assembly screen: the approved one that
 * will be cut, else the newest rendered take — the one "approve all" would pick.
 */
export function trimTargetAttempt(
  record: ProjectRecord,
  sceneId: string,
): { attempt: SceneAttempt; approved: boolean } | undefined {
  const { attempt } = selectApprovedAttempt(record, sceneId);
  if (attempt) return { attempt, approved: true };
  const pending = bulkApprovableAttempt(record, sceneId);
  return pending ? { attempt: pending, approved: false } : undefined;
}

/** Every scene that blocks assembly, in scene order. */
export function assemblyPrerequisites(record: ProjectRecord): MissingApproval[] {  const missing: MissingApproval[] = [];
  for (const scene of record.storyboard?.scenes ?? []) {
    const { reason } = selectApprovedAttempt(record, scene.id);
    if (reason) {
      missing.push({
        sceneId: scene.id,
        sceneNumber: scene.sceneNumber,
        sceneTitle: scene.title,
        reason,
      });
    }
  }
  return missing;
}

/** Approval state for the assembly screen; pure, so the client may call it. */
export function assemblyReadiness(record: ProjectRecord): AssemblyReadiness {
  const totalScenes = record.storyboard?.scenes.length ?? 0;
  const missingApprovals = assemblyPrerequisites(record);
  return {
    ready: totalScenes > 0 && missingApprovals.length === 0,
    totalScenes,
    approvedScenes: totalScenes - missingApprovals.length,
    missingApprovals,
  };
}

export function assemblyPrerequisiteError(missing: MissingApproval[]): PrerequisiteError {
  return new PrerequisiteError(ASSEMBLY_PREREQUISITE_MESSAGE, { missingApprovals: missing });
}

/**
 * Build a final-cut plan from a storyboard's approved clips. The last scene's
 * duration already reflects `trimAtEndSeconds`, so before any head/tail clip
 * trim the total equals the requested runtime (spec Sections 2.2 / 17). Clip
 * trims then shorten it by exactly what they cut.
 */
export function buildFinalCutPlan(record: ProjectRecord): FinalCutPlan {
  if (!record.storyboard) throw new Error("No storyboard to assemble");

  const missing = assemblyPrerequisites(record);
  if (missing.length) throw assemblyPrerequisiteError(missing);

  const clips = record.storyboard.scenes.map((scene) => {
    const { attempt } = selectApprovedAttempt(record, scene.id);
    if (!attempt?.videoPath) {
      throw assemblyPrerequisiteError([
        {
          sceneId: scene.id,
          sceneNumber: scene.sceneNumber,
          sceneTitle: scene.title,
          reason: "no_approved_attempt",
        },
      ]);
    }
    const plannedSeconds = scene.trimAtEndSeconds ?? scene.targetDurationSeconds;
    const trim = effectiveTrim(plannedSeconds, resolveSceneTrim(record.project, scene.id, attempt.id));
    return {
      sceneId: scene.id,
      sceneNumber: scene.sceneNumber,
      attemptId: attempt.id,
      path: attempt.videoPath,
      durationSeconds: trimmedSeconds(plannedSeconds, trim),
      ...(trim.startSeconds > 0 ? { trimStartSeconds: trim.startSeconds } : {}),
      ...(trim.endSeconds > 0 ? { trimEndSeconds: trim.endSeconds } : {}),
      transitionIn: scene.transitionIn,
      transitionOut: scene.transitionOut,
    };
  });

  const totalDurationSeconds =
    Math.round(clips.reduce((sum, c) => sum + c.durationSeconds, 0) * 1000) / 1000;

  return finalCutPlanSchema.parse({
    projectId: record.project.id,
    clips,
    totalDurationSeconds,
    finalTrimSeconds: record.project.finalTrimSeconds,
    ...(record.project.loudnessNormalize ? { loudnessNormalized: true } : {}),
  });
}

/**
 * Whether the clip trims a fresh assembly would apply to the takes in the
 * current cut differ from those it was made with — the cue to assemble again
 * after adjusting them.
 */
export function trimsChangedSinceAssembly(record: ProjectRecord): boolean {
  const plan = record.assembly?.plan;
  if (!plan) return false;
  for (const clip of plan.clips) {
    const scene = record.storyboard?.scenes.find((s) => s.id === clip.sceneId);
    if (!scene) continue;
    const planned = scene.trimAtEndSeconds ?? scene.targetDurationSeconds;
    const trim = effectiveTrim(planned, resolveSceneTrim(record.project, scene.id, clip.attemptId));
    if (trim.startSeconds !== (clip.trimStartSeconds ?? 0)) return true;
    if (trim.endSeconds !== (clip.trimEndSeconds ?? 0)) return true;
  }
  return Boolean(plan.loudnessNormalized) !== Boolean(record.project.loudnessNormalize);
}
