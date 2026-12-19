import {
  generateSceneMedia,
  canRunPhased,
  chosenAttempt,
  generateProjectMediaPhased,
  regenerateSceneKeyframes,
  regenerateSceneVideo,
  rerenderFailingKeyframesAfterRun,
} from "@/lib/services/media-service";
import type { PhaseName } from "@/lib/services/media-service";
import { getProjectRecord } from "@/lib/services/project-service";
import { releasePlanningEngineWhenIdle, unloadPlanningModelForGeneration } from "@/lib/services/llm-runtime-service";
import { generationStages, DEFAULT_SCENE_CONTINUITY } from "@/lib/types";
import { keyframeCheckMode } from "@/lib/schemas/scene-check";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { config } from "@/lib/config";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { logEvent } from "@/lib/telemetry";

/**
 * Sequential scene generation queue.
 *
 * WanGP runs one generation at a time, so a "generate everything" button cannot
 * simply fan out. Two further constraints make a server-side queue the right
 * shape rather than a loop in the browser:
 *
 *  - A full project is many minutes of GPU work. Driving it from the page means
 *    closing the tab abandons the run.
 *  - The `reuse_end_frame` and `continue_video` continuity modes read the
 *    previous scene's finished attempt, so scenes must complete strictly in
 *    order. Concurrency would silently degrade them to plain cuts.
 *
 * The design follows the single-concurrency queue pattern: one worker, an
 * in-process queue, and clients polling a status endpoint.
 */

export type SceneQueueState = "pending" | "running" | "completed" | "failed" | "cancelled";

/**
 * How much of a scene an entry re-renders.
 *
 * `video` reuses the keyframes already on the record. Changing a video prompt
 * or a motion LoRA does not change the frames, and a full pass would re-render
 * both of them to arrive back where it started.
 *
 * `keyframes` is the mirror image: it renders the frames and stops. An image
 * prompt, a seed or an image LoRA moves the frames and nothing else, and the
 * clip is the longest job in the scene to spend on frames that have only just
 * been replaced and not yet been looked at.
 */
export type SceneQueueScope = "full" | "video" | "keyframes";

export type SceneQueueEntry = {
  projectId: string;
  sceneId: string;
  sceneNumber: number;
  state: SceneQueueState;
  scope: SceneQueueScope;
  error?: string;
  /** How many times this scene has been attempted, including retries. */
  attempts: number;
  /**
   * Which stage a phased batch is in. Absent for scene-at-a-time runs, where a
   * scene simply runs to completion.
   */
  phase?: PhaseName;
  /**
   * Furthest phase this scene has cleared. Phases clear in order, so the mere
   * presence of this means the scene's keyframes are on the record — which is
   * what makes a count mean something before any clip exists.
   */
  completedPhase?: PhaseName;
  startedAt?: string;
  finishedAt?: string;
};

/**
 * How far through the current phase a batch is.
 *
 * A phased run spends upwards of an hour inside one phase, and the per-scene
 * chips do not move for any of it — so without this the UI is indistinguishable
 * from a stalled job.
 */
export type PhaseProgress = {
  phase: PhaseName;
  completed: number;
  total: number;
  /** Units this phase gave up on. Kept apart from `completed` so the number of
   *  finished renders is never inflated by the ones that threw. */
  failed: number;
};

type QueueStore = {
  entries: SceneQueueEntry[];
  running: boolean;
  cancelRequested: Set<string>;
  phases: Map<string, PhaseProgress>;
  /**
   * Projects whose finished run is still having its keyframes checked and
   * re-rendered. The run's entries are all done, but the worker is not, and
   * the project must read as busy until it is.
   */
  afterRun: Map<string, PhaseProgress>;
};

const globalRef = globalThis as unknown as { __storyforgeSceneQueue?: QueueStore };

function store(): QueueStore {
  globalRef.__storyforgeSceneQueue ??= {
    entries: [],
    running: false,
    cancelRequested: new Set(),
    phases: new Map(),
    afterRun: new Map(),
  };
  // A store created before `phases` existed would otherwise be missing it.
  globalRef.__storyforgeSceneQueue.phases ??= new Map();
  globalRef.__storyforgeSceneQueue.afterRun ??= new Map();
  return globalRef.__storyforgeSceneQueue;
}

