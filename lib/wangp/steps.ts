import type { LoraSelection } from "@/lib/schemas/lora";
import type { ImageModelProfile } from "@/lib/wangp/image-capabilities";
import { familyOf } from "@/lib/wangp/family";
import { logEvent } from "@/lib/telemetry";

/**
 * How many denoising steps a job should run.
 *
 * Since Wan2GP 21.33 (MCP server 1.30.0) a model's published defaults are its
 * pristine recipe, not saved UI state, so an image job on such a server runs
 * the model's own count: a distilled checkpoint keeps its few steps and an
 * ordinary one its recipe, at every quality preset (SPEC-014 D2). Over-stepping
 * a distilled model is not free quality — FLUX.2 Klein at 30 instead of 4 came
 * out visibly worse and took 2.5 times as long.
 *
 * Older servers, MCP v1 and every video job keep the earlier rule. There the
 * defaults may be saved UI state: a model last used in the WanGP UI with a
 * Lightning accelerator LoRA comes back reporting four steps, and StoryForge
 * overwrites `activated_loras` on every job, so the accelerator is stripped
 * while its step count survives. That path trusts the model's number only when
 * something is actually accelerating it, and otherwise holds a floor.
 */

/**
 * Names that mean "this is distilled or accelerated", in a model type or a LoRA
 * filename. Matched case-insensitively against both.
 */
const ACCELERATOR_PATTERNS = [
  "lightning",
  "lightx2v",
  "distill",
  "turbo",
  "schnell",
  "accelerat",
  "hyper",
  "lcm",
];

/**
 * A step count written into a LoRA's filename — `Lightning-8steps`, `4-step`,
 * `8_steps`. Authors put it there because the LoRA only works at that count.
 *
 * The trailing guard is "not followed by a letter" rather than `\b`, because
 * `_` is a word character: `\b` matched `Lightning-8steps.safetensors` but not
 * `minimax_h3_turbo_4step_ckpt500.safetensors`, and missing the hint runs a
 * 4-step LoRA at the model's 20 — five times the wait for a burnt frame.
 */
const STEP_HINT = /(\d{1,2})[\s_-]*steps?(?![a-z])/i;

export const isAccelerator = (name: string): boolean => {
  const lower = name.toLocaleLowerCase();
  return ACCELERATOR_PATTERNS.some((pattern) => lower.includes(pattern));
};

export type StepResolution = {
  steps: number;
  /** Why, for logging — a silent change to step count is impossible to debug. */
  reason:
    | "project_override"
    | "legacy_override"
    | "lora_step_hint"
    | "accelerated"
    | "recipe"
    | "floor"
    | "model_default"
    | "model_guidance";
};

/** The first accelerator LoRA whose filename names its step count, and that count. */
export function acceleratorStepHint(
  loras: readonly LoraSelection[],
): { lora: string; steps: number } | undefined {
  for (const lora of loras) {
    if (!isAccelerator(lora.name)) continue;
    const hint = STEP_HINT.exec(lora.name);
    const steps = hint ? Number(hint[1]) : Number.NaN;
    if (Number.isFinite(steps) && steps > 0) return { lora: lora.name, steps };
  }
  return undefined;
}

/**
 * Resolve the step count for one job.
 *
 * Precedence, stopping at the first that applies:
 *  1. An explicit override. The user has decided; nothing overrides it.
 *  2. Fibo Edit Turbo, which runs at 4.
 *  3. A step count named in an accelerator LoRA's filename. An 8-step Lightning
 *     LoRA run at 4 steps is half-denoised, and at 30 it is over-cooked.
 *  4. An accelerator with no readable count, or a model that is itself
 *     distilled — leave the model's own number alone, since it was tuned for it.
 *  5. A trusted recipe (image jobs on Wan2GP 21.33+ only): the model's own count,
 *     with no floor and no preset scaling.
 *  6. Fibo Dev's rule, then the floor — reached only without a trusted recipe,
 *     where the model's number may be leftover UI state from a run that *did*
 *     have an accelerator.
 */
