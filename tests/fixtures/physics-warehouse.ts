import { computeSegmentation } from "@/lib/duration";
import { buildCreativeBrief, buildVisualBible } from "@/lib/agents/mock-agents";
import type { VisualBible } from "@/lib/schemas/agents";
import type { CinematographyPlan } from "@/lib/schemas/canvas";
import { projectSchema, type Project } from "@/lib/schemas/project";
import type { PromptBudgetSettings } from "@/lib/schemas/prompt-budget-settings";
import {
  projectRecordSchema,
  sceneDraftSchema,
  type ProjectRecord,
  type Scene,
  type SceneDraft,
} from "@/lib/schemas/storyboard";

/**
 * A synthetic two-hander for the physical-plausibility baseline
 * (docs/build-specs/StoryForge-Physics-Plausibility-Build-Spec.md, Phase 0).
 *
 * Invented for these tests, and must never be replaced by anyone's real
 * project. It has what the pipeline loses: a person held to a fixed point with
 * her arms overhead, an object with one owner, one unbroken take, and a camera
 * line that places the lens by naming both people.
 */
export const WAREHOUSE_CONCEPT =
  "In a theatre company's prop warehouse, the escape artist Nadia rehearses with her wrists " +
  "handcuffed to an iron ring on a wooden post above her head. Her assistant Omar walks up and " +
  "offers to stop the rehearsal. The brass key stays in Nadia's waistcoat pocket throughout.";

export const PEOPLE = ["Nadia", "Omar"];

/**
 * Fixed here so nobody's saved prompt-length settings can move the baseline.
 *
 * 200 words for two people: tight enough that keeping every sentence about a body
 * does not fit, which is when the trim falls back to the first sentence naming each person.
 */
export const WAREHOUSE_BUDGETS: PromptBudgetSettings = {
  version: 1, imageWords: 150, wordsPerExtraPerson: 50, imageMaxWords: 500, videoWords: 250,
};

/**
 * One continuous take whose keyframes are drawn from text alone: the next scene
 * still opens on this scene's closing image, but gets an opening prompt of its own.
 */