/** Queue snapshot for one project, in scene order. */
export function getQueue(projectId: string): {
  entries: SceneQueueEntry[];
  active: boolean;
  remaining: number;
  phase?: PhaseProgress;
} {
  const state = store();
  const entries = state.entries
    .filter((entry) => entry.projectId === projectId)
    .sort((a, b) => a.sceneNumber - b.sceneNumber);
  const afterRun = state.afterRun.get(projectId);
  const active = entries.some((e) => e.state === "pending" || e.state === "running") || Boolean(afterRun);
  return {
    entries,
    active,
    remaining: entries.filter((e) => e.state === "pending" || e.state === "running").length,
    ...(afterRun ? { phase: afterRun } : active ? { phase: state.phases.get(projectId) } : {}),
  };
}

/**
 * Queue every scene that has no generated media yet.
 *
 * Already-generated scenes are skipped so the button is safe to press twice;
 * `regenerateAll` forces the whole storyboard instead.
 *
 * A scene that banked its keyframes and never got a clip is queued for the clip
 * alone. It is unfinished, so skipping it would strand it one step short — but
 * re-rendering the frames costs two image jobs to arrive back where it started,
 * and supersedes whatever was done to them in the meantime: a face swap, a hand
 * edit, an imported frame. `regenerateAll` still redoes everything, which is
 * what it is for.
 */
export async function enqueueProjectScenes(
  projectId: string,
  options: { includeGenerated?: boolean } = {},
): Promise<SceneQueueEntry[]> {
  // SPEC-008 §17.7: exactly one drainer owns a project. Durable tasks take
  // this queue out of service rather than running alongside it.
  if (config.flags.durableTasks) {
    throw new ValidationError("Durable tasks are enabled; use the task queue for this project.");
  }
  const record = await getProjectRecord(projectId);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before media");
  if (!generationStages(record.project.generationMode).keyframes) {
    throw new ValidationError(
      "This project's generation mode is Storyboard only, so no media is rendered. " +
        "Change it on the Storyboard screen to render keyframes or clips.",
    );
  }

  const state = store();
  const alreadyQueued = new Set(
    state.entries
      .filter(
        (e) => e.projectId === projectId && (e.state === "pending" || e.state === "running"),
      )
      .map((e) => e.sceneId),
  );

  const queued: SceneQueueEntry[] = [];
  const stages = generationStages(record.project.generationMode);
  for (const scene of record.storyboard.scenes) {
    if (alreadyQueued.has(scene.id)) continue;

    // Read from the chosen attempt rather than any attempt, because that is the
    // one the scene is actually represented by and the one
    // `regenerateSceneVideo` will build a clip from. An earlier attempt holding
    // a clip says nothing about the frames on screen now: a keyframes-only
    // rerun leaves exactly that shape, and counting it as finished would strand
    // the scene one step short with no way back but a full re-render.
    const reusable = chosenAttempt(record, scene.id);
    // A batch that died after banking keyframes leaves attempts with no clip.
    // Counting those as done would strand the scene one step short of finished.
    const done = Boolean(reusable) && (!stages.video || Boolean(reusable!.videoPath));
    if (done && !options.includeGenerated) continue;

    const clipOnly =
      !options.includeGenerated &&
      stages.video &&
      Boolean(reusable?.startImagePath) &&
      !reusable?.videoPath;

    const entry: SceneQueueEntry = {
      projectId,
      sceneId: scene.id,
      sceneNumber: scene.sceneNumber,
      state: "pending",
      scope: clipOnly ? "video" : "full",
      attempts: 0,
    };
    state.entries.push(entry);
    queued.push(entry);
  }

  if (queued.length === 0) return [];

  logEvent("scene_queue.enqueued", {
    projectId,
    scenes: queued.length,
    clipOnly: queued.filter((entry) => entry.scope === "video").length,
  });
  await freeGpuForGeneration();
  void drain();
  return queued;
}

