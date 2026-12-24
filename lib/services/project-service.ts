import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import {
  appendExecution,
  latestExecution,
  type ArtifactExecution,
} from "@/lib/schemas/provenance";
import { createProjectSchema, renameProjectSchema, updateProjectModelsSchema } from "@/lib/schemas/intake";
import { computeSegmentation } from "@/lib/duration";
import { DEFAULT_SCENE_CONTINUITY, generationStages } from "@/lib/types";
import type { KeyframeResolutionPreset, ProjectStatus, ResolutionPreset } from "@/lib/types";
import {
  pruneSceneLoras,
  pruneSelectionSet,
  resolvePinnedModels,
  validateSelectionSet,
} from "@/lib/services/lora-service";
import type { ConceptImage, Project } from "@/lib/schemas/project";
import { applyScenePromptsPatch, sceneFramingPatchSchema, scenePromptsPatchSchema, sceneCardPatchSchema } from "@/lib/schemas/storyboard";
import { hasFiboVgl, parseFiboPrompt } from "@/lib/agents/fibo-prompt";
import { storedSceneImageContext, storedPromptWarnings } from "@/lib/agents/prompt-validation";
import { normaliseNegative } from "@/lib/agents/negative-prompt";
import { sceneWardrobeChangesSchema, type WardrobeChange } from "@/lib/schemas/wardrobe";
import {
  continuousTakeWardrobeWarning,
  mendInferredUndress,
  othersWardrobeSuffix,
  wardrobeChangeClause,
  wardrobeTimeline,
} from "@/lib/agents/wardrobe";
import { castContinuityClause, castPromptSuffix } from "@/lib/agents/cast";
import { rebuiltPrompts } from "@/lib/agents/cast-sheet";
import { charactersInScene } from "@/lib/agents/scene-cast";
import { isTightShot } from "@/lib/media/seam";
import type { Character } from "@/lib/schemas/character";
import { projectRecordSchema } from "@/lib/schemas/storyboard";
import { storyboardExportSchema } from "@/lib/schemas/exports";
import type { SceneAttempt } from "@/lib/schemas/generation";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { Scene } from "@/lib/schemas/storyboard";
import { carryEndFramesForward } from "@/lib/agents/continuity";
import type { StoryboardSnapshot } from "@/lib/schemas/storyboard";
import type {
  ArtDirectionPlan,
  CinematographyPlan,
  CreativeVariant,
  DirectorialPlan,
  HistoryEntry,
  WorldBible,
} from "@/lib/schemas/canvas";
import { repository } from "@/lib/db/store";
import { normaliseLoadedProject, normaliseLoadedRecord } from "@/lib/db/project-normalise";
import {
  copyConceptImages,
  deleteConceptImages,
  resolveConceptImageFiles,
} from "@/lib/media/concept-image-files";
import { deleteImportedFrames } from "@/lib/media/imported-frames";
import { runStoryboardOrchestrator } from "@/lib/agents/orchestrator";
import { intakeAgent } from "@/lib/agents/intake-agent";
import { storyArchitectAgent } from "@/lib/agents/story-architect-agent";
import { applyVariantToBrief } from "@/lib/agents/variant-set";
import { conceptReaderAgent } from "@/lib/agents/concept-reader";
import { conceptFidelityAgent } from "@/lib/agents/concept-fidelity";
import type { ConceptVisuals } from "@/lib/schemas/agents";
import type { AgentContext, ProgressReporter } from "@/lib/agents/types";
import type { StoryPlan } from "@/lib/schemas/agents";
import { deriveTitle } from "@/lib/agents/mock-agents";
import {
  artDirectorAgent,
  cinematographerAgent,
  directorAgent,
  variantExplorerAgent,
  worldBuilderAgent,
} from "@/lib/agents/canvas-agents";
import { audioDirectorAgent } from "@/lib/agents/audio-agents";
import type { AudioSceneRef } from "@/lib/agents/mock-audio";
import { buildAnimaticPlan } from "@/lib/agents/mock-audio";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import { conceptOriginFor } from "@/lib/services/concept-origin";
import { arcEditedByHand, arcInputChanges } from "@/lib/agents/arc-inputs";
import { promptsKey } from "@/lib/agents/prompt-notes";
import { attachScenePrompts, type PromptPass } from "@/lib/agents/prompt-agents";
import { contractWithBinding, ensureRequirementBinding } from "@/lib/agents/requirement-binding";
import { ensureSceneStates } from "@/lib/agents/scene-state-agent";
import { physicalChecksOn } from "@/lib/agents/scene-state";
import type { PoseFix, PoseReviews } from "@/lib/schemas/pose-review";
import type { RequirementBinding } from "@/lib/schemas/concept-contract";
import type { SceneStates } from "@/lib/schemas/scene-state";
import { resolveProjectCast } from "@/lib/services/character-service";
import { trackAgentRun, type RunHandle } from "@/lib/services/agent-runs";
import { schedulerSuppressesAutoStart } from "@/lib/services/scheduler-state";
import { planOn, planSpecFor } from "@/lib/agents/plan-fields";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { config } from "@/lib/config";
import { inheritedGeneration } from "@/lib/services/generation-defaults-service";
import { applyImageStepsPatch } from "@/lib/wangp/steps";
import { namedNativeSize } from "@/lib/wangp/image-capabilities";
import { guidanceRangeError } from "@/lib/wangp/settings";
import { getWangpClient } from "@/lib/wangp/factory";
import { profileName } from "@/lib/wangp/accelerator-profile";
import { resolveImageRenderTarget } from "@/lib/services/wangp-service";
import type { WangpModelSchema } from "@/lib/schemas/wangp";
import { logEvent } from "@/lib/telemetry";

/**
 * Project service — all business logic for the project lifecycle. Route handlers
 * stay thin and delegate here (generic-build-spec Section 2.3).
 */

export function appendHistory(
  record: ProjectRecord,
  action: string,
  detail?: string,
): HistoryEntry[] {
  const entry: HistoryEntry = { at: new Date().toISOString(), action, detail };
  return [...(record.history ?? []), entry];
}

/** Fold a run's provenance into the record, keeping the retention bounds. */
export function withExecutions(
  existing: ArtifactExecution[] | undefined,
  produced: ArtifactExecution[],
): ArtifactExecution[] | undefined {
  if (!produced.length) return existing;
  return produced.reduce<ArtifactExecution[] | undefined>(
    (all, next) => appendExecution(all, next),
    existing,
  );
}

/** Collects one run's executions so they can be committed with the artifact. */
function executionRun() {
  const executions: ArtifactExecution[] = [];
  return {
    executions,
    correlationId: randomUUID(),
    onExecution: (execution: ArtifactExecution) => executions.push(execution),
  };
}

/**
 * A new project's keyframe and clip quality.
 *
 * Unless the form chose one, keyframes start at Native where the project's
 * image model has a known native size at its aspect ratio (FLUX 3 Klein, H3
 * Image, Qwen 2.1; SPEC-014 Step 8), and at Standard otherwise, as before.
 * Native keyframes pin clips to Standard, the preset they would otherwise have
 * followed, since clips never render at Native.
 */
function keyframePresetFor(
  chosen: KeyframeResolutionPreset | undefined,
  imageModel: string | undefined,
  aspectRatio: Project["aspectRatio"],
): Pick<Project, "resolutionPreset" | "videoResolutionPreset"> {
  const resolutionPreset = chosen ??
    (imageModel && namedNativeSize(imageModel, aspectRatio) ? "native" : "standard");
  return resolutionPreset === "native"
    ? { resolutionPreset, videoResolutionPreset: "standard" }
    : { resolutionPreset };
}

export async function createProject(raw: unknown): Promise<Project> {
  const input = createProjectSchema.parse(raw);
  const seg = computeSegmentation(input.requestedDurationSeconds, input.segmentSeconds);
  const now = new Date().toISOString();
  const inherited = await inheritedGeneration({
    imageModel: input.imageModel,
    videoModel: input.videoModel,
  });
  const keyframes = keyframePresetFor(input.resolutionPreset, inherited.imageModel, input.aspectRatio);
  const project: Project = {
    id: randomUUID(),
    title: deriveTitle(input.concept),
    concept: input.concept,
    requestedDurationSeconds: input.requestedDurationSeconds,
    segmentSeconds: seg.segmentSeconds,
    segmentCount: seg.segmentCount,
    generatedDurationSeconds: seg.generatedDurationSeconds,
    finalTrimSeconds: seg.finalTrimSeconds,
    aspectRatio: input.aspectRatio,
    ...keyframes,
    style: input.style,
    tone: input.tone,
    audience: input.audience,
    creativeMode: input.creativeMode,
    narrationRequired: input.narrationRequired,
    dialogueRequired: input.dialogueRequired,
    dialogueDepth: input.dialogueDepth,
    musicRequired: input.musicRequired,
    sfxRequired: input.sfxRequired,
    generationMode: input.generationMode,
    qcEnabled: input.qcEnabled,
    modelStrategy: input.modelStrategy,
    // A new project starts on the app-wide defaults; an existing one is never
    // moved, so changing them cannot reach back into work already under way.
    imageModel: inherited.imageModel,
    videoModel: inherited.videoModel,
    ...(inherited.imageStepsByModel ? { imageStepsByModel: inherited.imageStepsByModel } : {}),
    ...(inherited.videoSteps ? { videoSteps: inherited.videoSteps } : {}),
    ...(inherited.loras?.image.length || inherited.loras?.video.length
      ? { loras: inherited.loras }
      : {}),
    useCharacterLibrary: input.useCharacterLibrary,
    characterIds: input.useCharacterLibrary ? input.characterIds : [],
    useCharacterReferenceImages: input.useCharacterReferenceImages,
    characterWardrobe: input.useCharacterLibrary ? input.characterWardrobe : {},
    sceneContinuity: input.sceneContinuity,
    endFrameReferences: input.endFrameReferences,
    ...(input.climax ? { climax: input.climax } : {}),
    ...(input.aftermathScenes !== undefined ? { aftermathScenes: input.aftermathScenes } : {}),
    physicalChecks: input.physicalChecks,
    status: "draft",
    createdAt: now,
    updatedAt: now,
  };

  await repository.create({
    project,
    conceptOrigin: conceptOriginFor(input.typedConcept ?? input.concept, now),
  });
  logEvent("project.created", {
    id: project.id,
    segmentCount: seg.segmentCount,
    segmentSeconds: seg.segmentSeconds,
    imageLoras: project.loras?.image.length ?? 0,
    videoLoras: project.loras?.video.length ?? 0,
  });
  return project;
}

