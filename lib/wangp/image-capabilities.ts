import type { WangpModel, WangpModelSchema } from "@/lib/schemas/wangp";
import { familyOf, familyOfModel, negativePromptReaches } from "@/lib/wangp/family";
import { isStandardQwen21Model } from "@/lib/wangp/qwen21";
import { isAccelerator } from "@/lib/wangp/steps";

/**
 * What an image model needs from a job, read from WanGP's own model definition
 * rather than guessed from its name (SPEC-014 M1).
 *
 * Contract v2 publishes how a checkpoint samples — `accelerated`,
 * `guidance_max_phases`, `no_negative_prompt`, `NAG` — and, since Wan2GP 21.33,
 * defaults that are the model's pristine recipe rather than saved UI state.
 * `normalizeModelSchema` keeps those flags as `schema.capabilities`; this
 * module turns them, the schema's fields and the defaults into one profile.
 * On v1, or a v2 definition with none of the flags, the same shape comes from
 * today's name and family rules with `source: "fallback"`.
 *
 * Pure: no I/O. `ModelFamily` (`family.ts`) is deliberately left alone, since
 * it also drives LoRA folders, H3 block sizes and video routing;
 * `ImagePromptFamily` is the finer, image-only split.
 */

export type ImagePromptFamily =
  | "krea"
  | "flux"
  | "flux3"
  | "qwen"
  | "qwen21"
  | "fibo"
  | "h3_image"
  | "z_image"
  | "ideogram"
  | "hidream"
  | "unknown";

export type NativeAspect = "16:9" | "9:16" | "1:1";

export type ImageTextEncoder = {
  maxTokens?: number;
  /** What a prompt can use once the encoder's template is accounted for. */
  usableTokens?: number;
  /** Whether reference images share, and so shorten, the text window. */
  truncatesWithImages: boolean;
  tokensPerWord: number;
};

export type ImageModelProfile = {
  modelType: string;
  source: "definition" | "fallback";
  /**
   * The model's own step count and CFG, from its defaults. Trusted only when
   * those defaults are known to be pristine: a v2 definition on a server at
   * `MIN_TRUSTED_SERVER_VERSION` or later (Q1).
   */
  recipe: { steps?: number; guidance?: number; trusted: boolean };
  distilled: boolean;
  distilledBy: "accelerated" | "guidance_phases" | "name" | "none";
  guidance: {
    /** The schema declares a `guidance_scale` field a job can set. */
    exposed: boolean;
    /** Krea 2 turns CFG on above 0; true-CFG pipelines above 1. */
    convention: "krea" | "true_cfg";
    activeAbove: 0 | 1;
    /** The definition's `guidance_max_phases`; 0 means guidance-free. */
    maxPhases?: number;
    min?: number;
    max?: number;
    step?: number;
    allowed?: number[];
  };
  /** `ignored`: the definition says the model discards it (v1: today's family rule). */
  negative: { declared: boolean; ignored: boolean };
  nag?: { min: number; max: number; default: number };
  textEncoder: ImageTextEncoder;
  promptFamily: ImagePromptFamily;
  /** Measured native keyframe sizes (data only until M5). Definition profiles only. */
  native?: {
    sizes: Partial<Record<NativeAspect, string>>;
    minCanvasPixels?: number;
    measured?: { seconds: number; gpu: string };
  };
};

/**
 * The first MCP server version whose `defaults` are verified pristine
 * (Wan2GP 21.33: `shared/mcp/v2.py:461`, `shared/api.py:695`). The number is
 * the Python `mcp` SDK's, which WanGP reports as its server version.
 */
export const MIN_TRUSTED_SERVER_VERSION = "1.30.0";

/** Measured with Krea / FLUX 3's tokenizer on 2,085 real keyframes: 1.28–1.42. */
const TOKENS_PER_WORD = 1.35;

type EncoderRow = {
  tokens: readonly string[];
  maxTokens?: number;
  usableTokens?: number;
  truncatesWithImages: boolean;
};

/**
 * Text-encoder windows from the installed Wan2GP source, keyed by name token.
 * WanGP publishes no encoder limits, so this is static.
 *
 * Order matters, first match wins: `krea2` before `flux`, so FLUX.1 Krea
 * (`flux_krea`) stays a FLUX.1 model; `flux3` and `flux2` before `flux`;
 * `qwen_image_21` before `qwen_image`.
 */
