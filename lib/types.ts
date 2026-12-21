/**
 * Single source of truth for domain enumerations.
 * Declared as const arrays + derived union types so the same values are reused
 * across Zod schemas, the data layer, and tests (generic-build-spec Section 5.3).
 */

export const ASPECT_RATIOS = ["16:9", "9:16", "1:1", "custom"] as const;
export type AspectRatio = (typeof ASPECT_RATIOS)[number];

export const RESOLUTION_PRESETS = ["draft", "standard", "high"] as const;
export type ResolutionPreset = (typeof RESOLUTION_PRESETS)[number];

/**
 * Keyframe quality adds `native`: the rendering model's own best size, when
 * one is known (SPEC-014 M5). Clips never take it; `videoResolutionPreset`
 * and the create form keep `RESOLUTION_PRESETS`.
 */
export const KEYFRAME_RESOLUTION_PRESETS = [...RESOLUTION_PRESETS, "native"] as const;
export type KeyframeResolutionPreset = (typeof KEYFRAME_RESOLUTION_PRESETS)[number];

/** How much of a scene is spoken: a conversation, one short line, or none. */
export const DIALOGUE_MODES = ["full", "brief", "silent"] as const;
export type DialogueMode = (typeof DIALOGUE_MODES)[number];

/**
 * How much a project's scenes speak. `auto` lets the storyboard choose each
 * scene's mode from its beat; `full` and `brief` hold every scene with someone
 * in it to that mode, and leave only scenes with nobody on screen silent.
 */
export const DIALOGUE_DEPTHS = ["auto", "full", "brief"] as const;
export type DialogueDepth = (typeof DIALOGUE_DEPTHS)[number];

export const GENERATION_MODES = [
  "storyboard_only",
  "keyframes_only",
  "video_segments",
  "full_auto",
] as const;
export type GenerationMode = (typeof GENERATION_MODES)[number];

/**
 * What each generation mode permits.
 *
 * The modes are cumulative stages of one pipeline, so this is the single place
 * that decides how far a project is allowed to run. Enforced in the services
 * rather than only hidden in the UI: a mode that merely greys out a button is
 * a suggestion, and the API is reachable without it.
 *
 * Assembly rides with video rather than being reserved for `full_auto`. It is a
 * manual step over clips that already exist, so forbidding it would only strand
 * a project that had finished rendering. What `full_auto` adds is that nobody
 * has to press start.
 */
export function generationStages(mode: GenerationMode): {
  keyframes: boolean;
  video: boolean;
  assembly: boolean;
  /** Whether generating the storyboard should start the media queue by itself. */
  autoStart: boolean;
} {
  const video = mode === "video_segments" || mode === "full_auto";
  return {
    keyframes: mode !== "storyboard_only",
    video,
    assembly: video,
    autoStart: mode === "full_auto",
  };
}

export const MODEL_STRATEGIES = [
  "auto",
  "prefer_wan",
  "prefer_ltx",
  "prefer_hunyuan",
  "manual",
] as const;
export type ModelStrategy = (typeof MODEL_STRATEGIES)[number];

export const CREATIVE_MODES = [
  "film_short",
  "microdrama",
  "youtube_video",
  "shorts_reels_tiktok",
  "brand_ad",
  "product_demo",
  "educational_explainer",
  "ai_avatar",
  "social_campaign",
] as const;
export type CreativeMode = (typeof CREATIVE_MODES)[number];