/**
 * Change the WanGP model pins for a project.
 *
 * Only future generations are affected, so this stays editable at any point in
 * the lifecycle. Passing null clears a pin and returns the project to automatic
 * selection. An empty string is treated as null so a "use automatic" option in
 * a <select> needs no special casing.
 */
/**
 * Apply a new clip length to the project's segmentation.
 *
 * Before a storyboard exists the scene count is re-derived from the requested
 * runtime, because nothing has been planned yet. Once scenes exist they carry
 * prompts, seeds and media, so the count is held and the piece simply runs
 * shorter or longer — re-deriving it would orphan finished work.
 */
function resegment(record: ProjectRecord, seconds: number | undefined): Partial<Project> {
  if (seconds === undefined || seconds === record.project.segmentSeconds) return {};

  if (!record.storyboard) {
    const seg = computeSegmentation(record.project.requestedDurationSeconds, seconds);
    return {
      segmentSeconds: seg.segmentSeconds,
      segmentCount: seg.segmentCount,
      generatedDurationSeconds: seg.generatedDurationSeconds,
      finalTrimSeconds: seg.finalTrimSeconds,
    };
  }

  const generated = record.project.segmentCount * seconds;
  return {
    segmentSeconds: seconds,
    generatedDurationSeconds: generated,
    finalTrimSeconds: Math.max(0, generated - record.project.requestedDurationSeconds),
  };
}

/** Hold every planned scene to a new clip length. */
function retimeScenes(storyboard: StoryboardSnapshot, seconds: number): StoryboardSnapshot {
  return {
    ...storyboard,
    scenes: storyboard.scenes.map((scene) => ({
      ...scene,
      targetDurationSeconds: seconds,
      // A trim longer than the clip it trims is meaningless.
      trimAtEndSeconds:
        scene.trimAtEndSeconds === undefined
          ? undefined
          : Math.min(scene.trimAtEndSeconds, seconds),
    })),
  };
}

/**
 * One model's Guidance (CFG) write. A value is checked against what that model
 * publishes when WanGP can be asked, so a model with no CFG setting, or a value
 * outside its range, is refused while the user is still on the screen. With
 * WanGP unreachable it is stored, and checked again at render.
 */
async function applyImageGuidancePatch(
  current: Record<string, number> | undefined,
  change: { modelType: string; guidance: number | null } | undefined,
): Promise<Record<string, number> | undefined> {
  if (!change) return current;
  const next = { ...current };
  if (change.guidance === null) {
    delete next[change.modelType];
  } else {
    let schema: WangpModelSchema | undefined;
    try {
      schema = await getWangpClient().getModelSchema(change.modelType);
    } catch {
      schema = undefined;
    }
    if (schema) {
      if (!schema.fields.some((field) => field.name === "guidance_scale")) {
        throw new ValidationError(`Model ${change.modelType} has no Guidance (CFG) setting.`);
      }
      const outOfRange = guidanceRangeError(schema, change.guidance);
      if (outOfRange) throw new ValidationError(outOfRange);
    }
    next[change.modelType] = change.guidance;
  }
  return Object.keys(next).length ? next : undefined;
}

/**
 * One image model's accelerator profile write (SPEC-016). The id is checked
 * against the profiles WanGP lists for that model, so a profile the model does
 * not offer is refused on the screen rather than at render. With WanGP
 * unreachable it is stored, and checked again at render.
 */
async function applyImageAcceleratorProfilePatch(
  current: Record<string, string> | undefined,
  change: { modelType: string; profileId: string | null } | undefined,
): Promise<Record<string, string> | undefined> {
  if (!change) return current;
  const next = { ...current };
  if (change.profileId === null) {
    delete next[change.modelType];
  } else {
    let offered: { id: string }[] | undefined;
    try {
      offered = (await getWangpClient().listAcceleratorProfiles?.(change.modelType)) ?? [];
    } catch {
      offered = undefined;
    }
    if (offered && !offered.some((profile) => profile.id === change.profileId)) {
      throw new ValidationError(
        `The accelerator profile "${profileName(change.profileId)}" is not offered for ${change.modelType}.`,
      );
    }
    next[change.modelType] = change.profileId;
  }
  return Object.keys(next).length ? next : undefined;
}

/**
 * The clip preset after a settings write.
 *
 * Clips never render at Native (SPEC-014 M5), and an absent clip preset means
 * "follow the keyframes". So choosing Native keyframes with no clip preset of
 * its own pins the clips to the keyframe preset they followed until now, and
 * they render exactly as before. A stray stored `native` (no clip preset can
 * hold one) pins them to High, as `frameOf` would.
 */
function videoPresetAfter(
  project: ProjectRecord["project"],
  patch: { resolutionPreset?: KeyframeResolutionPreset; videoResolutionPreset?: ResolutionPreset },
): ResolutionPreset | undefined {
  const current = patch.videoResolutionPreset ?? project.videoResolutionPreset;
  if (current || patch.resolutionPreset !== "native") return current;
  return project.resolutionPreset === "native" ? "high" : project.resolutionPreset;
}

export async function updateProjectModels(id: string, raw: unknown): Promise<ProjectRecord> {
  const patch = updateProjectModelsSchema.parse(raw);
  const record = await getProjectRecord(id);

  const resolve = (next: string | null | undefined, current: string | undefined) => {
    if (next === undefined) return current;
    return next === null || next === "" ? undefined : next;
  };

  // Null clears an override and hands the decision back to `resolveSteps`.
  const resolveSteps = (next: number | null | undefined, current: number | undefined) =>
    next === undefined ? current : (next ?? undefined);

  const imageModel = resolve(patch.imageModel, record.project.imageModel);
  const videoModel = resolve(patch.videoModel, record.project.videoModel);
  const modelsChanged =
    imageModel !== record.project.imageModel || videoModel !== record.project.videoModel;

  /**
   * A LoRA is only meaningful for the model it was trained against, so a
   * selection has to be checked whenever it — or the model under it — changes.
   *
   * The two cases are handled differently on purpose. An explicit selection is
   * validated strictly: the user is choosing right now, so an unknown name is
   * an actionable error. A selection that merely got stranded by a model change
   * is pruned instead, because refusing the model change over it would be
   * backwards.
   */
  const currentLoras = record.project.loras;
  let loras = patch.loras ?? currentLoras;
  if (patch.loras) {
    loras = await validateSelectionSet(patch.loras, await resolvePinnedModels({ imageModel, videoModel }));
  } else if (modelsChanged && (currentLoras?.image.length || currentLoras?.video.length)) {
    loras = await pruneSelectionSet(
      currentLoras,
      await resolvePinnedModels({ imageModel, videoModel }),
      { projectId: id },
    );
  }

  const updated: ProjectRecord = {
    ...record,
    project: {
      ...record.project,
      audience: patch.audience ?? record.project.audience,
      tone: patch.tone ?? record.project.tone,
      style: patch.style ?? record.project.style,
      imageModel,
      videoModel,
      // Counts are per model (SPEC-014 D1); a pre-3.42 single count was folded
      // into the map when the record loaded.
      ...applyImageStepsPatch(record.project, patch),
      imageGuidanceByModel: await applyImageGuidancePatch(
        record.project.imageGuidanceByModel,
        patch.imageGuidanceFor,
      ),
      imageAcceleratorProfiles: await applyImageAcceleratorProfilePatch(
        record.project.imageAcceleratorProfiles,
        patch.imageAcceleratorProfileFor,
      ),
      videoSteps: resolveSteps(patch.videoSteps, record.project.videoSteps),
      // A profile belongs to the model it was listed for, so a new video pin
      // drops it unless this same patch chooses one.
      videoAcceleratorProfile:
        patch.videoAcceleratorProfile !== undefined
          ? (patch.videoAcceleratorProfile ?? undefined)
          : videoModel !== record.project.videoModel
            ? undefined
            : record.project.videoAcceleratorProfile,
      referenceCompression: patch.referenceCompression ?? record.project.referenceCompression,
      generationMode: patch.generationMode ?? record.project.generationMode,
      qcEnabled: patch.qcEnabled ?? record.project.qcEnabled,
      dialogueDepth: patch.dialogueDepth ?? record.project.dialogueDepth,
      sceneCheckDepth: patch.sceneCheckDepth ?? record.project.sceneCheckDepth,
      checkFirst: patch.checkFirst ?? record.project.checkFirst,
      keyframeCheck: patch.keyframeCheck ?? record.project.keyframeCheck,
      physicalChecks: patch.physicalChecks ?? record.project.physicalChecks,
      physicalFixes: patch.physicalFixes ?? record.project.physicalFixes,
      resolutionPreset: patch.resolutionPreset ?? record.project.resolutionPreset,
      videoResolutionPreset: videoPresetAfter(record.project, patch),
      videoTier: patch.videoTier ?? record.project.videoTier,
      ...resegment(record, patch.segmentSeconds),
      sceneContinuity: patch.sceneContinuity ?? record.project.sceneContinuity,
      characterWardrobe: patch.characterWardrobe ?? record.project.characterWardrobe,
      useCharacterReferenceImages:
        patch.useCharacterReferenceImages ?? record.project.useCharacterReferenceImages,
      videoCharacterReferences:
        patch.videoCharacterReferences ?? record.project.videoCharacterReferences,
      videoReferencesPerCharacter:
        patch.videoReferencesPerCharacter ?? record.project.videoReferencesPerCharacter,
      endFrameReferences: patch.endFrameReferences ?? record.project.endFrameReferences,
      // Null and blank both clear, so the field can be emptied from a text box.
      climax:
        patch.climax === undefined ? record.project.climax : patch.climax?.trim() || undefined,
      aftermathScenes:
        patch.aftermathScenes === undefined
          ? record.project.aftermathScenes
          : (patch.aftermathScenes ?? undefined),
      loras,
      sceneLoras: pruneSceneLoras(
        patch.sceneLoras ?? record.project.sceneLoras,
        (record.storyboard?.scenes ?? []).map((scene) => scene.id),
      ),
      updatedAt: new Date().toISOString(),
    },
    ...(patch.segmentSeconds !== undefined && record.storyboard
      ? { storyboard: retimeScenes(record.storyboard, patch.segmentSeconds) }
      : {}),
    history: appendHistory(record, "project.models_updated"),
  };

  await repository.update(id, updated);
  logEvent("project.updated", {
    id,
    change: "models",
    imageModel: updated.project.imageModel ?? "auto",
    videoModel: updated.project.videoModel ?? "auto",
    sceneContinuity: updated.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY,
  });
  return updated;
}

