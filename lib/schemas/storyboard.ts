import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";
import { DIALOGUE_MODES, MAX_SEGMENT_SECONDS, MIN_SEGMENT_SECONDS, SCENE_STATUSES } from "@/lib/types";
import { conceptFidelitySchema, conceptVisualsSchema, creativeBriefSchema, storyPlanSchema, visualBibleSchema } from "@/lib/schemas/agents";
import { projectSchema } from "@/lib/schemas/project";
import { dialogueLineSchema, audioPlanSchema, animaticPlanSchema } from "@/lib/schemas/audio";
import { sceneAttemptSchema, scenePreviewSchema } from "@/lib/schemas/generation";
import { assemblySchema } from "@/lib/schemas/assembly";
import { artifactExecutionSchema } from "@/lib/schemas/provenance";
import { sceneChecksSchema } from "@/lib/schemas/scene-check";
import { poseFixesSchema, poseReviewsSchema } from "@/lib/schemas/pose-review";
import { sceneStatesSchema } from "@/lib/schemas/scene-state";
import { conceptContractSchema, conceptOriginSchema } from "@/lib/schemas/concept-contract";
import {
  artDirectionPlanSchema,
  cinematographyPlanSchema,
  creativeVariantSchema,
  directorialPlanSchema,
  historyEntrySchema,
  worldBibleSchema,
} from "@/lib/schemas/canvas";

export const sceneStatusSchema = z.enum(SCENE_STATUSES);

/** Full conversation, one short line, or none. See `DIALOGUE_MODES`. */
export const dialogueModeSchema = z.enum(DIALOGUE_MODES);
/** One sentence on what is verbally at stake, or why the scene plays silent. */
export const dialogueIntentSchema = z.string().max(400);

const MODE_SYNONYMS: Record<string, (typeof DIALOGUE_MODES)[number]> = {
  full: "full", conversation: "full", dialogue: "full", long: "full", extended: "full",
  brief: "brief", short: "brief", line: "brief", minimal: "brief",
  silent: "silent", none: "silent", wordless: "silent", no: "silent", mute: "silent",
};

/**
 * A model-written mode, read leniently: a scene card batch is one parse, so a
 * single "Short" or "none" would otherwise throw away every card in it.
 * Anything unrecognisable is dropped and the mode is inferred from the lines.
 */
export const sceneDialogueModeSchema = z
  .preprocess(
    (value) => (typeof value === "string" ? MODE_SYNONYMS[value.trim().toLowerCase()] ?? null : value),
    dialogueModeSchema.nullish(),
  )
  .transform((value) => value ?? undefined);

/** Truncated rather than rejected, for the same reason. */
const sceneDialogueIntentSchema = maybe(z.string().transform((value) => value.trim().slice(0, 400)));

export const frameVisibilitySchema = z.object({
  start: z.array(z.string().trim().min(1)).max(30),
  end: z.array(z.string().trim().min(1)).max(30),
});

export const scenePromptsSchema = z.object({
  startFramePrompt: z.string(),
  endFramePrompt: z.string(),
  /** Used only when the carried frame is actually sent; the creation prompt remains a fallback. */
  endFrameEditPrompt: maybe(z.string()),
  imageNegativePrompt: z.string(),
  /**
   * Prompt for the clip. Named for the segment rather than a fixed length:
   * segment duration is configurable, and telling the model "20s" when the
   * project renders 8s clips makes it write far too much action into the shot.
   */
  videoPromptSegment: z.string(),
  videoNegativePrompt: z.string(),
  /**
   * The two audio layers MiniMax H3 keeps in fields of their own: ambience and
   * physical sound, and score only the audience can hear. Optional because
   * every other family folds sound into the prose, and because a storyboard
   * written before this existed has to keep parsing.
   */
  videoSoundscape: maybe(z.string()),
  videoScore: maybe(z.string()),
  /**
   * The video family these prompts were written for.
   *
   * A clip prompt is not portable between families: their motion budgets and
   * camera vocabulary differ, and H3 wants the two audio layers in fields of
   * their own. Changing the
   * pinned model therefore leaves every existing prompt written for the wrong
   * one, which is invisible — the render succeeds and is merely worse. Stamped
   * here so the storyboard can say so.
   *
   * Optional: a storyboard written before this existed has no stamp, and an
   * absent stamp claims nothing rather than claiming a mismatch.
   */
  videoPromptFamily: maybe(z.string()),
  /**
   * The image prompt family (`ImagePromptFamily`) the keyframe prompts were
   * written for. Absent for an unpinned project, whose prompts are written for
   * no family, and on storyboards written before SPEC-014 M4.
   */
  imagePromptFamily: maybe(z.string()),
  /**
   * The rendering model's word ceiling the keyframe prompts were sized under.
   * Absent where the model set none, and on older storyboards; either way a
   * prompt longer than a later model reads is caught by its length.
   */
  imagePromptCeiling: maybe(z.number()),
  /** Advisory review notes; defaulted for the same reason as continuityNotes. */
  promptQualityChecklist: z.array(z.string()).default([]),
  /** Advisory findings on the final composed text; never prevent generation. */
  promptWarnings: maybe(z.array(z.string())),
});
export type ScenePrompts = z.infer<typeof scenePromptsSchema>;

