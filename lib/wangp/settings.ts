import { randomUUID } from "node:crypto";
import { config } from "@/lib/config";
import { ValidationError } from "@/lib/errors";
import { SEGMENT_SECONDS } from "@/lib/types";
import type { LoraSelection } from "@/lib/schemas/lora";
import type { WangpModelSchema, WangpGenerationSettings, WangpPurpose } from "@/lib/schemas/wangp";
import type { AppliedProfile } from "@/lib/wangp/accelerator-profile";

/**
 * Frame count for a clip of `seconds` at `fps`, aligned to WanGP's 8-frame
 * boundary plus one (spec Section 11.1). Matches the alignment WanGP requires
 * for `video_length`; at the default 20s and 16/24/30 fps this equals fps*20+1.
 */
export function frameCountForFps(fps: number, seconds = SEGMENT_SECONDS): number {
  return Math.ceil((fps * seconds) / 8) * 8 + 1;
}

export type ManifestOverrides = {
  sceneId: string;
  purpose: WangpPurpose;
  prompt: string;
  negativePrompt?: string;
  imageStart?: string;
  imageEnd?: string;
  /** Whole-frame edit source (WanGP Control Image), separate from person references. */
  imageGuide?: string;
  /**
   * Reference images for identity conditioning (WanGP `image_refs`).
   *
   * Absolute paths readable by the WanGP process. Verified against a live
   * server: WanGP opens each path and fails the job with `[Errno 2]` if it is
   * missing, so a bad path surfaces immediately rather than silently rendering
   * the wrong subject.
   */
  imageRefs?: string[];
  /**
   * Whether the first entry of `imageRefs` is a scene frame rather than a
   * person. WanGP's reference group distinguishes the two: "I" means the
   * references are people/objects, "KI" means the first is the main subject or
   * landscape and may be followed by people/objects.
   */
  imageRefsLeadWithScene?: boolean;
  /**
   * Leave `video_prompt_type` at whatever the model ships with.
   *
   * Rarely right. A model can publish an empty default simply because nothing
   * has been saved against it in the WanGP UI, and an empty value means the
   * reference images are ignored rather than that they are read plainly.
   */
  keepModelReferenceGroup?: boolean;
  /**
   * Clip this generation continues from (WanGP `video_source`). Absolute path
   * readable by the WanGP process; it is ffprobed on submission, so a missing
   * file fails the job immediately rather than silently rendering a fresh shot.
   */
  videoSource?: string;
  /**
   * Voice references for MiniMax H3 Ref2VA, in `<Audio N>` order: the first
   * becomes `audio_guide`, then `audio_guide2`, `audio_guide3`. Absolute paths
   * readable by the WanGP process.
   *
   * Undefined leaves the audio inputs alone (every non-Ref2VA job). An empty
   * list still writes `audio_prompt_type: ""`, so WanGP's saved UI state cannot
   * turn a reference-mode clip into one that keeps a soundtrack nobody supplied.
   */
  audioRefs?: string[];
  /**
   * LoRAs to activate for this generation, already reconciled against the
   * resolved model's catalog. Order is significant: `loras_multipliers` is
   * matched to `activated_loras` by index.
   */
  loras?: LoraSelection[];
  /**
   * The model's own `capabilities.lora` flag.
   *
   * Authoritative where it is published, because a schema's field list says
   * which controls the WanGP UI exposes for a model rather than what its
   * pipeline accepts — and the two disagree often enough to matter.
   */
  loraCapable?: boolean;
  fps?: number;
  resolution?: string;
  /** Pinned image seed. Left unset, WanGP picks a fresh one per job. */
  seed?: number;
  /** Denoising steps. Left unset, the model's own default stands. */
  steps?: number;
  guidanceScale?: number;
  sampleSolver?: string;
  customSettings?: Record<string, string>;
  /** Audio models: clip length in seconds. Video: segment length for frame maths. */
  durationSeconds?: number;
  /** The model can render past one window, so a published window size is not a clip ceiling. */
  slidingWindows?: boolean;
  /** Explicit WanGP sliding-window size, replacing mutable per-model UI state. */
  slidingWindowSize?: number;
  /**
   * A hard ceiling on `video_length`, for variants with no sliding-window
    * support. H3 may publish its single-window size as a field bound, but that
    * is ignored when `slidingWindows` is enabled because Wan2GP can continue
    * beyond it.
   */
  maxFrames?: number;
  /**
   * WanGP's step-skipping cache, and the strength it runs at.
   *
   * Both halves or neither. `skip_steps_multiplier` arrives from WanGP's saved
   * state and is meaningless on its own, so a cache switched on beside an
   * inherited multiplier is a lottery: 1.75 gave a clean clip in 20 minutes and
   * the 0.08 sitting in the saved state skipped so much of the denoising that
   * the model abandoned the prompt and produced generic animation in 8.
   */
  stepSkipping?: { cacheType: string; multiplier: number; startStepPerc?: number };
  /**
   * Post-generation upscaler (WanGP `spatial_upsampling`). Not a declared
   * field on any model, so it is written straight onto the settings when the
   * model carries one — the same treatment `batch_size` needs.
   */
  spatialUpsampling?: string;
  /**
   * A WanGP accelerator profile, applied whole: its sampler settings replace
   * the model's saved ones, its step count is written as published, and its
   * LoRAs go ahead of `loras` with their multipliers exactly as written —
   * per-step schedules included. The caller has already removed any project
   * LoRA the profile replaces.
   */
  acceleratorProfile?: AppliedProfile;
};

