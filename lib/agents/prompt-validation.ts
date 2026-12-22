import { editGateContext, gateImagePrompt, missingStateFacts, wardrobeConflicts, type ImageGateContext } from "@/lib/agents/prompt-gate";
import { framePromptBody } from "@/lib/agents/scene-cast";
import { sceneFrameParticipants } from "@/lib/agents/frame-contract";
import { fiboPromptText } from "@/lib/agents/fibo-prompt";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import type { Scene } from "@/lib/schemas/storyboard";
import type { Project } from "@/lib/schemas/project";
import type { Character } from "@/lib/schemas/character";
import type { VisualBible } from "@/lib/schemas/agents";
import { frameWardrobeByName, wardrobeTimeline } from "@/lib/agents/wardrobe";
import { visibilityFromPrompts } from "@/lib/agents/frame-contract";
import { gateVideoPrompt, type VideoGateContext } from "@/lib/agents/video-prompt-gate";
import { storyCharacters } from "@/lib/agents/cast";
import { identityAnchors, missingComplexion } from "@/lib/agents/identity";
import { requirementDrops, sceneRequirementChecks } from "@/lib/agents/requirement-gate";
import type { ConceptContract } from "@/lib/schemas/concept-contract";
import { sceneStateTimeline, stateFacts } from "@/lib/agents/scene-state";
import type { SceneStates } from "@/lib/schemas/scene-state";
import { countWords, imageEncoderWords } from "@/lib/agents/media-prompt-spec";
import { textEncoderFor, type ImageRenderTarget, type ImageTextEncoder } from "@/lib/wangp/image-capabilities";
import { promptTokens } from "@/lib/wangp/prompt-tokens";
import { config } from "@/lib/config";
import { DEFAULT_SCENE_CONTINUITY } from "@/lib/types";

/**
 * A frame prompt that names someone without the skin tone or ethnicity their
 * description states.
 *
 * Not checked on an edit prompt: an edit keeps the faces of the frame it is
 * given, so identity travels in the picture rather than the words.
 */
export function identityWarnings(
  text: string,
  frame: "start" | "end",
  context: ImageGateContext,
): string[] {
  if (!context.identities?.length) return [];
  const visible = context.frameParticipants?.[frame].names ?? context.scene.frameVisibility?.[frame];
  return missingComplexion(text, context.identities, visible)
    .map((name) => `${frame}: identity_missing (${name})`);
}

export function imagePromptWarnings(
  text: string,
  frame: "start" | "end",
  context: ImageGateContext,
  kind: "frame" | "edit" = "frame",
): string[] {
  const prose = fiboPromptText(text);
  // A structured prompt has nowhere the composer can state a skin tone, so
  // flagging it would ask for a fix nothing can apply.
  const structured = text.trimStart().startsWith("{");
  // An edit keeps the picture it edits, people, place and seating included; a
  // structured prompt describes people in fields rather than sentences.
  const gate = kind === "edit" ? editGateContext(context) : structured ? { ...context, peopleElsewhere: true } : context;
  const dropped = gate.requirements?.length ? requirementDrops(prose, gate.requirements) : [];
  return [
    ...gateImagePrompt(prose, frame, gate).map((code) =>
      code === "requirement_dropped" && dropped.length
        ? `${frame}: ${code} (${dropped.map((d) => d.id).join(", ")})`
        : code === "state_missing_in_prompt"
          ? `${frame}: ${code} (${missingStateFacts(prose, frame, gate).map((fact) => fact.sentence).join(" ")})`
          : `${frame}: ${code}`),
    ...wardrobeConflicts(prose, context.wardrobeByPerson?.[frame] ?? {}, context.knownParticipants)
      .map((message) => `${frame}: ${message}`),
    ...(kind === "frame" && !structured ? identityWarnings(prose, frame, context) : []),
    // No count in the text: a fix is refused for any warning it adds, and a
    // prompt one word longer would otherwise read as a new problem.
    ...(isTooLong(proseLength(prose, context))
      ? [`${frame}: ${context.encoderReadsPastWithReferences ? "prompt_long_with_references" : "prompt_too_long"}`]
      : []),
  ];
}

type PromptLength = { counted: "tokens" | "words"; length: number; limit: number };

const isTooLong = (measured: PromptLength | undefined) => measured !== undefined && measured.length > measured.limit;

function proseLength(
  prose: string,
  context: Pick<ImageGateContext, "encoderWords" | "encoderTokens" | "tokenizer">,
): PromptLength | undefined {
  if (context.encoderTokens !== undefined) {
    const tokens = promptTokens(prose, context);
    if (tokens !== undefined) return { counted: "tokens", length: tokens, limit: context.encoderTokens };
  }
  return context.encoderWords ? { counted: "words", length: countWords(prose), limit: context.encoderWords } : undefined;
}

/**
 * How an image prompt's length is checked against what the model's text
 * encoder reads: in exact tokens where the server has registered the
 * encoder's tokenizer (SPEC-017), otherwise in words against the estimate.
 * Undefined for an encoder with no limit.
 */
export function imagePromptLength(
  text: string,
  context: Pick<ImageGateContext, "encoderWords" | "encoderTokens" | "tokenizer">,
): PromptLength | undefined {
  return proseLength(fiboPromptText(text), context);
}