export function warehouseProject(overrides: Partial<Project> = {}): Project {
  const segmentation = computeSegmentation(40);
  const now = "2026-12-21T00:00:00.000Z";
  return projectSchema.parse({
    id: "physics-warehouse",
    title: "The Last Rehearsal",
    concept: WAREHOUSE_CONCEPT,
    requestedDurationSeconds: 40,
    segmentSeconds: segmentation.segmentSeconds,
    segmentCount: segmentation.segmentCount,
    generatedDurationSeconds: segmentation.generatedDurationSeconds,
    finalTrimSeconds: segmentation.finalTrimSeconds,
    aspectRatio: "16:9",
    resolutionPreset: "standard",
    style: "cinematic",
    tone: "warm",
    audience: "general",
    creativeMode: "film_short",
    narrationRequired: false,
    dialogueRequired: false,
    musicRequired: false,
    sfxRequired: false,
    generationMode: "video_segments",
    sceneContinuity: "reuse_end_frame",
    endFrameReferences: false,
    imageModel: "krea2_turbo",
    modelStrategy: "auto",
    status: "draft",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

export function warehouseBible(project: Project): VisualBible {
  return {
    ...buildVisualBible(project),
    characters: [
      {
        name: "Nadia",
        description:
          "Woman in her thirties, light brown skin, slim build, black hair in a low bun. She wears " +
          "a dark green wool waistcoat with one front pocket, a white cotton shirt with the sleeves " +
          "buttoned at the wrists, black trousers and grey canvas shoes.",
      },
      {
        name: "Omar",
        description:
          "Man in his fifties, dark brown skin, stocky build, short grey hair. He wears a navy blue " +
          "canvas work jacket buttoned to the collar, tan trousers with a brown leather belt and " +
          "black rubber-soled boots.",
      },
    ],
  };
}

/** Eye level throughout, and it says so. */
export const EYE_LEVEL_PLAN =
  "STARTS WS \u2192 ENDS MWS, 40mm, eye level, three-quarter front, slow push-in as he stops in front of her.";

export function warehousePlan(projectId: string): CinematographyPlan {
  return {
    projectId,
    cameraLanguage: "One unbroken take.",
    lensAndFramingRules: ["40mm throughout."],
    movementRules: [],
    lightingRules: ["Warm key from the left."],
    sceneShotPlans: { "1": EYE_LEVEL_PLAN, "2": "STARTS MWS \u2192 ENDS MWS, 40mm, eye level, static hold." },
    transitionLanguage: ["Continuous"],
  };
}

const CARDS = [
  {
    title: "The Offer",
    sceneObjective: "Omar offers to stop the rehearsal.",
    storyBeat: "Omar walks up to Nadia and holds out both hands, offering to stop.",
    visualDescription:
      "Nadia stands against a wooden post in a prop warehouse, both arms stretched overhead, her " +
      "wrists handcuffed to an iron ring on the post. The brass key is in her waistcoat pocket.",
    actionDescription:
      "Nadia stands with her wrists handcuffed to the iron ring above her head. Omar walks up, " +
      "stops in front of her and holds out both open hands at chest height.",
    cameraMovement: "Slow push-in at eye level. No zoom, no arc, no Dutch roll.",
    frameVisibility: { start: ["Nadia"], end: PEOPLE },
  },
  {
    title: "The Refusal",
    sceneObjective: "Nadia refuses, and Omar accepts it.",
    storyBeat: "Nadia shakes her head. Omar lowers his hands.",
    visualDescription:
      "Nadia stays against the post with both arms stretched overhead in the handcuffs while Omar " +
      "stands in front of her. The brass key is still in her waistcoat pocket.",
    actionDescription:
      "Nadia shakes her head, her wrists still handcuffed to the ring. Omar lowers his hands to his sides.",
    cameraMovement: "Static, eye level.",
    frameVisibility: { start: PEOPLE, end: PEOPLE },
  },
];

export function warehouseDrafts(project: Project): SceneDraft[] {
  return CARDS.map((card, index) => sceneDraftSchema.parse({
    ...card,
    id: `${project.id}-scene-00${index + 1}`,
    projectId: project.id,
    sceneNumber: index + 1,
    startTimeSeconds: index * project.segmentSeconds,
    endTimeSeconds: (index + 1) * project.segmentSeconds,
    targetDurationSeconds: project.segmentSeconds,
    transitionIn: "Continuous",
    transitionOut: "Continuous",
    dialogueMode: "silent",
    status: "planned",
  }));
}

const HEADCOUNT = "Exactly two people are in frame: one standing free, one held to a post.";
/** Where the camera stands, said by naming both people. */
export const NAMED_CAMERA =
  "Medium wide shot, eye level, 40mm, three-quarter front from the side that is Nadia's left and Omar's right.";
export const PLAIN_CAMERA = "Medium wide shot, eye level, 40mm, three-quarter front.";

export const OMAR_SENTENCE =
  "Omar, a stocky man in his fifties with dark brown skin and short grey hair, stands at frame left " +
  "in a navy blue canvas work jacket, tan trousers and black boots, both open hands held out at " +
  "chest height with the palms turned up.";
/** The only sentence that says she is held, how, and to what. */
export const NADIA_SENTENCE =
  "Nadia, a slim woman in her thirties with light brown skin and black hair in a low bun, stands at " +
  "frame right with her back flat against a rough wooden post, both arms stretched straight overhead, " +
  "her wrists locked together in steel handcuffs that are fastened to a heavy iron ring bolted to the " +
  "post, both feet flat on the boards, her dark green wool waistcoat pulled taut over a white cotton " +
  "shirt, her chin raised and her eyes on his hands.";
export const KEY_SENTENCE = "The small brass key sits inside that waistcoat pocket.";
const SET =
  "Behind them, painted flats and folded canvas backdrops lean against tall timber shelves, and a " +
  "strip of worn white tape crosses the boards behind the post. Warm light from the left catches " +
  "dust in the air and leaves the far shelves in soft shadow.";

const closing = (camera: string) => [camera, HEADCOUNT, OMAR_SENTENCE, NADIA_SENTENCE, KEY_SENTENCE, SET].join(" ");

const OPENING =
  "Wide shot, eye level, 40mm. Exactly one person is in frame. Nadia, a slim woman in her thirties " +
  "with light brown skin and black hair in a low bun, stands against a wooden post with both arms " +
  "stretched overhead, her wrists handcuffed to an iron ring, in a dark green wool waistcoat, white " +
  "cotton shirt, black trousers and grey canvas shoes.";

const SETTLED =
  "Medium wide shot, eye level, 40mm. Exactly two people are in frame. Omar, a stocky man in his " +
  "fifties with dark brown skin, stands at frame left with his arms at his sides. Nadia, a slim woman " +
  "in her thirties with light brown skin, stands against the post with her wrists handcuffed to the " +
  "iron ring above her head.";

/** What the image writer returns for each scene, in order. The second opening is written afresh. */
export function warehouseImageAnswers(camera: string = NAMED_CAMERA) {
  return [
    { startFramePrompt: OPENING, endFramePrompt: closing(camera), imageNegativePrompt: "watermark" },
    { startFramePrompt: SETTLED, endFramePrompt: SETTLED, imageNegativePrompt: "watermark" },
  ];
}

export const WAREHOUSE_VIDEO_ANSWER = {
  videoPromptSegment:
    "Omar walks up and holds out both open hands. Nadia stays against the post, her wrists " +
    "handcuffed to the ring above her head. The camera pushes in slowly.",
  videoNegativePrompt: "flicker",
  promptQualityChecklist: [],
};

/**
 * The project after its keyframes rendered: scene 2 opens on the image scene 1
 * closed on, whatever its own opening prompt says.
 */
export function warehouseRecord(project: Project, scenes: Scene[], bible: VisualBible): ProjectRecord {
  const attempt = (scene: Scene, start: string, end: string, inherited: boolean) => [{
    id: `${scene.id}-attempt`, sceneId: scene.id, attemptNumber: 1,
    startImagePath: start, endImagePath: end,
    ...(inherited ? { startImageInherited: true } : {}),
    settingsIds: [], approved: false, createdAt: project.createdAt,
  }];
  return projectRecordSchema.parse({
    project,
    storyboard: { brief: buildCreativeBrief(project), visualBible: bible, scenes },
    attempts: {
      [scenes[0]!.id]: attempt(scenes[0]!, "one-start.png", "one-end.png", false),
      [scenes[1]!.id]: attempt(scenes[1]!, "one-end.png", "two-end.png", true),
    },
  });
}