/**
 * Pick a frame rate: honour a discrete choice list, else clamp to any published
 * range, else use the requested value. Falls back to 24 (LTX-2's native rate)
 * when the model publishes nothing.
 */
function resolveFps(
  field: { allowed?: unknown[]; min?: number; max?: number } | undefined,
  requested: number | undefined,
): number {
  let fps = requested ?? 24;
  const allowed = field?.allowed as number[] | undefined;
  if (allowed?.length) {
    if (!allowed.includes(fps)) fps = allowed[0]!;
    return fps;
  }
  if (field?.min !== undefined) fps = Math.max(field.min, fps);
  if (field?.max !== undefined) fps = Math.min(field.max, fps);
  return fps;
}

/**
 * Write the LoRA stack, unconditionally.
 *
 * `defaultSettings` is a copy of WanGP's saved per-model settings, and those
 * carry whatever LoRAs were last selected in the WanGP UI. Leaving the field
 * untouched lets a project silently inherit them, so the same storyboard can
 * render differently depending on what someone last clicked in another
 * application. Writing it every time — including as an empty list — makes a
 * project fully determine its own render.
 *
 * The two fields always move together: a multiplier string left over from the
 * defaults would mis-weight a freshly chosen stack.
 */
function applyLoras(
  settings: Record<string, unknown>,
  schema: WangpModelSchema,
  fieldNames: Set<string>,
  loras: LoraSelection[],
  loraCapable?: boolean,
  profileLoras: AppliedProfile["loras"] = [],
): void {
  const declared =
    fieldNames.has("activated_loras") || "activated_loras" in schema.defaultSettings;
  // A schema's fields are the controls WanGP's UI draws for a model, not the
  // inputs its pipeline takes. Krea 2 and LTX 2.5 declare no LoRA fields and
  // load LoRAs perfectly well; WanGP says so itself in `capabilities.lora`,
  // which every model observed publishes. Reading that instead of the field
  // list also retires the hardcoded Ref2VA exception this replaced.
  const supported = declared || loraCapable === true;

  if (!supported) {
    // Silently dropping a selection would render something plausible with no
    // LoRA applied and nothing to debug, so refuse instead.
    if (loras.length || profileLoras.length) {
      const names = [...profileLoras, ...loras].map((l) => l.name);
      throw new Error(
        `Model ${schema.modelType} accepts no LoRAs, but ${names.length} ` +
          `${names.length === 1 ? "is" : "are"} selected: ${names.join(", ")}. ` +
          "Clear the LoRAs on the project settings screen, or on this scene if it overrides them, " +
          "and render again.",
      );
    }
    return;
  }

  settings.activated_loras = [...profileLoras.map((lora) => lora.name), ...loras.map((lora) => lora.name)];

  if (
    !declared ||
    fieldNames.has("loras_multipliers") ||
    "loras_multipliers" in schema.defaultSettings
  ) {
    // A plain number per project LoRA. WanGP also accepts phase (`;`) and step
    // (`|`) syntax, which the UI does not model — see docs/LORA Use.md section
    // 4.6 — but a profile's own tokens are passed through exactly as written.
    settings.loras_multipliers = [
      ...profileLoras.map((lora) => lora.multiplier),
      ...loras.map((lora) => String(lora.strength)),
    ].join(" ");
  }
}

