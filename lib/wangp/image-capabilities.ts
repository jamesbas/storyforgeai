import type { WangpModel, WangpModelSchema } from "@/lib/schemas/wangp";
import type { PromptBudgetSettings } from "@/lib/schemas/prompt-budget-settings";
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

/**
 * A tokenizer StoryForge can count a prompt with exactly (SPEC-017). `qwen` is
 * the Qwen BPE that Krea 2's Qwen3-VL and FLUX.2 Klein's and Z-Image's Qwen3
 * share: same vocabulary, merges and normalizer, verified identical ids.
 */
export type PromptTokenizerId = "qwen";

export type ImageTextEncoder = {
  maxTokens?: number;
  /** What a prompt can use once the encoder's template is accounted for. */
  usableTokens?: number;
  /** Whether reference images share, and so shorten, the text window. */
  truncatesWithImages: boolean;
  tokensPerWord: number;
  /** Set where exact counting is verified; elsewhere words are estimated. */
  tokenizer?: PromptTokenizerId;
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
  /**
   * Measured native keyframe sizes, used by the Native keyframe preset (M5).
   * Definition profiles only; an aspect with no entry renders at High.
   * `measured` is a text-only render, warm, without reference images.
   */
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
  tokenizer?: PromptTokenizerId;
};

/**
 * Text-encoder windows from the installed Wan2GP source, keyed by name token.
 * WanGP publishes no encoder limits, so this is static.
 *
 * Order matters, first match wins: `krea2` before `flux`, so FLUX.1 Krea
 * (`flux_krea`) stays a FLUX.1 model; `flux3` and `flux2` before `flux`;
 * `flux2_klein` before `flux2`; `qwen_image_21` before `qwen_image`.
 *
 * `usableTokens` is what the prompt itself keeps. Krea 2 encodes its 34-token
 * system prefix with a 541-token limit and its suffix separately, so exactly
 * 507. FLUX.2 Klein and Z-Image wrap the prompt in a chat template (3 tokens
 * before it) and cut the whole at 512 from the right, so the prompt keeps 509
 * and only the template's tail goes first.
 */
const ENCODERS: readonly EncoderRow[] = [
  // krea2_main.py:97–120; ~507 usable confirmed by test.
  { tokens: ["krea2"], maxTokens: 512, usableTokens: 507, truncatesWithImages: false, tokenizer: "qwen" },
  // flux3/text_encoder.py:81
  { tokens: ["flux3"], maxTokens: 4096, truncatesWithImages: true },
  // flux/modules/text_encoder_qwen3.py:17, 93–104 (Qwen3; template 3 + 9 tokens).
  { tokens: ["flux2_klein"], maxTokens: 512, usableTokens: 509, truncatesWithImages: true, tokenizer: "qwen" },
  // FLUX.2 Dev and pi-FLUX.2: Mistral Small 3 (flux_handler.py:24–25), not counted.
  { tokens: ["flux2"], maxTokens: 512, usableTokens: 507, truncatesWithImages: true },
  // flux/flux_main.py:135 (T5)
  { tokens: ["flux"], maxTokens: 512, usableTokens: 507, truncatesWithImages: true },
  // qwen21/processor.py:52: no limit found.
  { tokens: ["qwen_image_21"], truncatesWithImages: false },
  // qwen/pipeline_qwenimage.py:188
  { tokens: ["qwen_image"], maxTokens: 1024, usableTokens: 1019, truncatesWithImages: true },
  // fibo2/pipeline.py:89
  { tokens: ["fibo2"], maxTokens: 4096, truncatesWithImages: true },
  // z_image/pipeline_z_image.py:243, 284–302 (Qwen3; template 3 + 5 tokens).
  { tokens: ["z_image"], maxTokens: 512, usableTokens: 509, truncatesWithImages: true, tokenizer: "qwen" },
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

/**
 * FLUX 3 Klein at 2048×1152 scored 9.0 against 7.0 at 1280×720 (SPEC-014 Q3,
 * Step 6). 1:1 was not measured, so a square project stays at High.
 */
const FLUX3_NATIVE_SIZES: Partial<Record<NativeAspect, string>> = {
  "16:9": "2048x1152",
  "9:16": "1152x2048",
};

/** The one FLUX 3 checkpoint timed at its native size (13.9 s warm). */
const FLUX3_TIMED_MODEL = "flux3_klein_nvfp4";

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

const PROMPT_FAMILY_LABELS: Record<ImagePromptFamily, string> = {
  krea: "Krea 2",
  flux: "FLUX",
  flux3: "FLUX 3",
  qwen: "Qwen-Image",
  qwen21: "Qwen Image 2.1",
  fibo: "Fibo 2.0",
  h3_image: "MiniMax H3 Image",
  z_image: "Z-Image",
  ideogram: "Ideogram",
  hidream: "HiDream",
  unknown: "an unrecognised model",
};

/** How an image prompt family (or a stamp naming one) is shown to the user. */
export function imagePromptFamilyLabel(family: string | undefined): string {
  return PROMPT_FAMILY_LABELS[(family ?? "unknown") as ImagePromptFamily] ?? "an unrecognised model";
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
    ...(row?.tokenizer ? { tokenizer: row.tokenizer } : {}),
  };
}

/**
 * Word ceilings by text-encoder window (SPEC-014 M4, D4). Words, not tokens
 * (Q7): 1.35 tokens a word on average, 1.37 on the densest live prompts.
 *
 * A 512-token encoder (Krea 2, FLUX.2, FLUX.1, Z-Image, Ming) leaves about
 * 507 for the prompt and drops the rest without a word, so the agent aims at
 * 350 and anything past 370 (507 ÷ 1.37) is flagged. Qwen-Image's 1,024 window
 * leaves about 1,019 (≈ 740 words), which the global limits never reach.
 * A 2,048-token window or none found sets no ceiling.
 */
