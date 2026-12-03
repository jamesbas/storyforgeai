import type { Project } from "@/lib/schemas/project";
import type { CreativeBrief, StoryPlan, VisualBible } from "@/lib/schemas/agents";
import type { ScenePrompts, SceneDraft } from "@/lib/schemas/storyboard";
import type { Character } from "@/lib/schemas/character";
import { castContinuityClause, castNegativeSuffix, type StoryCharacter } from "@/lib/agents/cast";
import { wardrobeChangeClause } from "@/lib/agents/wardrobe";
import { composeFrameCast } from "@/lib/agents/cast-sheet";
import { isTightShot } from "@/lib/media/seam";
import type { SheetOptions } from "@/lib/agents/cast";
import type { SceneWardrobe } from "@/lib/schemas/wardrobe";
import { isContinuousTake } from "@/lib/agents/continuity";
import { isExplicitProject, isExplicitScene } from "@/lib/agents/explicitness";
import { lookPromptSuffix, placeLook } from "@/lib/agents/look";
import { normaliseNegative } from "@/lib/agents/negative-prompt";
import {
  sceneCreativeSlice,
  type CreativePlans,
} from "@/lib/agents/creative-context";
import { config } from "@/lib/config";
import type { ModelFamily } from "@/lib/wangp/family";
import { buildMediaPromptSpec } from "@/lib/agents/media-prompt-builder";
import { countWords, sceneSpeechTargets, type BudgetContext } from "@/lib/agents/media-prompt-spec";
import type { DialogueLine } from "@/lib/schemas/audio";
import { stillStates } from "@/lib/agents/still-frame";
import { dialogueClause, renderImagePrompt, renderVideoPrompt } from "@/lib/agents/media-prompt-renderers";
import { hasNativeAudio } from "@/lib/agents/model-directives";
import { frameCast } from "@/lib/agents/scene-cast";
import { sceneFrameParticipants } from "@/lib/agents/frame-contract";

/**
 * Deterministic mock builders backing each agent. They produce schema-valid
 * artifacts with no external dependencies so the app runs fully local (spec
 * Section 22, "stub the agents first with deterministic test responses"). The
 * LLM-backed path must produce the same artifact shapes (parity).
 */

