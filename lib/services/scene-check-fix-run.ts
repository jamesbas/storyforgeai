import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { logEvent } from "@/lib/telemetry";
import { generationStages } from "@/lib/types";
import {
  findingsToFix,
  keyframeCheckMode,
  sceneCheckFixRunSchema,
  type SceneCheckDepth,
} from "@/lib/schemas/scene-check";
import type { FixRefusalReason } from "@/lib/agents/scene-check-fix";
import { getProjectRecord } from "@/lib/services/project-service";
import { clearSceneSeeds } from "@/lib/services/media-service";
import {
  cancelQueue,
  clearFinished,
  enqueueKeyframeRerun,
  getQueue,
  keyframeRerunFollowOn,
} from "@/lib/services/scene-queue";
import {
  applySceneCheckFix,
  enqueueSceneChecks,
  getSceneCheckProgress,
  previewSceneCheckFix,
  summariseSceneChecks,
} from "@/lib/services/scene-check-service";

/**
 * "Fix issues across scenes": every picked finding fixed in one go, then the
 * keyframes those fixes changed rendered again, then checked again.
 *
 * Each fix goes through exactly the path a reviewed one does — proposed
 * against the scene as it stands after the fix before it, refused if it
 * would add a warning, applied as a hand edit — so the only thing skipped is
 * the person reading each diff. Starting the run is that approval.
 */

export type FixRunOutcome =
  /** The fix was applied. */
  | "fixed"
  /** The prompt already asks for it: the frame is rendered again on a new seed instead. */
  | "new_seed"
  /** Nothing to change: an earlier fix in the run, or the text, already resolves it. */
  | "already_resolved"
  /** No fix could be offered or applied; `detail` says why. */
  | "failed"
  /** Not reached: the run was cancelled first. */
  | "cancelled";

export type FixRunItem = {
  sceneId: string;
  sceneNumber: number;
  depth: SceneCheckDepth;
  findingId: string;
  code: string;
  outcome?: FixRunOutcome;
  /** The fix's summary, or why there was none. */
  detail?: string;
  /** The fix changed a frame prompt, so the scene's keyframes no longer match it. */
  frameChanged?: boolean;
};

export type FixRun = {
  projectId: string;
  state: "fixing" | "rendering" | "done" | "cancelled" | "failed";
  items: FixRunItem[];
  /** Findings dealt with so far, whatever their outcome. */
  processed: number;
  rerender: boolean;
  recheck: boolean;
  /** Scene numbers sent to the render queue, the ones that follow them included. */
  rendered?: number[];
  /** Of those, the scenes rendered only because they open on a changed end frame. */
  followOn?: number[];
  /** Scenes whose seed was dropped so the frame samples afresh. */
  newSeed?: number[];
  /** How the new keyframes get checked: by this run, by the project's own setting, or not at all. */
  checks?: "queued" | "automatic" | "off";
  /** Why the re-render could not start, when it could not; the fixes still stand. */
  note?: string;
  error?: string;
  startedAt: string;
  finishedAt?: string;
};

type RunStore = { runs: Map<string, FixRun>; cancelled: Set<string> };

const globalRef = globalThis as unknown as { __storyforgeFixRuns?: RunStore };

function store(): RunStore {
  globalRef.__storyforgeFixRuns ??= { runs: new Map(), cancelled: new Set() };
  return globalRef.__storyforgeFixRuns;
}

/** How often a run looks at the render queue while it waits on it. Exported for tests. */
export const fixRunTiming = { pollMs: 2000 };

const FRAME_FIELDS = new Set(["startFramePrompt", "endFramePrompt", "endFrameEditPrompt"]);
const active = (run: FixRun | undefined) => run?.state === "fixing" || run?.state === "rendering";

export function getFixRun(projectId: string): FixRun | undefined {
  return store().runs.get(projectId);
}

/** Projects with a run still fixing or waiting on its renders — for the GPU-wide busy check. */
export function activeFixRunProjects(): string[] {
  return [...store().runs.values()].filter(active).map((run) => run.projectId);
}

