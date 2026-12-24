import { z } from "zod";
import type { Project } from "@/lib/schemas/project";
import type { DialogueDepth } from "@/lib/types";
import {
  artDirectionPlanSchema,
  cinematographyPlanSchema,
  creativeVariantSchema,
  directorialPlanSchema,
  worldBibleSchema,
  type ArtDirectionPlan,
  type CinematographyPlan,
  type CreativeVariant,
  type DirectorialPlan,
  type WorldBible,
} from "@/lib/schemas/canvas";
import {
  buildArtDirectionPlan,
  buildCinematographyPlan,
  buildDirectorialPlan,
  buildVariants,
  buildWorldBible,
} from "@/lib/agents/mock-canvas";
import { castSystemDirective } from "@/lib/agents/cast";
import { repairVariantSet, type VariantSetRepair } from "@/lib/agents/variant-set";
import { executeArtifact, providerCall, type ExecutionCollector } from "@/lib/agents/provenance";
import { BUILDER_VERSION, PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import { conceptVisualsDirective, conceptVisualsPayload } from "@/lib/agents/concept-visuals";
import { conceptPeople, conceptPeopleDirective, conceptPeoplePayload } from "@/lib/agents/concept-people";
import { conceptRequirementsDirective, conceptRequirementsPayload } from "@/lib/agents/concept-requirements";
import type { ConceptContract } from "@/lib/schemas/concept-contract";
import { explicitnessDirective } from "@/lib/agents/explicitness";
import { physicalWordingDirective } from "@/lib/agents/physical-wording";
import { cameraContinuityDirective } from "@/lib/agents/continuity";
import { withSegmentGapsFilled } from "@/lib/agents/segment-gaps";
import {
  beatsForWindow,
  dontRestateDirective,
  firstWindow,
  firstWindowDirective,
  planningPayloadOutline,
  storyPlanForModel,
  storyPlanForWindow,
  windowBeatsDirective,
  windowPlacementDirective,
  writtenBefore,
} from "@/lib/agents/segment-windows";
import { echoedEntries } from "@/lib/agents/arc-repetition";
import {
  planEntryFor,
  planningPayload,
  planningPayloadForSegments,
  planningCast,
  planningProject,
  precedenceDirective,
  segmentsMissingFrom,
  type CreativePlans,
} from "@/lib/agents/creative-context";
import type { ConceptVisuals, StoryPlan } from "@/lib/schemas/agents";import type { Character } from "@/lib/schemas/character";
import type { PlanningProvider, ProviderResult } from "@/lib/agents/llm/provider";
import { logEvent } from "@/lib/telemetry";

export const VARIANT_EXPLORER_SYSTEM =
  "You are the Variant Explorer Agent. Create 3 distinct creative directions from the same " +
  "user concept. Each direction must include a title, hook, story angle, visual style, " +
  "strengths, risks, and best-fit platform. Do not create the final storyboard yet. " +
  // Without a stated axis the three come back as one idea in three moods, which
  // is not a choice. `variantType` already exists in the schema and was never
  // explained to the model.
  "The three must differ on a named axis rather than in wording, and you must set variantType " +
  "to the axis each one changes: \"story\" for a different narrative \u2014 whose piece is this, what " +
  "happens; \"concept\" for a different premise or framing of the same subject; \"visual_style\" " +
  "for the same story rendered in a different look; \"hook\" for the same story opened differently " +
  "to catch a different audience; \"scene\" for a different choice of which moments to show; " +
  "\"platform_cut\" for the same material shaped to a different platform's length and pacing. " +
  "Use a different variantType for each of the three. " +
  "Before returning, verify variantType contains exactly three unique values, and that the " +
  "fields demonstrate the axis each one names: a \"hook\" direction changes the opening but " +
  "preserves the premise and story; \"visual_style\" preserves the story and changes the visual " +
  "system; \"story\" changes the events or the point of view. " +
  "Apply one test before answering: if two directions would produce similar images, they are the " +
  "same direction described twice \u2014 replace one. " +
  "Risks must name what this direction gives up, not generic production caveats. Every real " +
  "choice sacrifices something; say what. " +
  "Return only valid JSON.";

/**
 * The four plan agents below carry craft vocabulary rather than a field list.
 *
 * Each opens with the sentence `docs/video-storyboard-spec.md` §9.10–9.13 specifies —
 * dropped when they were first implemented — and then names the concepts a
 * practitioner would use. A model asked to "define the visual camera language"
 * returns mood adjectives; one asked for a shot size from a named taxonomy
 * returns something the Image Prompt Agent can convert into framing.
 */

export const WORLD_BUILDER_SYSTEM =
  "You are the World Builder Agent. Create a World Bible for the selected creative direction. " +
  "Define the universe, story rules, recurring locations, character relationships, motifs, " +
  "visual anchors, and contradictions to avoid. " +
  "A bible is a continuity reference, not an essay: every entry must be a fact a later agent " +
  "can check a scene against, so prefer short checkable statements to description. " +
  "Scenes are generated independently and out of order, exactly as a film is shot out of " +
  "sequence, so this document does the job a script supervisor does on set — it is the record " +
  "that makes unrelated shots match. Weight it towards what would visibly differ between two " +
  "separately generated images: recurring locations and their fixed features, time of day and " +
  "weather, what each character habitually wears and carries, and physical details that must " +
  "not drift. " +
  "Visual anchors must be concrete and repeatable: a specific object, colour, texture or light " +
  "source that can recur across scenes and bind them together. " +
  "Forbidden contradictions are read by the agents that plan the scenes, so state each as a " +
  "short, checkable rule naming what must never happen or appear. " +
  "Return only valid JSON matching the WorldBible schema.";

export const DIRECTOR_SYSTEM =
  "You are the Director Agent. Convert the selected concept and story arc into a directorial " +
  "plan. Define creative thesis, pacing, emotional arc, performance guidance, and scene-level " +
  "intent. " +
  "The creative thesis is the argument the piece makes — one sentence, specific enough that " +
  "someone could disagree with it. Everything else serves it. " +
  "A beat marks a deliberate shift in tone, not a description of events, so each scene's intent " +
  "must state what changes: who wants what, what is in the way, and what is different by the " +
  "end. \"She plays pool in a bar\" is not an intent; \"she is being watched and pretends not to " +
  "notice\" is. Never restate a scene's visual description as its intent. " +
  "The emotional arc must move. Name the value at each step (for example curiosity, confidence, " +
  "exposure, resolve) and identify the turn — the point where the piece changes direction. Do " +
  "not repeat the same emotional register in consecutive scenes. " +
  "Performance direction must be physical and playable: posture, gesture, eyeline, tempo, and " +
  "where the character's attention is. This system renders images, so direction that cannot be " +
  "seen cannot be executed — \"conflicted\" is not directable, \"holds eye contact a beat too " +
  "long, then looks away first\" is. " +
  "When a story plan is supplied, write one sceneIntent per segment beat and key it by segment " +
  "number as a plain string — \"1\", \"2\", \"3\" — matching the order of the beats. " +
  "Segment numbering is absolute and the beats are the authority on what happens: the intent " +
  "you key \"19\" must be the intent for the nineteenth beat, whatever you have written before " +
  "it. Never renumber, never re-tell a beat you have already covered, and never carry the story " +
  "past the beat you are on. " +
  "Return only valid JSON matching the DirectorialPlan schema.";

/**
 * Asks each scene intent to say how the scene is carried by speech, so the
 * Storyboard Artist's choice of full, brief or silent dialogue has something
 * to read beyond the beat.
 */
export function directorDialogueDirective(project: { dialogueRequired: boolean; dialogueDepth?: DialogueDepth }): string {
  if (!project.dialogueRequired) return "";
  if (project.dialogueDepth === "full" || project.dialogueDepth === "brief") {
    return (
      ` This project has ${project.dialogueDepth} dialogue: every scene with someone on screen ` +
      (project.dialogueDepth === "full" ? "is carried by conversation" : "carries a brief spoken beat") +
      ". When characters speak, each sceneIntent should say what they are trying to get from each other."
    );
  }
  return (
    " This project has dialogue. Each sceneIntent should say whether the scene is driven by " +
    "conversation, carries only a brief spoken beat, or plays without words — and, when " +
    "characters speak, what they are trying to get from each other."
  );
}

export const CINEMATOGRAPHER_SYSTEM =
  "You are the Cinematographer Agent. Define the visual camera language for the project. " +
  "Specify shot types, lens/framing rules, camera movements, lighting approach, and transition " +
  "language. " +
  "Use the standard shot-size vocabulary and name exactly one per scene: extreme wide (EWS), " +
  "wide (WS), full (FS), medium wide (MWS), cowboy, medium (MS), medium close-up (MCU), " +
  "close-up (CU), extreme close-up (ECU). " +
  "Give lens choices in millimetres with the reason: wide lenses (18-35mm) exaggerate depth and " +
  "proximity, long lenses (85mm+) compress and isolate. State camera height per scene — eye " +
  "level, low, high or overhead. " +
  // Height is the vertical axis and was the only one named, so nothing said
  // where the camera stood around the subject. On a scene whose content was a
  // hand on a backside, "eye level" with the pair staged facing each other put
  // the lens on the wrong side of the body and the render moved the hand to a
  // hip, which was the only part of her it could see.
  "State the camera angle per scene as well as the height — front, three-quarter, profile, " +
  "three-quarter rear, rear, or over-the-shoulder. Height and angle are different axes and a " +
  "scene needs both. Where a beat turns on one specific point of contact or one part of a body, " +
  "the angle is not a stylistic choice: pick the one that puts that point in view of the lens, " +
  "and say which side of the subject the camera is on. A camera that cannot see the thing the " +
  "beat is about will be given something else to draw. " +
  "Every camera move must be motivated by story, and you must state the motivation. Respect the " +
  "conventional meanings: static lets performance carry and suits dialogue; push-in for rising " +
  "intimacy or a decision forming; pull-out for isolation or revealing context; pan and tilt for " +
  "following action or revealing scale; tracking for travelling with a subject; arc for unease " +
  "or heightened energy; boom or crane for scale and establishing; handheld for raw immediacy; " +
  "roll or Dutch for disorientation; zoom is deliberately artificial and has no equivalent in " +
  "human vision. Where a scene needs no movement, say static and say why. " +
  "Lighting rules must state key direction, key-to-fill ratio, hard or soft quality, colour " +
  "temperature, and whether sources are practical (visible in frame) or motivated (implied by " +
  "the world). Name low-key explicitly when you want deep shadow and high contrast, and specify " +
  "the backlight or rim separately — it is what separates a subject from the background. " +
  "When a story plan is supplied, write one sceneShotPlan per segment beat and key it by segment " +
  "number as a plain string — \"1\", \"2\", \"3\" — matching the order of the beats. " +
  "Return only valid JSON matching the CinematographyPlan schema.";

export const ART_DIRECTOR_SYSTEM =
  "You are the Art Director Agent. Define production design, wardrobe, props, set dressing, " +
  "texture, colour, typography, and brand/product placement rules. " +
  "Production design carries narrative information as directly as dialogue does, so every " +
  "choice should say something about who these people are and where they are. Anchor the world " +
  "first: state the period, the geography and the economic register, because those three decide " +
  "most of the rest. " +
  "Wardrobe must convey social status, profession and self-image through specific named " +
  "garments, fabrics and colours — never a generic register such as \"casual clothing\". Choose " +
  "props for what they reveal: name the object and what it says about its owner. Set dressing " +
  "should show evidence of use — what is worn, repaired, cherished or neglected. Name surfaces " +
  "and materials, since texture carries as much as colour. " +
  "Give the project a colour script rather than a palette: name the relationship (complementary, " +
  "analogous, split-complementary, triadic, or monochrome with one accent), give the dominant " +
  "and accent hues, and say how colour shifts across the storyboard as the emotional arc moves. " +
  "Cool hues read as calm, distance or sadness; warm hues as intimacy, appetite or anger. State " +
  "colour temperature so the palette and the lighting plan do not fight each other. Put all of " +
  "that in colorScript, never in productionDesign. " +
  "Keep the production design summary to two or three sentences: the agents that plan the " +
  "scenes read it beside every other plan, and a short, specific statement steers them more " +
  "than a long one. " +
  "Return only valid JSON matching the ArtDirectionPlan schema.";

const variantsSchema = z.object({ variants: z.array(creativeVariantSchema) });

/**
 * What a canvas agent is allowed to see.
 *
 * All four used to receive `{ project }` alone — so the World Builder was asked
 * to work "for the selected creative direction" without being given it, and the
 * Director to convert "the selected concept and story arc" with no arc in sight.
 * Later agents also see the plans already approved, so the Cinematographer can
 * light the Director's intent rather than inventing a second mood from the same
 * one-line concept.
 */
export type CanvasContext = {
  selectedVariant?: CreativeVariant;
  cast?: readonly Character[];
  storyPlan?: StoryPlan;
  plans?: CreativePlans;
  /** What the project's reference images showed, if any were read. */
  conceptVisuals?: ConceptVisuals;
  /** The project's Concept Contract; only an approved one binds anything. */
  contract?: ConceptContract;
  onExecution?: ExecutionCollector;
  correlationId?: string;
};

/** Only the direction's substance is useful; ids and timestamps are noise. */
function directionOf(variant: CreativeVariant | undefined) {
  if (!variant) return undefined;
  return {
    name: variant.name,
    summary: variant.summary,
    hook: variant.hook,
    storyAngle: variant.storyAngle,
    visualStyle: variant.visualStyle,
    avoid: variant.risks,
  };
}

export async function variantExplorerAgent(
  project: Project,
  provider: PlanningProvider | null,
  ctx: CanvasContext = {},
): Promise<CreativeVariant[]> {
  const conceptVisuals = conceptVisualsPayload(ctx.conceptVisuals);
  const user = JSON.stringify({
    // A check on the finished cards is nothing a direction can use.
    project: { ...project, physicalChecks: undefined, physicalFixes: undefined },
    ...(conceptVisuals ? { conceptVisuals } : {}),
  });
  let repair: VariantSetRepair | undefined;

  const { value } = await executeArtifact<CreativeVariant[]>({
    artifact: "variants",
    scope: "project",
    correlationId: ctx.correlationId,
    promptVersion: PROMPT_VERSIONS.variants,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: ctx.onExecution,
    llm: provider
      ? async () => {
          const result = await providerCall(
            provider,
            VARIANT_EXPLORER_SYSTEM + conceptVisualsDirective(ctx.conceptVisuals),
            user,
            variantsSchema,
            { systemPromptScope: "agentic_canvas" },
          )();
          if (!result.ok) return result;
          if (!result.value.variants.length) {
            return { ok: false, reason: "short_collection", provider: provider.name };
          }
          // The schema validates one variant at a time, so three directions that
          // all claim the same axis parse cleanly. Repair before storing.
          repair = repairVariantSet(
            project,
            result.value.variants.map((v) => ({ ...v, projectId: project.id })),
          );
          if (repair.issues.length) {
            logEvent("variant_set.repaired", {
              projectId: project.id,
              issues: repair.issues,
              returned: result.value.variants.length,
              replaced: repair.replaced.length,
              axes: repair.variants.map((v) => v.variantType),
              // Lets duplicate-axis rate be tracked per model.
              provider: result.provider,
              model: result.model,
            });
          }
          return { ...result, value: repair.variants };
        }
      : undefined,
    // A set the builder had to patch is neither the model's work nor the
    // builder's, and calling it either would misreport what the user is seeing.
    outcome: (variants) => {
      const replaced = repair?.replaced.length ?? 0;
      if (!replaced) return {};
      const fromLlm = variants.length - replaced;
      return {
        source: fromLlm > 0 ? "hybrid" : "deterministic",
        fallbackReason: repair?.issues.includes("duplicate_axis")
          ? "invalid_set"
          : "short_collection",
        detail: `${fromLlm} of ${variants.length} directions kept from the model`,
        attempted: { total: variants.length, fromLlm },
      };
    },
    fallback: () => buildVariants(project),
  });
  return value;
}

export async function worldBuilderAgent(
  project: Project,
  provider: PlanningProvider | null,
  ctx: CanvasContext = {},
): Promise<WorldBible> {
  const conceptVisuals = conceptVisualsPayload(ctx.conceptVisuals);
  const people = conceptPeople(project.concept, (ctx.cast ?? []).map((c) => c.name));
  const conceptPeopleQuoted = conceptPeoplePayload(people);
  const user = JSON.stringify({
    project: planningProject(project),
    conceptRequirements: conceptRequirementsPayload(ctx.contract),
    selectedDirection: directionOf(ctx.selectedVariant),
    cast: planningCast(ctx.cast ?? []),
    storyPlan: storyPlanForModel(ctx.storyPlan),
    ...(conceptVisuals ? { conceptVisuals } : {}),
    ...(conceptPeopleQuoted ? { conceptPeople: conceptPeopleQuoted } : {}),
  });

  const { value } = await executeArtifact<WorldBible>({
    artifact: "world_bible",
    scope: "project",
    correlationId: ctx.correlationId,
    promptVersion: PROMPT_VERSIONS.worldBible,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: ctx.onExecution,
    llm: provider
      ? providerCall(
          provider,
          WORLD_BUILDER_SYSTEM +
            physicalWordingDirective(project, "worldBuilder") +
            conceptRequirementsDirective(ctx.contract) +
            castSystemDirective(ctx.cast ?? []) +
            conceptVisualsDirective(ctx.conceptVisuals) +
            conceptPeopleDirective(people),
          user,
          worldBibleSchema,
          { systemPromptScope: "agentic_canvas" },
        )
      : undefined,
    fallback: () => buildWorldBible(project),
  });
  return { ...value, projectId: project.id };
}

/**
 * Provenance for a per-scene plan that does not cover every scene.
 *
 * `sceneIntent` and `sceneShotPlans` are `z.record(z.string())`, so a plan
 * asked for one entry per segment parses with none. The scenes it missed then
 * render with no directorial intent or shot plan and nothing says so.
 */
function segmentGap(
  field: "sceneIntent" | "sceneShotPlans",
  map: Record<string, string> | undefined,
  segmentCount: number | undefined,
  beats?: readonly string[],
): { source?: "hybrid"; fallbackReason?: "short_collection" | "invalid_set"; detail?: string } {
  const missing = segmentsMissingFrom(map, segmentCount);
  const echoed = echoedEntries(map, beats);

  if (missing.length === 0 && echoed.length === 0) return {};

  const issues: string[] = [];
  if (missing.length) {
    logEvent("agent.fallback", {
      agent: field,
      reason: "segments_uncovered",
      missing: missing.length,
      of: segmentCount,
    });
    issues.push(`${field} covers ${(segmentCount ?? 0) - missing.length} of ${segmentCount} segments`);
  }
  if (echoed.length) {
    logEvent("agent.fallback", {
      agent: field,
      reason: "entries_restate_beat",
      echoed: echoed.length,
      of: segmentCount,
    });
    issues.push(`${echoed.length} of ${segmentCount} restate their beat (${echoed.join(", ")})`);
  }

  return {
    source: "hybrid",
    fallbackReason: missing.length ? "short_collection" : "invalid_set",
    detail: issues.join("; "),
  };
}



/** Asks a plan that is handed the World Bible to repeat its facts rather than rework them. */
function sharedFactsDirective(project: Project, plans: CreativePlans | undefined): string {
  return plans?.worldBible ? physicalWordingDirective(project, "sharedFacts") : "";
}

export async function directorAgent(
  project: Project,
  provider: PlanningProvider | null,
  ctx: CanvasContext = {},
): Promise<DirectorialPlan> {
  // Built per window rather than once: the whole arc, and any per-scene plan
  // from an earlier run, grew every request with the project until LM Studio
  // rejected the first one for a 50-segment piece.
  const payloadFor = (window: readonly number[]) => ({
    project: planningProject(project),
    conceptRequirements: conceptRequirementsPayload(ctx.contract),
    selectedDirection: directionOf(ctx.selectedVariant),
    cast: planningCast(ctx.cast ?? []),
    storyPlan: storyPlanForWindow(ctx.storyPlan, window),
    plans: planningPayloadForSegments(ctx.plans, window),
  });
  const beats = ctx.storyPlan?.segmentBeats;
  const opening = firstWindow(project.segmentCount);
  const payload = payloadFor(opening);
  const base =
    DIRECTOR_SYSTEM +
    directorDialogueDirective(project) +
    explicitnessDirective(project, "plan") +
    conceptRequirementsDirective(ctx.contract) +
    castSystemDirective(ctx.cast ?? []) +
    precedenceDirective(ctx.cast ?? [], ctx.plans, ctx.contract) +
    sharedFactsDirective(project, ctx.plans) +
    // In `base`, not appended after, so every continuation carries it too —
    // the windows are where restating is easiest, since the beat is right there.
    dontRestateDirective(
      "what the scene is for, the pressure behind it and what changes by its end",
    );
  // Capped for the same reason the arc is, and with the same consequence when
  // it was not: asked for 27 intents at once the model wrote sixteen — the
  // whole film compressed, ending on an empty dance floor at 16 — and the gap
  // fill then restarted the action at 17 against a beat that was the climax.
  //
  // The opening window is given its beats by number exactly as a continuation
  // is. Capping the first call without numbering its beats left it counting
  // down an unnumbered array, and it miscounted: live, intents 1-8 came back
  // shifted one beat late while 9 onward — the windows that were handed a
  // numbered list — were exact.
  const system =
    base +
    firstWindowDirective(project.segmentCount, "the scene intents") +
    windowBeatsDirective(opening, beats);

  const { value } = await executeArtifact<DirectorialPlan>({
    artifact: "directorial_plan",
    scope: "project",
    correlationId: ctx.correlationId,
    promptVersion: PROMPT_VERSIONS.director,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: ctx.onExecution,
    llm: provider
      ? withSegmentGapsFilled(
          providerCall(provider, system, JSON.stringify(payload), directorialPlanSchema, {
            systemPromptScope: "agentic_canvas",
          }),
          {
            field: "sceneIntent",
            provider,
            system: base,
            payload,
            segmentCount: project.segmentCount,
            systemPromptScope: "agentic_canvas",
            read: (plan) => plan.sceneIntent,
            write: (plan, sceneIntent) => ({ ...plan, sceneIntent }),
            payloadFor,
            writtenFor: (map, _companion, window) => writtenBefore(map, window),
            // The payload carries an outline of the arc, which tells the model how
            // the piece is paced and nothing about which beat segment 19 is.
            continuationDirective: (window, segmentCount) =>
              windowPlacementDirective(window, segmentCount) +
              windowBeatsDirective(window, beats),
            windowContext: (window) => ({ beatsForTheseSegments: beatsForWindow(window, beats) }),
          },
        )
      : undefined,
    fallback: () => buildDirectorialPlan(project),
    // Reported rather than rejected: the rest of a plan missing two entries is
    // still worth keeping, and sending it to the template would lose all of it.
    outcome: (plan) => segmentGap("sceneIntent", plan.sceneIntent, project.segmentCount, beats),
  });
  return { ...value, projectId: project.id };
}

export async function cinematographerAgent(
  project: Project,
  provider: PlanningProvider | null,
  ctx: CanvasContext = {},
): Promise<CinematographyPlan> {
  // Per window, like the Director's: the Director's intents for every scene
  // rode on every request here as well, on top of the whole arc.
  const payloadFor = (window: readonly number[]) => ({
    project: planningProject(project),
    conceptRequirements: conceptRequirementsPayload(ctx.contract),
    selectedDirection: directionOf(ctx.selectedVariant),
    storyPlan: storyPlanForWindow(ctx.storyPlan, window),
    plans: planningPayloadForSegments(ctx.plans, window),
  });
  const beats = ctx.storyPlan?.segmentBeats;
  const opening = firstWindow(project.segmentCount);
  const payload = payloadFor(opening);
  const base =
    CINEMATOGRAPHER_SYSTEM +
    cameraContinuityDirective(project) +
    conceptRequirementsDirective(ctx.contract) +
    precedenceDirective(ctx.cast ?? [], ctx.plans, ctx.contract) +
    sharedFactsDirective(project, ctx.plans) +
    dontRestateDirective("the shot that covers it — size, lens, height and movement");
  const system =
    base +
    firstWindowDirective(project.segmentCount, "the scene shot plans") +
    windowBeatsDirective(opening, beats);

  const { value } = await executeArtifact<CinematographyPlan>({
    artifact: "cinematography_plan",
    scope: "project",
    correlationId: ctx.correlationId,
    promptVersion: PROMPT_VERSIONS.cinematographer,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: ctx.onExecution,
    llm: provider
      ? withSegmentGapsFilled(
          providerCall(provider, system, JSON.stringify(payload), cinematographyPlanSchema, {
            systemPromptScope: "agentic_canvas",
          }),
          {
            field: "sceneShotPlans",
            provider,
            system: base,
            payload,
            segmentCount: project.segmentCount,
            systemPromptScope: "agentic_canvas",
            read: (plan) => plan.sceneShotPlans,
            write: (plan, sceneShotPlans) => ({ ...plan, sceneShotPlans }),
            payloadFor,
            // The last few in full: a window has to start on the size the
            // previous segment ended on, and that is all it needs from before.
            writtenFor: (map, _companion, window) => writtenBefore(map, window),
            continuationDirective: (window, segmentCount) =>
              windowPlacementDirective(window, segmentCount) +
              windowBeatsDirective(window, beats),
            windowContext: (window) => ({ beatsForTheseSegments: beatsForWindow(window, beats) }),
          },
        )
      : undefined,
    fallback: () => buildCinematographyPlan(project),
    outcome: (plan) =>
      segmentGap("sceneShotPlans", plan.sceneShotPlans, project.segmentCount, beats),
  });
  return { ...value, projectId: project.id };
}

export async function artDirectorAgent(
  project: Project,
  provider: PlanningProvider | null,
  ctx: CanvasContext = {},
): Promise<ArtDirectionPlan> {
  const conceptVisuals = conceptVisualsPayload(ctx.conceptVisuals);
  const user = JSON.stringify({
    project: planningProject(project),
    conceptRequirements: conceptRequirementsPayload(ctx.contract),
    selectedDirection: directionOf(ctx.selectedVariant),
    cast: planningCast(ctx.cast ?? []),
    storyPlan: storyPlanForModel(ctx.storyPlan),
    plans: planningPayloadOutline(ctx.plans),
    ...(conceptVisuals ? { conceptVisuals } : {}),
  });

  const { value } = await executeArtifact<ArtDirectionPlan>({
    artifact: "art_direction_plan",
    scope: "project",
    correlationId: ctx.correlationId,
    promptVersion: PROMPT_VERSIONS.artDirector,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: ctx.onExecution,
    llm: provider
      ? providerCall(
          provider,
          ART_DIRECTOR_SYSTEM +
            conceptRequirementsDirective(ctx.contract) +
            castSystemDirective(ctx.cast ?? []) +
            precedenceDirective(ctx.cast ?? [], ctx.plans, ctx.contract) +
            conceptVisualsDirective(ctx.conceptVisuals),
          user,
          artDirectionPlanSchema,
          { systemPromptScope: "agentic_canvas" },
        )
      : undefined,
    fallback: () => buildArtDirectionPlan(project),
  });
  return { ...value, projectId: project.id };
}
