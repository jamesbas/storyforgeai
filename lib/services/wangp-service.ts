import { withLetteringRule, withPictureOpening, type PictureLook } from "@/lib/agents/picture-opening";
import { getWangpClient, wangpEnabled } from "@/lib/wangp/factory";
import {
  findPinned,
  referenceImageCapacity,
  selectAudioModel,
  selectImageModel,
  selectVideoModel,
  supportsReferenceImages,
} from "@/lib/wangp/model-router";
import { resolveModel } from "@/lib/wangp/resolve-model";
import { buildSettingsManifest } from "@/lib/wangp/settings";
import { familyOfModel, isFiboFamily, isMinimaxFamily, negativePromptReaches, type ModelFamily } from "@/lib/wangp/family";
import { fiboPromptText, fiboRenderPrompt, mapFiboDescription } from "@/lib/agents/fibo-prompt";
import {
  normaliseNegative,
  positiveConstraintClause,
  unfoldableTerms,
  withoutNegatedModifiers,
} from "@/lib/agents/negative-prompt";
import { statedHeadcount } from "@/lib/media/seam";
import {
  appendAudioProse,
  h3Mode,
  isH3Prompt,
  renderH3Prompt,
  stripH3Envelope,
  usesH3PromptFormat,
  type SceneLine,
} from "@/lib/agents/h3-prompt";
import {
  renderH3ReferencePrompt,
  stripH3ReferencePrompt,
  unscriptedSpeech,
  usesH3ReferenceFormat,
  voiceProblems,
  h3LeadingPictures,
  type H3ReferenceSubject,
} from "@/lib/agents/h3-reference-prompt";
import { clipLengthGuidance } from "@/lib/wangp/clip-length";
import { acceleratorStepHint, imageStepOverride, resolveSteps } from "@/lib/wangp/steps";
import type { ImageStepOverride, ImageStepSettings, StepResolution } from "@/lib/wangp/steps";
import {
  guidanceActive,
  imageModelProfile,
  imageRenderTarget,
  namedImageRenderTarget,
  negativeReach,
  wordCeilingFor,
  type ImageModelProfile,
  type ImageRenderTarget,
  type NegativeFoldReason,
} from "@/lib/wangp/image-capabilities";
import { projectNeedsReferenceImages } from "@/lib/services/reference-needs";
import { resolvePromptBudgetSettings } from "@/lib/services/prompt-budget-settings-service";
import type { PromptBudgetSettings } from "@/lib/schemas/prompt-budget-settings";
import {
  parseAcceleratorProfile,
  profileGuidance,
  profileName,
  splitForProfile,
  type AcceleratorProfileSummary,
  type AppliedProfile,
} from "@/lib/wangp/accelerator-profile";
import {
  offersReferenceCompression,
  REFERENCE_COMPRESSION_SETTING,
  type ReferenceCompression,
} from "@/lib/wangp/reference-compression";
import { resolveResolution, stepFloorFor, clampPreset, videoResolutionCeiling } from "@/lib/wangp/resolution";
import { ensureVideoInput } from "@/lib/media/derivatives";
import { appendTriggerWords, catalogForModel, reconcileLoras } from "@/lib/services/lora-service";
import type { ResolvedLora } from "@/lib/services/lora-service";
import type { LoraKind, LoraSelection } from "@/lib/schemas/lora";
import type { AspectRatio, KeyframeResolutionPreset, ResolutionPreset } from "@/lib/types";
import { SEGMENT_SECONDS } from "@/lib/types";
import type {
  WangpGenerationSettings,
  WangpJob,
  WangpModel,
  WangpModelSchema,
  WangpPurpose,
} from "@/lib/schemas/wangp";
import { config } from "@/lib/config";
import { ValidationError } from "@/lib/errors";
import { logEvent } from "@/lib/telemetry";
import { APP_VERSION } from "@/lib/version";
import { unloadPlanningModelForGeneration } from "@/lib/services/llm-runtime-service";
import { isStandardQwen21Model, QWEN21_STANDARD_GUIDANCE, qwen21ImageOverrides } from "@/lib/wangp/qwen21";
import { encoderTokenFields, imagePromptLength, imagePromptWarnings } from "@/lib/agents/prompt-validation";
import { countWords } from "@/lib/agents/media-prompt-spec";
import { describeImageJob } from "@/lib/services/render-details";
import {
  legendAllowed,
  legendStyleFor,
  legendSubject,
  referenceLegend,
  withReferenceLegend,
} from "@/lib/wangp/reference-legend";
import type { ImageGateContext } from "@/lib/agents/prompt-gate";
import { gateVideoPrompt, type VideoGateContext } from "@/lib/agents/video-prompt-gate";

export type WangpStatus = {
  enabled: boolean;
  mode: "mock" | "live";
  url: string;
  ok: boolean;
  /**
   * Whether WanGP will accept the reference-image paths every render sends.
   * Undefined when it could not be determined — an unreachable or mock server.
   */
  filesystemReads?: boolean;
};

/**
 * The project settings that decide frame size and quality.
 *
 * Passed together because they only mean anything together: the aspect ratio
 * picks the shape and the preset picks the size along it. Keyframes may be
 * `native`; a clip's frame options never are (`VideoFrameOptions`).
 */
export type FrameOptions = {
  aspectRatio: AspectRatio;
  resolutionPreset: KeyframeResolutionPreset;
};

export type VideoFrameOptions = FrameOptions & { resolutionPreset: ResolutionPreset };

export async function getWangpStatus(): Promise<WangpStatus> {
  const client = getWangpClient();
  const ok = await client.health().catch(() => false);
  const filesystemReads = ok
    ? await client.allowsFilesystemPaths?.().catch(() => undefined)
    : undefined;
  return { enabled: wangpEnabled(), mode: client.mode, url: config.wangp.url, ok, filesystemReads };
}

export async function listWangpModels(
  output?: "image" | "video" | "audio",
): Promise<WangpModel[]> {
  const client = getWangpClient();
  const models = await client.listModels(output);
  logEvent("wangp.discovery", { output: output ?? "all", count: models.length });
  return models;
}

/** Forget the catalogue, so the next listing walks WanGP again. */
export function resetWangpModelCache(): void {
  getWangpClient().resetModelCache?.();
}

/**
 * Read the catalogue once at startup so nothing else has to wait for it.
 *
 * WanGP returns ten models per call, so a cold read of a full install is a
 * fifteen-call walk — long enough to be a visible stall the first time a
 * project's settings are opened. Failure is ignored: WanGP is often started
 * after StoryForgeAI, and the first real request re-reads.
 */
export async function warmWangpModelCache(): Promise<void> {
  try {
    await getWangpClient().listModels();
  } catch (err) {
    logEvent("wangp.discovery.warm_failed", {
      message: err instanceof Error ? err.message : "unknown",
    });
  }
}

export async function getWangpModelSchema(modelType: string): Promise<WangpModelSchema> {
  return getWangpClient().getModelSchema(modelType);
}

/**
 * Check a selection against the model that was actually resolved.
 *
 * This has to happen here rather than in the caller: the manifest builders pick
 * the model themselves and may substitute the project's pin (see
 * `buildImageManifest`), so the caller does not know what the LoRAs will be
 * applied to.
 */
async function lorasFor(
  model: import("@/lib/schemas/wangp").WangpModel,
  selected: LoraSelection[] | undefined,
  sceneId: string,
  kind: LoraKind,
): Promise<ResolvedLora[]> {
  if (!selected?.length) return [];
  return reconcileLoras(selected, await catalogForModel(model), {
    sceneId,
    modelType: model.modelType,
    kind,
  });
}

/**
 * Fold a LoRA stack's trigger words into the prompt.
 *
 * Done here rather than in the stored scene prompt because the stack is only
 * known once the model is resolved: a substitution can drop LoRAs, and their
 * trigger words must go with them rather than lingering in the prompt.
 */
function withTriggerWords(prompt: string, loras: readonly ResolvedLora[]): string {
  if (!config.media.appendLoraTriggerWords) return prompt;
  return appendTriggerWords(prompt, loras);
}

/**
 * Deliver the exclusion in whatever form the chosen model can act on.
 *
 * The model is only known here, after resolution: a pin can be missing from the
 * catalogue and fall through to the router, so the family a prompt was written
 * for is not necessarily the family that renders it. On FLUX and Krea 2 Turbo the
 * negative prompt is discarded by the model, so it is folded into the positive
 * prompt as the thing to render instead; everywhere else it is passed through,
 * normalised, because prompts written before this existed still carry prose
 * negations that a sampler cannot read.
 *
 * The family answers whether a model *acts* on a negative prompt; the schema
 * answers whether it will even be handed one, and the two can disagree inside
 * one family. Verified live: `ltx2_22B_distilled_1_1` declares
 * `negative_prompt`, every `ltx2_25_*` checkpoint dropped it — so a family-only
 * answer sent LTX 2.5's exclusions into a manifest that discards them. The
 * schema can only ever add folding, never remove it, so a family known to
 * ignore the field keeps its positive constraint either way.
 *
 * `reach` is the image path's answer from the model's own definition and the
 * CFG the job runs at (`negativeReach`); when supplied it replaces the family
 * rules. Video jobs and MCP v1 pass none, so they route exactly as before.
 */