const ENCODERS: readonly EncoderRow[] = [
  // krea2_main.py:97; ~507 usable confirmed by test.
  { tokens: ["krea2"], maxTokens: 512, usableTokens: 507, truncatesWithImages: false },
  // flux3/text_encoder.py:81
  { tokens: ["flux3"], maxTokens: 4096, truncatesWithImages: true },
  // flux/modules/text_encoder_qwen3.py:17, including the chat template.
  { tokens: ["flux2"], maxTokens: 512, usableTokens: 507, truncatesWithImages: true },
  // flux/flux_main.py:135 (T5)
  { tokens: ["flux"], maxTokens: 512, usableTokens: 507, truncatesWithImages: true },
  // qwen21/processor.py:52: no limit found.
  { tokens: ["qwen_image_21"], truncatesWithImages: false },
  // qwen/pipeline_qwenimage.py:188
  { tokens: ["qwen_image"], maxTokens: 1024, usableTokens: 1019, truncatesWithImages: true },
  // fibo2/pipeline.py:89
  { tokens: ["fibo2"], maxTokens: 4096, truncatesWithImages: true },
  // z_image/pipeline_z_image.py:243
  { tokens: ["z_image"], maxTokens: 512, usableTokens: 507, truncatesWithImages: true },
  // ideogram4/ideogram4_main.py:190
  { tokens: ["ideogram4"], maxTokens: 2048, truncatesWithImages: true },
  // No limit found; a 706-token prompt was followed to its last sentence.
  { tokens: ["minimax_h3_image", "h3_image"], truncatesWithImages: false },
  // ming_image/upstream/diffusion/generator.py:293
  { tokens: ["ming_image"], maxTokens: 512, usableTokens: 507, truncatesWithImages: true },
];

/** Same ordering rule as the encoder table: the specific token before the general one. */
const PROMPT_FAMILIES: ReadonlyArray<readonly [ImagePromptFamily, readonly string[]]> = [
  ["krea", ["krea2"]],
  ["flux3", ["flux3"]],
  ["flux", ["flux"]],
  ["qwen21", ["qwen_image_21"]],
  ["qwen", ["qwen"]],
  ["fibo", ["fibo"]],
  ["h3_image", ["minimax_h3_image", "h3_image"]],
  ["z_image", ["z_image"]],
  ["ideogram", ["ideogram"]],
  ["hidream", ["hidream"]],
];

const RTX_5070_TI = "RTX 5070 Ti";

/** H3 never renders below a 2048² canvas (`h3_image.py:41`); 40 s at 5472×3072. */
const H3_NATIVE_SIZES: Partial<Record<NativeAspect, string>> = {
  "16:9": "5472x3072",
  "9:16": "3072x5472",
  "1:1": "4096x4096",
};

const QWEN21_NATIVE_SIZES: Partial<Record<NativeAspect, string>> = {
  "16:9": "2752x1536",
  "9:16": "1536x2752",
  "1:1": "2048x2048",
};

function matchesAny(names: readonly (string | undefined)[], tokens: readonly string[]): boolean {
  return names.some((name) => {
    const lower = name?.toLocaleLowerCase();
    return lower !== undefined && tokens.some((token) => lower.includes(token));
  });
}

/**
 * The image prompt family for a model, by name alone, so a prompt can be
 * written for it without asking WanGP.
 */
export function imagePromptFamilyOf(modelType: string, baseModelType?: string): ImagePromptFamily {
  const names = [modelType, baseModelType];
  return PROMPT_FAMILIES.find(([, tokens]) => matchesAny(names, tokens))?.[0] ?? "unknown";
}

/** The text encoder's window, matched against every name the model goes by. */
export function textEncoderFor(
  modelType: string,
  baseModelType?: string,
  architecture?: string,
): ImageTextEncoder {
  const names = [modelType, baseModelType, architecture];
  const row = ENCODERS.find((candidate) => matchesAny(names, candidate.tokens));
  return {
    ...(row?.maxTokens === undefined ? {} : { maxTokens: row.maxTokens }),
    ...(row?.usableTokens === undefined ? {} : { usableTokens: row.usableTokens }),
    truncatesWithImages: row?.truncatesWithImages ?? false,
    tokensPerWord: TOKENS_PER_WORD,
  };
}

/**
 * Whether a CFG value turns guidance on for this model. A guidance-free
 * checkpoint ignores whatever it is sent.
 */
export function guidanceActive(
  profile: Pick<ImageModelProfile, "guidance">,
  value: number | undefined,
): boolean {
  if (value === undefined || profile.guidance.maxPhases === 0) return false;
  return value > profile.guidance.activeAbove;
}

/** Why a negative prompt would not reach the render, for the fold log. */
export type NegativeFoldReason = "not_declared" | "model_ignores" | "guidance_off";

/**
 * Whether a negative prompt sent to this model reaches the render, and if not,
 * why. It does only when the model takes the field, does not discard it, and
 * either guidance is on at the CFG the job runs at, or NAG is above its
 * neutral 1. Qwen 2.1 Turbo (CFG 1) and Z-Image Turbo (guidance-free) were
 * measured pixel-identical with and without a negative, while FLUX.2 Klein
 * Base at CFG 4 acted on one strongly.
 *
 * `guidance` is the value actually sent, else WanGP's own; undefined means the
 * model has none. `nagScale` defaults to the model's own, which StoryForge
 * never changes (D6).
 */
