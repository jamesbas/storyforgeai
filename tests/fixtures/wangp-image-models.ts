import type { WangpModel, WangpModelSchema } from "@/lib/schemas/wangp";
import { normalizeModelSchema } from "@/lib/wangp/mcp/normalize";
import { MockWangpClient } from "@/lib/wangp/mock-client";

/**
 * WanGP contract-v2 records for the image models SPEC-014 profiles.
 *
 * Captured read-only from the installed Wan2GP 21.33 (MCP server 1.30.0) on
 * 2026-12-21 with `wangp_model` `capabilities`, `definition` and `defaults`,
 * then trimmed to the keys the profile reads. Values are as served. Two things
 * that look like omissions are not:
 *
 * - `architecture` is absent from every definition: WanGP lists it under
 *   `other_declarations` instead of serving it.
 * - `guidance_scale` is absent from the defaults of guidance-free and locked
 *   models (Krea 2 Turbo, FLUX 3 Klein, Z-Image, H3 Image, HiDream, Ming).
 *   WanGP does not expose the field there, so it has no recipe CFG.
 */
export type WangpImageModelFixture = {
  /** `capabilities` → `metadata`. */
  metadata: { family: string; base_model_type: string };
  /** `definition` → `definition`. */
  definition: Record<string, unknown>;
  /** `defaults` → `defaults`. */
  defaults: Record<string, unknown>;
};

export const LIVE_SERVER_VERSION = "1.30.0";

const KREA_NAG = { NAG: true, NAG_scale: { min: 1, max: 1.5, step: 0.01 } };

