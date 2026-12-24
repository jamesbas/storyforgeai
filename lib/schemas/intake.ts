import { z } from "zod";
import { loraSelectionSetSchema, sceneLoraMapSchema } from "@/lib/schemas/lora";
import { MAX_REFERENCE_IMAGES } from "@/lib/schemas/character";
import { imageAcceleratorProfileForSchema, imageGuidanceForSchema, imageStepsForSchema } from "@/lib/schemas/project";
import { REFERENCE_COMPRESSION_LEVELS } from "@/lib/wangp/reference-compression";
import {
  ASPECT_RATIOS,
  CREATIVE_MODES,
  DEFAULT_SCENE_CONTINUITY,
  DIALOGUE_DEPTHS,
  GENERATION_MODES,
  KEYFRAME_CHECK_MODES,
  KEYFRAME_RESOLUTION_PRESETS,
  MAX_AFTERMATH_SCENES,
  MAX_CLIMAX_CHARACTERS,
  MAX_CONCEPT_CHARACTERS,
  MAX_SEGMENT_SECONDS,
  MIN_SEGMENT_SECONDS,
  MODEL_STRATEGIES,
  RESOLUTION_PRESETS,
  SCENE_CONTINUITY_MODES,
  SEGMENT_SECONDS,
} from "@/lib/types";

/** Stated in characters because that is what the form can count as you type. */
const conceptField = z
  .string()
  .min(1, "concept is required")
  .max(
    MAX_CONCEPT_CHARACTERS,
    `concept is limited to ${MAX_CONCEPT_CHARACTERS.toLocaleString("en-GB")} characters`,
  );

const climaxField = z
  .string()
  .trim()
  .max(MAX_CLIMAX_CHARACTERS, `the climax is limited to ${MAX_CLIMAX_CHARACTERS} characters`);

const aftermathField = z.number().int().min(0).max(MAX_AFTERMATH_SCENES);

/**
 * Intake validation for the New Project form and POST /api/projects.
 * Permissive defaults keep the demo path frictionless (spec Section 2.1).
 */
export const createProjectSchema = z.object({
  concept: conceptField,
  /**
   * What was in the concept box before an Expand with AI suggestion replaced
   * it. Sent only when one was accepted; absent means `concept` is the user's
   * own text. May be blank: a concept written from images alone had none.
   */
  typedConcept: z
    .string()
    .max(
      MAX_CONCEPT_CHARACTERS,
      `concept is limited to ${MAX_CONCEPT_CHARACTERS.toLocaleString("en-GB")} characters`,
    )
    .optional(),
  requestedDurationSeconds: z.number().int().positive().max(3600),
  /** Clip length. Shorter segments mean more scenes for the same runtime. */
  segmentSeconds: z
    .number()
    .int()
    .min(MIN_SEGMENT_SECONDS)
    .max(MAX_SEGMENT_SECONDS)
    .default(SEGMENT_SECONDS),
  aspectRatio: z.enum(ASPECT_RATIOS).default("16:9"),
  /**
   * Keyframe quality. Absent lets the project choose: Native where its image
   * model has a known native size at this aspect ratio, Standard otherwise
   * (SPEC-014 Step 8). Clips stay at Standard when the keyframes are Native.
   */
  resolutionPreset: z.enum(KEYFRAME_RESOLUTION_PRESETS).optional(),
  style: z.string().min(1).default("cinematic"),
  tone: z.string().min(1).default("neutral"),
  audience: z.string().optional(),
  creativeMode: z.enum(CREATIVE_MODES).default("film_short"),
  narrationRequired: z.boolean().default(false),
  dialogueRequired: z.boolean().default(false),
  /** How much the scenes speak. See `DIALOGUE_DEPTHS`. */
  dialogueDepth: z.enum(DIALOGUE_DEPTHS).default("auto"),
  musicRequired: z.boolean().default(false),
  sfxRequired: z.boolean().default(false),
  generationMode: z.enum(GENERATION_MODES).default("video_segments"),
  /** Grade finished scenes with the QC agent. Off unless asked for. */
  qcEnabled: z.boolean().default(false),
  modelStrategy: z.enum(MODEL_STRATEGIES).default("auto"),
  imageModel: z.string().optional(),
  videoModel: z.string().optional(),
  /** Reuse saved character descriptions for this project's cast. */
  useCharacterLibrary: z.boolean().default(false),
  characterIds: z.array(z.string()).default([]),
  /** Use character photographs to condition the keyframes. */
  useCharacterReferenceImages: z.boolean().default(false),
  /** Per-character wardrobe for this project, keyed by character id. */
  characterWardrobe: z.record(z.string()).default({}),
  /** How each scene joins the previous one. See DEFAULT_SCENE_CONTINUITY. */
  sceneContinuity: z.enum(SCENE_CONTINUITY_MODES).default(DEFAULT_SCENE_CONTINUITY),
  /** Show the image model the start frame when it renders the closing frame. */
  endFrameReferences: z.boolean().default(false),
  /** What the climax is. Blank means the Story Architect decides. */
  climax: climaxField.optional(),
  /** Closing scenes after the climax. Absent means the automatic budget. */
  aftermathScenes: aftermathField.optional(),
  /** Record and check where bodies and objects are. See projectSchema.physicalChecks. */
  physicalChecks: z.enum(["on", "off"]).default("on"),
});