/**
 * Hand edits to a scene's prompts.
 *
 * Every field is optional so a caller can correct one line without resending the
 * rest. The quality checklist is deliberately excluded: it is the prompt agent's
 * own review notes, not an input to generation.
 */
export const scenePromptsPatchSchema = z
  .object({
    startFramePrompt: z.string().max(8000),
    endFramePrompt: z.string().max(8000),
    endFrameEditPrompt: z.string().max(8000),
    imageNegativePrompt: z.string().max(4000),
    videoPromptSegment: z.string().max(8000),
    videoNegativePrompt: z.string().max(4000),
    videoSoundscape: z.string().max(2000),
    videoScore: z.string().max(2000),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "Provide at least one prompt field to update.",
  });
export type ScenePromptsPatch = z.infer<typeof scenePromptsPatchSchema>;

/** Changing the destination must not leave a stale edit rendering the old state. */
export function applyScenePromptsPatch(prompts: ScenePrompts, patch: ScenePromptsPatch): ScenePrompts {
  return {
    ...prompts,
    ...(patch.endFramePrompt !== undefined && patch.endFramePrompt !== prompts.endFramePrompt &&
      patch.endFrameEditPrompt === undefined ? { endFrameEditPrompt: undefined } : {}),
    ...patch,
  };
}

/** Framing facts a human can correct after seeing the render. */
export const sceneFramingPatchSchema = z
  .object({
    subjectFaceVisible: z.boolean(),
    /**
     * Stored on the project rather than the scene, because it is a user's
     * decision and regenerating the storyboard must not discard it.
     */
    endFrameReference: z.boolean(),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "Provide at least one framing field to update.",
  });
export type SceneFramingPatch = z.infer<typeof sceneFramingPatchSchema>;

/**
 * The story content of a scene card, editable by hand.
 *
 * Prompts were editable and the card that produces them was not, so a card that
 * described the wrong thing could only be corrected by regenerating the whole
 * storyboard — and a prompt agent faithfully rewriting a wrong card produces
 * the same wrong prompt again.
 */
export const sceneCardPatchSchema = z
  .object({
    title: z.string().max(200),
    sceneObjective: z.string().max(2000),
    storyBeat: z.string().max(2000),
    visualDescription: z.string().max(4000),
    actionDescription: z.string().max(4000),
    frameVisibility: frameVisibilitySchema.nullable().optional(),
    // Model-written camera notes routinely run past 500 characters (up to ~1,800 seen),
    // and a cap below them rejected re-saving such a card or a rewrite of it.
    cameraMovement: z.string().max(2000),
    /** What the characters say aloud. The video model speaks it verbatim. */
    dialogue: z.array(dialogueLineSchema).max(24),
    dialogueMode: dialogueModeSchema,
    dialogueIntent: dialogueIntentSchema,
    narrationText: z.string().max(2000),
  })
  .partial()
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "Provide at least one field to update.",
  });
export type SceneCardPatch = z.infer<typeof sceneCardPatchSchema>;

/**
 * A scene added by hand to a storyboard that already exists.
 *
 * Three fields are required because a scene with no visual and no action gives
 * the prompt builders nothing and renders the project's style over an empty
 * shot. The caps are the same ones an edited card is held to, so a hand-added
 * scene cannot carry more than a hand-edited one.
 */
