import { z } from "zod";
import { imageRenderDetailsSchema } from "@/lib/schemas/render-details";

/** WanGP model as returned by MCP discovery (spec Section 5.2 / 11.3). */
export const wangpModelSchema = z.object({
  modelType: z.string(),
  name: z.string(),
  metadata: z.object({
    mainOutput: z.enum(["image", "video", "audio"]),
    /**
     * Everything the model emits. A video model that also renders a soundtrack
     * (WanGP `returns_audio`, e.g. LTX-2) reports ["video", "audio"].
     */
    outputs: z.array(z.enum(["image", "video", "audio"])).optional(),
    inputs: z.array(z.enum(["text", "image", "video", "audio"])),
    mediaInputs: z
      .object({
        image: z
          .object({
            start: z.boolean().optional(),
            end: z.boolean().optional(),
            reference: z.boolean().optional(),
            /**
             * Accepts a *list* of references rather than a single one.
             *
             * WanGP publishes `multiple_references` beside `reference`, and the
             * distinction matters: `reference` alone means one picture, so
             * sending a second is not a richer answer but a discarded one.
             */
            multipleReferences: z.boolean().optional(),
            /** Total reference images, including a carried scene frame, when published. */
            maxReferences: z.number().int().nonnegative().optional(),
          })
          .optional(),
        audio: z
          .object({
            /** Accepts an audio prompt / voice sample (lip-sync, voice cloning). */
            prompt: z.boolean().optional(),
            /**
             * Accepts voice or sound *references* (`audio_guide`..`audio_guide3`)
             * whose identity is reused in newly generated audio, as opposed to a
             * soundtrack it keeps. WanGP `reference_audio_enabled`.
             */
            reference: z.boolean().optional(),
            /** Produces an audio track. */
            output: z.boolean().optional(),
          })
          .optional(),
        video: z
          .object({
            /** Can continue a generation from a supplied source clip. */
            continue: z.boolean().optional(),
            /** Can continue from the last clip WanGP generated. */
            last: z.boolean().optional(),
          })
          .optional(),
      })
      .optional(),
    supportsLora: z.boolean().optional(),
    /**
     * WanGP model family ("flux2", "ltx2", "qwen", …) and the base weights a
     * variant derives from ("ltx2_22B"). Together they route a model to its
     * LoRA directory: WanGP stores LoRAs per family under `loras/<dir>`.
     */
    family: z.string().optional(),
    baseModelType: z.string().optional(),
    /**
     * Whether the weights are present locally. WanGP happily accepts a job for
     * a model it does not have and downloads it first, which can mean tens of
     * gigabytes before anything renders.
     */
    availability: z.enum(["available", "partial", "missing"]).optional(),
    vramProfile: z.enum(["low", "medium", "high"]).optional(),
    qualityRank: z.number().optional(),
    recommendedFps: z.array(z.number()).optional(),
    maxFrames: z.number().optional(),
  }),
});
export type WangpModel = z.infer<typeof wangpModelSchema>;

export const wangpFieldSchema = z.object({
  name: z.string(),
  type: z.string(),
  allowed: z.array(z.unknown()).optional(),
  /** Published numeric bounds, when the model schema declares them. */
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  /** JSON Schema array bound, used for the total image_refs capacity. */
  maxItems: z.number().int().nonnegative().optional(),
});

/**
 * Flags WanGP's contract-v2 model definition publishes about how a checkpoint
 * samples. Read by `lib/wangp/image-capabilities.ts`.
 *
 * Present only on v2 schemas whose definition declares at least one of
 * `accelerated`, `guidance_max_phases`, `no_negative_prompt` or `NAG`. Held in
 * the live client's memory cache and never written to a project record.
 */
export const wangpModelCapabilitiesSchema = z.object({
  /** "native" for a distilled checkpoint. */
  accelerated: z.string().optional(),
  /** 0 = guidance-free. */
  guidanceMaxPhases: z.number().optional(),
  noNegativePrompt: z.boolean().optional(),
  /** Present iff the definition enables NAG; the range is its `NAG_scale` slider. */
  nag: z.object({ min: z.number(), max: z.number() }).optional(),
  /** The definition's architecture, else the base model type. */
  architecture: z.string().optional(),
  /** e.g. "4480x4480". */
  resolutionBudget: z.string().optional(),
  /** MCP server version from the initialize handshake, e.g. "1.30.0". */
  serverVersion: z.string().optional(),
});
export type WangpModelCapabilities = z.infer<typeof wangpModelCapabilitiesSchema>;