/**
 * Which scenes a video-only rerun actually has to cover.
 *
 * On `continue_video` each clip is built from the previous scene's *clip*, so
 * re-rendering one in the middle leaves every scene after it continuing from
 * something that no longer exists. The selection is therefore extended forward
 * from the earliest scene chosen — refusing outright would leave that mode with
 * no way to do this at all, and honouring the selection literally would break
 * the chain silently, which is worse than either.
 *
 * The frame-based modes chain keyframes rather than clips, and a video-only
 * rerun does not touch those, so the selection stands as given.
 */
export function videoRerunScope(
  record: ProjectRecord,
  sceneIds: readonly string[],
): { sceneIds: string[]; cascaded: boolean } {
  const scenes = record.storyboard?.scenes ?? [];
  const chosen = new Set(sceneIds);
  const selected = scenes.filter((scene) => chosen.has(scene.id));
  if (selected.length === 0) return { sceneIds: [], cascaded: false };

  if ((record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) !== "continue_video") {
    return { sceneIds: selected.map((scene) => scene.id), cascaded: false };
  }

  const from = Math.min(...selected.map((scene) => scene.sceneNumber));
  const forward = scenes.filter((scene) => scene.sceneNumber >= from);
  return {
    sceneIds: forward.map((scene) => scene.id),
    cascaded: forward.length > selected.length,
  };
}

/**
 * Queue a clip-only rerun for the given scenes, or all of them when none are named.
 *
 * No phasing: every job in the batch runs on the same video model, so there is
 * nothing to group and the scene-at-a-time worker is already optimal.
 */
export async function enqueueVideoRerun(
  projectId: string,
  sceneIds?: readonly string[],
): Promise<{ entries: SceneQueueEntry[]; cascaded: boolean }> {
  const record = await getProjectRecord(projectId);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before media");
  if (!generationStages(record.project.generationMode).video) {
    throw new ValidationError(
      "This project's generation mode does not render clips. Change it to Video segments first.",
    );
  }

  const all = record.storyboard.scenes.map((scene) => scene.id);
  const scope = videoRerunScope(record, sceneIds?.length ? sceneIds : all);

  const state = store();
  const alreadyQueued = new Set(
    state.entries
      .filter((e) => e.projectId === projectId && (e.state === "pending" || e.state === "running"))
      .map((e) => e.sceneId),
  );

  const byId = new Map(record.storyboard.scenes.map((scene) => [scene.id, scene]));
  const queued: SceneQueueEntry[] = [];
  for (const sceneId of scope.sceneIds) {
    if (alreadyQueued.has(sceneId)) continue;
    const scene = byId.get(sceneId);
    if (!scene) continue;
    // Nothing to reuse means nothing to rerun; a full pass is the right answer.
    if (!(record.attempts?.[sceneId] ?? []).some((attempt) => attempt.startImagePath)) continue;

    const entry: SceneQueueEntry = {
      projectId,
      sceneId,
      sceneNumber: scene.sceneNumber,
      state: "pending",
      scope: "video",
      attempts: 0,
    };
    state.entries.push(entry);
    queued.push(entry);
  }

  if (queued.length === 0) {
    throw new ValidationError(
      "None of those scenes have keyframes to rebuild a clip from. Generate their media first.",
    );
  }

  logEvent("scene_queue.enqueued", { projectId, scenes: queued.length, scope: "video" });
  await freeGpuForGeneration();
  void drain();
  return { entries: queued, cascaded: scope.cascaded };
}

/**
 * Scenes left holding a frame that a keyframe rerun is about to orphan.
 *
 * Under `reuse_end_frame` a scene's start frame is a copy of the previous
 * scene's end frame, taken when it was rendered. Re-rendering scene 3's frames
 * therefore leaves scene 4 showing a picture of a frame that no longer exists
 * anywhere — and nothing on screen says so, because scene 4 still looks
 * finished.
 *
 * Reported rather than swept into the selection, unlike the clip rerun's
 * forward cascade. A clip chain breaks outright when a link goes missing, so
 * extending the selection there is the only way that mode works at all; an
 * inherited frame merely goes stale, and re-rendering the other seventeen
 * scenes of a twenty-scene project to fix three is not a trade anyone asked
 * for. Whoever is looking at the result can decide.
 */
