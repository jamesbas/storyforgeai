import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";
import { imageRenderDetailsSchema } from "@/lib/schemas/render-details";

/** QC result (spec Section 16). */
export const qcResultSchema = z.object({
  passed: z.boolean(),
  score: z.number().min(0).max(1),
  severity: z.enum(["none", "minor", "major", "critical"]),
  issues: z.array(z.string()),
  matchedRequirements: z.array(z.string()),
  regenerationInstructions: maybe(z.string()),
});
export type QCResult = z.infer<typeof qcResultSchema>;

/** A single generation attempt for a scene (spec Section 6.7). */
export const sceneAttemptSchema = z.object({
  id: z.string(),
  sceneId: z.string(),
  attemptNumber: z.number().int().positive(),
  startImagePath: maybe(z.string()),
  endImagePath: maybe(z.string()),
  /**
   * The keyframes as rendered, before any face swap. Kept so a manual swap
   * works from the original rather than stacking a second pass on the first,
   * and so a swap can be undone. Absent when nothing was swapped.
   */
  startImageSourcePath: maybe(z.string()),
  endImageSourcePath: maybe(z.string()),
  /**
   * The start frame is the previous scene's end frame, so this scene's own
   * start-frame prompt was never rendered. Recorded because the Prompts panel
   * would otherwise show text that had no effect on the image.
   */
  startImageInherited: maybe(z.boolean()),
  /**
   * The frame was supplied by hand rather than rendered. Same reason as
   * `startImageInherited`: the scene's prompt, seed and LoRAs describe an image
   * that is not the one on the record, and the card has to say so.
   */
  startImageImported: maybe(z.boolean()),
  endImageImported: maybe(z.boolean()),
  /**
   * The frame is a keyframe preview the user kept, rather than one this attempt
   * rendered. Tracked apart from `startImageImported` because the two differ in
   * the one place it matters: a preview was sampled from the scene's pinned seed
   * against its current prompt, so the seed still describes it.
   */
  startImageFromPreview: maybe(z.boolean()),
  endImageFromPreview: maybe(z.boolean()),
  videoPath: maybe(z.string()),
  audioPath: maybe(z.string()),
  settingsIds: z.array(z.string()),
  promptWarnings: maybe(z.array(z.string())),
  /** What each rendered keyframe was sent, matched to a frame by file. Absent on older attempts. */
  frameRenders: maybe(z.array(imageRenderDetailsSchema)),
  qcResult: maybe(qcResultSchema),
  approved: z.boolean(),
  createdAt: z.string(),
});
export type SceneAttempt = z.infer<typeof sceneAttemptSchema>;

/**
 * A one-off keyframe render, kept deliberately outside `attempts`.
 *
 * Iterating on a prompt should not cost a full scene — two images and a video is
 * minutes of GPU time to judge a change visible in a single still. But a partial
 * attempt would be worse than useless: media listing and assembly both take the
 * newest attempt for a scene, so a keyframe-only entry would mask a finished
 * clip. Previews therefore live in their own map, are never approved, and are
 * never assembled.
 */
export const scenePreviewSchema = z.object({
  startFramePath: maybe(z.string()),
  endFramePath: maybe(z.string()),
  updatedAt: z.string(),
  promptWarnings: maybe(z.array(z.string())),
  frameRenders: maybe(z.array(imageRenderDetailsSchema)),
});
export type ScenePreview = z.infer<typeof scenePreviewSchema>;