/**
 * Rename a project.
 *
 * The title is only ever a label — it is derived from the concept at creation
 * and read by nothing downstream — so this is a pure metadata edit with no
 * regeneration consequences.
 */
export async function renameProject(id: string, raw: unknown): Promise<ProjectRecord> {
  const { title } = renameProjectSchema.parse(raw);
  const record = await getProjectRecord(id);

  const updated: ProjectRecord = {
    ...record,
    project: { ...record.project, title, updatedAt: new Date().toISOString() },
    history: appendHistory(record, "project.renamed", title),
  };
  await repository.update(id, updated);
  logEvent("project.updated", { id, change: "title" });
  return updated;
}

/**
 * Copy a project's plan, without its renders.
 *
 * The point of a copy is to re-run the same story against different models,
 * LoRAs or continuity settings, so everything that describes *intent* comes
 * across — settings, variants, the canvas plans, the storyboard and its prompts
 * — while everything that is the *result* of a render does not. Carrying
 * attempts over would attach one project's media to another and make the
 * assembled cut of the copy indistinguishable from the original's.
 *
 * Scene ids embed the project id, so they are remapped, and every map keyed by
 * scene id is rewritten to match. A stale key here would silently strand a
 * scene's pinned seed or LoRA override.
 */
export async function duplicateProject(id: string): Promise<Project> {
  const source = await getProjectRecord(id);
  const now = new Date().toISOString();
  const newId = randomUUID();

  const { sceneIdMap, remap } = sceneIdRemapper(source, newId);

  // Concept images live in a folder keyed by project id, so the copy needs its
  // own bytes. Anything missing from disk drops out of the list rather than
  // leaving the copy pointing at files it does not have.
  const conceptImages = await copyConceptImages(id, newId, source.project.conceptImages ?? []);

  const project: Project = {
    ...source.project,
    id: newId,
    title: copyTitle(source.project.title),
    conceptImages: conceptImages.length ? conceptImages : undefined,
    // Seeds carry over so the copy renders the same images unless something is
    // deliberately changed — which is the whole point of comparing two runs.
    sceneSeeds: remap(source.project.sceneSeeds),
    sceneLoras: remap(source.project.sceneLoras),
    // Trims belong to takes, and the copy has none of the original's renders.
    sceneTrims: undefined,
    sceneEndFrameRefs: remap(source.project.sceneEndFrameRefs),
    wardrobeChanges: remap(source.project.wardrobeChanges),
    status: source.storyboard ? "storyboard_ready" : "draft",
    createdAt: now,
    updatedAt: now,
  };

  const record: ProjectRecord = {
    project,
    variants: source.variants,
    selectedVariantId: source.selectedVariantId,
    worldBible: source.worldBible,
    conceptVisuals: source.conceptVisuals,
    // Same concept, so the same words were typed and the same requirements hold.
    conceptOrigin: source.conceptOrigin,
    conceptContract: source.conceptContract,
    directorialPlan: source.directorialPlan,
    cinematographyPlan: source.cinematographyPlan,
    artDirectionPlan: source.artDirectionPlan,
    storyboard: source.storyboard
      ? {
          ...source.storyboard,
          scenes: source.storyboard.scenes.map((scene) => ({
            ...scene,
            id: sceneIdMap.get(scene.id) ?? scene.id,
            projectId: newId,
            status: "planned",
          })),
        }
      : undefined,
    // The copy has the same cards, hand corrections included.
    sceneStates: remap(source.sceneStates),
    poseReviews: remap(source.poseReviews),
    history: [{ at: now, action: "project.copied", detail: source.project.title }],
  };

  await repository.create(record);
  logEvent("project.created", {
    id: newId,
    copiedFrom: id,
    segmentCount: project.segmentCount,
    segmentSeconds: project.segmentSeconds,
  });
  return project;
}

/**
 * Scene ids embed the project id, so a new project id means rewriting every
 * map keyed by them — seeds, per-scene LoRAs and attempts all break silently
 * otherwise, because a stale key simply never matches.
 */
function sceneIdRemapper(record: ProjectRecord, newId: string) {
  const sceneIdMap = new Map<string, string>();
  for (const scene of record.storyboard?.scenes ?? []) {
    sceneIdMap.set(scene.id, `${newId}-scene-${String(scene.sceneNumber).padStart(3, "0")}`);
  }
  const remap = <T>(map: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (!map) return undefined;
    const next: Record<string, T> = {};
    for (const [sceneId, value] of Object.entries(map)) {
      const mapped = sceneIdMap.get(sceneId);
      if (mapped) next[mapped] = value;
    }
    return Object.keys(next).length ? next : undefined;
  };
  return { sceneIdMap, remap };
}

/** What an import recovered, and what it could not. */
export type ImportOutcome = {
  project: Project;
  /** Which file shape was recognised. */
  source: "record" | "storyboard_export";
  /** Canvas plans absent from the file. A storyboard export never carries any. */
  missingPlans: string[];
  /** Attempts kept, and how many of their media files are no longer on disk. */
  attempts: number;
  missingMedia: number;
};

const PLAN_LABELS = {
  worldBible: "World Builder",
  directorialPlan: "Director",
  cinematographyPlan: "Cinematographer",
  artDirectionPlan: "Art Director",
} as const;

/**
 * Rebuild a project from a file the app exported, or from its own record.
 *
 * Always creates a new project rather than overwriting one, so an import can
 * never destroy work — the cost is a duplicate if the same file is imported
 * twice, which is cheap and obvious.
 *
 * Two shapes are accepted. `project.json` is the complete record and restores
 * everything. `storyboard.json` is the export, which carries the project,
 * brief, visual bible and scenes but no canvas plans, variants, attempts or
 * history — so what it cannot restore is reported rather than left to be
 * discovered later on a render that quietly lost its direction.
 */
export async function importProject(raw: unknown): Promise<ImportOutcome> {
  // Export first, and not by preference: `projectRecordSchema` requires only
  // `project` and ignores unknown keys, so an export parses as a record and
  // loses its brief, bible and every scene without complaining. A record has
  // no top-level `brief` or `scenes`, so it cannot match the export shape.
  const asExport = storyboardExportSchema.safeParse(raw);
  const asRecord = asExport.success ? null : projectRecordSchema.safeParse(raw);
  if (!asExport.success && !asRecord?.success) {
    throw new ValidationError(
      "Not a StoryForgeAI project file. Expected a project.json record or a storyboard.json export.",
    );
  }

  const now = new Date().toISOString();
  const newId = randomUUID();
  const source: ProjectRecord = asExport.success
    ? {
        project: asExport.data.project,
        storyboard: {
          brief: asExport.data.brief,
          visualBible: asExport.data.visualBible,
          scenes: asExport.data.scenes,
        },
      }
    : asRecord!.data!;

  const { sceneIdMap, remap } = sceneIdRemapper(source, newId);
  const taken = new Set((await repository.list()).map((r) => r.project.title));
  const project: Project = {
    // An export from before 3.42 may carry one step count for any model.
    ...normaliseLoadedProject(source.project, newId),
    id: newId,
    title: restoredTitle(source.project.title, taken),
    // An export carries JSON, not image bytes, so the concept images cannot come
    // with it. Keeping the names would leave every thumbnail broken and the
    // Concept Reader reading nothing; the written reading in `conceptVisuals`
    // does survive, which is the part the pipeline actually uses.
    conceptImages: undefined,
    sceneSeeds: remap(source.project.sceneSeeds),
    sceneLoras: remap(source.project.sceneLoras),
    sceneTrims: remap(source.project.sceneTrims),
    sceneEndFrameRefs: remap(source.project.sceneEndFrameRefs),
    wardrobeChanges: remap(source.project.wardrobeChanges),
    createdAt: now,
    updatedAt: now,
  };

  const attempts = remap(source.attempts);
  const attemptCount = Object.values(attempts ?? {}).reduce((n, list) => n + list.length, 0);
  const missingMedia = await countMissingMedia(attempts);

  const missingPlans = Object.entries(PLAN_LABELS)
    .filter(([key]) => !source[key as keyof typeof PLAN_LABELS])
    .map(([, label]) => label);

  const record: ProjectRecord = {
    ...source,
    project,
    attempts,
    previews: undefined,
    sceneStates: remap(source.sceneStates),
    poseReviews: remap(source.poseReviews),
    // Each names its scenes by the ids they had before.
    poseFixes: undefined,
    // The report names frames by label, and no frame travelled with the export.
    // Carrying it over would attribute findings to renders that are not here.
    conceptFidelity: undefined,
    storyboard: source.storyboard
      ? {
          ...source.storyboard,
          scenes: source.storyboard.scenes.map((scene) => ({
            ...scene,
            id: sceneIdMap.get(scene.id) ?? scene.id,
            projectId: newId,
          })),
        }
      : undefined,
    history: [
      ...(source.history ?? []),
      {
        at: now,
        action: "project.imported",
        detail: asExport.success ? "storyboard export" : "full record",
      },
    ],
  };

  await repository.create(record);
  logEvent("project.imported", {
    id: newId,
    source: asExport.success ? "storyboard_export" : "record",
    scenes: record.storyboard?.scenes.length ?? 0,
    missingPlans: missingPlans.length,
    missingMedia,
  });

  return {
    project,
    source: asExport.success ? "storyboard_export" : "record",
    missingPlans,
    attempts: attemptCount,
    missingMedia,
  };
}