function titleCase(input: string): string {
  return input
    .split(/\s+/)
    .slice(0, 8)
    .map((w) => (w.length > 0 ? w[0]!.toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export function deriveTitle(concept: string): string {
  const cleaned = concept.trim().replace(/[\r\n]+/g, " ");
  const title = titleCase(cleaned);
  return title.length > 0 ? title : "Untitled Project";
}

/**
 * The opening of a concept, for scene cards that need the setting without the
 * whole brief.
 *
 * Pasting the full concept into all fifteen scenes made every card read
 * identically, which is indistinguishable from a bug — and it drowned the one
 * line that actually described the shot.
 */
function conceptGist(concept: string, limit = 180): string {
  const cleaned = concept.trim().replace(/\s+/g, " ");
  const sentence = cleaned.split(/(?<=[.!?])\s/)[0] ?? cleaned;
  const gist = sentence.length <= limit ? sentence : `${cleaned.slice(0, limit).trimEnd()}…`;
  return /[.!?…]$/.test(gist) ? gist : `${gist}.`;
}

/** A scene title taken from its beat, so cards are distinguishable at a glance. */
function beatTitle(beat: string, sceneNumber: number): string {
  const clause = beat.trim().split(/[.;:—]/)[0]?.trim() ?? "";
  const title = titleCase(clause);
  return title.length > 0 ? title : `Scene ${sceneNumber}`;
}

export function buildCreativeBrief(project: Project): CreativeBrief {
  return {
    projectId: project.id,
    logline: `A ${project.tone} ${project.style} piece: ${project.concept.trim()}`.slice(0, 240),
    synopsis:
      `${project.title} explores "${project.concept.trim()}" across ${project.segmentCount} ` +
      `beats, delivered in a ${project.style} style with a ${project.tone} tone for a ` +
      `${project.audience ?? "general"} audience.`,
    narrativeArc: {
      beginning: "Establish the world, the subject, and the central question.",
      middle: "Escalate stakes and develop the core idea through rising action.",
      end: "Resolve the arc and land the intended emotional payoff.",
    },
    visualStyle: project.style,
    tone: project.tone,
    audience: project.audience ?? "general",
    constraints: [
      `Target runtime ~${project.requestedDurationSeconds}s`,
      `${project.segmentCount} fixed ${project.segmentSeconds}-second segments`,
      `Aspect ratio ${project.aspectRatio}`,
    ],
  };
}

export function buildStoryPlan(project: Project): StoryPlan {
  const segmentBeats: string[] = [];
  const emotionalProgression: string[] = [];
  for (let i = 0; i < project.segmentCount; i += 1) {
    const n = i + 1;
    const isFirst = n === 1;
    const isLast = n === project.segmentCount;
    segmentBeats.push(
      isFirst
        ? "Open the story and orient the viewer."
        : isLast
          ? "Deliver the resolution and payoff."
          : `Advance beat ${n} of the narrative and raise the stakes.`,
    );
    emotionalProgression.push(isFirst ? "curiosity" : isLast ? "resolution" : "rising tension");
  }
  return {
    projectId: project.id,
    title: project.title,
    logline: `A ${project.tone} ${project.style} piece: ${project.concept.trim()}`.slice(0, 240),
    emotionalProgression,
    segmentBeats,
  };
}

export function buildVisualBible(
  project: Project,
  cast: readonly Character[] = [],
  plans?: CreativePlans,
): VisualBible {
  // A pinned cast replaces the generic placeholder subject entirely — the point
  // of pinning is that the described person is the one on screen.
  const characters =
    cast.length > 0
      ? cast.map((c) => ({ name: c.name, description: c.description }))
      : [
          {
            name: "Primary Subject",
            description: "Consistent wardrobe and identity across all scenes.",
          },
        ];

  // Approved plans outrank the generic defaults, in the documented precedence
  // order: character library, then Visual Bible, then the canvas plans.
  const locations = plans?.worldBible?.locations.length
    ? plans.worldBible.locations
    : [{ name: "Primary Location", description: "Recurring establishing environment for continuity." }];

  return {
    projectId: project.id,
    artDirection:
      plans?.artDirectionPlan?.productionDesign ??
      `${project.style} art direction with cohesive framing and deliberate composition.`,
    colorPalette: ["#1b2430", "#e8e2d5", "#c9a227", "#3b6fb0"],
    lightingRules: plans?.cinematographyPlan?.lightingRules.length
      ? plans.cinematographyPlan.lightingRules
      : [
          "Motivated key light with soft fill",
          "Preserve consistent color temperature across scenes",
        ],
    cameraStyle:
      plans?.cinematographyPlan?.cameraLanguage ??
      "Cinematic lensing, stable moves, purposeful framing",
    characters,
    locations,
    props: [{ name: "Signature Prop", description: "Recurring motif reinforcing the concept." }],
    negativeRules: [
      "watermarks",
      "distorted anatomy",
      "text artifacts",
      "flicker or warping",
      ...(plans?.worldBible?.forbiddenContradictions ?? []),
    ],
  };
}

/**
 * Placeholder lines long enough for the scene they sit in.
 *
 * One five-to-seven word line per scene failed the dialogue lint on every
 * 20-second project, so the deterministic path and the model path disagreed
 * about what a finished card looks like (SPEC-003). Whole sentences are added,
 * alternating between up to two speakers, until the scene's target is met.
 */
const PLACEHOLDER_SENTENCES = [
  "We can't keep pretending everything is fine.",
  "Look at me.",
  "I know what this costs us.",
  "Then we decide now, together.",
  "Stay close and keep moving.",
  "Tell me what you saw.",
  "All of it, from the start.",
  "No more waiting.",
  "We finish what we started tonight.",
  "I am not leaving without you.",
  "Then hold on and do not let go.",
  "We need to talk about this.",
];

function placeholderDialogue(
  speakers: readonly string[],
  sceneNumber: number,
  seconds: number,
  narrationText: string | undefined,
  mode: "full" | "brief" = "full",
): DialogueLine[] {
  const targets = sceneSpeechTargets([{ line: "placeholder" }], seconds, { mode, narrationText });
  const chosen: string[] = [];
  let words = 0;
  for (let step = 0; step < PLACEHOLDER_SENTENCES.length * 3 && words < targets.targetMin; step += 1) {
    const sentence = PLACEHOLDER_SENTENCES[(sceneNumber - 1 + step) % PLACEHOLDER_SENTENCES.length]!;
    const length = countWords(sentence);
    if (words + length > targets.targetMax) continue;
    chosen.push(sentence);
    words += length;
  }
  const lines: DialogueLine[] = [];
  chosen.forEach((sentence, index) => {
    const character = speakers[index % speakers.length]!;
    const last = lines.at(-1);
    if (last?.character === character) last.line = `${last.line} ${sentence}`;
    else lines.push({ character, line: sentence });
  });
  return lines;
}

export function buildSceneDrafts(
  project: Project,
  storyPlan: StoryPlan,
  _brief: CreativeBrief,
  _visualBible: VisualBible,
  cast: readonly Character[] = [],
  plans?: CreativePlans,
): SceneDraft[] {
  // Scene cards name the pinned lead so downstream prompts and reviewers refer
  // to the same person rather than an anonymous "subject".
  const lead = cast[0]?.name ?? "The subject";
  const speaker = cast[0]?.name ?? "Lead";
  const drafts: SceneDraft[] = [];
  for (let i = 0; i < project.segmentCount; i += 1) {
    const sceneNumber = i + 1;
    const isLast = sceneNumber === project.segmentCount;
    const startTimeSeconds = i * project.segmentSeconds;
    const endTimeSeconds = startTimeSeconds + project.segmentSeconds;
    const trimAtEndSeconds =
      isLast && project.finalTrimSeconds > 0
        ? project.segmentSeconds - project.finalTrimSeconds
        : undefined;

    // The Director owns scene intent and the Cinematographer owns the shot, so
    // an approved plan overrides the generic defaults for both.
    const slice = sceneCreativeSlice(plans, { id: "", sceneNumber });

    // The beat is the one genuinely per-scene input this builder has, so every
    // descriptive field is written from it rather than from the shared concept.
    const rawBeat = storyPlan.segmentBeats[i]?.trim() ?? "";
    const beat = rawBeat || `Beat ${sceneNumber} of ${project.segmentCount}.`;
    const emotion = storyPlan.emotionalProgression[i] ?? "rising tension";
    const phase =
      sceneNumber === 1
        ? "Establishes the situation and the people in it"
        : isLast
          ? "Closes on the final beat and its aftermath"
          : "Carries the situation further than the scene before it";

    drafts.push({
      id: `${project.id}-scene-${String(sceneNumber).padStart(3, "0")}`,
      projectId: project.id,
      wardrobeChanges: [],
      charactersPresent: cast.map((c) => c.name),
      frameVisibility: cast.length ? {
        start: cast.map((person) => person.name), end: cast.map((person) => person.name),
      } : undefined,
      sceneNumber,
      startTimeSeconds,
      endTimeSeconds,
      targetDurationSeconds: project.segmentSeconds,
      trimAtEndSeconds,
      // The builder has only a beat to go on, so it assumes the face is in
      // frame; the planning model decides properly when one is available.
      subjectFaceVisible: true,
      title: rawBeat ? beatTitle(rawBeat, sceneNumber) : `Scene ${sceneNumber}`,
      sceneObjective:
        slice.intent ??
        (sceneNumber === 1
          ? "Open the story and orient the viewer."
          : isLast
            ? "Deliver the resolution and payoff."
            : `Advance beat ${sceneNumber} of the narrative.`),
      storyBeat: beat,
      visualDescription:
        `${sentence(beat)}${phase}, with ${emotion} in the performances. ` +
        `Set within: ${conceptGist(project.concept)}`,
      actionDescription:
        `${lead} plays this beat: ${sentence(beat).trim()} ` +
        (sceneNumber === 1
          ? "The central tension is revealed through what they do."
          : isLast
            ? "The tension releases as the story lands."
            : "The stakes visibly rise."),
      cameraMovement:
        slice.shotPlan ?? (sceneNumber % 2 === 0 ? "Slow push-in" : "Gentle lateral tracking"),
      // A segment boundary is a technical join, so it is only a cut when the
      // project says its scenes are separate shots.
      transitionIn: sceneNumber === 1 ? "Fade in" : isContinuousTake(project) ? "Continuous" : "Cut",
      transitionOut: isLast ? "Fade out" : isContinuousTake(project) ? "Continuous" : "Cut",
      continuityNotes: [
        cast.length > 0
          ? `Maintain ${cast.map((c) => c.name).join(" and ")} exactly as described in the character library`
          : "Maintain subject identity",
        "Match lighting and palette",
        ...(plans?.worldBible?.continuityConstraints ?? []).slice(0, 2),
      ],
      narrationText: project.narrationRequired ? `Narration cue for scene ${sceneNumber}.` : undefined,
      ...(project.dialogueRequired
        ? {
            dialogueMode: project.dialogueDepth === "brief" ? "brief" as const : "full" as const,
            dialogueIntent: project.dialogueDepth === "brief"
              ? "A short line lands the beat while the action continues."
              : "Talk carries the beat while the action continues.",
            dialogue: placeholderDialogue(
              cast.length ? cast.slice(0, 2).map((c) => c.name) : [speaker],
              sceneNumber,
              trimAtEndSeconds ?? project.segmentSeconds,
              project.narrationRequired ? `Narration cue for scene ${sceneNumber}.` : undefined,
              project.dialogueDepth === "brief" ? "brief" : "full",
            ),
          }
        : { dialogueMode: "silent" as const, dialogue: undefined }),
      musicNotes: project.musicRequired ? "Underscore supporting the beat." : undefined,
      sfxNotes: project.sfxRequired ? "Ambient and accent SFX as needed." : undefined,
      status: "planned",
    });
  }
  return drafts;
}

function sentence(text: string | undefined): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? `${trimmed} ` : `${trimmed}. `;
}

function sheetOptions(scene: SceneDraft, prompt: string): SheetOptions {
  return { faceVisible: scene.subjectFaceVisible !== false, tightShot: isTightShot(prompt) };
}

export function buildImagePrompts(
  project: Project,
  scene: SceneDraft,
  cast: readonly Character[] = [],
  plans?: CreativePlans,
  wardrobe?: SceneWardrobe,
  family: ModelFamily = "unknown",
  budget: BudgetContext = {},
  story: readonly StoryCharacter[] = [],
): Pick<ScenePrompts, "startFramePrompt" | "endFramePrompt" | "imageNegativePrompt"> {
  const spec = buildMediaPromptSpec(project, scene, plans, wardrobe);
  const frameBudget = { people: cast.length, ...budget };
  const participants = sceneFrameParticipants(scene, cast);
  const visibility = scene.frameVisibility ? scene : {
    ...scene, frameVisibility: { start: participants.start.names, end: participants.end.names },
  };
  // v2 opens with shot size and camera height and states each fact once; v1
  // opened with "Cinematic still" and repeated the scene description.
  const v2 = config.flags.mediaPromptComposerV2
    ? spec
    : undefined;

  // A template cannot convert an indirect description into a concrete one —
  // only the model can do that. What it can do is refuse to hide the act it was
  // handed, and say that the frame is the act rather than the mood around it.
  // Worth stating plainly, because this is what a provider failure falls back
  // to on explicit work.
  const explicit = isExplicitProject(project) || isExplicitScene(scene);
  const opening = explicit
    ? `Explicit cinematic still, the act itself in frame and fully visible. `
    : `Cinematic still. `;

  const still = stillStates(scene.actionDescription);
  const startBody = v2
    ? renderImagePrompt(v2, { family, frame: "start", budget: frameBudget })
    : opening +
      sentence(scene.visualDescription) +
      // The card's action narrates a movement for the clip. A frame gets the
      // instant it opens on, not the whole sequence.
      sentence(still.start) +
      // No camera move here: this is a still, and it used to end "<camera>
      // begins from here", which is a direction the image model renders as
      // nothing and spends attention reading.
      sentence(spec.lighting);
  const endBody = v2
    ? renderImagePrompt(v2, { family, frame: "end", budget: frameBudget })
    : opening +
      sentence(scene.visualDescription) +
      sentence(still.end) +
      // A scene that depicts a costume change is the one place the two frames are
      // meant to differ in wardrobe.
      (wardrobe?.within.length
        ? `Same characters and location as the start frame, in the changed outfit.`
        : `Same characters, wardrobe, and location as the start frame.`) +
      sentence(spec.lighting);

  return {
    startFramePrompt: composeFrameCast({
      body: placeLook(startBody, lookPromptSuffix(project, startBody, family), family),
      cast: frameCast(visibility, "start", startBody, cast),
      wardrobeAt: wardrobe?.start,
      options: sheetOptions(scene, startBody),
      story,
      visible: visibility.frameVisibility?.start,
      others: wardrobe?.othersStart ?? {},
    }),
    endFramePrompt: composeFrameCast({
      body: placeLook(endBody, lookPromptSuffix(project, endBody, family), family),
      cast: frameCast(visibility, "end", endBody, cast),
      wardrobeAt: wardrobe?.end,
      options: sheetOptions(scene, endBody),
      story,
      visible: visibility.frameVisibility?.end,
      others: wardrobe?.othersEnd ?? {},
    }),
    imageNegativePrompt: normaliseNegative(
      "watermark, distorted anatomy, text artifacts, low quality" +
        castNegativeSuffix(cast),
    ),
  };
}

export function buildVideoPrompts(
  project: Project,
  scene: SceneDraft,
  cast: readonly Character[] = [],
  plans?: CreativePlans,
  wardrobe?: SceneWardrobe,
  family: ModelFamily = "unknown",
  budget: BudgetContext = {},
): Pick<ScenePrompts, "videoPromptSegment" | "videoNegativePrompt" | "promptQualityChecklist"> {
  const narration = scene.narrationText ? ` Voice-over: "${scene.narrationText}"` : "";
  const slice = sceneCreativeSlice(plans, scene);
  const change = wardrobeChangeClause(
    wardrobe?.within ?? [],
    cast,
    wardrobe?.start ?? {},
    wardrobe?.othersStart ?? {},
  );

  const seconds = scene.trimAtEndSeconds ?? scene.targetDurationSeconds;
  const spec = buildMediaPromptSpec(project, scene, plans, wardrobe);
  const spoken = dialogueClause(spec);
  const continuity = castContinuityClause(cast, change) ||
    (change
      ? ` Preserve subject identity, location, and lighting throughout.${change}`
      : " Preserve subject identity, wardrobe, location, and lighting throughout.");

  // v2 leads with the dominant action; v1 restated the static scene three times
  // and reached the camera in the fourth sentence.
  const body = config.flags.mediaPromptComposerV2
    ? renderVideoPrompt({ ...spec, continuity: [] }, {
        family,
        segmentSeconds: seconds,
        nativeAudio: hasNativeAudio(family),
        budget,
      })
    : sentence(scene.actionDescription) +
      `Camera: ${scene.cameraMovement.toLowerCase()}, evolving from the start frame to the end frame ` +
      `over ${seconds} seconds.` +
      (spoken ? ` ${spoken}` : "") +
      narration;

  return {
    videoPromptSegment:
      body +
      continuity,
    videoNegativePrompt: normaliseNegative(
      // Image-to-video has failure modes a still cannot have: the subject drifts
      // from the frame it started in, and the background reorganises itself
      // behind a moving camera.
      "flicker, jitter, warping, duplicated subjects, abrupt cuts, identity drift, " +
        "background deformation, unintended camera movement" +
        castNegativeSuffix(cast),
    ),
    promptQualityChecklist: [
      "continuity with visual bible",
      "clear subject and action",
      "start-to-end evolution described",
      ...(scene.dialogue?.length ? ["dialogue quoted inline for lip sync"] : []),
      ...(cast.length ? ["pinned character descriptions carried into the prompt"] : []),
      ...(slice.intent ? ["directorial intent applied"] : []),
      ...(slice.shotPlan ? ["cinematography shot plan applied"] : []),
      "negative prompt present",
    ],
  };
}