export const WANGP_IMAGE_MODELS = {
  krea2_turbo_edit: {
    metadata: { family: "krea2", base_model_type: "krea2_turbo_edit" },
    definition: { accelerated: "native", guidance_max_phases: 0, no_negative_prompt: false, ...KREA_NAG, resolution_budget: "2048x2048" },
    defaults: { num_inference_steps: 8, NAG_scale: 1, negative_prompt: "" },
  },
  krea2_turbo: {
    metadata: { family: "krea2", base_model_type: "krea2_turbo" },
    definition: { accelerated: "native", guidance_max_phases: 0, no_negative_prompt: false, ...KREA_NAG, resolution_budget: "2048x2048" },
    defaults: { num_inference_steps: 8, NAG_scale: 1, negative_prompt: "" },
  },
  krea2_raw: {
    metadata: { family: "krea2", base_model_type: "krea2_raw" },
    definition: { guidance_max_phases: 1, no_negative_prompt: false, ...KREA_NAG, resolution_budget: "2048x2048" },
    defaults: { num_inference_steps: 52, guidance_scale: 3.5, NAG_scale: 1, negative_prompt: "" },
  },
  krea2_raw_edit: {
    metadata: { family: "krea2", base_model_type: "krea2_raw_edit" },
    definition: { guidance_max_phases: 1, no_negative_prompt: false, ...KREA_NAG, resolution_budget: "2048x2048" },
    defaults: { num_inference_steps: 20, guidance_scale: 2, NAG_scale: 1, negative_prompt: "" },
  },
  qwen_image_21_7B: {
    metadata: { family: "qwen_image_2", base_model_type: "qwen_image_21_7B" },
    definition: { guidance_max_phases: 1, NAG: false, resolution_budget: "2400x1792" },
    defaults: { num_inference_steps: 40, guidance_scale: 4, negative_prompt: " " },
  },
  qwen_image_21_turbo_7B: {
    metadata: { family: "qwen_image_2", base_model_type: "qwen_image_21_7B" },
    definition: { accelerated: "native", guidance_max_phases: 1, NAG: false, resolution_budget: "2400x1792" },
    defaults: { num_inference_steps: 8, guidance_scale: 1, negative_prompt: " " },
  },
  qwen_image_edit_plus_20B: {
    metadata: { family: "qwen", base_model_type: "qwen_image_edit_plus_20B" },
    definition: { guidance_max_phases: 1 },
    defaults: { num_inference_steps: 30, guidance_scale: 4, negative_prompt: "" },
  },
  flux3_klein_nvfp4: {
    metadata: { family: "flux3", base_model_type: "flux3_klein" },
    definition: { accelerated: "native", guidance_max_phases: 0, no_negative_prompt: true, resolution_budget: "4096x4096" },
    defaults: { num_inference_steps: 16 },
  },
  flux3_klein_base: {
    metadata: { family: "flux3", base_model_type: "flux3_klein_base" },
    definition: { guidance_max_phases: 1, no_negative_prompt: false, resolution_budget: "4096x4096" },
    defaults: { num_inference_steps: 50, guidance_scale: 3.5, negative_prompt: "" },
  },
  flux2_klein_9b: {
    metadata: { family: "flux2", base_model_type: "flux2_klein_9b" },
    definition: { accelerated: "native", no_negative_prompt: false, NAG: true },
    defaults: { num_inference_steps: 4, NAG_scale: 1, negative_prompt: "" },
  },
  flux2_klein_4b: {
    metadata: { family: "flux2", base_model_type: "flux2_klein_4b" },
    definition: { accelerated: "native", no_negative_prompt: false, NAG: true },
    defaults: { num_inference_steps: 4, NAG_scale: 1, negative_prompt: "" },
  },
  flux2_klein_base_9b: {
    metadata: { family: "flux2", base_model_type: "flux2_klein_9b" },
    definition: { guidance_max_phases: 1, no_negative_prompt: false, NAG: true },
    defaults: { num_inference_steps: 30, guidance_scale: 4, NAG_scale: 1, negative_prompt: "" },
  },
  flux_krea: {
    metadata: { family: "flux", base_model_type: "flux" },
    definition: { no_negative_prompt: false, NAG: true },
    defaults: { num_inference_steps: 30, embedded_guidance_scale: 2.5, NAG_scale: 1, negative_prompt: "" },
  },
  z_image: {
    metadata: { family: "z_image", base_model_type: "z_image" },
    definition: { accelerated: "native", guidance_max_phases: 0, NAG: true },
    defaults: { num_inference_steps: 8, NAG_scale: 1, negative_prompt: "" },
  },
  z_image_twinflow_turbo: {
    metadata: { family: "z_image", base_model_type: "z_image" },
    definition: { guidance_max_phases: 0, NAG: true },
    defaults: { num_inference_steps: 2, NAG_scale: 1, negative_prompt: "" },
  },
  minimax_h3_image: {
    metadata: { family: "h3_image", base_model_type: "minimax_h3_image" },
    definition: {
      accelerated: "native", guidance_max_phases: 1, lock_guidance_phases: true, no_negative_prompt: true,
      resolution_budget: "4480x4480",
    },
    defaults: { num_inference_steps: 6 },
  },
  fibo2_dev: {
    metadata: { family: "fibo2", base_model_type: "fibo2_dev" },
    definition: { guidance_max_phases: 1, no_negative_prompt: false, resolution_budget: "1152x1024" },
    defaults: { num_inference_steps: 50, guidance_scale: 5, negative_prompt: "" },
  },
  fibo2_edit_turbo: {
    metadata: { family: "fibo2", base_model_type: "fibo2_edit_turbo" },
    definition: { accelerated: "native", guidance_max_phases: 0, no_negative_prompt: true, resolution_budget: "1152x1024" },
    defaults: { num_inference_steps: 4 },
  },
  hidream_o1_dev: {
    metadata: { family: "hidream", base_model_type: "hidream_o1_dev" },
    definition: { guidance_max_phases: 0, no_negative_prompt: true },
    defaults: { num_inference_steps: 28 },
  },
  ming_image_0_2_design: {
    metadata: { family: "ming_image", base_model_type: "ming_image_0_1_design" },
    definition: { NAG: false, resolution_budget: "2432x1824" },
    defaults: { num_inference_steps: 12, negative_prompt: "" },
  },
  ideogram4_turbotime: {
    metadata: { family: "ideogram4", base_model_type: "ideogram4_turbotime" },
    definition: { accelerated: "native", guidance_max_phases: 0, no_negative_prompt: true, resolution_budget: "2048x2048" },
    defaults: { num_inference_steps: 8 },
  },
} satisfies Record<string, WangpImageModelFixture>;

export type FixtureModelType = keyof typeof WANGP_IMAGE_MODELS;

function fixture(modelType: FixtureModelType): WangpImageModelFixture {
  return WANGP_IMAGE_MODELS[modelType];
}

/**
 * The raw `wangp_model` responses, shaped as the live client receives them, for
 * a stubbed transport.
 */