/**
 * Media is purged with a project by default, so a restore usually points at
 * files that are gone. They are counted rather than stripped: dropping a
 * reference the user could still recover by hand would be the destructive
 * choice, and an import should never be that.
 */
async function countMissingMedia(
  attempts: Record<string, SceneAttempt[]> | undefined,
): Promise<number> {
  const paths = Object.values(attempts ?? {})
    .flat()
    .flatMap((a) => [a.startImagePath, a.endImagePath, a.videoPath, a.audioPath])
    .filter((p): p is string => Boolean(p));
  if (!paths.length) return 0;

  const checks = await Promise.all(
    paths.map(async (p): Promise<number> => {
      try {
        await access(p);
        return 0;
      } catch {
        return 1;
      }
    }),
  );
  return checks.reduce((a, b) => a + b, 0);
}

/** "Name" → "Name (restored)", counting up rather than colliding with itself. */
function restoredTitle(title: string, taken: ReadonlySet<string>): string {
  const base = /^(.*) \(restored(?: \d+)?\)$/.exec(title)?.[1] ?? title;
  let candidate = `${base} (restored)`;
  for (let n = 2; taken.has(candidate); n += 1) candidate = `${base} (restored ${n})`;
  return candidate;
}

/** "Name" → "Name (copy)", "Name (copy)" → "Name (copy 2)". */
function copyTitle(title: string): string {
  const match = /^(.*) \(copy(?: (\d+))?\)$/.exec(title);
  if (!match) return `${title} (copy)`;
  return `${match[1]} (copy ${Number(match[2] ?? 1) + 1})`;
}

/**
 * What state a project is actually in, worked out from what it holds.
 *
 * `project.status` is written at three points and never reconciled: media
 * generation sets it to `generating` and nothing ever sets it back, so a
 * finished project reads as still running for the rest of its life. Deriving it
 * from the record cannot drift, because there is nothing to keep in step.
 */
export function derivedStatus(record: ProjectRecord, generating: boolean): ProjectStatus {
  if (record.project.status === "failed") return "failed";
  if (record.assembly) return "assembled";
  const scenes = record.storyboard?.scenes ?? [];
  if (!scenes.length) return "draft";
  if (generating) return "generating";

  const attemptsFor = (id: string) => record.attempts?.[id] ?? [];
  const withMedia = scenes.filter((s) => attemptsFor(s.id).length > 0);
  if (!withMedia.length) return "storyboard_ready";
  if (scenes.every((s) => attemptsFor(s.id).some((a) => a.approved))) return "approved";
  return "needs_review";
}

export async function listProjects(): Promise<Project[]> {
  const records = await repository.list();
  // Lazily imported: the scene queue reads projects back through this module.
  const { getQueue } = await import("@/lib/services/scene-queue");
  return records.map((r) => ({
    ...r.project,
    status: derivedStatus(r, getQueue(r.project.id).active),
  }));
}

export async function getProjectRecord(id: string): Promise<ProjectRecord> {
  const record = await repository.get(id);
  if (!record) throw new NotFoundError(`Project ${id} not found`);
  // The file store normalises as it reads; the in-memory one never reads a file.
  return normaliseLoadedRecord(record);
}

export async function generateStoryboard(
  id: string,
  onProgress?: ProgressReporter,
): Promise<ProjectRecord> {
  return trackAgentRun(id, "storyboard", "Storyboard Artist", async (tracked) => {
    const reporting: ProgressReporter = (progress) => { tracked.onProgress(progress); onProgress?.(progress); };
    const record = await withConceptVisuals(await getProjectRecord(id));
    const selectedVariant = record.variants?.find((v) => v.id === record.selectedVariantId);
    // Read the cast at generation time rather than at creation time, so editing a
    // character in the library and regenerating picks up the new description.
    const cast = await resolveProjectCast(record.project);
    // Whichever canvas plans have been generated and approved steer the pipeline.
    // Each is optional: the canvas agents run on demand, so a project may have
    // none, some, or all of them.
    const plans = {
      worldBible: record.worldBible,
      directorialPlan: record.directorialPlan,
      cinematographyPlan: record.cinematographyPlan,
      artDirectionPlan: record.artDirectionPlan,
    };
    let freshStoryPlan: StoryPlan | undefined;
    let freshWardrobe: Record<string, WardrobeChange[]> | undefined;
    let freshBinding: RequirementBinding | undefined;
    let freshStates: SceneStates | undefined;
    let freshPoses: { reviews: PoseReviews; fixes: PoseFix[] } | undefined;
    const executions: ArtifactExecution[] = [];
    const correlationId = randomUUID();
    const snapshot = await runStoryboardOrchestrator(record.project, {
      selectedVariant,
      cast,
      plans,
      contract: record.conceptContract,
      // Withheld when the stored arc came from the builder, so the orchestrator
      // writes a real one rather than building 24 cards on template beats.
      storyPlan: storyPlanNeedsWriting(record, Boolean(getPlanningProvider()))
        ? undefined
        : record.storyPlan,
      conceptVisuals: record.conceptVisuals,
      correlationId,
      onExecution: (execution) => executions.push(execution),
      onProgress: reporting,
      onStoryPlan: (plan) => {
        freshStoryPlan = plan;
      },
      onWardrobeChanges: (changes) => {
        freshWardrobe = changes;
      },
      onRequirementBinding: (binding) => {
        freshBinding = binding;
      },
      onSceneStates: (states) => {
        freshStates = states;
      },
      onPoses: (poses) => {
        freshPoses = poses;
      },
    });
    const updated: ProjectRecord = {
      ...record,
      project: {
        ...record.project,
        status: "storyboard_ready",
        updatedAt: new Date().toISOString(),
        ...(freshWardrobe ? { wardrobeChanges: freshWardrobe } : {}),
      },
      storyPlan: freshStoryPlan ?? record.storyPlan,
      storyboard: snapshot,
      ...(freshBinding && record.conceptContract
        ? { conceptContract: { ...record.conceptContract, binding: freshBinding } }
        : {}),
      // Replaced whole, corrections and all: the cards they described are gone.
      sceneStates: freshStates,
      poseReviews: freshPoses?.reviews,
      poseFixes: freshPoses?.fixes.length ? freshPoses.fixes : undefined,
      // Same write as the artifact: the repository renames a whole record into
      // place, so provenance cannot be committed without what it describes.
      executions: withExecutions(record.executions, executions),
      history: appendHistory(record, "storyboard.generated", selectedVariant?.name),
    };
    await repository.update(id, updated);
    // Before anything renders from the new prompts.
    const checked = await checkPosesWritten(updated, { onProgress: reporting, run: tracked });
    await autoStartMedia(checked);
    return checked;
  });
}

/** Check the prompts just written for poses nobody could hold. Loaded here: the service reads projects back through this module. */
export async function checkPosesWritten(
  record: ProjectRecord,
  options: {
    sceneIds?: readonly string[];
    passes?: readonly ("image" | "video")[];
    frames?: readonly ("start" | "end")[];
    onProgress?: ProgressReporter;
    /** The run this is the end of. What it wrote is saved, so from here it may be stopped. */
    run?: Pick<RunHandle, "allowStop" | "shouldStop">;
  } = {},
): Promise<ProjectRecord> {
  const { passes, run, ...rest } = options;
  if (!physicalChecksOn(record.project)) return record;
  const { checkWhatWasWritten } = await import("@/lib/services/pose-service");
  run?.allowStop();
  // A clip rewritten on its own leaves the keyframe prompts as somebody last had them.
  return checkWhatWasWritten(record, { ...rest, clipOnly: Boolean(passes && !passes.includes("image")), shouldStop: run?.shouldStop });
}

/**
 * Queue the whole storyboard when the project asked for `full_auto`.
 *
 * This is the only thing that distinguishes full auto from video segments at
 * plan time, and it is what the mode has always claimed to do. Failures are
 * swallowed: the storyboard is generated either way, and the user can still
 * press the button.
 *
 * Imported lazily because the scene queue reads projects back through this
 * module, and a static import would close the cycle.
 */
async function autoStartMedia(record: ProjectRecord): Promise<void> {
  if (!generationStages(record.project.generationMode).autoStart) return;
  // A scheduled storyboard leaves rendering to a Video item (decision D-7), so
  // the media batch cannot start beside whatever the Scheduler runs next.
  if (schedulerSuppressesAutoStart(record.project.id)) return;
  try {
    const { enqueueProjectScenes } = await import("@/lib/services/scene-queue");
    const queued = await enqueueProjectScenes(record.project.id);
    logEvent("scene_queue.enqueued", {
      projectId: record.project.id,
      scenes: queued.length,
      trigger: "full_auto",
    });
  } catch {
    // Best effort. The storyboard is already saved and the button still works.
  }
}

export async function generateVariants(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "variants", "Variant Explorer", async () => {
    const record = await withConceptVisuals(await getProjectRecord(id));
    const provider = getPlanningProvider();
    const run = executionRun();
    const variants = await variantExplorerAgent(record.project, provider, {
      onExecution: run.onExecution,
      correlationId: run.correlationId,
      conceptVisuals: record.conceptVisuals,
    });
    const updated: ProjectRecord = {
      ...record,
      variants,
      selectedVariantId: undefined,
      executions: withExecutions(record.executions, run.executions),
      history: appendHistory(record, "variants.generated", `${variants.length} directions`),
    };
    await repository.update(id, updated);
    logEvent("agent.run", { projectId: id, agent: "variant_explorer", count: variants.length });
    return updated;
  });
}