export const wangpModelSchemaSchema = z.object({
  modelType: z.string(),
  defaultSettings: z.record(z.unknown()),
  fields: z.array(wangpFieldSchema),
  /** Model-defined dropdown values carried inside custom_settings. */
  customSettings: z.array(z.object({
    id: z.string(),
    label: z.string().optional(),
    allowed: z.array(z.string()),
  })).optional(),
  capabilities: wangpModelCapabilitiesSchema.optional(),
});
export type WangpModelSchema = z.infer<typeof wangpModelSchemaSchema>;

export const WANGP_JOB_STATUSES = [
  "submitted",
  "running",
  "completed",
  "failed",
  "cancelled",
] as const;
export const wangpJobStatusSchema = z.enum(WANGP_JOB_STATUSES);

export const wangpJobSchema = z.object({
  id: z.string(),
  status: wangpJobStatusSchema,
  progress: z.number().min(0).max(100),
  /** What WanGP says it is doing, e.g. "loading_model", and the step it is on. Only while running. */
  phase: z.string().optional(),
  step: z.number().optional(),
  totalSteps: z.number().optional(),
  generatedFiles: z.array(z.string()),
  errors: z.array(z.string()),
});
export type WangpJob = z.infer<typeof wangpJobSchema>;

/** Capability tags derived from a WanGP model (spec Section 2A.8). */
export const modelCapabilitySchema = z.object({
  modelType: z.string(),
  provider: z.enum(["wangp", "external"]),
  outputs: z.array(z.enum(["image", "video", "audio", "voice", "lip_sync", "postprocess"])),
  inputs: z.array(z.enum(["text", "image", "video", "audio"])),
  supportsStartFrame: z.boolean(),
  supportsEndFrame: z.boolean(),
  supportsReferenceImages: z.boolean(),
  supportsLora: z.boolean(),
  /** Emits an audio track of its own (WanGP `returns_audio` / `audio_only`). */
  supportsAudioOutput: z.boolean(),
  /** Accepts an audio prompt or voice sample as input. */
  acceptsAudioPrompt: z.boolean(),
  /** Reuses the voice in up to three reference recordings (H3 Ref2VA). */
  acceptsAudioReference: z.boolean(),
  maxFrames: z.number().optional(),
  recommendedFps: z.array(z.number()).optional(),
  vramProfile: z.enum(["low", "medium", "high"]).optional(),
  qualityRank: z.number().optional(),
});
export type ModelCapability = z.infer<typeof modelCapabilitySchema>;

export const WANGP_PURPOSES = [
  "start_frame",
  "end_frame",
  "video_segment",
  "audio",
  "postprocess",
] as const;
export const wangpPurposeSchema = z.enum(WANGP_PURPOSES);
export type WangpPurpose = (typeof WANGP_PURPOSES)[number];

/** WanGP generation settings manifest (spec Section 6.6). */
export const wangpGenerationSettingsSchema = z.object({
  id: z.string(),
  sceneId: z.string(),
  purpose: wangpPurposeSchema,
  modelType: z.string(),
  settings: z.record(z.unknown()),
  mcpJobId: z.string().optional(),
  status: z.enum(["draft", "submitted", "running", "completed", "failed", "cancelled"]),
  generatedFiles: z.array(z.string()),
  errors: z.array(z.string()),
  promptWarnings: z.array(z.string()).optional(),
  /** Image jobs: the settings as the user is shown them. */
  details: imageRenderDetailsSchema.optional(),
  reproducibility: z.object({
    storyforgeVersion: z.string(),
    modelName: z.string(),
    baseModelType: z.string().optional(),
  }).optional(),
});
export type WangpGenerationSettings = z.infer<typeof wangpGenerationSettingsSchema>;