export function keyframeRerunFollowOn(
  record: ProjectRecord,
  sceneIds: readonly string[],
): number[] {
  if ((record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) !== "reuse_end_frame") return [];

  const scenes = record.storyboard?.scenes ?? [];
  const chosen = new Set(sceneIds);
  return scenes
    .filter((scene, index) => {
      const previous = scenes[index - 1];
      if (!previous || !chosen.has(previous.id) || chosen.has(scene.id)) return false;
      return Boolean(chosenAttempt(record, scene.id)?.startImageInherited);
    })
    .map((scene) => scene.sceneNumber);
}

/**
 * Queue a keyframes-only rerun for the given scenes, or all of them when none
 * are named.
 *
 * No phasing: the phased path exists to defer clips to a final stage, and a
 * batch with no clips in it has nothing to defer.
 *
 * Unlike the clip rerun there is no precondition on existing media — the frames
 * are rendered from the scene's prompts, so a scene that has never been
 * generated is simply generated.
 */
export async function enqueueKeyframeRerun(
  projectId: string,
  sceneIds?: readonly string[],
): Promise<{ entries: SceneQueueEntry[]; followOn: number[] }> {
  const record = await getProjectRecord(projectId);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before media");
  if (!generationStages(record.project.generationMode).keyframes) {
    throw new ValidationError(
      "This project's generation mode is Storyboard only, so no media is rendered. " +
        "Change it on the Storyboard screen to render keyframes or clips.",
    );
  }

  const byId = new Map(record.storyboard.scenes.map((scene) => [scene.id, scene]));
  const wanted = sceneIds?.length ? sceneIds : record.storyboard.scenes.map((scene) => scene.id);
  const unknown = wanted.find((sceneId) => !byId.has(sceneId));
  if (unknown) throw new NotFoundError(`Scene ${unknown} not found`);

  const state = store();
  const alreadyQueued = new Set(
    state.entries
      .filter((e) => e.projectId === projectId && (e.state === "pending" || e.state === "running"))
      .map((e) => e.sceneId),
  );

  const queued: SceneQueueEntry[] = [];
  for (const sceneId of wanted) {
    if (alreadyQueued.has(sceneId)) continue;
    const entry: SceneQueueEntry = {
      projectId,
      sceneId,
      sceneNumber: byId.get(sceneId)!.sceneNumber,
      state: "pending",
      scope: "keyframes",
      attempts: 0,
    };
    state.entries.push(entry);
    queued.push(entry);
  }

  if (queued.length === 0) {
    throw new ValidationError(
      "Those scenes are already queued. Wait for the run in progress to finish.",
    );
  }

  logEvent("scene_queue.enqueued", { projectId, scenes: queued.length, scope: "keyframes" });
  await freeGpuForGeneration();
  void drain();
  return {
    entries: queued,
    followOn: keyframeRerunFollowOn(
      record,
      queued.map((entry) => entry.sceneId),
    ),
  };
}

/** Projects with scenes pending or running — for the GPU-wide busy check. */
export function activeSceneQueueProjects(): string[] {
  const active = store().entries.filter((e) => e.state === "pending" || e.state === "running");
  return [...new Set([...active.map((e) => e.projectId), ...store().afterRun.keys()])];
}

/**
 * Scenes whose chosen attempt has no start frame.
 *
 * The chosen attempt, not any attempt: an older attempt holding frames says
 * nothing about what the scene shows now (see `enqueueProjectScenes`).
 */
export function missingKeyframeSceneIds(record: ProjectRecord): string[] {
  return (record.storyboard?.scenes ?? [])
    .filter((scene) => !chosenAttempt(record, scene.id)?.startImagePath)
    .map((scene) => scene.id);
}