export async function selectVariant(id: string, variantId: string): Promise<ProjectRecord> {
  const record = await getProjectRecord(id);
  const variants = record.variants ?? [];
  const target = variants.find((v) => v.id === variantId);
  if (!target) throw new NotFoundError(`Variant ${variantId} not found`);
  const updated: ProjectRecord = {
    ...record,
    variants: variants.map((v) => ({ ...v, selected: v.id === variantId })),
    selectedVariantId: variantId,
    history: appendHistory(record, "variant.selected", target.name),
  };
  await repository.update(id, updated);
  return updated;
}

/**
 * Hand-edit a scene's prompts.
 *
 * The scene prompts are what is actually sent to WanGP, so being able to correct
 * them without regenerating the whole storyboard is the difference between
 * nudging one shot and rewriting the project. Edits are written into the
 * storyboard snapshot rather than held beside it, which keeps the invariant that
 * the Prompts panel shows exactly what will be generated.
 *
 * Regenerating the storyboard replaces them, which is why the UI says so.
 */
export async function updateSceneFraming(
  id: string,
  sceneId: string,
  raw: unknown,
): Promise<ProjectRecord> {
  const { endFrameReference, ...scenePatch } = sceneFramingPatchSchema.parse(raw);
  const record = await getProjectRecord(id);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before editing framing");

  const scene = record.storyboard.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);

  const updated: ProjectRecord = {
    ...record,
    storyboard: {
      ...record.storyboard,
      scenes: record.storyboard.scenes.map((s) => (s.id === sceneId ? { ...s, ...scenePatch } : s)),
    },
    project: {
      ...record.project,
      sceneEndFrameRefs: withEndFrameRef(
        record.project.sceneEndFrameRefs,
        sceneId,
        endFrameReference,
      ),
      updatedAt: new Date().toISOString(),
    },
    history: appendHistory(record, "scene.framing_edited", `Scene ${scene.sceneNumber}`),
  };

  await repository.update(id, updated);
  logEvent("project.updated", { id, change: "scene_framing", sceneId });
  return updated;
}

/** Referencing the start frame is the default, so it is stored as an absent key. */
function withEndFrameRef(
  current: Record<string, boolean> | undefined,
  sceneId: string,
  value: boolean | undefined,
): Record<string, boolean> | undefined {
  if (value === undefined) return current;
  const next = { ...(current ?? {}) };
  if (value) delete next[sceneId];
  else next[sceneId] = false;
  return Object.keys(next).length ? next : undefined;
}

export async function updateScenePrompts(
  id: string,
  sceneId: string,
  raw: unknown,
  /** Optional preview guard, checked against the latest record immediately before saving. */
  assertCurrent?: (record: ProjectRecord, cast: readonly Character[]) => void,
): Promise<ProjectRecord> {
  const patch = scenePromptsPatchSchema.parse(raw);
  for (const field of ["startFramePrompt", "endFramePrompt", "endFrameEditPrompt"] as const) {
    if (patch[field] !== undefined && hasFiboVgl(patch[field])) parseFiboPrompt(patch[field]);
  }
  const record = await getProjectRecord(id);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before editing prompts");

  const scene = record.storyboard.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);
  const cast = await resolveProjectCast(record.project);
  if (assertCurrent) assertCurrent(await getProjectRecord(id), cast);
  const withWarnings = (s: Scene): Scene => ({
    ...s,
    prompts: {
      ...s.prompts,
      promptWarnings: storedPromptWarnings(s, storedSceneImageContext(
        record.project, s, cast, record.storyboard!.visualBible, record.storyboard!.scenes, record.conceptContract,
        undefined, record.sceneStates,
      )),
    },
  });
  const patched = withWarnings({ ...scene, prompts: applyScenePromptsPatch(scene.prompts, patch) });
  // The next scene opens on this one's end frame, so its opening follows an edit.
  const { scenes, carried } = carryEndFramesForward(
    record.project,
    record.storyboard.scenes,
    record.storyboard.scenes.map((s) => (s.id === sceneId ? patched : s)),
  );
  const carriedTo = scenes.filter((s) => carried.includes(s.id));

  const updated: ProjectRecord = {
    ...record,
    storyboard: {
      ...record.storyboard,
      scenes: scenes.map((s) => (carried.includes(s.id) ? withWarnings(s) : s)),
    },
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(
      record,
      "scene.prompts_edited",
      `Scene ${scene.sceneNumber}${carriedTo.length ? `; opening of scene ${carriedTo[0]!.sceneNumber} follows it` : ""}`,
    ),
  };

  await repository.update(id, updated);
  logEvent("project.updated", { id, change: "scene_prompts", sceneId, carriedTo: carried });
  return updated;
}

/**
 * Rewrite stored negative prompts as term lists.
 *
 * Every prompt written before the sampler's reading of a negative prompt was
 * understood carries prose negation — "no watermarks, no distorted anatomy" —
 * where a weighted term list belongs. The render path normalises this anyway,
 * so this changes no output; what it changes is that the prompt panel now shows
 * what is actually sent. Purely mechanical: terms are stripped of their
 * negation and de-duplicated, never reworded, and no model is consulted.
 */
export async function repairNegativePrompts(id: string): Promise<{
  record: ProjectRecord;
  changed: number;
  castScenes: number;
}> {
  const record = await getProjectRecord(id);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before repairing prompts");

  const cast = await resolveProjectCast(record.project);
  const timeline = wardrobeTimeline(record.project, record.storyboard.scenes, cast, record.storyboard.visualBible);

  let changed = 0;
  let castScenes = 0;
  const scenes = record.storyboard.scenes.map((scene) => {
    const imageNegativePrompt = normaliseNegative(scene.prompts.imageNegativePrompt);
    const videoNegativePrompt = normaliseNegative(scene.prompts.videoNegativePrompt);

    const sceneCast = charactersInScene(scene, cast);
    const wardrobe = timeline.get(scene.id);
    const { startFramePrompt, endFramePrompt, videoPromptSegment } = rebuiltPrompts(
      scene,
      cast,
      wardrobe,
      record.storyboard!.visualBible,
    );

    const negativesStale =
      imageNegativePrompt !== scene.prompts.imageNegativePrompt ||
      videoNegativePrompt !== scene.prompts.videoNegativePrompt;
    const castStale =
      startFramePrompt !== scene.prompts.startFramePrompt ||
      endFramePrompt !== scene.prompts.endFramePrompt ||
      videoPromptSegment !== scene.prompts.videoPromptSegment;

    if (!negativesStale && !castStale) return scene;
    if (negativesStale) changed += 1;
    if (castStale) castScenes += 1;

    return {
      ...scene,
      charactersPresent: sceneCast.map((c) => c.name),
      prompts: applyScenePromptsPatch(scene.prompts, {
        startFramePrompt,
        endFramePrompt,
        videoPromptSegment,
        imageNegativePrompt,
        videoNegativePrompt,
      }),
    };
  });

  if (changed === 0 && castScenes === 0) return { record, changed, castScenes };

  const detail = [
    changed ? `negative prompts ${changed}` : "",
    castScenes ? `cast sheets ${castScenes}` : "",
  ]
    .filter(Boolean)
    .join(", ");

  const updated: ProjectRecord = {
    ...record,
    storyboard: { ...record.storyboard, scenes },
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(record, "scene.prompts_repaired", `Prompts repaired (${detail})`),
  };

  await repository.update(id, updated);
  logEvent("project.updated", {
    id,
    change: "prompts_repaired",
    negatives: changed,
    castSheets: castScenes,
  });
  return { record: updated, changed, castScenes };
}

/**
 * The same repair for the clip prompt, which carries names rather than a sheet.
 */
function withVideoCastClause(
  prompt: string,
  sceneCast: readonly Character[],
  change: string,
): string {
  const markers = [" Character continuity — ", " The start frame fixes how "];
  let body = prompt;
  for (const marker of markers) {
    const cut = body.indexOf(marker);
    if (cut >= 0) body = body.slice(0, cut);
  }
  return `${body}${castContinuityClause(sceneCast, change)}`;
}

/**
 * Correct a scene card by hand.
 *
 * The card is what every prompt is written from, so a card describing the wrong
 * thing cannot be fixed downstream: a prompt agent given "the men's hands are
 * seen" will faithfully write a shot of hands however many times it is asked.
 *
 * `charactersPresent` is recomputed, because adding or removing a name from the
 * card is precisely how someone says who is in the shot.
 */
export async function updateSceneCard(
  id: string,
  sceneId: string,
  raw: unknown,
): Promise<ProjectRecord> {
  const patch = sceneCardPatchSchema.parse(raw);
  const record = await getProjectRecord(id);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before editing a scene");

  const scene = record.storyboard.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);

  const cast = await resolveProjectCast(record.project);
  const edited = {
    ...scene, ...patch,
    frameVisibility: patch.frameVisibility === undefined ? scene.frameVisibility : patch.frameVisibility ?? undefined,
  };
  edited.prompts = {
    ...edited.prompts,
    promptWarnings: storedPromptWarnings(edited, storedSceneImageContext(
      record.project, edited, cast, record.storyboard.visualBible, record.storyboard.scenes, record.conceptContract,
      undefined, record.sceneStates,
    )),
  };

  const updated: ProjectRecord = {
    ...record,
    storyboard: {
      ...record.storyboard,
      scenes: record.storyboard.scenes.map((s) =>
        s.id === sceneId
          ? { ...edited, charactersPresent: charactersInScene(edited, cast).map((c) => c.name) }
          : s,
      ),
    },
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(record, "scene.card_edited", `Scene ${scene.sceneNumber}`),
  };

  await repository.update(id, updated);
  logEvent("project.updated", { id, change: "scene_card", sceneId });
  return updated;
}

/**
 * Read the project's reference images into text.
 *
 * Run on demand rather than as part of the storyboard: the images change far
 * less often than the story does, and a vision pass against a local server is
 * slow enough that repeating it on every regeneration would be felt.
 */
