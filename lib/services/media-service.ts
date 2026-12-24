import { randomInt, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";
import type { SceneAttempt } from "@/lib/schemas/generation";
import { rendersInUse, type ImageRenderDetails } from "@/lib/schemas/render-details";
import { beginRender } from "@/lib/services/active-render";
import { repository } from "@/lib/db/store";
import { getProjectRecord } from "@/lib/services/project-service";
import { buildImageManifest, buildVideoManifest, imageModelEditsSourceFrames, runToCompletion } from "@/lib/services/wangp-service";
import type { CastReference, FrameOptions, VideoFrameOptions } from "@/lib/services/wangp-service";
import type { WangpGenerationSettings } from "@/lib/schemas/wangp";
import { textKey } from "@/lib/media/frame-staleness";
import type { SeamBreak } from "@/lib/media/seam";
import { resolveSceneLoras } from "@/lib/services/lora-service";
import { faceSwapSubjects, swapFace } from "@/lib/services/face-swap-service";
import type { FramePerson } from "@/lib/services/face-swap-service";
import { referenceImagesOf } from "@/lib/schemas/character";
import type { Character } from "@/lib/schemas/character";
import { seamBreak, statedHeadcount } from "@/lib/media/seam";
import {
  bulkApprovableAttempt,
  selectApprovedAttempt,
  type MissingApproval,
} from "@/lib/media/assembly";
import { saveImportedFrame } from "@/lib/media/imported-frames";
import type { ImageSize, SavedFrame } from "@/lib/media/imported-frames";
import { resolveResolution } from "@/lib/wangp/resolution";
import { DEFAULT_SCENE_CONTINUITY, generationStages, type KeyframeCheckMode } from "@/lib/types";
import { keyframeCheckMode, type SceneCheck } from "@/lib/schemas/scene-check";
import { failingKeyframes } from "@/lib/agents/scene-check";
import { resolveProjectCast } from "@/lib/services/character-service";
import { neighboursOf, peopleInScene } from "@/lib/agents/review-context";
import { sceneRequirements } from "@/lib/agents/requirement-binding";
import { frameCast, charactersInScene, speaksInScene } from "@/lib/agents/scene-cast";
import { othersInFrame, wardrobeTimeline } from "@/lib/agents/wardrobe";
import {
  withActGuards,
  withMultiSubjectGuards,
  withNegatedTraits,
  withoutCharacterNegatives,
  withoutContradictions,
  withoutCharacterScopedTerms,
} from "@/lib/agents/negative-prompt";
import { depictsSexAct, meansAnatomySeen } from "@/lib/agents/prompt-gate";
import { isExplicitProject, isExplicitScene } from "@/lib/agents/explicitness";
import { resolveReferenceImagePath, resolveVoiceSamplePath } from "@/lib/db/character-store";
import { config } from "@/lib/config";
import { qcAgent } from "@/lib/agents/qc-agent";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import { NotFoundError, ValidationError } from "@/lib/errors";
import { logEvent } from "@/lib/telemetry";
import { editsEndFrame, referencesCarriedFrame } from "@/lib/agents/continuity";
import { withCastNamed } from "@/lib/agents/cast";
import { mapFiboDescription } from "@/lib/agents/fibo-prompt";
import { CARRIED_FRAME_MATCH_INSTRUCTION as MATCH_INSTRUCTION } from "@/lib/agents/model-directives";
import { storedSceneImageContext, videoContextFromImage } from "@/lib/agents/prompt-validation";

function findScene(record: ProjectRecord, sceneId: string): Scene {
  const scene = record.storyboard?.scenes.find((s) => s.id === sceneId);
  if (!scene) throw new NotFoundError(`Scene ${sceneId} not found`);
  return scene;
}

/** The stages this project's generation mode allows. */
function stagesOf(record: ProjectRecord) {
  return generationStages(record.project.generationMode);
}

/** Whether a clip will exist to carry an arriving character into a scene. */
function clipCarriesArrivals(record: ProjectRecord): boolean {
  return stagesOf(record).video;
}

/**
 * Everyone one frame shows, with whatever tells them apart, for the face swap.
 *
 * Both the pinned cast and the people who only exist in prose: a swap that
 * cannot distinguish its target from an unnamed third person in the shot is
 * exactly how one character's face ended up on another's body.
 */
function peopleInFrame(
  record: ProjectRecord,
  scene: Scene,
  prompt: string,
  cast: readonly Character[],
  frame?: "start" | "end",
): (FramePerson & { id?: string })[] {
  const timeline = wardrobeTimeline(record.project, record.storyboard?.scenes ?? [], cast, record.storyboard?.visualBible);
  const wardrobe = timeline.get(scene.id);
  const isStart = frame ? frame === "start" : prompt === scene.prompts.startFramePrompt;
  const at = isStart ? wardrobe?.start : wardrobe?.end;
  const others = isStart ? wardrobe?.othersStart : wardrobe?.othersEnd;

  const selected = frameCast(scene, isStart ? "start" : "end", prompt, cast);
  const pinned = selected.map((character) => ({
    id: character.id,
    wardrobe: at?.[character.id] ?? character.wardrobe,
    description: character.description,
  }));
  const visible = scene.frameVisibility?.[isStart ? "start" : "end"];
  const unnamed = Object.entries(othersInFrame(prompt, others ?? {}))
    .filter(([name]) => visible === undefined || visible.some((person) => person.toLowerCase() === name.toLowerCase()))
    .map(([label, outfit]) => ({
    wardrobe: outfit,
    description: label,
  }));
  return [...pinned, ...unnamed];
}

/** Frame shape and quality, which together decide the render resolution. */
function frameOf(project: ProjectRecord["project"], kind?: "image"): FrameOptions;
function frameOf(project: ProjectRecord["project"], kind: "video"): VideoFrameOptions;
function frameOf(project: ProjectRecord["project"], kind: "image" | "video" = "image"): FrameOptions {
  if (kind === "image") {
    return { aspectRatio: project.aspectRatio, resolutionPreset: project.resolutionPreset };
  }
  const preset = project.videoResolutionPreset ?? project.resolutionPreset;
  // Clips never render at Native (SPEC-014 M5). Choosing it stores a clip
  // preset, so this is reached only by a record written some other way.
  if (preset === "native") {
    logEvent("wangp.resolution.native_video", { projectId: project.id, preset: "high" });
    return { aspectRatio: project.aspectRatio, resolutionPreset: "high" };
  }
  return { aspectRatio: project.aspectRatio, resolutionPreset: preset };
}

/** Refuse rather than silently render past what the project asked for. */
function requireKeyframeStage(record: ProjectRecord): void {
  if (stagesOf(record).keyframes) return;
  throw new ValidationError(
    "This project's generation mode is Storyboard only, so no media is rendered. " +
      "Change it on the Storyboard screen to render keyframes or clips.",
  );
}

function withSceneStatus(record: ProjectRecord, sceneId: string, status: Scene["status"]): ProjectRecord {
  if (!record.storyboard) return record;
  return {
    ...record,
    storyboard: {
      ...record.storyboard,
      scenes: record.storyboard.scenes.map((s) => (s.id === sceneId ? { ...s, status } : s)),
    },
  };
}

/**
 * Absolute reference-image paths for the characters this project pinned.
 *
 * Only characters that actually have an uploaded image contribute: a written
 * description alone already reaches the render through the prompt, and sending
 * an empty list would trip WanGP's "You must provide at least one Reference
 * Image" check. Resolved fresh each run so replacing a character's photo takes
 * effect on the next generation.
 */
async function resolveCastReferenceImages(
  record: ProjectRecord,
  scene: Scene,
  prompt: string,
  frame: "start" | "end",
): Promise<string[]> {
  // The keyframe switch only. A reference-to-video model reads its own
  // `videoCharacterReferences`, because the constraint this one lifts — the
  // image model must accept reference images — has nothing to say about a
  // video model that names its subjects.
  if (record.project.useCharacterReferenceImages === false) return [];
  const cast = await resolveProjectCast(record.project);
  // A reference photo outranks the prompt text, so one belonging to a character
  // who is not in this shot is the strongest possible instruction to put them
  // in it.
  const sceneCast = charactersInScene(scene, cast);
  // Narrowed again by the frame: a card that seats a watcher in the corner
  // chair is still a card the shot may frame out, and his photograph would
  // dress whoever is left in his clothes.
  const inFrame = frameCast(scene, frame, prompt, sceneCast);
  return referenceImagePathsOf(
    photographedSubject(prompt, inFrame, { sceneId: scene.id, purpose: "keyframe" }),
  );
}

/** All saved photo candidates; the resolved model's capacity is applied before submission. */
function referenceImagePathsOf(cast: readonly Character[]): string[] {
  return cast
    .flatMap((character) => referenceImagesOf(character))
    .map((filename) => resolveReferenceImagePath(filename))
    .filter((filePath): filePath is string => filePath !== null);
}

/**
 * The one character whose photographs this frame carries.
 *
 * Keep the photos bound to one person. Portraits of different people on the same
 * keyframe job can redistribute their likenesses and wardrobe across the shot.
 * Additional angles of the selected person are identified together at rendering.
 *
 * The frame's first-named character wins, since a prompt opens on its subject.
 * Everyone else is recovered by the face swap, which runs one person at a time
 * and is the tool that can say who it is working on.
 */
function photographedSubject(
  prompt: string,
  inFrame: readonly Character[],
  context: { sceneId: string; purpose: string },
): readonly Character[] {
  const withPhotos = inFrame.filter((character) => referenceImagesOf(character).length > 0);
  if (withPhotos.length <= 1) return withPhotos;

  const at = (name: string) => {
    const found = prompt.search(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"));
    return found < 0 ? Number.MAX_SAFE_INTEGER : found;
  };
  const [first] = [...withPhotos].sort((a, b) => at(a.name) - at(b.name));

  logEvent("wangp.reference_images.trimmed", {
    ...context,
    reason: "one_subject_per_frame",
    supplied: withPhotos.length,
    sent: 1,
    kept: first!.name,
  });
  return [first!];
}

/**
 * The cast of one shot, each with the photographs that fix their face.
 *
 * One photograph per character by default, not all of them: on the reference
 * variant every image lengthens the same packed sequence at roughly seven
 * minutes each, and a second photo of the same person was measured as
 * marginally better identity for that whole cost. More than one is therefore
 * opt-in through `videoReferencesPerCharacter`. The written description travels
 * alongside so the prompt can name who each reference *is*, which is the only
 * thing telling the model that picture 3 is a person rather than another
 * composition to reproduce.
 *
 * Gated on `videoCharacterReferences`, not on the keyframe setting. They were
 * one flag, and choosing description-and-face-swap for the keyframes — a
 * reasonable call, and the right one for an image model that would smear the
 * likeness across everyone in the frame — silently removed the only reason to
 * run a Ref2VA model at all. The clip fell back to "the start frame fixes how
 * they look", which is precisely the frame dependency this family exists to
 * escape. A named subject bound into the prose does not carry the bleed risk
 * that justified the keyframe opt-out, so it gets its own switch.
 */
async function resolveCastSubjects(
  record: ProjectRecord,
  scene: Scene,
): Promise<CastReference[]> {
  if (record.project.videoCharacterReferences === false) return [];
  // One unless asked for more: every extra image lengthens the same packed
  // sequence at roughly seven minutes of render each.
  const perCharacter = Math.max(1, record.project.videoReferencesPerCharacter ?? 1);
  const cast = await resolveProjectCast(record.project);
  const subjects: CastReference[] = [];
  for (const character of charactersInScene(scene, cast)) {
    const imagePaths = referenceImagesOf(character)
      .slice(0, perCharacter)
      .map((filename) => resolveReferenceImagePath(filename))
      .filter((filePath): filePath is string => filePath !== null);
    const voicePath = await sceneVoicePath(scene, character, imagePaths.length > 0);
    if (!imagePaths.length) continue;
    subjects.push({
      characterId: character.id,
      name: character.name,
      description: character.description,
      imagePaths,
      ...(voicePath ? { voicePath } : {}),
    });
  }
  return subjects;
}

/**
 * The voice recording this character contributes to one shot, if any.
 *
 * Only for a line of their own: a recording sent for someone who never speaks
 * spends the clip's reference-audio budget and invites H3 to give them words.
 * Only with a photograph too, because WanGP requires at least as many image
 * references as audio ones and the voice is bound to the subject the
 * photograph defines. Withholding is logged, never fatal (SPEC-012 FR-8).
 */
async function sceneVoicePath(
  scene: Scene,
  character: Character,
  photographed: boolean,
): Promise<string | undefined> {
  if (!character.voiceSample) return undefined;
  const skip = (reason: string) => {
    logEvent("wangp.ref2va.voice_skipped", { sceneId: scene.id, characterId: character.id, reason });
    return undefined;
  };
  if (!speaksInScene(scene, character.name)) return skip("not_speaking");
  if (!photographed) return skip("no_reference_image");
  const voicePath = resolveVoiceSamplePath(character.voiceSample);
  if (!voicePath || !(await fs.stat(voicePath).then((s) => s.isFile(), () => false))) {
    return skip("file_missing");
  }
  return voicePath;
}

/** The face-swap targets for one shot: the opted-in characters actually in it. */
async function sceneFaceSwapSubjects(record: ProjectRecord, scene: Scene) {
  const cast = await resolveProjectCast(record.project);
  return faceSwapSubjects(charactersInScene(scene, cast));
}

async function videoValidation(record: ProjectRecord, scene: Scene) {
  return videoContextFromImage(scene, storedSceneImageContext(record.project, scene,
    await resolveProjectCast(record.project), record.storyboard?.visualBible, record.storyboard?.scenes));
}

/**
 * Pin an image seed per scene, minting one on first use.
 *
 * Without this a preview and the keyframe it is meant to predict are two
 * independent samples, so liking a preview told you nothing about what the
 * scene would render. Re-rolling is deliberate rather than incidental — see
 * `clearSceneSeed`.
 */
async function ensureSceneSeeds(
  projectId: string,
  record: ProjectRecord,
  sceneIds: readonly string[],
): Promise<ProjectRecord> {
  const seeds = { ...(record.project.sceneSeeds ?? {}) };
  let minted = false;
  for (const sceneId of sceneIds) {
    if (seeds[sceneId] === undefined) {
      seeds[sceneId] = randomInt(0, 2 ** 31 - 1);
      minted = true;
    }
  }
  if (!minted) return record;

  const updated: ProjectRecord = {
    ...record,
    project: { ...record.project, sceneSeeds: seeds, updatedAt: new Date().toISOString() },
  };
  await repository.update(projectId, updated);
  return updated;
}

/**
 * The seed one keyframe of a scene renders at, derived from the scene's pin.
 *
 * The two frames share a prompt skeleton and the end frame is additionally
 * conditioned on the start image, so sampling both from the same number
 * produced two copies of the same picture — and under `reuse_end_frame` that
 * copy then propagated into the next scene. Offsetting the end frame keeps the
 * pin meaningful (a preview still predicts the keyframe it stands in for) while
 * letting the pair differ.
 */
function keyframeSeed(
  base: number | undefined,
  purpose: "start_frame" | "end_frame",
): number | undefined {
  if (base === undefined) return undefined;
  return purpose === "start_frame" ? base : (base + 1) % (2 ** 31 - 1);
}

/** Does this scene depict a costume change, rather than arriving with one done? */
function changingWardrobe(record: ProjectRecord, sceneId: string): boolean {
  return (record.project.wardrobeChanges?.[sceneId] ?? []).some((c) => c.mode === "within");
}

/**
 * Whether this scene's end frame is rendered with its start frame supplied as a
 * reference image.
 *
 * A *carried-over* start frame always qualifies. The scene's *own* start frame
 * — scene 1's, a supplied photograph, or one rendered after a real cut — only
 * with an edit prompt to go with it: shown its own opening under the old
 * "match this frame" instruction, an edit model handed the picture straight
 * back (see MATCH_INSTRUCTION), while an edit prompt names what changes. The
 * per-scene override can only turn it off.
 */
function referencesStartFrame(
  record: ProjectRecord,
  scene: Scene,
  inherited: boolean,
  ownStartEditable = false,
): boolean {
  if (inherited) return referencesCarriedFrame(record.project, scene.id, true);
  return ownStartEditable &&
    Boolean(scene.prompts.endFrameEditPrompt?.trim()) &&
    editsEndFrame(record.project, scene.id);
}

export {
  projectNeedsReferenceImages,
  sendsCharacterReferences,
  sendsFrameReferences,
} from "@/lib/services/reference-needs";

/**
 * Does this scene's end frame hold more people than its start frame?
 *
 * The end frame is rendered with the start frame supplied as a reference and
 * told the cast looks exactly as it does there. Asked to add somebody who is
 * not in that picture, the model does not: it duplicates a person already in
 * shot and hands the missing one's stated outfit to whoever is nearest. A
 * husband who should have been watching from a chair came back as a second copy
 * of his wife, while his white polo and jeans arrived on the man in the bed.
 *
 * The same reasoning as the between-scene seam, one join earlier. With a clip
 * there is no problem — it carries them in.
 */
function endFrameGainsPeople(scene: Scene): boolean {
  const start = statedHeadcount(scene.prompts.startFramePrompt);
  const end = statedHeadcount(scene.prompts.endFramePrompt);
  return start !== null && end !== null && end > start;
}

/**
 * What a frame owes the scene that inherits it.
 *
 * A carried end frame is the only picture the next scene has of these people.
 * An edit model carries forward a person it can see and quietly deletes one it
 * cannot: a man cropped at the neck in a carried frame was dropped from the
 * scene that inherited him, and his stated wardrobe arrived on somebody else.
 * The face swap cannot rescue it either — it can only correct a face in shot.
 *
 * Heads, not whole bodies. Requiring head-to-feet would forbid every close-up
 * the storyboard is entitled to ask for, while the failure is specifically a
 * head outside the frame. It grants the wider framing rather than only asking
 * for the heads: a medium shot at eye level holding a seated foreground figure
 * has nowhere to put a standing one's head, and no wording resolves a shot size
 * that cannot contain the staging.
 *
 * Kept short, and phrased as what the frame holds. The earlier version spent
 * four clauses on it and said "no one is cropped" — which `negatedTraitsIn`
 * then harvested into an exclusion reading `is cropped`.
 */
const CARRY_INSTRUCTION =
  " Frame wide enough to hold everyone: every person in this shot has their whole head" +
  " inside the frame, lit and unobstructed, including anyone at the edge of the action.";

/**
 * Place a framing note after the scene, not in front of it.
 *
 * It used to be inserted immediately after the shot size, on the reasoning that
 * a constraint on the shot belongs with the shot and that anything later would
 * compete with the appended cast sheet. Since 1.89 that sheet is skipped
 * wherever the prompt describes its characters inline, which is now the normal
 * case, so the tail is no longer a wall of appearance text — and the opening
 * position turned out to cost more than it bought. Rendered live at a fixed
 * seed against the same references, the scene's own prompt beat the same prompt
 * with this note and the match instruction in front of it; sixty words of
 * framing boilerplate sat between the shot size and the first person in the
 * picture.
 */
function afterFraming(prompt: string, clause: string): string {
  return `${prompt}${clause}`;
}

/**
 * Whether this scene's end frame becomes the next scene's start frame.
 *
 * The same test `cascadeImportedEndFrame` uses, asked before the render rather
 * than after an import.
 */
function endFrameIsCarried(record: ProjectRecord, scene: Scene): boolean {
  if ((record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) !== "reuse_end_frame") {
    return false;
  }
  const next = record.storyboard?.scenes.find((s) => s.sceneNumber === scene.sceneNumber + 1);
  if (!next) return false;
  return !seamBreak(scene, next, { clipCarriesArrivals: clipCarriesArrivals(record) });
}

/**
 * The end-frame prompt as rendered: stored text, plus whatever conditioning and
 * being carried forward each demand of it.
 *
 * Shared so a preview and the generation it stands in for compose identically.
 */
function endFramePromptFor(record: ProjectRecord, scene: Scene, conditionOnStart: boolean): string {
  const stored = conditionOnStart &&
    (record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "reuse_end_frame"
    ? scene.prompts.endFrameEditPrompt
    : undefined;
  // Library characters in the closing frame, named in the edit even when the
  // stored text leaves them out: it is the only text the end-frame render reads.
  const cast = scene.charactersPresent ?? [];
  const edit = stored
    ? withCastNamed(stored, (scene.frameVisibility?.end ?? cast).filter((name) => cast.includes(name)))
    : undefined;
  const prompt = edit || scene.prompts.endFramePrompt;
  const match = !conditionOnStart || edit
    ? ""
    : changingWardrobe(record, scene.id)
      ? MATCH_INSTRUCTION.inheritedChangingWardrobe
      : MATCH_INSTRUCTION.inherited;
  // A scene deliberately framed without a face is not asked to find one.
  const body =
    scene.subjectFaceVisible !== false && endFrameIsCarried(record, scene)
      ? mapFiboDescription(prompt, (text) => afterFraming(text, CARRY_INSTRUCTION))
      : prompt;
  return mapFiboDescription(body, (text) => `${text}${match}`);
}

/**
 * Whether the end frame may be conditioned on its start frame.
 *
 * `ownStartEditable` says the image model can take the scene's own opening as
 * an edit source without being substituted; see `imageModelEditsSourceFrames`.
 */
function conditionEndOnStart(
  record: ProjectRecord,
  scene: Scene,
  inherited: boolean,
  ownStartEditable = false,
): boolean {
  if (!referencesStartFrame(record, scene, inherited, ownStartEditable)) return false;
  if (clipCarriesArrivals(record) || !endFrameGainsPeople(scene)) return true;
  logEvent("scene.continuity", {
    projectId: record.project.id,
    sceneId: scene.id,
    reusedStartFrame: true,
    seamBreak: "end_frame_gains_people",
    detail: `${statedHeadcount(scene.prompts.startFramePrompt)} to ${statedHeadcount(scene.prompts.endFramePrompt)} in frame`,
  });
  return false;
}

/** Drop a scene's pinned seed so the next render samples afresh. */
export async function clearSceneSeed(projectId: string, sceneId: string): Promise<ProjectRecord> {
  return (await clearSceneSeeds(projectId, [sceneId])).record;
}

/**
 * Drop the pinned seed of several scenes at once, so each samples afresh.
 *
 * One write for the lot rather than a request per scene: a 30-scene project
 * re-rolled one card at a time was thirty round trips and thirty rewrites of
 * the whole record. Scenes with no seed, or no longer in the storyboard, are
 * skipped rather than refused — the outcome asked for is already true of them.
 */
export async function clearSceneSeeds(
  projectId: string,
  sceneIds: readonly string[],
): Promise<{ record: ProjectRecord; cleared: string[] }> {
  const record = await getProjectRecord(projectId);
  const seeds = { ...(record.project.sceneSeeds ?? {}) };
  const cleared = [...new Set(sceneIds)].filter((sceneId) => seeds[sceneId] !== undefined);
  if (!cleared.length) return { record, cleared };

  for (const sceneId of cleared) delete seeds[sceneId];
  const updated: ProjectRecord = {
    ...record,
    project: { ...record.project, sceneSeeds: seeds, updatedAt: new Date().toISOString() },
  };
  await repository.update(projectId, updated);
  for (const sceneId of cleared) logEvent("scene.seed_cleared", { projectId, sceneId });
  return { record: updated, cleared };
}

/** The attempt a scene is currently represented by: approved first, else latest. */
export function chosenAttempt(record: ProjectRecord, sceneId: string): SceneAttempt | undefined {
  const attempts = record.attempts?.[sceneId] ?? [];
  return attempts.find((a) => a.approved) ?? attempts[attempts.length - 1];
}

type Continuity = {
  /** Reused start frame; when set, no start frame is rendered. */
  startImagePath?: string;
  /**
   * What that reused frame shows.
   *
   * Normally the *previous* scene's end-frame prompt: this scene's own
   * start-frame prompt describes a picture that was never rendered, so anything
   * asking "what is in the opening frame" has to be told this instead.
   * Reference mode does exactly that, and a clip built from the wrong answer
   * opens on a shot nobody supplied. A pinned opening frame has no previous
   * scene to borrow from and falls back to scene 1's own start-frame prompt,
   * which is the closest description of it that exists.
   */
  startImagePrompt?: string;
  /** A supplied opening frame the face swap has been allowed to repaint. */
  swapStartImage?: boolean;
  /** Previous clip to continue from; when set, no keyframes are rendered. */
  videoSource?: string;
};

/** The supplied opening frame, when this is the scene it stands in for. */
function openingFrameFor(record: ProjectRecord, scene: Scene): string | undefined {
  return scene.sceneNumber === 1 ? record.project.openingFrame?.path : undefined;
}

/**
 * Work out what this scene can inherit from the one before it.
 *
 * Falls back to a plain cut whenever the predecessor has not been generated
 * yet, so scenes can still be rendered out of order. Continuity is a saving and
 * a quality choice, never a prerequisite.
 */
function resolveContinuity(record: ProjectRecord, scene: Scene): Continuity {
  // Ahead of the mode check: a pinned frame is scene 1's own opening image, not
  // something carried across a seam, so it stands even under `cut`.
  const pinned = openingFrameFor(record, scene);
  if (pinned) {
    return {
      startImagePath: pinned,
      startImagePrompt: scene.prompts.startFramePrompt,
      swapStartImage: record.project.openingFrame?.faceSwap === true,
    };
  }

  const mode = record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY;
  if (mode === "cut" || scene.sceneNumber <= 1) return {};

  const previous = record.storyboard?.scenes.find(
    (s) => s.sceneNumber === scene.sceneNumber - 1,
  );
  if (!previous) return {};
  const attempt = chosenAttempt(record, previous.id);
  if (!attempt) return {};

  if (mode === "reuse_end_frame" && attempt.endImagePath) {
    const broken = seamBreak(previous, scene, { clipCarriesArrivals: clipCarriesArrivals(record) });
    if (broken) {
      logEvent("scene.continuity", {
        projectId: record.project.id,
        sceneId: scene.id,
        mode,
        reusedStartFrame: false,
        seamBreak: broken.reason,
        detail: broken.detail,
      });
      return {};
    }
    return { startImagePath: attempt.endImagePath, startImagePrompt: previous.prompts.endFramePrompt };
  }
  if (mode === "continue_video" && attempt.videoPath) {
    return { videoSource: attempt.videoPath };
  }
  return {};
}

/**
 * Generate media for a scene: start frame, end frame, and the segment video,
 * then run QC. Each call produces a new attempt (retry/regeneration) per spec
 * Section 8.2. Uses absolute-style mock paths from the WanGP client.
 */
/**
 * Compose the exclusions a job is actually sent from the terms the agent wrote.
 *
 * Applied here rather than to the stored text so existing projects are covered
 * without a repair pass. Removals run before the two appenders, or
 * `withNegatedTraits` would add a term back and have it stripped again as a
 * contradiction with the prompt it was read from.
 *
 * `headcount` decides how much of this can be trusted: a term with no addressee
 * is only safe to keep where there is a single body for it to land on, and the
 * duplication guards only mean anything where there is more than one.
 */
function exclusionsFor(args: {
  negative: string;
  prompt: string;
  headcount: number | null;
  project: ProjectRecord["project"];
  scene: Scene;
  cast: readonly Character[];
}): string {
  const { negative, prompt, headcount, project, scene, cast } = args;
  // As the prompt writer decides it: a word on the card is not enough by itself.
  const act = (isExplicitProject(project) || isExplicitScene(scene)) && depictsSexAct(scene);
  return withNegatedTraits(
    withActGuards(
      withMultiSubjectGuards(
        withoutContradictions(
          withoutCharacterNegatives(
            withoutCharacterScopedTerms(
              negative,
              cast.map((character) => character.name),
              headcount,
            ),
            cast,
            headcount,
          ),
          prompt,
        ),
        headcount,
      ),
      act,
      meansAnatomySeen(prompt),
    ),
    prompt,
  );
}

/**
 * The same treatment for a clip, which had been getting none of it.
 *
 * The video pass sent `videoNegativePrompt` through untouched, so everything
 * the image pass had learned not to do was still being done here: a term scoped
 * to one character by name steered every body in the clip, and a library
 * negative written about one person applied to all of them.
 *
 * The population is read from the frame the clip opens on rather than the
 * clip's own prompt. A video prompt is deliberately told not to re-describe
 * what the start frame already shows, so it almost never states a headcount —
 * and an unknown headcount disarms both the stripping and the guards.
 */
async function videoExclusions(
  record: ProjectRecord,
  scene: Scene,
  framePrompt: string | undefined,
): Promise<string> {
  const prompt = scene.prompts.videoPromptSegment;
  return exclusionsFor({
    negative: scene.prompts.videoNegativePrompt,
    prompt,
    headcount: statedHeadcount(framePrompt) ?? statedHeadcount(prompt),
    project: record.project,
    scene,
    cast: await resolveProjectCast(record.project),
  });
}

/** Everything a keyframe job needs, composed but not submitted. */
async function keyframeManifest(
  record: ProjectRecord,
  scene: Scene,
  purpose: "start_frame" | "end_frame",
  prompt: string,
  castRefs: string[],
  extraRefs: string[],
): Promise<WangpGenerationSettings> {
  const cast = await resolveProjectCast(record.project);
  const referenceSubject = castRefs.length
    ? cast.find((character) => referenceImagesOf(character).some(
        (filename) => resolveReferenceImagePath(filename) === castRefs[0],
      ))?.name
    : undefined;
  return buildImageManifest({
    sceneId: scene.id,
    purpose,
    prompt,
    negativePrompt: exclusionsFor({
      negative: scene.prompts.imageNegativePrompt,
      prompt,
      headcount: statedHeadcount(prompt),
      project: record.project,
      scene,
      cast,
    }),
    modelStrategy: record.project.modelStrategy,
    modelType: record.project.imageModel,
    seed: keyframeSeed(record.project.sceneSeeds?.[scene.id], purpose),
    stepOverrides: record.project,
    guidanceOverrides: record.project,
    acceleratorProfiles: record.project,
    frame: frameOf(record.project),
    sourceImage: extraRefs[0],
    imageRefs: castRefs,
    referenceSubject,
    look: record.project,
    validation: {
      frame: purpose === "start_frame" ? "start" : "end",
      // With the recorded states, so the render warns of what Scene Check would.
      context: storedSceneImageContext(record.project, scene, cast, record.storyboard?.visualBible,
        record.storyboard?.scenes, record.conceptContract, undefined, record.sceneStates),
    },
    loras: resolveSceneLoras(record.project, scene.id, "image"),
  });
}

/**
 * Correct the faces in one already-rendered keyframe.
 *
 * Separate from the render so a caller with two frames to correct can render
 * both before swapping either. WanGP holds one model at a time, so interleaving
 * costs a model load per transition.
 */
async function swapFrame(
  record: ProjectRecord,
  scene: Scene,
  purpose: "start_frame" | "end_frame",
  rendered: string,
  prompt: string,
  swapSubjects: readonly Character[],
): Promise<{ path: string; source?: string }> {
  if (!swapSubjects.length) return { path: rendered };
  // The swap prompt is unconditional: told to replace "the head of the woman"
  // in a frame that has none, the model invents somewhere to put one.
  if (scene.subjectFaceVisible === false) {
    logEvent("face_swap.skipped", { reason: "no_face_in_shot", sceneId: scene.id, purpose });
    return { path: rendered };
  }

  // One pass per character, each taking the last good output as its guide.
  // A failed pass costs its own correction, not the ones before it.
  let current = rendered;
  const present = peopleInFrame(record, scene, prompt, await resolveProjectCast(record.project),
    purpose === "start_frame" ? "start" : "end");
  const selectedSubjects = swapSubjects.filter((subject) => present.some((person) => person.id === subject.id));
  for (const [index, subject] of selectedSubjects.entries()) {
    logEvent("face_swap.pass", {
      sceneId: scene.id,
      purpose,
      character: subject.id,
      pass: index + 1,
      of: swapSubjects.length,
    });
    const swapped = await swapFace(current, subject, { sceneId: scene.id, purpose }, {
      wardrobe: present.find((p) => p.id === subject.id)?.wardrobe,
      others: present.filter((p) => p.id !== subject.id),
    }, {
      projectId: record.project.id,
      sceneId: scene.id,
      sceneNumber: scene.sceneNumber,
      frame: purpose === "start_frame" ? "start" : "end",
      swap: { character: subject.name, pass: index + 1, of: selectedSubjects.length },
    });
    if (swapped) current = swapped;
  }
  return current === rendered ? { path: rendered } : { path: current, source: rendered };
}

type RenderedKeyframe = {
  id: string;
  path?: string;
  source?: string;
  promptWarnings?: string[];
  /** What the render was sent, with the file it produced. */
  details?: ImageRenderDetails;
};

/**
 * Render one keyframe for a scene.
 *
 * Shared by full scene generation and the standalone preview so a preview shows
 * exactly what generation would produce — a preview rendered down a different
 * code path would be worth very little as a check.
 */
async function renderKeyframe(
  record: ProjectRecord,
  scene: Scene,
  purpose: "start_frame" | "end_frame",
  prompt: string,
  castRefs: string[],
  extraRefs: string[] = [],
  swapSubjects: readonly Character[] = [],
): Promise<RenderedKeyframe> {
  const manifest = await keyframeManifest(record, scene, purpose, prompt, castRefs, extraRefs);
  const live = manifest.details && beginRender({
    projectId: record.project.id,
    sceneId: scene.id,
    sceneNumber: scene.sceneNumber,
    frame: purpose === "start_frame" ? "start" : "end",
  }, manifest.details);
  let rendered: string | undefined;
  try {
    const job = await runToCompletion(manifest.settings, { onProgress: live?.onProgress });
    rendered = job.generatedFiles[0];
  } finally {
    live?.end();
  }
  if (!rendered) return { id: manifest.id };

  return {
    id: manifest.id, promptWarnings: manifest.promptWarnings,
    details: manifest.details && {
      ...manifest.details,
      written: textKey(purpose === "start_frame" ? scene.prompts.startFramePrompt : scene.prompts.endFramePrompt),
      file: rendered,
      seconds: live?.seconds(),
    },
    ...(await swapFrame(record, scene, purpose, rendered, prompt, swapSubjects)),
  };
}

/**
 * Render a single keyframe without touching the scene's attempts.
 *
 * Tuning a prompt otherwise costs a whole scene — two images and a clip, minutes
 * of GPU time — to judge a change that is obvious from one still. The result is
 * stored as a preview rather than an attempt, because media listing and assembly
 * both take a scene's newest attempt and a partial one would mask a finished
 * clip. Previews are never approved and never assembled.
 */
export async function generateSceneKeyframe(
  projectId: string,
  sceneId: string,
  purpose: "start_frame" | "end_frame",
): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before media");
  requireKeyframeStage(record);
  const scene = findScene(record, sceneId);

  const seeded = await ensureSceneSeeds(projectId, record, [sceneId]);
  const swapSubjects = await sceneFaceSwapSubjects(seeded, scene);

  // Condition the preview the same way the real render would be, so what it
  // predicts is what a full scene generation produces.
  let extraRefs: string[] = [];
  let prompt =
    purpose === "start_frame" ? scene.prompts.startFramePrompt : scene.prompts.endFramePrompt;

  if (purpose === "end_frame") {
    // The start frame this scene's end frame would be edited from: whatever
    // its attempt holds — carried in, imported, adopted or rendered — or,
    // before there is an attempt, the frame it would inherit.
    const attempt = chosenAttempt(seeded, sceneId);
    const continuity = attempt?.startImagePath ? undefined : resolveContinuity(seeded, scene);
    const source = attempt?.startImagePath
      ? { path: attempt.startImagePath, inherited: Boolean(attempt.startImageInherited) }
      : continuity?.startImagePath
        ? { path: continuity.startImagePath, inherited: true }
        : undefined;
    const conditionOnStart = source !== undefined && conditionEndOnStart(
      seeded, scene, source.inherited,
      !source.inherited && await imageModelEditsSourceFrames(seeded.project),
    );
    if (conditionOnStart) extraRefs = [source.path];
    prompt = endFramePromptFor(seeded, scene, conditionOnStart);
  }

  const castRefs = await resolveCastReferenceImages(seeded, scene, prompt, purpose === "start_frame" ? "start" : "end");
  const result = await renderKeyframe(seeded, scene, purpose, prompt, castRefs, extraRefs, swapSubjects);
  if (!result.path) throw new ValidationError(`WanGP returned no image for the ${purpose}.`);

  // The render took minutes. Whatever was edited meanwhile is in the record as it is now, not in the one it began from.
  const latest = await getProjectRecord(projectId);
  const previous = latest.previews?.[sceneId];
  const startFramePath = purpose === "start_frame" ? result.path : previous?.startFramePath;
  const endFramePath = purpose === "end_frame" ? result.path : previous?.endFramePath;
  const updated: ProjectRecord = {
    ...latest,
    previews: {
      ...(latest.previews ?? {}),
      [sceneId]: {
        ...previous,
        startFramePath,
        endFramePath,
        updatedAt: new Date().toISOString(),
        promptWarnings: result.promptWarnings,
        // Filed under the picture shown: a preview is swapped inline and keeps no original.
        frameRenders: rendersInUse(
          [
            ...(previous?.frameRenders ?? []),
            result.details && { ...result.details, file: result.path },
          ],
          [startFramePath, endFramePath],
        ),
      },
    },
    project: { ...latest.project, updatedAt: new Date().toISOString() },
    history: [
      ...(latest.history ?? []),
      {
        at: new Date().toISOString(),
        action: "scene.keyframe_preview",
        detail: `Scene ${scene.sceneNumber} ${purpose.replace("_", " ")}`,
      },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("scene.keyframe_preview", { projectId, sceneId, purpose });
  return updated;
}

/**
 * Forget what one of a scene's pictures was rendered with: the entry goes from
 * every attempt and preview that has it, and the picture and its prompt stay.
 */
export async function removeRenderDetails(projectId: string, sceneId: string, file: string): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  findScene(record, sceneId);
  const without = <T extends { frameRenders?: ImageRenderDetails[] }>(holder: T): T => {
    const frameRenders = holder.frameRenders?.filter((entry) => entry.file !== file);
    return { ...holder, frameRenders: frameRenders?.length ? frameRenders : undefined };
  };
  const preview = record.previews?.[sceneId];
  const updated: ProjectRecord = {
    ...record,
    ...(record.attempts?.[sceneId] ? { attempts: { ...record.attempts, [sceneId]: record.attempts[sceneId]!.map(without) } } : {}),
    ...(preview ? { previews: { ...record.previews, [sceneId]: without(preview) } } : {}),
    project: { ...record.project, updatedAt: new Date().toISOString() },
  };
  await repository.update(projectId, updated);
  return updated;
}

/**
 * Drop a scene's keyframe previews.
 *
 * Only the record entry is cleared. The rendered files stay in WanGP's output
 * directory, which StoryForge does not own and shares with the WanGP UI.
 */
export async function clearSceneKeyframePreview(
  projectId: string,
  sceneId: string,
): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  if (!record.previews?.[sceneId]) return record;

  const previews = { ...record.previews };
  delete previews[sceneId];

  const updated: ProjectRecord = {
    ...record,
    previews,
    project: { ...record.project, updatedAt: new Date().toISOString() },
  };

  await repository.update(projectId, updated);
  logEvent("scene.keyframe_preview_cleared", { projectId, sceneId });
  return updated;
}

/**
 * Keep a preview: put it on the latest attempt as that scene's real keyframe.
 *
 * Tuning a prompt ends with a preview that is the picture wanted, and until now
 * the only way to make it the scene's frame was to download it and import it
 * back — the same bytes, through the file system, for no gain. Adopting moves
 * the pointer instead.
 *
 * Deliberately not the same as an import. A preview was rendered here, from the
 * scene's pinned seed against its current prompt, so the seed and prompt still
 * describe it; an imported picture came from outside and they do not. The
 * separate flag is what lets the card say the right one.
 *
 * The preview entry is dropped once adopted, so the frame is not listed twice —
 * once as the attempt's keyframe and again as a preview of itself.
 */
export async function adoptScenePreview(
  projectId: string,
  sceneId: string,
  purpose: "start_frame" | "end_frame",
): Promise<ImportFrameResult> {
  const record = await getProjectRecord(projectId);
  const scene = findScene(record, sceneId);

  const preview = record.previews?.[sceneId];
  const adopted =
    purpose === "start_frame" ? preview?.startFramePath : preview?.endFramePath;
  if (!adopted) {
    throw new ValidationError(
      `Render a preview of this scene's ${purpose.replace("_", " ")} first — there is ` +
        "nothing to keep yet.",
    );
  }

  const attempts = record.attempts?.[sceneId] ?? [];
  const target = attempts.at(-1);
  if (!target) {
    throw new ValidationError(
      "Generate this scene's media first — keeping a preview puts it on an attempt's " +
        "keyframe, so there has to be an attempt to put it on.",
    );
  }

  // The swap provenance described the frame that has just gone; left in place,
  // "undo" would quietly replace the adopted preview with an old render.
  const replaced: SceneAttempt = {
    ...target,
    promptWarnings: [...new Set([...(target.promptWarnings ?? []), ...(preview?.promptWarnings ?? [])])],
    ...(purpose === "start_frame"
      ? {
          startImagePath: adopted,
          startImageSourcePath: undefined,
          startImageImported: undefined,
          startImageFromPreview: true,
        }
      : {
          endImagePath: adopted,
          endImageSourcePath: undefined,
          endImageImported: undefined,
          endImageFromPreview: true,
        }),
  };
  replaced.frameRenders = rendersInUse(
    [...(target.frameRenders ?? []), ...(preview?.frameRenders ?? [])], framesOf(replaced),
  );

  const nextAttempts: Record<string, SceneAttempt[]> = {
    ...(record.attempts ?? {}),
    [sceneId]: attempts.map((a) => (a.id === target.id ? replaced : a)),
  };

  const cascadedTo = cascadeReplacedEndFrame(record, scene, purpose, adopted, "preview", nextAttempts);

  const updated: ProjectRecord = {
    ...record,
    attempts: nextAttempts,
    previews: withoutPreviewFrame(record, sceneId, purpose),
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: [
      ...(record.history ?? []),
      {
        at: new Date().toISOString(),
        action: "scene.preview_adopted",
        detail: `Scene ${scene.sceneNumber} ${purpose.replace("_", " ")}`,
      },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("scene.preview_adopted", {
    projectId,
    sceneId,
    purpose,
    cascadedToSceneNumber: cascadedTo?.sceneNumber,
  });

  return { record: updated, cascadedTo, clipStale: Boolean(target.videoPath) };
}

/** Every keyframe file an attempt points at, pre-swap originals included. */
function framesOf(attempt: SceneAttempt): (string | undefined)[] {
  return [
    attempt.startImagePath, attempt.endImagePath,
    attempt.startImageSourcePath, attempt.endImageSourcePath,
  ];
}

/** Drop one of a scene's preview frames, and the entry itself once both are gone. */
function withoutPreviewFrame(
  record: ProjectRecord,
  sceneId: string,
  purpose: "start_frame" | "end_frame",
): ProjectRecord["previews"] {
  const previews = { ...(record.previews ?? {}) };
  const preview = previews[sceneId];
  if (!preview) return record.previews;

  const remaining = {
    ...preview,
    ...(purpose === "start_frame" ? { startFramePath: undefined } : { endFramePath: undefined }),
    updatedAt: new Date().toISOString(),
  };
  if (remaining.startFramePath || remaining.endFramePath) previews[sceneId] = remaining;
  else delete previews[sceneId];
  return previews;
}

/**
 * Whether a batch can use the phased path.
 *
 * Three conditions, all necessary:
 *
 *  - **More than one scene.** Phasing trades immediacy for fewer model loads,
 *    and with one scene there are no loads to save.
 *  - **Face swap active.** Without it a scene needs only the image and video
 *    models, so scene-at-a-time already costs two loads per scene and phasing
 *    would save little while changing how progress appears.
 *  - **Not `continue_video`.** That mode continues each clip from the previous
 *    scene's *rendered clip*, so video generation cannot be deferred to a
 *    final phase without breaking the chain it depends on.
 */
export async function canRunPhased(record: ProjectRecord, sceneIds: string[]): Promise<boolean> {
  if (sceneIds.length < 2) return false;
  if ((record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "continue_video") return false;
  return faceSwapSubjects(await resolveProjectCast(record.project)).length > 0;
}

export type PhaseName = "keyframes" | "keyframe_check" | "face_swap" | "video" | "qc";

/**
 * Generate a whole batch in model-ordered phases.
 *
 * WanGP holds one model at a time, and loading one takes upwards of a minute on
 * a single card. Generating scene-by-scene means image → swap → video → image →
 * swap → video, so a ten-scene run pays thirty model loads to do thirty jobs.
 * Grouping by model instead pays three, which turns roughly half an hour of
 * loading into three minutes.
 *
 * QC is the fourth phase for the same reason, not merely for tidiness: it is an
 * LLM round-trip, and on a single-GPU machine answering it pulls the planning
 * model back onto the card the batch deliberately cleared. Scoring between
 * clips is what starves the next video render of VRAM, so every scene is scored
 * once the GPU work is done.
 *
 * The cost is that a scene is no longer finished in one pass. Its keyframes are
 * banked as an attempt the moment phase one renders them, so the storyboard
 * fills in as frames land and a cancel keeps what was already paid for; the
 * swap and the clip then rewrite that same attempt in place.
 *
 * Only used for multi-scene batches; single-scene generation stays sequential,
 * where a phase split would save nothing and cost immediacy.
 */
export async function generateProjectMediaPhased(
  projectId: string,
  sceneIds: string[],
  hooks: {
    /**
     * A phase is starting. `total` is the number of units it will work through
     * — scenes for the render phases, distinct frames for the swap — so a batch
     * that spends an hour inside one phase can still show movement.
     */
    onPhase?: (phase: PhaseName, total: number) => void;
    /**
     * Units of the current phase that have succeeded and failed. Counting an
     * attempt as progress made the number disagree with what reached the disk.
     */
    onPhaseProgress?: (completed: number, failed: number) => void;
    /** A scene began a phase. */
    onSceneEnterPhase?: (sceneId: string, phase: PhaseName) => void;
    /** A scene cleared a phase, and that phase's output is on the record. */
    onSceneClearPhase?: (sceneId: string, phase: PhaseName) => void;
    onSceneComplete?: (sceneId: string) => void;
    /** A scene whose clip failed. The batch carries on with the rest. */
    onSceneFailed?: (sceneId: string, error: string) => void;
    shouldCancel?: () => boolean;
    /**
     * Wraps each WanGP job so the caller's retry policy still applies.
     *
     * Transient CUDA and out-of-memory faults are exactly what heavy model
     * swapping provokes, and without this a single blip would abandon the whole
     * batch — strictly worse than the scene-at-a-time path it replaces.
     */
    runStep?: <T>(step: () => Promise<T>) => Promise<T>;
  } = {},
): Promise<void> {
  const run = hooks.runStep ?? (<T>(step: () => Promise<T>) => step());
  let record = await getProjectRecord(projectId);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before media");
  requireKeyframeStage(record);
  const stages = stagesOf(record);

  const scenes = record.storyboard.scenes
    .filter((scene) => sceneIds.includes(scene.id))
    .sort((a, b) => a.sceneNumber - b.sceneNumber);
  if (!scenes.length) return;

  const mode = record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY;
  record = await ensureSceneSeeds(projectId, record, scenes.map((scene) => scene.id));
  const projectCast = await resolveProjectCast(record.project);
  const useRefs = record.project.useCharacterReferenceImages !== false;
  const castRefsFor = (scene: Scene, prompt: string, frame: "start" | "end") =>
    useRefs
      ? referenceImagePathsOf(
          photographedSubject(
            prompt,
            frameCast(scene, frame, prompt, charactersInScene(scene, projectCast)),
            { sceneId: scene.id, purpose: "keyframe" },
          ),
        )
      : [];
  const swapSubjects = faceSwapSubjects(projectCast);

  /** Rendered frame paths per scene, rewritten in place as phases progress. */
  const frames = new Map<
    string,
    {
      start?: string;
      end?: string;
      startId?: string;
      endId?: string;
      attemptId?: string;
      /** Start frame came from the previous scene, so this scene's prompt was not rendered. */
      inherited?: boolean;
      /** What the inherited frame shows: the previous scene's end-frame prompt. */
      inheritedPrompt?: string;
      /** Start frame is the supplied opening image rather than a render. */
      imported?: boolean;
      /** Pre-swap renders, set when phase 2 replaces a frame. */
      startSource?: string;
      endSource?: string;
      /** The end frame was rendered as an edit of the start frame. */
      conditionOnStart?: boolean;
      /** What each render in this batch was sent, re-renders included. */
      renders?: ImageRenderDetails[];
    }
  >();

  // ---- Phase 1: every keyframe, on the image model -------------------------
  hooks.onPhase?.("keyframes", scenes.length);
  let previousEnd: string | undefined;
  let previousScene: Scene | undefined;
  let done = 0;
  let failedFrames = 0;
  const inBatch = new Set(scenes.map((scene) => scene.id));
  const storyboardScenes = record.storyboard?.scenes ?? [];
  const ownStartEditable = await imageModelEditsSourceFrames(record.project);

  for (const scene of scenes) {
    if (hooks.shouldCancel?.()) return;
    hooks.onSceneEnterPhase?.(scene.id, "keyframes");

    // A batch that starts mid-project, or skips a scene, still continues from
    // the predecessor's accepted end frame — the same frame the scene-at-a-time
    // path inherits. Starting the chain empty rendered a fresh opening there
    // and broke continuity at exactly the scene the batch began on.
    const predecessor = storyboardScenes.find((s) => s.sceneNumber === scene.sceneNumber - 1);
    if (!predecessor) {
      previousEnd = undefined;
      previousScene = undefined;
    } else if (!inBatch.has(predecessor.id)) {
      previousEnd = chosenAttempt(record, predecessor.id)?.endImagePath;
      previousScene = previousEnd ? predecessor : undefined;
    }

    try {
      // Reusing the previous end frame is what makes a seam match exactly; it also
      // means most scenes render one keyframe rather than two. It is only correct
      // where the action is continuous — across a planned cut it would discard
      // this scene's start-frame prompt and freeze the old framing.
      const broken =
        previousScene && previousEnd
          ? seamBreak(previousScene, scene, { clipCarriesArrivals: clipCarriesArrivals(record) })
          : null;
      if (broken) {
        logEvent("scene.continuity", {
          projectId: record.project.id,
          sceneId: scene.id,
          mode,
          reusedStartFrame: false,
          seamBreak: broken.reason,
          detail: broken.detail,
        });
      }
      // A pinned opening frame anchors the chain in scene 1's place. Treated as
      // inherited throughout: it is a finished picture the scene did not render,
      // which is exactly what the carried-frame path already handles.
      const pinnedOpening = openingFrameFor(record, scene);
      const inherited =
        pinnedOpening ?? (mode === "reuse_end_frame" && !broken ? previousEnd : undefined);
      let startPath = inherited;
      let startId: string | undefined;
      const frameWarnings: string[] = [];
      const renders: ImageRenderDetails[] = [];

      if (!startPath) {
        const rendered = await run(() =>
          renderKeyframe(record, scene, "start_frame", scene.prompts.startFramePrompt, castRefsFor(scene, scene.prompts.startFramePrompt, "start"), [], []),
        );
        startPath = rendered.path;
        startId = rendered.id;
        frameWarnings.push(...(rendered.promptWarnings ?? []));
        if (rendered.details) renders.push(rendered.details);
      }

      const conditionOnStart = Boolean(startPath) &&
        conditionEndOnStart(record, scene, Boolean(inherited), !inherited && ownStartEditable);

      const endRender = await run(() =>
        renderKeyframe(
          record,
          scene,
          "end_frame",
          endFramePromptFor(record, scene, conditionOnStart),
          castRefsFor(scene, scene.prompts.endFramePrompt, "end"),
          conditionOnStart ? [startPath!] : [],
          [],
        ),
      );
      if (endRender.details) renders.push(endRender.details);

      const rendered = {
        renders,
        start: startPath,
        end: endRender.path,
        startId,
        endId: endRender.id,
        inherited: Boolean(inherited),
        imported: Boolean(pinnedOpening),
        promptWarnings: [...frameWarnings, ...(endRender.promptWarnings ?? [])],
        inheritedPrompt: pinnedOpening
          ? scene.prompts.startFramePrompt
          : inherited
            ? previousScene?.prompts.endFramePrompt
            : undefined,
      };

      // Banked here rather than after the swap phase. Until the attempt exists
      // the storyboard has nothing to show for hours of GPU time, and a cancel
      // discards it; phase 2 rewrites this same attempt with the swapped face.
      const attemptId = await bankKeyframes(projectId, scene, rendered);
      frames.set(scene.id, { ...rendered, attemptId, conditionOnStart });

      previousEnd = endRender.path;
      previousScene = scene;
      hooks.onPhaseProgress?.((done += 1), failedFrames);
      hooks.onSceneClearPhase?.(scene.id, "keyframes");
    } catch (err) {
      // Same reasoning as the clip phase: one scene must not cost the rest. The
      // chain resets so the next scene renders its own start frame rather than
      // inheriting a frame that was never produced.
      previousEnd = undefined;
      previousScene = undefined;
      hooks.onSceneFailed?.(
        scene.id,
        err instanceof Error ? err.message : "Keyframe generation failed",
      );
      hooks.onPhaseProgress?.(done, (failedFrames += 1));
    }
  }

  // ---- Phase 1b: look at every keyframe, on the vision model ---------------
  // After all of them rather than scene by scene: on one GPU, WanGP and the
  // vision model evict each other, so a check between scenes reloaded both for
  // every scene. Still before the swap and the clips, so a frame that comes back
  // wrong is never animated.
  const checkMode = keyframeCheckMode(record.project, record.conceptContract);
  if (checkMode !== "off" && !hooks.shouldCancel?.()) {
    await checkBatchKeyframes(projectId, record, scenes, frames, checkMode, {
      hooks,
      rerender: async (seeded, scene, which, start, conditionOnStart) => {
        const out: { start?: { path: string; id: string }; end?: { path: string; id: string } } = {};
        // Kept whichever way the check goes; only the frame that is kept will match one.
        const keep = (details: ImageRenderDetails | undefined) => {
          const entry = frames.get(scene.id);
          if (entry && details) entry.renders = [...(entry.renders ?? []), details];
        };
        if (which.start) {
          const again = await run(() => renderKeyframe(seeded, scene, "start_frame",
            scene.prompts.startFramePrompt, castRefsFor(scene, scene.prompts.startFramePrompt, "start"), [], []));
          if (again.path) out.start = { path: again.path, id: again.id };
          keep(again.details);
        }
        if (which.end) {
          const from = out.start?.path ?? start;
          const again = await run(() => renderKeyframe(seeded, scene, "end_frame",
            endFramePromptFor(seeded, scene, conditionOnStart), castRefsFor(scene, scene.prompts.endFramePrompt, "end"),
            conditionOnStart && from ? [from] : [], []));
          if (again.path) out.end = { path: again.path, id: again.id };
          keep(again.details);
        }
        return out;
      },
    });
  }

  // ---- Phase 2: swap every distinct frame, on the edit model ---------------
  if (swapSubjects.length) {
    // Under reuse_end_frame one file is both a scene's end frame and the next
    // scene's start frame. Swapping per scene would run it twice, wasting a
    // render and producing two subtly different images for the same moment.
    const usedBy = new Map<string, Scene[]>();
    // The prompt that produced each file, so the plan can read the frame rather
    // than the card. A shared file is the earlier scene's end frame, and both
    // entries carry that same text.
    const promptOf = new Map<string, string>();
    for (const [sceneId, entry] of frames) {
      const scene = scenes.find((s) => s.id === sceneId);
      if (!scene) continue;
      for (const path of [entry.start, entry.end]) {
        if (!path) continue;
        usedBy.set(path, [...(usedBy.get(path) ?? []), scene]);
      }
      if (entry.start) {
        promptOf.set(
          entry.start,
          entry.inherited
            ? (entry.inheritedPrompt ?? scene.prompts.startFramePrompt)
            : scene.prompts.startFramePrompt,
        );
      }
      if (entry.end) promptOf.set(entry.end, scene.prompts.endFramePrompt);
    }

    // Who to swap on each frame, and what to leave alone.
    //
    // A shared frame is swapped only for characters *every* scene using it
    // agrees are in shot, and not at all when any of those scenes is faceless.
    // The rule used to be "any", which let a scene that needed a face pull its
    // neighbour's frame into the swap set — and a shot of four men that the
    // plan called faceless came back with a woman's face grafted into it. A
    // missing correction is recoverable from the Swap face button; an invented
    // face in a frame nobody asked for is not.
    //
    // The frame's own prompt narrows it further: a card that seats a watcher in
    // the corner chair is one a close two-shot frames out, and his swap pass
    // would then go looking for him and land on whoever is there.
    const plan = new Map<string, Character[]>();
    // Pinned as "use verbatim": the one frame the user supplied precisely so it
    // would not be repainted.
    const protectedFrame =
      record.project.openingFrame && !record.project.openingFrame.faceSwap
        ? record.project.openingFrame.path
        : undefined;
    for (const [path, using] of usedBy) {
      if (path === protectedFrame) {
        logEvent("face_swap.skipped", { reason: "pinned_opening_frame", path });
        continue;
      }
      if (using.some((scene) => scene.subjectFaceVisible === false)) {
        logEvent("face_swap.skipped", { reason: "frame_shared_with_faceless_scene", path });
        continue;
      }
      const framePrompt = promptOf.get(path);
      const owner = using[0];
      const isStart = owner && frames.get(owner.id)?.start === path && !frames.get(owner.id)?.inherited;
      const inFrame = framePrompt && owner
        ? frameCast(owner, isStart ? "start" : "end", framePrompt, projectCast) : [];
      const subjects = swapSubjects.filter(
        (character) =>
          inFrame.some((c) => c.id === character.id) &&
          using.every((scene) =>
            charactersInScene(scene, projectCast).some((c) => c.id === character.id),
          ),
      );
      if (subjects.length) plan.set(path, subjects);
    }

    // Passes, not frames: with two characters in shot a frame costs two jobs,
    // and a total counted in frames would stall at half.
    hooks.onPhase?.(
      "face_swap",
      [...plan.values()].reduce((total, subjects) => total + subjects.length, 0),
    );

    // Which of a scene's frames are still waiting on the swap model. A scene
    // clears the phase when its last one lands, which under a continuous seam
    // can be a frame its neighbour was waiting on too.
    const outstanding = new Map<string, Set<string>>();
    for (const [sceneId, entry] of frames) {
      const mine = [entry.start, entry.end].filter(
        (path): path is string => path !== undefined && plan.has(path),
      );
      outstanding.set(sceneId, new Set(mine));
      if (mine.length) hooks.onSceneEnterPhase?.(sceneId, "face_swap");
      else hooks.onSceneClearPhase?.(sceneId, "face_swap");
    }

    const swapped = new Map<string, string>();
    let passes = 0;
    for (const [original, subjects] of plan) {
      if (hooks.shouldCancel?.()) return;

      // Each pass edits the last good output, so two characters in one frame
      // both land. A failed pass costs its own correction and nothing else.
      let current = original;
      const owner = usedBy.get(original)?.[0];
      const present =
        owner && promptOf.has(original)
          ? peopleInFrame(record, owner, promptOf.get(original)!, projectCast,
              frames.get(owner.id)?.start === original && !frames.get(owner.id)?.inherited ? "start" : "end")
          : [];
      for (const [index, subject] of subjects.entries()) {
        logEvent("face_swap.pass", {
          path: original,
          character: subject.id,
          pass: index + 1,
          of: subjects.length,
        });
        const result = await swapFace(current, subject, { sceneId: "batch", purpose: "keyframe" }, {
          wardrobe: present.find((p) => p.id === subject.id)?.wardrobe,
          others: present.filter((p) => p.id !== subject.id),
        }, owner && {
          projectId,
          sceneId: owner.id,
          sceneNumber: owner.sceneNumber,
          frame: frames.get(owner.id)?.start === original ? "start" : "end",
          swap: { character: subject.name, pass: index + 1, of: subjects.length },
        });
        if (result) current = result;
        hooks.onPhaseProgress?.((passes += 1), 0);
      }
      swapped.set(original, current);

      // Rewrite a scene's banked attempt as soon as every frame of it is
      // corrected, so the storyboard shows the swapped face rather than the
      // render it replaced.
      for (const [sceneId, waiting] of outstanding) {
        if (!waiting.delete(original) || waiting.size) continue;
        const entry = frames.get(sceneId);
        if (!entry) continue;
        const next = withSwappedFrames(entry, swapped);
        frames.set(sceneId, next);
        if (next.attemptId) await rebankSwappedFrames(projectId, sceneId, next.attemptId, next);
        hooks.onSceneClearPhase?.(sceneId, "face_swap");
      }
    }
  }

  // ---- Phase 3: every clip, on the video model -----------------------------
  // Scenes whose keyframes failed are left out of the total: it states what this
  // phase can actually deliver, not how many scenes were asked for.
  hooks.onPhase?.("video", frames.size);
  const scored: { scene: Scene; attempt: SceneAttempt }[] = [];
  let clips = 0;
  let failedClips = 0;

  for (const scene of scenes) {
    if (hooks.shouldCancel?.()) return;
    const entry = frames.get(scene.id);
    if (!entry) continue;
    hooks.onSceneEnterPhase?.(scene.id, "video");

    try {
      // `keyframes_only` stops here: the attempt is the two frames, and no video
      // model is ever loaded.
      const videoManifest = stages.video
        ? await buildVideoManifest({
            sceneId: scene.id,
            validation: await videoValidation(record, scene),
            prompt: scene.prompts.videoPromptSegment,
            negativePrompt: await videoExclusions(
              record,
              scene,
              entry.inheritedPrompt ?? scene.prompts.startFramePrompt,
            ),
            imageStart: entry.start,
            imageEnd: entry.end,
            modelStrategy: record.project.modelStrategy,
            modelType: record.project.videoModel,
            steps: record.project.videoSteps,
            acceleratorProfile: record.project.videoAcceleratorProfile,
            referenceCompression: record.project.referenceCompression,
            frame: frameOf(record.project, "video"),
            loras: resolveSceneLoras(record.project, scene.id, "video"),
            durationSeconds: scene.trimAtEndSeconds ?? scene.targetDurationSeconds,
            soundscape: scene.prompts.videoSoundscape ?? scene.sfxNotes,
            score: scene.prompts.videoScore ?? scene.musicNotes,
            startFramePrompt: entry.inheritedPrompt ?? scene.prompts.startFramePrompt,
            endFramePrompt: scene.prompts.endFramePrompt,
            cast: await castFor(record, scene),
          })
        : undefined;
      const videoJob = videoManifest
        ? await run(() => runToCompletion(videoManifest.settings))
        : undefined;

      record = await getProjectRecord(projectId);
      const attempt = await completeAttempt(projectId, scene, record, {
        attemptId: entry.attemptId,
        videoPath: videoJob?.generatedFiles[0],
        videoSettingsId: videoManifest?.id,
        promptWarnings: videoManifest?.promptWarnings,
        frames: entry,
      });
      record = await getProjectRecord(projectId);
      scored.push({ scene, attempt });
      hooks.onPhaseProgress?.((clips += 1), failedClips);
      hooks.onSceneClearPhase?.(scene.id, "video");
      hooks.onSceneComplete?.(scene.id);
    } catch (err) {
      // One clip failing must not cost the scenes behind it. Their keyframes are
      // already rendered and their models already loaded, so abandoning the rest
      // of the batch throws away far more work than it saves.
      const message = err instanceof Error ? err.message : "Video generation failed";
      hooks.onSceneFailed?.(scene.id, message);
      hooks.onPhaseProgress?.(clips, (failedClips += 1));
    }
  }

  // ---- Phase 4: score every finished scene, on the planning model ----------
  // QC is a full LLM round-trip per scene on the GPU that just rendered them,
  // so it is opt-in. Without it the scenes still have to be closed out, or they
  // sit in their pre-QC status forever.
  if (scored.length) {
    if (!record.project.qcEnabled) {
      for (const { scene } of scored) await markGenerated(projectId, scene.id);
      return;
    }
    hooks.onPhase?.("qc", scored.length);
    let judged = 0;
    for (const { scene, attempt } of scored) {
      hooks.onSceneEnterPhase?.(scene.id, "qc");
      await scoreAttempt(projectId, scene, attempt, stages.video);
      hooks.onPhaseProgress?.((judged += 1), 0);
      hooks.onSceneClearPhase?.(scene.id, "qc");
    }
  }
}

/** Open problems a keyframe check found in the frames this scene rendered. */
function keyframeProblems(check: SceneCheck | undefined, startInherited: boolean): number {
  if (!check) return 0;
  return check.findings.filter((finding) =>
    finding.severity !== "info" &&
    (finding.field === "endImage" || (finding.field === "startImage" && !startInherited))).length;
}

/** A batch's frames for one scene, as phase 1 left them. */
type BatchFrames = {
  start?: string;
  end?: string;
  startId?: string;
  endId?: string;
  attemptId?: string;
  inherited?: boolean;
  conditionOnStart?: boolean;
  renders?: ImageRenderDetails[];
};

type RenderedFrame = { path: string; id: string };

/**
 * Look at every keyframe a batch rendered, then — under `rerender` — render
 * each failing frame once more on a new seed (SPEC-013 Phase 3).
 *
 * Grouped, not per scene: all the checks, then all the re-renders, then all the
 * second checks. On one GPU each switch between WanGP and the vision model is a
 * model load, so this costs three switches however many scenes there are.
 *
 * A re-rendered end frame is the next scene's start under carried continuity,
 * so it is carried on, and an end frame that was rendered as an edit of that
 * start is rendered again to follow it. Then, in scene order: a re-render is
 * kept only when its check finds fewer open problems (the original on a tie,
 * so a re-render that fixed nothing does not churn the seed); an end frame
 * edited from a start that did not stay is never kept; and an end frame whose
 * start was replaced keeps its re-render, because the original was edited from
 * a picture that is gone. The stored check and the seed are always the ones
 * belonging to the frames kept. A check or render that fails never stops the
 * batch: the frames go on as rendered.
 */
async function checkBatchKeyframes(
  projectId: string,
  record: ProjectRecord,
  scenes: readonly Scene[],
  frames: Map<string, BatchFrames>,
  mode: Exclude<KeyframeCheckMode, "off">,
  options: {
    hooks: {
      onPhase?: (phase: PhaseName, total: number) => void;
      onPhaseProgress?: (completed: number, failed: number) => void;
      onSceneEnterPhase?: (sceneId: string, phase: PhaseName) => void;
      onSceneClearPhase?: (sceneId: string, phase: PhaseName) => void;
      shouldCancel?: () => boolean;
    };
    rerender: (
      seeded: ProjectRecord,
      scene: Scene,
      which: { start: boolean; end: boolean },
      start: string | undefined,
      conditionOnStart: boolean,
    ) => Promise<{ start?: RenderedFrame; end?: RenderedFrame }>;
  },
): Promise<void> {
  // Loaded here: the check service reaches the render queue, which reaches this module.
  const { checkRenderedKeyframes, restoreSceneCheck } = await import("@/lib/services/scene-check-service");
  const { hooks } = options;
  const checkable = scenes.filter((scene) => frames.get(scene.id)?.end);
  if (!checkable.length) return;

  const lookAll = async (items: readonly { scene: Scene; start?: string; end?: string; inherited: boolean }[]) => {
    const out = new Map<string, SceneCheck | undefined>();
    hooks.onPhase?.("keyframe_check", items.length);
    let done = 0;
    let failed = 0;
    for (const item of items) {
      if (hooks.shouldCancel?.()) break;
      hooks.onSceneEnterPhase?.(item.scene.id, "keyframe_check");
      try {
        out.set(item.scene.id, await checkRenderedKeyframes(projectId, item.scene.id, {
          start: item.start, end: item.end, startInherited: item.inherited,
        }));
        done += 1;
      } catch (err) {
        failed += 1;
        logEvent("scene.keyframe_check_failed", {
          projectId, sceneId: item.scene.id, error: err instanceof Error ? err.message : String(err),
        });
      }
      hooks.onPhaseProgress?.(done, failed);
      hooks.onSceneClearPhase?.(item.scene.id, "keyframe_check");
    }
    return out;
  };

  const first = await lookAll(checkable.map((scene) => {
    const entry = frames.get(scene.id)!;
    return { scene, start: entry.start, end: entry.end, inherited: Boolean(entry.inherited) };
  }));
  if (mode !== "rerender" || hooks.shouldCancel?.()) return;

  const ownFailing = (scene: Scene) => {
    const check = first.get(scene.id);
    const failing = check?.coverage === "complete" ? failingKeyframes(check) : [];
    return { start: failing.includes("start") && !frames.get(scene.id)!.inherited, end: failing.includes("end") };
  };
  type Plan = {
    scene: Scene;
    own: { start: boolean; end: boolean };
    seed?: number;
    /** The previous scene's re-rendered end frame, which this scene opens on if it is kept. */
    carried?: string;
    start?: RenderedFrame;
    end?: RenderedFrame;
  };
  const plans = new Map<string, Plan>();
  const failingCount = checkable.filter((scene) => ownFailing(scene).start || ownFailing(scene).end).length;
  if (!failingCount) return;

  hooks.onPhase?.("keyframes", failingCount);
  let rerendered = 0;
  for (const [index, scene] of checkable.entries()) {
    if (hooks.shouldCancel?.()) break;
    const entry = frames.get(scene.id)!;
    const own = ownFailing(scene);
    const previous = checkable[index - 1];
    const previousPlan = previous && previous.sceneNumber === scene.sceneNumber - 1 ? plans.get(previous.id) : undefined;
    const carried = entry.inherited && previousPlan?.end && entry.start === frames.get(previous!.id)!.end
      ? previousPlan.end.path
      : undefined;
    const conditioned = Boolean(entry.conditionOnStart);
    const endFollows = Boolean(carried && conditioned) || (own.start && conditioned);
    if (!own.start && !own.end && !endFollows) {
      if (carried) plans.set(scene.id, { scene, own, carried });
      continue;
    }
    const plan: Plan = { scene, own, carried };
    if (own.start || own.end) plan.seed = randomInt(0, 2 ** 31 - 1);
    const seeded: ProjectRecord = plan.seed === undefined ? record : {
      ...record,
      project: { ...record.project, sceneSeeds: { ...(record.project.sceneSeeds ?? {}), [scene.id]: plan.seed } },
    };
    hooks.onSceneEnterPhase?.(scene.id, "keyframes");
    try {
      Object.assign(plan, await options.rerender(seeded, scene, { start: own.start, end: own.end || endFollows },
        carried ?? entry.start, conditioned));
    } catch (err) {
      logEvent("scene.keyframe_rerender_failed", {
        projectId, sceneId: scene.id, error: err instanceof Error ? err.message : String(err),
      });
    }
    hooks.onSceneClearPhase?.(scene.id, "keyframes");
    if (own.start || own.end) hooks.onPhaseProgress?.((rerendered += 1), 0);
    plans.set(scene.id, plan);
  }

  const changed = [...plans.values()].filter((plan) => plan.start || plan.end);
  const second = await lookAll(changed.map((plan) => {
    const entry = frames.get(plan.scene.id)!;
    return {
      scene: plan.scene,
      start: plan.start?.path ?? plan.carried ?? entry.start,
      end: plan.end?.path ?? entry.end,
      inherited: Boolean(entry.inherited),
    };
  }));

  const finalEnd = new Map<string, string | undefined>();
  for (const [index, scene] of checkable.entries()) {
    const entry = frames.get(scene.id)!;
    const plan = plans.get(scene.id);
    finalEnd.set(scene.id, entry.end);
    if (!plan) continue;
    const previous = checkable[index - 1];
    const previousKept = plan.carried !== undefined && previous !== undefined && finalEnd.get(previous.id) === plan.carried;
    const conditioned = Boolean(entry.conditionOnStart);
    const before = first.get(scene.id);
    const after = second.get(scene.id);
    const inherited = Boolean(entry.inherited);
    const ownFailed = plan.own.start || plan.own.end;
    // A re-rendered end edited from a carried start can only stand with that start.
    const endBasisHolds = !plan.end || !conditioned || !plan.carried || previousKept;
    const better = after?.coverage === "complete" &&
      keyframeProblems(after, inherited) < keyframeProblems(before, inherited);

    const kept = {
      start: previousKept ? plan.carried : entry.start,
      startId: entry.startId,
      end: entry.end,
      endId: entry.endId,
    };
    let outcome: "rerender" | "follows_start" | "original" = "original";
    if (ownFailed && better && endBasisHolds && (plan.start || plan.end)) {
      kept.start = plan.start?.path ?? kept.start;
      kept.startId = plan.start?.id ?? kept.startId;
      kept.end = plan.end?.path ?? kept.end;
      kept.endId = plan.end?.id ?? kept.endId;
      outcome = "rerender";
    } else if (previousKept && conditioned && plan.end) {
      kept.end = plan.end.path;
      kept.endId = plan.end.id;
      outcome = "follows_start";
    }

    // Each second check overwrote the stored one; the frames kept decide which stands.
    if (outcome === "original" && after && before) await restoreSceneCheck(projectId, scene.id, before);
    if (outcome !== "original" && plan.seed !== undefined) await pinSceneSeed(projectId, scene.id, plan.seed);
    if (kept.start !== entry.start || kept.end !== entry.end) {
      frames.set(scene.id, { ...entry, ...kept });
      if (entry.attemptId) {
        await rebankKeyframes(projectId, scene.id, entry.attemptId, { ...kept, renders: entry.renders });
      }
    }
    finalEnd.set(scene.id, kept.end);
    if (ownFailed || outcome !== "original") {
      logEvent("scene.keyframes_rerendered", {
        projectId, sceneId: scene.id, outcome,
        before: keyframeProblems(before, inherited), after: after ? keyframeProblems(after, inherited) : null,
      });
    }
  }
}

/** Point a banked attempt at the frames a keyframe check kept. */
async function rebankKeyframes(
  projectId: string,
  sceneId: string,
  attemptId: string,
  frames: {
    start?: string; startId?: string; end?: string; endId?: string; renders?: ImageRenderDetails[];
  },
): Promise<void> {
  const record = await getProjectRecord(projectId);
  const attempts = record.attempts?.[sceneId] ?? [];
  if (!attempts.some((attempt) => attempt.id === attemptId)) return;
  await repository.update(projectId, {
    ...record,
    attempts: {
      ...(record.attempts ?? {}),
      [sceneId]: attempts.map((attempt) => attempt.id === attemptId
        ? {
            ...attempt,
            startImagePath: frames.start,
            endImagePath: frames.end,
            settingsIds: [frames.startId, frames.endId].filter((id): id is string => id !== undefined),
            frameRenders: rendersInUse(frames.renders ?? [], [frames.start, frames.end]),
          }
        : attempt),
    },
    project: { ...record.project, updatedAt: new Date().toISOString() },
  });
}

/** Record the seed a kept re-render was drawn from, so a preview predicts it again. */
async function pinSceneSeed(projectId: string, sceneId: string, seed: number | undefined): Promise<void> {
  const latest = await getProjectRecord(projectId);
  const sceneSeeds = { ...(latest.project.sceneSeeds ?? {}) };
  if (seed === undefined) delete sceneSeeds[sceneId];
  else sceneSeeds[sceneId] = seed;
  await repository.update(projectId, {
    ...latest,
    project: { ...latest.project, sceneSeeds, updatedAt: new Date().toISOString() },
  });
}

/**
 * "Check and re-render once" for keyframes rendered scene by scene — a rerun
 * of selected scenes — once the run is over (SPEC-013 Phase 3).
 *
 * Only for a run that made no clip, so nothing animated from a frame can be
 * left behind when it is replaced. Grouped like the batch: every check, then
 * every re-render, then every second check, so the GPU swaps between WanGP and
 * the vision model a fixed number of times.
 *
 * A failing scene is rendered again on a new seed. A scene in the run that opens
 * on a re-rendered end frame is rendered again too, on its own seed, so it
 * follows the frame that will precede it. Then, in scene order, a re-render is
 * kept only when its check finds fewer problems (the original on a tie); a
 * scene that opened on a frame that was not kept goes back too, and one that
 * opened on a frame that was kept stays with it. Going back removes the
 * re-render's attempt and restores the seed, the approval and the check, so
 * the scene reads exactly as it did. A check or render that fails stops
 * nothing: the scene keeps what it had.
 */
export async function rerenderFailingKeyframesAfterRun(
  projectId: string,
  sceneIds: readonly string[],
  hooks: {
    onPhase?: (phase: PhaseName, total: number) => void;
    onPhaseProgress?: (completed: number, failed: number) => void;
    shouldCancel?: () => boolean;
  } = {},
): Promise<void> {
  const { checkSceneNow, restoreSceneCheck } = await import("@/lib/services/scene-check-service");
  const { startCarriedIn } = await import("@/lib/agents/scene-check");
  const ordered = (await getProjectRecord(projectId)).storyboard?.scenes
    .filter((scene) => sceneIds.includes(scene.id))
    .sort((a, b) => a.sceneNumber - b.sceneNumber) ?? [];
  if (!ordered.length) return;

  const lookAll = async (scenes: readonly Scene[]) => {
    const out = new Map<string, SceneCheck | undefined>();
    hooks.onPhase?.("keyframe_check", scenes.length);
    let done = 0;
    let failed = 0;
    for (const scene of scenes) {
      if (hooks.shouldCancel?.()) break;
      try {
        out.set(scene.id, await checkSceneNow(projectId, scene.id, "keyframes"));
        done += 1;
      } catch (err) {
        failed += 1;
        logEvent("scene.keyframe_check_failed", {
          projectId, sceneId: scene.id, error: err instanceof Error ? err.message : String(err),
        });
      }
      hooks.onPhaseProgress?.(done, failed);
    }
    return out;
  };

  const first = await lookAll(ordered);
  if (hooks.shouldCancel?.()) return;
  const atStart = await getProjectRecord(projectId);
  const failing = new Set(ordered
    .filter((scene) => {
      const check = first.get(scene.id);
      return check?.coverage === "complete" && keyframeProblems(check, startCarriedIn(atStart, scene.id)) > 0;
    })
    .map((scene) => scene.id));
  if (!failing.size) return;

  type Before = { attemptIds: Set<string>; approvedId?: string; seed?: number };
  const before = new Map<string, Before>();
  const rerendered = new Set<string>();
  const dependent = new Set<string>();
  hooks.onPhase?.("keyframes", failing.size);
  let rendered = 0;
  for (const [index, scene] of ordered.entries()) {
    // Cancelled part-way: what was re-rendered is never looked at again, so the originals go back below.
    if (hooks.shouldCancel?.()) break;
    const previous = ordered[index - 1];
    const follows = previous !== undefined && previous.sceneNumber === scene.sceneNumber - 1 &&
      rerendered.has(previous.id) && startCarriedIn(atStart, scene.id);
    const own = failing.has(scene.id);
    if (!own && !follows) continue;
    const latest = await getProjectRecord(projectId);
    const attempts = latest.attempts?.[scene.id] ?? [];
    before.set(scene.id, {
      attemptIds: new Set(attempts.map((attempt) => attempt.id)),
      approvedId: attempts.find((attempt) => attempt.approved)?.id,
      seed: latest.project.sceneSeeds?.[scene.id],
    });
    if (own) await pinSceneSeed(projectId, scene.id, randomInt(0, 2 ** 31 - 1));
    try {
      await regenerateSceneKeyframes(projectId, scene.id);
      rerendered.add(scene.id);
      if (!own) dependent.add(scene.id);
    } catch (err) {
      logEvent("scene.keyframe_rerender_failed", {
        projectId, sceneId: scene.id, error: err instanceof Error ? err.message : String(err),
      });
      if (own) await pinSceneSeed(projectId, scene.id, before.get(scene.id)!.seed);
    }
    if (own) hooks.onPhaseProgress?.((rendered += 1), 0);
  }

  const second = await lookAll(ordered.filter((scene) => rerendered.has(scene.id)));
  const afterRender = await getProjectRecord(projectId);
  const kept = new Set<string>();
  for (const [index, scene] of ordered.entries()) {
    if (!rerendered.has(scene.id)) continue;
    const previous = ordered[index - 1];
    const opensOnRerender = previous !== undefined && rerendered.has(previous.id) &&
      previous.sceneNumber === scene.sceneNumber - 1 && startCarriedIn(afterRender, scene.id);
    const inherited = startCarriedIn(afterRender, scene.id);
    const better = second.get(scene.id)?.coverage === "complete" &&
      keyframeProblems(second.get(scene.id), inherited) < keyframeProblems(first.get(scene.id), inherited);
    // A scene that opens on a re-rendered frame stands or falls with it.
    const keep = dependent.has(scene.id) || (opensOnRerender && kept.has(previous!.id))
      ? opensOnRerender && kept.has(previous!.id)
      : better && (!opensOnRerender || kept.has(previous!.id));
    logEvent("scene.keyframes_rerendered", {
      projectId, sceneId: scene.id, outcome: keep ? (dependent.has(scene.id) ? "follows_start" : "rerender") : "original",
      before: keyframeProblems(first.get(scene.id), inherited),
      after: second.get(scene.id) ? keyframeProblems(second.get(scene.id), inherited) : null,
    });
    if (keep) {
      kept.add(scene.id);
      continue;
    }
    const was = before.get(scene.id)!;
    await restoreAttempts(projectId, scene.id, was);
    await pinSceneSeed(projectId, scene.id, was.seed);
    const original = first.get(scene.id);
    if (original) await restoreSceneCheck(projectId, scene.id, original);
  }
}

/** Put a scene's attempts back as they were: the re-render's gone, the approval restored. */
async function restoreAttempts(
  projectId: string,
  sceneId: string,
  was: { attemptIds: Set<string>; approvedId?: string },
): Promise<void> {
  const latest = await getProjectRecord(projectId);
  const attempts = (latest.attempts?.[sceneId] ?? [])
    .filter((attempt) => was.attemptIds.has(attempt.id))
    .map((attempt) => ({ ...attempt, approved: attempt.id === was.approvedId }));
  await repository.update(projectId, {
    ...latest,
    attempts: { ...(latest.attempts ?? {}), [sceneId]: attempts },
    project: { ...latest.project, updatedAt: new Date().toISOString() },
  });
}

/**
 * Write a scene's freshly rendered keyframes to the record as an attempt.
 *
 * Called the moment phase 1 clears a scene rather than at the end of the batch,
 * so the storyboard fills in while the run is still going and a cancel keeps
 * the frames already paid for.
 */
async function bankKeyframes(
  projectId: string,
  scene: Scene,
  frames: {
    start?: string;
    end?: string;
    startId?: string;
    endId?: string;
    inherited?: boolean;
    imported?: boolean;
    promptWarnings?: string[];
    renders?: ImageRenderDetails[];
  },
): Promise<string> {
  const record = await getProjectRecord(projectId);
  const existing = record.attempts?.[scene.id] ?? [];
  const attempt: SceneAttempt = {
    id: randomUUID(),
    sceneId: scene.id,
    attemptNumber: existing.length + 1,
    startImagePath: frames.start,
    endImagePath: frames.end,
    startImageInherited: frames.inherited || undefined,
    startImageImported: frames.imported || undefined,
    settingsIds: [frames.startId, frames.endId].filter((id): id is string => id !== undefined),
    promptWarnings: frames.promptWarnings,
    frameRenders: rendersInUse(frames.renders ?? [], [frames.start, frames.end]),
    approved: false,
    createdAt: new Date().toISOString(),
  };
  await persistAttempt(projectId, scene, attempt);
  return attempt.id;
}

export type FramePreview = {
  sceneNumber: number;
  sceneId: string;
  purpose: "start_frame" | "end_frame";
  /** False when the frame is inherited, so no job is submitted for it at all. */
  rendered: boolean;
  /** The scene this frame was carried in from, when it was not rendered. */
  inheritedFrom?: number;
  /** This frame is the supplied opening image, so nothing is submitted for it. */
  pinned?: boolean;
  /** Why the chain broke here, when a scene that could have inherited did not. */
  seamBreak?: SeamBreak;
  /** Exactly what would go to Wan2GP. Absent for an inherited frame. */
  settings?: WangpGenerationSettings["settings"];
  promptWarnings?: string[];
};

/**
 * Every job a batch would submit, composed but never sent.
 *
 * The prompt that reaches Wan2GP is not the prompt on the scene card: the card
 * is the input to a chain of appenders — cast sheet, look, carry and match
 * instructions — and the exclusions are folded into it at render time on a
 * model that discards a negative prompt. Diagnosing a bad frame by reading the
 * card therefore tells you very little, and the composed text existed nowhere a
 * person could see it.
 *
 * The whole storyboard is walked because inheritance is a chain: which frames
 * are rendered at all depends on every seam before them.
 */
export async function previewSceneRenders(projectId: string): Promise<FramePreview[]> {
  const record = await getProjectRecord(projectId);
  if (!record.storyboard) throw new ValidationError("Generate a storyboard before previewing");

  const scenes = [...record.storyboard.scenes].sort((a, b) => a.sceneNumber - b.sceneNumber);
  const mode = record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY;
  const projectCast = await resolveProjectCast(record.project);
  const useRefs = record.project.useCharacterReferenceImages !== false;
  const castRefsFor = (scene: Scene, prompt: string, frame: "start" | "end") =>
    useRefs
      ? referenceImagePathsOf(
          photographedSubject(
            prompt,
            frameCast(scene, frame, prompt, charactersInScene(scene, projectCast)),
            { sceneId: scene.id, purpose: "keyframe" },
          ),
        )
      : [];

  const out: FramePreview[] = [];
  let previousEnd: string | undefined;
  let previousScene: Scene | undefined;
  const ownStartEditable = await imageModelEditsSourceFrames(record.project);

  for (const scene of scenes) {
    const broken =
      previousScene && previousEnd
        ? seamBreak(previousScene, scene, { clipCarriesArrivals: clipCarriesArrivals(record) })
        : null;
    const pinnedOpening = openingFrameFor(record, scene);
    const inherited =
      pinnedOpening ?? (mode === "reuse_end_frame" && !broken ? previousEnd : undefined);

    if (inherited) {
      out.push({
        sceneNumber: scene.sceneNumber,
        sceneId: scene.id,
        purpose: "start_frame",
        rendered: false,
        ...(pinnedOpening
          ? { pinned: true }
          : { inheritedFrom: previousScene!.sceneNumber }),
      });
    } else {
      const prompt = scene.prompts.startFramePrompt;
      const manifest = await keyframeManifest(
        record, scene, "start_frame", prompt, castRefsFor(scene, prompt, "start"), [],
      );
      out.push({
        sceneNumber: scene.sceneNumber,
        sceneId: scene.id,
        purpose: "start_frame",
        rendered: true,
        ...(broken ? { seamBreak: broken } : {}),
        settings: manifest.settings,
        promptWarnings: manifest.promptWarnings,
      });
    }

    const conditionOnStart = conditionEndOnStart(
      record, scene, Boolean(inherited), !inherited && ownStartEditable,
    );
    // The path is only ever a reference image, so the previous scene's recorded
    // frame is the honest stand-in: it is the file the last run actually used.
    const startPath = inherited ?? "<this scene's start frame>";
    const endPrompt = endFramePromptFor(record, scene, conditionOnStart);
    const manifest = await keyframeManifest(
      record, scene, "end_frame", endPrompt,
      castRefsFor(scene, scene.prompts.endFramePrompt, "end"), conditionOnStart ? [startPath] : [],
    );
    out.push({
      sceneNumber: scene.sceneNumber,
      sceneId: scene.id,
      purpose: "end_frame",
      rendered: true,
      settings: manifest.settings,
      promptWarnings: manifest.promptWarnings,
    });

    previousEnd =
      chosenAttempt(record, scene.id)?.endImagePath ?? `<scene ${scene.sceneNumber} end frame>`;
    previousScene = scene;
  }

  return out;
}

/** A scene's frame paths after the swap phase, with the originals preserved. */
function withSwappedFrames<T extends { start?: string; end?: string }>(
  entry: T,
  swapped: Map<string, string>,
): T & { startSource?: string; endSource?: string } {
  // A frame left out of the swap set keeps its original path.
  const start = entry.start ? (swapped.get(entry.start) ?? entry.start) : undefined;
  const end = entry.end ? (swapped.get(entry.end) ?? entry.end) : undefined;
  return {
    ...entry,
    start,
    end,
    startSource: start !== entry.start ? entry.start : undefined,
    endSource: end !== entry.end ? entry.end : undefined,
  };
}

/**
 * Point a banked attempt at its swapped frames, keeping the pre-swap renders in
 * the `*SourcePath` fields.
 */
async function rebankSwappedFrames(
  projectId: string,
  sceneId: string,
  attemptId: string,
  frames: { start?: string; end?: string; startSource?: string; endSource?: string },
): Promise<void> {
  const record = await getProjectRecord(projectId);
  const attempts = record.attempts?.[sceneId] ?? [];
  if (!attempts.some((a) => a.id === attemptId)) return;

  const updated: ProjectRecord = {
    ...record,
    attempts: {
      ...(record.attempts ?? {}),
      [sceneId]: attempts.map((a) =>
        a.id === attemptId
          ? {
              ...a,
              startImagePath: frames.start,
              endImagePath: frames.end,
              startImageSourcePath: frames.startSource,
              endImageSourcePath: frames.endSource,
            }
          : a,
      ),
    },
    project: { ...record.project, updatedAt: new Date().toISOString() },
  };
  await repository.update(projectId, updated);
}

/**
 * Attach a clip to the keyframe-only attempt phase 1 banked, or open a new one.
 *
 * Updating in place matters for more than tidiness: the banked attempt is what
 * the storyboard already shows for that scene, and appending a second one would
 * leave the frames-only entry sitting in the history as if it were a discarded
 * take.
 */
async function completeAttempt(
  projectId: string,
  scene: Scene,
  record: ProjectRecord,
  args: {
    attemptId?: string;
    videoPath?: string;
    videoSettingsId?: string;
    promptWarnings?: string[];
    frames: {
      start?: string; end?: string; startId?: string; endId?: string; renders?: ImageRenderDetails[];
    };
  },
): Promise<SceneAttempt> {
  const existing = record.attempts?.[scene.id] ?? [];
  const banked = args.attemptId ? existing.find((a) => a.id === args.attemptId) : undefined;

  if (banked) {
    const completed: SceneAttempt = {
      ...banked,
      videoPath: args.videoPath,
      settingsIds: [...banked.settingsIds, args.videoSettingsId].filter(
        (id): id is string => id !== undefined,
      ),
      promptWarnings: [...(banked.promptWarnings ?? []), ...(args.promptWarnings ?? [])],
    };
    const latest = await getProjectRecord(projectId);
    const updated: ProjectRecord = {
      ...latest,
      attempts: {
        ...(latest.attempts ?? {}),
        [scene.id]: (latest.attempts?.[scene.id] ?? []).map((a) => (a.id === banked.id ? completed : a)),
      },
      project: { ...latest.project, status: "generating", updatedAt: new Date().toISOString() },
    };
    await repository.update(projectId, updated);
    return completed;
  }

  const attempt: SceneAttempt = {
    id: randomUUID(),
    sceneId: scene.id,
    attemptNumber: existing.length + 1,
    startImagePath: args.frames.start,
    endImagePath: args.frames.end,
    videoPath: args.videoPath,
    settingsIds: [args.frames.startId, args.frames.endId, args.videoSettingsId].filter(
      (id): id is string => id !== undefined,
    ),
    promptWarnings: args.promptWarnings,
    frameRenders: rendersInUse(args.frames.renders ?? [], [args.frames.start, args.frames.end]),
    approved: false,
    createdAt: new Date().toISOString(),
  };
  await persistAttempt(projectId, scene, attempt);
  return attempt;
}

/**
 * Store the finished attempt, then score it.
 *
 * QC is an LLM round-trip against the planning provider, and on a local model
 * that is minutes. Scoring first held a scene out of the storyboard for the
 * whole of it, long after WanGP had written the clip to disk. The attempt is
 * therefore persisted the moment the media exists, and the QC verdict lands as
 * a second write — the scene's status stays put until it does.
 *
 * The two halves are separable because a batch run needs them apart: see the
 * QC phase in `generateProjectMediaPhased`.
 */
async function persistThenScore(
  projectId: string,
  scene: Scene,
  attempt: SceneAttempt,
  existing: SceneAttempt[],
  record: ProjectRecord,
  expectVideo: boolean,
): Promise<ProjectRecord> {
  await persistAttempt(projectId, scene, attempt);
  if (!record.project.qcEnabled) return markGenerated(projectId, scene.id);
  return scoreAttempt(projectId, scene, attempt, expectVideo);
}

/** Close a scene out without a QC verdict, for projects that grade manually. */
async function markGenerated(projectId: string, sceneId: string): Promise<ProjectRecord> {
  const latest = await getProjectRecord(projectId);
  const updated = withSceneStatus(latest, sceneId, "generated");
  await repository.update(projectId, updated);
  return updated;
}

/**
 * Rendering a scene again supersedes whichever take was approved.
 *
 * Approval means "this is the one to use", and everything downstream reads it —
 * the next scene inherits its end frame, assembly uses its clip. Asking for a
 * fresh render is asking for a new one of those, so leaving the old approval
 * standing points the whole pipeline at a take the user has just replaced: a
 * scene rendered today can hand the next scene a frame from last week, with the
 * card showing the new one. The record of what was approved is not lost, and
 * Variant Review can approve any attempt again.
 */
function supersedeApprovals(attempts: readonly SceneAttempt[]): SceneAttempt[] {
  return attempts.map((attempt) => (attempt.approved ? { ...attempt, approved: false } : attempt));
}

/** Write the attempt and its media into the record, unscored. */
async function persistAttempt(
  projectId: string,
  scene: Scene,
  attempt: SceneAttempt,
): Promise<ProjectRecord> {
  // As it is now: anything edited while this rendered is there and not in the record it began from.
  const latest = await getProjectRecord(projectId);
  const staged: ProjectRecord = {
    ...latest,
    attempts: {
      ...(latest.attempts ?? {}),
      [scene.id]: [...supersedeApprovals(latest.attempts?.[scene.id] ?? []), attempt],
    },
    project: { ...latest.project, status: "generating", updatedAt: new Date().toISOString() },
    history: [
      ...(latest.history ?? []),
      {
        at: new Date().toISOString(),
        action: "scene.generated",
        detail: `${scene.id} #${attempt.attemptNumber}`,
      },
    ],
  };
  await repository.update(projectId, staged);
  return staged;
}

/** Run QC over an already-persisted attempt and record the verdict. */
async function scoreAttempt(
  projectId: string,
  scene: Scene,
  attempt: SceneAttempt,
  expectVideo: boolean,
): Promise<ProjectRecord> {
  const current = await getProjectRecord(projectId);
  const cast = await resolveProjectCast(current.project);
  const scenes = current.storyboard?.scenes ?? [];
  const qcResult = await qcAgent(scene, attempt, getPlanningProvider(), { expectVideo }, {
    review: {
      people: peopleInScene(scene, cast, current.storyboard?.visualBible),
      previousScene: neighboursOf(scenes, scene.id).previous,
      requirements: sceneRequirements(current.conceptContract, current.conceptContract?.binding, scene)
        .map((r) => ({ id: r.id, statement: r.statement, strength: r.strength })),
    },
  });

  // Re-read: the QC call is long enough for the record to have moved on.
  const latest = await getProjectRecord(projectId);
  let updated = withSceneStatus(latest, scene.id, qcResult.passed ? "generated" : "needs_review");
  updated = {
    ...updated,
    attempts: {
      ...(updated.attempts ?? {}),
      [scene.id]: (updated.attempts?.[scene.id] ?? []).map((a) =>
        a.id === attempt.id ? { ...a, qcResult } : a,
      ),
    },
    project: { ...updated.project, updatedAt: new Date().toISOString() },
  };
  await repository.update(projectId, updated);

  logEvent("scene.qc", { projectId, sceneId: scene.id, passed: qcResult.passed });
  return updated;
}

/**
 * Re-render one scene's clip from the keyframes it already has.
 *
 * Tweaking a video prompt or a motion LoRA does not change the frames, but a
 * full regeneration re-renders both of them anyway — two image jobs per scene,
 * discarded, to arrive back where you started. This keeps the frames and pays
 * only for the clip.
 *
 * The frames are taken from the chosen attempt rather than re-derived, so a
 * face swap or a hand-swapped frame is what the new clip is built on.
 */
export async function regenerateSceneVideo(
  projectId: string,
  sceneId: string,
): Promise<ProjectRecord> {
  const loaded = await getProjectRecord(projectId);
  if (!loaded.storyboard) throw new ValidationError("Generate a storyboard before media");
  const stages = stagesOf(loaded);
  if (!stages.video) {
    throw new ValidationError(
      "This project's generation mode does not render clips. Change it to Video segments first.",
    );
  }
  const scene = findScene(loaded, sceneId);
  const previous = chosenAttempt(loaded, sceneId);
  if (!previous) {
    throw new ValidationError(
      `Scene ${scene.sceneNumber} has no generated frames yet. Generate its media first.`,
    );
  }

  const continuity = resolveContinuity(loaded, scene);
  // `continue_video` builds the opening from the previous scene's clip rather
  // than a start frame. Its end image remains a reusable destination.
  const continuing = Boolean(continuity.videoSource);
  if (!continuing && !previous.startImagePath) {
    throw new ValidationError(
      `Scene ${scene.sceneNumber} has no start frame to build a clip from. Regenerate its media instead.`,
    );
  }

  const manifest = await buildVideoManifest({
    sceneId,
    validation: await videoValidation(loaded, scene),
    prompt: scene.prompts.videoPromptSegment,
    negativePrompt: await videoExclusions(
      loaded,
      scene,
      continuity.startImagePrompt ?? scene.prompts.startFramePrompt,
    ),
    imageStart: previous.startImagePath,
    imageEnd: previous.endImagePath,
    videoSource: continuity.videoSource,
    modelStrategy: loaded.project.modelStrategy,
    modelType: loaded.project.videoModel,
    steps: loaded.project.videoSteps,
    acceleratorProfile: loaded.project.videoAcceleratorProfile,
    referenceCompression: loaded.project.referenceCompression,
    frame: frameOf(loaded.project, "video"),
    loras: resolveSceneLoras(loaded.project, sceneId, "video"),
    durationSeconds: scene.trimAtEndSeconds ?? scene.targetDurationSeconds,
    soundscape: scene.prompts.videoSoundscape ?? scene.sfxNotes,
    score: scene.prompts.videoScore ?? scene.musicNotes,
    startFramePrompt: continuity.startImagePrompt ?? scene.prompts.startFramePrompt,
    endFramePrompt: scene.prompts.endFramePrompt,
    cast: await castFor(loaded, scene),
  });
  const job = await runToCompletion(manifest.settings);

  logEvent("scene.video_only", {
    projectId,
    sceneId,
    continuedFromVideo: continuing,
    reusedFrames: continuing ? (previous.endImagePath ? 1 : 0) : previous.endImagePath ? 2 : 1,
  });

  const existing = loaded.attempts?.[sceneId] ?? [];
  const attempt: SceneAttempt = {
    ...previous,
    id: randomUUID(),
    attemptNumber: existing.length + 1,
    videoPath: job.generatedFiles[0],
    promptWarnings: [...(previous.promptWarnings ?? []), ...(manifest.promptWarnings ?? [])],
    // The frames carry over untouched, so the settings that produced them stay
    // on the record; only the clip's manifest is new.
    settingsIds: [
      ...previous.settingsIds.filter((id) => id !== previous.settingsIds.at(-1)),
      manifest.id,
    ],
    approved: false,
    qcResult: undefined,
    createdAt: new Date().toISOString(),
  };

  return persistThenScore(projectId, scene, attempt, existing, loaded, true);
}

export type SceneMediaOptions = {
  /**
   * Called with the WanGP job id as soon as the backend returns it.
   *
   * The durable queue persists it here so a restart mid-render can poll the
   * job rather than resubmit it (SPEC-008 FR-2/FR-4).
   */
  onJobSubmitted?: (jobId: string) => Promise<void> | void;
  /**
   * Stop after the keyframes, even in a project that renders clips.
   *
   * The mirror image of `regenerateSceneVideo`: a changed image prompt, seed or
   * image LoRA moves the frames and nothing else, and re-rendering the clip
   * from frames that are about to be replaced is minutes of GPU time thrown
   * away. The attempt is left without a clip, which is exactly the state
   * `enqueueProjectScenes` already picks up as clip-only.
   */
  framesOnly?: boolean;
};

/**
 * The cast a clip has to carry, with each character's photograph.
 *
 * Resolved unconditionally and handed to every video job, because only
 * `buildVideoManifest` knows which model the job actually lands on — the
 * keyframe variants ignore it and inherit identity from the two frames.
 *
 * It used to be gated on `videoTier` here, which is a different signal from the
 * one that decides the job's shape: the reference pathway keys off the resolved
 * model's family, and the two drift apart the moment a Ref2VA checkpoint is
 * chosen from the model list rather than the tier radio, or arrives as the
 * app-wide default. The result was a reference-mode job composed with no
 * character photographs at all — it renders, and looks like the model failing
 * to hold a face rather than a setting disagreeing with itself.
 */
async function castFor(record: ProjectRecord, scene: Scene): Promise<CastReference[]> {
  return resolveCastSubjects(record, scene);
}

export async function generateSceneMedia(
  projectId: string,
  sceneId: string,
  options: SceneMediaOptions = {},
): Promise<ProjectRecord> {
  const loaded = await getProjectRecord(projectId);
  if (!loaded.storyboard) throw new ValidationError("Generate a storyboard before media");
  requireKeyframeStage(loaded);
  const stages = stagesOf(loaded);
  const renderVideo = stages.video && !options.framesOnly;
  const scene = findScene(loaded, sceneId);
  const record = await ensureSceneSeeds(projectId, loaded, [sceneId]);
  const modelStrategy = record.project.modelStrategy;
  const { imageModel, videoModel } = record.project;

  // Character reference images condition the two keyframes. The video model
  // then inherits that identity for free through image_start / image_end, so
  // references are deliberately not sent on the video job as well.
  // Resolved per frame, since a scene's cast and one frame's cast differ.
  // One pass per opted-in character in the shot, chained.
  const swapSubjects = await sceneFaceSwapSubjects(record, scene);

  const continuity = resolveContinuity(record, scene);
  const continuing = Boolean(continuity.videoSource);

  // A scene either inherits the storyboard-wide selection or replaces it. The
  // manifest builders reconcile these against whichever model they resolve, so
  // a substitution cannot smuggle an incompatible LoRA into the job.
  const imageLoras = resolveSceneLoras(record.project, sceneId, "image");
  const videoLoras = resolveSceneLoras(record.project, sceneId, "video");

  const keyframe = async (
    purpose: "start_frame" | "end_frame",
    prompt: string,
    extraRefs: string[] = [],
  ): Promise<RenderedKeyframe> =>
    renderKeyframe(
      record,
      scene,
      purpose,
      prompt,
      await resolveCastReferenceImages(record, scene, prompt, purpose === "start_frame" ? "start" : "end"),
      extraRefs,
      // Deliberately none: both frames render on the image model first and are
      // corrected together below. WanGP holds one model at a time, so swapping
      // inline made a two-frame scene load image → edit → image → edit.
      [],
    );

  // Continuing from the previous clip supplies the opening state, so it skips
  // the start frame but still renders the destination end frame. Wan2GP can use
  // a source video and an end image together on LTX and H3.
  const start =
    continuing || continuity.startImagePath
      ? null
      : await keyframe("start_frame", scene.prompts.startFramePrompt);

  /**
   * Show the end-frame render the image it has to match.
   *
   * The two frames are otherwise independent text-to-image jobs, so anything
   * the prompt leaves unstated is reinvented — which is how a character ends up
   * in black trousers in one frame and blue jeans in the next. What the
   * reference may dictate depends on where it came from: see MATCH_INSTRUCTION.
   *
   * The reference is this scene's start frame as rendered, before its faces are
   * corrected — the same frame the phased batch conditions on, since it swaps
   * nothing until every keyframe is rendered. An inherited start frame is the
   * exception: it is the previous scene's finished end frame and is already
   * corrected.
   */
  const inheritedStart = Boolean(continuity.startImagePath);
  const referenceFrame = continuity.startImagePath ?? start?.path;
  const conditionOnStartFrame = Boolean(referenceFrame) && conditionEndOnStart(
    record, scene, inheritedStart,
    !inheritedStart && await imageModelEditsSourceFrames(record.project),
  );

  const endPrompt = endFramePromptFor(record, scene, conditionOnStartFrame);
  const end = await keyframe(
    "end_frame",
    endPrompt,
    conditionOnStartFrame && referenceFrame ? [referenceFrame] : [],
  );

  // Both frames are rendered, so the edit model loads once for the pair. A
  // pinned opening frame joins them only when it was pinned as swappable.
  const startToSwap =
    start?.path ?? (continuity.swapStartImage ? continuity.startImagePath : undefined);
  const startSwap = startToSwap
    ? await swapFrame(record, scene, "start_frame", startToSwap, scene.prompts.startFramePrompt, swapSubjects)
    : undefined;
  const endSwap = end.path
    ? await swapFrame(record, scene, "end_frame", end.path, endPrompt, swapSubjects)
    : undefined;

  const startImagePath = startSwap?.path ?? continuity.startImagePath;
  const endImagePath = endSwap?.path;

  // `keyframes_only` stops here: no video model is loaded and the attempt is
  // just the two frames. `framesOnly` asks for the same on this run alone.
  const videoManifest = renderVideo
    ? await buildVideoManifest({
        sceneId,
        validation: await videoValidation(record, scene),
        prompt: scene.prompts.videoPromptSegment,
        negativePrompt: await videoExclusions(
          record,
          scene,
          continuity.startImagePrompt ?? scene.prompts.startFramePrompt,
        ),
        imageStart: startImagePath,
        imageEnd: endImagePath,
        videoSource: continuity.videoSource,
        modelStrategy,
        modelType: videoModel,
        steps: record.project.videoSteps,
        acceleratorProfile: record.project.videoAcceleratorProfile,
        referenceCompression: record.project.referenceCompression,
        frame: frameOf(record.project, "video"),
        loras: videoLoras,
        // The final scene is often shorter than a full segment.
        durationSeconds: scene.trimAtEndSeconds ?? scene.targetDurationSeconds,
        soundscape: scene.prompts.videoSoundscape ?? scene.sfxNotes,
        score: scene.prompts.videoScore ?? scene.musicNotes,
        startFramePrompt: continuity.startImagePrompt ?? scene.prompts.startFramePrompt,
        endFramePrompt: scene.prompts.endFramePrompt,
        cast: await castFor(record, scene),
      })
    : undefined;
  const videoJob = videoManifest
    ? await runToCompletion(videoManifest.settings, { onSubmitted: options.onJobSubmitted })
    : undefined;

  logEvent("scene.continuity", {
    projectId,
    sceneId,
    mode: record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY,
    reusedStartFrame: Boolean(continuity.startImagePath),
    continuedFromVideo: continuing,
    imageRendersSkipped: (continuing ? 1 : 0) + (continuity.startImagePath ? 1 : 0),
  });

  const existing = record.attempts?.[sceneId] ?? [];
  const attempt: SceneAttempt = {
    id: randomUUID(),
    sceneId,
    attemptNumber: existing.length + 1,
    startImagePath,
    endImagePath,
    startImageSourcePath: startSwap?.source,
    endImageSourcePath: endSwap?.source,
    startImageInherited: continuity.startImagePath ? true : undefined,
    startImageImported: openingFrameFor(record, scene) ? true : undefined,
    videoPath: videoJob?.generatedFiles[0],
    promptWarnings: [...(start?.promptWarnings ?? []), ...(end?.promptWarnings ?? []), ...(videoManifest?.promptWarnings ?? [])],
    settingsIds: [start?.id, end?.id, videoManifest?.id].filter(
      (id): id is string => id !== undefined,
    ),
    approved: false,
    createdAt: new Date().toISOString(),
  };
  attempt.frameRenders = rendersInUse([start?.details, end.details], framesOf(attempt));

  return persistThenScore(projectId, scene, attempt, existing, record, renderVideo);
}

/**
 * Re-render one scene's keyframes without paying for its clip.
 *
 * The mirror image of `regenerateSceneVideo`. Changing an image prompt, a seed
 * or an image LoRA moves the frames, and a full regeneration then spends the
 * longest job of the scene rendering a clip from frames the next pass is about
 * to replace — or, worse, from frames that have just been replaced and are
 * being judged.
 *
 * The new attempt deliberately carries no clip. Inventing one by copying the
 * previous attempt's `videoPath` would claim a video built from frames that no
 * longer exist; leaving it empty is both true and useful, because it is the
 * state **Generate all media** already recognises as "frames banked, clip
 * outstanding" and finishes for the price of the clip alone.
 */
export async function regenerateSceneKeyframes(
  projectId: string,
  sceneId: string,
  options: Omit<SceneMediaOptions, "framesOnly"> = {},
): Promise<ProjectRecord> {
  logEvent("scene.keyframes_only", { projectId, sceneId });
  return generateSceneMedia(projectId, sceneId, { ...options, framesOnly: true });
}

/**
 * Apply the face swap to one already-rendered keyframe.
 *
 * The automatic pass runs inline because each frame feeds the next — the end
 * frame is conditioned on the start frame, the next scene inherits the end
 * frame, and the clip is built from both. That ordering is why the swap cannot
 * simply be deferred to the end.
 *
 * This is the repair for when the plan and the render disagree: a shot the
 * Storyboard Agent called faceless that came back with a face in it. It edits
 * the stored frame in place and leaves everything downstream alone, so the
 * caller is responsible for re-rendering whatever already consumed it.
 */
export async function swapAttemptFrame(
  projectId: string,
  sceneId: string,
  purpose: "start_frame" | "end_frame",
): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  const scene = findScene(record, sceneId);
  const attempts = record.attempts?.[sceneId] ?? [];
  const target = attempts.at(-1);
  if (!target) throw new ValidationError("Generate this scene's media before swapping a face.");

  const framePath = purpose === "start_frame" ? target.startImagePath : target.endImagePath;
  if (!framePath) {
    throw new ValidationError(`This attempt has no ${purpose.replace("_", " ")} to swap.`);
  }

  // Swap the render, not a previous swap's output. Feeding an already-swapped
  // frame back in stacks a second pass on the first rather than redoing it.
  const source =
    (purpose === "start_frame" ? target.startImageSourcePath : target.endImageSourcePath) ??
    framePath;

  const subjects = await sceneFaceSwapSubjects(record, scene);
  if (!subjects.length) {
    throw new ValidationError(
      "Face swap needs at least one character in this scene with face swap enabled and a " +
        "reference image.",
    );
  }

  // One pass per character, each editing the last good output.
  let swapped: string | null = null;
  let current = source;
  const present = peopleInFrame(
    record,
    scene,
    purpose === "start_frame" ? scene.prompts.startFramePrompt : scene.prompts.endFramePrompt,
    await resolveProjectCast(record.project),
    purpose === "start_frame" ? "start" : "end",
  );
  const selectedSubjects = subjects.filter((subject) => present.some((person) => person.id === subject.id));
  for (const [index, subject] of selectedSubjects.entries()) {
    const result = await swapFace(current, subject, { sceneId, purpose }, {
      wardrobe: present.find((p) => p.id === subject.id)?.wardrobe,
      others: present.filter((p) => p.id !== subject.id),
    }, {
      projectId,
      sceneId,
      sceneNumber: scene.sceneNumber,
      frame: purpose === "start_frame" ? "start" : "end",
      swap: { character: subject.name, pass: index + 1, of: selectedSubjects.length },
    });
    if (result) {
      current = result;
      swapped = result;
    }
  }
  if (!swapped) {
    throw new ValidationError(
      "The swap did not produce an image. Check that the Qwen Image Edit model and its " +
        "face-swap LoRAs are installed in WanGP.",
    );
  }

  const updated: ProjectRecord = {
    ...record,
    attempts: {
      ...(record.attempts ?? {}),
      [sceneId]: attempts.map((a) =>
        a.id === target.id
          ? {
              ...a,
              ...(purpose === "start_frame"
                ? { startImagePath: swapped, startImageSourcePath: source }
                : { endImagePath: swapped, endImageSourcePath: source }),
            }
          : a,
      ),
    },
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: [
      ...(record.history ?? []),
      {
        at: new Date().toISOString(),
        action: "scene.face_swapped",
        detail: `Scene ${scene.sceneNumber} ${purpose.replace("_", " ")}`,
      },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("face_swap.manual", {
    projectId,
    sceneId,
    purpose,
    characters: subjects.map((s) => s.name),
  });
  return updated;
}

/** Put back the frame as it was rendered, discarding the swap. */
export async function revertAttemptFrame(
  projectId: string,
  sceneId: string,
  purpose: "start_frame" | "end_frame",
): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  const scene = findScene(record, sceneId);
  const attempts = record.attempts?.[sceneId] ?? [];
  const target = attempts.at(-1);
  const source =
    purpose === "start_frame" ? target?.startImageSourcePath : target?.endImageSourcePath;
  if (!target || !source) {
    throw new ValidationError("This frame has no un-swapped original to go back to.");
  }

  const updated: ProjectRecord = {
    ...record,
    attempts: {
      ...(record.attempts ?? {}),
      [sceneId]: attempts.map((a) =>
        a.id === target.id
          ? {
              ...a,
              ...(purpose === "start_frame"
                ? { startImagePath: source, startImageSourcePath: undefined }
                : { endImagePath: source, endImageSourcePath: undefined }),
            }
          : a,
      ),
    },
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: [
      ...(record.history ?? []),
      {
        at: new Date().toISOString(),
        action: "scene.face_swap_reverted",
        detail: `Scene ${scene.sceneNumber} ${purpose.replace("_", " ")}`,
      },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("face_swap.reverted", { projectId, sceneId, purpose });
  return updated;
}

export type ImportFrameResult = {
  record: ProjectRecord;
  /** The following scene whose carried-over start frame was replaced as well. */
  cascadedTo?: { sceneId: string; sceneNumber: number };
  /** This attempt's clip was built from the frame that has just been replaced. */
  clipStale: boolean;
};

/**
 * Pin a supplied image as scene 1's start frame, before anything is generated.
 *
 * Distinct from `importAttemptFrame`, which replaces a frame on an attempt that
 * already exists. That is too late to anchor anything: by the time there is an
 * attempt to import onto, every scene the image was meant to influence has
 * already been rendered against a different picture. A pinned frame is in place
 * first, so scene 1's end frame is conditioned on it and the whole chain
 * descends from it.
 *
 * It is stored, never rendered. Both generation paths skip the start-frame job
 * whenever this is set, so there is no code path that can overwrite it — which
 * is what makes re-running generation safe.
 */
export type PinOpeningFrameResult = {
  record: ProjectRecord;
  /** Set when the upload was centre-cropped to the project's shape. */
  cropped?: { from: ImageSize; to: ImageSize };
};

export async function pinOpeningFrame(
  projectId: string,
  file: File,
  faceSwap: boolean,
): Promise<PinOpeningFrameResult> {
  const record = await getProjectRecord(projectId);

  const expected = {
    aspectRatio: record.project.aspectRatio,
    nominalSize: resolveResolution({
      aspectRatio: record.project.aspectRatio,
      preset: record.project.resolutionPreset,
      fallback: config.defaults.resolution,
    }),
  };

  // A refusal is otherwise invisible server-side: it is a 400, so none of the
  // success telemetry fires and the log shows nothing happened at all.
  let imported: SavedFrame;
  try {
    imported = await saveImportedFrame(projectId, file, expected);
  } catch (err) {
    logEvent("project.opening_frame_rejected", {
      projectId,
      bytes: file.size,
      type: file.type,
      expected: `${expected.aspectRatio} (${expected.nominalSize})`,
      reason: err instanceof Error ? err.message : "unknown",
    });
    throw err;
  }

  const crop = imported.cropped;
  const updated: ProjectRecord = {
    ...record,
    project: {
      ...record.project,
      openingFrame: { path: imported.path, faceSwap },
      updatedAt: new Date().toISOString(),
    },
    history: [
      ...(record.history ?? []),
      {
        at: new Date().toISOString(),
        action: "project.opening_frame_pinned",
        detail: [
          "Opening frame pinned",
          faceSwap ? " (face swap on)" : "",
          crop ? `, cropped ${size(crop.from)} to ${size(crop.to)}` : "",
        ].join(""),
      },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("project.opening_frame_pinned", {
    projectId,
    bytes: file.size,
    faceSwap,
    ...(crop ? { croppedFrom: size(crop.from), croppedTo: size(crop.to) } : {}),
  });
  return { record: updated, ...(crop ? { cropped: crop } : {}) };
}

const size = (value: ImageSize) => `${value.width}x${value.height}`;

/**
 * Release the pinned opening frame, so scene 1 renders its own start frame again.
 *
 * The file itself is left on disk: an attempt generated while the pin was set
 * still points at it, and deleting it would blank a frame the storyboard shows.
 */
export async function unpinOpeningFrame(projectId: string): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  if (!record.project.openingFrame) return record;

  const { openingFrame: _removed, ...project } = record.project;
  const updated: ProjectRecord = {
    ...record,
    project: { ...project, updatedAt: new Date().toISOString() },
    history: [
      ...(record.history ?? []),
      { at: new Date().toISOString(), action: "project.opening_frame_unpinned", detail: "Opening frame released" },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("project.opening_frame_unpinned", { projectId });
  return updated;
}

/**
 * Put a supplied image in place of one of an attempt's rendered keyframes.
 *
 * Sometimes the picture already exists — a photograph, a still from elsewhere,
 * or StoryForge's own first render taken away and edited. Re-rolling a seed
 * until the model reproduces it is not a realistic way to get there.
 *
 * The frame is replaced on the latest attempt in place, exactly as a face swap
 * is, so everything that reads a frame path — the end-frame reference, the clip
 * build, the carried-over start frame of the next scene — picks it up without
 * knowing where the bytes came from. What it deliberately does not do is
 * re-render anything: the clip on this attempt was built from the frame that
 * has just been replaced, and saying so is the caller's job.
 */
export async function importAttemptFrame(
  projectId: string,
  sceneId: string,
  purpose: "start_frame" | "end_frame",
  file: File,
): Promise<ImportFrameResult> {
  const record = await getProjectRecord(projectId);
  const scene = findScene(record, sceneId);
  const attempts = record.attempts?.[sceneId] ?? [];
  const target = attempts.at(-1);
  if (!target) {
    throw new ValidationError(
      "Generate this scene's media first — an imported frame replaces one of an attempt's " +
        "keyframes, so there has to be an attempt to put it on.",
    );
  }

  const imported = (await saveImportedFrame(projectId, file)).path;

  // The swap provenance described the frame that has just gone. Left in place,
  // "undo" would quietly replace the imported image with an old render.
  const replaced: SceneAttempt = {
    ...target,
    ...(purpose === "start_frame"
      ? {
          startImagePath: imported,
          startImageSourcePath: undefined,
          startImageImported: true,
          startImageFromPreview: undefined,
        }
      : {
          endImagePath: imported,
          endImageSourcePath: undefined,
          endImageImported: true,
          endImageFromPreview: undefined,
        }),
  };
  replaced.frameRenders = rendersInUse(target.frameRenders ?? [], framesOf(replaced));

  const nextAttempts: Record<string, SceneAttempt[]> = {
    ...(record.attempts ?? {}),
    [sceneId]: attempts.map((a) => (a.id === target.id ? replaced : a)),
  };

  const cascadedTo = cascadeReplacedEndFrame(
    record,
    scene,
    purpose,
    imported,
    "imported",
    nextAttempts,
  );

  const updated: ProjectRecord = {
    ...record,
    attempts: nextAttempts,
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: [
      ...(record.history ?? []),
      {
        at: new Date().toISOString(),
        action: "scene.frame_imported",
        detail: `Scene ${scene.sceneNumber} ${purpose.replace("_", " ")}`,
      },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("scene.frame_imported", {
    projectId,
    sceneId,
    purpose,
    bytes: file.size,
    cascadedToSceneNumber: cascadedTo?.sceneNumber,
  });

  return {
    record: updated,
    cascadedTo,
    clipStale: Boolean(target.videoPath),
  };
}

/**
 * Carry a replaced end frame into the next scene's start frame.
 *
 * On `reuse_end_frame` the next scene does not render a start frame at all — it
 * shows this one. Leaving its already-generated attempt pointing at the picture
 * that was just replaced would put the two scenes visibly out of step at the
 * cut, which is the single thing that mode exists to prevent.
 *
 * Only an attempt that actually carried the frame is touched. A scene that
 * rendered its own start frame owns it, and the seam rules that stopped it
 * inheriting the first time still apply.
 *
 * Mutates `attempts` in place; returns the scene it reached, if any.
 */
function cascadeReplacedEndFrame(
  record: ProjectRecord,
  scene: Scene,
  purpose: "start_frame" | "end_frame",
  replacement: string,
  origin: "imported" | "preview",
  attempts: Record<string, SceneAttempt[]>,
): { sceneId: string; sceneNumber: number } | undefined {
  if (purpose !== "end_frame") return undefined;
  if ((record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) !== "reuse_end_frame") {
    return undefined;
  }

  const next = record.storyboard?.scenes.find((s) => s.sceneNumber === scene.sceneNumber + 1);
  if (!next) return undefined;
  if (seamBreak(scene, next)) return undefined;

  const nextAttempts = attempts[next.id] ?? [];
  const nextTarget = nextAttempts.at(-1);
  if (!nextTarget?.startImageInherited) return undefined;

  attempts[next.id] = nextAttempts.map((a) =>
    a.id === nextTarget.id
      ? {
          ...a,
          startImagePath: replacement,
          startImageSourcePath: undefined,
          startImageImported: origin === "imported" ? true : undefined,
          startImageFromPreview: origin === "preview" ? true : undefined,
        }
      : a,
  );
  return { sceneId: next.id, sceneNumber: next.sceneNumber };
}

export async function approveAttempt(
  projectId: string,
  sceneId: string,
  attemptId: string,
): Promise<ProjectRecord> {
  const record = await getProjectRecord(projectId);
  const attempts = record.attempts?.[sceneId] ?? [];
  const target = attempts.find((a) => a.id === attemptId);
  if (!target) throw new NotFoundError(`Attempt ${attemptId} not found`);

  let updated = withSceneStatus(record, sceneId, "approved");
  updated = {
    ...updated,
    attempts: {
      ...(updated.attempts ?? {}),
      [sceneId]: attempts.map((a) => ({ ...a, approved: a.id === attemptId })),
    },
    history: [
      ...(updated.history ?? []),
      { at: new Date().toISOString(), action: "scene.approved", detail: sceneId },
    ],
  };
  await repository.update(projectId, updated);
  return updated;
}

export type BulkApprovalResult = {
  approved: number;
  /** Scenes that still block assembly, with the reason they could not be taken. */
  skipped: MissingApproval[];
};

/**
 * Approve the newest usable take for every scene that has one.
 *
 * Eighteen scenes approved a card at a time is the case this answers. What it
 * deliberately does not do is make the project *look* ready: a scene that never
 * rendered, or whose only take produced no video, has nothing to approve and is
 * returned as skipped rather than counted. Assembly reads the same
 * `selectApprovedAttempt` afterwards, so a claim made here that the cut cannot
 * honour would surface immediately anyway.
 *
 * A scene that is already approved is left exactly as it is, even when a newer
 * take exists — choosing an older one is a decision, not a gap to fill.
 *
 * One write for the whole project, not one per scene: a bulk action that fails
 * halfway should not leave a record no one asked for.
 */
export async function approveAllScenes(
  projectId: string,
): Promise<{ record: ProjectRecord; result: BulkApprovalResult }> {
  const record = await getProjectRecord(projectId);
  const attemptsBySceneId = { ...(record.attempts ?? {}) };
  const skipped: MissingApproval[] = [];
  const approvedSceneIds: string[] = [];

  for (const scene of record.storyboard?.scenes ?? []) {
    if (!selectApprovedAttempt(record, scene.id).reason) continue;

    const attempts = attemptsBySceneId[scene.id] ?? [];
    const usable = bulkApprovableAttempt(record, scene.id);
    if (!usable) {
      skipped.push({
        sceneId: scene.id,
        sceneNumber: scene.sceneNumber,
        sceneTitle: scene.title,
        reason: attempts.length ? "no_approved_attempt" : "no_attempt",
      });
      continue;
    }

    attemptsBySceneId[scene.id] = attempts.map((a) => ({ ...a, approved: a.id === usable.id }));
    approvedSceneIds.push(scene.id);
  }

  if (!approvedSceneIds.length) {
    return { record, result: { approved: 0, skipped } };
  }

  const at = new Date().toISOString();
  let updated: ProjectRecord = { ...record, attempts: attemptsBySceneId };
  for (const sceneId of approvedSceneIds) {
    updated = withSceneStatus(updated, sceneId, "approved");
  }
  updated = {
    ...updated,
    history: [
      ...(updated.history ?? []),
      { at, action: "scenes.approved", detail: `${approvedSceneIds.length} scenes` },
    ],
  };

  await repository.update(projectId, updated);
  logEvent("scenes.bulk_approved", {
    projectId,
    approved: approvedSceneIds.length,
    skipped: skipped.length,
  });
  return { record: updated, result: { approved: approvedSceneIds.length, skipped } };
}