export const insertSceneCardSchema = z.object({
  title: z.string().min(1).max(200),
  visualDescription: z.string().min(1).max(4000),
  actionDescription: z.string().min(1).max(4000),
  sceneObjective: z.string().max(2000).optional(),
  storyBeat: z.string().max(2000).optional(),
  cameraMovement: z.string().max(2000).optional(),
  transitionIn: z.string().max(200).optional(),
  transitionOut: z.string().max(200).optional(),
  dialogue: z.array(dialogueLineSchema).max(24).optional(),
  dialogueMode: dialogueModeSchema.optional(),
  dialogueIntent: dialogueIntentSchema.optional(),
});
export type InsertSceneCard = z.infer<typeof insertSceneCardSchema>;

/**
 * Where the scene goes, and what to do about its neighbours.
 *
 * Positioned by the id of the scene it sits beside rather than by index: an
 * index from a client holding a stale scene list inserts in the wrong place,
 * while an id that is no longer there is a 404 instead of a silent
 * misplacement. `side` is what lets one endpoint serve both card buttons —
 * after scene 3 and before scene 4 name the same gap.
 */
export const insertSceneSchema = z.object({
  anchorSceneId: z.string(),
  side: z.enum(["before", "after"]),
  card: insertSceneCardSchema,
  /**
   * Ask the planning model to write the new scene's prompts.
   *
   * Off means the deterministic builders write them, which costs no model call
   * and no GPU time — and is what makes this a genuine choice rather than a
   * toll on adding a card.
   */
  writePrompts: z.boolean().optional(),
  /** Also rewrite the opening of whichever scene now follows the new one. */
  rewriteFollower: z.boolean().optional(),
});
export type InsertSceneInput = z.infer<typeof insertSceneSchema>;

export const sceneSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  sceneNumber: z.number().int().positive(),
  startTimeSeconds: z.number().int().nonnegative(),
  endTimeSeconds: z.number().int().positive(),
  targetDurationSeconds: z.number().int().min(MIN_SEGMENT_SECONDS).max(MAX_SEGMENT_SECONDS),
  trimAtEndSeconds: maybe(z.number().int().positive()),
  title: z.string(),
  sceneObjective: z.string(),
  storyBeat: z.string(),
  visualDescription: z.string(),
  actionDescription: z.string(),
  cameraMovement: z.string(),
  transitionIn: z.string(),
  transitionOut: z.string(),
  /**
   * Defaulted rather than required: a model that wrote fifteen good scenes but
   * omitted this on three of them had the whole storyboard rejected, costing a
   * full replanning pass. The notes are advisory, so an empty list is a fair
   * reading of "nothing to carry".
   */
  continuityNotes: z.array(z.string()).default([]),
  /**
   * Whether the cast member's face is in frame. Gates the face-swap pass, which
   * is unconditional once it runs: given a close-up of hands it will graft a
   * head onto the composition rather than decline. Defaults true so a scene
   * planned before this existed behaves as it always did.
   */
  subjectFaceVisible: z.boolean().default(true),
  /**
   * Which pinned characters are in this shot, by name.
   *
   * Decides who gets a description, a reference photograph and a face swap.
   * Defaulted empty so storyboards written before the field existed still
   * parse; presence is then read from the scene card instead.
   */
  charactersPresent: z.array(z.string()).default([]),
  /** All visible people/roles, not just library cast. Empty lists mean nobody. */
  frameVisibility: maybe(frameVisibilitySchema),
  /**
   * Costume changes the story calls for in this scene, named by character
   * rather than id because the agent writing them has never seen an id.
   *
   * Defaulted for the same reason as `continuityNotes`: a costume change is a
   * detail, and no detail should be able to reject a storyboard.
   */
  wardrobeChanges: z
    .array(
      z.object({
        character: z.string(),
        /** What they are wearing from this scene on. */
        newWardrobe: z.string(),
        /** True when the change happens on screen here rather than before the scene opens. */
        depictedOnScreen: z.boolean(),
      }),
    )
    .default([]),
  narrationText: maybe(z.string()),
  dialogue: maybe(z.array(dialogueLineSchema)),
  /**
   * How much of the scene is spoken. Absent on scenes written before modes
   * existed; read through `inferDialogueMode`, never assumed.
   */
  dialogueMode: sceneDialogueModeSchema,
  dialogueIntent: sceneDialogueIntentSchema,
  musicNotes: maybe(z.string()),
  sfxNotes: maybe(z.string()),
  status: sceneStatusSchema,
  prompts: scenePromptsSchema,
});
export type Scene = z.infer<typeof sceneSchema>;