/**
 * What a line break in the prompt means to this model, when it needs correcting.
 *
 * `multi_prompts_gen_type` decides whether a carriage return separates two
 * generations or is simply text. WanGP's saved state arrives as "PG", under
 * which a four-paragraph prompt becomes four generation requests against the
 * one task submitted — the server rejects the mismatch, and where it does not,
 * the clip bears no relation to any of the sections. A hand-made run of the
 * same model that worked has "FG".
 *
 * Exported because face swap builds its request without `buildSettingsManifest`
 * and inherits the model's "PG" the same way. Its prompt is a five-row textarea,
 * so a line break in it is a keystroke away.
 *
 * Written directly rather than through `setIf`: this is saved UI state rather
 * than a declared field, exactly like `batch_size`.
 */
export function singlePromptGenType(
  schema: WangpModelSchema,
  prompt: unknown,
): "FG" | undefined {
  if (typeof prompt !== "string" || !prompt.includes("\n")) return undefined;
  return "multi_prompts_gen_type" in (schema.defaultSettings ?? {}) ? "FG" : undefined;
}

/** WanGP's guide keys and activating letters, in `<Audio N>` order. */
const AUDIO_GUIDES = [
  ["audio_guide", "A"],
  ["audio_guide2", "B"],
  ["audio_guide3", "D"],
] as const;

/**
 * Write the voice references and the letters that activate them.
 *
 * `audio_prompt_type` is always written when references are in play, including
 * as "" when there are none: like `video_prompt_type`, it is saved UI state,
 * and a saved "AS" would make the recording a kept soundtrack instead of a
 * voice to reuse — a different mode entirely.
 */
function applyAudioReferences(
  settings: Record<string, unknown>,
  schema: WangpModelSchema,
  fieldNames: Set<string>,
  audioRefs: string[] | undefined,
): void {
  if (audioRefs === undefined) return;
  if (audioRefs.length > AUDIO_GUIDES.length) {
    throw new ValidationError(
      `At most ${AUDIO_GUIDES.length} voice references can be sent; got ${audioRefs.length}.`,
    );
  }
  const used = AUDIO_GUIDES.slice(0, audioRefs.length);
  const missing = used.map(([key]) => key).filter((key) => !fieldNames.has(key));
  if (missing.length) {
    throw new Error(
      `Model ${schema.modelType} does not accept ${missing.join(", ")}, so the voice references ` +
        "would be silently ignored.",
    );
  }
  for (const [key] of AUDIO_GUIDES) delete settings[key];
  used.forEach(([key], index) => {
    settings[key] = audioRefs[index];
  });
  if (audioRefs.length || fieldNames.has("audio_prompt_type") || "audio_prompt_type" in settings) {
    settings.audio_prompt_type = used.map(([, letter]) => letter).join("");
  }
}

/**
 * Why a Guidance (CFG) value is outside what the model publishes, or undefined
 * when it is within it (or nothing is published). A value WanGP would clamp or
 * refuse is better refused here, by name, than discovered in a render.
 */
export function guidanceRangeError(schema: WangpModelSchema, value: number): string | undefined {
  const field = schema.fields.find((candidate) => candidate.name === "guidance_scale");
  if (!field) return undefined;
  const allowed = field.allowed?.filter((option): option is number => typeof option === "number");
  if (allowed?.length && !allowed.includes(value)) {
    return `Model ${schema.modelType} accepts Guidance (CFG) of ${allowed.join(", ")}; got ${value}.`;
  }
  const { min, max } = field;
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) {
    const range = min !== undefined && max !== undefined
      ? `from ${min} to ${max}`
      : min !== undefined ? `of at least ${min}` : `of at most ${max}`;
    return `Model ${schema.modelType} accepts Guidance (CFG) ${range}; got ${value}.`;
  }
  return undefined;
}