export function basicImageContext(
  scene: SceneDraft,
  known: readonly string[],
  wardrobe: { start: Record<string, string>; end: Record<string, string> },
): ImageGateContext {
  const bible = known.map((name) => ({ name, description: "" }));
  return {
    scene, participants: [], explicit: false,
    frameParticipants: sceneFrameParticipants(scene, [], bible),
    knownParticipants: known, wardrobeByPerson: wardrobe,
  };
}

export function storedSceneImageContext(
  project: Project,
  scene: Scene,
  cast: readonly Character[],
  bible?: VisualBible,
  scenes: readonly Scene[] = [scene],
  /** The project's contract; its binding scopes the requirements to this scene. */
  contract?: ConceptContract,
  /**
   * The model the keyframes will render on (`resolveImageRenderTarget`). Absent,
   * the pin's encoder is read from its name, so no caller has to ask WanGP;
   * the render checks again against the model that actually runs.
   */
  target?: Pick<ImageRenderTarget, "warnWords" | "textEncoder">,
  /** The recorded physical states. Used only where the project tracks them. */
  states?: SceneStates,
): ImageGateContext {
  const wardrobe = wardrobeTimeline(project, scenes, cast, bible).get(scene.id);
  const known = [...new Set([
    ...cast.map((person) => person.name), ...(bible?.characters ?? []).map((person) => person.name),
    ...(scene.charactersPresent ?? []), ...Object.keys(wardrobe?.othersStart ?? {}),
    ...Object.values(scene.frameVisibility ?? {}).flat(),
  ])];
  const current = scene.frameVisibility ? scene : {
    ...scene, frameVisibility: visibilityFromPrompts(scene.prompts.startFramePrompt, scene.prompts.endFramePrompt, known),
  };
  const story = storyCharacters(bible, cast);
  const requirements = sceneRequirementChecks(contract, contract?.binding, scene);
  const pin = project.imageModel || config.wangp.imageModel;
  const encoder = target ? target.textEncoder : pin ? textEncoderFor(pin) : undefined;
  const encoderWords = target ? target.warnWords : encoder ? imageEncoderWords(encoder) : undefined;
  const basic = basicImageContext(current, known, {
    start: frameWardrobeByName(wardrobe, "start", cast, current.frameVisibility?.start),
    end: frameWardrobeByName(wardrobe, "end", cast, current.frameVisibility?.end),
  });
  // The scene being judged may be an edit not yet in the list.
  const physical = sceneStateTimeline(project, scenes.map((s) => (s.id === scene.id ? scene : s)), states).get(scene.id);
  // An opening that carries on is the last scene's closing image, and is answered for there.
  const carriesOn = physical?.seam !== undefined &&
    (project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "reuse_end_frame";
  const facts = (frame: "start" | "end") => frame === "start" && carriesOn ? []
    : stateFacts(physical!, frame, basic.frameParticipants?.[frame].names ?? []);
  return {
    ...basic,
    ...(physical ? { stateFacts: { start: facts("start"), end: facts("end") } } : {}),
    identities: identityAnchors([
      ...cast,
      ...story.map((person) => ({ name: person.name, description: person.identity })),
    ]),
    ...(requirements.length ? { requirements } : {}),
    ...(encoderWords ? { encoderWords, ...encoderTokenFields(encoder) } : {}),
  };
}

/**
 * The exact-count fields for an encoder with a verified tokenizer (SPEC-017).
 * Read only where the server has registered that tokenizer; elsewhere the
 * check stays in words.
 */
export function encoderTokenFields(
  encoder: Pick<ImageTextEncoder, "usableTokens" | "tokenizer"> | undefined,
): Pick<ImageGateContext, "encoderTokens" | "tokenizer"> {
  return encoder?.tokenizer && encoder.usableTokens !== undefined
    ? { encoderTokens: encoder.usableTokens, tokenizer: encoder.tokenizer }
    : {};
}

export function videoContextFromImage(scene: SceneDraft, context: ImageGateContext): VideoGateContext {
  return {
    scene,
    participants: [...new Set([
      ...(context.frameParticipants?.start.names ?? []), ...(context.frameParticipants?.end.names ?? []),
    ])],
    wardrobe: context.wardrobeByPerson?.start,
    allowedWardrobeChanges: [...new Set([
      ...(scene.wardrobeChanges ?? []).map((change) => change.character),
      ...Object.keys(context.wardrobeByPerson?.end ?? {}).filter((name) =>
        context.wardrobeByPerson?.start[name] !== context.wardrobeByPerson?.end[name]),
    ])],
  };
}

export function storedPromptWarnings(scene: Scene, context: ImageGateContext): string[] {
  return [...new Set([
    ...imagePromptWarnings(scene.prompts.startFramePrompt, "start", context),
    ...imagePromptWarnings(scene.prompts.endFramePrompt, "end", context),
    ...(scene.prompts.endFrameEditPrompt
      ? imagePromptWarnings(scene.prompts.endFrameEditPrompt, "end", context, "edit").map((warning) => `edit: ${warning}`) : []),
    ...(scene.prompts.videoPromptFamily === "deferred" ? [] :
      gateVideoPrompt(scene.prompts.videoPromptSegment, {
        ...videoContextFromImage(scene, context),
        startFrame: scene.prompts.startFramePrompt, endFrame: scene.prompts.endFramePrompt,
      }).map((warning) => `video: ${warning}`)),
  ])];
}
