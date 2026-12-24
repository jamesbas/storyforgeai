import { z } from "zod";
import { loraSelectionSetSchema, sceneLoraMapSchema } from "@/lib/schemas/lora";
import { clipTrimSchema, sceneTrimSchema } from "@/lib/schemas/assembly";
import { sceneWardrobeChangesSchema } from "@/lib/schemas/wardrobe";
import { MAX_REFERENCE_IMAGES } from "@/lib/schemas/character";
import { REFERENCE_COMPRESSION_LEVELS } from "@/lib/wangp/reference-compression";
import {
  ASPECT_RATIOS,
  CREATIVE_MODES,
  DIALOGUE_DEPTHS,
  GENERATION_MODES,
  KEYFRAME_CHECK_MODES,
  MAX_AFTERMATH_SCENES,
  MAX_CLIMAX_CHARACTERS,
  MAX_SEGMENT_SECONDS,
  MIN_SEGMENT_SECONDS,
  MODEL_STRATEGIES,
  PROJECT_STATUSES,
  KEYFRAME_RESOLUTION_PRESETS,
  RESOLUTION_PRESETS,
  SCENE_CONTINUITY_MODES,
} from "@/lib/types";

export const projectStatusSchema = z.enum(PROJECT_STATUSES);

/**
 * A settings write for one model's image step count: a number sets it, null
 * removes it ("Reset to recommended"). Bounded here rather than on the stored
 * record, which stays structural.
 */
export const imageStepsForSchema = z.object({
  modelType: z.string().min(1),
  steps: z.number().int().min(1).max(200).nullable(),
});

/**
 * A settings write for one model's Guidance (CFG): a number sets it, null
 * removes it. 0–50 here; the model's own published range is checked against
 * its schema when WanGP answers, and again at render.
 */
export const imageGuidanceForSchema = z.object({
  modelType: z.string().min(1),
  guidance: z.number().finite().min(0).max(50).nullable(),
});

/**
 * A settings write for one image model's accelerator profile: an id from
 * WanGP's list for that model sets it, null removes it.
 */
export const imageAcceleratorProfileForSchema = z.object({
  modelType: z.string().min(1),
  profileId: z.string().min(1).nullable(),
});

/**
 * Where a concept image came from, which decides what it is allowed to do.
 *
 * A reference is aspiration: something from outside the project whose look we
 * want, so it may inform the Visual Bible and the Art Director. A render is
 * evidence: a frame this pipeline produced, so it may only be audited against
 * the concept. Nothing in the pixels tells the two apart, so it is recorded at
 * upload and never inferred.
 */
export const CONCEPT_IMAGE_KINDS = ["reference", "render"] as const;
export const conceptImageKindSchema = z.enum(CONCEPT_IMAGE_KINDS);
export type ConceptImageKind = z.infer<typeof conceptImageKindSchema>;

export const conceptImageSchema = z
  .union([z.string(), z.object({ name: z.string(), kind: conceptImageKindSchema })])
  // Entries written before provenance existed were renders. Defaulting the
  // other way would let a render's compromises inform the look, and that is the
  // failure this field exists to prevent.
  .transform((entry) => (typeof entry === "string" ? { name: entry, kind: "render" as const } : entry));
export type ConceptImage = z.infer<typeof conceptImageSchema>;