export const PROJECT_STATUSES = [
  "draft",
  "storyboard_ready",
  "generating",
  "needs_review",
  "approved",
  "assembled",
  "failed",
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const SCENE_STATUSES = [
  "planned",
  "ready",
  "generating",
  "generated",
  "needs_review",
  "approved",
  "failed",
] as const;
export type SceneStatus = (typeof SCENE_STATUSES)[number];

export const VARIANT_TYPES = [
  "concept",
  "story",
  "visual_style",
  "hook",
  "scene",
  "platform_cut",
] as const;
export type VariantType = (typeof VARIANT_TYPES)[number];

export const SEGMENT_SECONDS = 20;

/**
 * How each scene's video connects to the one before it.
 *
 * Scenes are rendered as independent jobs, so by default nothing ties scene 3
 * to scene 2 beyond the prompt. These modes trade render cost against visual
 * continuity at the seam.
 *
 * - `cut`             Fresh start and end keyframes per scene. Correct when
 *                     scenes are separate shots — reusing a frame across a hard
 *                     cut reads as a freeze, not a flow.
 * - `reuse_end_frame` Scene N+1 starts from scene N's end frame. Saves one
 *                     image render per boundary and guarantees the seam
 *                     matches, but only makes sense for continuous action, so
 *                     it yields to a planned cut: a scene whose shot size
 *                     differs from its predecessor's, or whose `transitionIn`
 *                     names a transition, renders its own start frame.
 * - `continue_video`  Scene N+1 continues from scene N's rendered clip via the
 *                     video model's own continuation support. Best motion
 *                     continuity; needs a model advertising `video.continue`.
 */
export const SCENE_CONTINUITY_MODES = ["cut", "reuse_end_frame", "continue_video"] as const;
export type SceneContinuityMode = (typeof SCENE_CONTINUITY_MODES)[number];

/** What a batch does with each scene's keyframes as they render (SPEC-013 Phase 3). */
export const KEYFRAME_CHECK_MODES = ["off", "flag", "rerender"] as const;
export type KeyframeCheckMode = (typeof KEYFRAME_CHECK_MODES)[number];

/**
 * The mode used when a project does not state one.
 *
 * Named rather than repeated as a literal because it is applied in several
 * places — the create form, the runtime resolver, and the labels — and those
 * drifting apart would mean the UI advertising one default while generation
 * used another.
 *
 * `reuse_end_frame` is the default because most projects here are one continuous
 * piece rather than a reel of unrelated shots: it makes each seam match exactly
 * and cuts image renders from 2N to N+1. Set `cut` per project when scenes are
 * genuinely separate.
 */
export const DEFAULT_SCENE_CONTINUITY: SceneContinuityMode = "reuse_end_frame";

/**
 * Bounds for a configurable clip length. The ceiling is the video model's native
 * window (LTX-2 defaults to video_length 481 = 20s at 24fps); going beyond it
 * needs WanGP's sliding-window mode, which costs proportionally more time and
 * drifts in subject coherence. The floor keeps a clip long enough to carry a
 * camera move.
 */
export const MIN_SEGMENT_SECONDS = 5;
export const MAX_SEGMENT_SECONDS = 20;

/**
 * How long a concept may be.
 *
 * Not a storage limit — the record has never capped it. The bound exists
 * because every planning agent is handed the whole concept, and a concept that
 * overruns the planning model's context window makes each of them fall back to
 * the deterministic builder, which looks like a bad film rather than an error.
 * Roughly 5,000 tokens, so it fits a small local model with room for the rest
 * of the payload.
 */
export const MAX_CONCEPT_CHARACTERS = 20_000;

/**
 * The user's one-line statement of what the climax is. A line, not a second
 * concept: it names an event the concept already describes.
 */
export const MAX_CLIMAX_CHARACTERS = 300;

/**
 * The most closing scenes a user may ask for after the climax. The automatic
 * budget never exceeds two and is the right default, since a model left to
 * itself fills a longer tail with reaction shots. A concept can still describe
 * several things that happen after its named climax — a 17-scene piece whose
 * climax is followed by an exchange, a farewell and a fade-out needs four — and
 * with the cap at three there was no way to say so: the arc was flagged for an
 * overlong tail whatever the user chose. The scene count bounds it further, so
 * the climax always keeps a scene of its own.
 */
export const MAX_AFTERMATH_SCENES = 8;