/**
 * Start fixing the picked findings. Returns at once; progress is read with the
 * scene checks. Refused while checks or another run are working on the project,
 * since either could rewrite the text a fix was proposed against.
 */
export async function startFixRun(projectId: string, raw: unknown): Promise<FixRun> {
  const request = sceneCheckFixRunSchema.parse(raw);
  if (active(getFixRun(projectId))) throw new ConflictError("Fixes are already being applied to this project.");
  if (getSceneCheckProgress(projectId).active) {
    throw new ConflictError("Scene checks are running on this project. Let them finish, or cancel them, first.");
  }
  const record = await getProjectRecord(projectId);
  const scenes = record.storyboard?.scenes ?? [];
  const summary = await summariseSceneChecks(record);

  const items: FixRunItem[] = [];
  const seen = new Set<string>();
  for (const pick of request.items) {
    const key = `${pick.sceneId}:${pick.depth}:${pick.findingId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const scene = scenes.find((candidate) => candidate.id === pick.sceneId);
    if (!scene) throw new NotFoundError(`Scene ${pick.sceneId} not found`);
    const check = record.sceneChecks?.[pick.sceneId]?.[pick.depth];
    const finding = findingsToFix(check, summary[pick.sceneId]?.currentHash[pick.depth])
      .find((candidate) => candidate.id === pick.findingId);
    if (!finding) {
      throw new ValidationError(
        `Scene ${scene.sceneNumber} has changed, or that finding is already fixed or accepted. Refresh and pick again.`,
      );
    }
    items.push({
      sceneId: scene.id, sceneNumber: scene.sceneNumber, depth: pick.depth, findingId: finding.id, code: finding.code,
    });
  }
  // Last scene first. Under reuse_end_frame a fixed end frame is carried into the next scene's
  // opening, which puts that scene's check out of date; working backwards, it has already been
  // fixed by then. Within a scene, in the order the check lists them, as "Fix selected" does.
  const position = (item: FixRunItem) =>
    record.sceneChecks?.[item.sceneId]?.[item.depth]?.findings.findIndex((finding) => finding.id === item.findingId) ?? 0;
  items.sort((a, b) => b.sceneNumber - a.sceneNumber || a.depth.localeCompare(b.depth) || position(a) - position(b));

  const run: FixRun = {
    projectId,
    state: "fixing",
    items,
    processed: 0,
    rerender: request.rerender && generationStages(record.project.generationMode).keyframes,
    recheck: request.recheck,
    startedAt: new Date().toISOString(),
  };
  store().runs.set(projectId, run);
  store().cancelled.delete(projectId);
  logEvent("scene_check.fix_run_started", { projectId, findings: items.length, rerender: run.rerender });
  void execute(run);
  return run;
}

/** Stop after the fix in hand; a re-render already queued is called off too. */
export function cancelFixRun(projectId: string): FixRun | undefined {
  const run = getFixRun(projectId);
  if (!active(run)) return run;
  store().cancelled.add(projectId);
  if (run!.state === "rendering") cancelQueue(projectId);
  return run;
}

/** Forget a finished run, so its summary no longer shows. */
export function dismissFixRun(projectId: string): void {
  if (!active(getFixRun(projectId))) store().runs.delete(projectId);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function execute(run: FixRun): Promise<void> {
  const { projectId } = run;
  const cancelled = () => store().cancelled.has(projectId);
  try {
    for (const item of run.items) {
      if (cancelled()) {
        item.outcome = "cancelled";
        continue;
      }
      await fixOne(projectId, item);
      run.processed += 1;
    }
    if (cancelled()) {
      finish(run, "cancelled");
      return;
    }
    if (run.rerender) await rerenderChanged(run, cancelled);
    finish(run, cancelled() ? "cancelled" : "done");
  } catch (err) {
    run.error = err instanceof Error ? err.message : String(err);
    finish(run, "failed");
  }
}

function finish(run: FixRun, state: FixRun["state"]): void {
  run.state = state;
  run.finishedAt = new Date().toISOString();
  store().cancelled.delete(run.projectId);
  const count = (outcome: FixRunOutcome) => run.items.filter((item) => item.outcome === outcome).length;
  logEvent("scene_check.fix_run_finished", {
    projectId: run.projectId, state, fixed: count("fixed"), newSeed: count("new_seed"),
    alreadyResolved: count("already_resolved"), failed: count("failed"), rendered: run.rendered?.length ?? 0,
  });
}

async function fixOne(projectId: string, item: FixRunItem): Promise<void> {
  try {
    const preview = await previewSceneCheckFix(projectId, item.sceneId, item.depth, item.findingId);
    await applySceneCheckFix(projectId, {
      kind: preview.kind,
      sceneId: item.sceneId,
      field: preview.field,
      after: preview.after,
      sourceHash: preview.sourceHash,
      depth: item.depth,
      findingId: item.findingId,
      summary: preview.summary.slice(0, 400),
    });
    item.outcome = "fixed";
    item.detail = preview.summary;
    item.frameChanged = preview.kind === "prompt" && FRAME_FIELDS.has(preview.field);
  } catch (err) {
    const reason = err instanceof ValidationError
      ? (err.details as { reason?: FixRefusalReason } | undefined)?.reason
      : undefined;
    item.outcome = reason === "prompt_already_asks" ? "new_seed" : reason === "already_resolved" ? "already_resolved" : "failed";
    item.detail = err instanceof Error ? err.message : String(err);
  }
}

/** Scenes whose frame prompts a fix changed, or whose frame needs a new sample. */
function scenesToRender(run: FixRun): { changed: Set<string>; newSeed: Set<string> } {
  const changed = new Set<string>();
  const newSeed = new Set<string>();
  for (const item of run.items) {
    if (item.outcome === "fixed" && item.frameChanged) changed.add(item.sceneId);
    if (item.outcome === "new_seed") newSeed.add(item.sceneId);
  }
  return { changed, newSeed };
}

async function rerenderChanged(run: FixRun, cancelled: () => boolean): Promise<void> {
  const { projectId } = run;
  const { changed, newSeed } = scenesToRender(run);
  const wanted = new Set([...changed, ...newSeed]);
  if (!wanted.size) return;

  if (newSeed.size) await clearSceneSeeds(projectId, [...newSeed]);
  const record = await getProjectRecord(projectId);
  const scenes = record.storyboard?.scenes ?? [];
  // A changed end frame is what the next scene opens on, so that scene follows it.
  const followOn = keyframeRerunFollowOn(record, [...wanted]);
  const sceneIds = scenes
    .filter((scene) => wanted.has(scene.id) || followOn.includes(scene.sceneNumber))
    .map((scene) => scene.id);
  const numberOf = (sceneId: string) => scenes.find((scene) => scene.id === sceneId)?.sceneNumber ?? 0;
  run.newSeed = [...newSeed].map(numberOf).sort((a, b) => a - b);
  run.followOn = followOn;

  if (cancelled()) return;
  try {
    clearFinished(projectId);
    const { entries } = await enqueueKeyframeRerun(projectId, sceneIds);
    run.rendered = entries.map((entry) => entry.sceneNumber).sort((a, b) => a - b);
  } catch (err) {
    run.note = `The fixes are applied, but the keyframes could not be queued: ${err instanceof Error ? err.message : String(err)}`;
    return;
  }
  run.state = "rendering";

  while (getQueue(projectId).active) await sleep(fixRunTiming.pollMs);
  if (cancelled()) return;

  const finished = getQueue(projectId).entries
    .filter((entry) => sceneIds.includes(entry.sceneId) && entry.state === "completed")
    .map((entry) => entry.sceneId);
  const latest = await getProjectRecord(projectId);
  if (keyframeCheckMode(latest.project, latest.conceptContract) !== "off") {
    // The render queue checks what it rendered itself.
    run.checks = "automatic";
  } else if (run.recheck && finished.length) {
    await enqueueSceneChecks(projectId, finished, "keyframes", { afterRender: true });
    run.checks = "queued";
  } else {
    run.checks = "off";
  }
}

/** Test seam. */
export function resetFixRuns(): void {
  globalRef.__storyforgeFixRuns = { runs: new Map(), cancelled: new Set() };
}
