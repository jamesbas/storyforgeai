import { z } from "zod";
import {
  scenePromptsSchema,
  type Scene,
  type SceneDraft,
  type ScenePrompts,
} from "@/lib/schemas/storyboard";
import { buildImagePrompts, buildVideoPrompts } from "@/lib/agents/mock-agents";
import { buildMediaPromptSpec, deriveEndFraming, deriveFraming } from "@/lib/agents/media-prompt-builder";
import { COMPOSER_VERSION, cleanPunctuation, countWords, dedupeSentences, lintDialogue, lintRendered, splitSentences, wordBudget, type BudgetContext, type MediaPromptSpec } from "@/lib/agents/media-prompt-spec";
import { framingOpening, trimToBudget } from "@/lib/agents/media-prompt-renderers";
import { logEvent } from "@/lib/telemetry";
import {
  missingDialogue,
  normaliseImagePrompt,
  normaliseVideoPrompt,
  withFramingFirst,
} from "@/lib/agents/media-prompt-normalise";
import {
  composeExecution,
  deterministicExecution,
  executeArtifact,
  providerCall,
  type ExecutionCollector,
} from "@/lib/agents/provenance";
import { BUILDER_VERSION, PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import { DEFERRED_VIDEO_PROMPT } from "@/lib/agents/prompt-family";
import { projectSetting, settingSuffix } from "@/lib/agents/setting-anchor";
import type { ProgressReporter } from "@/lib/agents/types";
import {
  castContinuityClause,
  castNegativeSuffix,
  castSystemDirective,
  storyCharacters,
  withCastNamed,
  type StoryCharacter,
} from "@/lib/agents/cast";
import { composeFrameCastWithin } from "@/lib/agents/cast-sheet";
import { identityAnchors } from "@/lib/agents/identity";
import { editsEndFrame, referencesCarriedFrame, seamDirective } from "@/lib/agents/continuity";
import { revealUnstated, VISIBLE_RESULT_DIRECTIVE } from "@/lib/agents/clothing-wording";
import { lookPromptSuffix, placeLook } from "@/lib/agents/look";
import { normaliseNegative } from "@/lib/agents/negative-prompt";
import {
  hasNativeAudio,
  buildCarriedFrameEditPrompt,
  CARRIED_FRAME_EDIT_DIRECTIVE,
  OWN_START_EDIT_DIRECTIVE,
  imagePromptDirective,
  inheritedOpeningDirective,
  videoPromptDirective,
} from "@/lib/agents/model-directives";
import { familyOf, isFiboFamily, type ModelFamily } from "@/lib/wangp/family";
import {
  namedImageRenderTarget,
  wordCeilingFor,
  writingFamily,
  type ImageRenderTarget,
} from "@/lib/wangp/image-capabilities";
import { fiboCaptionOf, fiboPromptText, parseFiboPrompt, serialiseFiboPrompt, writeFiboPrompts } from "@/lib/agents/fibo-prompt";
import {
  concisePromptDirective,
  imageConstraintSentences,
  SHORTEN_PROMPT_DIRECTIVE,
  visualWordCount,
} from "@/lib/agents/prompt-concision";
import { frameCast, framePromptBody, charactersInScene } from "@/lib/agents/scene-cast";
import { isExplicitProject, isExplicitScene } from "@/lib/agents/explicitness";
import {
  editGateContext,
  gateFramePair,
  gateImagePrompt,
  gateRepairDirective,
  garmentScope,
  inventedGarments,
  statedClothing,
  repairImagePrompt,
  undescribedInFrame,
  withFramingFloor,
  withoutActGuard,
  type ImageGateContext,
  type PromptGateCode,
} from "@/lib/agents/prompt-gate";
import { isNewShotTransition, isTighterThan, isTightShot, minimumShotSizeFor, seamBreak, shotSizeOf, widenShotSize } from "@/lib/media/seam";
import { wardrobeChangeClause, othersInFrame, othersWardrobeSuffix, wardrobeTimeline, frameWardrobeByName } from "@/lib/agents/wardrobe";
import type { SceneWardrobe } from "@/lib/schemas/wardrobe";
import { config } from "@/lib/config";
import {
  sceneCreativeSlice,
  type CreativePlans,
} from "@/lib/agents/creative-context";
import { DEFAULT_SCENE_CONTINUITY, generationStages, SEGMENT_SECONDS } from "@/lib/types";
import type { Character } from "@/lib/schemas/character";
import type { VisualBible } from "@/lib/schemas/agents";
import type { Project } from "@/lib/schemas/project";
import type { PlanningProvider, ProviderResult } from "@/lib/agents/llm/provider";
import type { PromptBudgetSettings } from "@/lib/schemas/prompt-budget-settings";
import { resolvePromptBudgetSettings } from "@/lib/services/prompt-budget-settings-service";
import { statedHeadcount } from "@/lib/media/seam";
import {
  describingSentences,
  HEADCOUNT_SENTENCE,
  sceneFrameParticipants,
  visibilityFromPrompts,
} from "@/lib/agents/frame-contract";
import { encoderTokenFields, imagePromptWarnings } from "@/lib/agents/prompt-validation";
import { promptsKey } from "@/lib/agents/prompt-notes";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import {
  gateVideoPrompt, essentialVideoSentences, isAdvisoryVideoWarning, nameUnattributedSpeakers, videoGateRetryDirective, type VideoGateContext,
} from "@/lib/agents/video-prompt-gate";
import type { ConceptContract, RequirementBinding } from "@/lib/schemas/concept-contract";
import type { SceneStates } from "@/lib/schemas/scene-state";
import {
  missingFacts, sceneStatePayload, sceneStateTimeline, sentencesCarrying, stateFacts, withStateFacts,
} from "@/lib/agents/scene-state";
import { poseContradictions } from "@/lib/agents/state-gate";
import { sceneRequirementsDirective, sceneRequirementsPayload } from "@/lib/agents/requirement-binding";
import {
  requirementDrops,
  requirementSentences,
  sceneRequirementChecks,
  withRequirementClauses,
  type RequirementDrop,
} from "@/lib/agents/requirement-gate";
/**
 * The two prompt passes, each its own model call.
 *
 * They are stale for different reasons: an image prompt is written for the
 * image family, a clip prompt for the video family, and the guidance each is
 * given changes on its own schedule. Naming them lets a rewrite spend calls
 * only on the side that actually moved.
 */
export type PromptPass = "image" | "video";

/** Planning artifacts the prompt agents read but do not modify. */
export type ScenePromptContext = {
  cast?: readonly Character[];
  visualBible?: VisualBible;
  plans?: CreativePlans;
  /** Saved prompt length limits. Read from settings when absent. */
  budgets?: PromptBudgetSettings;
  /**
   * Rewrite only these scenes, keeping every other scene's stored prompts.
   *
   * The whole run still walks every scene: wardrobe carries forward, and a
   * seam can only be matched against the prompt that precedes it, so a single
   * scene cannot be rebuilt in isolation from the ones before it.
   */
  only?: ReadonlySet<string>;
  existing?: Record<string, ScenePrompts>;
  /**
   * Write only these passes, keeping the other pass's stored prompts.
   *
   * Absent means both. Changing the video model pin does not touch how a still
   * frame should be described, so rewriting the image pass alongside it buys
   * nothing: it spends a second model call per scene to replace a prompt with
   * another copy of the same thing, and takes any hand edits on that side with
   * it. A pass can only be skipped where `existing` carries the prompts it
   * would otherwise write — there is nothing else to keep.
   */
  passes?: readonly PromptPass[];
  /** Receives one record per scene per pass, so image and video stay separate. */
  onExecution?: ExecutionCollector;
  /** Reports which scene is being written, for the canvas status line. */
  onProgress?: ProgressReporter;
  correlationId?: string;
  /**
   * The project's Concept Contract. Only an approved one reaches a prompt, as
   * the requirements `binding` assigns to each scene.
   */
  contract?: ConceptContract;
  binding?: RequirementBinding;
  /** The physical state read from the cards. Used only where the project tracks it. */
  states?: SceneStates;
  /**
   * The model the keyframes will render on (`resolveImageRenderTarget`), which
   * sizes every image prompt and, for a pinned project, picks the family it is
   * written for. Absent, the pin is read by name, so a caller without WanGP
   * gets what it got before SPEC-014 M4 plus the pin's encoder ceiling.
   */
  imageTarget?: ImageRenderTarget;
};

/**
 * Seats by role. Live, "TLBr3f in the right-hand seat" was right about the car
 * and rendered her at the wheel, because an image model reads right and left as
 * sides of the picture; "deeper in the cabin" put her in the back seat; and a
 * husband whose head went "out through the open window" — hers — was drawn in
 * her seat.
 *
 * Only for a scene whose card has someone seated or a vehicle in it. Sent with
 * every scene, the rule's examples were an invitation to put a car seat into a
 * story that has none.
 */
const SEAT_DIRECTIVE =
  "Name a seat by its role — the driver's seat, the front passenger seat, the back seat behind " +
  "the driver — never as a right-hand or left-hand seat, which an image model reads as a side of " +
  "the picture, and never by depth alone, such as deeper in the cabin. Someone reaching or leaning " +
  "toward another seat or window stays in their own seat: say which seat they lean from.";

const SEATING =
  /\b(?:seat(?:s|ed)?|car|cars|vehicle|van|truck|suv|sedan|coupe|jeep|bus|coach|taxi|cab|limo(?:usine)?|train|carriage|tram|cockpit|driver|passenger|steering wheel|dashboard)\b/i;

/** The seat rule, for a scene whose card puts someone in a seat or a vehicle in shot. */
function seatDirectiveFor(scene: Pick<SceneDraft, "title" | "storyBeat" | "visualDescription" | "actionDescription">): string {
  const card = [scene.title, scene.storyBeat, scene.visualDescription, scene.actionDescription].join(" ");
  return SEATING.test(card) ? SEAT_DIRECTIVE : "";
}

export const IMAGE_PROMPT_SYSTEM =
  "You are the Image Prompt Agent. For each scene, create a start-frame image prompt and " +
  "end-frame image prompt following the Visual Bible and preserving continuity. Include a " +
  "negative prompt. Return only valid JSON." +
  // Spec 9.5 asked for this and it was dropped in implementation. Without it the
  // agent writes mood and subject but never states the shot, so the model picks
  // its own framing: a scene specified as an extreme close-up came back as a
  // three-quarter shot.
  " Each prompt must describe a single still frame with composition, subject, setting, " +
  "lighting, style, and camera framing. Open every prompt with the shot size and camera height " +
  "— for example 'Extreme close-up, eye level,' — because the opening words carry the most " +
  "weight in the render and framing buried mid-prompt is ignored. Honour the shot plan supplied " +
  "for the scene when there is one." +
  // Shot size, height, lens and movement all describe one axis of camera
  // placement. Where the camera stands *around* the subject was never named,
  // and that is the axis that decides whether the thing being described faces
  // the lens. Live: a frame whose entire content was a hand gripping a
  // backside opened "Medium close-up, eye level" with the pair staged facing
  // each other, so both bodies were side-on with her backside away from the
  // lens — and the model drew the hand on her hip, the only place it could see.
  " Before you write a frame, decide what the single most important thing in it is — the point " +
  "of contact, the part of the body, the object — and put the camera where that thing is " +
  "visible. Name the angle alongside the height: front, three-quarter, profile, three-quarter " +
  "rear, rear, or over-the-shoulder. Then turn the bodies to match and say so — 'she is turned " +
  "three-quarters away so her back is to the right of frame' — and say which side of the frame " +
  "the focal point occupies. A part on the far side of a body from the lens cannot be drawn, " +
  "and the model does not refuse: it moves the contact somewhere it can see, so a hand on a " +
  "backside becomes a hand on a hip and the frame quietly shows the wrong thing. Where two " +
  "people touch, state which of them is nearer the camera. " +
  // The two frames are rendered as independent jobs, so anything left vague is
  // reinvented on each pass. A prompt reading "casual contemporary attire"
  // produced black trousers in one frame and blue jeans in the next.
  " The two frames are frozen instants from one continuous shot, a few seconds apart. Describe " +
  "only what is visibly true at that instant: turn an action into a pose, a point of contact, " +
  "where an object now sits, a visible consequence. Never write movement, duration, pace, a " +
  "camera move or a sequence of events — an image has no time in it, and those words are read as " +
  "description and drawn. Every character must wear identical clothing in both, and the " +
  "location, lighting and time of day must match. " +
  // The clip is animated toward the end frame. An end frame on the moment after
  // a grab lets go, opening on a frame from before it, leaves the act itself to
  // the video model's invention.
  "When the scene's action is a physical act — a kiss, a touch, a grab, a handover, a blow — the " +
  "end frame holds it at its clearest instant, the contact in place and facing the lens, not " +
  "the moment after it releases; show it released only when the card's action itself ends on " +
  "the release. The clip is animated toward the end frame, so an act no keyframe shows is one " +
  "the video model has to invent. " +
  // A family of four, described as four separate "X wears ..." clauses, rendered
  // as five people. The count was stated once in prose at the top of the prompt,
  // far from the bodies it governed; restating it beside them fixed it.
  " When the people in shot are described individually, follow their descriptions " +
  "with an explicit headcount — for example 'Exactly four people are in frame: one " +
  "man, one woman, one boy and one girl.' Do not count background crowds, which " +
  "are not individually described. " +
  // The count is what suppresses duplication, and it only works while it is
  // short. An agent told to describe each character in the sentence that places
  // them chose the headcount sentence for one of them, and sixty words of
  // appearance and pose landed between "Exactly three people" and the full stop.
  "The headcount is a sentence of its own and carries counts and role nouns only: " +
  "no appearance, clothing, pose or placement belongs in it. Describe and place " +
  "each person in their own separate sentence. " +
  // Krea drew "her face and its mirror reflection" as a second woman standing
  // in the room, in a different top, with no mirror around her.
  "A mirror reflection is not a person and is not counted. When a frame shows someone's " +
  "reflection, name the mirror and where it hangs, and describe the reflection as that same " +
  "person seen inside the glass, framed by the mirror's edge, with the same face, hair and " +
  "clothing — never as a figure standing beside them. " +
  // A three-hander written as a close-up rendered the first person described
  // and dropped the other two: the frame had nowhere to put them. The model
  // does not refuse an impossible framing, it just crops until the shot fits.
  "Choose a shot size that can hold everyone you put in the frame. A close-up or extreme " +
  "close-up is a frame around one person; two people need a medium close-up or wider, three " +
  "need a medium shot or wider, and four or more a medium wide shot or wider. If you want a " +
  "tight frame on one point of contact, put only the bodies that reach it in the shot and say " +
  "so in the headcount. " +
  // A standing man behind a seated pair came back cropped at the neck in every
  // attempt. A lower camera did not fix it and nor did a wider shot size; seating
  // him did, first try. A cropped head is not cosmetic — the next scene inherits
  // the frame, and a person the model cannot see there is deleted from it.
  "Stage everyone in a frame at a compatible height: do not put one person on their feet " +
  "while the others are seated, kneeling or lying down, because the frame crops the odd one " +
  "out at the neck. If the action genuinely requires it, say so and choose a wide or full " +
  "shot that can hold them all head to foot. " +
  // An extreme close-up "filled by the foot of one base post" also asked for the
  // bulb hanging above it, the structure's shadow across the floor and the near-
  // black perimeter. Krea draws everything it is told is there, so it pulled
  // back to the whole structure — and the frame failed its check for not being
  // the close-up it said it was.
  "Name only what is inside the frame you chose. In a close-up or tighter, describe the " +
  "subject that fills it and what lies directly behind it; leave out the light source, the " +
  "rest of a structure, the room's walls and edges, and any person or object the frame " +
  "cannot hold. Describe the light by what it does to the subject — a hard highlight, a deep " +
  "shadow — not by the lamp. Everything a prompt names, the image model makes room for. " +
  // "A mask cut smooth over the eyes with no eye holes" rendered eye holes, in
  // frame after frame: an encoder has no operator for "no".
  "Describe every person, garment and object by what is there, never by what is missing: " +
  "write 'a smooth, unbroken leather surface over the eyes', not 'no eye holes'; 'sleeveless', " +
  "not 'no sleeves'. A missing feature named in the prompt is drawn. Put such absences in " +
  "the negative prompt instead. " +
  "For any character who is not in the supplied cast, state the wardrobe as specific named " +
  "garments with colours — never a vague placeholder such as 'casual attire', " +
  "'contemporary clothing' or 'appropriate outfit' — and repeat that same wardrobe wording " +
  "verbatim in both prompts. Only framing, pose and action may differ between them. " +
  // Non-cast people had no persistent wardrobe at all, so an outfit established
  // in one scene was reinvented in the next.
  "When `otherWardrobe` names a subject and their outfit, that outfit is already established: " +
  "use it, do not invent a different one, and keep it bound to the person it belongs to. " +
  // Same reasoning as the cast sheet: the look is appended verbatim, so a
  // second mention only doubles the term's weight in the render.
  "Do not restate the project's style or tone; both are appended to every prompt automatically.";

export const videoPromptSystem = (segmentSeconds: number) =>
  "You are the Video Prompt Agent. For each scene, create a WanGP-ready prompt for a " +
  `${segmentSeconds}-second video segment focused on motion, camera movement, action, and ` +
  "scene evolution. Describe only as much action as fits the segment length. " +
  // Spec 9.6, dropped in implementation. The clip is rendered from the start
  // frame, which the model already has as `image_start`, so re-describing the
  // subject spends budget that motion description needs.
  "The start frame is supplied to the video model as an image, so do not re-describe details " +
  "already visible in it — spend the prompt on movement, and mention a fixed detail only when " +
  "it is a continuity constraint that must not drift. State what must remain consistent from " +
  "the start frame. " +
  // The scene's dialogue is the only place spoken audio comes from. Left to the
  // agent's judgement it was summarised away, so a card carrying a real
  // exchange rendered as a clip with a two-word bark in it.
  "Carry the scene's dialogue into the prompt in full and word for word, in quotation marks, " +
  "attributed to whoever says it — it is what the video model speaks, so anything you shorten " +
  "or leave out is not heard. Do not paraphrase it, summarise it, or reduce an exchange to one " +
  "line. Where the scene has no dialogue, do not invent any. Weave each spoken line into the " +
  "moment of action it responds to, naming what the speaker keeps doing while talking. " +
  // A pronoun leaves the speaker to the video model, and with two people of the
  // same pronoun in shot it guesses; the gate cannot tell either.
  "Name the speaker before every line by their exact name — Ana says, \"...\" Ben replies, " +
  "\"...\" — never only he, she or they, even when the speaker was named a sentence earlier. " +
  "Speech and physical action happen concurrently; do not stop the movement for an exchange " +
  "or append a separate conversation after the action has finished. The exception is a mouth " +
  "that is busy: nobody speaks aloud while kissing, drinking, eating, blowing or covered, so " +
  "give the line to the moment just before or just after, unless the card makes it a voice-over. " +
  "Keep delivery and movement " +
  "directions outside the quotation marks, and do not invent extra action to accompany speech. " +
  // Every published image-to-video guide says the same thing in different
  // words: a clip has a finite motion budget, and each additional independent
  // change is drawn from the same account as identity and anatomy.
  //
  // Described rather than named. Given the words "dominant action" a model will
  // write "the robot performs its dominant action:" and the video model renders
  // that phrase as description — the instruction arrives in the picture.
  // Two sound keyframes can have a clip between them that uses a hand before it is untied.
  "Tell the movement in the order it happens, with what makes each act possible before the act: " +
  "someone comes within reach before touching, is let go before using a tied hand, and has a " +
  "thing in hand before using it. Every body and every thing is held up by something from the " +
  "first moment to the last. " +
  "Give the clip one thing that happens, and at most one smaller movement alongside it, each " +
  "with its direction and pace. One camera move at a time; if the camera is locked, say so " +
  "explicitly rather than omitting it. " +
  "Write only the scene itself. Never restate these instructions, label the parts of your own " +
  "answer, or announce what a sentence is about to do — the video model renders those words " +
  "rather than obeying them. " +
  "Include a negative prompt and generation notes. Return only valid JSON.";

/**
 * The model family a project's image prompts are written for: the rendering
 * target's, and only when the project pins an image model. An unpinned
 * project is written for no family, since the router decides at render time.
 */
function imageFamilyFor(target: ImageRenderTarget): ModelFamily {
  return target.pinned && target.modelType ? familyOf(target.modelType) : "unknown";
}

/** The image stamps that are set, so an absent one stays absent rather than undefined. */
function imageStamps(
  stamps: Pick<ScenePrompts, "imagePromptFamily" | "imagePromptCeiling"> | undefined,
): Pick<ScenePrompts, "imagePromptFamily" | "imagePromptCeiling"> {
  return {
    ...(stamps?.imagePromptFamily ? { imagePromptFamily: stamps.imagePromptFamily } : {}),
    ...(stamps?.imagePromptCeiling !== undefined ? { imagePromptCeiling: stamps.imagePromptCeiling } : {}),
  };
}

/**
 * Lift the identical-wardrobe rule for the one scene that depicts a change.
 *
 * The standing instruction is that both frames must show the same clothing,
 * which is right everywhere except here, where the whole point is that they do
 * not. Stated explicitly because an unaddressed contradiction is resolved by
 * the model rather than by us.
 */
function wardrobeChangeDirective(wardrobe: SceneWardrobe | undefined): string {
  if (!wardrobe?.within.length) return "";
  return (
    " This scene depicts a costume change, so it is the exception to the rule that both frames " +
    "show identical clothing: the start frame wears the outfit named for it and the end frame " +
    "wears the one named for it. Everything else — location, lighting, time of day and every " +
    "other character — still matches across the two."
  );
}

/**
 * Name the frames whose approved wardrobe moves clothing without saying what is
 * bare, so the prompt states the visible result instead of copying the garment.
 */
function revealDirective(byFrame: { start: Record<string, string>; end: Record<string, string> }): string {
  const vague = (["start", "end"] as const).flatMap((frame) =>
    Object.entries(byFrame[frame])
      .filter(([, outfit]) => revealUnstated(outfit))
      .map(([name, outfit]) => `${name} in the ${frame} frame ("${outfit}")`));
  if (!vague.length) return "";
  return (
    ` The approved wardrobe for ${vague.join(" and ")} says where a garment has moved but not ` +
    "what that leaves bare. Read the scene's action for what is now uncovered and write it " +
    "plainly — for example 'topless' or 'her breasts bare' — instead of repeating the garment's " +
    "position."
  );
}

function videoFamilyFor(project: Project) {
  return familyOf(project.videoModel || config.wangp.videoModel);
}

/** Default-length wording, retained for callers that have no project in hand. */
export const VIDEO_PROMPT_SYSTEM = videoPromptSystem(SEGMENT_SECONDS);

const imagePartSchema = scenePromptsSchema.pick({
  startFramePrompt: true,
  endFramePrompt: true,
  endFrameEditPrompt: true,
  imageNegativePrompt: true,
});
const videoPartSchema = scenePromptsSchema.pick({
  videoPromptSegment: true,
  videoNegativePrompt: true,
  // Optional in the schema, so a family that folds sound into the prose simply
  // omits them; without them here the H3 directive would ask for two fields the
  // response could not carry.
  videoSoundscape: true,
  videoScore: true,
  promptQualityChecklist: true,
});

/**
 * Image + Video prompt agents complete each scene draft into a full Scene by
 * attaching prompts (spec Sections 9.5–9.6). Both fall back to deterministic
 * builders when no provider is available.
 *
 * The Visual Bible is passed alongside the scene so the prompt agents can honour
 * the continuity rules they are told to follow, and the pinned cast is passed so
 * a character's locked description reaches the render itself rather than only
 * the plan.
 */
export async function attachScenePrompts(
  project: Project,
  drafts: SceneDraft[],
  provider: PlanningProvider | null,
  given: ScenePromptContext = {},
): Promise<Scene[]> {
  // What was made of a scene's prompts is recorded as they are written, and which
  // prompts it was said of only once they are final.
  const made: ArtifactExecution[] = [];
  const { onExecution } = given;
  const context: ScenePromptContext = onExecution
    ? { ...given, onExecution: (execution) => { made.push(execution); onExecution(execution); } } : given;
  const cast = context.cast ?? [];
  const plans = context.plans;
  const wantsImage = !context.passes || context.passes.includes("image");
  const wantsVideo = !context.passes || context.passes.includes("video");
  const budgets = context.budgets ?? (await resolvePromptBudgetSettings());
  const imageTarget = context.imageTarget ?? namedImageRenderTarget({
    pin: project.imageModel || undefined,
    envPin: config.wangp.imageModel || undefined,
    settings: budgets,
  });
  const imageFamily = imageFamilyFor(imageTarget);
  // The directive and the stamp name a family only for a pinned project; the
  // ceiling applies either way, because a shorter prompt is safe on any model.
  const imagePromptFamily = writingFamily(imageTarget);
  const imageCeiling = wordCeilingFor(imageTarget.textEncoder, budgets);
  const videoFamily = videoFamilyFor(project);
  const timeline = wardrobeTimeline(project, drafts, cast, context.visualBible);
  // Empty without recorded states, which leaves every request and prompt as it was.
  const physical = sceneStateTimeline(project, drafts, context.states);
  // People the visual bible introduced, who have no library entry to append.
  const story = storyCharacters(context.visualBible, cast);
  const identities = identityAnchors([
    ...cast,
    ...story.map((person) => ({ name: person.name, description: person.identity })),
  ]);
  // The world bible's own statement of where the story happens, carried into
  // frames that do not already name it. Absent when the bible states none.
  const sceneSetting = projectSetting(plans);
  const videoBudget = { settings: budgets };
  const scenes: Scene[] = [];
  // The seam can only be matched by an agent that can see what it is matching.
  let previousEndFramePrompt: string | undefined;
  let writtenSoFar = 0;
  for (const [index, originalDraft] of drafts.entries()) {
    const stored = context.existing?.[originalDraft.id];
    const knownNames = [...new Set([
      ...cast.map((person) => person.name),
      ...(context.visualBible?.characters ?? []).map((person) => person.name),
      ...(originalDraft.charactersPresent ?? []),
      ...Object.values(originalDraft.frameVisibility ?? {}).flat(),
    ])];
    const draft = !originalDraft.frameVisibility && stored
      ? { ...originalDraft, frameVisibility: visibilityFromPrompts(
          stored.startFramePrompt, stored.endFramePrompt, knownNames,
        ) }
      : { ...originalDraft };
    if (!originalDraft.frameVisibility && stored && draft.frameVisibility) {
      const planned = sceneFrameParticipants(originalDraft, cast, context.visualBible?.characters);
      const arrivals = planned.end.names.filter((name) => !planned.start.names.includes(name));
      draft.frameVisibility.end = [...new Set([...draft.frameVisibility.end, ...arrivals])];
    }
    // Under reuse_end_frame a continuing scene opens on the previous scene's
    // closing image, so its opening holds exactly the people that image holds.
    // A card that has somebody leave or appear between the two describes a cut
    // that is not there: live, a background jogger was in one scene's closing
    // frame and missing from the next opening, so the opening's headcount
    // disagreed with the picture it was rendered from. Whoever the card had
    // arriving at the opening arrives during the scene instead.
    const before = scenes.at(-1);
    if ((project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "reuse_end_frame" &&
        before?.frameVisibility && draft.frameVisibility && !isNewShotTransition(draft.transitionIn)) {
      const key = (name: string) => name.split(" (")[0]!.trim().toLocaleLowerCase();
      const opening = before.frameVisibility.end;
      const inOpening = new Set(opening.map(key));
      const closing = draft.frameVisibility.end;
      const inClosing = new Set(closing.map(key));
      const arriving = draft.frameVisibility.start.filter((name) => !inOpening.has(key(name)) && !inClosing.has(key(name)));
      draft.frameVisibility = { start: [...opening], end: [...closing, ...arriving] };
    }
    if (!context.only || context.only.has(originalDraft.id)) {
      context.onProgress?.({
        phase: "Writing prompts", done: writtenSoFar, total: context.only?.size ?? drafts.length, sceneNumber: index + 1,
        detail: wantsImage && wantsVideo ? "Keyframe prompts, then the clip prompt" : wantsImage ? "Keyframe prompts" : "Clip prompt",
      });
      writtenSoFar += 1;
    }
    // Only this scene's slice of the Director and Cinematographer plans travels
    // into the prompt. The full documents would crowd out the shot description.
    const slice = sceneCreativeSlice(plans, draft);
    const startFraming = deriveFraming(draft, slice.shotPlan);
    const endFraming = deriveEndFraming(startFraming, slice.shotPlan);
    const wardrobe = timeline.get(draft.id);
    // Only the people in this shot. The sheet is appended verbatim, so a
    // character carried into a scene they are absent from is a description of
    // someone the model will then try to put in the picture.
    const sceneCast = charactersInScene(draft, cast);
    if (!draft.frameVisibility && !stored) {
      const planned = sceneFrameParticipants(draft, sceneCast, context.visualBible?.characters,
        Object.keys(wardrobe?.othersStart ?? {}));
      if (planned.start.people === planned.start.names.length && planned.end.people === planned.end.names.length) {
        draft.frameVisibility = { start: planned.start.names, end: planned.end.names };
      }
    }
    // Every named person in the shot has to fit in the frame, so the image
    // ceiling grows with the count. Unnamed people the prompt adds are counted
    // from its own headcount when the frame is checked.
    const frameParticipants = sceneFrameParticipants(
      draft,
      sceneCast,
      context.visualBible?.characters,
      Object.keys(wardrobe?.othersStart ?? {}),
    );
    const imageBudgetContext = {
      settings: budgets,
      people: Math.max(frameParticipants.start.people, frameParticipants.end.people),
      ...(imageCeiling.budgetWords === undefined ? {} : { ceilingWords: imageCeiling.budgetWords }),
    };
    // What a word can settle of the requirements bound to this scene. Empty
    // without an approved contract, which leaves the gate exactly as it was.
    const requirementChecks = sceneRequirementChecks(context.contract, context.binding, draft);

    // Kept scenes still advance the seam and the wardrobe walk; they just cost
    // nothing and keep whatever was written or hand-edited before.
    const kept = context.only && !context.only.has(draft.id) ? context.existing?.[draft.id] : undefined;
    if (kept) {
      scenes.push({ ...originalDraft, prompts: kept });
      previousEndFramePrompt = kept.endFramePrompt;
      continue;
    }

    // A pass is only skippable while there is something to keep in its place.
    // Without stored prompts the alternative to writing it is the deterministic
    // builder, which would quietly downgrade a model-authored prompt.
    const carried = context.existing?.[draft.id];
    const skipImage = !wantsImage && carried !== undefined;
    // A project that never renders a clip has no use for the clip prompt, and it
    // is the slower half of this run: a model call per scene to write something
    // nothing reads. It is stamped "deferred" so that the day the project moves
    // to a mode that renders video, the storyboard says these were never
    // written instead of passing the builder's template off as the real thing.
    // Asking for the video pass by name still runs it.
    const deferVideo = wantsVideo && !context.passes && !generationStages(project.generationMode).video;
    const skipVideo = (!wantsVideo || deferVideo) && carried !== undefined;
    const noVideoCall = skipVideo || deferVideo;

    let imagePart: ImagePart = skipImage
      ? {
          startFramePrompt: carried.startFramePrompt,
          endFramePrompt: carried.endFramePrompt,
          endFrameEditPrompt: carried.endFrameEditPrompt,
          imageNegativePrompt: carried.imageNegativePrompt,
        }
      : buildImagePrompts(project, draft, sceneCast, plans, wardrobe, imageFamily, imageBudgetContext, story);
    let videoPart: VideoPart = skipVideo
      ? {
          videoPromptSegment: carried.videoPromptSegment,
          videoNegativePrompt: carried.videoNegativePrompt,
          videoSoundscape: carried.videoSoundscape,
          videoScore: carried.videoScore,
          promptQualityChecklist: carried.promptQualityChecklist,
        }
      : buildVideoPrompts(project, draft, sceneCast, plans, wardrobe, videoFamily, videoBudget);

    const previousScene = scenes.at(-1);
    const copyCarriedOpening = !skipImage && referencesCarriedFrame(
      project, draft.id, previousScene !== undefined,
    );
    // The card describes this scene's destination, not the frame it inherits.
    // Compare completed endpoints and keep the carried opening verbatim.
    const openingCandidate = copyCarriedOpening
      ? previousEndFramePrompt
      : imagePart.startFramePrompt;
    const inheritsOpening =
      (project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "reuse_end_frame" &&
      previousScene !== undefined &&
      previousEndFramePrompt !== undefined &&
      !seamBreak(
        previousScene,
        { ...draft, prompts: { startFramePrompt: openingCandidate } },
        { clipCarriesArrivals: generationStages(project.generationMode).video },
      );
    const inheritedStartFramePrompt = copyCarriedOpening && inheritsOpening
      ? previousEndFramePrompt
      : undefined;
    if (inheritedStartFramePrompt !== undefined) {
      imagePart.startFramePrompt = inheritedStartFramePrompt;
      if (draft.frameVisibility) {
        draft.frameVisibility = {
          ...draft.frameVisibility,
          start: previousScene?.frameVisibility?.end ??
            visibilityFromPrompts(inheritedStartFramePrompt, "", knownNames).start,
        };
      }
    }
    if (inheritsOpening) {
      frameParticipants.start = sceneFrameParticipants(
        draft, sceneCast, context.visualBible?.characters,
        Object.keys(wardrobe?.othersStart ?? {}), previousEndFramePrompt,
      ).start;
    }
    const physicalState = physical.get(draft.id);
    const heldFacts = physicalState && {
      start: stateFacts(physicalState, "start", frameParticipants.start.names),
      end: stateFacts(physicalState, "end", frameParticipants.end.names),
    };
    // An opening taken over verbatim says what the scene before it said.
    const withState = (part: ImagePart): ImagePart => heldFacts
      ? {
          ...part,
          startFramePrompt: inheritedStartFramePrompt === undefined
            ? withStateFacts(part.startFramePrompt, heldFacts.start, frameParticipants.start.names)
            : part.startFramePrompt,
          endFramePrompt: withStateFacts(part.endFramePrompt, heldFacts.end, frameParticipants.end.names),
        }
      : part;
    if (!skipImage) imagePart = withState(imagePart);
    // Every scene's closing frame is an edit of something: the frame carried
    // in from the previous scene, or, where nothing is carried — scene 1, or
    // the scene after a real cut — this scene's own opening, which is often a
    // photograph the user supplies. Only the no-clip arrival safeguard and the
    // reference opt-outs leave a scene with a creation prompt alone.
    const editSource: "carried" | "own_start" | undefined = !editsEndFrame(project, draft.id)
      ? undefined
      : inheritsOpening ? "carried" : "own_start";
    const editsCarriedFrame = editSource !== undefined &&
      (generationStages(project.generationMode).video ||
        (editSource === "carried" && statedHeadcount(previousEndFramePrompt) === null) ||
        frameParticipants.end.people <= frameParticipants.start.people);
    const currentWardrobe = {
      start: frameWardrobeByName(wardrobe, "start", sceneCast, frameParticipants.start.names),
      end: frameWardrobeByName(wardrobe, "end", sceneCast, frameParticipants.end.names),
    };
    const videoContext: VideoGateContext = {
      scene: draft,
      participants: [...new Set([...frameParticipants.start.names, ...frameParticipants.end.names])],
      wardrobe: currentWardrobe.start,
      allowedWardrobeChanges: (wardrobe?.within ?? []).map((change) =>
        cast.find((person) => person.id === change.characterId)?.name ?? change.subject ?? ""),
      startFrame: imagePart.startFramePrompt, endFrame: imagePart.endFramePrompt,
    };
    // Library characters in the closing frame: an edit prompt must name each
    // one, since a character LoRA keyed to the name has nothing else to fire on.
    const endCastNames = sceneCast
      .map((person) => person.name)
      .filter((name) => frameParticipants.end.names.includes(name));
    if (!skipImage && editsCarriedFrame) {
      imagePart.endFrameEditPrompt = withCastNamed(buildCarriedFrameEditPrompt(
        imagePart.endFramePrompt, Boolean(wardrobe?.within.length),
      ), endCastNames);
    }

    if (!provider) {
      // Demo mode still reports itself, or a scene written by a template would
      // be indistinguishable from one nobody has provenance for at all.
      for (const pass of ["image_prompt", "video_prompt"] as const) {
        const isImage = pass === "image_prompt";
        // A pass that was not rewritten keeps the provenance of the run that
        // did write it; recording it again would date a prompt to a run that
        // never touched it.
        if (isImage ? skipImage : skipVideo) continue;
        const lint = composerLint(
          isImage ? imagePart.startFramePrompt : videoPart.videoPromptSegment,
          isImage ? imageFamily : videoFamily,
          isImage ? "image" : "video",
          draft,
          isImage ? imageBudgetContext : videoBudget,
        );
        context.onExecution?.(
          deterministicExecution({
            artifact: `${draft.id}.${pass}`,
            scope: draft.id,
            correlationId: context.correlationId,
            builderVersion: BUILDER_VERSION,
            ...(config.flags.mediaPromptComposerV2
              ? { composerVersion: COMPOSER_VERSION, lint }
              : {}),
          }),
        );
      }
    }

    if (provider) {
      // What the model is shown of the previous frame, without the act guard
      // the repair may have put there. Shown it, the model copied it into its
      // own frame, and the next scene was shown that — so one repaired scene
      // put the sentence in every keyframe after it.
      const shownPreviousEnd = withoutActGuard(previousEndFramePrompt);
      // The shot plan's size, widened where it cannot hold the frame's people,
      // so the instruction agrees with the gate rather than guaranteeing a retry.
      const holding = (framing: MediaPromptSpec["framing"], people: number) => {
        const floor = minimumShotSizeFor(people);
        const size = shotSizeOf(framing.shotSize);
        return floor && size && isTighterThan(size, floor)
          ? { ...framing, shotSize: widenShotSize(framing.shotSize, floor) }
          : framing;
      };
      const heldStartFraming = holding(startFraming, frameParticipants.start.people);
      const heldEndFraming = holding(endFraming, frameParticipants.end.people);
      const framingWidened =
        (!inheritsOpening && heldStartFraming !== startFraming) || heldEndFraming !== endFraming;
      const userContext = {
        project: {
          id: project.id, segmentSeconds: project.segmentSeconds,
          style: project.style, aspectRatio: project.aspectRatio,
        },
        scene: draft,
        frameParticipants,
        previousEndFramePrompt: inheritsOpening ? shownPreviousEnd : undefined,
        carriedFrame: editsCarriedFrame && editSource === "carried"
          ? {
              shows: shownPreviousEnd,
              instruction: "This is the source image to edit into the scene's closing frame.",
            }
          : undefined,
        sourceFrame: editsCarriedFrame && editSource === "own_start"
          ? {
              isThisScenesOpeningFrame: true,
              instruction:
                "The closing frame is an edit of this scene's own opening image — the picture " +
                "your startFramePrompt describes, or a photograph supplied in its place.",
            }
          : undefined,
        // The framing each frame should open with, read from the shot plan. A
        // small planning model told only "open with the shot size" sometimes
        // led with the person instead, and the render chose its own framing.
        frameFraming: {
          ...(inheritsOpening ? {} : { start: framingOpening({ framing: heldStartFraming } as MediaPromptSpec) }),
          end: framingOpening({ framing: heldEndFraming } as MediaPromptSpec),
          instruction:
            "Open each frame's creation prompt with this shot size and camera height unless the " +
            "shot plan or scene card clearly states a different one." +
            (framingWidened
              ? " Where this shot size is wider than the shot plan's, it was widened so the frame " +
                "can hold everyone in it: never go tighter than it."
              : ""),
        },
        // Named in the payload rather than left to the system prompt, because
        // the scene card sitting beside it describes the opening the storyboard
        // intended and that is what the agent follows. A scene continuing from
        // the one before it does not open where its card says — it opens on the
        // picture already rendered, and has to move from there to the shot the
        // card describes.
        openingFrame: inheritsOpening
          ? {
              isThisClipsFirstFrame: true,
              shows: shownPreviousEnd,
              instruction:
                "This clip begins on exactly this image, which is already rendered. Open the " +
                "prompt at what it shows — not at the shot this scene's card describes — and " +
                "write the move from there to that shot as the action of the clip.",
            }
          : undefined,
        visualBible: context.visualBible ? {
          characters: context.visualBible.characters
            .filter((person) => [...frameParticipants.start.names, ...frameParticipants.end.names].includes(person.name))
            .map((person) => ({
              name: person.name,
              description: person.description.split(/\b(?:initially|then|before|after|until|which he strips)\b/i)[0],
            })),
        } : undefined,
        cast: sceneCast.map((person) => ({
          name: person.name, description: person.description,
        })),
        wardrobe: currentWardrobe,
        instruction: "Current frame visibility and wardrobe are authoritative. Future events and the project audience do not authorize any extra action or clothing change.",
        sceneIntent: slice.intent,
        shotPlan: slice.shotPlan,
        setting: sceneSetting,
        // Only the changing scene is told about a change; every other scene
        // sees a settled wardrobe and has no reason to write one.
        wardrobeChange: wardrobe?.within.length
          ? wardrobeChangeClause(
              wardrobe.within,
              cast,
              wardrobe.start,
              wardrobe.othersStart,
            ).trim()
          : undefined,
        // Established outfits for people who are not pinned cast. Without this
        // an unnamed man's shirt drifts colour from one scene to the next.
        otherWardrobe: Object.keys(wardrobe?.othersStart ?? {}).length
          ? wardrobe!.othersStart
          : undefined,
        cameraRules: plans?.cinematographyPlan
          ? {
              cameraLanguage: plans.cinematographyPlan.cameraLanguage,
              lensAndFramingRules: plans.cinematographyPlan.lensAndFramingRules,
              movementRules: plans.cinematographyPlan.movementRules,
              lightingRules: plans.cinematographyPlan.lightingRules,
            }
          : undefined,
        // Last, and only what this scene must keep. Absent without an approved
        // contract, so such a project sends exactly the bytes it always did.
        requirements: sceneRequirementsPayload(context.contract, context.binding, draft),
        // What a pose cannot do is said here, up front: found afterwards it would
        // spend the one retry on something the card itself asks for.
        sceneState: physicalState && sceneStatePayload(
          physicalState,
          { start: frameParticipants.start.names, end: frameParticipants.end.names },
          poseContradictions(physicalState),
        ),
      };
      const user = JSON.stringify(userContext);
      const cardClothing = statedClothing(draft);
      const gate: ImageGateContext = {
        scene: draft,
        participants: sceneCast.map((c) => c.name),
        frameParticipants,
        knownParticipants: knownNames,
        wardrobeByPerson: currentWardrobe,
        explicit: isExplicitProject(project) || isExplicitScene(draft),
        establishedWardrobe: {
          start: `${establishedGarments(
            wardrobe?.start,
            wardrobe?.othersStart,
            sceneCast,
            context.visualBible?.characters,
          )} ${cardClothing}`,
          end: `${establishedGarments(
            wardrobe?.end,
            wardrobe?.othersEnd,
            sceneCast,
            context.visualBible?.characters,
          )} ${cardClothing}`,
        },
        wardrobeChange: Boolean(wardrobe?.within.length),
        inheritsOpening,
        clipCarriesArrivals: generationStages(project.generationMode).video,
        ...(requirementChecks.length ? { requirements: requirementChecks } : {}),
        ...(heldFacts ? { stateFacts: heldFacts } : {}),
      };
      const gated: {
        codes: PromptGateCode[];
        repaired: PromptGateCode[];
        unresolved: PromptGateCode[];
        trimmed: boolean;
        /** Requirement ids still left out or contradicted after the repair. */
        requirements: string[];
      } = {
        codes: [], repaired: [], unresolved: [], trimmed: false, requirements: [],
      };
      const gatedVideo: ClipSalvage = { initial: [], salvaged: [], unresolved: [] };
      const finaliseImagePart = (part: ImagePart): ImagePart => {
        const enforced = withCastEnforced(
          withState(normaliseImageResult(part, project, draft, plans, wardrobe, imageFamily)),
          sceneCast, plans, project, wardrobe, draft, imageFamily, sceneSetting, story,
          (text) => imageWordLimit(imageFamily, imageBudgetContext, text),
        );
        const final = enforced.endFrameEditPrompt
          ? { ...enforced, endFrameEditPrompt: withCastNamed(enforced.endFrameEditPrompt, endCastNames) }
          : enforced;
        return inheritedStartFramePrompt === undefined
          ? final
          : { ...final, startFramePrompt: inheritedStartFramePrompt };
      };
      const frameBudget = imageBudget(
        imageFamily,
        [...new Set([...frameParticipants.start.names, ...frameParticipants.end.names])],
        finaliseImagePart,
        imageBudgetContext,
        inheritedStartFramePrompt !== undefined,
        (text, frame) => [
          ...requirementSentences(text, requirementChecks),
          ...(heldFacts && frame !== "endFrameEditPrompt"
            ? frame === "startFramePrompt"
              ? sentencesCarrying(text, heldFacts.start, frameParticipants.start.names)
              : sentencesCarrying(text, heldFacts.end, frameParticipants.end.names)
            : []),
        ],
      );
      const imageResult = skipImage
        ? null
        : await executeArtifact<ImagePart>({
            artifact: `${draft.id}.image_prompt`,
            scope: draft.id,
            correlationId: context.correlationId,
            promptVersion: PROMPT_VERSIONS.imagePrompt,
            builderVersion: BUILDER_VERSION,
            provider,
            onExecution: context.onExecution,
            llm: gatedImageCall(
              provider,
              IMAGE_PROMPT_SYSTEM +
                " Depict only the current scene's stated action. Audience and tone do not authorize extra events, people or wardrobe changes. " +
                wardrobeChangeDirective(wardrobe) +
                VISIBLE_RESULT_DIRECTIVE +
                revealDirective(currentWardrobe) +
                imagePromptDirective(imagePromptFamily) +
                seamDirective(project) +
                castSystemDirective(sceneCast, true) +
                " Follow only this scene's action and its per-frame visibility and wardrobe contract. Do not advance to future events. " +
                seatDirectiveFor(draft) +
                sceneRequirementsDirective(context.contract) +
                concisePromptDirective(imageFamily, "image", 0, imageBudgetContext) +
                (editsCarriedFrame
                  ? editSource === "own_start" ? OWN_START_EDIT_DIRECTIVE : CARRIED_FRAME_EDIT_DIRECTIVE
                  : " Return only creation prompts; do not return endFrameEditPrompt."),
              user,
              gate,
              gated,
              frameBudget,
              editsCarriedFrame,
              inheritedStartFramePrompt,
            ),
            // A prompt the model wrote and the gate had to patch is neither its
            // work nor the builder's, and a run that needed patching is a run
            // whose model is not doing the job.
            outcome: (written) => {
              const unstated = heldFacts !== undefined && (
                missingFacts(written.endFramePrompt, heldFacts.end, frameParticipants.end.names).length > 0 ||
                (inheritedStartFramePrompt === undefined &&
                  missingFacts(written.startFramePrompt, heldFacts.start, frameParticipants.start.names).length > 0));
              const repaired = [...gated.repaired, ...(unstated ? ["state_missing_in_prompt"] : [])];
              const parts = [
                ...(repaired.length ? [`repaired=${repaired.join(",")}`] : []),
                ...(gated.unresolved.length ? [`unresolved=${gated.unresolved.join(",")}`] : []),
                ...(gated.requirements.length ? [`requirements=${gated.requirements.join(",")}`] : []),
                ...(gated.trimmed ? ["trimmed=over_budget"] : []),
              ];
              const mode = editsCarriedFrame
                ? editSource === "own_start" ? "end_frame=start_frame_edit" : "end_frame=carried_frame_edit"
                : undefined;
              if (!parts.length) return mode ? { detail: mode } : {};
              return {
                source: "hybrid" as const,
                detail: [...(mode ? [mode] : []), ...parts].join("; "),
                // Trimming alone is routine and says nothing against the model;
                // a gate finding is what marks the run degraded.
                ...(gated.codes.length || gated.unresolved.length ? { fallbackReason: "invalid_set" as const } : {}),
              };
            },
            fallback: () => imagePart,
          });
      if (gated.codes.length) {
        logEvent("prompt.gate", {
          scene: draft.id,
          kind: "image",
          codes: gated.codes,
          unresolved: gated.unresolved,
          ...(gated.requirements.length ? { requirements: gated.requirements } : {}),
        });
      }
      // The deterministic builder is a template, not an author: it can keep the
      // card's own words but cannot turn an indirect description into a
      // concrete one. On explicit work that is a visible downgrade, so it is
      // reported rather than absorbed.
      if (imageResult?.execution.source === "deterministic" && gate.explicit) {
        logEvent("prompt.explicit_fallback", {
          scene: draft.id,
          reason: imageResult.execution.fallbackReason ?? "unknown",
        });
      }
      if (imageResult && imageResult.execution.source !== "deterministic") {
        imagePart = finaliseImagePart(imageResult.value);
      }
      videoContext.startFrame = imagePart.startFramePrompt;
      videoContext.endFrame = imagePart.endFramePrompt;

      const videoResult = noVideoCall
        ? null
        : await executeArtifact<VideoPart>({
            artifact: `${draft.id}.video_prompt`,
            scope: draft.id,
            correlationId: context.correlationId,
            promptVersion: PROMPT_VERSIONS.videoPrompt,
            builderVersion: BUILDER_VERSION,
            provider,
            onExecution: context.onExecution,
            llm: gatedVideoCall(
              provider,
              videoPromptSystem(project.segmentSeconds) +
                " Depict only the current scene's stated action; never borrow events from later scenes. " +
                videoPromptDirective(videoFamily, {
                  segmentSeconds: project.segmentSeconds,
                  nativeAudio: hasNativeAudio(videoFamily),
                }) +
                (inheritsOpening ? inheritedOpeningDirective(shownPreviousEnd) : "") +
                videoCastDirective(
                  sceneCast,
                  videoFamily,
                  story.map((person) => person.name).filter((name) =>
                    [...frameParticipants.start.names, ...frameParticipants.end.names].includes(name)),
                ) +
                " Current scene action, frame visibility and wardrobe override stylistic suggestions. " +
                seatDirectiveFor(draft) +
                sceneRequirementsDirective(context.contract) +
                concisePromptDirective(videoFamily, "video", project.segmentSeconds, videoBudget),
              JSON.stringify({
                ...userContext,
                keyframes: {
                  start: inheritsOpening ? shownPreviousEnd : imagePart.startFramePrompt,
                  end: imagePart.endFramePrompt,
                  instruction:
                    "These are the established endpoints for this clip. Preserve their people, " +
                    "roles and spatial relationships. Describe only the changes connecting them; " +
                    "do not invent a different opening pose or silently swap participants.",
                },
              }),
              draft,
              clipBudget(
                videoFamily,
                draft.trimAtEndSeconds ?? draft.targetDurationSeconds,
                (part) => withCastEnforcedVideo(part, sceneCast, plans, wardrobe),
                videoBudget,
                videoContext,
              ),
              gatedVideo,
              videoContext,
            ),
            outcome: () => {
              const notes = [
                ...(gatedVideo.initial.length ? [`found=${gatedVideo.initial.join(",")}`] : []),
                ...(gatedVideo.salvaged.length ? [`salvaged=${gatedVideo.salvaged.join(",")}`] : []),
                ...(gatedVideo.unresolved.length ? [`unresolved=${gatedVideo.unresolved.length} prompt contract warnings`] : []),
              ];
              return notes.length
                ? {
                    source: "hybrid" as const, detail: notes.join("; "),
                    ...(gatedVideo.unresolved.length ? { fallbackReason: "invalid_set" as const } : {}),
                  }
                : {};
            },
            fallback: () => videoPart,
          });
      if (videoResult && videoResult.execution.source !== "deterministic") {
        videoPart = withCastEnforcedVideo(
          normaliseVideoResult(videoResult.value, draft, videoFamily),
          sceneCast,
          plans,
          wardrobe,
        );
      }
      if (deferVideo) {
        context.onExecution?.(
          composeExecution({
            artifact: `${draft.id}.video_prompt`,
            scope: draft.id,
            correlationId: context.correlationId,
            builderVersion: BUILDER_VERSION,
            source: "deterministic",
            detail: "deferred: this project does not render video",
            startedAt: new Date(),
          }),
        );
      }
    }

    if (!skipImage && isFiboFamily(imageFamily)) {
      const vgl = await writeFiboPrompts({
        start: fiboPromptText(imagePart.startFramePrompt),
        end: imagePart.endFramePrompt,
        sceneId: draft.id,
        provider,
        onExecution: context.onExecution,
        correlationId: context.correlationId,
        participants: sceneCast.map((character) => character.name),
      });
      imagePart = { ...imagePart, startFramePrompt: vgl.start, endFramePrompt: vgl.end };
      const caption = parseFiboPrompt(vgl.end);
      if (caption && imagePart.endFrameEditPrompt) {
        imagePart.endFrameEditPrompt = serialiseFiboPrompt({
          structured_caption: fiboCaptionOf(caption),
          edit_instruction: imagePart.endFrameEditPrompt,
        });
      }
    }
    if (inheritedStartFramePrompt !== undefined) {
      imagePart.startFramePrompt = inheritedStartFramePrompt;
    }
    if (!skipImage && !editsCarriedFrame) delete imagePart.endFrameEditPrompt;
    const validation: ImageGateContext = {
      scene: draft, participants: sceneCast.map((person) => person.name),
      frameParticipants, knownParticipants: knownNames, wardrobeByPerson: currentWardrobe,
      explicit: false, inheritsOpening, identities,
      ...(heldFacts ? { stateFacts: heldFacts } : {}),
      ...(requirementChecks.length ? { requirements: requirementChecks } : {}),
      ...(imageCeiling.warnWords
        ? { encoderWords: imageCeiling.warnWords, ...encoderTokenFields(imageTarget.textEncoder) }
        : {}),
    };
    const warnings = skipImage ? [] : [
      ...imagePromptWarnings(imagePart.startFramePrompt, "start", validation),
      ...imagePromptWarnings(imagePart.endFramePrompt, "end", validation),
      ...(imagePart.endFrameEditPrompt
        ? imagePromptWarnings(imagePart.endFrameEditPrompt, "end", validation, "edit").map((message) => `edit: ${message}`) : []),
    ];
    const videoWarnings = noVideoCall ? [] :
      gateVideoPrompt(videoPart.videoPromptSegment, {
        ...videoContext, startFrame: imagePart.startFramePrompt, endFrame: imagePart.endFramePrompt,
      }).map((warning) => `video: ${warning}`);

    scenes.push({
      ...draft,
      charactersPresent: sceneCast.map((c) => c.name),
      prompts: {
        ...imagePart,
        ...videoPart,
        promptWarnings: [...new Set([
          ...(carried?.promptWarnings ?? []).filter((warning) =>
            warning.startsWith("video:") ? noVideoCall : skipImage),
          ...warnings,
          ...videoWarnings,
        ])],
        // The stamp records which family the clip prompt was written for, so a
        // pass that did not run must keep the stamp it already had. Restamping
        // it here would clear the staleness warning without rewriting anything.
        videoPromptFamily: skipVideo
          ? carried?.videoPromptFamily
          : deferVideo
            ? DEFERRED_VIDEO_PROMPT
            : videoFamily,
        // The same rule for the keyframe prompts: what they were written for
        // and the ceiling they were sized under. Unpinned writes no family,
        // and a model that reads long prompts sets no ceiling.
        ...imageStamps(skipImage ? carried : {
          imagePromptFamily: imagePromptFamily === "unknown" ? undefined : imagePromptFamily,
          imagePromptCeiling: imageCeiling.budgetWords,
        }),
      },
    });
    for (const execution of made.splice(0)) {
      const pass = (["image", "video"] as const).find((name) => execution.artifact.endsWith(`.${name}_prompt`));
      if (pass) execution.written = promptsKey(pass, scenes.at(-1)!.prompts);
    }
    previousEndFramePrompt = imagePart.endFramePrompt;
  }
  return scenes;
}

type ImagePart = z.infer<typeof imagePartSchema>;
type VideoPart = z.infer<typeof videoPartSchema>;

/** Both frames' findings, deduplicated: a fault in either is a fault in the pair. */
function gateFindings(
  part: ImagePart,
  gate: ImageGateContext,
  editing = false,
  inheritedStartFramePrompt?: string,
): PromptGateCode[] {
  // The edit keeps the frame it is given, which already holds the people, the
  // place and the seating; asking its few words to restate them would rewrite it.
  const editGate = editGateContext(gate);
  return [
    ...new Set([
      ...(inheritedStartFramePrompt === undefined
        ? gateImagePrompt(part.startFramePrompt, "start", gate)
        : []),
      ...gateImagePrompt(part.endFramePrompt, "end", gate),
      ...(editing
        ? [
            ...gateImagePrompt(part.endFrameEditPrompt ?? "", "end", editGate),
            ...(/^Edit the supplied reference frame\b/i.test(part.endFrameEditPrompt ?? "")
              ? [] : ["prompt_blank" as const]),
          ]
        : []),
      ...gateFramePair(part.startFramePrompt, part.endFramePrompt, {
        clipCarriesArrivals: gate.clipCarriesArrivals ?? true,
        expected: gate.frameParticipants,
      }),
    ]),
  ];
}

/**
 * The requirements a finished pair leaves out or contradicts, once each. The
 * inherited opening is not this scene's to change, so it is not asked.
 */
function requirementFindings(
  part: ImagePart,
  gate: ImageGateContext,
  inheritedStartFramePrompt?: string,
): RequirementDrop[] {
  if (!gate.requirements?.length) return [];
  const found = new Map<string, RequirementDrop>();
  const frames = inheritedStartFramePrompt === undefined
    ? [part.startFramePrompt, part.endFramePrompt]
    : [part.endFramePrompt];
  for (const text of frames) {
    for (const dropped of requirementDrops(text, gate.requirements)) {
      // A contradiction outranks an omission in the other frame: it is the one a repair cannot fix.
      if (!found.has(dropped.id) || dropped.reason === "contradicted") found.set(dropped.id, dropped);
    }
  }
  return [...found.values()];
}

/** Everyone either frame of the pair shows without describing. */
function undescribedInPart(part: ImagePart, gate: ImageGateContext, inheritedStartFramePrompt?: string): string[] {
  return [...new Set([
    ...(inheritedStartFramePrompt === undefined ? undescribedInFrame(part.startFramePrompt, "start", gate) : []),
    ...undescribedInFrame(part.endFramePrompt, "end", gate),
  ])];
}

const hardCount = (drops: readonly RequirementDrop[]) => drops.filter((d) => d.strength === "hard").length;

function repairPart(
  part: ImagePart,
  gate: ImageGateContext,
  editing = false,
  inheritedStartFramePrompt?: string,
  prepare: (part: ImagePart) => ImagePart = (p) => p,
): ImagePart {
  const start = gateImagePrompt(part.startFramePrompt, "start", gate);
  const end = gateImagePrompt(part.endFramePrompt, "end", gate);
  let startFramePrompt = inheritedStartFramePrompt ??
    (start.length ? repairImagePrompt(part.startFramePrompt, "start", start, gate) : part.startFramePrompt);
  let endFramePrompt = end.length
    ? repairImagePrompt(part.endFramePrompt, "end", end, gate)
    : part.endFramePrompt;
  // Read from the finished frame, which carries the setting and cast text the
  // composer adds, so nothing those already state is appended a second time.
  if (gate.requirements?.length) {
    const finished = prepare({ ...part, startFramePrompt, endFramePrompt });
    if (inheritedStartFramePrompt === undefined) {
      startFramePrompt = withRequirementClauses(
        startFramePrompt, requirementDrops(finished.startFramePrompt, gate.requirements));
    }
    endFramePrompt = withRequirementClauses(
      endFramePrompt, requirementDrops(finished.endFramePrompt, gate.requirements));
  }
  // A garment the model invented for a participant cannot be argued away in
  // the positive prompt, where naming it at all embeds it. The negative is the
  // only place "not this" means anything.
  //
  // Read from what the model wrote, not from the repair: the repair takes the
  // garment back out of the positive prompt, and an exclusion derived from the
  // repaired text would therefore always be empty. It has to come from the
  // sentence that was wrong.
  const invented = [
    ...new Set([
      ...inventedGarments(part.startFramePrompt, gate.establishedWardrobe?.start, garmentScope(gate, "start")),
      ...inventedGarments(part.endFramePrompt, gate.establishedWardrobe?.end, garmentScope(gate, "end")),
    ]),
  ];
  return {
    startFramePrompt,
    endFramePrompt,
    ...(editing ? {
      endFrameEditPrompt: gateImagePrompt(part.endFrameEditPrompt ?? "", "end", editGateContext(gate)).length ||
        !/^Edit the supplied reference frame\b/i.test(part.endFrameEditPrompt ?? "")
        ? buildCarriedFrameEditPrompt(endFramePrompt, gate.wardrobeChange)
        : part.endFrameEditPrompt,
    } : {}),
    imageNegativePrompt: invented.length
      ? `${part.imageNegativePrompt}, ${invented.join(", ")}`
      : part.imageNegativePrompt,
  };
}

/**
 * The garments this scene genuinely establishes for the people in it.
 *
 * An outfit somebody chose is legitimate in any scene. An outfit the model
 * invented for a participant in a sex act is the failure — it is appended last,
 * outranks the act, and produced a man in black silk trousers performing oral
 * sex. This is what tells the two apart.
 *
 * The visual bible counts, and leaving it out was the whole bug. Only pinned
 * cast have a wardrobe field, so everybody else — a husband, a waiter, anyone
 * the story invented rather than the library — had no authorised clothing at
 * all, and every garment written for them read as invented. Live, that rewrote
 * a fully dressed husband to "naked" in nine consecutive scenes and stripped a
 * waiter's uniform the moment he walked through the door. Clothes come off here
 * by wardrobe change, which is explicit and per scene; anything else is the
 * model's invention and still goes.
 */
export function establishedGarments(
  cast: Record<string, string> | undefined,
  others: Record<string, string> | undefined,
  sceneCast: readonly Character[],
  bible: readonly { description: string }[] | undefined,
): string {
  const inScene = new Set(sceneCast.map((c) => c.id));
  const worn = Object.entries(cast ?? {})
    .filter(([id]) => inScene.has(id))
    .map(([, outfit]) => outfit);
  return [...worn, ...Object.values(others ?? {}), ...(bible ?? []).map((c) => c.description)]
    .join(" ")
    .toLocaleLowerCase();
}

type ImageBudget = {
  prepare: (part: ImagePart) => ImagePart;
  exceeds: (part: ImagePart) => boolean;
  /** Shortens what the model wrote, never what is appended after it. */
  fit: (part: ImagePart) => ImagePart;
  /** Words each frame prompt may use once the automatic text is counted. */
  bodyWords: (part: ImagePart) => number;
};

/** Below this the model has too little room to describe anyone at all. */
const MIN_FRAME_WORDS = 45;

/** The gate repair's restatement of the card, the first thing a trim gives up. */
const RESTATEMENT = /^Shown at the (?:first|last) instant of this action:/;
/** Light and look: the least a frame loses by, after the clothing it repeats. */
const LIGHT_AND_LOOK =
  /\b(?:light(?:s|ing)?|lit|glow(?:s|ing)?|shadows?|highlights?|colou?r temperature|palette|contrast|grain|bokeh|depth of field|mood|style)\b/i;

/**
 * What a trim keeps when every sentence cannot stay: bodies and contact, then
 * the set, then light. A sentence about someone in the light is about them.
 */
const trimRank = (sentence: string): number =>
  LIGHT_AND_LOOK.test(sentence) && !/\b(?:he|she|they|his|her|their|hands?|wrists?|arms?)\b/i.test(sentence)
    ? 2
    : imageConstraintSentences(sentence).length ? 0 : 1;

/** The most words one finished frame prompt may run to. */
function imageWordLimit(family: ModelFamily, budget: BudgetContext, text: string): number {
  return wordBudget(family, "image", 0, {
    ...budget,
    // Only an unknown card count may be supplied by the answer itself.
    people: budget.people ? budget.people : (statedHeadcount(text) ?? 0),
  });
}

/**
 * The image word ceiling, applied to what the model can actually control.
 *
 * The ceiling counts the look, cast sheet and wardrobe text appended after the
 * model's answer, which the model never sees. Failing a scene for being over it
 * threw away a model-authored prompt and substituted the template — which is
 * three times longer, because it carries the whole scene card. So the overflow
 * is trimmed from the end of the model's own prompt instead, where the
 * directive already tells it the optional detail lives.
 */
function imageBudget(
  family: ModelFamily,
  participants: readonly string[],
  finalise: (part: ImagePart) => ImagePart,
  budget: BudgetContext,
  immutableStart = false,
  /** Sentences carrying an approved requirement or the physical state, which a trim keeps. */
  protect: (text: string, frame: "startFramePrompt" | "endFramePrompt" | "endFrameEditPrompt") => string[] = () => [],
): ImageBudget {
  const frames = (["startFramePrompt", "endFramePrompt", "endFrameEditPrompt"] as const)
    .filter((frame) => !immutableStart || frame !== "startFramePrompt");
  const ceilingFor = (text: string) => imageWordLimit(family, budget, text);
  const room = (part: ImagePart, frame: (typeof frames)[number]) => {
    const final = finalise(part)[frame] ?? "";
    const appended = countWords(final) - countWords(part[frame] ?? "");
    return Math.max(MIN_FRAME_WORDS, ceilingFor(final) - Math.max(0, appended));
  };
  return {
    prepare: finalise,
    exceeds: (part) => {
      const final = finalise(part);
      return frames.some((frame) => countWords(final[frame] ?? "") > ceilingFor(final[frame] ?? ""));
    },
    bodyWords: (part) => Math.min(...frames.map((frame) => room(part, frame))),
    fit: (part) => {
      const fitted = { ...part };
      for (const frame of frames) {
        const limit = room(part, frame);
        const text = part[frame];
        if (!text || countWords(text) <= limit) continue;
        // What describes each person stays, whatever it costs: a prompt over its
        // limit loses its end, and one without the sentence saying she is
        // handcuffed renders her free. Failing that, the first sentence naming
        // them, or the cast sheet appended for people the prompt names goes too.
        const sentences = splitSentences(text);
        const written = sentences.filter((sentence) => !RESTATEMENT.test(sentence));
        const named = participants.flatMap((name) => {
          const describing = [written, sentences]
            .map((from) => describingSentences(from, name, participants))
            .find((found) => found.length);
          return describing ?? sentences.find((s) =>
            s.toLowerCase().includes(name.trim().toLowerCase())) ?? [];
        });
        const edit = frame === "endFrameEditPrompt" ? sentences.filter((sentence) =>
          /\b(?:preserve|keep|unchanged|identity references)\b/i.test(sentence),
        ) : [];
        // The repair's restatement of the card goes first: it is the last resort,
        // and the frame already says what it shows — unless it is all there is
        // on someone.
        const source = written.length < sentences.length
          ? sentences.filter((sentence) => !RESTATEMENT.test(sentence) || named.includes(sentence)).join(" ")
          : text;
        let next = trimToBudget(source, limit, 1, [
          ...named,
          ...imageConstraintSentences(source),
          ...protect(source, frame),
          ...edit,
        ], trimRank);
        // Every sentence about a body, a hand or a side is a constraint, so in a
        // frame of people nearly all of them are, and the trim above can remove
        // nothing: live prompts shipped at 488 and 523 words, recorded as
        // trimmed and still over, and Krea dropped their last hundred. What
        // must survive is the framing, what describes each person, the
        // headcount and the approved requirements.
        if (countWords(next) > limit) {
          next = trimToBudget(source, limit, 1, [
            ...named,
            ...sentences.filter((sentence) => HEADCOUNT_SENTENCE.test(sentence)),
            ...protect(source, frame),
            ...edit,
          ], trimRank);
        }
        fitted[frame] = next;
      }
      return fitted;
    },
  };
}

/**
 * The image call with the acceptance gate around it.
 *
 * A schema-valid answer is not a usable one: three non-empty strings satisfy
 * the contract whether or not they describe the scene. When the gate rejects
 * the answer the model is told exactly what it left out and gets one retry —
 * cheaper than a wrong render and far cheaper than a wrong batch. If the retry
 * is no better, the card's own concrete wording is put back deterministically
 * and the execution says so, because silently shipping the coy version is the
 * one outcome with no evidence in it.
 */
function gatedImageCall(
  provider: PlanningProvider,
  system: string,
  user: string,
  gate: ImageGateContext,
  gated: {
    codes: PromptGateCode[];
    repaired: PromptGateCode[];
    unresolved: PromptGateCode[];
    trimmed: boolean;
    requirements: string[];
  },
  budget: ImageBudget,
  editing: boolean,
  inheritedStartFramePrompt?: string,
): () => Promise<ProviderResult<ImagePart>> {
  return async () => {
    // Recorded as a repair, not done silently: a widened frame is a change to
    // the shot plan a person may want to look at.
    let widened = false;
    const held = (text: string, frame: "start" | "end") => {
      const out = withFramingFloor(text, frame, gate);
      if (out !== text) widened = true;
      return out;
    };
    const markWidened = (wasWidened: boolean) => {
      if (wasWidened && !gated.repaired.includes("framing_too_tight")) {
        gated.repaired = [...gated.repaired, "framing_too_tight"];
      }
    };
    // The act guard is the repair's sentence, never the model's: one it writes
    // is copied from a prompt it was shown, and it comes out here so the
    // repair alone decides where it belongs. The inherited opening is put
    // back verbatim afterwards, because seam detection compares it exactly.
    const withOpening = (raw: ImagePart): ImagePart => {
      // A frame too tight for its people is widened here, before the gate, so
      // it does not spend the one retry on a shot plan the model will follow again.
      const start = withoutActGuard(raw.startFramePrompt);
      const part: ImagePart = {
        ...raw,
        startFramePrompt: inheritedStartFramePrompt === undefined ? held(start, "start") : start,
        endFramePrompt: held(withoutActGuard(raw.endFramePrompt), "end"),
        ...(raw.endFrameEditPrompt !== undefined
          ? { endFrameEditPrompt: held(withoutActGuard(raw.endFrameEditPrompt), "end") }
          : {}),
      };
      return inheritedStartFramePrompt === undefined
        ? part
        : { ...part, startFramePrompt: inheritedStartFramePrompt };
    };
    const bodyDirective = (part: ImagePart) =>
      ` The text you author in each frame field may use at most ${budget.bodyWords(part)} words; ` +
      "the remainder of the total ceiling is reserved for automatic setting, look, appearance " +
      "and wardrobe additions. Describe each supplied character inline as required; its full " +
      "appearance is appended only as a fallback when that inline description is missing.";
    const initial = await providerCall(provider, system + bodyDirective({
      startFramePrompt: "", endFramePrompt: "", imageNegativePrompt: "",
    }), user, imagePartSchema, {
      systemPromptScope: "render_prompts",
    })();
    if (!initial.ok) return initial;
    widened = false;
    const first = { ...initial, value: withOpening(initial.value) };
    const firstWidened = widened;
    const codes = gateFindings(budget.prepare(first.value), gate, editing, inheritedStartFramePrompt);
    if (!codes.length && !budget.exceeds(first.value)) {
      markWidened(firstWidened);
      return first;
    }

    let best = first;
    let bestWidened = firstWidened;
    const firstDropped = requirementFindings(budget.prepare(first.value), gate, inheritedStartFramePrompt);
    let bestHard = hardCount(firstDropped);
    let bestCodes = codes.length;
    const retried = await providerCall(
      provider,
      system +
        (codes.length
          ? gateRepairDirective(codes, gate, firstDropped,
              undescribedInPart(budget.prepare(first.value), gate, inheritedStartFramePrompt))
          : "") +
        (budget.exceeds(first.value) ? SHORTEN_PROMPT_DIRECTIVE : "") +
        bodyDirective(first.value),
      `${user}\nPrevious answer to rewrite:\n${JSON.stringify(first.value)}`,
      imagePartSchema,
      { systemPromptScope: "render_prompts" },
    )();
    if (retried.ok) {
      widened = false;
      const retry = { ...retried, value: withOpening(retried.value) };
      const retryWidened = widened;
      const retryCodes = gateFindings(budget.prepare(retry.value), gate, editing, inheritedStartFramePrompt);
      if (!retryCodes.length && !budget.exceeds(retry.value)) {
        markWidened(retryWidened);
        return retry;
      }
      // A hard requirement kept outranks any number of other findings: those
      // the repair can often fix, a dropped requirement it may not.
      const retryHard = hardCount(requirementFindings(budget.prepare(retry.value), gate, inheritedStartFramePrompt));
      if (retryHard < bestHard || (retryHard === bestHard && retryCodes.length <= bestCodes)) {
        best = retry;
        bestWidened = retryWidened;
        bestHard = retryHard;
        bestCodes = retryCodes.length;
      }
    }

    gated.codes = gateFindings(budget.prepare(best.value), gate, editing, inheritedStartFramePrompt);
    let repaired = repairPart(best.value, gate, editing, inheritedStartFramePrompt, budget.prepare);
    if (budget.exceeds(repaired)) {
      repaired = budget.fit(repaired);
      gated.trimmed = true;
    }
    // What the repair fixed and what is still wrong are different facts: the
    // first says the model needed help, the second says the prompt still has a
    // defect a person should look at.
    gated.unresolved = gateFindings(budget.prepare(repaired), gate, editing, inheritedStartFramePrompt);
    if (budget.exceeds(repaired)) gated.unresolved.push("over_budget");
    gated.repaired = gated.codes.filter((code) => !gated.unresolved.includes(code));
    gated.requirements = requirementFindings(budget.prepare(repaired), gate, inheritedStartFramePrompt)
      .map((dropped) => dropped.id);
    markWidened(bestWidened);
    return { ...best, value: repaired };
  };
}

/**
 * Who the clip is about, and how much of their appearance to restate.
 *
 * Story characters are named alongside the library cast: Ref2VA binds each
 * person by name and an identifying phrase, and pointing it only at "the
 * supplied cast" left a visual-bible character — the lead of a live project —
 * with no phrase at all, so his skin tone reached the clip prompt by chance.
 *
 * The phrase is capped. Asked for "one short identifying phrase", the model
 * restated hair, build and clothing in 20 to 40 words per person — the
 * reference images already carry all of that — and a five-person clip spent a
 * third of its 600-word budget on appearance instead of action and dialogue.
 */
function videoCastDirective(
  cast: readonly Character[],
  family: ModelFamily,
  storyNames: readonly string[] = [],
): string {
  const names = [...cast.map((c) => c.name), ...storyNames].join(", ");
  return (
    (names ? ` The established cast is ${names}. Keep these names and roles unchanged.` : "") +
    (family === "minimax_ref2va"
      ? " Bind each referenced character by name and one identifying phrase of at most eight " +
        "words, taken from the supplied cast or their visualBible entry and including their skin " +
        "tone or ethnicity where it is given — for example \"Leroy, the heavyset Black man in his " +
        "fifties\". Give it once, the first time they appear. The reference images carry the rest " +
        "of their appearance, so do not restate hair, build, face or clothing."
      : " The start frame already establishes appearance: do not repeat full physical or wardrobe descriptions.") +
    " Describe a newly arriving person only as needed to distinguish them from people already in frame."
  );
}

/** What the clip call produced that the project cannot use as it stands. */
type ClipSalvage = {
  /** Faults found in the model's first answer. */
  initial: string[];
  /** What was done to the answer that was kept. */
  salvaged: string[];
  unresolved: string[];
};

type ClipBudget = {
  exceeds: (part: VideoPart) => boolean;
  /** Visual words the model's own prompt may use once appended text is counted. */
  bodyWords: (part: VideoPart) => number;
  fit: (part: VideoPart) => VideoPart;
};

/** Below this a clip prompt cannot hold a movement and a camera. */
const MIN_CLIP_WORDS = 30;

/**
 * The clip word ceiling, applied to what the model controls.
 *
 * Same reasoning as the image side: the ceiling counts text appended after the
 * model's answer, and the fallback for failing it was the scene card's raw
 * action, which ran 133–198 words against a 140-word ceiling — worse than the
 * overrun it replaced. Spoken lines are not counted, as in the ceiling itself.
 */
function clipBudget(
  family: ModelFamily,
  seconds: number,
  finalise: (part: VideoPart) => VideoPart,
  budget: BudgetContext,
  context: VideoGateContext,
): ClipBudget {
  const limit = wordBudget(family, "video", seconds, budget);
  const lines = context.scene.dialogue;
  const visual = (text: string) => visualWordCount(text, lines);
  const finalWords = (part: VideoPart) => visual(finalise(part).videoPromptSegment);
  const bodyWords = (part: VideoPart) =>
    Math.max(
      MIN_CLIP_WORDS,
      limit - Math.max(0, finalWords(part) - visual(part.videoPromptSegment)),
    );
  return {
    exceeds: (part) => finalWords(part) > limit,
    bodyWords,
    fit: (part) => {
      const text = part.videoPromptSegment;
      const room = bodyWords(part);
      if (visual(text) <= room) return part;
      // Speech is excluded from the ceiling but not from the trimmer's count.
      const speech = countWords(text) - visual(text);
      return {
        ...part,
        videoPromptSegment: trimToBudget(text, room + speech, 0, essentialVideoSentences(text, context)),
      };
    },
  };
}

/** Spoken lines the prompt no longer carries, with who says them. */
function droppedLines(text: string, dialogue: SceneDraft["dialogue"]) {
  return (dialogue ?? []).filter((entry) => missingDialogue(text, [entry]).length > 0);
}

/**
 * The clip call, with the acceptance checks around it.
 *
 * A prompt that is over the ceiling or has lost a spoken line gets one retry
 * that says which. If it is still wrong it is repaired rather than replaced:
 * the overrun is trimmed from the end and any missing line is put back word for
 * word. Replacing it with the scene card's own action text lost the model's
 * work, ignored the ceiling it had just failed, and on a 9B model happened on
 * every scene of a 17-scene run.
 */
function gatedVideoCall(
  provider: PlanningProvider,
  system: string,
  user: string,
  draft: SceneDraft,
  budget: ClipBudget,
  salvage: ClipSalvage,
  context: VideoGateContext,
): () => Promise<ProviderResult<VideoPart>> {
  const faults = (part: VideoPart) => [
    ...(budget.exceeds(part) ? ["over_budget"] : []),
    ...(droppedLines(part.videoPromptSegment, draft.dialogue).length ? ["dialogue_dropped"] : []),
    ...(gateVideoPrompt(part.videoPromptSegment, context).some((warning) =>
      !warning.startsWith("Missing dialogue") && !isAdvisoryVideoWarning(warning)) ? ["semantic_contract"] : []),
  ];
  return async () => {
    // A pronoun-introduced card line is named before the check, so the one
    // retry is not spent on attribution the card already settles.
    const named = <T extends { ok: true; value: VideoPart }>(result: T): T => {
      const segment = nameUnattributedSpeakers(result.value.videoPromptSegment, context);
      if (segment === result.value.videoPromptSegment) return result;
      if (!salvage.salvaged.includes("speaker_named")) salvage.salvaged.push("speaker_named");
      return { ...result, value: { ...result.value, videoPromptSegment: segment } };
    };
    const raw = await providerCall(provider, system, user, videoPartSchema, {
      systemPromptScope: "render_prompts",
    })();
    if (!raw.ok) return raw;
    const first = named(raw);
    salvage.initial = faults(first.value);
    if (!salvage.initial.length) return first;

    const missing = droppedLines(first.value.videoPromptSegment, draft.dialogue);
    const retry = await providerCall(
      provider,
      system +
        SHORTEN_PROMPT_DIRECTIVE +
        videoGateRetryDirective(gateVideoPrompt(first.value.videoPromptSegment, context)) +
        ` The visual prose must be at most ${budget.bodyWords(first.value)} words; spoken lines are additional.` +
        (missing.length
          ? " Carry these spoken lines word for word: " +
            missing.map((entry) => `${entry.character}: "${entry.line}"`).join(" ")
          : ""),
      `${user}\nPrevious answer to rewrite:\n${JSON.stringify(first.value)}`,
      videoPartSchema,
      { systemPromptScope: "render_prompts" },
    )();
    let best = first;
    if (retry.ok) {
      const retried = named(retry);
      const retryFaults = faults(retried.value);
      if (!retryFaults.length) return retried;
      if (retryFaults.length <= salvage.initial.length) best = retried;
    }

    let value = best.value;
    if (budget.exceeds(value)) {
      value = budget.fit(value);
      salvage.salvaged.push("trimmed");
    }
    const lost = droppedLines(value.videoPromptSegment, draft.dialogue);
    if (lost.length) {
      const restored = lost.map((entry) => `${entry.character} says, "${entry.line.replace(/"/g, "'")}"`);
      value = { ...value, videoPromptSegment: `${value.videoPromptSegment.trimEnd()} ${restored.join(" ")}` };
      salvage.salvaged.push("dialogue_restored");
    }
    salvage.unresolved = faults(value);
    return { ...best, value };
  };
}

/**
 * Lint codes for the final prompt, recorded on the execution and in telemetry.
 *
 * Codes only, never prompt text: §13 forbids logging prompts, and a scene's
 * dialogue is exactly the sort of private content a log should not carry.
 */
function composerLint(
  text: string,
  family: ModelFamily,
  kind: "image" | "video",
  draft: SceneDraft,
  budget: BudgetContext,
): string[] {
  const seconds = draft.trimAtEndSeconds ?? draft.targetDurationSeconds;
  const findings = lintRendered(text, family, kind, kind === "image" ? 0 : seconds, budget, draft.dialogue);
  const codes = findings.map((f) => f.code as string);
  if (kind === "video") {
    codes.push(...lintDialogue(draft.dialogue ?? [], seconds, {
      mode: draft.dialogueMode,
      narrationText: draft.narrationText,
    }).map((finding) => finding.code));
  }
  if (kind === "video" && draft.dialogue?.length) {
    if (missingDialogue(text, draft.dialogue).length) codes.push("dialogue_dropped");
  }
  logEvent("prompt.composed", {
    scene: draft.id,
    family,
    kind,
    version: COMPOSER_VERSION,
    chars: text.length,
    lint: codes,
  });
  return codes;
}

/**
 * Hold a model-authored image prompt to the same contract as the deterministic
 * one, before enforcement appends the canonical suffixes.
 *
 * Framing-first is enforced whether or not the composer is on. A keyframe
 * prompt that opens on the person rather than the shot leaves the size to the
 * image model, and the seam check reads the size from the opening — a closing
 * prompt without one broke two continuous seams in a row and sent both
 * scenes' frames to be rendered from scratch instead of edited.
 */
function normaliseImageResult(
  part: ImagePart,
  project: Project,
  draft: SceneDraft,
  plans: CreativePlans | undefined,
  wardrobe: SceneWardrobe | undefined,
  family: ModelFamily,
): ImagePart {
  const spec = buildMediaPromptSpec(project, draft, plans, wardrobe);
  const endSpec = {
    ...spec,
    framing: deriveEndFraming(spec.framing, sceneCreativeSlice(plans, draft).shotPlan),
  };
  if (!config.flags.mediaPromptComposerV2) {
    return {
      ...part,
      startFramePrompt: withFramingFirst(part.startFramePrompt, spec.framing).text,
      endFramePrompt: withFramingFirst(part.endFramePrompt, endSpec.framing).text,
    };
  }
  return {
    ...part,
    startFramePrompt: normaliseImagePrompt(part.startFramePrompt, spec, family).text,
    endFramePrompt: normaliseImagePrompt(part.endFramePrompt, endSpec, family).text,
    ...(part.endFrameEditPrompt ? {
      endFrameEditPrompt: cleanPunctuation(dedupeSentences(part.endFrameEditPrompt)),
    } : {}),
  };
}

function normaliseVideoResult(
  part: VideoPart,
  draft: SceneDraft,
  family: ModelFamily,
): VideoPart {
  if (!config.flags.mediaPromptComposerV2) return part;
  const seconds = draft.trimAtEndSeconds ?? draft.targetDurationSeconds;
  return {
    ...part,
    videoPromptSegment: normaliseVideoPrompt(part.videoPromptSegment, family, seconds).text,
  };
}

/**
 * Re-append the look, the cast sheet and world-continuity constraints to
 * model-authored prompts.
 *
 * Each scene is rendered as an independent job, so a description the model
 * summarised away in scene 3 is a face that changes on screen. The same holds
 * for the project's style and tone: left to the model, they landed in some
 * scenes' prompts and not others, and the look drifted across the cut.
 * Appending the canonical text costs a few tokens and removes both failures.
 */
function withCastEnforced(
  part: ImagePart,
  cast: readonly Character[],
  plans: CreativePlans | undefined,
  project: Project,
  wardrobe: SceneWardrobe | undefined,
  draft: SceneDraft,
  family: ModelFamily,
  setting?: string,
  story: readonly StoryCharacter[] = [],
  /** Over this many words, clothing the prompt already states is not appended again. */
  limit: (text: string) => number = () => Infinity,
): ImagePart {
  const negative = castNegativeSuffix(cast, part.imageNegativePrompt);
  // Each frame is read for its own shot size: a scene can push from a medium
  // into a close-up, and only the tighter end needs the sheet trimming.
  const sheetFor = (prompt: string) => ({
    faceVisible: draft.subjectFaceVisible !== false,
    tightShot: isTightShot(prompt),
  });
  const selected = (frame: "start" | "end", prompt: string) => frameCast(draft, frame, prompt, cast);
  const otherOutfits = (frame: "start" | "end", prompt: string) => {
    const outfits = frame === "start" ? wardrobe?.othersStart : wardrobe?.othersEnd;
    const names = draft.frameVisibility?.[frame];
    return names === undefined ? othersInFrame(framePromptBody(prompt), outfits ?? {}) :
      Object.fromEntries(Object.entries(outfits ?? {}).filter(([name]) => names.includes(name)));
  };
  const enforced = (frame: "start" | "end", prompt: string) => {
    const located = placeLook(
      `${prompt}${settingSuffix(prompt, setting)}`,
      lookPromptSuffix(project, prompt, family),
      family,
    );
    const worn = frame === "start" ? wardrobe?.start : wardrobe?.end;
    return composeFrameCastWithin({
      body: located,
      cast: selected(frame, prompt),
      wardrobeAt: worn,
      options: sheetFor(prompt),
      story,
      visible: draft.frameVisibility?.[frame],
      others: otherOutfits(frame, prompt),
    }, limit);
  };
  return {
    ...part,
    startFramePrompt: enforced("start", part.startFramePrompt),
    endFramePrompt: enforced("end", part.endFramePrompt),
    imageNegativePrompt: normaliseNegative(`${part.imageNegativePrompt}${negative}`),
  };
}

function withCastEnforcedVideo(
  part: VideoPart,
  cast: readonly Character[],
  plans: CreativePlans | undefined,
  wardrobe: SceneWardrobe | undefined,
): VideoPart {
  const negative = castNegativeSuffix(cast, part.videoNegativePrompt);
  const change = wardrobeChangeClause(
    wardrobe?.within ?? [],
    cast,
    wardrobe?.start ?? {},
    wardrobe?.othersStart ?? {},
  );
  return {
    ...part,
    // The keyframe already carries the look; repeat only identity preservation.
    videoPromptSegment: `${part.videoPromptSegment}${castContinuityClause(cast, change) || change}`,
    videoNegativePrompt: normaliseNegative(`${part.videoNegativePrompt}${negative}`),
  };
}
