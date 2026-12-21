import { ValidationError } from "@/lib/errors";
import type { WangpModelSchema } from "@/lib/schemas/wangp";
import type { ManifestOverrides } from "@/lib/wangp/settings";

type ModelIdentity = { modelType: string; baseModelType?: string };

export function isQwen21Model(model: ModelIdentity): boolean {
  return [model.modelType, model.baseModelType].some((type) =>
    type !== undefined && /^qwen_image_21(?:_|$)/i.test(type),
  );
}

export function isStandardQwen21Model(model: ModelIdentity): boolean {
  return isQwen21Model(model) &&
    ![model.modelType, model.baseModelType].some((type) => type && /(?:^|_)turbo(?:_|$)/i.test(type));
}

/**
 * Guidance (CFG) for the standard checkpoint: WanGP's own recipe (D3). On the
 * same scene and seed it rendered as well as the 5 used before; 1 turns
 * guidance off, which garbled the lettering and would drop the negative prompt.
 */
export const QWEN21_STANDARD_GUIDANCE = 4;

/** Standard checkpoint only; the distilled Turbo schedule and CFG remain model-owned. */
export function qwen21ImageOverrides(
  model: ModelIdentity,
  schema: WangpModelSchema,
): Pick<ManifestOverrides, "guidanceScale" | "sampleSolver" | "customSettings"> {
  if (!isStandardQwen21Model(model)) return {};
  const guidance = schema.fields.find((field) => field.name === "guidance_scale");
  if (!guidance && !("guidance_scale" in schema.defaultSettings)) {
    throw new ValidationError(`Model ${model.modelType} does not declare Guidance (CFG).`);
  }
  const cfg = QWEN21_STANDARD_GUIDANCE;
  if ((guidance?.min !== undefined && guidance.min > cfg) ||
      (guidance?.max !== undefined && guidance.max < cfg) ||
      (guidance?.allowed && !guidance.allowed.includes(cfg))) {
    throw new ValidationError(`Model ${model.modelType} does not accept Guidance (CFG) ${cfg}.`);
  }
  return {
    guidanceScale: cfg,
    sampleSolver: "default",
    customSettings: { qwen21_kv_cache: "INT8" },
  };
}