export async function readConceptImages(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "concept_reader", "Concept Reader", async () => {
    const record = await getProjectRecord(id);
    const files = await resolveConceptImageFiles(id, record.project.conceptImages ?? [], "reference");

    // Reading nothing would still produce an artefact — a "visual reference"
    // derived from no visuals, which is worse than not having one.
    if (files.length === 0) {
      throw new ValidationError("Add at least one reference image before reading them.");
    }

    const conceptVisuals = await conceptReaderAgent(record.project, files, getPlanningProvider());
    const updated: ProjectRecord = {
      ...record,
      conceptVisuals,
      project: { ...record.project, updatedAt: new Date().toISOString() },
      history: appendHistory(record, "concept_visuals.generated", `${files.length} references`),
    };

    await repository.update(id, updated);
    return updated;
  });
}

/**
 * Check the project's finished frames against the concept it started from.
 *
 * The result is stored on the record and read by the settings screen. It is
 * never added to an agent payload: see `lib/agents/concept-fidelity.ts` for why
 * describing a render back into the pipeline degrades it.
 */
export async function checkConceptFidelity(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "concept_fidelity", "Concept Fidelity Check", async () => {
    const record = await getProjectRecord(id);
    const files = await resolveConceptImageFiles(id, record.project.conceptImages ?? [], "render");

    if (files.length === 0) {
      throw new ValidationError("Add at least one render before checking it against the concept.");
    }

    const conceptFidelity = await conceptFidelityAgent(
      record.project,
      files.map((file) => file.path),
      getPlanningProvider(),
    );
    const updated: ProjectRecord = {
      ...record,
      conceptFidelity,
      project: { ...record.project, updatedAt: new Date().toISOString() },
      history: appendHistory(
        record,
        "concept_fidelity.checked",
        `${conceptFidelity.findings.length} findings from ${conceptFidelity.images.length} frames`,
      ),
    };

    await repository.update(id, updated);
    return updated;
  });
}

/**
 * Record which concept images a project holds.
 */
export async function saveConceptImages(id: string, images: ConceptImage[]): Promise<ProjectRecord> {
  const record = await getProjectRecord(id);
  const updated: ProjectRecord = {
    ...record,
    project: {
      ...record.project,
      conceptImages: images.length ? images : undefined,
      updatedAt: new Date().toISOString(),
    },
  };
  await repository.update(id, updated);
  return updated;
}

/**
 * Rewrite one scene's prompts, leaving its card and every other scene alone.
 */
export async function regenerateScenePrompts(
  id: string,
  sceneId: string,
  options: PromptRewriteOptions = {},
): Promise<ProjectRecord> {
  return regenerateScenesPrompts(id, [sceneId], options);
}

/**
 * Which prompt passes a rewrite should spend model calls on. Absent means both.
 *
 * `frames` narrows the image pass of a picked-scene rewrite to one keyframe.
 * The image agent writes both frames in one call, so the frame not asked for
 * is put back afterwards; an end frame keeps its edit prompt with it.
 */
export type PromptRewriteOptions = {
  passes?: readonly PromptPass[];
  frames?: readonly ("start" | "end")[];
};

/** "video prompts" reads better in a history line than a bare list. */
function passLabel(passes: readonly PromptPass[] | undefined, frames?: readonly ("start" | "end")[]): string {
  const image = !passes || passes.includes("image");
  const frame = image && frames?.length === 1 ? `${frames[0]} frame prompts` : null;
  if (frame) return passes?.includes("video") || !passes ? `${frame} and video prompts` : frame;
  if (!passes || passes.length !== 1) return "prompts";
  return passes[0] === "image" ? "image prompts" : "video prompts";
}

/** The project as its prompts are to be written from, with an outfit an earlier version misread put right. */
async function recordToRewrite(id: string): Promise<ProjectRecord & { storyboard: NonNullable<ProjectRecord["storyboard"]> }> {
  const record = await getProjectRecord(id);
  const { storyboard } = record;
  if (!storyboard) throw new ValidationError("Generate a storyboard before writing prompts");
  const project = mendInferredUndress(record.project, storyboard.scenes, await resolveProjectCast(record.project));
  if (project !== record.project) logEvent("project.updated", { id, change: "wardrobe_mended" });
  return { ...record, project, storyboard };
}

/**
 * Rewrite the prompts of the scenes named, leaving their cards and every other
 * scene alone.
 *
 * Two model calls per scene rather than the whole storyboard, and nothing else
 * moves — useful when a few shots read badly and regenerating everything would
 * discard the scenes that are fine, along with any hand edits. Taking a list
 * rather than one id is the difference between one review pass and visiting
 * five cards in turn, which is how people end up using the global rewrite and
 * losing the edits they meant to keep.
 *
 * The run still walks every scene: wardrobe carries forward and a seam is
 * matched against the prompt before it, so the scenes ahead of these have to be
 * traversed even though they are not rewritten.
 */
export async function regenerateScenesPrompts(
  id: string,
  sceneIds: readonly string[],
  options: PromptRewriteOptions = {},
): Promise<ProjectRecord> {
  return trackAgentRun(id, "storyboard", "Image & Video Prompt Agents", async (tracked) => {
    const { onProgress } = tracked;
    const record = await recordToRewrite(id);
    if (sceneIds.length === 0) throw new ValidationError("Pick at least one scene to rewrite");
    const targets = sceneIds.map((sceneId) => {
      const scene = record.storyboard!.scenes.find((s) => s.id === sceneId);
      if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);
      return scene;
    });

    const cast = await resolveProjectCast(record.project);
    const existing = Object.fromEntries(
      record.storyboard.scenes.map((s) => [s.id, s.prompts] as const),
    );
    const drafts = record.storyboard.scenes.map(({ prompts: _prompts, ...draft }) => draft);
    // Without this the rewrite is invisible in the record: the scene keeps the
    // provenance of whichever run first wrote it, so the badge on the card and
    // the version the storyboard checks staleness against both describe prompts
    // that no longer exist.
    const run = executionRun();
    const provider = getPlanningProvider();
    const bound = await ensureRequirementBinding(record.conceptContract, drafts, provider, run);
    const physical = await ensureSceneStates(record.project, drafts, record.sceneStates, provider, { ...run, onProgress });
    const imageTarget = await resolveImageRenderTarget(record);

    const rebuilt = await attachScenePrompts(record.project, drafts, provider, {
      cast,
      visualBible: record.storyboard.visualBible,
      plans: {
        worldBible: record.worldBible,
        directorialPlan: record.directorialPlan,
        cinematographyPlan: record.cinematographyPlan,
        artDirectionPlan: record.artDirectionPlan,
      },
      contract: record.conceptContract,
      binding: bound?.binding,
      states: physical?.states,
      only: new Set(sceneIds),
      existing,
      passes: options.passes,
      onExecution: run.onExecution,
      onProgress,
      correlationId: run.correlationId,
      imageTarget,
    });

    const frames = options.frames?.length && (!options.passes || options.passes.includes("image"))
      ? options.frames : undefined;
    const keepStart = Boolean(frames && !frames.includes("start"));
    const keepEnd = Boolean(frames && !frames.includes("end"));
    const narrowed = keepStart || keepEnd
      ? rebuilt.map((s) => {
          if (!sceneIds.includes(s.id)) return s;
          const old = existing[s.id]!;
          return {
            ...s,
            prompts: {
              ...s.prompts,
              ...(keepStart ? { startFramePrompt: old.startFramePrompt } : {}),
              ...(keepEnd ? { endFramePrompt: old.endFramePrompt, endFrameEditPrompt: old.endFrameEditPrompt } : {}),
              // A kept frame was not written for this model, so the scene
              // keeps the stamps it had rather than claiming otherwise.
              imagePromptFamily: old.imagePromptFamily,
              imagePromptCeiling: old.imagePromptCeiling,
            },
          };
        })
      : rebuilt;
    const withWarnings = narrowed === rebuilt ? rebuilt : narrowed.map((s) => sceneIds.includes(s.id)
      ? {
          ...s,
          prompts: {
            ...s.prompts,
            promptWarnings: storedPromptWarnings(s, storedSceneImageContext(
              record.project, s, cast, record.storyboard!.visualBible, narrowed, record.conceptContract,
              imageTarget, physical?.states,
            )),
          },
        }
      : s);

    // A kept scene opening on a rewritten one would otherwise keep describing
    // the ending that was just replaced.
    const carriedForward = carryEndFramesForward(record.project, record.storyboard.scenes, withWarnings);
    const scenes = carriedForward.scenes.map((s) => carriedForward.carried.includes(s.id)
      ? {
          ...s,
          prompts: {
            ...s.prompts,
            promptWarnings: storedPromptWarnings(s, storedSceneImageContext(
              record.project, s, cast, record.storyboard!.visualBible, carriedForward.scenes, record.conceptContract,
              imageTarget, physical?.states,
            )),
          },
        }
      : s);

    // What was said of these prompts was said before a kept frame was put back beside the new one.
    for (const execution of run.executions) {
      const scene = narrowed !== rebuilt && scenes.find((s) => execution.artifact === `${s.id}.image_prompt`);
      if (scene) execution.written = promptsKey("image", scene.prompts);
    }

    const detail = `${passLabel(options.passes, frames)} — ${targets
      .map((s) => `Scene ${s.sceneNumber}`)
      .join(", ")}`;
    const updated: ProjectRecord = {
      ...record,
      storyboard: { ...record.storyboard, scenes },
      conceptContract: contractWithBinding(record.conceptContract, bound),
      ...(physical?.fresh ? { sceneStates: physical.states } : {}),
      executions: withExecutions(record.executions, run.executions),
      project: { ...record.project, updatedAt: new Date().toISOString() },
      history: appendHistory(record, "scene.prompts_rewritten", detail),
    };

    await repository.update(id, updated);
    logEvent("project.updated", {
      id,
      change: "scene_prompts_rewritten",
      sceneIds: [...sceneIds],
      passes: [...(options.passes ?? ["image", "video"])],
      ...(frames ? { frames: [...frames] } : {}),
    });
    return checkPosesWritten(updated, { sceneIds, passes: options.passes, frames, onProgress, run: tracked });
  });
}