/**
 * A scene before prompt agents attach image/video prompts. The Storyboard Agent
 * emits drafts; the Image/Video Prompt Agents complete them (spec Section 8.1).
 */
export const sceneDraftSchema = sceneSchema.omit({ prompts: true });
export type SceneDraft = z.infer<typeof sceneDraftSchema>;

export const storyboardSnapshotSchema = z.object({
  brief: creativeBriefSchema,
  visualBible: visualBibleSchema,
  scenes: z.array(sceneSchema),
  /**
   * Agents whose output was rejected, so the deterministic builder ran instead.
   *
   * Recorded rather than only logged because a builder storyboard is
   * schema-valid and looks finished — distinct titles, per-beat content, the
   * lot. Without this the only way to tell is reading `storyBeat` against
   * `visualDescription` in the raw JSON.
   */
  fallbacks: maybe(
    z.array(z.object({
      agent: z.string(),
      reason: z.string(),
      detail: maybe(z.string()),
      /** Ids of the scenes the builder wrote. Absent on storyboards written before it was recorded. */
      scenes: maybe(z.array(z.string())),
    })),
  ),
});
export type StoryboardSnapshot = z.infer<typeof storyboardSnapshotSchema>;

export const projectRecordSchema = z.object({
  project: projectSchema,
  variants: z.array(creativeVariantSchema).optional(),
  selectedVariantId: z.string().optional(),
  /**
   * The narrative arc. Persisted so the canvas agents can write per-scene
   * direction against real beats instead of guessing at segment numbers, and so
   * the storyboard does not pay to generate it twice.
   */
  storyPlan: storyPlanSchema.optional(),
  /** What the reference images show, read once by the Concept Reader. */
  conceptVisuals: conceptVisualsSchema.optional(),
  /**
   * Where this project's finished frames departed from the concept.
   *
   * Read by the settings screen and nothing else. It is kept out of every
   * payload the storyboard agents receive on purpose — see
   * `lib/agents/concept-fidelity.ts`.
   */
  conceptFidelity: conceptFidelitySchema.optional(),
  /**
   * The concept as typed at creation, before any AI expansion was accepted.
   * Absent on projects created before it was recorded. On the record rather
   * than the project so it never rides along to a planning agent.
   */
  conceptOrigin: conceptOriginSchema.optional(),
  /**
   * The user's requirements, which every stage is held to once approved
   * (SPEC-013). Absent until extracted; a draft constrains nothing.
   */
  conceptContract: conceptContractSchema.optional(),
  worldBible: worldBibleSchema.optional(),
  directorialPlan: directorialPlanSchema.optional(),
  cinematographyPlan: cinematographyPlanSchema.optional(),
  artDirectionPlan: artDirectionPlanSchema.optional(),
  storyboard: storyboardSnapshotSchema.optional(),
  audioPlan: audioPlanSchema.optional(),
  animaticPlan: animaticPlanSchema.optional(),
  attempts: z.record(z.array(sceneAttemptSchema)).optional(),
  /** One-off keyframe renders, keyed by scene id. Never assembled. */
  previews: z.record(scenePreviewSchema).optional(),
  assembly: assemblySchema.optional(),
  /**
   * How each artifact was produced. Absent on projects written before
   * provenance existed, which is what makes them read as legacy rather than as
   * model output.
   */
  executions: z.array(artifactExecutionSchema).optional(),
  /** On-demand scene checks, keyed by scene id. Never run automatically. */
  sceneChecks: sceneChecksSchema.optional(),
  /**
   * Where each person and object is at both ends of each scene, keyed by scene
   * id. On the record rather than the project so it never rides along to a
   * planning agent.
   */
  sceneStates: sceneStatesSchema.optional(),
  /** What each scene's card and prompts ask of a body that it cannot do, keyed by scene id. */
  poseReviews: poseReviewsSchema.optional(),
  /** Poses corrected in cards and prompts, newest last, so each can be seen and undone. */
  poseFixes: poseFixesSchema.optional(),
  history: z.array(historyEntrySchema).optional(),
});
export type ProjectRecord = z.infer<typeof projectRecordSchema>;