function routeNegative(
  model: Pick<WangpModel, "modelType" | "metadata">,
  prompt: string,
  negative: string | undefined,
  context: { sceneId: string; purpose: string },
  declaresNegative?: boolean,
  reach?: { reaches: boolean; reason?: NegativeFoldReason },
): { prompt: string; negativePrompt: string | undefined; path: NegativePath; terms: number } {
  const family = familyOfModel(model);
  if (family === "fibo" && declaresNegative !== false && negative?.trimStart().startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(negative);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("Expected a JSON object.");
      }
    } catch (error) {
      throw new ValidationError(`Invalid Fibo negative-caption JSON: ${error instanceof Error ? error.message : ""}`);
    }
    return { prompt, negativePrompt: negative, path: "sent", terms: 1 };
  }
  const terms = negative?.trim() ? normaliseNegative(negative) : "";
  if (!terms) return { prompt, negativePrompt: negative, path: "none", terms: 0 };
  const count = terms.split(", ").length;

  if (reach ? reach.reaches : negativePromptReaches(family, declaresNegative, model.modelType)) {
    // A keyframe that both names an absence and sends it as a negative draws
    // it anyway; the negative carries it on its own. A clip's "without
    // stopping" is direction, not a trait, so only frames are edited.
    const still = context.purpose === "start_frame" || context.purpose === "end_frame";
    return {
      prompt: still && !isFiboFamily(family) ? withoutNegatedModifiers(prompt, terms) : prompt,
      negativePrompt: terms,
      path: "sent",
      terms: count,
    };
  }

  const foldOptions = { family, prompt };
  const clause = positiveConstraintClause(terms, statedHeadcount(
    isFiboFamily(family) ? fiboPromptText(prompt) : prompt,
  ), foldOptions);
  const dropped = unfoldableTerms(terms, foldOptions);
  logEvent("wangp.negative.folded", {
    ...context,
    modelType: model.modelType,
    family,
    declared: declaresNegative ?? null,
    reason: reach?.reason ?? (declaresNegative === false ? "not_declared" : "family_rule"),
    terms: count,
    // Naming these to a model that cannot negate would summon them, so they are
    // discarded rather than folded. Counted so the loss is not silent.
    dropped: dropped.length,
    droppedTerms: dropped,
  });
  return {
    prompt: isFiboFamily(family) ? mapFiboDescription(prompt, (text) => `${text}${clause}`) : `${prompt}${clause}`,
    negativePrompt: undefined,
    path: dropped.length >= count ? "dropped" : "folded",
    terms: count,
  };
}

/** What became of a job's exclusions: sent as a negative, folded into the prompt, lost, or none. */
type NegativePath = "sent" | "folded" | "dropped" | "none";

/** Whether this checkpoint will receive a negative prompt at all. */
function declaresNegativePrompt(schema: WangpModelSchema): boolean {
  return schema.fields.some((field) => field.name === "negative_prompt");
}

/**
 * Put the prompt in MiniMax H3's native envelope, or take it back out again.
 *
 * Decided here for the same reason as `routeNegative`: a prompt is written for
 * the pinned family, and a pin missing from the catalogue falls through to the
 * router, so the family that renders is not always the one it was written for.
 * Handing `integrated_multimodal_description:` to a Wan model would render
 * those words rather than obey them, so the envelope is stripped back off
 * anywhere it does not belong.
 *
 * Doing it at render time also means the suffixes every prompt collects —
 * look, cast continuity, scene direction — are already appended and land
 * inside the timeline field, rather than after the last label where they would
 * break the format.
 */
function routeH3Format(
  model: Pick<WangpModel, "modelType" | "metadata">,
  prompt: string,
  args: {
    imageStart?: string;
    imageEnd?: string;
    durationSeconds?: number;
    soundscape?: string;
    score?: string;
    videoSource?: string;
    dialogue?: readonly SceneLine[];
  },
  context: { sceneId: string; purpose: string },
): string {
  const family = familyOfModel(model);
  const wanted = config.flags.h3NativePromptFormat && usesH3PromptFormat(family);
  if (!wanted) {
    const plain = stripH3Envelope(stripH3ReferencePrompt(prompt));
    // Dropping the layers here would leave H3 writing a soundtrack from no
    // direction at all, because its directive keeps them out of the timeline.
    return usesH3PromptFormat(family)
      ? appendAudioProse(plain, args.soundscape, args.score)
      : plain;
  }
  if (isH3Prompt(prompt)) return prompt;

  const hasStart = Boolean(args.imageStart);
  const hasEnd = Boolean(args.imageEnd);
  logEvent("wangp.h3_format.applied", {
    ...context,
    modelType: model.modelType,
    mode: args.videoSource ? "video_continuation" : h3Mode(hasStart, hasEnd),
  });

  return renderH3Prompt({
    body: prompt,
    soundscape: args.soundscape,
    score: args.score,
    durationSeconds: args.durationSeconds ?? SEGMENT_SECONDS,
    hasStart,
    hasEnd,
    hasVideoSource: Boolean(args.videoSource),
    dialogue: args.dialogue,
  });
}

/**
 * A character whose face this clip has to hold, and the photographs that fix it.
 */
export type CastReference = {
  /** Library id, for telemetry. */
  characterId?: string;
  name: string;
  description?: string;
  /**
   * Absolute paths, readable by the WanGP process, most representative first.
   *
   * A list rather than one path because a reference-to-video model conditions
   * identity across a whole clip and can hold several angles of the same face.
   * Usually one: extra references are opt-in and cost render time.
   */
  imagePaths: string[];
  /**
   * The character's voice recording, set only when they speak in this shot.
   * Used only by a model that accepts audio references (H3 Ref2VA).
   */
  voicePath?: string;
};

/**
 * How many characters one Ref2VA scene may pin.
 *
 * Every reference lengthens the same packed multimodal sequence, and the
 * measured cost is roughly seven minutes each: three characters is already a
 * thirty-minute clip. The cap is a refusal rather than a trim because quietly
 * dropping a character produces a clip where someone's face is simply wrong,
 * which looks like the model failing rather than a limit being hit.
 */
const REF2VA_MAX_CHARACTERS = 3;

/**
 * Build the reference list and the subjects that name it.
 *
 * Order is the contract (FR-3): start frame, end frame, then one photograph per
 * character. WanGP emits `<Picture N>` in exactly this order and the prompt
 * refers to those numbers, so a reordering here silently re-labels every
 * reference in the prose.
 */
function composeRef2vaReferences(
  args: {
    imageStart?: string;
    imageEnd?: string;
    videoSource?: string;
    cast?: readonly CastReference[];
  },
  context: { sceneId: string; purpose: string },
  keyframesAsReferences: boolean,
  acceptsVoices = false,
): {
  imageRefs: string[];
  audioRefs: string[];
  subjects: H3ReferenceSubject[];
  keyframesAsReferences: boolean;
} {
  // An anchored generation needs both ends. Ref2VA has no positional first
  // frame — the role is asserted in prose — and a live run with only a start
  // frame lost the composition entirely. Continuation is the exception: its
  // opening state comes from `video_source`, so it deliberately has no anchors.
  if (!args.videoSource && (!args.imageStart || !args.imageEnd)) {
    throw new ValidationError(
      "Reference mode needs both a start and an end frame: with only one anchor the model has " +
        "nothing holding the composition and renders the shot from the prompt alone. Render both " +
        "keyframes, or switch this project to first-and-last-frame mode.",
    );
  }

  const cast = args.cast ?? [];
  if (cast.length > REF2VA_MAX_CHARACTERS) {
    throw new ValidationError(
      `Reference mode holds at most ${REF2VA_MAX_CHARACTERS} characters per scene, and this one ` +
        `pins ${cast.length}. Each adds about seven minutes to the clip. Reduce the cast in this ` +
        "scene, or switch this project to first-and-last-frame mode.",
    );
  }

  const anchors = [args.imageStart, args.imageEnd].filter((path): path is string => Boolean(path));

  // Picture numbering is positional and the prompt refers to it. WanGP's H3
  // pipeline presents the frames it anchors on before any reference image —
  // the start frame, or the frame a continuation picks up from, then the end
  // frame — and does so whether they arrive as native inputs or inside
  // `image_refs` (`prepare_keyframes`, then `_add_image_reference`; its own
  // guide: "start or continued frame (<Picture 1>), end image, … then
  // references"). Counting only what is in `image_refs` named the first
  // keyframe as the character's photograph whenever the keyframes went native.
  const leadingPictures = h3LeadingPictures(Boolean(args.imageStart), Boolean(args.imageEnd), Boolean(args.videoSource));
  const imageRefs = [...(keyframesAsReferences ? anchors : [])];
  const audioRefs: string[] = [];
  const voicedCharacters: string[] = [];
  const subjects: H3ReferenceSubject[] = [];
  let photographs = 0;
  for (const member of cast) {
    if (!member.imagePaths.length) continue;
    // Voices follow the subjects' order, so `<Audio N>` is the Nth voiced
    // subject and lands in the Nth audio guide (SPEC-012 FR-6).
    let audioIndex: number | undefined;
    if (member.voicePath && acceptsVoices) {
      audioRefs.push(member.voicePath);
      audioIndex = audioRefs.length;
      if (member.characterId) voicedCharacters.push(member.characterId);
    } else if (member.voicePath) {
      logEvent("wangp.ref2va.voice_skipped", {
        ...context,
        characterId: member.characterId,
        reason: "unsupported_model",
      });
    }
    // Computed from how many pictures precede this character, not from their
    // place in the cast: a character may contribute more than one photograph.
    const first = leadingPictures + photographs + 1;
    subjects.push({
      name: member.name,
      description: member.description,
      // The first of this character's pictures is the one the prose names.
      pictureIndex: first,
      ...(member.imagePaths.length > 1
        ? { additionalPictureIndices: member.imagePaths.slice(1).map((_, i) => first + 1 + i) }
        : {}),
      ...(audioIndex ? { audioIndex } : {}),
    });
    imageRefs.push(...member.imagePaths);
    photographs += member.imagePaths.length;
  }

  // WanGP counts only `image_refs` against audio references, and keyframes sent
  // through native start/end inputs are not among them — so the photographs are
  // the count that has to cover the voices (FR-7). Every voiced subject brings
  // at least one, so this is unreachable unless that invariant breaks.
  if (audioRefs.length > photographs) {
    throw new ValidationError(
      `Reference mode needs at least as many character photographs as voice recordings, and this ` +
        `scene has ${photographs} photographs for ${audioRefs.length} voices.`,
    );
  }

  logEvent("wangp.ref2va.composed", {
    ...context,
    referenceCount: imageRefs.length,
    characterCount: cast.length,
    photosPerCharacter: cast.map((member) => member.imagePaths.length),
    voiceCount: audioRefs.length,
    voicedCharacters,
  });

  return { imageRefs, audioRefs, subjects, keyframesAsReferences };
}

