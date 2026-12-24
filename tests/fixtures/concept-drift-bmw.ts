import { createHash } from "node:crypto";
import type { ZodType, ZodTypeDef } from "zod";
import { computeSegmentation } from "@/lib/duration";
import type { GenerateOptions, PlanningProvider } from "@/lib/agents/llm/provider";
import { conceptContractSchema, type ConceptContract } from "@/lib/schemas/concept-contract";
import { projectSchema, type Project } from "@/lib/schemas/project";
import { sceneDraftSchema, sceneSchema, type Scene, type SceneDraft } from "@/lib/schemas/storyboard";
import type { WorldBible } from "@/lib/schemas/canvas";

/**
 * A synthetic concept for the Phase 0 concept-drift baseline
 * (docs/enhancement-assessment/storyforge assessment.md, F01/F02/F04/F08).
 *
 * Invented for these tests. It is deliberately not taken from, and must never
 * be replaced by, anyone's real project: the point is a neutral, reproducible
 * case with a vehicle identity, a parked location, an inside/outside relation
 * and a physical-state constraint that the pipeline can be watched carrying or
 * losing.
 */
export const BMW_CONCEPT =
  "A husband and wife sit inside their parked BMW in the parking area of a city park. " +
  "Passersby walk up to the car and chat with them through the open side window, and both " +
  "of them stay seated inside the car the whole time. The BMW is an ordinary fixed-roof " +
  "sedan; its roof, doors and pillars stay intact in every shot.";

export const REQUIREMENT_IDS = ["R01", "R02", "R03", "R04", "R05"] as const;
export type RequirementId = (typeof REQUIREMENT_IDS)[number];

/**
 * The concept's hard requirements, each with a keyword proxy.
 *
 * A proxy, not an entailment check: absence of the evidence proves the
 * requirement did not reach the text, presence does not prove the text honours
 * it. The baseline only relies on absence.
 */
export const REQUIREMENTS: Record<RequirementId, { statement: string; evidence: RegExp }> = {
  R01: { statement: "The car is a BMW.", evidence: /\bBMW\b/ },
  R02: { statement: "It is parked in the parking area of a park.", evidence: /\bparking (?:area|lot)\b/i },
  R03: {
    statement: "The husband and wife stay seated inside the car.",
    evidence: /\b(?:sit|sits|sitting|seated)\b[^.]*\binside\b/i,
  },
  R04: { statement: "Passersby stay outside and talk through the side window.", evidence: /\bside window\b/i },
  R05: { statement: "The car keeps its intact fixed roof.", evidence: /\broof\b/i },
};

/** The requirement ids whose evidence appears in `text`, in id order. */
export function requirementsIn(text: string): RequirementId[] {
  return REQUIREMENT_IDS.filter((id) => REQUIREMENTS[id].evidence.test(text));
}

/**
 * The SPEC-013 example contract for this concept: three of its requirements,
 * quoted from it, with the entities they name. Approved and strict unless told
 * otherwise.
 */
export function bmwContract(overrides: Partial<ConceptContract> = {}): ConceptContract {
  return conceptContractSchema.parse({
    version: 1,
    revision: 1,
    originalConcept: BMW_CONCEPT,
    originalConceptHash: createHash("sha256").update(BMW_CONCEPT, "utf8").digest("hex"),
    adherence: "strict",
    approval: "approved",
    approvedAt: "2026-12-13T00:00:00.000Z",
    entities: [
      { id: "park-1", kind: "location", label: "the city park" },
      { id: "lot-1", kind: "location", label: "the park's parking area", aliases: ["parking area"], parentId: "park-1" },
      { id: "car-1", kind: "vehicle", label: "the couple's BMW", aliases: ["BMW"], parentId: "lot-1", attributes: { roof: "fixed" } },
      { id: "couple", kind: "group", label: "the husband and wife", aliases: ["husband", "wife"] },
    ],
    requirements: [
      {
        id: "R01", kind: "entity", statement: "The car is a BMW.", strength: "hard",
        source: { kind: "original_concept", quote: "their parked BMW" }, entityIds: ["car-1"],
      },
      {
        id: "R03", kind: "relationship", statement: "The husband and wife stay seated inside the car.",
        strength: "hard",
        source: { kind: "original_concept", quote: "both of them stay seated inside the car the whole time" },
        relation: { subject: "couple", predicate: "seated_in", object: "car-1" },
      },
      {
        id: "R05", kind: "state", statement: "The car's roof, doors and pillars stay intact.",
        strength: "soft", source: { kind: "original_concept", quote: "its roof, doors and pillars stay intact" },
        entityIds: ["car-1"], segments: [1],
      },
    ],
    ...overrides,
  });
}

