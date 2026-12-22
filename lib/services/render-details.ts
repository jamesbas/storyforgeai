import { encoderTokenFields, imagePromptLength } from "@/lib/agents/prompt-validation";
import { fiboPromptText } from "@/lib/agents/fibo-prompt";
import { countWords } from "@/lib/agents/media-prompt-spec";
import type { ImageRenderDetails } from "@/lib/schemas/render-details";
import { wordCeilingFor, type ImageTextEncoder } from "@/lib/wangp/image-capabilities";
import { promptTokens } from "@/lib/wangp/prompt-tokens";

const numeric = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const text = (value: unknown) => (typeof value === "string" && value.trim() ? value : undefined);

/**
 * How long a prompt is to the model that reads it.
 *
 * Exact where the encoder's tokenizer is registered (SPEC-017), otherwise
 * estimated from words. `overLimit` asks the same question, the same way, as
 * the `prompt_too_long` warning, so the two never disagree about one prompt.
 */
export function measurePrompt(
  prompt: string,
  encoder: ImageTextEncoder,
  withImages: boolean,
): Pick<ImageRenderDetails, "words" | "tokens" | "tokensExact" | "tokenLimit" | "overLimit"> {
  const prose = fiboPromptText(prompt);
  const words = countWords(prose);
  const exact = promptTokens(prose, encoder);
  const measured = imagePromptLength(prompt, {
    encoderWords: wordCeilingFor(encoder).warnWords,
    ...encoderTokenFields(encoder),
  });
  const over = measured !== undefined && measured.length > measured.limit;
  return {
    words,
    tokens: exact ?? Math.round(words * encoder.tokensPerWord),
    tokensExact: exact !== undefined,
    tokenLimit: encoder.usableTokens ?? encoder.maxTokens,
    overLimit: over ? (withImages && !encoder.truncatesWithImages ? "advice" : "cut") : undefined,
  };
}

/** The LoRA stack as WanGP receives it, a profile's own LoRAs included. */
function lorasOf(settings: Record<string, unknown>): ImageRenderDetails["loras"] {
  const names = Array.isArray(settings.activated_loras) ? settings.activated_loras : [];
  const multipliers = String(settings.loras_multipliers ?? "").split(/\s+/).filter(Boolean);
  return names
    .filter((name): name is string => typeof name === "string" && name.length > 0)
    .map((name, index) => ({ name, multiplier: multipliers[index] ?? "1" }));
}

/**
 * Describe an image job from the settings about to be submitted.
 *
 * Every value that is in the settings is read from them rather than from the
 * decision that put it there, so what is shown is what WanGP was handed. Only
 * the reasons, which the settings cannot carry, come from the caller.
 */
export function describeImageJob(args: {
  job: ImageRenderDetails["job"];
  model: { modelType: string; name: string };
  settings: Record<string, unknown>;
  encoder: ImageTextEncoder;
  size?: string;
  stepsSource?: string;
  guidanceSource?: string;
  guidanceActive?: boolean;
  negative?: ImageRenderDetails["negative"];
  profile?: string;
  photos: number;
  sourceFrame: boolean;
}): ImageRenderDetails {
  const { settings } = args;
  const prompt = String(settings.prompt ?? "");
  const steps = numeric(settings.num_inference_steps);
  const guidance = numeric(settings.guidance_scale);
  return {
    job: args.job,
    modelType: args.model.modelType,
    modelName: args.model.name,
    size: args.size ?? text(settings.resolution),
    steps,
    stepsSource: steps === undefined ? undefined : args.stepsSource,
    guidance,
    guidanceSource: guidance === undefined ? undefined : args.guidanceSource,
    guidanceActive: guidance === undefined ? undefined : args.guidanceActive,
    // WanGP reads a negative seed as "pick one", which is not a seed worth showing.
    seed: (numeric(settings.seed) ?? -1) >= 0 ? numeric(settings.seed) : undefined,
    ...measurePrompt(prompt, args.encoder, args.photos > 0 || args.sourceFrame),
    negative: args.negative,
    loras: lorasOf(settings),
    profile: args.profile,
    photos: args.photos,
    sourceFrame: args.sourceFrame,
    prompt,
    negativePrompt: text(settings.negative_prompt),
    file: undefined,
    seconds: undefined,
  };
}