export function negativeReach(
  profile: Pick<ImageModelProfile, "guidance" | "negative" | "nag">,
  options: { guidance?: number; nagScale?: number },
): { reaches: boolean; reason?: NegativeFoldReason } {
  if (!profile.negative.declared) return { reaches: false, reason: "not_declared" };
  if (profile.negative.ignored) return { reaches: false, reason: "model_ignores" };
  if (guidanceActive(profile, options.guidance)) return { reaches: true };
  const nag = profile.nag ? (options.nagScale ?? profile.nag.default) : undefined;
  return nag !== undefined && nag > 1 ? { reaches: true } : { reaches: false, reason: "guidance_off" };
}

/** `negativeReach` as a yes or no. */
export function negativeReaches(
  profile: Pick<ImageModelProfile, "guidance" | "negative" | "nag">,
  options: { guidance?: number; nagScale?: number },
): boolean {
  return negativeReach(profile, options).reaches;
}

/** Numeric dot segments only; anything else (missing, "dev", "1.30.0rc1") is untrusted. */
function versionAtLeast(version: string | undefined, minimum: string): boolean {
  const parse = (value: string | undefined) =>
    value !== undefined && /^\d+(?:\.\d+)*$/.test(value.trim())
      ? value.trim().split(".").map(Number)
      : undefined;
  const actual = parse(version);
  const floor = parse(minimum);
  if (!actual || !floor) return false;
  for (let index = 0; index < Math.max(actual.length, floor.length); index += 1) {
    const a = actual[index] ?? 0;
    const b = floor[index] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}

function numeric(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function nativeFor(
  promptFamily: ImagePromptFamily,
  identity: { modelType: string; baseModelType?: string },
): ImageModelProfile["native"] {
  if (promptFamily === "h3_image") {
    return {
      sizes: { ...H3_NATIVE_SIZES },
      minCanvasPixels: 2048 * 2048,
      measured: { seconds: 40, gpu: RTX_5070_TI },
    };
  }
  if (promptFamily !== "qwen21") return undefined;
  // Only the standard checkpoint has been timed at its native 2K (151 s).
  return isStandardQwen21Model(identity)
    ? { sizes: { ...QWEN21_NATIVE_SIZES }, measured: { seconds: 151, gpu: RTX_5070_TI } }
    : { sizes: { ...QWEN21_NATIVE_SIZES } };
}

/**
 * Profile one image model from its normalised schema and, when known, its
 * catalogue entry (for the base model type and family).
 */
export function imageModelProfile(
  schema: WangpModelSchema,
  model?: Pick<WangpModel, "modelType" | "metadata">,
): ImageModelProfile {
  const { modelType, capabilities } = schema;
  const source = capabilities ? "definition" : "fallback";
  const baseModelType = model?.metadata.baseModelType;
  const promptFamily = imagePromptFamilyOf(modelType, baseModelType);
  const defaults = schema.defaultSettings;

  const distilledBy: ImageModelProfile["distilledBy"] =
    capabilities?.accelerated === "native"
      ? "accelerated"
      : capabilities?.guidanceMaxPhases === 0
        ? "guidance_phases"
        : isAccelerator(modelType)
          ? "name"
          : "none";

  const krea = promptFamily === "krea";
  const guidanceField = schema.fields.find((field) => field.name === "guidance_scale");
  const allowed = guidanceField?.allowed?.filter((value): value is number => typeof value === "number");
  const declared = schema.fields.some((field) => field.name === "negative_prompt");

  const steps = numeric(defaults.num_inference_steps);
  const guidance = numeric(defaults.guidance_scale);
  // v1 keeps Native equal to High (SPEC-014 §12), so only a definition has one.
  const native = source === "definition" ? nativeFor(promptFamily, { modelType, baseModelType }) : undefined;

  return {
    modelType,
    source,
    recipe: {
      ...(steps === undefined ? {} : { steps }),
      ...(guidance === undefined ? {} : { guidance }),
      trusted: source === "definition" && versionAtLeast(capabilities?.serverVersion, MIN_TRUSTED_SERVER_VERSION),
    },
    distilled: distilledBy !== "none",
    distilledBy,
    guidance: {
      exposed: guidanceField !== undefined,
      convention: krea ? "krea" : "true_cfg",
      activeAbove: krea ? 0 : 1,
      ...(capabilities?.guidanceMaxPhases === undefined ? {} : { maxPhases: capabilities.guidanceMaxPhases }),
      ...(guidanceField?.min === undefined ? {} : { min: guidanceField.min }),
      ...(guidanceField?.max === undefined ? {} : { max: guidanceField.max }),
      ...(guidanceField?.step === undefined ? {} : { step: guidanceField.step }),
      ...(allowed?.length ? { allowed } : {}),
    },
    negative: {
      declared,
      ignored: capabilities
        ? capabilities.noNegativePrompt === true
        : !negativePromptReaches(model ? familyOfModel(model) : familyOf(modelType), undefined, modelType),
    },
    ...(capabilities?.nag
      ? { nag: { ...capabilities.nag, default: numeric(defaults.NAG_scale) ?? 1 } }
      : {}),
    textEncoder: textEncoderFor(modelType, baseModelType, capabilities?.architecture),
    promptFamily,
    ...(native ? { native } : {}),
  };
}