export function wangpModelResponse(modelType: FixtureModelType, action: string): Record<string, unknown> {
  const { metadata, definition, defaults } = fixture(modelType);
  if (action === "capabilities") return { metadata: { model_type: modelType, main_output: "image", ...metadata } };
  if (action === "definition") return { definition: { model_type: modelType, ...definition } };
  if (action === "defaults") return { defaults: { model_type: modelType, ...defaults } };
  throw new Error(`No fixture for wangp_model action ${action}.`);
}

/**
 * Normalised as `LiveWangpClient.resolveSchema` does on contract v2. Pass
 * `{}` for a server that reported no version.
 */
export function v2Schema(
  modelType: FixtureModelType,
  context: { serverVersion?: string } = { serverVersion: LIVE_SERVER_VERSION },
): WangpModelSchema {
  const { metadata, definition, defaults } = fixture(modelType);
  return normalizeModelSchema(
    modelType,
    { model_type: modelType, ...definition, metadata: { model_type: modelType, main_output: "image", ...metadata } },
    { model_type: modelType, ...defaults },
    context,
  ).schema;
}

/**
 * The same model from a v1 server. The definition is folded into `model_def`
 * on purpose: a v1 payload never yields capabilities, whatever it carries.
 */
export function v1Schema(modelType: FixtureModelType): WangpModelSchema {
  const { metadata, definition, defaults } = fixture(modelType);
  return normalizeModelSchema(
    modelType,
    { model_def: definition, metadata: { model_type: modelType, main_output: "image", ...metadata } },
    { model_type: modelType, ...defaults },
  ).schema;
}

/** The catalogue entry `listModels` would return for the model. */
export function catalogueEntry(modelType: FixtureModelType): Pick<WangpModel, "modelType" | "metadata"> {
  const { metadata } = fixture(modelType);
  return {
    modelType,
    metadata: {
      mainOutput: "image",
      inputs: ["text"],
      family: metadata.family,
      baseModelType: metadata.base_model_type,
    },
  };
}

/**
 * A WanGP client that serves fixture models as a Wan2GP 21.33 server would, for
 * manifest-level tests. The schema gains what a manifest needs beyond the
 * profile's keys: prompt and resolution, plus the sampler and KV-cache
 * declarations the standard Qwen 2.1 preset checks. References are enabled so
 * a pin is never substituted. Everything else comes from `MockWangpClient`.
 */
export class FixtureWangpClient extends MockWangpClient {
  constructor(
    readonly models: FixtureModelType[],
    readonly context: { serverVersion?: string } = { serverVersion: LIVE_SERVER_VERSION },
    /** Edits applied to every fixture schema, for range and edge cases. */
    readonly adjust: (schema: WangpModelSchema) => WangpModelSchema = (schema) => schema,
  ) {
    super();
  }

  async listModels(output?: "image" | "video" | "audio"): Promise<WangpModel[]> {
    if (output && output !== "image") return super.listModels(output);
    const images = this.models.map((modelType): WangpModel => {
      const entry = catalogueEntry(modelType);
      return {
        modelType,
        name: modelType,
        metadata: { ...entry.metadata, mediaInputs: { image: { reference: true, multipleReferences: true } } },
      };
    });
    return output ? images : [...images, ...await super.listModels()];
  }

  async getModelSchema(modelType: string): Promise<WangpModelSchema> {
    if (!this.models.includes(modelType as FixtureModelType)) return super.getModelSchema(modelType);
    const schema = v2Schema(modelType as FixtureModelType, this.context);
    const qwen21 = modelType.startsWith("qwen_image_21");
    return this.adjust({
      ...schema,
      defaultSettings: {
        ...schema.defaultSettings,
        prompt: "",
        resolution: "1280x720",
        ...(qwen21 ? { sample_solver: "default", custom_settings: { qwen21_kv_cache: "Disabled" } } : {}),
      },
      fields: [
        ...schema.fields,
        { name: "prompt", type: "string" },
        { name: "resolution", type: "string" },
        ...(qwen21 ? [{ name: "sample_solver", type: "string", allowed: ["default", "qwen21_turbo"] }] : []),
      ],
      ...(qwen21 ? { customSettings: [{ id: "qwen21_kv_cache", allowed: ["Disabled", "INT8"] }] } : {}),
    });
  }
}