/**
 * Which video model a job will actually run on.
 *
 * Extracted so the settings screen can name what "Automatic" resolves to. A
 * picker that says "best ranked" without saying what that is leaves the user
 * unable to tell a sensible default from a wrong one, and the only thing worse
 * than not showing it is showing a second implementation's guess — so both go
 * through here.
 */
function pickVideoModel(
  models: WangpModel[],
  args: { modelType?: string; modelStrategy: import("@/lib/schemas/project").Project["modelStrategy"] },
  options?: { log?: boolean },
): WangpModel {
  return resolveModel(
    models,
    args.modelType || config.wangp.videoModel,
    () => selectVideoModel(models, { modelStrategy: args.modelStrategy }),
    "video_segment",
    options,
  );
}

/**
 * Whether a keyframe can be rendered as an edit of a frame the scene did not
 * inherit — its own opening — on the model the project would otherwise use.
 *
 * A carried frame may substitute a model that accepts no image; that trade is
 * documented on the settings screen. An optional own-start edit may not: a pin
 * such as Krea 2 Turbo that cannot take a source simply keeps its creation
 * prompt, rather than being swapped for another model and losing its LoRAs.
 */
export async function imageModelEditsSourceFrames(
  project: Pick<import("@/lib/schemas/project").Project, "imageModel" | "modelStrategy">,
): Promise<boolean> {
  const models = await getWangpClient().listModels("image");
  const pinned = findPinned(models, project.imageModel || config.wangp.imageModel);
  if (pinned) return supportsReferenceImages(pinned);
  const chosen = selectImageModel(models, { modelStrategy: project.modelStrategy }, {
    requireReferenceImages: true,
  });
  return chosen !== null && supportsReferenceImages(chosen);
}

/**
 * Which image model a job will actually run on, references included.
 *
 * A pinned model that cannot accept references would silently drop them:
 * `buildSettingsManifest` only writes fields the schema declares, so the job
 * would render happily with no character conditioning and nothing to debug.
 * Model choice is therefore constrained while references are in play, and the
 * substitution is logged so it is visible rather than mysterious.
 */
function pickImageModel(
  models: WangpModel[],
  args: {
    modelType?: string;
    modelStrategy: import("@/lib/schemas/project").Project["modelStrategy"];
    needsRefs: boolean;
    purpose: string;
  },
  options?: { log?: boolean },
): WangpModel {
  const pin = args.modelType || config.wangp.imageModel;
  const pinnedModel = findPinned(models, pin);
  const pinRejected = args.needsRefs && pinnedModel !== null && !supportsReferenceImages(pinnedModel);
  if (pinRejected && (options?.log ?? true)) {
    logEvent("wangp.model.selected", {
      purpose: args.purpose,
      pinned: pin,
      resolved: false,
      reason: "pinned_model_cannot_accept_reference_images",
    });
  }

  return resolveModel(
    models,
    pinRejected ? undefined : pin,
    () =>
      selectImageModel(models, { modelStrategy: args.modelStrategy }, {
        requireReferenceImages: args.needsRefs,
      }),
    args.purpose,
    options,
  );
}

/**
 * What the pickers above would choose right now, without choosing it.
 *
 * Returns null rather than throwing when nothing fits: this answers a question
 * the settings screen asked, and a screen that fails to load because no model
 * is installed is less useful than one that says so.
 */
export async function previewModelChoice(args: {
  modelStrategy: import("@/lib/schemas/project").Project["modelStrategy"];
  imageModel?: string;
  videoModel?: string;
  needsReferenceImages?: boolean;
}): Promise<{
  image: WangpModel | null;
  video: WangpModel | null;
  /**
   * A pin WanGP has never heard of. Distinct from a pin that was overridden
   * for a reason — the screen has to say which, and "not in the catalogue" is
   * a claim it cannot make from the resolved model alone.
   */
  pinMissing: { image: boolean; video: boolean };
}> {
  const client = getWangpClient();
  const [imageModels, videoModels] = await Promise.all([
    client.listModels("image"),
    client.listModels("video"),
  ]);

  const attempt = <T>(pick: () => T): T | null => {
    try {
      return pick();
    } catch {
      return null;
    }
  };

  return {
    pinMissing: {
      image: Boolean(args.imageModel) && !findPinned(imageModels, args.imageModel),
      video: Boolean(args.videoModel) && !findPinned(videoModels, args.videoModel),
    },
    image: attempt(() =>
      pickImageModel(
        imageModels,
        {
          modelType: args.imageModel,
          modelStrategy: args.modelStrategy,
          needsRefs: Boolean(args.needsReferenceImages),
          purpose: "start_frame",
        },
        { log: false },
      ),
    ),
    video: attempt(() =>
      pickVideoModel(
        videoModels,
        { modelType: args.videoModel, modelStrategy: args.modelStrategy },
        { log: false },
      ),
    ),
  };
}

/**
 * The image model a project's keyframe prompts are written for (SPEC-014 M4).
 *
 * Asks the same question the render will — the pin, substituted when the
 * project sends reference images the pin cannot take, else the router — so a
 * prompt is sized for the model that will actually read it. Without WanGP it
 * falls back to the pin by name, then the env pin, then nothing. Lists models
 * only (cached); no schema read.
 */
export async function resolveImageRenderTarget(
  record: { project: import("@/lib/schemas/project").Project },
  options: { settings?: PromptBudgetSettings } = {},
): Promise<ImageRenderTarget> {
  const { project } = record;
  const settings = options.settings ?? await resolvePromptBudgetSettings();
  const pin = project.imageModel || undefined;
  const envPin = config.wangp.imageModel || undefined;
  const pinned = Boolean(pin || envPin);
  let target: ImageRenderTarget;
  try {
    const models = await getWangpClient().listModels("image");
    const model = pickImageModel(
      models,
      {
        modelType: pin,
        modelStrategy: project.modelStrategy,
        needsRefs: projectNeedsReferenceImages(project),
        purpose: "start_frame",
      },
      { log: false },
    );
    target = imageRenderTarget({
      modelType: model.modelType,
      baseModelType: model.metadata.baseModelType,
      source: "model_choice",
      pinned,
      settings,
    });
  } catch {
    target = namedImageRenderTarget({ pin, envPin, settings });
  }
  logEvent("prompt.image_target.resolved", {
    projectId: project.id,
    modelType: target.modelType ?? null,
    source: target.source,
    pinned,
    budgetWords: target.budgetWords ?? null,
    warnWords: target.warnWords ?? null,
  });
  return target;
}

/**
 * FLUX 3's text encoder drops every line whose first non-space character is
 * `#` (`flux3/text_encoder.py:78`), so a Markdown-style heading would vanish
 * from the prompt. The marker goes; the words stay.
 */