/**
 * Build a settings manifest from a model's default settings, changing only
 * schema-supported fields (spec Sections 11.2 / 11.3). FPS and video length are
 * validated against the model's allowed values when present.
 */export function buildSettingsManifest(
  schema: WangpModelSchema,
  overrides: ManifestOverrides,
): WangpGenerationSettings {
  const settings: Record<string, unknown> = { ...schema.defaultSettings };
  const fieldNames = new Set(schema.fields.map((f) => f.name));

   // The profile replaces saved sampler state before anything else is written,
   // so the explicit per-job values below still have the last word.
   const profile = overrides.acceleratorProfile;
   if (profile) {
     for (const [key, value] of Object.entries(profile.settings)) {
       if (key === "custom_settings") {
         const current = settings.custom_settings;
         if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
         settings.custom_settings = {
           ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}),
           ...value,
         };
       } else {
         settings[key] = value;
       }
     }
     if (profile.steps !== undefined) settings.num_inference_steps = profile.steps;
   }

  const setIf = (name: string, value: unknown) => {
    if (fieldNames.has(name) && value !== undefined) settings[name] = value;
  };
  const keyframe = overrides.purpose === "start_frame" || overrides.purpose === "end_frame";
  if (keyframe && (fieldNames.has("image_mode") || "image_mode" in settings)) {
    settings.image_mode = 1;
  }

  setIf("prompt", overrides.prompt);
  setIf("negative_prompt", overrides.negativePrompt ?? "");
  setIf("resolution", overrides.resolution);
  setIf("seed", overrides.seed);
  setIf("num_inference_steps", overrides.steps);
  if (overrides.guidanceScale !== undefined &&
      (fieldNames.has("guidance_scale") || "guidance_scale" in settings)) {
    const outOfRange = guidanceRangeError(schema, overrides.guidanceScale);
    if (outOfRange) throw new ValidationError(outOfRange);
    settings.guidance_scale = overrides.guidanceScale;
  }
  if (overrides.sampleSolver !== undefined) {
    const solver = schema.fields.find((field) => field.name === "sample_solver");
    if ((!solver && !("sample_solver" in settings)) ||
        (solver?.allowed && !solver.allowed.includes(overrides.sampleSolver))) {
      throw new ValidationError(
        `Model ${schema.modelType} does not accept sampler '${overrides.sampleSolver}'.`,
      );
    }
    settings.sample_solver = overrides.sampleSolver;
  }
  if (overrides.customSettings) {
    for (const [id, value] of Object.entries(overrides.customSettings)) {
      const declaration = schema.customSettings?.find((setting) => setting.id === id);
      if (!declaration || !declaration.allowed.includes(value)) {
        throw new ValidationError(
          `Model ${schema.modelType} does not declare custom setting '${id}' with value '${value}'.`,
        );
      }
    }
    const current = settings.custom_settings;
    if (current !== undefined && (current === null || typeof current !== "object" || Array.isArray(current))) {
      throw new ValidationError(`Model ${schema.modelType} returned invalid custom_settings defaults.`);
    }
    settings.custom_settings = { ...current, ...overrides.customSettings };
  }

  // WanGP can rewrite the prompt with its own local LLM before generating.
  // Several models ship with it enabled (LTX-2 22B defaults to "T"), which
  // would silently discard the prompts our agents crafted. Always disable it.
  if (fieldNames.has("prompt_enhancer")) settings.prompt_enhancer = "";

  // One render per job.
  //
  // `batch_size` is saved WanGP UI state rather than a declared field, so it
  // arrives in the defaults and travels into every job unexamined. A stack left
  // at 2 rendered two images per keyframe and roughly doubled the time, while
  // the pipeline only ever consumes the first. `repeat_generation` is the same
  // control by another name on some models.
  for (const field of ["batch_size", "repeat_generation"]) {
    if (field in schema.defaultSettings) settings[field] = 1;
  }

  // Same class of inherited UI state, and the one the low-resolution strategy
  // depends on: generating at 480p without the upscale is half the recipe.
  if (overrides.spatialUpsampling !== undefined && "spatial_upsampling" in schema.defaultSettings) {
    settings.spatial_upsampling = overrides.spatialUpsampling;
  }

  // Frame count and frame rate are independent controls. Some models expose
  // `force_fps` (often as an empty string meaning "model native"), some expose
  // none at all — LTX-2 19B has `video_length` but no fps field whatsoever.
  // Setting video_length only when an fps field existed silently left every
  // clip at the model's default length, ignoring the segment duration.
  const fpsField = schema.fields.find((f) => f.name === "force_fps");
  const fps = resolveFps(fpsField, overrides.fps);

  if (fpsField && overrides.fps !== undefined && typeof schema.defaultSettings.force_fps === "number") {
    // Only pin fps when the model genuinely drives it numerically.
    settings.force_fps = fps;
  }

  if (fieldNames.has("video_length") && overrides.fps !== undefined) {
    const lengthField = schema.fields.find((f) => f.name === "video_length");
    let frames = frameCountForFps(fps, overrides.durationSeconds ?? SEGMENT_SECONDS);
    if (lengthField?.min !== undefined) frames = Math.max(lengthField.min, frames);
    if (!overrides.slidingWindows && lengthField?.max !== undefined) {
      frames = Math.min(lengthField.max, frames);
    }
    if (overrides.maxFrames !== undefined) frames = Math.min(overrides.maxFrames, frames);
    settings.video_length = frames;
  }

  if (
    overrides.slidingWindowSize !== undefined &&
    (fieldNames.has("sliding_window_size") || "sliding_window_size" in schema.defaultSettings)
  ) {
    settings.sliding_window_size = overrides.slidingWindowSize;
  }

  // One prompt, however many lines it has.
  const genType = singlePromptGenType(schema, overrides.prompt);
  if (genType) settings.multi_prompts_gen_type = genType;

  // The step-skipping cache is deliberately not set here.
  //
  // It belongs to WanGP: the cache type is chosen per model in its own UI and
  // arrives in `defaultSettings`, so a model configured for Spectrum gets it
  // without this having to know. Setting it from here once meant switching on a
  // cache for a model whose UI had never been configured for one, which is how
  // a clip came back with no relation to its prompt.
  //
  // (`skip_steps_multiplier` travels in those defaults too and looks like the
  // strength control. It is not one for Spectrum — that offers only a start
  // percentage — so the value is leftover state from a different cache type.)

  // Refuse rather than quietly render a text-to-video clip.
  //
  // `setIf` drops any field the model does not declare, so a video model with
  // no conditioning inputs turns a clip built from keyframes into one built
  // from the prompt alone — which looks disappointing rather than broken, and
  // so gets blamed on the prompt. MiniMax H3 is the live example: its FL2VA
  // variants declare image_start/image_end, its Ref2VA variants declare
  // neither, and both report the same family.
  const missingConditioning = [
    ["image_start", overrides.imageStart],
    ["image_end", overrides.imageEnd],
    ["video_source", overrides.videoSource],
    ["image_guide", overrides.imageGuide],
  ].filter(([name, value]) => value !== undefined && !fieldNames.has(name as string));
  if (missingConditioning.length) {
    throw new Error(
      `Model ${schema.modelType} does not accept ${missingConditioning
        .map(([name]) => String(name))
        .join(", ")}, so those inputs would be silently ignored. Pin a model that declares ` +
        "every selected conditioning input.",
    );
  }

  setIf("image_start", overrides.imageStart);
  setIf("image_end", overrides.imageEnd);
  if (overrides.imageGuide !== undefined) {
    if (!overrides.imageGuide.trim()) {
      throw new ValidationError("A Control Image must have a non-empty path.");
    }
    if (!fieldNames.has("video_prompt_type")) {
      throw new ValidationError(`Model ${schema.modelType} cannot activate its Control Image input.`);
    }
    if (overrides.imageRefsLeadWithScene) {
      throw new ValidationError("A Control Image must not also be designated as the first reference.");
    }
    if (overrides.keepModelReferenceGroup) {
      throw new ValidationError("A Control Image requires explicit control and reference modes.");
    }
    settings.image_guide = overrides.imageGuide;
    // Still-image mode is not always declared, but without it V can mean Control Video.
    settings.image_mode = 1;
    delete settings.image_mask;
    settings.image_refs = overrides.imageRefs ?? [];
    setIf("image_prompt_type", "");
  } else if (keyframe) {
    delete settings.image_guide;
    delete settings.image_mask;
  }

  // `image_prompt_type` is a combinable letter set: "S" start image, "E" end image,
  // "V" continue from source video, "L" continue from the last generated video
  // (LTX-2 publishes `allowed: "TSEVL"`). Build the exact active set in that
  // canonical order rather than inheriting saved UI state. In particular, a
  // continuation with an end image is "EV": no start image, one destination
  // image, and a supplied source video.
  if (overrides.videoSource) {
    setIf("video_source", overrides.videoSource);
  }
  const imagePromptType = [
    overrides.imageStart && fieldNames.has("image_start") ? "S" : "",
    overrides.imageEnd && fieldNames.has("image_end") ? "E" : "",
    overrides.videoSource && fieldNames.has("video_source") ? "V" : "",
  ].join("");
  if (imagePromptType || keyframe) setIf("image_prompt_type", imagePromptType);

  // Reference images are passed as a list even for a single character: the
  // models that accept them advertise `multiple_references`, and a list is what
  // a multi-character cast needs. An empty list is omitted so the reference
  // pathway stays entirely inactive when no characters are pinned.
  if (overrides.imageRefs?.length) {
    setIf("image_refs", overrides.imageRefs);

    // Strip the background behind the person in a reference image. WanGP labels
    // this "Remove Background behind People / Objects", and with it off the
    // whole photo — setting, colours, composition — acts as the reference,
    // diluting the identity signal it was supplied for.
    if (config.media.removeReferenceBackground) setIf("remove_background_images_ref", 1);

    // Activating references is counter-intuitively `video_prompt_type`, not
    // `image_prompt_type`, even on pure image models. Verified against a live
    // WanGP: image models publish `image_prompt_type.allowed = ""` (text only),
    // while `video_prompt_type` carries the reference group with
    // `letters_filter: "KI"` —
    //   ""   none
    //   "KI" first reference is the main subject / landscape
    //   "I"  references are people / objects   <- character identity
    //
    // The letter is enforced in both directions: `image_refs` without it is
    // ignored, and the letter without `image_refs` fails the job with
    // "You must provide at least one Reference Image".
    //
    // It is set explicitly rather than merged into the model's default,
    // because the other letter groups in this field can select unwanted masks
    // and preprocessing. A supplied Control Image adds only V (whole frame).
    // Flux 2 Klein ships "MV" (mask + video
    // guide); keeping that would make WanGP demand images we do not provide.
    //
    // Except where the model publishes an empty default and takes `image_refs`
    // directly — then the letters are not its language and writing them changes
    // how it reads the pictures.
    if (!overrides.keepModelReferenceGroup) {
      setIf("video_prompt_type", overrides.imageGuide ? "IV" : overrides.imageRefsLeadWithScene ? "KI" : "I");
    }
  } else if (!overrides.keepModelReferenceGroup) {
    // Same reason in reverse: left alone, Flux 2 Klein's "MV" default demands a
    // control image this pathway never sends.
    setIf("video_prompt_type", overrides.imageGuide ? "V" : "");
  }

  applyAudioReferences(settings, schema, fieldNames, overrides.audioRefs);

  // Audio models express length in seconds, clamped to any published bounds.
  //
  // Gated on purpose because video models declare this field too and mean
  // something else by it: writing a clip's length here sent `duration_seconds`
  // on every video job against a WanGP default of 0.
  const durationField = schema.fields.find((f) => f.name === "duration_seconds");
  if (overrides.purpose === "audio" && durationField && overrides.durationSeconds !== undefined) {
    let seconds = overrides.durationSeconds;
    if (durationField.min !== undefined) seconds = Math.max(durationField.min, seconds);
    if (durationField.max !== undefined) seconds = Math.min(durationField.max, seconds);
    settings.duration_seconds = seconds;
  }

  applyLoras(
    settings,
    schema,
    fieldNames,
    overrides.loras ?? [],
    overrides.loraCapable,
    profile?.loras,
  );

  return {
    id: randomUUID(),
    sceneId: overrides.sceneId,
    purpose: overrides.purpose,
    modelType: schema.modelType,
    settings,
    status: "draft",
    generatedFiles: [],
    errors: [],
  };
}
