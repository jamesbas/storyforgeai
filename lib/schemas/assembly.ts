import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";

/** Most that may be cut from either end of a clip. */
export const MAX_CLIP_TRIM_SECONDS = 1;
/** Slider granularity — about one frame at the 16–24 fps WanGP renders at. */
export const CLIP_TRIM_STEP_SECONDS = 0.05;

/** Snap a trim to the slider grid and its 0–1s range. */
export function snapTrimSeconds(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const clamped = Math.min(MAX_CLIP_TRIM_SECONDS, value);
  return Number((Math.round(clamped / CLIP_TRIM_STEP_SECONDS) * CLIP_TRIM_STEP_SECONDS).toFixed(2));
}

const trimSecondsSchema = z
  .number()
  .min(0)
  .max(MAX_CLIP_TRIM_SECONDS)
  .transform(snapTrimSeconds);

/**
 * Seconds cut from the head and tail of a scene's clip at assembly.
 *
 * WanGP clips often hold still for a beat at either end; cutting it away is
 * what makes consecutive scenes read as one continuous action.
 */
export const clipTrimSchema = z.object({
  startSeconds: trimSecondsSchema.default(0),
  endSeconds: trimSecondsSchema.default(0),
});
export type ClipTrim = z.infer<typeof clipTrimSchema>;

/**
 * A scene's own trim, bound to the take it was set on.
 *
 * A held beat is a property of one render, not of the scene: a re-render pauses
 * in different places, so its trim starts over. Every new clip is a new attempt,
 * so the binding is the attempt id. Optional only so a malformed entry parses
 * and is ignored rather than breaking the record; an unbound trim never applies.
 */
export const sceneTrimSchema = clipTrimSchema.extend({
  attemptId: z.string().optional(),
});
export type SceneTrim = z.infer<typeof sceneTrimSchema>;

export const finalCutClipSchema = z.object({
  sceneId: z.string(),
  sceneNumber: z.number().int().positive(),
  /**
   * The approved attempt this clip was cut from. Optional so assemblies
   * written before attempt provenance existed still parse.
   */
  attemptId: maybe(z.string()),
  path: z.string(),
  /** Seconds this clip occupies in the cut, after any head/tail trim. */
  durationSeconds: z.number().positive(),
  /** Trims actually applied, which may be less than requested on a very short clip. */
  trimStartSeconds: maybe(z.number().nonnegative()),
  trimEndSeconds: maybe(z.number().nonnegative()),
  transitionIn: z.string(),
  transitionOut: z.string(),
});
export type FinalCutClip = z.infer<typeof finalCutClipSchema>;

export const finalCutPlanSchema = z.object({
  projectId: z.string(),
  clips: z.array(finalCutClipSchema),
  totalDurationSeconds: z.number().nonnegative(),
  finalTrimSeconds: z.number().int().nonnegative(),
  /** Whether the cut's audio was loudness-normalized. */
  loudnessNormalized: maybe(z.boolean()),
});
export type FinalCutPlan = z.infer<typeof finalCutPlanSchema>;

/**
 * A change to the assembly settings. `sceneTrims` replaces the whole map, so a
 * scene that goes back to the project trim simply drops out of it; each entry
 * names the take it trims. A null `clipTrim` clears the project default.
 */
export const assemblySettingsPatchSchema = z
  .object({
    clipTrim: clipTrimSchema.nullable().optional(),
    sceneTrims: z.record(clipTrimSchema.extend({ attemptId: z.string().min(1) })).optional(),
    loudnessNormalize: z.boolean().optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "Provide at least one setting to update.",
  });
export type AssemblySettingsPatch = z.infer<typeof assemblySettingsPatchSchema>;

export const assemblySchema = z.object({
  plan: finalCutPlanSchema,
  roughCutPath: z.string(),
  finalPath: z.string().optional(),
  createdAt: z.string(),
});
export type Assembly = z.infer<typeof assemblySchema>;