export const SHORT_ENCODER_PROMPT_WORDS = 350;
export const SHORT_ENCODER_WARN_WORDS = 370;
export const MEDIUM_ENCODER_PROMPT_WORDS = 700;
export const MEDIUM_ENCODER_WARN_WORDS = 740;

export type WordCeiling = {
  /** The agent's target, a cap on the saved prompt length limits. */
  budgetWords?: number;
  /** Past this the encoder stops reading: `prompt_too_long`. */
  warnWords?: number;
};

/**
 * The word ceilings a model's text encoder sets. The short-context setting
 * (`shortEncoderMaxWords`, falling back to the older `kreaMaxWords`) moves the
 * agent's target only; where the encoder stops reading does not move with it.
 */
export function wordCeilingFor(
  encoder: Pick<ImageTextEncoder, "maxTokens">,
  settings?: Pick<PromptBudgetSettings, "shortEncoderMaxWords" | "kreaMaxWords">,
): WordCeiling {
  const tokens = encoder.maxTokens;
  if (tokens === undefined || tokens >= 2048) return {};
  if (tokens <= 512) {
    return {
      budgetWords: settings?.shortEncoderMaxWords ?? settings?.kreaMaxWords ?? SHORT_ENCODER_PROMPT_WORDS,
      warnWords: SHORT_ENCODER_WARN_WORDS,
    };
  }
  return { budgetWords: MEDIUM_ENCODER_PROMPT_WORDS, warnWords: MEDIUM_ENCODER_WARN_WORDS };
}

/**
 * The image model a project's keyframe prompts will render on, as far as it
 * can be known when they are written, and what that model reads.
 *
 * Ceilings always come from it: a shorter prompt is safe on any model. The
 * family it was written for counts only when the project (or the env) pins an
 * image model; an unpinned project resolves at render time, and a prompt
 * written for one family and rendered by another is worse than a neutral one.
 */
export type ImageRenderTarget = WordCeiling & {
  modelType?: string;
  /** Where the answer came from: WanGP's own choice, the pin by name, the env pin, nothing. */
  source: "model_choice" | "pin" | "env" | "none";
  /** A project or env pin exists, so the prompt is written for `promptFamily`. */
  pinned: boolean;
  promptFamily: ImagePromptFamily;
  textEncoder: ImageTextEncoder;
  truncatesWithImages: boolean;
};

/** Assemble a target from a resolved (or named) model. Pure: no WanGP call. */
export function imageRenderTarget(args: {
  modelType?: string;
  baseModelType?: string;
  architecture?: string;
  source: ImageRenderTarget["source"];
  pinned: boolean;
  settings?: Pick<PromptBudgetSettings, "shortEncoderMaxWords" | "kreaMaxWords">;
}): ImageRenderTarget {
  const textEncoder = args.modelType
    ? textEncoderFor(args.modelType, args.baseModelType, args.architecture)
    : { truncatesWithImages: false, tokensPerWord: TOKENS_PER_WORD };
  return {
    ...(args.modelType ? { modelType: args.modelType } : {}),
    source: args.source,
    pinned: args.pinned,
    promptFamily: args.modelType ? imagePromptFamilyOf(args.modelType, args.baseModelType) : "unknown",
    textEncoder,
    truncatesWithImages: textEncoder.truncatesWithImages,
    ...wordCeilingFor(textEncoder, args.settings),
  };
}

/** The family a prompt is written for: the target's, when the project is pinned. */
export function writingFamily(target: Pick<ImageRenderTarget, "pinned" | "promptFamily">): ImagePromptFamily {
  return target.pinned ? target.promptFamily : "unknown";
}

/**
 * The target read from the pin's name alone, for when WanGP cannot be asked:
 * the project pin, else the env pin, else nothing.
 */
export function namedImageRenderTarget(args: {
  pin?: string;
  envPin?: string;
  settings?: Pick<PromptBudgetSettings, "shortEncoderMaxWords" | "kreaMaxWords">;
}): ImageRenderTarget {
  const pinned = Boolean(args.pin || args.envPin);
  const { settings } = args;
  if (args.pin) return imageRenderTarget({ modelType: args.pin, source: "pin", pinned, settings });
  if (args.envPin) return imageRenderTarget({ modelType: args.envPin, source: "env", pinned, settings });
  return imageRenderTarget({ source: "none", pinned, settings });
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
  if (promptFamily === "flux3") {
    return identity.modelType === FLUX3_TIMED_MODEL
      ? { sizes: { ...FLUX3_NATIVE_SIZES }, measured: { seconds: 13.9, gpu: RTX_5070_TI } }
      : { sizes: { ...FLUX3_NATIVE_SIZES } };
  }
  if (promptFamily !== "qwen21") return undefined;
  // Only the standard checkpoint has been timed at its native 2K (151 s).
  return isStandardQwen21Model(identity)
    ? { sizes: { ...QWEN21_NATIVE_SIZES }, measured: { seconds: 151, gpu: RTX_5070_TI } }
    : { sizes: { ...QWEN21_NATIVE_SIZES } };
}

/**
 * The Native size a model would render at this aspect ratio, from its name
 * alone, for decisions made before WanGP is asked anything (a new project's
 * default keyframe quality). The render still resolves Native from the
 * rendering profile, which on MCP v1 has none.
 */
export function namedNativeSize(
  modelType: string,
  aspectRatio: string,
  baseModelType?: string,
): string | undefined {
  const native = nativeFor(imagePromptFamilyOf(modelType, baseModelType), { modelType, baseModelType });
  return native?.sizes[aspectRatio as NativeAspect];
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