/**
 * "Generate all media", optionally for picked scenes and optionally redoing
 * finished ones — the Scheduler's Video item.
 *
 * Each scene in scope is handled by what its chosen attempt already holds:
 * nothing → a full pass; keyframes without a clip → the clip alone; a clip →
 * skipped, or rebuilt from the existing keyframes when `redoFinished` is set.
 * With no picked scenes and `redoFinished` off this queues exactly what
 * `enqueueProjectScenes` does.
 *
 * A selection under `continue_video` extends forward from the earliest picked
 * scene (`videoRerunScope`). Once a clip in that chain is rebuilt, every later
 * clip is rebuilt with it — each continues from the one before, so keeping the
 * old ones would leave them continuing from a clip that no longer exists.
 */
export async function enqueueSceneRun(
  projectId: string,
  options: { sceneIds?: readonly string[]; redoFinished?: boolean } = {},
): Promise<{ entries: SceneQueueEntry[]; cascaded: boolean; skippedFinished: number }> {
  if (config.flags.durableTasks) {
    throw new ValidationError("Durable tasks are enabled; use the task queue for this project.");
  }
  const record = await getProjectRecord(projectId);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before media");
  const stages = generationStages(record.project.generationMode);
  if (!stages.video) {
    throw new ValidationError(
      "This project's generation mode does not render clips. Change it to Video segments first.",
    );
  }

  const scenes = record.storyboard.scenes;
  const scope = options.sceneIds?.length
    ? videoRerunScope(record, options.sceneIds)
    : { sceneIds: scenes.map((scene) => scene.id), cascaded: false };

  const state = store();
  const alreadyQueued = new Set(
    state.entries
      .filter((e) => e.projectId === projectId && (e.state === "pending" || e.state === "running"))
      .map((e) => e.sceneId),
  );

  const byId = new Map(scenes.map((scene) => [scene.id, scene]));
  const queued: SceneQueueEntry[] = [];
  let skippedFinished = 0;
  let chainRebuilt = false;
  for (const sceneId of scope.sceneIds) {
    const scene = byId.get(sceneId);
    if (!scene || alreadyQueued.has(sceneId)) continue;

    const attempt = chosenAttempt(record, sceneId);
    let entryScope: SceneQueueScope;
    if (!attempt?.startImagePath) entryScope = "full";
    else if (!attempt.videoPath) entryScope = "video";
    else if (options.redoFinished || (scope.cascaded && chainRebuilt)) entryScope = "video";
    else {
      skippedFinished += 1;
      continue;
    }
    chainRebuilt = true;

    const entry: SceneQueueEntry = {
      projectId,
      sceneId,
      sceneNumber: scene.sceneNumber,
      state: "pending",
      scope: entryScope,
      attempts: 0,
    };
    state.entries.push(entry);
    queued.push(entry);
  }

  if (queued.length === 0) return { entries: [], cascaded: scope.cascaded, skippedFinished };

  logEvent("scene_queue.enqueued", {
    projectId,
    scenes: queued.length,
    clipOnly: queued.filter((entry) => entry.scope === "video").length,
    trigger: "scheduler",
  });
  await freeGpuForGeneration();
  void drain();
  return { entries: queued, cascaded: scope.cascaded, skippedFinished };
}

/**
 * Evict the planning model before a batch run.
 *
 * A local LLM and the diffusion models cannot share a single consumer GPU. When
 * they overlap, WanGP does not fail cleanly: it thrashes while swapping the
 * image and video models through what little VRAM is left, and scenes die
 * partway with CUDA faults. Freeing the card up front is what makes an
 * unattended batch survive.
 */
