import { createHash } from "node:crypto";
import {
  buildSceneCheckInput,
  physicalCoverage,
  ruleFindings,
  runDeepCheck,
  runKeyframeCheck,
  runQuickCheck,
  sceneCheckInputHash,
  sceneCheckSources,
  sceneFrames,
} from "@/lib/agents/scene-check";
import { proposeFix, type CardFixField, type FixProposal, type FixRefusal } from "@/lib/agents/scene-check-fix";
import { rebuiltPrompts } from "@/lib/agents/cast-sheet";
import { wardrobeTimeline } from "@/lib/agents/wardrobe";
import { storedPromptWarnings, storedSceneImageContext } from "@/lib/agents/prompt-validation";
import { requirementDrops, sceneRequirementChecks, withRequirementClauses } from "@/lib/agents/requirement-gate";
import { framePromptBody } from "@/lib/agents/scene-cast";
import { loadQcImages } from "@/lib/agents/qc-agent";
import { getPlanningProvider, visionAvailable } from "@/lib/agents/llm/provider";
import {
  appendHistory,
  getProjectRecord,
  updateSceneCard,
  updateScenePrompts,
} from "@/lib/services/project-service";
import { resolveProjectCast } from "@/lib/services/character-service";
import { isPoseCode } from "@/lib/schemas/pose-review";
import { readUnreadCards } from "@/lib/services/scene-state-reading";
import {
  clearFinished,
  enqueueKeyframeRerun,
  enqueueVideoRerun,
  getQueue,
} from "@/lib/services/scene-queue";
import { repository } from "@/lib/db/store";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { logEvent } from "@/lib/telemetry";
import {
  changedOnlyByFixes,
  keyframeCheckMode,
  openFindings,
  SCENE_CHECK_DEPTHS,
  sceneCheckFixApplySchema,
  sceneCheckStatus,
  type FixableField,
  type SceneCheck,
  type SceneCheckDepth,
  type SceneCheckStatus,
} from "@/lib/schemas/scene-check";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";

/**
 * Runs scene checks one at a time, only for the scenes someone asked about.
 *
 * Deliberately not part of storyboard generation, the agentic canvas or a
 * render batch: a check is a full model round trip per scene, on the same GPU
 * the renders need, and its value is in being pointed at the scenes in doubt.
 * One worker, an in-process queue and a polled status endpoint — the shape the
 * scene queue already uses, for the same reasons.
 */

export type SceneCheckEntryState = "pending" | "running" | "completed" | "failed" | "cancelled";

export type SceneCheckEntry = {
  projectId: string;
  sceneId: string;
  sceneNumber: number;
  depth: SceneCheckDepth;
  state: SceneCheckEntryState;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  /** Queued by a render run: the engine is released once the queue drains. */
  afterRender?: boolean;
};

/** The scene cards being read for their physical state before the checks that need it. */
export type CardReading = { state: "reading" | "done"; done: number; total: number; startedAt: string };

type CheckStore = {
  entries: SceneCheckEntry[];
  running: boolean;
  followUps: Map<string, RenderFollowUp>;
  reading: Map<string, CardReading>;
};

/**
 * "Check first" on a rerun: what to render once the checks finish.
 *
 * Scenes with an open error are held back and listed with the reason; the
 * rest go to the render queue exactly as the plain rerun would send them.
 */
export type RenderFollowUp = {
  scope: "keyframes" | "video";
  depth: SceneCheckDepth;
  sceneIds: string[];
  state: "waiting" | "queued" | "cancelled" | "failed";
  held?: { sceneId: string; sceneNumber: number; reason: string }[];
  queued?: number;
  cascaded?: boolean;
  error?: string;
};

const globalRef = globalThis as unknown as { __storyforgeSceneChecks?: CheckStore };

function store(): CheckStore {
  globalRef.__storyforgeSceneChecks ??= { entries: [], running: false, followUps: new Map(), reading: new Map() };
  globalRef.__storyforgeSceneChecks.followUps ??= new Map();
  globalRef.__storyforgeSceneChecks.reading ??= new Map();
  return globalRef.__storyforgeSceneChecks;
}

export type SceneCheckProgress = {
  entries: SceneCheckEntry[];
  active: boolean;
  remaining: number;
  followUp?: RenderFollowUp;
  /** Set once this run had cards to read, and kept until the next run starts. */
  cards?: CardReading;
};

