import type { Project } from "@/lib/schemas/project";
import { DEFAULT_SCENE_CONTINUITY } from "@/lib/types";
import { config } from "@/lib/config";

/**
 * Whether a project's keyframe jobs will carry reference images, asked at the
 * project level because the model choice depends on it before anything runs.
 *
 * Kept apart from `media-service` (which re-exports all three) so that
 * `wangp-service` can ask without importing the render pipeline that imports it.
 */

/**
 * Whether this project will hand a rendered frame back to the image model as a
 * reference, independently of the character library.
 *
 * Turning character reference photographs off does not make a project
 * reference-free: under `reuse_end_frame` every scene from the second onward
 * renders its end frame against the frame it inherited, and that is a reference
 * image like any other. A model that accepts none — Krea 2 Turbo, Z-Image —
 * therefore renders scene 1 on the pin and is substituted for every scene after
 * it, taking its family's LoRAs with it. Asked at the project level because
 * that is the question the settings screen has to answer before anything runs.
 */
export function sendsFrameReferences(project: Project): boolean {
  if (project.endFrameReferences === false) return false;
  const mode = project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY;
  return mode === "reuse_end_frame" && config.media.endFrameReferencesStartFrame;
}

/** Whether pinned characters' photographs go with each keyframe job. */
export function sendsCharacterReferences(project: Project): boolean {
  return Boolean(project.useCharacterLibrary && project.characterIds?.length) &&
    project.useCharacterReferenceImages !== false;
}

/**
 * Whether keyframe jobs carry reference images for either reason, which is
 * what decides the model they run on: a pin that accepts none is substituted.
 */
export function projectNeedsReferenceImages(project: Project): boolean {
  return sendsCharacterReferences(project) || sendsFrameReferences(project);
}