/**
 * Input for the concept helper on the New Project form.
 *
 * The settings beside the concept travel with it because a rewrite that ignores
 * the running time or the tone reads as someone else's idea — a 30-second piece
 * described as a three-act story is worse than the sentence it replaced.
 */
/**
 * The concept may be blank here, unlike on a project: with reference images
 * attached, a blank note asks for a concept written from the pictures alone.
 * The route refuses a blank note with nothing to read.
 */
export const enhanceConceptSchema = z.object({
  concept: z
    .string()
    .max(
      MAX_CONCEPT_CHARACTERS,
      `concept is limited to ${MAX_CONCEPT_CHARACTERS.toLocaleString("en-GB")} characters`,
    ),
  requestedDurationSeconds: z.number().int().positive().max(3600),
  style: z.string().min(1).default("cinematic"),
  tone: z.string().min(1).default("neutral"),
  audience: z.string().optional(),
  creativeMode: z.enum(CREATIVE_MODES).default("film_short"),
});

export type EnhanceConceptInput = z.infer<typeof enhanceConceptSchema>;

/** Audience, tone or style: any wording, since it goes into prompts as it is. */
const storyWording = z.string().trim().min(1).max(500).optional();

/**
 * Settings that can be changed after creation.
 *
 * Model pins and the story's audience, tone and style only affect what is
 * written or rendered next, so they are always safe to edit.
 * `segmentSeconds` is not here: it changes scene boundaries and is handled by
 * its own guarded path in the project service.
 */