export function bmwProject(overrides: Partial<Project> = {}): Project {
  const segmentation = computeSegmentation(20);
  const now = new Date().toISOString();
  return projectSchema.parse({
    id: "concept-drift-bmw",
    title: "Parked at the Park",
    concept: BMW_CONCEPT,
    requestedDurationSeconds: 20,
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
    // Renders a clip, so the Video Prompt Agent is called rather than deferred.
    generationMode: "video_segments",
    // A cut keeps the closing frame a creation prompt, so the image answer
    // needs no edit prompt and the recorded payload has no carried frame in it.
    sceneContinuity: "cut",
    modelStrategy: "auto",
    status: "draft",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

const PEOPLE = ["husband", "wife", "passerby"];

/**
 * A valid scene card that already summarised the concept: it keeps the parking
 * area, the seated couple and the side window, and writes "car" for the BMW and
 * nothing about the roof. Schema-valid, on-beat, and exactly the kind of card a
 * Storyboard Artist returns.
 */
const HANDOFF_CARD = {
  title: "Hello Through the Window",
  sceneObjective: "Show a friendly exchange between the parked couple and a passerby.",
  storyBeat: "A passerby stops to chat with the couple in their parked car.",
  visualDescription:
    "Wide shot, eye level. The husband and wife sit inside their parked car in the parking area " +
    "of a city park while a passerby stands at the open side window.",
  actionDescription:
    "The passerby leans toward the open side window and chats with the husband and wife, who " +
    "stay seated inside the car.",
  cameraMovement: "Static",
  transitionIn: "Cut",
  transitionOut: "Cut",
  continuityNotes: [],
  charactersPresent: [],
  frameVisibility: { start: PEOPLE, end: PEOPLE },
  status: "planned",
};

/** The card as the Storyboard Agent returns it; the orchestrator derives the timing. */
export function storyboardAnswer(project: Project): { scenes: unknown[] } {
  return { scenes: [{ ...HANDOFF_CARD, id: "model-id", projectId: project.id, sceneNumber: 1,
    startTimeSeconds: 0, endTimeSeconds: 20, targetDurationSeconds: 20 }] };
}

/** The same card as a draft, for calling the prompt agents directly. */
export function handoffDraft(project: Project): SceneDraft {
  return sceneDraftSchema.parse({
    ...HANDOFF_CARD,
    id: `${project.id}-scene-001`,
    projectId: project.id,
    sceneNumber: 1,
    startTimeSeconds: 0,
    endTimeSeconds: project.segmentSeconds,
    targetDurationSeconds: project.segmentSeconds,
  });
}

/**
 * What a careful prompt writer makes of the handoff card: every fact the card
 * gives it, and nothing it was not given.
 */
export const HANDOFF_IMAGE_ANSWER = {
  startFramePrompt:
    "Wide shot, eye level. In the parking area of a city park, the husband and wife sit inside " +
    "their parked car while a passerby stands outside at the open side window. Exactly three " +
    "people are in frame.",
  endFramePrompt:
    "Wide shot, eye level. In the parking area, the passerby leans toward the open side window " +
    "and chats with the husband and wife, who stay seated inside the parked car. Exactly three " +
    "people are in frame.",
  imageNegativePrompt: "watermark, text, distorted anatomy",
};

export const HANDOFF_VIDEO_ANSWER = {
  videoPromptSegment:
    "In the parking area, the passerby leans toward the open side window and chats with the " +
    "husband and wife, who stay seated inside the parked car and turn toward the passerby. The " +
    "camera holds a fixed frame.",
  videoNegativePrompt: "flicker, warping, identity drift",
  promptQualityChecklist: [],
};

/**
 * A World Bible whose one-line setting does name the BMW. It is the only
 * channel by which a concept fact that the card dropped can still reach the
 * Image Prompt Agent's payload.
 */
export function bmwWorldBible(projectId: string): WorldBible {
  return {
    projectId,
    premise: "A couple in a parked car meets friendly strangers at a park.",
    universeRules: [
      "The story takes place in the parking area of a city park, inside and around a parked BMW.",
    ],
    timelineRules: [],
    locations: [],
    characterRelationships: [],
    recurringMotifs: [],
    visualAnchors: [],
    continuityConstraints: [],
    forbiddenContradictions: [],
  };
}

/**
 * A card that has already drifted from the concept, with prompts that render
 * the card faithfully: the couple stand beside an unnamed car on a footpath.
 * Every requirement is lost and R03 is contradicted, yet nothing here is
 * malformed — which is what the local checks are asked to notice.
 */
export function driftedScene(project: Project): Scene {
  return sceneSchema.parse({
    id: `${project.id}-scene-001`,
    projectId: project.id,
    sceneNumber: 1,
    startTimeSeconds: 0,
    endTimeSeconds: project.segmentSeconds,
    targetDurationSeconds: project.segmentSeconds,
    title: "A Chat in the Park",
    sceneObjective: "Show a friendly exchange between the couple and a passerby.",
    storyBeat: "A passerby stops to chat with the couple.",
    visualDescription:
      "Wide shot, eye level. A husband and wife stand beside a silver car on a sunny park " +
      "footpath, chatting with a passerby.",
    actionDescription: "The husband and wife stand beside the car and chat with the passerby.",
    cameraMovement: "Static",
    transitionIn: "Cut",
    transitionOut: "Cut",
    continuityNotes: [],
    charactersPresent: [],
    frameVisibility: { start: PEOPLE, end: PEOPLE },
    dialogueMode: "silent",
    status: "planned",
    prompts: {
      startFramePrompt:
        "Wide shot, eye level. On a sunny park footpath, the husband and wife stand beside a " +
        "silver car and chat with a passerby. Exactly three people are in frame.",
      endFramePrompt:
        "Wide shot, eye level. The husband and wife stand beside the silver car, smiling as they " +
        "chat with the passerby. Exactly three people are in frame.",
      imageNegativePrompt: "watermark, text, distorted anatomy",
      videoPromptSegment:
        "The husband and wife stand beside the silver car and chat with the passerby, who nods " +
        "and smiles. The camera holds a fixed frame.",
      videoNegativePrompt: "flicker, warping, identity drift",
      promptQualityChecklist: ["continuity with visual bible"],
    },
  });
}

/** Every prose field of a card, for asking what the card itself carries. */
export function cardText(scene: SceneDraft): string {
  return [scene.title, scene.sceneObjective, scene.storyBeat, scene.visualDescription,
    scene.actionDescription, ...(scene.continuityNotes ?? [])].join(" ");
}

export type AgentLabel =
  | "intake"
  | "story_architect"
  | "visual_bible"
  | "storyboard"
  | "image_prompt"
  | "video_prompt"
  | "scene_check"
  | "qc"
  | "world_builder"
  | "director"
  | "cinematographer"
  | "art_director"
  | "concept_contract"
  | "concept_options"
  | "requirement_binding"
  | "scene_state"
  | "pose_cards"
  | "pose_prompts"
  | "pose_action"
  | "pose_action_fix"
  | "pose_card_fix"
  | "pose_prompt_fix"
  | "pose_follow"
  | "pose_story"
  | "other";

const AGENT_PREFIXES: readonly (readonly [string, AgentLabel])[] = [
  ["You are the Intake Agent", "intake"],
  ["You are the Story Architect Agent", "story_architect"],
  ["You are the Visual Bible Agent", "visual_bible"],
  ["You are the Storyboard Agent", "storyboard"],
  ["You are the Image Prompt Agent", "image_prompt"],
  ["You are the Video Prompt Agent", "video_prompt"],
  ["You are the Scene Check reviewer", "scene_check"],
  ["You are the QC Agent", "qc"],
  ["You are the World Builder Agent", "world_builder"],
  ["You are the Director Agent", "director"],
  ["You are the Cinematographer Agent", "cinematographer"],
  ["You are the Art Director Agent", "art_director"],
  ["You are the Concept Requirements reader", "concept_contract"],
  ["You are the Concept Options writer", "concept_options"],
  ["You are the Requirement Binder", "requirement_binding"],
  ["You are the Scene State Reader", "scene_state"],
  ["You are the Feasibility Reviewer", "pose_cards"],
  ["You are the Pose Reviewer", "pose_prompts"],
  ["You are the Action Reviewer", "pose_action"],
  ["You correct one text of a scene", "pose_action_fix"],
  ["You are the Feasibility Fixer", "pose_card_fix"],
  ["You correct one image prompt", "pose_prompt_fix"],
  ["You bring the prompts of one film scene", "pose_follow"],
  ["You compare two versions of a film text", "pose_story"],
];

export type RecordedCall = {
  agent: AgentLabel;
  system: string;
  /** Exactly what the provider was sent. */
  user: string;
  /** `user` parsed; a retry appends its previous answer after the JSON. */
  payload: Record<string, unknown> | undefined;
  scope?: string;
  /**
   * Whether a canned answer was supplied and satisfied the schema. False for an
   * agent the test left unanswered (it falls back to its builder by design).
   */
  answered: boolean;
};

function parsePayload(user: string): Record<string, unknown> | undefined {
  const json = user.split("\nPrevious answer to rewrite:\n")[0]!;
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * A planning provider that records every call verbatim and answers only the
 * agents it is given answers for. The rest receive null, which is the same
 * "no usable answer" a real provider failure produces.
 *
 * Payloads stay in memory for the test's lifetime; nothing is written out.
 */
export function recordingProvider(
  answers: Partial<Record<AgentLabel, (payload: Record<string, unknown> | undefined) => unknown>> = {},
): { provider: PlanningProvider; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const provider: PlanningProvider = {
    name: "recorder",
    generateJson: async <T,>(
      system: string,
      user: string,
      schema: ZodType<T, ZodTypeDef, unknown>,
      options?: GenerateOptions,
    ) => {
      const agent = AGENT_PREFIXES.find(([prefix]) => system.startsWith(prefix))?.[1] ?? "other";
      const payload = parsePayload(user);
      const answer = answers[agent];
      const parsed = answer ? schema.safeParse(answer(payload)) : undefined;
      calls.push({
        agent, system, user, payload, scope: options?.systemPromptScope,
        answered: parsed?.success === true,
      });
      return parsed?.success ? parsed.data : null;
    },
  };
  return { provider, calls };
}