export function getSceneCheckProgress(projectId: string): SceneCheckProgress {
  const entries = store().entries
    .filter((entry) => entry.projectId === projectId)
    .sort((a, b) => a.sceneNumber - b.sceneNumber);
  const remaining = entries.filter((e) => e.state === "pending" || e.state === "running").length;
  const followUp = store().followUps.get(projectId);
  const cards = store().reading.get(projectId);
  return { entries, active: remaining > 0, remaining, ...(followUp ? { followUp } : {}), ...(cards ? { cards } : {}) };
}

/** Projects with checks pending or running — for the GPU-wide busy check. */
export function activeSceneCheckProjects(): string[] {
  const active = store().entries.filter((e) => e.state === "pending" || e.state === "running");
  return [...new Set(active.map((e) => e.projectId))];
}

/**
 * Check the chosen scenes, then render the ones that pass.
 *
 * The checks run first, while the planning model is loaded; the render queue
 * then evicts it as it always does before GPU work. Doing it the other way
 * round would load the model back in the middle of a batch.
 */
export async function checkThenRender(
  projectId: string,
  sceneIds: readonly string[],
  depth: SceneCheckDepth,
  scope: "keyframes" | "video",
): Promise<SceneCheckEntry[]> {
  if (depth === "keyframes") {
    throw new ValidationError("Only a quick or deep check can run before a render; a keyframe check needs frames that exist.");
  }
  if (getQueue(projectId).active) {
    throw new ValidationError("A render is already running for this project. Wait for it to finish.");
  }
  const state = store();
  if (state.followUps.get(projectId)?.state === "waiting") {
    throw new ValidationError("A checked rerun is already waiting on its checks.");
  }
  const queued = await enqueueSceneChecks(projectId, sceneIds, depth);
  state.followUps.set(projectId, { scope, depth, sceneIds: [...sceneIds], state: "waiting" });
  // Every scene may already have been waiting at this depth, in which case
  // nothing was added and the drain will not come back round on its own.
  if (!queued.length && !getSceneCheckProgress(projectId).active) await resolveFollowUp(projectId);
  return queued;
}