export function withoutHashLines(prompt: string): { text: string; lines: number } {
  let lines = 0;
  const text = prompt
    .split("\n")
    .map((line) => {
      if (!/^\s*#/.test(line)) return line;
      lines += 1;
      return line.replace(/^(\s*)#+[ \t]*/, "$1");
    })
    .join("\n");
  return { text, lines };
}

/** A clip's start and end frames as the video model should receive them. */
async function clipFrames(args: { imageStart?: string; imageEnd?: string }): Promise<{
  imageStart?: string;
  imageEnd?: string;
}> {
  const [imageStart, imageEnd] = await Promise.all([
    args.imageStart ? ensureVideoInput(args.imageStart) : undefined,
    args.imageEnd ? ensureVideoInput(args.imageEnd) : undefined,
  ]);
  return { ...(imageStart ? { imageStart } : {}), ...(imageEnd ? { imageEnd } : {}) };
}

/**
 * Discovery-first manifest build: pick a video model that supports start frames,
 * fetch its schema, then override only validated fields (spec Section 11.3).
 */
export async function buildVideoManifest(args: {
  sceneId: string;
  prompt: string;
  negativePrompt?: string;
  validation?: VideoGateContext;
  imageStart?: string;
  imageEnd?: string;
  /** Previous scene's clip to continue from, for `continue_video` continuity. */
  videoSource?: string;
  /** LoRAs selected for this scene's video generation. */
  loras?: LoraSelection[];
  modelStrategy: import("@/lib/schemas/project").Project["modelStrategy"];
  /** Per-project pin. Outranks the env pin; falls through to the router. */
  modelType?: string;
  fps?: number;
  /** Segment length; the last scene may be shorter than a full segment. */
  durationSeconds?: number;
  /** Per-project step override. Undefined lets `resolveSteps` decide. */
  steps?: number;
  /** Project aspect ratio and clip quality preset (never `native`). */
  frame?: VideoFrameOptions;
  /** Ambience and audience-only score, for the families that field them apart. */
  soundscape?: string;
  score?: string;
  /**
   * The prompts the two keyframes were rendered from. Only the reference
   * variant uses them, to say what each anchor picture contains — a label alone
   * tells the model a picture is the opening frame but not what matching it
   * would look like.
   */
  startFramePrompt?: string;
  endFramePrompt?: string;
  /**
   * Characters whose identity this clip must hold throughout, with their
   * photographs. Only consumed by the reference variant; the keyframe variants
   * inherit identity from the two frames and are sent none.
   */
  cast?: readonly CastReference[];
  /**
   * The scene's dialogue. Tags each line it contains as H3 speech whatever verb
   * introduces it, and decides whether a voice recording can be tied to its
   * speaker. Defaults to the dialogue carried in `validation`.
   */
  dialogue?: readonly SceneLine[];
  /** WanGP accelerator profile id, applied whole. See `accelerator-profile.ts`. */
  acceleratorProfile?: string;
  /** H3 reference compression. Sent only to a model that offers it. */
  referenceCompression?: ReferenceCompression;
}): Promise<WangpGenerationSettings> {
  // A keyframe over 4 MP (Native) reaches the clip as a ≤ 4 MP copy, through
  // native start/end inputs and H3 references alike; any other is sent as it
  // is (SPEC-014 M5). Done first, so nothing below sees the full-size path.
  args = { ...args, ...(await clipFrames(args)) };
  const client = getWangpClient();
  const videoModels = await client.listModels("video");
  const model = pickVideoModel(videoModels, args);
  const schema = await client.getModelSchema(model.modelType);
  const context = { sceneId: args.sceneId, purpose: "video_segment" as const };
  const profile = args.acceleratorProfile
    ? await loadAcceleratorProfile(model, args.acceleratorProfile, context)
    : undefined;
  const selected = await lorasFor(model, args.loras, args.sceneId, "video");
  const { kept: loras, replaced } = profile
    ? splitForProfile(selected, profile)
    : { kept: selected, replaced: [] };
  if (profile && replaced.length) {
    logEvent("wangp.accelerator_profile.loras_replaced", {
      ...context,
      modelType: model.modelType,
      profile: profile.name,
      replacedLoras: replaced.map((lora) => lora.name),
    });
  }
  const routed = routeNegative(
    model,
    withTriggerWords(args.prompt, loras),
    args.negativePrompt,
    context,
    declaresNegativePrompt(schema),
  );

  const family = familyOfModel(model);

  // Reference mode replaces the keyframe pathway rather than adding to it: this
  // family historically exposed only `image_refs`, while current Wan2GP builds
  // can also expose native start/end inputs. Prefer those when discovered and
  // retain the reference-labelled fallback for older schemas.
  const ref2vaHasKeyframeInputs = schema.fields.some(
    (field) => field.name === "image_start" || field.name === "image_end",
  );
  // Voices need the model to say it reuses reference audio *and* to expose the
  // guide it would be read from; either alone would drop them silently.
  const acceptsVoices =
    Boolean(model.metadata.mediaInputs?.audio?.reference) &&
    schema.fields.some((field) => field.name === "audio_guide");
  const ref2vaKeyframesAsReferences = !ref2vaHasKeyframeInputs;
  let reference = usesH3ReferenceFormat(family)
    ? composeRef2vaReferences(args, context, ref2vaKeyframesAsReferences, acceptsVoices)
    : undefined;

  const dialogue = args.dialogue ?? args.validation?.scene.dialogue ?? undefined;
  const referenceParts = (subjects: H3ReferenceSubject[]) => ({
    body: stripH3Envelope(routed.prompt),
    subjects,
    startFrameDescription: args.startFramePrompt,
    endFrameDescription: args.endFramePrompt,
    hasStart: Boolean(args.imageStart),
    hasEnd: Boolean(args.imageEnd),
    hasVideoSource: Boolean(args.videoSource),
    soundscape: args.soundscape,
    score: args.score,
    dialogue,
  });

  // A recording is withheld rather than sent with words it cannot be tied to:
  // H3 given a voice and untagged speech improvises in it, and was heard reading
  // the scene's description aloud. Withholding costs the likeness of one voice
  // in one clip; sending costs the clip.
  const voiceWarnings: string[] = [];
  const problems = reference ? voiceProblems(referenceParts(reference.subjects)) : [];
  if (reference && problems.length) {
    const reasons = new Map(problems.map((problem) => [problem.name.trim().toLocaleLowerCase(), problem.reason]));
    const reasonOf = (member: CastReference) => reasons.get(member.name.trim().toLocaleLowerCase());
    for (const member of args.cast ?? []) {
      const reason = reasonOf(member);
      if (!reason) continue;
      logEvent("wangp.ref2va.voice_skipped", { ...context, characterId: member.characterId, reason });
      voiceWarnings.push(
        reason === "line_not_tagged"
          ? `video: ${member.name}'s voice sample was not sent, because their dialogue could not be ` +
              "found word for word in the video prompt. Quote each of their lines exactly as the scene " +
              "card has it, then render the video again."
          : `video: ${member.name}'s voice sample was not sent, because the video prompt quotes speech ` +
              "that is not in the scene's dialogue, which H3 could make up in that voice. Add those " +
              "words to the scene's dialogue or take them out of the video prompt, then render the " +
              "video again.",
      );
    }
    reference = composeRef2vaReferences(
      { ...args, cast: args.cast?.map((member) => (reasonOf(member) ? { ...member, voicePath: undefined } : member)) },
      context,
      ref2vaKeyframesAsReferences,
      acceptsVoices,
    );
  }
  // Said whether or not anyone has a voice: an untagged quotation is something
  // H3 is not told to say, and a tagged one the card lacks means the two disagree.
  if (reference) {
    for (const extra of unscriptedSpeech(referenceParts(reference.subjects))) {
      const words = `"${extra.words.length > 80 ? `${extra.words.slice(0, 77)}...` : extra.words}"`;
      voiceWarnings.push(
        extra.tagged
          ? `video: ${words} is spoken in the video prompt but is not a line in the scene's dialogue. ` +
              "Make the scene's dialogue and the video prompt match."
          : `video: ${words} reads as speech, but it is not a line in the scene's dialogue, so H3 is ` +
              "not told to say it. Add it to the scene's dialogue or take it out of the video prompt.",
      );
    }
  }

  const prompt = reference
    ? renderH3ReferencePrompt(referenceParts(reference.subjects))
    : routeH3Format(model, routed.prompt, { ...args, dialogue }, context);

  // A heavy model can make its own quality preset impractical, so the request
  // is held at the model's ceiling. Only ever downward — see `clampPreset`.
  const requested = args.frame?.resolutionPreset ?? "standard";
  const ceiling = videoResolutionCeiling(family);
  const preset = clampPreset(requested, ceiling);
  const clamped = preset !== requested;
  if (clamped) {
    logEvent("wangp.resolution.clamped", {
      ...context,
      modelType: model.modelType,
      requested,
      preset,
    });
  }
  // Built rather than only patched: a caller with no frame options still has a
  // preset — the default one — and dropping the object here threw the clamp
  // away while the telemetry above went on reporting that it had been applied.
  const frame: VideoFrameOptions = {
    aspectRatio: args.frame?.aspectRatio ?? (config.defaults.aspectRatio as AspectRatio),
    resolutionPreset: preset,
  };

  const manifest = buildSettingsManifest(schema, {
    sceneId: args.sceneId,
    purpose: "video_segment",
    prompt,
    negativePrompt: routed.negativePrompt,
    imageStart: reference?.keyframesAsReferences ? undefined : args.imageStart,
    imageEnd: reference?.keyframesAsReferences ? undefined : args.imageEnd,
    imageRefs: reference?.imageRefs,
    audioRefs: reference?.audioRefs,
    // "I" — references are people and objects. Taken from the metadata WanGP
    // wrote beside a hand-made Ref2VA render that came out correct, on this
    // same checkpoint. "KI" moved which picture the model read as the opening
    // frame, and an empty value had the references ignored altogether.
    imageRefsLeadWithScene: reference ? false : undefined,
    videoSource: args.videoSource,
    loras,
    loraCapable: model.metadata.supportsLora,
    fps: args.fps ?? config.defaults.fps,
    durationSeconds: args.durationSeconds,
    slidingWindows: isMinimaxFamily(family),
    slidingWindowSize: clipLengthGuidance(family)?.slidingWindowFrames,
    // A hard stop only for a variant that genuinely publishes one. Current H3
    // variants use Wan2GP sliding windows, so their guidance leaves this unset.
    maxFrames: clipLengthGuidance(family)?.maxFrames,
    resolution: resolutionFor(schema, frame, { ...context, modelType: model.modelType }, family),
    // Rendering small is only half of the low-resolution strategy; without the
    // upscale it is just a small clip. WanGP holds this as saved UI state, so
    // it is written rather than inherited. H3 is cleared explicitly: earlier
    // builds held it at 480p and wrote an upscaler, and a 1080p clip inheriting
    // that would be upscaled again to a size nobody asked for.
    spatialUpsampling: clamped
      ? config.media.videoSpatialUpsampling
      : isMinimaxFamily(family) ? "" : undefined,
    // A profile's step count is part of its recipe (AnyFlow refuses any other),
    // so it is written by the profile and the automatic resolution is skipped.
    steps: profile ? undefined : stepsFor(
      model.modelType,
      schema,
      loras,
      args.steps,
      stepFloorFor(preset, config.wangp.minVideoSteps),
      context,
    ),
    acceleratorProfile: profile,
    customSettings: referenceCompressionFor(schema, args.referenceCompression, {
      ...context,
      modelType: model.modelType,
    }),
  });
  clearStepSkippingForCompression(manifest.settings, { ...context, modelType: model.modelType });
  if (args.validation) {
    manifest.promptWarnings = gateVideoPrompt(String(manifest.settings.prompt ?? ""), args.validation)
      .map((warning) => `video: ${warning}`);
    if (manifest.promptWarnings.length) logEvent("prompt.validation", {
      sceneId: args.sceneId, kind: "video", warningCount: manifest.promptWarnings.length,
    });
  }
  if (voiceWarnings.length) {
    manifest.promptWarnings = [...(manifest.promptWarnings ?? []), ...voiceWarnings];
  }
  return manifest;
}

/**
 * The frame size for a job, snapped to what the model actually offers.
 *
 * Logged for the same reason as the step count: a project set to 9:16 that
 * renders landscape is obvious in the output and invisible in the settings.
 */
function resolutionFor(
  schema: WangpModelSchema,
  frame: FrameOptions | undefined,
  context: { sceneId: string; purpose: WangpPurpose; modelType: string },
  family?: ModelFamily,
  native?: ImageModelProfile["native"],
): string {
  const allowed = schema.fields.find((field) => field.name === "resolution")?.allowed;
  const aspectRatio = frame?.aspectRatio ?? config.defaults.aspectRatio as AspectRatio;
  const resolution = resolveResolution({
    aspectRatio,
    preset: frame?.resolutionPreset ?? "standard",
    fallback: config.defaults.resolution,
    allowed: allowed?.map(String),
    family,
    native: native?.sizes,
  });

  logEvent("wangp.resolution.resolved", {
    ...context,
    resolution,
    aspectRatio: frame?.aspectRatio,
    preset: frame?.resolutionPreset,
    // Native with no known size for this model and aspect renders at High (Q3).
    ...(frame?.resolutionPreset === "native" && aspectRatio !== "custom"
      ? { nativeSize: native?.sizes[aspectRatio] ?? null }
      : {}),
  });
  return resolution;
}

/**
 * Decide the step count and say why.
 *
 * Logged because a step count that changes underneath you is invisible: the job
 * succeeds, the image is just wrong, and nothing in the output points at the
 * cause. This is the video path; image jobs go through `previewImageSteps`.
 */
function stepsFor(
  modelType: string,
  schema: WangpModelSchema,
  loras: readonly ResolvedLora[],
  override: number | undefined,
  floor: number,
  context: { sceneId: string; purpose: WangpPurpose },
  baseModelType?: string,
): number | undefined {
  const raw = schema.defaultSettings.num_inference_steps;
  const resolution = resolveSteps({
    modelType: `${modelType} ${baseModelType ?? ""}`,
    modelDefault: typeof raw === "number" ? raw : undefined,
    loras,
    override,
    floor,
  });
  if (!resolution) return undefined;

  logEvent("wangp.steps.resolved", {
    ...context,
    modelType,
    steps: resolution.steps,
    reason: resolution.reason,
    modelDefault: raw,
  });
  return resolution.steps;
}

/** An image job's step count, why, and what it was decided from. */
export type ImageStepDecision = StepResolution & {
  profile: ImageModelProfile;
  override?: ImageStepOverride;
  /** The accelerator LoRA whose filename named the count, for `lora_step_hint`. */
  lora?: string;
  /** The user's count for this model, kept but unused while an accelerator profile sets the count. */
  setAside?: number;
};

/**
 * How many steps an image job on this model runs, and why.
 *
 * The single answer for the render and the settings screen, so the two cannot
 * disagree. A trusted recipe (SPEC-014 Q1) is the count at every preset; without
 * one — MCP v1, a server older than 1.30.0, the mock client — the job resolves
 * exactly as before, with the preset-scaled floor.
 *
 * `absolute` is an explicit count from a caller that has already decided
 * (scripts); otherwise the override is the user's count for this model.
 *
 * An accelerator profile with a step count owns it (SPEC-016 D2): its LoRAs
 * are trained for that count, so neither the recipe, the floor nor the user's
 * count for this model replaces it. The user's count is reported as set aside.
 * Only an `absolute` count still wins.
 */
export function previewImageSteps(
  model: Pick<WangpModel, "modelType" | "metadata">,
  schema: WangpModelSchema,
  loras: readonly LoraSelection[],
  overrides: ImageStepSettings,
  preset: KeyframeResolutionPreset,
  absolute?: number,
  profile: ImageModelProfile = imageModelProfile(schema, model),
  accelerator?: AppliedProfile,
): ImageStepDecision | undefined {
  if (absolute === undefined && accelerator?.steps !== undefined) {
    const stored = imageStepOverride(overrides, model.modelType);
    return {
      steps: accelerator.steps,
      reason: "accelerator_profile",
      profile,
      ...(stored ? { setAside: stored.steps } : {}),
    };
  }
  const override: ImageStepOverride | undefined = absolute !== undefined
    ? { steps: absolute, reason: "project_override" }
    : imageStepOverride(overrides, model.modelType);
  const raw = schema.defaultSettings.num_inference_steps;
  // Fibo's name rule reads the base model type; nothing else ever has.
  const baseModelType = isFiboFamily(familyOfModel(model)) ? model.metadata.baseModelType : undefined;
  const resolution = resolveSteps({
    modelType: `${model.modelType} ${baseModelType ?? ""}`,
    modelDefault: typeof raw === "number" ? raw : undefined,
    loras,
    override: override?.steps,
    floor: stepFloorFor(preset, config.wangp.minImageSteps),
    profile: profile.recipe.trusted ? profile : undefined,
  });
  if (!resolution) return undefined;
  const hint = resolution.reason === "lora_step_hint" ? acceleratorStepHint(loras) : undefined;
  return { ...resolution, profile, ...(override ? { override } : {}), ...(hint ? { lora: hint.lora } : {}) };
}

/**
 * `previewImageSteps` for a render, logged with what the count was decided from.
 * Not logged under an accelerator profile that sets the count:
 * `loadAcceleratorProfile` has logged it.
 */
function imageStepsFor(
  model: Pick<WangpModel, "modelType" | "metadata">,
  schema: WangpModelSchema,
  loras: readonly ResolvedLora[],
  overrides: ImageStepSettings,
  preset: KeyframeResolutionPreset,
  absolute: number | undefined,
  context: { sceneId: string; purpose: WangpPurpose },
  profile: ImageModelProfile,
  accelerator?: AppliedProfile,
): ImageStepDecision | undefined {
  const decision = previewImageSteps(model, schema, loras, overrides, preset, absolute, profile, accelerator);
  if (!decision || decision.reason === "accelerator_profile") return decision;

  logEvent("wangp.steps.resolved", {
    ...context,
    modelType: model.modelType,
    steps: decision.steps,
    reason: decision.reason,
    modelDefault: schema.defaultSettings.num_inference_steps,
    recipe: profile.recipe.steps ?? null,
    recipeTrusted: profile.recipe.trusted,
    distilledBy: profile.distilledBy,
    profileSource: profile.source,
  });
  return decision;
}

/** What the settings screen shows for a project's image step count. */
export type ImageStepsChoice = {
  value: number;
  reason: StepResolution["reason"];
  /** The model's own count, when WanGP's recipe is trusted. */
  recipe?: number;
  /** The accelerator LoRA whose filename named the count. */
  lora?: string;
  /** The user's count for this model. */
  override?: { steps: number };
  /** The user's count for this model, kept but unused while an accelerator profile sets the count. */
  setAside?: { steps: number };
};

/** The CFG an image job runs at, where it came from, and what is written. */
export type ImageGuidanceDecision = {
  /**
   * Written to `guidance_scale` by StoryForge; undefined leaves WanGP's own
   * value in place, or the accelerator profile's, which the profile writes.
   */
  sent?: number;
  /** What the job runs at: the value sent, the profile's, else WanGP's own. Undefined when the model has none. */
  effective?: number;
  source: "override" | "storyforge" | "recipe" | "accelerator_profile";
  /** A stored CFG for a model that exposes no guidance, so not sent. */
  ignoredOverride?: number;
  /** The user's CFG for this model, kept but unused while an accelerator profile sets the CFG. */
  setAside?: number;
};

/** StoryForge's own CFG for a model, where it has one (D3; Fibo matches WanGP). */
function storyforgeGuidance(model: Pick<WangpModel, "modelType" | "metadata">): number | undefined {
  const family = familyOfModel(model);
  if (family === "fibo") return 5;
  if (family === "fibo_turbo") return 1;
  return isStandardQwen21Model({ modelType: model.modelType, baseModelType: model.metadata.baseModelType })
    ? QWEN21_STANDARD_GUIDANCE
    : undefined;
}

/**
 * Which Guidance (CFG) an image job runs at: the user's value for this model
 * when the model exposes guidance, else StoryForge's own (standard Qwen 2.1 4,
 * Fibo Dev 5, Fibo Edit Turbo 1), else WanGP's factory value, which is left in
 * place rather than written. Shared by the render and the settings screen.
 *
 * An accelerator profile that sets a CFG owns it (SPEC-016 D3): a turbo LoRA
 * is trained at it, so StoryForge sends nothing over it and the user's value
 * is set aside. A profile that sets none leaves the rules above in force.
 */
export function previewImageGuidance(
  model: Pick<WangpModel, "modelType" | "metadata">,
  schema: WangpModelSchema,
  overrides: { imageGuidanceByModel?: Record<string, number> },
  profile: ImageModelProfile = imageModelProfile(schema, model),
  accelerator?: AppliedProfile,
): ImageGuidanceDecision {
  const stored = overrides.imageGuidanceByModel?.[model.modelType];
  const usable = stored !== undefined && Number.isFinite(stored) && profile.guidance.exposed;
  const fixed = accelerator ? profileGuidance(accelerator) : undefined;
  if (fixed !== undefined) {
    return {
      effective: fixed,
      source: "accelerator_profile",
      ...(usable ? { setAside: stored } : {}),
      ...(stored !== undefined && !usable ? { ignoredOverride: stored } : {}),
    };
  }
  const wanted = usable ? stored : storyforgeGuidance(model);
  // The same test buildSettingsManifest applies before it writes the field.
  const writable = profile.guidance.exposed || "guidance_scale" in schema.defaultSettings;
  const sent = wanted !== undefined && writable ? wanted : undefined;
  const effective = sent ?? profile.recipe.guidance;
  return {
    ...(sent !== undefined ? { sent } : {}),
    ...(effective !== undefined ? { effective } : {}),
    source: usable ? "override" : sent !== undefined ? "storyforge" : "recipe",
    ...(stored !== undefined && !usable ? { ignoredOverride: stored } : {}),
  };
}

/** What the settings screen shows for a project's image CFG. */
export type ImageGuidanceChoice = {
  /** The model has a Guidance (CFG) setting; the screen offers the field only then. */
  exposed: boolean;
  /** The CFG the job runs at, when the model has one. */
  value?: number;
  source: ImageGuidanceDecision["source"];
  /** What it would run at without the user's value: StoryForge's, else WanGP's. */
  auto?: number;
  autoSource: Exclude<ImageGuidanceDecision["source"], "override" | "accelerator_profile">;
  /** WanGP's own value for the model. */
  recipe?: number;
  min?: number;
  max?: number;
  step?: number;
  allowed?: number[];
  /** The user's stored value for this model, if any. */
  override?: number;
  /** The user's value for this model, kept but unused while an accelerator profile sets the CFG. */
  setAside?: number;
};

/** The accelerator profile a project applies to this image model, as the settings screen shows it. */
export type ImageProfileChoice = {
  id: string;
  name: string;
  /** The step count the profile writes, when it sets one. */
  steps?: number;
  /** The CFG the profile writes, when it sets one. */
  guidance?: number;
};

/**
 * What the Native keyframe preset renders for this model at the project's
 * aspect ratio (SPEC-014 M5), or null when no native size is known and Native
 * renders at High (Q3). `measured` is a text-only render on the named GPU.
 */
export type ImageNativeChoice = {
  size: string;
  measured?: { seconds: number; gpu: string };
} | null;

function nativeChoice(
  schema: WangpModelSchema,
  model: Pick<WangpModel, "modelType" | "metadata">,
  aspectRatio: AspectRatio,
  profile: ImageModelProfile,
): ImageNativeChoice {
  const native = profile.native;
  if (aspectRatio === "custom" || !native?.sizes[aspectRatio]) return null;
  const size = shownImageSize(schema, model, aspectRatio, "native", profile);
  return { size, ...(native.measured ? { measured: { ...native.measured } } : {}) };
}

/** Through the same resolver as the render, so the size shown is the size made. */
function shownImageSize(
  schema: WangpModelSchema,
  model: Pick<WangpModel, "modelType" | "metadata">,
  aspectRatio: AspectRatio,
  preset: KeyframeResolutionPreset,
  profile: ImageModelProfile,
): string {
  return resolveResolution({
    aspectRatio,
    preset,
    fallback: config.defaults.resolution,
    allowed: schema.fields.find((field) => field.name === "resolution")?.allowed?.map(String),
    family: familyOfModel(model),
    native: profile.native?.sizes,
  });
}

/** What Draft, Standard and High come out as on the model that renders. */
export type ImageSizesChoice = Record<ResolutionPreset, string>;

/**
 * The image step count, Guidance (CFG) and frame sizes the settings screen
 * shows for a project, each undefined when the model's schema cannot be read.
 * Project-level LoRAs only: a scene's own LoRA stack can change its count.
 * Under the project's accelerator profile for this model, the profile's count
 * and CFG are shown with the user's own values as set aside; a profile WanGP
 * cannot read is left out, and the render refuses it.
 */
export async function projectImageSettings(
  project: Pick<
    import("@/lib/schemas/project").Project,
    | "imageModel" | "imageStepsByModel" | "imageGuidanceByModel" | "imageAcceleratorProfiles" | "loras"
    | "resolutionPreset" | "aspectRatio"
  >,
  model: WangpModel,
): Promise<{
  steps?: ImageStepsChoice;
  guidance?: ImageGuidanceChoice;
  native?: ImageNativeChoice;
  sizes?: ImageSizesChoice;
  profile?: ImageProfileChoice;
}> {
  let schema: WangpModelSchema;
  try {
    schema = await getWangpClient().getModelSchema(model.modelType);
  } catch {
    return {};
  }
  const profile = imageModelProfile(schema, model);
  const accelerator = await readAcceleratorProfile(model.modelType, project.imageAcceleratorProfiles);
  // The stack the render resolves from: a profile's own LoRAs replace accelerators.
  const projectLoras = project.loras?.image ?? [];
  const loras = accelerator ? splitForProfile(projectLoras, accelerator).kept : projectLoras;
  const decision = previewImageSteps(
    model, schema, loras, project, project.resolutionPreset, undefined, profile, accelerator,
  );
  const guidance = previewImageGuidance(model, schema, project, profile, accelerator);
  const automatic = previewImageGuidance(model, schema, {}, profile);
  const { recipe } = profile;
  const bounds = profile.guidance;
  const stored = project.imageGuidanceByModel?.[model.modelType];
  return {
    ...(decision
      ? {
          steps: {
            value: decision.steps,
            reason: decision.reason,
            ...(recipe.trusted && recipe.steps !== undefined ? { recipe: recipe.steps } : {}),
            ...(decision.lora ? { lora: decision.lora } : {}),
            ...(decision.override ? { override: { steps: decision.override.steps } } : {}),
            ...(decision.setAside !== undefined ? { setAside: { steps: decision.setAside } } : {}),
          },
        }
      : {}),
    guidance: {
      exposed: bounds.exposed,
      ...(guidance.effective !== undefined ? { value: guidance.effective } : {}),
      source: guidance.source,
      ...(automatic.effective !== undefined ? { auto: automatic.effective } : {}),
      autoSource: automatic.source === "storyforge" ? "storyforge" : "recipe",
      ...(recipe.guidance !== undefined ? { recipe: recipe.guidance } : {}),
      ...(bounds.min !== undefined ? { min: bounds.min } : {}),
      ...(bounds.max !== undefined ? { max: bounds.max } : {}),
      ...(bounds.step !== undefined ? { step: bounds.step } : {}),
      ...(bounds.allowed?.length ? { allowed: bounds.allowed } : {}),
      ...(stored !== undefined ? { override: stored } : {}),
      ...(guidance.setAside !== undefined ? { setAside: guidance.setAside } : {}),
    },
    native: nativeChoice(schema, model, project.aspectRatio, profile),
    ...(project.aspectRatio === "custom"
      ? {}
      : {
          sizes: {
            draft: shownImageSize(schema, model, project.aspectRatio, "draft", profile),
            standard: shownImageSize(schema, model, project.aspectRatio, "standard", profile),
            high: shownImageSize(schema, model, project.aspectRatio, "high", profile),
          },
        }),
    ...(accelerator
      ? {
          profile: {
            id: accelerator.id,
            name: accelerator.name,
            ...(accelerator.steps !== undefined ? { steps: accelerator.steps } : {}),
            ...(profileGuidance(accelerator) !== undefined ? { guidance: profileGuidance(accelerator) } : {}),
          },
        }
      : {}),
  };
}

/** The accelerator profiles WanGP offers for a model; none on servers that publish none. */
export async function listAcceleratorProfiles(modelType: string): Promise<AcceleratorProfileSummary[]> {
  return (await getWangpClient().listAcceleratorProfiles?.(modelType)) ?? [];
}

/** A project's profile for this image model as WanGP publishes it, or undefined when unset or unreadable. */
async function readAcceleratorProfile(
  modelType: string,
  chosen: Record<string, string> | undefined,
): Promise<AppliedProfile | undefined> {
  const id = chosen?.[modelType];
  if (!id) return undefined;
  try {
    const content = await getWangpClient().getAcceleratorProfile?.(modelType, id);
    return content ? parseAcceleratorProfile(id, content) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Read the project's accelerator profile from WanGP for the model that will
 * actually render.
 *
 * Refused rather than skipped when the model does not offer it: without its
 * LoRAs the job would run unaccelerated at an unaccelerated step count —
 * several times slower, which looks like a stall rather than a setting.
 */
async function loadAcceleratorProfile(
  model: WangpModel,
  profileId: string,
  context: { sceneId: string; purpose: WangpPurpose },
): Promise<AppliedProfile> {
  const content = await getWangpClient().getAcceleratorProfile?.(model.modelType, profileId);
  if (!content) {
    const where = context.purpose === "start_frame" || context.purpose === "end_frame"
      ? "Image speed-ups"
      : "Video speed-ups";
    throw new ValidationError(
      `The accelerator profile "${profileName(profileId)}" is not offered for ${model.name}. ` +
        `Choose another profile, or None, under ${where} in the project settings.`,
    );
  }
  const profile = parseAcceleratorProfile(profileId, content);
  logEvent("wangp.accelerator_profile.applied", {
    ...context,
    modelType: model.modelType,
    profile: profile.name,
    loras: profile.loras.length,
  });
  // A profile without a count leaves it to the usual resolution, which logs its own.
  if (profile.steps !== undefined) {
    logEvent("wangp.steps.resolved", {
      ...context,
      modelType: model.modelType,
      steps: profile.steps,
      reason: "accelerator_profile",
      profile: profile.name,
    });
  }
  return profile;
}

/**
 * The reference-compression custom setting for a model that offers it.
 *
 * Always written when offered — "off" included — so a value left selected in
 * WanGP's own UI cannot change a project's renders. A model that does not
 * offer it (an older WanGP, or an H3 variant it does not run on) is sent
 * nothing, which is exactly how every render behaved before.
 */
function referenceCompressionFor(
  schema: WangpModelSchema,
  level: ReferenceCompression | undefined,
  context: { sceneId: string; purpose: WangpPurpose; modelType: string },
): Record<string, string> | undefined {
  if (!offersReferenceCompression(schema)) {
    if (level && level !== "off") logEvent("wangp.reference_compression.unavailable", { ...context, level });
    return undefined;
  }
  return { [REFERENCE_COMPRESSION_SETTING]: level ?? "off" };
}

/**
 * WanGP refuses reference compression combined with step skipping. Step
 * skipping is saved WanGP UI state rather than a StoryForge setting, and the
 * project asked for compression explicitly, so the cache gives way.
 */
function clearStepSkippingForCompression(
  settings: Record<string, unknown>,
  context: { sceneId: string; purpose: WangpPurpose; modelType: string },
): void {
  const custom = settings.custom_settings as Record<string, unknown> | undefined;
  const level = custom?.[REFERENCE_COMPRESSION_SETTING];
  if (level === undefined || level === "off") return;
  const cleared = Boolean(settings.skip_steps_cache_type);
  if (cleared) settings.skip_steps_cache_type = "";
  logEvent("wangp.reference_compression.applied", { ...context, level, stepSkippingCleared: cleared });
}

export async function submitJob(settings: Record<string, unknown>): Promise<WangpJob> {
  const job = await getWangpClient().generate(settings);
  logEvent("wangp.job.submitted", { jobId: job.id });
  return job;
}

export async function getJob(jobId: string): Promise<WangpJob> {
  const job = await getWangpClient().getJob(jobId);
  logEvent("wangp.job.polled", { jobId, status: job.status });
  return job;
}

export async function cancelJob(jobId: string): Promise<WangpJob> {
  return getWangpClient().cancelJob(jobId);
}

const TERMINAL: WangpJob["status"][] = ["completed", "failed", "cancelled"];

const delay = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/**
 * WanGP holds a single generation session: submitting while another job is
 * running fails with "session already has a generation in progress". Every
 * submission is therefore serialized through this chain, so a user generating
 * several scenes at once queues instead of colliding.
 *
 * This only protects a single app process. A second StoryForge instance, or the
 * WanGP web UI, can still take the session.
 */
const globalQueue = globalThis as unknown as { __storyforgeWangpQueue?: Promise<unknown> };

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const previous = globalQueue.__storyforgeWangpQueue ?? Promise.resolve();
  // Swallow the predecessor's failure so one bad job cannot poison the queue.
  const run = previous.catch(() => undefined).then(task);
  globalQueue.__storyforgeWangpQueue = run.catch(() => undefined);
  return run;
}

/** True when WanGP refused because another generation already holds the session. */
export function isSessionBusyError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /generation in progress/i.test(message);
}

/**
 * Submit a job and poll until it reaches a terminal state (spec Section 8.2).
 *
 * The mock client completes in two polls, so demo mode stays instant. Live
 * generation takes minutes, so the live path uses the configured interval and
 * attempt budget instead of a tight loop.
 */
export type RunOptions = {
  maxPolls?: number;
  /**
   * Called the instant the backend returns a job id, before any polling.
   *
   * SPEC-008 FR-2: this is the only moment at which an accepted job becomes
   * recoverable. Anything awaited here delays the first poll, so the durable
   * queue uses it to persist the id and nothing else.
   */
  onSubmitted?: (jobId: string) => Promise<void> | void;
  /** Called with the job once accepted and after every poll, for a live display. */
  onProgress?: (job: WangpJob) => void;
};

export async function runToCompletion(
  settings: Record<string, unknown>,
  maxPollsOrOptions?: number | RunOptions,
): Promise<WangpJob> {
  const options: RunOptions =
    typeof maxPollsOrOptions === "number" ? { maxPolls: maxPollsOrOptions } : (maxPollsOrOptions ?? {});
  const client = getWangpClient();
  const live = client.mode === "live";
  const attempts = options.maxPolls ?? (live ? config.wangp.maxPollAttempts : 10);
  const intervalMs = live ? config.wangp.pollIntervalMs : 0;

  return enqueue(async () => {
    if (live) await unloadPlanningModelForGeneration();
    let job: WangpJob;
    try {
      job = await client.generate(settings);
    } catch (err) {
      if (isSessionBusyError(err)) {
        throw new Error(
          "WanGP is already generating. It runs one job at a time — wait for the " +
            "current job, or cancel it (its web UI or wangp_cancel_job) and retry.",
        );
      }
      throw err;
    }
    logEvent("wangp.job.submitted", { jobId: job.id, mode: client.mode });
    // Persisted before the first poll: a crash after this point is resumable,
    // a crash before it is not, and that distinction is the whole of FR-11.
    await options.onSubmitted?.(job.id);
    options.onProgress?.(job);

    for (let i = 0; i < attempts && !TERMINAL.includes(job.status); i += 1) {
      await delay(intervalMs);
      job = await client.getJob(job.id);
      options.onProgress?.(job);
    }

    logEvent("wangp.job.polled", { jobId: job.id, status: job.status });
    if (!TERMINAL.includes(job.status)) {
      // Leaving it running would block every later job, so release the session.
      await client.cancelJob(job.id).catch(() => undefined);
      throw new Error(`WanGP job ${job.id} did not finish within ${attempts} polls; cancelled.`);
    }
    if (job.status !== "completed") {
      throw new Error(job.errors[0] ?? `WanGP job ${job.id} ${job.status}.`);
    }
    return job;
  });
}

/**
 * Ask the backend what became of a job we submitted before a restart (FR-4).
 *
 * Never resubmits. A job the backend has forgotten returns `unknown`, which the
 * caller must escalate to a person rather than guessing.
 */
export async function resumeJob(
  jobId: string,
): Promise<{ status: WangpJob["status"] | "unknown"; job?: WangpJob }> {
  try {
    const job = await getWangpClient().getJob(jobId);
    return { status: job.status, job };
  } catch {
    return { status: "unknown" };
  }
}

/** Build an image keyframe manifest (start or end frame). */
export async function buildImageManifest(args: {
  sceneId: string;
  purpose: Extract<WangpPurpose, "start_frame" | "end_frame">;
  prompt: string;
  negativePrompt?: string;
  modelStrategy: import("@/lib/schemas/project").Project["modelStrategy"];
  /** Per-project pin. Outranks the env pin; falls through to the router. */
  modelType?: string;
  /**
   * Absolute paths to character reference images. When present the model must
   * accept `image_refs`, so an incompatible pin is overridden rather than
   * honoured — see below.
   */
  imageRefs?: string[];
  /** Frame to edit: mapped to image_guide when supported, otherwise the first reference. */
  sourceImage?: string;
  /** Legacy ordered input: the first reference is the source frame, not a person. */
  imageRefsLeadWithScene?: boolean;
  /** Every character photo in this keyframe's reference list belongs to this one person. */
  referenceSubject?: string;
  /** The project's style and shape, for models whose makers want the kind of picture named first. */
  look?: PictureLook;
  validation?: { frame: "start" | "end"; context: ImageGateContext };
  /** LoRAs selected for this scene's keyframe generation. */
  loras?: LoraSelection[];
  /** Pinned seed, so a preview and the real render sample identically. */
  seed?: number;
  /**
   * An absolute step count, for callers that have already decided (scripts).
   * Outranks `stepOverrides`; undefined lets `previewImageSteps` decide.
   */
  steps?: number;
  /**
   * The project's step settings, resolved against the model that renders —
   * after any substitution — so a count set for one model never reaches another.
   */
  stepOverrides?: ImageStepSettings;
  /** The project's per-model Guidance (CFG), resolved the same way. */
  guidanceOverrides?: { imageGuidanceByModel?: Record<string, number> };
  /**
   * The project's accelerator profile per image model (SPEC-016), looked up
   * for the model that renders, after any substitution.
   */
  acceleratorProfiles?: { imageAcceleratorProfiles?: Record<string, string> };
  /** Project aspect ratio and quality preset. */
  frame?: FrameOptions;
}): Promise<WangpGenerationSettings> {
  const client = getWangpClient();
  const imageModels = await client.listModels("image");
  if (args.sourceImage !== undefined && args.imageRefsLeadWithScene) {
    throw new ValidationError("Supply the edit source separately or as the first reference, not both.");
  }
  const sourceImage = args.sourceImage ??
    (args.imageRefsLeadWithScene ? args.imageRefs?.[0] : undefined);
  if (sourceImage !== undefined && !sourceImage.trim()) {
    throw new ValidationError("An edit source image must have a non-empty path.");
  }
  if (args.imageRefsLeadWithScene && !sourceImage) {
    throw new ValidationError("An ordered edit request must include its source image.");
  }
  const characterRefs = args.imageRefsLeadWithScene ? args.imageRefs!.slice(1) : args.imageRefs ?? [];
  const candidates = [...(sourceImage ? [sourceImage] : []), ...characterRefs];
  const needsRefs = candidates.length > 0;

  const model = pickImageModel(imageModels, {
    modelType: args.modelType,
    modelStrategy: args.modelStrategy,
    needsRefs,
    purpose: args.purpose,
  });

  if (needsRefs && !supportsReferenceImages(model)) {
    throw new ValidationError(
      `No installed image model accepts reference images, so the pinned characters ` +
        `cannot be applied. Install a reference-capable model (for example ` +
        `Flux 2 Klein or Qwen Image Edit), or turn off the character library for this project.`,
    );
  }

  const schema = await client.getModelSchema(model.modelType);
  const profile = imageModelProfile(schema, model);
  const context = { sceneId: args.sceneId, purpose: args.purpose };
  const profileId = args.acceleratorProfiles?.imageAcceleratorProfiles?.[model.modelType];
  const accelerator = profileId ? await loadAcceleratorProfile(model, profileId, context) : undefined;
  // A profile carries its own sampler and cache settings, which StoryForge's
  // standard Qwen 2.1 preset would otherwise overwrite.
  const qwen21: ReturnType<typeof qwen21ImageOverrides> = accelerator ? {} : qwen21ImageOverrides({
    modelType: model.modelType, baseModelType: model.metadata.baseModelType,
  }, schema);
  const selectedLoras = await lorasFor(model, args.loras, args.sceneId, "image");
  const { kept: loras, replaced } = accelerator
    ? splitForProfile(selectedLoras, accelerator)
    : { kept: selectedLoras, replaced: [] };
  if (accelerator && replaced.length) {
    logEvent("wangp.accelerator_profile.loras_replaced", {
      ...context,
      modelType: model.modelType,
      profile: accelerator.name,
      replacedLoras: replaced.map((lora) => lora.name),
    });
  }
  const family = familyOfModel(model);
  const fibo = isFiboFamily(family);
  if (family === "fibo_turbo" && !needsRefs) {
    throw new ValidationError(
      "Fibo 2.0 Edit Turbo requires a source/reference image. Use Fibo 2.0 Dev for text-only keyframes, or provide a scene/character reference.",
    );
  }

  // Trimmed against the resolved model, not the pin, because the model may have
  // been substituted above. Reserve the source frame before character photos.
  const capacity = referenceImageCapacity(model, schema);
  if (needsRefs && capacity === 0) {
    throw new ValidationError(`Model ${model.modelType} declares a reference-image capacity of zero.`);
  }
  const selected = candidates.slice(0, capacity);
  const hasControlInput = !fibo && schema.fields.some((field) => field.name === "image_guide");
  const imageGuide = sourceImage && hasControlInput ? selected[0] : undefined;
  const imageRefs = imageGuide ? selected.slice(1) : selected;
  const sceneReference = Boolean(sourceImage && !imageGuide);
  if (selected.length < candidates.length) {
    logEvent("wangp.reference_images.trimmed", {
      purpose: args.purpose,
      modelType: model.modelType,
      supplied: candidates.length,
      sent: selected.length,
      capacity,
    });
  }
  if (needsRefs) {
    logEvent("wangp.reference_images.selected", {
      sceneId: args.sceneId,
      purpose: args.purpose,
      modelType: model.modelType,
      capacity,
      supplied: candidates.length,
      sent: selected.length,
      carriedFrame: Boolean(sourceImage),
      sourceRole: imageGuide ? "control_image" : sceneReference ? "main_reference" : "none",
      characterPhotos: imageRefs.length - (sceneReference ? 1 : 0),
    });
  }

  const photoCount = imageRefs.length - (sceneReference ? 1 : 0);
  // Render-time only (SPEC-015): built from what is actually sent, after
  // trimming and substitution, so it is never stored and seams never see it.
  const promptText = fiboPromptText(args.prompt);
  // The library name, only where the prompt itself uses it: a name the prompt
  // never mentions points the model at nobody in the scene.
  const subject = legendSubject(args.referenceSubject, promptText);
  const legendStyle = config.flags.imageReferenceLegend ? legendStyleFor(profile.promptFamily) : undefined;
  const legend = legendStyle && legendAllowed(legendStyle, config.media.imageReferenceLegendStyles)
    ? referenceLegend(legendStyle, {
        sceneFrame: Boolean(imageGuide) || sceneReference,
        photos: photoCount,
        subject,
      })
    : "";
  // The legend names every picture, so the several-photos directive would repeat it.
  const referenceDirective = !legend && args.referenceSubject && photoCount > 1
    ? typeof subject === "object"
      ? ` The ${photoCount} character reference photographs show the same person, ${subject.name},` +
        ` from different angles. Use them together for ${subject.name}'s identity, not as separate people.`
      : ` The ${photoCount} character reference photographs show the same person from different angles.` +
        " Use them together for that person's identity, not as separate people."
    : "";
  const prompt = fibo
    ? mapFiboDescription(args.prompt, (text) => withTriggerWords(`${text}${referenceDirective}`, loras))
    : withTriggerWords(
      legend ? withReferenceLegend(promptText, legend) : `${promptText}${referenceDirective}`,
      loras,
    );
  // Guidance first: whether an exclusion reaches the render depends on the CFG
  // the job actually runs at. Only a v2 definition can answer that; v1 keeps
  // the family rules (SPEC-014 §8.3).
  const guidance = previewImageGuidance(model, schema, args.guidanceOverrides ?? {}, profile, accelerator);
  const reach = profile.source === "definition"
    ? negativeReach(profile, { guidance: guidance.effective })
    : undefined;
  const { path: negativePath, terms: negativeTerms, ...routed } = routeNegative(
    model, prompt, args.negativePrompt,
    { sceneId: args.sceneId, purpose: args.purpose },
    declaresNegativePrompt(schema),
    reach,
  );
  const unopened = routed.prompt;
  let openedPrompt = unopened;
  let letteringRule = false;
  if (args.look) {
    const edits = Boolean(sourceImage);
    if (!edits) openedPrompt = withPictureOpening(unopened, profile.promptFamily, args.look);
    // After the exclusions are routed: a "text" term there would otherwise
    // rewrite the sentence saying there is none.
    routed.prompt = withLetteringRule(openedPrompt, profile.promptFamily, promptText, edits);
    letteringRule = routed.prompt !== openedPrompt;
  }
  if (profile.promptFamily === "flux3") {
    const guarded = withoutHashLines(routed.prompt);
    if (guarded.lines) {
      routed.prompt = guarded.text;
      logEvent("wangp.prompt.hash_lines_stripped", {
        sceneId: args.sceneId,
        purpose: args.purpose,
        modelType: model.modelType,
        lines: guarded.lines,
      });
    }
  }
  const steps = imageStepsFor(
    model,
    schema,
    loras,
    args.stepOverrides ?? {},
    args.frame?.resolutionPreset ?? "standard",
    args.steps,
    context,
    profile,
    accelerator,
  );
  const manifest = buildSettingsManifest(schema, {
    sceneId: args.sceneId,
    purpose: args.purpose,
    ...routed,
    prompt: fibo
      ? fiboRenderPrompt(routed.prompt, imageRefs.length, sceneReference)
      : routed.prompt,
    imageGuide,
    imageRefs,
    imageRefsLeadWithScene: sceneReference,
    loras,
    loraCapable: model.metadata.supportsLora,
    resolution: resolutionFor(schema, args.frame, {
      sceneId: args.sceneId,
      purpose: args.purpose,
      modelType: model.modelType,
    }, family, profile.native),
    seed: args.seed,
    guidanceScale: guidance.sent,
    sampleSolver: qwen21.sampleSolver,
    customSettings: qwen21.customSettings,
    // An accelerator profile writes its own count.
    steps: steps?.reason === "accelerator_profile" ? undefined : steps?.steps,
    ...(accelerator ? { acceleratorProfile: accelerator } : {}),
  });
  if (fibo) {
    manifest.reproducibility = {
      storyforgeVersion: APP_VERSION,
      modelName: model.name,
      baseModelType: model.metadata.baseModelType,
    };
    // Keep selected near-1MP dimensions; KI would instead copy a source photo's size.
    manifest.settings.video_prompt_type = imageRefs?.length ? "I" : "";
    manifest.settings.image_refs = imageRefs ?? [];
    manifest.settings.prompt_enhancer = "";
    manifest.settings.multi_prompts_gen_type = "FG";
    if ("spatial_upsampling" in manifest.settings) manifest.settings.spatial_upsampling = "";
    if ("remove_background_images_ref" in manifest.settings) manifest.settings.remove_background_images_ref = 0;
  }
  // Every image job, so the CFG and the fate of its exclusions are never a
  // guess when a frame comes back wrong. No prompt text.
  logEvent("wangp.image_settings.resolved", {
    sceneId: args.sceneId,
    purpose: args.purpose,
    modelType: model.modelType,
    guidance: guidance.effective ?? null,
    guidanceSource: guidance.source,
    guidanceActive: guidanceActive(profile, guidance.effective),
    ...(guidance.ignoredOverride !== undefined ? { guidanceOverrideIgnored: guidance.ignoredOverride } : {}),
    negativePath,
    negativeTerms,
    nag: profile.nag?.default ?? null,
    legend: legend ? legendStyle : "none",
    legendWords: countWords(legend),
    pictureOpened: openedPrompt !== unopened,
    letteringRule,
    ...(qwen21.sampleSolver !== undefined
      ? { sampler: qwen21.sampleSolver, kvCache: qwen21.customSettings?.qwen21_kv_cache }
      : {}),
    ...(accelerator ? { acceleratorProfile: accelerator.name } : {}),
    profileSource: profile.source,
  });
  if (args.validation) {
    const sent = String(manifest.settings.prompt ?? "");
    // The camera angle is read from the first words, so an opening added above
    // would push it out of reach: the scene is checked as it was written.
    const prompt = openedPrompt !== unopened && sent.startsWith(openedPrompt)
      ? `${unopened}${sent.slice(openedPrompt.length)}`
      : sent;
    // The length check follows the model that renders, after any substitution,
    // not the pin the prompts were written for. Krea 2 keeps reading past its
    // window when references go with the prompt, so there it is advice.
    const { warnWords } = wordCeilingFor(profile.textEncoder);
    const readsPast = warnWords !== undefined && selected.length > 0 && !profile.textEncoder.truncatesWithImages;
    const lengthContext = {
      ...args.validation.context,
      // The pin's window, carried in from the stored context, gives way to the rendering model's.
      encoderWords: warnWords,
      encoderTokens: undefined,
      tokenizer: undefined,
      ...(warnWords !== undefined ? encoderTokenFields(profile.textEncoder) : {}),
      ...(readsPast ? { encoderReadsPastWithReferences: true } : {}),
    };
    manifest.promptWarnings = imagePromptWarnings(
      prompt, args.validation.frame,
      lengthContext,
      /^Edit the supplied reference frame\b/i.test(prompt.trim()) ? "edit" : "frame",
    );
    if (manifest.promptWarnings.length) logEvent("prompt.validation", {
      sceneId: args.sceneId, kind: "image", warningCount: manifest.promptWarnings.length,
      ...(warnWords !== undefined ? { counted: imagePromptLength(prompt, lengthContext)?.counted ?? "words" } : {}),
    });
  }
  manifest.details = describeImageJob({
    job: "keyframe",
    model,
    settings: manifest.settings,
    encoder: profile.textEncoder,
    stepsSource: steps?.reason,
    guidanceSource: guidance.source,
    guidanceActive: guidanceActive(profile, guidance.effective),
    negative: negativePath,
    profile: accelerator?.name,
    photos: photoCount,
    sourceFrame: Boolean(imageGuide) || sceneReference,
  });
  return manifest;
}

/**
 * Build a manifest for a dedicated audio model (ACE-Step, Stable Audio 3).
 * Reached through the same `wangp_generate` tool as image and video work.
 */
export async function buildAudioManifest(args: {
  sceneId: string;
  prompt: string;
  negativePrompt?: string;
  durationSeconds: number;
  modelStrategy: import("@/lib/schemas/project").Project["modelStrategy"];
}): Promise<WangpGenerationSettings> {
  const client = getWangpClient();
  const audioModels = await client.listModels("audio");
  const model = resolveModel(
    audioModels,
    config.wangp.audioModel,
    () => selectAudioModel(audioModels, { modelStrategy: args.modelStrategy }),
    "audio",
  );
  const schema = await client.getModelSchema(model.modelType);
  return buildSettingsManifest(schema, {
    sceneId: args.sceneId,
    purpose: "audio",
    prompt: args.prompt,
    negativePrompt: args.negativePrompt,
    durationSeconds: args.durationSeconds,
  });
}