/**
 * Rewrite every scene's prompts against the models pinned right now.
 *
 * The per-scene rewrite exists for editing one card. This exists for the case
 * that made it necessary: changing the video model after the storyboard was
 * written leaves every scene phrased for the previous family, and asking
 * someone to visit nine cards in turn is how they end up rendering half a piece
 * with the wrong prompts.
 *
 * That case names only one of the two passes, which is why the pass selection
 * reaches here: a video model change has nothing to say about how a still frame
 * should be described, and rewriting the image prompts alongside it doubles the
 * model calls to replace prompts that were already right.
 */
export async function regenerateAllScenePrompts(
  id: string,
  options: PromptRewriteOptions = {},
): Promise<ProjectRecord> {
  return trackAgentRun(id, "storyboard", "Image & Video Prompt Agents", async (tracked) => {
    const { onProgress } = tracked;
    const record = await recordToRewrite(id);

    const cast = await resolveProjectCast(record.project);
    // Carried through even though every scene is being rewritten: it is what
    // the pass being skipped keeps, and without it that pass would fall back to
    // the deterministic builder.
    const existing = Object.fromEntries(
      record.storyboard.scenes.map((s) => [s.id, s.prompts] as const),
    );
    const drafts = record.storyboard.scenes.map(({ prompts: _prompts, ...draft }) => draft);
    const run = executionRun();
    const provider = getPlanningProvider();
    const bound = await ensureRequirementBinding(record.conceptContract, drafts, provider, run);
    const physical = await ensureSceneStates(record.project, drafts, record.sceneStates, provider, { ...run, onProgress });

    const rebuilt = await attachScenePrompts(record.project, drafts, provider, {
      cast,
      visualBible: record.storyboard.visualBible,
      plans: {
        worldBible: record.worldBible,
        directorialPlan: record.directorialPlan,
        cinematographyPlan: record.cinematographyPlan,
        artDirectionPlan: record.artDirectionPlan,
      },
      contract: record.conceptContract,
      binding: bound?.binding,
      states: physical?.states,
      existing,
      passes: options.passes,
      onExecution: run.onExecution,
      onProgress,
      correlationId: run.correlationId,
      imageTarget: await resolveImageRenderTarget(record),
    });

    const updated: ProjectRecord = {
      ...record,
      storyboard: { ...record.storyboard, scenes: rebuilt },
      conceptContract: contractWithBinding(record.conceptContract, bound),
      ...(physical?.fresh ? { sceneStates: physical.states } : {}),
      executions: withExecutions(record.executions, run.executions),
      project: { ...record.project, updatedAt: new Date().toISOString() },
      history: appendHistory(
        record,
        "scene.prompts_rewritten",
        `All ${rebuilt.length} scenes — ${passLabel(options.passes)}`,
      ),
    };

    await repository.update(id, updated);
    logEvent("project.updated", {
      id,
      change: "all_scene_prompts_rewritten",
      passes: [...(options.passes ?? ["image", "video"])],
    });
    return checkPosesWritten(updated, { passes: options.passes, onProgress, run: tracked });
  });
}

/**
 * Set or clear the costume changes at one scene.
 *
 * A change takes effect from this scene onward, so editing one rewrites what
 * every later scene is wearing. That only reaches a render when the scene's
 * prompts are next written, which the caller is told so it can say so.
 */
export async function updateSceneWardrobe(
  id: string,
  sceneId: string,
  raw: unknown,
): Promise<{ record: ProjectRecord; warning: string | null }> {
  const changes = sceneWardrobeChangesSchema.parse(raw);
  const record = await getProjectRecord(id);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before setting wardrobe");

  const scene = record.storyboard.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);

  const cast = await resolveProjectCast(record.project);
  const known = new Set(cast.map((c) => c.id));
  // Only cast entries are checked; an unnamed subject is free text by design.
  const unknown = changes.find((c) => c.characterId && !known.has(c.characterId));
  if (unknown) {
    throw new ValidationError(`${unknown.characterId} is not in this project's cast`);
  }

  const wardrobeChanges = { ...(record.project.wardrobeChanges ?? {}) };
  if (changes.length) wardrobeChanges[sceneId] = changes;
  else delete wardrobeChanges[sceneId];

  const updated: ProjectRecord = {
    ...record,
    project: { ...record.project, wardrobeChanges, updatedAt: new Date().toISOString() },
    history: appendHistory(record, "scene.wardrobe_changed", `Scene ${scene.sceneNumber}`),
  };

  await repository.update(id, updated);
  logEvent("project.updated", { id, change: "scene_wardrobe", sceneId, changes: changes.length });
  return {
    record: updated,
    warning: continuousTakeWardrobeWarning(record.project, scene.sceneNumber, changes),
  };
}

/**
 * Set the named scenes' present cast to nude, from the storyboard screen's
 * contradiction check.
 *
 * Each scene gets a change point rather than one global edit, because the state
 * carries forward: the earliest scene is the one that matters and the rest are
 * harmless repetitions that keep the intent visible on each card.
 */
export async function markScenesUndressed(
  id: string,
  sceneIds: readonly string[],
): Promise<{ record: ProjectRecord; changed: number }> {
  const record = await getProjectRecord(id);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before setting wardrobe");

  const cast = await resolveProjectCast(record.project);
  const wardrobeChanges = { ...(record.project.wardrobeChanges ?? {}) };
  let changed = 0;

  for (const sceneId of sceneIds) {
    const scene = record.storyboard.scenes.find((s) => s.id === sceneId);
    if (!scene) continue;
    const present = charactersInScene(scene, cast);
    if (present.length === 0) continue;
    // An existing change was set deliberately; this is a bulk convenience.
    if (wardrobeChanges[sceneId]?.length) continue;
    wardrobeChanges[sceneId] = present.map((c) => ({
      characterId: c.id,
      wardrobe: "nude",
      mode: "between" as const,
    }));
    changed += 1;
  }

  if (changed === 0) return { record, changed };

  const updated: ProjectRecord = {
    ...record,
    project: { ...record.project, wardrobeChanges, updatedAt: new Date().toISOString() },
    history: appendHistory(record, "scene.wardrobe_changed", `Set nude (${changed} scenes)`),
  };

  await repository.update(id, updated);
  logEvent("project.updated", { id, change: "scenes_undressed", scenes: changed });
  return { record: updated, changed };
}

/**
 * Overwrite the editable fields of one agent's plan.
 *
 * Only the fields the plan declares as editable are taken from the caller, and
 * `projectId` is stamped from the record rather than accepted — the same rule
 * that keeps a model from authoring derived values applies to a browser.
 *
 * The history entry matters beyond the log: the Storyboard screen decides
 * whether a plan is "not applied yet" by comparing its last action to the last
 * storyboard generation, so without one an edit would never reach a render
 * while the badge still claimed the plan applied.
 */
export async function updatePlan(
  id: string,
  agentKey: string,
  patch: unknown,
): Promise<ProjectRecord> {
  const spec = planSpecFor(agentKey);
  if (!spec) throw new NotFoundError(`No editable plan for ${agentKey}`);

  const record = await getProjectRecord(id);
  const current = planOn(record, spec);
  if (!current) throw new ValidationError(`Run the ${spec.label} agent before editing it`);
  if (!patch || typeof patch !== "object") throw new ValidationError("Expected an object of fields");

  const incoming = patch as Record<string, unknown>;
  const editable: Record<string, unknown> = {};
  for (const field of spec.fields) {
    if (field.key in incoming) editable[field.key] = incoming[field.key];
  }

  const merged = { ...current, ...editable, projectId: record.project.id };
  const parsed = spec.schema.safeParse(merged);
  if (!parsed.success) {
    throw new ValidationError(
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
    );
  }
  const problem = spec.check?.(parsed.data as Record<string, unknown>, record);
  if (problem) throw new ValidationError(problem);

  const updated: ProjectRecord = {
    ...record,
    [spec.recordKey]: parsed.data,
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(record, spec.historyAction, "edited by hand"),
  };

  await repository.update(id, updated);
  logEvent("project.updated", { id, change: "plan", plan: spec.recordKey });
  return updated;
}

/**
 * Guarantee the project has a narrative arc.
 *
 * The Director is asked to convert "the selected concept and story arc", and
 * writes `sceneIntent` keyed by scene — but the canvas runs before the
 * storyboard exists, so without this it is inventing beats and guessing at
 * segment numbers. Generating the arc here makes its per-scene direction real,
 * and `generateStoryboard` then reuses it rather than paying for it twice.
 */
/**
 * Whether the stored narrative arc is worth keeping.
 *
 * The arc is written once and reused by every later run, which is right when a
 * model wrote it and wrong when the builder did. A project whose Story
 * Architect failed kept `Advance beat 7 of the narrative and raise the stakes.`
 * for every segment, and no rerun of the canvas or the storyboard could
 * dislodge it — the Storyboard Artist was handed template text and invented an
 * arc of its own, batch by batch, until it ran out and repeated itself.
 *
 * Absent provenance counts as suspect: it is regenerated once, after which the
 * record says which it was.
 */
export function storyPlanNeedsWriting(record: ProjectRecord, hasProvider: boolean): boolean {
  if (!record.storyPlan) return true;
  // Without a provider the rewrite would only produce the same template again.
  if (!hasProvider) return false;
  // Edited by hand since it was last written: whatever wrote it, the beats are
  // now the user's, and replacing them silently would discard their work.
  if (arcEditedByHand(record)) return false;
  // Planned for a direction or requirements that are no longer selected. Reused,
  // the storyboard would be built on a story the user has since changed.
  if (arcInputChanges(record).length) return true;
  const source = latestExecution(record.executions, "story_plan")?.source;
  return source !== "llm" && source !== "hybrid";
}

/**
 * Write a fresh arc and store it, whatever is already there.
 *
 * The guard lives in `withStoryPlan`, not here, so there is one path that can
 * be asked for a rewrite outright. Without it a project whose arc a model had
 * written could never be given a better one: every automatic caller declines,
 * and the arc is the artifact every other agent builds on.
 */