export const projectSchema = z.object({
  id: z.string(),
  title: z.string(),
  concept: z.string(),
  requestedDurationSeconds: z.number().int().positive(),
  segmentSeconds: z.number().int().min(MIN_SEGMENT_SECONDS).max(MAX_SEGMENT_SECONDS),
  segmentCount: z.number().int().positive(),
  generatedDurationSeconds: z.number().int().nonnegative(),
  finalTrimSeconds: z.number().int().nonnegative(),
  aspectRatio: z.enum(ASPECT_RATIOS),
  /** Keyframe quality; `native` is keyframe-only (SPEC-014 M5). */
  resolutionPreset: z.enum(KEYFRAME_RESOLUTION_PRESETS),
  /**
   * Frame quality for clips, when it should differ from the keyframes. Absent
   * means clips follow `resolutionPreset`, which is how every project behaved
   * before this existed. Split because a heavy video model can force a low
   * clip resolution without dragging the keyframes down with it — and the
   * keyframes are what establish identity, wardrobe and set. Never `native`:
   * choosing Native keyframes stores the previous preset here when none is set.
   */
  videoResolutionPreset: z.enum(RESOLUTION_PRESETS).optional(),
  style: z.string(),
  tone: z.string(),
  audience: z.string().optional(),
  creativeMode: z.enum(CREATIVE_MODES),
  narrationRequired: z.boolean(),
  dialogueRequired: z.boolean(),
  /**
   * How much the scenes speak when `dialogueRequired` is on. Absent means
   * `auto`, which is how every project behaved before this existed.
   */
  dialogueDepth: z.enum(DIALOGUE_DEPTHS).optional(),
  musicRequired: z.boolean(),
  sfxRequired: z.boolean(),
  generationMode: z.enum(GENERATION_MODES),
  modelStrategy: z.enum(MODEL_STRATEGIES),
  /**
   * Per-project WanGP model pins. When unset the env-level pin
   * (WANGP_IMAGE_MODEL / WANGP_VIDEO_MODEL) applies, and failing that the
   * router picks automatically from `modelStrategy`.
   */
  imageModel: z.string().optional(),
  videoModel: z.string().optional(),
  /**
   * Which MiniMax H3 variant a clip renders on.
   *
   * Not a second model pin — `videoModel` already names the checkpoint. This
   * selects which of H3's two variants that pin resolves within, because they
   * take their conditioning in incompatible ways: `fl2va` pins the two
   * keyframes positionally, `ref2va` supplies them as references alongside each
   * pinned character's photograph and holds identity for the whole clip rather
   * than only at its two ends.
   *
   * A record of the choice, not the thing that enacts it. What a job actually
   * does follows the family of the model it resolves to, so nothing downstream
   * may read this to decide how to compose a job — the two can disagree, and
   * doing so is what once left reference-mode clips with no character
   * photographs.
   *
   * Absent means `fl2va`. Ref2VA costs roughly three times as much per clip and
   * caps at 14 seconds, so it is chosen rather than inferred.
   */
  videoTier: z.enum(["fl2va", "ref2va"]).optional(),
  /**
   * Legacy (before 3.42): one image step count for whatever model rendered.
   * Kept so an old record or export still loads; folded into
   * `imageStepsByModel` under the pinned model as it does, and dropped when
   * nothing was pinned (lib/db/project-normalise.ts). Never written.
   */
  imageSteps: z.number().int().min(1).max(200).optional(),
  /**
   * Image denoising steps per WanGP model type. Absent means the count comes
   * from the rendering model's recipe and LoRA stack — see `resolveSteps`. Set
   * one only to overrule that; it applies to that model alone. Structural, so a
   * hand-edited value cannot stop a project loading: 1–200 is enforced on the
   * PATCH, and an out-of-range stored value is ignored at render.
   */
  imageStepsByModel: z.record(z.string(), z.number()).optional(),
  /**
   * Image Guidance (CFG) per WanGP model type, used only where the rendering
   * model exposes guidance. Absent means StoryForge's value for that model, if
   * it has one, else WanGP's own. Structural, like `imageStepsByModel`.
   */
  imageGuidanceByModel: z.record(z.string(), z.number()).optional(),
  /**
   * A WanGP accelerator profile per image model type (SPEC-016): WanGP's own
   * recipe of accelerator LoRAs, steps, CFG and sampler, applied whole when
   * that model renders a keyframe. Per model, like `imageStepsByModel`, so a
   * keyframe moved to another model never takes a profile chosen for this one.
   * Absent means none.
   */
  imageAcceleratorProfiles: z.record(z.string(), z.string().min(1)).optional(),
  /**
   * Video denoising steps. Absent means the count is derived from the model and
   * its LoRA stack — see `resolveSteps`.
   */
  videoSteps: z.number().int().min(1).max(200).optional(),
  /**
   * A WanGP accelerator profile id for the pinned video model (WanGP's own
   * recipe of accelerator LoRAs, steps and sampler). Absent means none: the
   * project's LoRA stack decides. Cleared when the video model changes, since
   * a profile belongs to one model.
   */
  videoAcceleratorProfile: z.string().min(1).optional(),
  /** MiniMax H3 reference compression. Absent means off. */
  referenceCompression: z.enum(REFERENCE_COMPRESSION_LEVELS).optional(),
  /**
   * Whether the QC agent grades finished scenes. Absent means off: it is a full
   * LLM round-trip per scene on the same GPU that just rendered them, and it
   * cannot see anything unless a vision model is configured.
   */
  qcEnabled: z.boolean().optional(),
  /** Default depth of an on-demand scene check. Absent means quick. */
  sceneCheckDepth: z.enum(["quick", "deep"]).optional(),
  /**
   * Whether a keyframe or clip rerun checks its scenes first and holds the ones
   * with an error. Absent means off: renders behave exactly as they always did.
   */
  checkFirst: z.enum(["off", "quick", "deep"]).optional(),
  /**
   * Whether a batch looks at each scene's keyframes as soon as they render,
   * before its clip and before its end frame is carried on (SPEC-013 Phase 3):
   * `flag` records what is wrong, `rerender` also renders a failing frame once
   * more on a new seed. Absent means `flag` for a project with approved concept
   * requirements and `off` otherwise — see `keyframeCheckMode`.
   */
  keyframeCheck: z.enum(KEYFRAME_CHECK_MODES).optional(),
  /**
   * Whether each scene's physical state is recorded and checked: who is held and
   * by what, who has each object, where the hands are. Costs about one short
   * planning call per six scenes. Absent means off, so an older project's
   * requests and stored checks do not change; a new project starts with it on.
   */
  physicalChecks: z.enum(["on", "off"]).optional(),
  /**
   * What happens when a card or prompt just written asks for a pose nobody could
   * hold: `auto` corrects it where only the pose has to change and asks about the
   * rest, `flag` only reports. Read where `physicalChecks` is on; absent is `auto`.
   */
  physicalFixes: z.enum(["auto", "all", "flag"]).optional(),
  /**
   * Opt-in to the global character library. When true, `characterIds` names the
   * cast whose locked descriptions are threaded through planning and into every
   * image and video prompt.
   *
   * Optional rather than defaulted so projects created before the library
   * existed still parse.
   */
  useCharacterLibrary: z.boolean().optional(),
  characterIds: z.array(z.string()).optional(),
  /**
   * Whether a pinned character's reference photograph conditions the keyframe.
   *
   * A photograph is the strongest identity signal available, and it conditions
   * the whole image rather than one figure in it: on a shot with several people
   * the model applies the likeness to more than one of them. Turning it off
   * leaves identity to the written description and the face swap, and lifts the
   * constraint that the image model must accept reference images.
   *
   * Governs the keyframes only. The reference-to-video families carry identity
   * by a different mechanism and are controlled by `videoCharacterReferences`.
   *
   * Optional so projects created before it existed keep the old behaviour.
   */
  useCharacterReferenceImages: z.boolean().optional(),
  /**
   * Whether a pinned character's photograph is sent to a reference-to-video
   * model alongside the keyframes.
   *
   * Separate from `useCharacterReferenceImages` because the two mechanisms have
   * different risks. An image model receives a bare `image_refs` list and can
   * apply the likeness to anyone in the frame, which is the reason to turn that
   * one off. A Ref2VA model is given each photograph as a *named* subject —
   * `<Picture 3> is TLBr3f` — bound to that name in the prose, so it holds one
   * person's identity for the whole clip rather than bleeding across the shot.
   *
   * They were one setting, and switching the keyframes to description-and-swap
   * silently removed the only reason to run a Ref2VA model: the clip fell back
   * to "the start frame fixes how they look", which is the frame dependency the
   * family exists to escape.
   *
   * Only read by the reference-to-video path; the keyframe families inherit
   * identity from the two frames and are sent none. Optional, defaulting to on,
   * so a project that pins Ref2VA and a character gets the lock it implies.
   */
  videoCharacterReferences: z.boolean().optional(),
  /**
   * How many photographs of each character reach a reference-to-video model.
   *
   * One is the default. Independent of keyframes, which send the selected
   * character's saved photos up to the image model's capacity. A reference-to-video
   * model conditions identity across a whole clip, where more angles of the same
   * face may help but each adds render time.
   *
   * Opt-in rather than raised, because the cost is real and measured: roughly
   * seven minutes of render per added reference, paid on every clip. A user who
   * has not chosen gets the cheap, proven behaviour.
   *
   * Bounded by the character's stored photographs, by what the model advertises
   * it can hold, and by `REF2VA_MAX_CHARACTERS` scenes' worth of budget.
   */
  videoReferencesPerCharacter: z.number().int().min(1).max(MAX_REFERENCE_IMAGES).optional(),
  /**
   * Whether a carried-over frame conditions the end frame rendered against it.
   *
   * The project-level default for the per-scene `sceneEndFrameRefs` override.
   * A carried frame uses the model's control input when available, otherwise
   * its first reference slot. Leaving it on confines the project to models
   * that accept image conditioning — which is why a pin such as
   * Krea 2 Turbo rendered the first scene and was substituted for every scene
   * after it. Turning it off keeps the pin and its LoRAs and leaves continuity
   * to what already carries it: the previous scene's end frame still becomes
   * this scene's start frame, and the face swap still corrects identity. What
   * is lost is the model being shown the picture.
   *
   * Optional so projects created before it existed keep the old behaviour.
   */
  endFrameReferences: z.boolean().optional(),
  /**
   * Images under this project's `concept-images` folder, with their provenance.
   *
   * Images that describe the piece rather than a character in it. What an image
   * is allowed to do depends entirely on where it came from, so the two kinds
   * are read by different agents and only one of them reaches the pipeline.
   */
  conceptImages: z.array(conceptImageSchema).max(6).optional(),
  /**
   * Wardrobe for this project, keyed by character id.
   *
   * Costume is a property of the story, not the person: the same character
   * wears different clothes in different projects. This overrides whatever
   * default the library record carries.
   */
  characterWardrobe: z.record(z.string()).optional(),
  /**
   * Costume changes, keyed by the scene at which each takes effect.
   *
   * Absent means the wardrobe above holds for the whole piece, which is what
   * every project did before this existed.
   */
  wardrobeChanges: z.record(sceneWardrobeChangesSchema).optional(),
  /**
   * How each scene connects to the previous one. Optional so projects created
   * before the setting existed still parse; absent means DEFAULT_SCENE_CONTINUITY.
   */
  sceneContinuity: z.enum(SCENE_CONTINUITY_MODES).optional(),
  /**
   * Storyboard-wide LoRA stack, split by the model kind it applies to.
   * Optional so projects created before LoRA support still parse.
   */
  loras: loraSelectionSetSchema.optional(),
  /**
   * Per-scene departures from `loras`, keyed by scene id.
   *
   * Kept beside the scenes rather than on `sceneSchema` because scenes are
   * agent-generated and regenerated wholesale; a user's selection must not be
   * something the Storyboard Agent has to emit or preserve.
   */
  sceneLoras: sceneLoraMapSchema.optional(),
  /**
   * Head/tail trim applied to every scene's clip at assembly, unless the scene
   * has its own entry in `sceneTrims`. Absent means no trim.
   */
  clipTrim: clipTrimSchema.optional(),
  /**
   * Per-scene trims, keyed by scene id. An entry replaces `clipTrim` for that
   * scene rather than adding to it, and applies only to the take it names — a
   * re-render resets it.
   */
  sceneTrims: z.record(sceneTrimSchema).optional(),
  /** Loudness-normalize the assembled cut's audio. Absent means off. */
  loudnessNormalize: z.boolean().optional(),
  /**
   * Per-scene image seed, keyed by scene id.
   *
   * Pinned so a keyframe preview predicts the keyframe the scene will actually
   * render: without it the two are independent samples and the preview only
   * ever showed what the prompt *could* produce. Cleared to re-roll.
   */
  sceneSeeds: z.record(z.number().int().nonnegative()).optional(),
  /**
   * Scenes whose end frame must NOT be rendered against the carried-over start
   * frame, keyed by scene id. Only `false` is ever stored — the default is on,
   * so re-enabling drops the key.
   *
   * The reference is what holds wardrobe and location across a seam, but it
   * holds everything else too: a strong reference model keeps a prop the scene's
   * own action is meant to remove, and no wording defeats the image.
   */
  sceneEndFrameRefs: z.record(z.boolean()).optional(),
  /**
   * A supplied image that stands in for scene 1's start frame.
   *
   * Held on the project rather than on an attempt because it has to exist
   * before anything is generated: the whole point is that it anchors the chain,
   * and a frame imported onto a finished attempt arrives after every scene it
   * was meant to influence. Surviving storyboard regeneration falls out of the
   * same choice — "the opening frame" does not depend on scene 1's id.
   *
   * Once set, no generation path renders scene 1's start frame, so nothing can
   * overwrite it. Clearing it is only ever explicit.
   */
  openingFrame: z
    .object({
      path: z.string(),
      /**
       * Whether the face swap may repaint it. Off for an image already showing
       * the right person; on where a stand-in should take the character's face.
       */
      faceSwap: z.boolean(),
    })
    .optional(),
  /**
   * What the climax is, in the user's words — one event the concept already
   * describes.
   *
   * Without it the Story Architect decides for itself which moment the story
   * builds to, and on a concept with several big moments that is a guess. The
   * arc places this event at the climax position and reports where it wrote it.
   */
  climax: z.string().max(MAX_CLIMAX_CHARACTERS).optional(),
  /**
   * How many closing scenes follow the climax. Absent means the automatic
   * budget (`denouementBudget`). Stored as a count from the end rather than a
   * scene number, so it still means the same thing after the runtime changes.
   */
  aftermathScenes: z.number().int().min(0).max(MAX_AFTERMATH_SCENES).optional(),
  status: projectStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Project = z.infer<typeof projectSchema>;