export function resolveSteps(args: {
  modelType: string;
  /** `num_inference_steps` from the model's default settings, if it has one. */
  modelDefault: number | undefined;
  loras: readonly LoraSelection[];
  /** Explicit override. Undefined means "decide for me". */
  override: number | undefined;
  floor: number;
  /**
   * Image jobs only, and only with a trusted recipe (SPEC-014 Q1). An untrusted
   * profile is ignored outright: its defaults may be saved UI state, so neither
   * its recipe nor its definition flags are evidence.
   */
  profile?: ImageModelProfile;
  /** How the override is reported; a pre-3.42 value that follows any model is "legacy_override". */
  overrideReason?: "project_override" | "legacy_override";
}): StepResolution | undefined {
  if (args.override !== undefined) {
    return { steps: args.override, reason: args.overrideReason ?? "project_override" };
  }
  if (familyOf(args.modelType) === "fibo_turbo") {
    return { steps: 4, reason: "model_guidance" };
  }

  const hint = acceleratorStepHint(args.loras);
  if (hint) return { steps: hint.steps, reason: "lora_step_hint" };

  const profile = args.profile?.recipe.trusted ? args.profile : undefined;
  // A distilled model needs no LoRA to be fast; raising it would be wrong.
  if (args.loras.some((lora) => isAccelerator(lora.name)) || profile?.distilled || isAccelerator(args.modelType)) {
    return args.modelDefault === undefined
      ? undefined
      : { steps: args.modelDefault, reason: "accelerated" };
  }

  if (profile?.recipe.steps !== undefined) return { steps: profile.recipe.steps, reason: "recipe" };

  if (familyOf(args.modelType) === "fibo") {
    return {
      steps: Math.min(50, Math.max(30, args.floor, args.modelDefault ?? 50)),
      reason: "model_guidance",
    };
  }

  if (args.modelDefault === undefined) return { steps: args.floor, reason: "floor" };
  return args.modelDefault < args.floor
    ? { steps: args.floor, reason: "floor" }
    : { steps: args.modelDefault, reason: "model_default" };
}

/** The step settings a project, or the app-wide defaults, can hold for image jobs. */
export type ImageStepSettings = {
  imageModel?: string;
  /** Legacy (before 3.42): one count for whatever image model renders. */
  imageSteps?: number;
  /** Counts per WanGP model type. */
  imageStepsByModel?: Record<string, number>;
};

export type ImageStepOverride = {
  steps: number;
  reason: "project_override" | "legacy_override";
  /** Read from the legacy single value, for the model it was pinned to. */
  migrated?: true;
};

const MIN_STEPS = 1;
const MAX_STEPS = 200;

function storableSteps(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= MIN_STEPS && value <= MAX_STEPS;
}

/**
 * The step count the user set for the model that actually renders, if any.
 *
 * A count is remembered per model (D1), so one typed for Krea 2 Turbo never
 * reaches Qwen 2.1. A legacy single value applies only to the model it was
 * pinned to — a substituted model no longer inherits it, which is the
 * carry-over this fixes — or, on an unpinned project, to whatever renders, as
 * before, for one release.
 */
export function imageStepOverride(
  settings: ImageStepSettings,
  renderingModelType: string,
): ImageStepOverride | undefined {
  const entry = settings.imageStepsByModel?.[renderingModelType];
  if (storableSteps(entry)) return { steps: entry, reason: "project_override" };
  if (entry !== undefined) {
    logEvent("wangp.steps.override_ignored", { modelType: renderingModelType, value: entry });
  }

  const legacy = settings.imageSteps;
  if (legacy === undefined) return undefined;
  if (!settings.imageModel) return { steps: legacy, reason: "legacy_override" };
  return settings.imageModel === renderingModelType
    ? { steps: legacy, reason: "project_override", migrated: true }
    : undefined;
}

/**
 * File a legacy single count under the model it was set for. Pure and
 * idempotent; an entry already in the map wins. Unpinned values stay legacy,
 * since there is no model to file them under.
 */
export function foldLegacyImageSteps<T extends ImageStepSettings>(settings: T): T {
  if (settings.imageSteps === undefined || !settings.imageModel) return settings;
  return {
    ...settings,
    imageStepsByModel: { [settings.imageModel]: settings.imageSteps, ...settings.imageStepsByModel },
    imageSteps: undefined,
  };
}

/** A settings write's step fields: `imageStepsFor` per model, or the legacy single value. */
export type ImageStepsPatch = {
  imageSteps?: number | null;
  imageStepsFor?: { modelType: string; steps: number | null };
};

/**
 * The step fields after a settings write.
 *
 * The stored legacy value is folded under the pin it was set for *before* the
 * patch applies, so a pin change files it under the old model, and a
 * `{ steps: null }` reset for that model removes it rather than letting the
 * fold put it straight back. A legacy number in the patch is for the model the
 * patch leaves pinned; `imageSteps: null` clears a legacy value.
 */
export function applyImageStepsPatch(
  current: ImageStepSettings,
  patch: ImageStepsPatch,
  nextImageModel: string | undefined,
): Pick<ImageStepSettings, "imageSteps" | "imageStepsByModel"> {
  const folded = foldLegacyImageSteps({
    imageModel: current.imageModel,
    imageSteps: patch.imageSteps === null ? undefined : current.imageSteps,
    imageStepsByModel: current.imageStepsByModel,
  });
  const byModel = { ...folded.imageStepsByModel };
  let legacy = folded.imageSteps;

  if (typeof patch.imageSteps === "number") {
    if (nextImageModel) {
      byModel[nextImageModel] = patch.imageSteps;
      legacy = undefined;
    } else {
      legacy = patch.imageSteps;
    }
  }
  if (patch.imageStepsFor) {
    const { modelType, steps } = patch.imageStepsFor;
    if (steps === null) delete byModel[modelType];
    else byModel[modelType] = steps;
  }

  return {
    imageSteps: legacy,
    imageStepsByModel: Object.keys(byModel).length ? byModel : undefined,
  };
}