export const updateProjectModelsSchema = z.object({
  audience: storyWording,
  tone: storyWording,
  style: storyWording,
  imageModel: z.string().nullable().optional(),
  videoModel: z.string().nullable().optional(),
  /**
   * How far the pipeline is allowed to run. Editable because the answer changes
   * as a project matures — you plan first, then decide to render.
   */
  generationMode: z.enum(GENERATION_MODES).optional(),
  /**
   * Image denoising steps for one model: `{ modelType, steps }` sets it,
   * `steps: null` removes it. Undefined leaves every model's count alone.
   */
  imageStepsFor: imageStepsForSchema.optional(),
  /**
   * Image Guidance (CFG) for one model: `{ modelType, guidance }` sets it,
   * `guidance: null` removes it. Undefined leaves every model's value alone.
   */
  imageGuidanceFor: imageGuidanceForSchema.optional(),
  /**
   * Accelerator profile for one image model: `{ modelType, profileId }` sets
   * it, `profileId: null` removes it. Undefined leaves every model's alone.
   */
  imageAcceleratorProfileFor: imageAcceleratorProfileForSchema.optional(),
  /** Video denoising steps. Undefined means "decide from the model and its LoRA stack". */
  videoSteps: z.number().int().min(1).max(200).nullable().optional(),
  /** WanGP accelerator profile id for the video model; null clears it. */
  videoAcceleratorProfile: z.string().min(1).nullable().optional(),
  /** MiniMax H3 reference compression. */
  referenceCompression: z.enum(REFERENCE_COMPRESSION_LEVELS).optional(),
  /**
   * Frame quality. Editable because it is the usual draft-then-final dial:
   * rough out a storyboard cheaply, then re-render the keepers at high.
   * Keyframes alone may choose `native` (SPEC-014 M5).
   */
  resolutionPreset: z.enum(KEYFRAME_RESOLUTION_PRESETS).optional(),
  /** Clip frame quality, when it should differ from the keyframes. Never `native`. */
  videoResolutionPreset: z.enum(RESOLUTION_PRESETS).optional(),
  /** Which MiniMax H3 variant clips render on. See `projectSchema.videoTier`. */
  videoTier: z.enum(["fl2va", "ref2va"]).optional(),
  /**
   * Clip length. Editable after creation because the video model is, and a
   * model pinned later can want a different length than the one chosen at
   * intake. Rewrites every existing scene's target duration.
   */
  segmentSeconds: z.number().int().min(MIN_SEGMENT_SECONDS).max(MAX_SEGMENT_SECONDS).optional(),
  /** Whether finished scenes are graded by the QC agent. */
  qcEnabled: z.boolean().optional(),
  /** How much the scenes speak; read by the next storyboard generation. */
  dialogueDepth: z.enum(DIALOGUE_DEPTHS).optional(),
  /** Default scene-check depth, and whether reruns check their scenes first. */
  sceneCheckDepth: z.enum(["quick", "deep"]).optional(),
  checkFirst: z.enum(["off", "quick", "deep"]).optional(),
  /** Whether a batch checks each scene's keyframes as they render. */
  keyframeCheck: z.enum(KEYFRAME_CHECK_MODES).optional(),
  /** Whether physical state is recorded and checked, from the next prompts written. */
  physicalChecks: z.enum(["on", "off"]).optional(),
  /** Whether impossible poses in what StoryForge writes are corrected or only reported. */
  physicalFixes: z.enum(["auto", "all", "flag"]).optional(),
  /**
   * Continuity affects only scenes generated from here on, so like the model
   * pins it stays editable for the life of the project.
   */
  sceneContinuity: z.enum(SCENE_CONTINUITY_MODES).optional(),
  /** Costume changes between projects, so it stays editable after creation. */
  characterWardrobe: z.record(z.string()).optional(),
  /** Whether a character's reference photograph conditions the keyframes. */
  useCharacterReferenceImages: z.boolean().optional(),
  /** Whether a character's photograph is sent to a reference-to-video model. */
  videoCharacterReferences: z.boolean().optional(),
  /** How many photographs per character reach a reference-to-video model. */
  videoReferencesPerCharacter: z.number().int().min(1).max(MAX_REFERENCE_IMAGES).optional(),
  /** Whether a carried-over frame conditions the end frame rendered against it. */
  endFrameReferences: z.boolean().optional(),
  /**
   * Storyboard-wide LoRA stack. Like the model pins it only affects future
   * generations, so it stays editable for the life of the project.
   */
  loras: loraSelectionSetSchema.optional(),
  /** Per-scene LoRA overrides, keyed by scene id. */
  sceneLoras: sceneLoraMapSchema.optional(),
  /**
   * What the climax is, and how many scenes follow it. Editable because the
   * story is, but changing either makes the arc out of date — the canvas says
   * so. Null or blank clears it back to the Story Architect's own judgement.
   */
  climax: climaxField.nullable().optional(),
  aftermathScenes: aftermathField.nullable().optional(),
});

export type UpdateProjectModelsInput = z.infer<typeof updateProjectModelsSchema>;

/** A project's display name. Trimmed, since a title of spaces reads as blank. */
export const renameProjectSchema = z.object({
  title: z.string().trim().min(1).max(200),
});

export type CreateProjectInput = z.input<typeof createProjectSchema>;
export type CreateProjectValues = z.infer<typeof createProjectSchema>;