async function resolveFollowUp(projectId: string): Promise<void> {
  const state = store();
  const followUp = state.followUps.get(projectId);
  if (!followUp || followUp.state !== "waiting") return;
  try {
    const record = await getProjectRecord(projectId);
    const scenes = record.storyboard?.scenes ?? [];
    const failedChecks = new Set(state.entries
      .filter((entry) => entry.projectId === projectId && entry.state === "failed")
      .map((entry) => entry.sceneId));
    const held: NonNullable<RenderFollowUp["held"]> = [];
    const cleared: string[] = [];
    for (const sceneId of followUp.sceneIds) {
      const scene = scenes.find((candidate) => candidate.id === sceneId);
      if (!scene) continue;
      const check = record.sceneChecks?.[sceneId]?.[followUp.depth];
      const errors = check ? openFindings(check).filter((finding) => finding.severity === "error") : [];
      if (failedChecks.has(sceneId) || !check) {
        held.push({ sceneId, sceneNumber: scene.sceneNumber, reason: "The check could not run." });
      } else if (check.coverage === "failed") {
        // Rule findings alone are not a review; a scene nobody could vouch for waits.
        held.push({
          sceneId,
          sceneNumber: scene.sceneNumber,
          reason: "The review returned nothing usable, so the scene could not be vouched for." +
            (check.detail ? ` ${check.detail}` : ""),
        });
      } else if (errors.length) {
        const top = errors[0]!;
        held.push({
          sceneId,
          sceneNumber: scene.sceneNumber,
          reason: `${top.code}: ${top.explanation}` + (errors.length > 1 ? ` (+${errors.length - 1} more)` : ""),
        });
      } else {
        cleared.push(sceneId);
      }
    }
    let queued = 0;
    let cascaded = false;
    if (cleared.length) {
      clearFinished(projectId);
      if (followUp.scope === "keyframes") {
        queued = (await enqueueKeyframeRerun(projectId, cleared)).entries.length;
      } else {
        const result = await enqueueVideoRerun(projectId, cleared);
        queued = result.entries.length;
        cascaded = result.cascaded;
      }
    }
    state.followUps.set(projectId, { ...followUp, state: "queued", held, queued, cascaded });
    if (held.length) {
      logEvent("scene_check.held", { projectId, scope: followUp.scope, held: held.length, queued });
    }
  } catch (err) {
    state.followUps.set(projectId, {
      ...followUp, state: "failed", error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Queue checks for the chosen scenes. Scenes already waiting at that depth are not queued twice. */
export async function enqueueSceneChecks(
  projectId: string,
  sceneIds: readonly string[],
  depth: SceneCheckDepth,
  options: { afterRender?: boolean } = {},
): Promise<SceneCheckEntry[]> {
  const record = await getProjectRecord(projectId);
  const scenes = record.storyboard?.scenes ?? [];
  if (!scenes.length) throw new ValidationError("Generate a storyboard before checking scenes.");
  const unknown = sceneIds.filter((id) => !scenes.some((scene) => scene.id === id));
  if (unknown.length) throw new NotFoundError(`Scene not found: ${unknown.join(", ")}`);

  const state = store();
  // A new run starts from a clean slate once nothing is left in flight.
  if (!getSceneCheckProgress(projectId).active) {
    state.entries = state.entries.filter((entry) => entry.projectId !== projectId);
    if (state.reading.get(projectId)?.state === "done") state.reading.delete(projectId);
    if (state.followUps.get(projectId)?.state !== "waiting") state.followUps.delete(projectId);
  }
  const waiting = new Set(state.entries
    .filter((e) => e.projectId === projectId && e.depth === depth && (e.state === "pending" || e.state === "running"))
    .map((e) => e.sceneId));

  const queued: SceneCheckEntry[] = [];
  for (const scene of scenes) {
    if (!sceneIds.includes(scene.id) || waiting.has(scene.id)) continue;
    const entry: SceneCheckEntry = {
      projectId, sceneId: scene.id, sceneNumber: scene.sceneNumber, depth, state: "pending",
      ...(options.afterRender ? { afterRender: true } : {}),
    };
    state.entries.push(entry);
    queued.push(entry);
  }
  if (queued.length) {
    logEvent("scene_check.enqueued", { projectId, depth, scenes: queued.length });
    void drain();
  }
  return queued;
}

/** Abandon checks not yet started; the one running finishes. A waiting render is called off too. */
export function cancelSceneChecks(projectId: string): number {
  let cancelled = 0;
  for (const entry of store().entries) {
    if (entry.projectId === projectId && entry.state === "pending") {
      entry.state = "cancelled";
      entry.finishedAt = new Date().toISOString();
      cancelled += 1;
    }
  }
  const followUp = store().followUps.get(projectId);
  if (followUp?.state === "waiting") store().followUps.set(projectId, { ...followUp, state: "cancelled" });
  if (cancelled) logEvent("scene_check.cancelled", { projectId, cancelled });
  return cancelled;
}

async function drain(): Promise<void> {
  const state = store();
  if (state.running) return;
  state.running = true;
  let afterRender = false;
  /** Projects whose cards this run has already tried to read, so one it cannot read is tried once. */
  const cardsTried = new Set<string>();
  try {
    for (;;) {
      const entry = state.entries.find((candidate) => candidate.state === "pending");
      if (!entry) break;
      if (!entry.afterRender && !cardsTried.has(entry.projectId)) {
        cardsTried.add(entry.projectId);
        await readCardsFirst(entry.projectId);
        // Looked for again, because it may have been cancelled meanwhile.
        continue;
      }
      afterRender ||= Boolean(entry.afterRender);
      entry.state = "running";
      entry.startedAt = new Date().toISOString();
      try {
        await checkSceneNow(entry.projectId, entry.sceneId, entry.depth);
        entry.state = "completed";
      } catch (err) {
        entry.state = "failed";
        entry.error = err instanceof Error ? err.message : String(err);
        logEvent("scene_check.failed", { projectId: entry.projectId, sceneId: entry.sceneId, error: entry.error });
      }
      entry.finishedAt = new Date().toISOString();
      if (!getSceneCheckProgress(entry.projectId).active) {
        cardsTried.delete(entry.projectId);
        await resolveFollowUp(entry.projectId);
      }
    }
  } finally {
    state.running = false;
  }
  // The render that queued these has already unloaded the engine once; the checks loaded it again.
  if (afterRender) await releaseEngineAfterChecks();
}

/**
 * Read the cards nobody has read yet before the checks that would use them.
 *
 * Without this a project that turned physical checks on after its storyboard was
 * written was checked without them, and nothing said so. The whole board is read
 * rather than the scenes picked, because each scene's state carries on from the
 * one before it. Checks that follow a render skip it: a render never sets off
 * planning work. If it fails the checks still run, and each says it was left out.
 */
async function readCardsFirst(projectId: string): Promise<void> {
  const { reading } = store();
  const startedAt = new Date().toISOString();
  try {
    await readUnreadCards(projectId, {
      onProgress: ({ done = 0, total = 0 }) => reading.set(projectId, { state: "reading", done, total, startedAt }),
      shouldStop: () => !store().entries.some((entry) => entry.projectId === projectId && entry.state === "pending"),
    });
    // Loaded here: that service waits for this one to be idle.
    const { checkUnchecked } = await import("@/lib/services/pose-service");
    await checkUnchecked(projectId, {
      sceneIds: store().entries.filter((entry) => entry.projectId === projectId && entry.state === "pending").map((entry) => entry.sceneId),
      onProgress: ({ done = 0, total = 0 }) => reading.set(projectId, { state: "reading", done, total, startedAt }),
      shouldStop: () => !store().entries.some((entry) => entry.projectId === projectId && entry.state === "pending"),
    });
  } catch (err) {
    logEvent("scene_check.cards_failed", { projectId, error: err instanceof Error ? err.message : String(err) });
  }
  const now = reading.get(projectId);
  if (now) reading.set(projectId, { ...now, state: "done", done: now.total });
}

async function releaseEngineAfterChecks(): Promise<void> {
  try {
    // Loaded here: the runtime service reaches the render queue, which reaches this module.
    const { releasePlanningEngineWhenIdle } = await import("@/lib/services/llm-runtime-service");
    await releasePlanningEngineWhenIdle("keyframe checks finished");
  } catch (err) {
    logEvent("llm.runtime", { action: "release_failed", error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Check one scene now and store the result.
 *
 * Used by the queue and by "check first" on a rerun, which needs the verdict
 * before deciding what to render.
 */
export async function checkSceneNow(
  projectId: string,
  sceneId: string,
  depth: SceneCheckDepth,
): Promise<SceneCheck> {
  const record = await getProjectRecord(projectId);
  const cast = await resolveProjectCast(record.project);
  const sources = sceneCheckSources(record, sceneId, cast);
  if (!sources) throw new NotFoundError(`Scene ${sceneId} not found`);
  logEvent("scene_check.started", { projectId, sceneId, depth });

  const input = buildSceneCheckInput(sources, depth);
  const rules = ruleFindings(sources);
  const provider = getPlanningProvider();
  const previous = record.sceneChecks?.[sceneId]?.[depth];
  const result = depth === "quick"
    ? await runQuickCheck({ input, rules, provider, previous, sceneId })
    : depth === "keyframes"
      ? await keyframeCheckOf(sources, input, previous)
      : await (async () => {
          const vision = await visionAvailable();
          return runDeepCheck({
            input,
            rules,
            provider,
            previous,
            sceneId,
            visionConfigured: vision,
            images: vision ? await loadQcImages([sources.frames?.start, sources.frames?.end]) : [],
          });
        })();
  const check = withPhysical(result, sources, input);

  await saveCheck(projectId, sceneId, check);
  logEvent("scene_check.finished", {
    projectId, sceneId, depth, coverage: check.coverage, mode: check.mode,
    findings: check.findings.length, durationMs: check.durationMs,
  });
  return check;
}

/**
 * Record whether the physical checks were part of this result. The rules on them
 * run whatever the reviewer answered, but a look at the frames that never
 * happened looked at nothing.
 */
function withPhysical(
  check: SceneCheck,
  sources: Parameters<typeof physicalCoverage>[0],
  input: ReturnType<typeof buildSceneCheckInput>,
): SceneCheck {
  const physical = check.depth === "keyframes" && check.coverage === "failed" ? undefined : physicalCoverage(sources, input);
  return physical ? { ...check, physical } : check;
}

/**
 * The keyframe check of the frames that currently stand for a scene.
 *
 * A start frame carried in from the previous scene was checked as that scene's
 * end frame, so it is shown for context and not reported twice; a preview
 * start frame was rendered for this scene and is.
 */
async function keyframeCheckOf(
  sources: NonNullable<ReturnType<typeof sceneCheckSources>>,
  input: ReturnType<typeof buildSceneCheckInput>,
  previous: SceneCheck | undefined,
): Promise<SceneCheck> {
  return lookAtKeyframes(sources, input, previous, Boolean(sources.startInherited));
}

async function lookAtKeyframes(
  sources: NonNullable<ReturnType<typeof sceneCheckSources>>,
  input: ReturnType<typeof buildSceneCheckInput>,
  previous: SceneCheck | undefined,
  startInherited: boolean,
): Promise<SceneCheck> {
  const vision = await visionAvailable();
  const attached = (["start", "end"] as const).filter((name) => sources.frames?.[name]);
  const images = vision ? await loadQcImages(attached.map((name) => sources.frames?.[name])) : [];
  return runKeyframeCheck({
    input,
    provider: getPlanningProvider(),
    // A frame that could not be read is not sent, so the names must follow the images.
    images,
    attached: images.length === attached.length ? attached : [],
    visionConfigured: vision,
    startInherited,
    previous,
    sceneId: sources.scene.id,
  });
}

/**
 * The keyframe check a batch runs on frames it has just rendered, before the
 * clip and before the end frame is carried into the next scene. It looks at
 * exactly those frames — not a preview that may be waiting — and is stored like
 * any other keyframe check, so the scene's panel shows it.
 */
export async function checkRenderedKeyframes(
  projectId: string,
  sceneId: string,
  frames: { start?: string; end?: string; startInherited: boolean },
): Promise<SceneCheck | undefined> {
  const record = await getProjectRecord(projectId);
  const cast = await resolveProjectCast(record.project);
  const base = sceneCheckSources(record, sceneId, cast);
  if (!base) return undefined;
  const sources = {
    ...base,
    frames: { ...(frames.start ? { start: frames.start } : {}), ...(frames.end ? { end: frames.end } : {}) },
    startInherited: frames.startInherited,
  };
  // Freshly rendered, so these are the renders themselves; the swap comes later.
  sources.renderedFrames = sources.frames;
  const input = buildSceneCheckInput(sources, "keyframes");
  const check = withPhysical(
    await lookAtKeyframes(sources, input, record.sceneChecks?.[sceneId]?.keyframes, frames.startInherited), sources, input,
  );
  await saveCheck(projectId, sceneId, check);
  logEvent("scene_check.keyframes", {
    projectId, sceneId, coverage: check.coverage, findings: check.findings.length, durationMs: check.durationMs,
  });
  return check;
}

/** Store a check as it was, for a batch that kept the frames an earlier check looked at. */
export async function restoreSceneCheck(projectId: string, sceneId: string, check: SceneCheck): Promise<void> {
  await saveCheck(projectId, sceneId, check);
}

/**
 * Check the keyframes a run rendered, once the run has finished.
 *
 * For renders that go scene by scene — a keyframe rerun of selected scenes, one
 * scene's generation, a preview — rather than as a phased batch. The checks are
 * queued back to back, so the vision model loads once for the run rather than
 * between every render. They only flag: the run is over, and where a clip was
 * rendered straight after its keyframes, replacing a frame would leave the clip
 * showing the old one.
 */
export async function checkKeyframesAfterRun(projectId: string, sceneIds: readonly string[]): Promise<void> {
  if (!sceneIds.length) return;
  const record = await getProjectRecord(projectId);
  if (keyframeCheckMode(record.project, record.conceptContract) === "off") return;
  const withFrames = sceneIds.filter((sceneId) => sceneFrames(record, sceneId).end);
  if (!withFrames.length) return;
  await enqueueSceneChecks(projectId, withFrames, "keyframes", { afterRender: true });
}

/** Merge into the record as it is now; the check took long enough for it to move. */
async function saveCheck(projectId: string, sceneId: string, check: SceneCheck): Promise<void> {
  const latest = await getProjectRecord(projectId);
  const scene = latest.storyboard?.scenes.find((candidate) => candidate.id === sceneId);
  if (!scene) return;
  // Someone may have accepted a finding while this ran. Those acceptances are
  // read from the record as it stands now, not from the snapshot taken before
  // the model call, so they survive the save when the inputs are unchanged.
  const stored = latest.sceneChecks?.[sceneId]?.[check.depth];
  const accepted = stored?.inputHash === check.inputHash
    ? new Map(stored.findings.filter((finding) => finding.accepted).map((finding) => [finding.id, finding.accepted!]))
    : new Map();
  const merged: SceneCheck = {
    ...check,
    findings: check.findings.map((finding) =>
      accepted.has(finding.id) ? { ...finding, accepted: accepted.get(finding.id) } : finding),
  };
  const open = merged.findings.filter((finding) => finding.severity !== "info").length;
  await repository.update(projectId, {
    ...latest,
    sceneChecks: {
      ...(latest.sceneChecks ?? {}),
      [sceneId]: { ...(latest.sceneChecks?.[sceneId] ?? {}), [check.depth]: merged },
    },
    history: appendHistory(
      latest,
      "scene.checked",
      `Scene ${scene.sceneNumber} (${check.depth}): ${open} ${open === 1 ? "finding" : "findings"}` +
        (check.coverage === "complete" ? "" : `, ${check.coverage}`),
    ),
  });
}

export type SceneCheckSummary = Record<
  string,
  {
    quick: SceneCheckStatus;
    deep: SceneCheckStatus;
    keyframes: SceneCheckStatus;
    currentHash: { quick: string; deep: string; keyframes: string };
    /** Out of date only through fixes applied from that check, so its other findings can still be fixed. */
    fixesApplied: { quick: boolean; deep: boolean; keyframes: boolean };
  }
>;

/** Every scene's check status against its current inputs. Computed here so nothing stale reads as passed. */
export async function summariseSceneChecks(record: ProjectRecord): Promise<SceneCheckSummary> {
  const cast = await resolveProjectCast(record.project);
  const summary: SceneCheckSummary = {};
  for (const scene of record.storyboard?.scenes ?? []) {
    const sources = sceneCheckSources(record, scene.id, cast);
    if (!sources) continue;
    const quickHash = sceneCheckInputHash(buildSceneCheckInput(sources, "quick"));
    const deepHash = sceneCheckInputHash(buildSceneCheckInput(sources, "deep"));
    const keyframesHash = sceneCheckInputHash(buildSceneCheckInput(sources, "keyframes"));
    const checks = record.sceneChecks?.[scene.id];
    summary[scene.id] = {
      quick: sceneCheckStatus(checks?.quick, quickHash),
      deep: sceneCheckStatus(checks?.deep, deepHash),
      keyframes: sceneCheckStatus(checks?.keyframes, keyframesHash),
      currentHash: { quick: quickHash, deep: deepHash, keyframes: keyframesHash },
      fixesApplied: {
        quick: changedOnlyByFixes(checks?.quick, quickHash),
        deep: changedOnlyByFixes(checks?.deep, deepHash),
        keyframes: changedOnlyByFixes(checks?.keyframes, keyframesHash),
      },
    };
  }
  return summary;
}

/** Mark a finding intentional, or take that back. Bound to the inputs it was judged against. */
export async function acceptSceneFinding(
  projectId: string,
  sceneId: string,
  depth: SceneCheckDepth,
  findingId: string,
  accepted: boolean,
): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  const check = record.sceneChecks?.[sceneId]?.[depth];
  if (!check) throw new NotFoundError(`Scene ${sceneId} has no ${depth} check`);
  if (!check.findings.some((finding) => finding.id === findingId)) {
    throw new NotFoundError(`Finding ${findingId} not found`);
  }
  const findings = check.findings.map((finding) => {
    if (finding.id !== findingId) return finding;
    if (!accepted) {
      const { accepted: _gone, ...rest } = finding;
      return rest;
    }
    return { ...finding, accepted: { at: new Date().toISOString(), inputHash: check.inputHash } };
  });
  const updated: ProjectRecord = {
    ...record,
    sceneChecks: {
      ...(record.sceneChecks ?? {}),
      [sceneId]: { ...(record.sceneChecks?.[sceneId] ?? {}), [depth]: { ...check, findings } },
    },
  };
  await repository.update(projectId, updated);
  logEvent("scene_check.finding_accepted", { projectId, sceneId, depth, accepted });
  return updated;
}

// ---------------------------------------------------------------------------
// Fixes: previewed, then applied through the same path as a hand edit.

export type FixPreview = FixProposal & {
  sceneId: string;
  findingId: string;
  depth: SceneCheckDepth;
  /** Hash of the text being replaced; apply refuses if it has changed since. */
  sourceHash: string;
  /** How it was produced: the mechanical identity repair, or the model. */
  method: "rebuild" | "model";
};

const textHash = (text: string) => createHash("sha256").update(text).digest("hex");

function cardFields(scene: Scene): Record<CardFixField, string> {
  return {
    sceneObjective: scene.sceneObjective,
    storyBeat: scene.storyBeat,
    visualDescription: scene.visualDescription,
    actionDescription: scene.actionDescription,
    cameraMovement: scene.cameraMovement,
  };
}

/**
 * Propose the smallest change that resolves one finding, without applying it.
 *
 * A candidate that would raise a deterministic warning the scene does not
 * already have is not offered: a fix that trades one fault for another is not
 * a fix, and nobody reviewing a one-line diff would spot the new one.
 */
export async function previewSceneCheckFix(
  projectId: string,
  sceneId: string,
  depth: SceneCheckDepth,
  findingId: string,
): Promise<FixPreview> {
  const record = await getProjectRecord(projectId);
  const finding = record.sceneChecks?.[sceneId]?.[depth]?.findings.find((f) => f.id === findingId);
  if (!finding) throw new NotFoundError(`Finding ${findingId} not found`);
  const cast = await resolveProjectCast(record.project);
  const sources = sceneCheckSources(record, sceneId, cast);
  if (!sources) throw new NotFoundError(`Scene ${sceneId} not found`);
  const { scene, scenes, project, visualBible } = sources;
  if (isPoseCode(finding.code)) throw new ValidationError("Settle this one under Physics on the scene card, where each way to do it is checked first.");
  const check = record.sceneChecks![sceneId]![depth]!;
  const currentHash = sceneCheckInputHash(buildSceneCheckInput(sources, depth));
  if (check.inputHash !== currentHash && !changedOnlyByFixes(check, currentHash)) {
    throw new ValidationError("The scene has changed since this check, so its findings may no longer apply. Run the check again.");
  }
  let proposal: FixProposal | FixRefusal | undefined;
  let method: FixPreview["method"] = "model";
  // The identity rule has a mechanical answer; the model is not needed for it.
  if (finding.origin === "rule" && finding.code === "identity_missing" &&
    (finding.field === "startFramePrompt" || finding.field === "endFramePrompt")) {
    const timeline = wardrobeTimeline(project, scenes, cast, visualBible);
    const rebuilt = rebuiltPrompts(scene, cast, timeline.get(scene.id), visualBible)[finding.field];
    if (rebuilt !== scene.prompts[finding.field]) {
      proposal = {
        kind: "prompt", field: finding.field, before: scene.prompts[finding.field], after: rebuilt,
        summary: "Stated the skin tone the visual bible gives, beside the name.",
      };
      method = "rebuild";
    }
  }
  // So does a missing requirement: its sentence goes at the end of the written
  // text, ahead of the appended cast and wardrobe blocks. A wrong seat has no
  // mechanical answer — appending the right one would state both — so it goes
  // to the model like any other finding.
  if (!proposal && finding.origin === "rule" && finding.code === "requirement_dropped" &&
    (finding.field === "startFramePrompt" || finding.field === "endFramePrompt")) {
    const text = scene.prompts[finding.field];
    const missing = requirementDrops(text, sceneRequirementChecks(sources.contract, sources.contract?.binding, scene))
      .filter((dropped) => dropped.reason === "missing");
    if (missing.length) {
      const body = framePromptBody(text);
      proposal = {
        kind: "prompt", field: finding.field, before: text,
        after: `${withRequirementClauses(body, missing)}${text.slice(body.length)}`,
        summary: `Stated the approved requirement${missing.length > 1 ? "s" : ""} the frame left out: ` +
          `${missing.map((dropped) => dropped.id).join(", ")}.`,
      };
      method = "rebuild";
    }
  }
  proposal ??= await proposeFix({
    input: buildSceneCheckInput(sources, depth),
    finding,
    currentPrompts: {
      startFramePrompt: scene.prompts.startFramePrompt,
      endFramePrompt: scene.prompts.endFramePrompt,
      endFrameEditPrompt: scene.prompts.endFrameEditPrompt,
      videoPromptSegment: scene.prompts.videoPromptSegment,
    },
    currentCard: cardFields(scene),
    provider: getPlanningProvider(),
    sceneId,
  });
  if ("error" in proposal) {
    throw new ValidationError(proposal.error, proposal.reason ? { reason: proposal.reason } : undefined);
  }

  const context = storedSceneImageContext(
    project, scene, cast, visualBible, scenes, sources.contract, undefined, sources.states,
  );
  const before = new Set(storedPromptWarnings(scene, context));
  const candidate: Scene = proposal.kind === "prompt"
    ? { ...scene, prompts: { ...scene.prompts, [proposal.field]: proposal.after } }
    : { ...scene, [proposal.field]: proposal.after };
  const introduced = storedPromptWarnings(candidate, context).filter((warning) => !before.has(warning));
  if (introduced.length) {
    throw new ValidationError(
      `The proposed fix would introduce new problems (${introduced.join("; ")}), so it was not offered. ` +
        "Edit the prompt by hand, or run the check again for a different suggestion.",
    );
  }

  logEvent("scene_check.fix_previewed", { projectId, sceneId, depth, field: proposal.field, method });
  return { ...proposal, sceneId, findingId, depth, sourceHash: textHash(proposal.before), method };
}

/**
 * Apply a previewed fix, refusing if the text moved since the preview.
 *
 * Goes through the same services as a hand edit, so the next scene's carried
 * opening follows, warnings are recomputed and history records it — and the
 * scene's check then reads as out of date, which is the prompt to re-check it.
 *
 * A check whose only changes since it ran are its own fixes stays usable: the
 * finding is marked fixed and the post-fix hash is recorded, so the other
 * findings can still be previewed and applied without paying for a re-check
 * after each one. Any other edit breaks that chain, as it always did.
 */
export async function applySceneCheckFix(projectId: string, raw: unknown): Promise<ProjectRecord> {
  const body = sceneCheckFixApplySchema.parse(raw);
  const record = await getProjectRecord(projectId);
  const scene = record.storyboard?.scenes.find((candidate) => candidate.id === body.sceneId);
  if (!scene) throw new NotFoundError(`Scene ${body.sceneId} not found`);
  const current = body.kind === "prompt"
    ? scene.prompts[body.field as FixableField] ?? ""
    : cardFields(scene)[body.field as CardFixField];
  if (textHash(current) !== body.sourceHash) {
    throw new ValidationError("This scene changed after the fix was previewed. Preview the fix again.");
  }
  const cast = await resolveProjectCast(record.project);
  const hashesBefore = currentInputHashes(record, body.sceneId, cast);
  const updated = body.kind === "prompt"
    ? await updateScenePrompts(projectId, body.sceneId, { [body.field]: body.after })
    : await updateSceneCard(projectId, body.sceneId, { [body.field]: body.after });
  logEvent("scene_check.fix_applied", { projectId, sceneId: body.sceneId, field: body.field });
  return (await recordFixOnChecks(projectId, body, hashesBefore, cast)) ?? updated;
}

function currentInputHashes(
  record: ProjectRecord,
  sceneId: string,
  cast: Awaited<ReturnType<typeof resolveProjectCast>>,
): Record<SceneCheckDepth, string> | undefined {
  const sources = sceneCheckSources(record, sceneId, cast);
  if (!sources) return undefined;
  return {
    quick: sceneCheckInputHash(buildSceneCheckInput(sources, "quick")),
    deep: sceneCheckInputHash(buildSceneCheckInput(sources, "deep")),
    keyframes: sceneCheckInputHash(buildSceneCheckInput(sources, "keyframes")),
  };
}

/** Carry each still-usable check of the scene past the fix just applied. */
async function recordFixOnChecks(
  projectId: string,
  body: { sceneId: string; depth?: SceneCheckDepth; findingId?: string; summary?: string },
  hashesBefore: Record<SceneCheckDepth, string> | undefined,
  cast: Awaited<ReturnType<typeof resolveProjectCast>>,
): Promise<ProjectRecord | undefined> {
  const latest = await getProjectRecord(projectId);
  const checks = latest.sceneChecks?.[body.sceneId];
  const hashesAfter = currentInputHashes(latest, body.sceneId, cast);
  if (!checks || !hashesBefore || !hashesAfter) return undefined;
  const next = { ...checks };
  let changed = false;
  for (const depth of SCENE_CHECK_DEPTHS) {
    const check = checks[depth];
    if (!check) continue;
    const usable = check.inputHash === hashesBefore[depth] || check.fixedInputHash === hashesBefore[depth];
    if (!usable) continue;
    const at = new Date().toISOString();
    next[depth] = {
      ...check,
      fixedInputHash: hashesAfter[depth],
      findings: depth === body.depth && body.findingId
        ? check.findings.map((finding) => finding.id === body.findingId
          ? { ...finding, fixed: { at, ...(body.summary ? { summary: body.summary } : {}) } }
          : finding)
        : check.findings,
    };
    changed = true;
  }
  if (!changed) return undefined;
  const updated: ProjectRecord = { ...latest, sceneChecks: { ...(latest.sceneChecks ?? {}), [body.sceneId]: next } };
  await repository.update(projectId, updated);
  return updated;
}