async function writeStoryPlan(record: ProjectRecord): Promise<ProjectRecord> {
  const provider = getPlanningProvider();
  const executions: ArtifactExecution[] = [];
  const correlationId = randomUUID();
  const ctx: AgentContext = {
    project: record.project,
    cast: await resolveProjectCast(record.project),
    selectedVariant: record.variants?.find((v) => v.id === record.selectedVariantId),
    // The Director's and Cinematographer's plans are left out: they are written
    // from the arc, so an arc written from them would only repeat the old one.
    plans: { worldBible: record.worldBible },
    contract: record.conceptContract,
    correlationId,
    onExecution: (execution) => executions.push(execution),
  };
  ctx.brief = applyVariantToBrief(await intakeAgent(ctx, provider), ctx.selectedVariant);
  const storyPlan = await storyArchitectAgent(ctx, provider);

  const updated: ProjectRecord = {
    ...record,
    storyPlan,
    executions: withExecutions(record.executions, executions),
    history: appendHistory(record, "story_plan.generated"),
  };
  await repository.update(record.project.id, updated);
  return updated;
}

async function withStoryPlan(record: ProjectRecord): Promise<ProjectRecord> {
  if (!storyPlanNeedsWriting(record, Boolean(getPlanningProvider()))) return record;
  return writeStoryPlan(record);
}

/**
 * Rewrite the narrative arc on request.
 *
 * Deliberately outside the crew run: the plans and scene cards already written
 * describe the arc being replaced, so this invalidates them rather than
 * refreshing them. Asking for it is a decision, the way choosing a variant is.
 */
export async function generateStoryPlan(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "story", "Story Architect", async () =>
    writeStoryPlan(await withConceptVisuals(await getProjectRecord(id))),
  );
}

/**
 * What the canvas agents are given.
 *
 * Plans accumulate, so an agent run later sees the ones approved before it —
 * the Cinematographer lights the Director's intent instead of inventing a
 * second mood from the same one-line concept.
 */
async function canvasContext(record: ProjectRecord) {
  return {
    selectedVariant: record.variants?.find((v) => v.id === record.selectedVariantId),
    cast: await resolveProjectCast(record.project),
    storyPlan: record.storyPlan,
    conceptVisuals: record.conceptVisuals,
    contract: record.conceptContract,
    plans: {
      worldBible: record.worldBible,
      directorialPlan: record.directorialPlan,
      cinematographyPlan: record.cinematographyPlan,
      artDirectionPlan: record.artDirectionPlan,
    },
  };
}

/**
 * Guarantee the project's reference reading is current, and persisted.
 *
 * Reading references used to be something the creator had to remember to do,
 * before running anything else, with nothing on screen saying so. An ordering
 * requirement nobody is told about is a defect: the pipeline fetches what it
 * needs when it needs it instead.
 *
 * Persisting is the whole point of the wrapper. An earlier version resolved the
 * reading inline and let the caller's own update overwrite it, so every canvas
 * agent paid for a fresh vision pass — the slowest call in the app — and threw
 * it away, forever. Follows `withStoryPlan`: return the record the caller should
 * carry forward.
 *
 * Currency is decided by which files the reading came from rather than by a
 * timestamp — no clocks, and adding or removing an image invalidates it exactly
 * when it should.
 */
async function withConceptVisuals(record: ProjectRecord): Promise<ProjectRecord> {
  const files = await resolveConceptImageFiles(record.project.id, record.project.conceptImages ?? [], "reference");
  if (files.length === 0) return record;

  const current = files.map((file) => file.name).sort();
  const read = [...(record.conceptVisuals?.sources ?? [])].sort();
  if (record.conceptVisuals && current.join("\u0000") === read.join("\u0000")) return record;

  const conceptVisuals = await conceptReaderAgent(record.project, files, getPlanningProvider());
  const updated: ProjectRecord = { ...record, conceptVisuals };
  await repository.update(record.project.id, updated);
  return updated;
}

export async function generateWorldBible(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "world", "World Builder", async () => {
    const record = await withConceptVisuals(await getProjectRecord(id));
    const run = executionRun();
    const worldBible: WorldBible = await worldBuilderAgent(record.project, getPlanningProvider(), {
      ...(await canvasContext(record)),
      onExecution: run.onExecution,
      correlationId: run.correlationId,
    });
    const updated: ProjectRecord = {
      ...record,
      worldBible,
      executions: withExecutions(record.executions, run.executions),
      history: appendHistory(record, "world_bible.generated"),
    };
    await repository.update(id, updated);
    return updated;
  });
}

export async function generateDirectorialPlan(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "director", "Director", async () => {
    // The Director is the one canvas agent whose prompt names the story arc, so
    // it is the natural place to produce one when the project has none yet.
    const record = await withStoryPlan(await withConceptVisuals(await getProjectRecord(id)));
    const run = executionRun();
    const directorialPlan: DirectorialPlan = await directorAgent(
      record.project,
      getPlanningProvider(),
      { ...(await canvasContext(record)), onExecution: run.onExecution, correlationId: run.correlationId },
    );
    const updated: ProjectRecord = {
      ...record,
      directorialPlan,
      executions: withExecutions(record.executions, run.executions),
      history: appendHistory(record, "directorial_plan.generated"),
    };
    await repository.update(id, updated);
    return updated;
  });
}

export async function generateCinematographyPlan(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "cinematographer", "Cinematographer", async () => {
    const record = await withConceptVisuals(await getProjectRecord(id));
    const run = executionRun();
    const cinematographyPlan: CinematographyPlan = await cinematographerAgent(
      record.project,
      getPlanningProvider(),
      { ...(await canvasContext(record)), onExecution: run.onExecution, correlationId: run.correlationId },
    );
    const updated: ProjectRecord = {
      ...record,
      cinematographyPlan,
      executions: withExecutions(record.executions, run.executions),
      history: appendHistory(record, "cinematography_plan.generated"),
    };
    await repository.update(id, updated);
    return updated;
  });
}

export async function generateArtDirectionPlan(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "art", "Art Director", async () => {
    const record = await withConceptVisuals(await getProjectRecord(id));
    const run = executionRun();
    const artDirectionPlan: ArtDirectionPlan = await artDirectorAgent(
      record.project,
      getPlanningProvider(),
      { ...(await canvasContext(record)), onExecution: run.onExecution, correlationId: run.correlationId },
    );
    const updated: ProjectRecord = {
      ...record,
      artDirectionPlan,
      executions: withExecutions(record.executions, run.executions),
      history: appendHistory(record, "art_direction_plan.generated"),
    };
    await repository.update(id, updated);
    return updated;
  });
}

export async function getVariants(id: string): Promise<CreativeVariant[]> {
  const record = await getProjectRecord(id);
  return record.variants ?? [];
}

function sceneIdsFor(record: ProjectRecord): string[] {
  if (record.storyboard) return record.storyboard.scenes.map((s) => s.id);
  return Array.from(
    { length: record.project.segmentCount },
    (_, i) => `${record.project.id}-scene-${String(i + 1).padStart(3, "0")}`,
  );
}

/** Scene context the Audio Director needs to place cues on a timeline. */
function audioScenesFor(record: ProjectRecord): AudioSceneRef[] {
  if (record.storyboard) {
    return record.storyboard.scenes.map((s) => ({
      id: s.id,
      sceneNumber: s.sceneNumber,
      durationSeconds: s.trimAtEndSeconds ?? s.targetDurationSeconds,
    }));
  }
  return sceneIdsFor(record).map((id, i) => ({
    id,
    sceneNumber: i + 1,
    durationSeconds: record.project.segmentSeconds,
  }));
}

export async function generateAudioPlan(id: string): Promise<ProjectRecord> {
  return trackAgentRun(id, "audio", "Audio Director", async () => {
    const record = await getProjectRecord(id);
    const audioPlan = await audioDirectorAgent(record.project, audioScenesFor(record), getPlanningProvider());
    const updated: ProjectRecord = {
      ...record,
      audioPlan,
      history: appendHistory(record, "audio_plan.generated"),
    };
    await repository.update(id, updated);
    return updated;
  });
}

export async function generateAnimatic(id: string): Promise<ProjectRecord> {
  const record = await getProjectRecord(id);
  if (!record.storyboard) {
    throw new ValidationError("Generate a storyboard before creating an animatic");
  }
  const animaticPlan = buildAnimaticPlan(record);
  const updated: ProjectRecord = {
    ...record,
    animaticPlan,
    history: appendHistory(record, "animatic.generated", `${animaticPlan.frames.length} frames`),
  };
  await repository.update(id, updated);
  logEvent("assembly.completed", { projectId: id, kind: "animatic", frames: animaticPlan.frames.length });
  return updated;
}

/**
 * Delete a project.
 *
 * Generated media is removed with it by default: once the record is gone the
 * folder is unreachable from the UI, so leaving it behind is silent disk use
 * rather than a safety net. `keepMedia` is there for the case where the clips
 * are worth more than the project that produced them.
 *
 * Any queued scenes are cancelled first. A batch run holds the project id and
 * would otherwise keep working against a record that no longer exists, failing
 * scene by scene.
 */
export async function deleteProject(
  id: string,
  options: { keepMedia?: boolean } = {},
): Promise<void> {
  // Prove it exists before tearing anything down, so a bad id cannot cancel a
  // queue as a side effect of a 404.
  await getProjectRecord(id);

  // Imported here rather than at module scope: scene-queue already imports this
  // module for `getProjectRecord`, and a static edge back would close the cycle.
  const { cancelQueue } = await import("@/lib/services/scene-queue");
  const cancelled = cancelQueue(id);

  const ok = options.keepMedia ? await repository.delete(id) : await repository.purge(id);
  if (!ok) throw new NotFoundError(`Project ${id} not found`);

  // Concept images are written to disk whatever the persistence mode, so the
  // repository's purge does not always reach them. Said explicitly here rather
  // than left to depend on which store is configured.
  if (!options.keepMedia) {
    await deleteConceptImages(id);
    await deleteImportedFrames(id);
  }

  logEvent("project.deleted", { id, keptMedia: Boolean(options.keepMedia), cancelledScenes: cancelled });
}