async function freeGpuForGeneration(): Promise<void> {
  try {
    const unloaded = await unloadPlanningModelForGeneration();
    if (unloaded.length) logEvent("scene_queue.gpu_freed", { unloaded });
  } catch (error) {
    // Keep the queue drainable; the live-job handoff retries and surfaces a failure before submission.
    logEvent("llm.runtime", {
      action: "auto_unload_failed",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Ask for the remaining scenes of a project to be abandoned. */
export function cancelQueue(projectId: string): number {
  const state = store();
  state.cancelRequested.add(projectId);
  let cancelled = 0;
  for (const entry of state.entries) {
    if (entry.projectId === projectId && entry.state === "pending") {
      entry.state = "cancelled";
      entry.finishedAt = new Date().toISOString();
      cancelled += 1;
    }
  }
  logEvent("scene_queue.cancelled", { projectId, cancelled });
  return cancelled;
}

/** Drop finished entries so a repeated run starts from a clean slate. */
export function clearFinished(projectId: string): void {
  const state = store();
  state.entries = state.entries.filter(
    (entry) =>
      entry.projectId !== projectId || entry.state === "pending" || entry.state === "running",
  );
}

/**
 * Faults that are worth another attempt.
 *
 * Two families, both symptoms of the environment rather than of a bad request.
 * GPU pressure — CUDA faults, out-of-memory — usually succeeds on a second pass
 * once memory frees up. Transport failures are the MCP session dropping under a
 * long batch; the client reconnects, so the same settings go straight through.
 * A malformed prompt or a missing reference file matches neither and fails
 * immediately as it should.
 */
const TRANSIENT_FAULT =
  /cuda|out of memory|resource already mapped|insufficient|unsufficient|generation in progress|allocat|fetch failed|econnreset|econnrefused|etimedout|epipe|socket hang up|network|terminated/i;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Run a project's pending scenes grouped by model rather than by scene.
 *
 * Returns false when the batch is not a fit for phasing, leaving the caller to
 * fall back to the scene-at-a-time worker.
 */
async function drainPhased(projectId: string, pending: SceneQueueEntry[]): Promise<boolean> {
  const record = await getProjectRecord(projectId);
  const sceneIds = pending.map((entry) => entry.sceneId);
  if (!(await canRunPhased(record, sceneIds))) return false;

  const state = store();
  const cancelled = () => state.cancelRequested.has(projectId);

  for (const entry of pending) {
    entry.state = "running";
    entry.attempts = 1;
    entry.startedAt = new Date().toISOString();
  }

  /**
   * Retry a single job rather than the batch.
   *
   * Model swapping is exactly what provokes transient CUDA and out-of-memory
   * faults, and a phased run does more of it than any other path. Retrying the
   * one job keeps a blip from costing every scene behind it.
   */
  const runStep = async <T>(step: () => Promise<T>): Promise<T> => {
    const maxAttempts = 1 + Math.max(0, config.sceneQueue.retryAttempts);
    let lastError: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await step();
      } catch (err) {
        lastError = err;
        const message = err instanceof Error ? err.message : String(err);
        const retryable = attempt < maxAttempts && TRANSIENT_FAULT.test(message);
        logEvent("scene_queue.failed", {
          projectId,
          sceneId: "batch",
          attempt,
          retrying: retryable,
          error: message,
        });
        if (!retryable) throw err;
        await sleep(config.sceneQueue.retryDelayMs);
      }
    }
    throw lastError;
  };

  try {
    await generateProjectMediaPhased(projectId, sceneIds, {
      shouldCancel: cancelled,
      runStep,
      onPhase: (phase, total) => {
        state.phases.set(projectId, { phase, completed: 0, total, failed: 0 });
      },
      onPhaseProgress: (completed, failed) => {
        const current = state.phases.get(projectId);
        if (current) state.phases.set(projectId, { ...current, completed, failed });
      },
      // Per-scene phase, so the chips move through phases 1 and 2 instead of
      // sitting on "running" until the first clip lands.
      onSceneEnterPhase: (sceneId, phase) => {
        const entry = pending.find((e) => e.sceneId === sceneId);
        if (entry?.state === "running") entry.phase = phase;
      },
      onSceneClearPhase: (sceneId, phase) => {
        const entry = pending.find((e) => e.sceneId === sceneId);
        if (!entry) return;
        entry.completedPhase = phase;
        entry.phase = undefined;
      },
      // Scenes finish one at a time during the final phase, so the storyboard
      // fills in as clips land rather than all at once at the end.
      onSceneComplete: (sceneId) => {
        const entry = pending.find((e) => e.sceneId === sceneId);
        if (!entry) return;
        entry.state = "completed";
        entry.phase = undefined;
        entry.finishedAt = new Date().toISOString();
      },
      onSceneFailed: (sceneId, error) => {
        const entry = pending.find((e) => e.sceneId === sceneId);
        if (!entry) return;
        entry.state = "failed";
        entry.error = error;
        entry.phase = undefined;
        entry.finishedAt = new Date().toISOString();
      },
    });

    // A cancelled or short-circuited run leaves scenes still marked running.
    for (const entry of pending) {
      if (entry.state !== "running") continue;
      entry.state = cancelled() ? "cancelled" : "failed";
      entry.error = cancelled() ? undefined : "Batch ended before this scene finished";
      entry.phase = undefined;
      entry.finishedAt = new Date().toISOString();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Batch generation failed";
    logEvent("scene_queue.failed", { projectId, sceneId: "batch", attempt: 1, retrying: false, error: message });
    for (const entry of pending) {
      if (entry.state !== "running") continue;
      entry.state = "failed";
      entry.error = message;
      entry.phase = undefined;
      entry.finishedAt = new Date().toISOString();
    }
  }

  return true;
}

/**
 * Single worker. Runs until the queue empties, one scene at a time, in scene
 * order so continuity modes can read the previous scene's finished attempt.
 */
async function drain(): Promise<void> {
  const state = store();
  if (state.running) return;
  state.running = true;

  try {
    let firstScene = true;
    // Round again if anything was queued while the last run's keyframes were
    // being checked: nothing else will start the worker for it.
    for (;;) {
      // Scenes this run rendered one at a time, by project: their keyframes are
      // checked once the run is over, not between renders. A phased batch checks
      // its own.
      const renderedOneByOne = new Map<string, { sceneIds: string[]; clips: boolean }>();
      for (;;) {
        const next = state.entries
          .filter((entry) => entry.state === "pending")
          .sort((a, b) => a.sceneNumber - b.sceneNumber)[0];
        if (!next) break;

        if (state.cancelRequested.has(next.projectId)) {
          next.state = "cancelled";
          next.finishedAt = new Date().toISOString();
          continue;
        }

        // Grouping a whole project by model saves a model load per job, and a load
        // costs more than the job. Only worth it for a real batch, so a single
        // pending scene still runs the immediate path below. A clip-only batch is
        // already one model throughout, so there is nothing for phasing to group;
        // a frames-only batch has no clip phase to defer, which is what phasing is.
        const pending = state.entries.filter(
          (entry) => entry.projectId === next.projectId && entry.state === "pending",
        );
        if (
          next.scope === "full" &&
          pending.length > 1 &&
          (await drainPhased(
            next.projectId,
            pending.filter((entry) => entry.scope === "full"),
          ))
        ) {
          firstScene = false;
          continue;
        }

        // Let WanGP release the previous scene's model before the next one loads.
        // Back-to-back submissions are what push a tight card into CUDA faults.
        if (!firstScene && config.sceneQueue.settleDelayMs > 0) {
          await sleep(config.sceneQueue.settleDelayMs);
        }
        // Not only on the first scene: QC at the end of every scene is an LLM
        // round-trip, so the planning model is back on the card by the time the
        // next scene wants it. Clearing once at enqueue only helped scene one.
        if (!firstScene) await freeGpuForGeneration();
        firstScene = false;

        next.state = "running";
        next.startedAt = new Date().toISOString();
        const maxAttempts = 1 + Math.max(0, config.sceneQueue.retryAttempts);

        for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
          next.attempts = attempt;
          try {
            if (next.scope === "video") await regenerateSceneVideo(next.projectId, next.sceneId);
            else if (next.scope === "keyframes")
              await regenerateSceneKeyframes(next.projectId, next.sceneId);
            else await generateSceneMedia(next.projectId, next.sceneId);
            next.state = "completed";
            next.error = undefined;
            if (next.scope !== "video") {
              const run = renderedOneByOne.get(next.projectId) ?? { sceneIds: [], clips: false };
              renderedOneByOne.set(next.projectId, {
                sceneIds: [...run.sceneIds, next.sceneId],
                clips: run.clips || next.scope === "full",
              });
            }
            break;
          } catch (err) {
            const message =
              err instanceof NotFoundError || err instanceof ValidationError
                ? err.message
                : err instanceof Error
                  ? err.message
                  : "Generation failed";
            const retryable = attempt < maxAttempts && TRANSIENT_FAULT.test(message);

            logEvent("scene_queue.failed", {
              projectId: next.projectId,
              sceneId: next.sceneId,
              attempt,
              retrying: retryable,
              error: message,
            });

            if (!retryable) {
              // One scene failing must not abandon the rest: a transient fault on
              // scene 3 should not cost scenes 4 through 10.
              next.state = "failed";
              next.error = message;
              break;
            }
            await sleep(config.sceneQueue.retryDelayMs);
          }
        }
        next.finishedAt = new Date().toISOString();
      }
      for (const [projectId, run] of renderedOneByOne) {
        // A cancel means stop using the GPU, not "stop rendering, then look at everything".
        if (state.cancelRequested.has(projectId)) {
          logEvent("scene.keyframe_check_skipped", { projectId, scenes: run.sceneIds.length, reason: "cancelled" });
          continue;
        }
        await checkRunKeyframes(projectId, run);
      }
      if (!state.entries.some((entry) => entry.state === "pending")) break;
    }
  } finally {
    state.running = false;
    // A stale phase would keep reading as though a batch were still working.
    state.phases.clear();
    for (const projectId of state.cancelRequested) {
      const stillQueued = state.entries.some(
        (e) => e.projectId === projectId && (e.state === "pending" || e.state === "running"),
      );
      if (!stillQueued) state.cancelRequested.delete(projectId);
    }
  }
  // A phased batch or a re-render pass may end on a keyframe check, which loads the engine back.
  try {
    await releasePlanningEngineWhenIdle("render run finished");
  } catch (err) {
    logEvent("llm.runtime", { action: "release_failed", error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Look at the keyframes a scene-by-scene run rendered, once it is over.
 *
 * Under "check and re-render once", and only when the run made no clip, the
 * failing frames are rendered again here, inside the worker, so the project
 * reads as busy and nothing else renders alongside. Otherwise the checks are
 * queued on the Scene check queue and only flag.
 */
async function checkRunKeyframes(projectId: string, run: { sceneIds: string[]; clips: boolean }): Promise<void> {
  const state = store();
  try {
    const record = await getProjectRecord(projectId);
    const mode = keyframeCheckMode(record.project, record.conceptContract);
    if (mode === "off") return;
    const clipsMade = run.clips && generationStages(record.project.generationMode).video;
    if (mode === "rerender" && !clipsMade) {
      state.afterRun.set(projectId, { phase: "keyframe_check", completed: 0, total: run.sceneIds.length, failed: 0 });
      await rerenderFailingKeyframesAfterRun(projectId, run.sceneIds, {
        shouldCancel: () => state.cancelRequested.has(projectId),
        onPhase: (phase, total) => state.afterRun.set(projectId, { phase, completed: 0, total, failed: 0 }),
        onPhaseProgress: (completed, failed) => {
          const current = state.afterRun.get(projectId);
          if (current) state.afterRun.set(projectId, { ...current, completed, failed });
        },
      });
      return;
    }
    // Loaded here: the check service reaches this queue.
    const { checkKeyframesAfterRun } = await import("@/lib/services/scene-check-service");
    await checkKeyframesAfterRun(projectId, run.sceneIds);
  } catch (err) {
    logEvent("scene.keyframe_check_failed", {
      projectId, sceneId: "run", error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    state.afterRun.delete(projectId);
  }
}

/** Test seam: drop all queue state. */
export function resetSceneQueue(): void {
  globalRef.__storyforgeSceneQueue = {
    entries: [],
    running: false,
    cancelRequested: new Set(),
    phases: new Map(),
    afterRun: new Map(),
  };
}

/** Test seam: resolve once the queue has drained. */
export async function waitForQueue(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = store();
    const busy =
      state.running || state.entries.some((e) => e.state === "pending" || e.state === "running");
    if (!busy) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Scene queue did not drain in time");
}
