import type { Project } from "@/lib/schemas/project";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import { containsQuote } from "@/lib/schemas/concept-contract";
import {
  sceneStateAnswerSchema,
  type FrameState,
  type SceneState,
  type SceneStateAnswer,
  type SceneStates,
} from "@/lib/schemas/scene-state";
import type { FailureReason } from "@/lib/schemas/provenance";
import type { PlanningProvider, ProviderResult } from "@/lib/agents/llm/provider";
import { composeExecution, providerCall, type ExecutionCollector } from "@/lib/agents/provenance";
import { PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import { currentState, physicalChecksOn, sceneStateTimeline, unreadScenes } from "@/lib/agents/scene-state";
import type { ProgressReporter } from "@/lib/agents/types";
import { cardFingerprint } from "@/lib/storyboard/card-fingerprint";

/**
 * Reads the finished scene cards for where every body and object is, once, so
 * the prompts and the Scene Check have something firmer than prose to go by.
 *
 * Its own small call rather than fields on the storyboard card: that request is
 * already near the model's limit, and one malformed field there can lose a whole
 * batch of cards.
 */

type ReadableScene = Pick<
  SceneDraft,
  "id" | "title" | "storyBeat" | "actionDescription" | "visualDescription" | "frameVisibility" | "transitionIn"
>;

/** Cards per call: the size the prompt was tried at. */
export const STATE_BATCH_SCENES = 6;

/** The wording that passed its trial. A change to it needs the trial run again. */
export const SCENE_STATE_SYSTEM = [
  "You are the Scene State Reader for a film storyboarding system. The user message holds consecutive",
  "scene cards in order (cards: number, title, beat, visual, action, visible; visual is what is seen,",
  "action what happens, and both are true of the same card) and, when there is one, the state",
  "the scene before them ended in (previousEnd). For each card, record where every person's body and",
  "every important object is at the first instant (start) and at the last instant (end), so later",
  "steps can notice when something changes without a reason. You record what the card says. You never",
  "improve it, and you never correct it when it seems wrong.",
  "",
  "Return JSON with scenes: one entry per card, with its number, start, end and changes.",
  "start and end each have:",
  "- people: everyone in the scene at that instant. For each: name, as the card writes it; posture;",
  "  place, a few words on where they are; leftHand and rightHand, each with does (free, holds,",
  "  touches, reaches, bound or unstated), target (what it holds, touches or reaches for, or an empty",
  "  string) and height (above_head, head, chest, waist, floor or unstated); and restraint, with",
  "  state (held when something ties, cuffs, clips or locks them in place, free when the card shows",
  "  they are not held, unstated otherwise), by (what holds them) and to (what it is fixed to).",
  "- objects: only things someone holds, wears in a pocket, passes, or acts on. For each: name, the",
  "  same words every time; holder, the name of the person who has it, or nobody when it rests",
  "  somewhere, or unstated; where, a few words.",
  "changes: each time a restraint begins or ends, or an object passes to or from someone, between",
  "start and end: subject, change, and cause, the exact words of the card that make it happen, copied",
  "character for character.",
  "",
  "Rules:",
  "- The start of a card is the end of the one before it, unless the card says otherwise.",
  "- Something not mentioned again stays as it was. Use unstated for what no card has told you.",
  "- When a card says 'one hand' without saying which, use the right hand, or the left when the right",
  "  already has something to do.",
  "- Give a hand's height from what the card says about the arm, not from what it reaches for.",
  "- A person who has not come in yet is not in start.",
  "Return only valid JSON.",
].join("\n");

/** What this answer says of one card, holding each change to words the card really has. */
function stateFrom(entry: SceneStateAnswer["scenes"][number], scene: ReadableScene): SceneState {
  const card = [scene.title, scene.storyBeat, scene.visualDescription, scene.actionDescription].join("\n");
  return {
    card: cardFingerprint(scene),
    start: entry.start,
    end: entry.end,
    changes: (entry.changes ?? []).filter((change) => containsQuote(card, change.cause)),
    source: "model",
  };
}

/** Consecutive scenes to read, in calls of at most `STATE_BATCH_SCENES`. */
function batchesOf(scenes: readonly ReadableScene[], stale: ReadonlySet<string>): { from: number; scenes: ReadableScene[] }[] {
  const batches: { from: number; scenes: ReadableScene[] }[] = [];
  scenes.forEach((scene, index) => {
    if (!stale.has(scene.id)) return;
    const last = batches.at(-1);
    if (last && last.from + last.scenes.length === index && last.scenes.length < STATE_BATCH_SCENES) last.scenes.push(scene);
    else batches.push({ from: index, scenes: [scene] });
  });
  return batches;
}

/**
 * Every scene's physical state, reading only the cards that have none or have
 * changed since. Undefined, and no call, unless the project tracks it.
 *
 * A state edited by hand is never read over. Once its card changes it is out of
 * date and simply not used, until the user saves it again or asks for the card
 * to be read. A batch that fails leaves its scenes without a state: every use of
 * one is optional, and a guess stored here would stand in for a reading.
 *
 * `fresh` is true when something was read, which is when the result is worth saving.
 */
export async function ensureSceneStates(
  project: Pick<Project, "physicalChecks" | "style" | "sceneContinuity">,
  scenes: readonly ReadableScene[],
  stored: SceneStates | undefined,
  provider: PlanningProvider | null,
  options: {
    onExecution?: ExecutionCollector;
    correlationId?: string;
    onProgress?: ProgressReporter;
    /** Read only this scene's card, leaving any other that is out of date. */
    only?: string;
    /** Asked before each call. What was read by then is kept. */
    shouldStop?: () => boolean;
  } = {},
): Promise<{ states: SceneStates; fresh: boolean } | undefined> {
  if (!physicalChecksOn(project) || !scenes.length) return undefined;
  const states: SceneStates = { ...stored };
  const stale = new Set(unreadScenes(scenes, states)
    .filter((scene) => options.only === undefined || scene.id === options.only)
    .map((scene) => scene.id));
  if (!stale.size || !provider) return { states, fresh: false };

  const startedAt = new Date();
  const batches = batchesOf(scenes, stale);
  let read = 0;
  let model: string | undefined;
  let format: string | undefined;
  let failure: { reason: FailureReason; detail?: string } | undefined;
  for (const [index, batch] of batches.entries()) {
    if (options.shouldStop?.()) break;
    options.onProgress?.({ phase: "Reading the physical state", done: index, total: batches.length });
    const before = scenes[batch.from - 1];
    const previousEnd: FrameState | undefined = before && sceneStateTimeline(project, scenes, states).get(before.id)?.end;
    const user = JSON.stringify({
      cards: batch.scenes.map((scene, i) => ({
        // Its place in the list: a scene just inserted has no number of its own yet.
        number: batch.from + i + 1,
        title: scene.title,
        beat: scene.storyBeat,
        visual: scene.visualDescription,
        action: scene.actionDescription,
        visible: scene.frameVisibility ?? null,
        transitionIn: scene.transitionIn,
      })),
      ...(previousEnd ? { previousEnd } : {}),
    });
    let result: ProviderResult<SceneStateAnswer>;
    try {
      result = await providerCall(provider, SCENE_STATE_SYSTEM, user, sceneStateAnswerSchema, {
        systemPromptScope: "storyboard",
      })();
    } catch (error) {
      result = {
        ok: false, provider: provider.name, reason: "request_failed",
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    model = result.model ?? model;
    format = result.format ?? format;
    if (!result.ok) {
      failure = { reason: result.reason, detail: result.detail };
      continue;
    }
    const byNumber = new Map(result.value.scenes.map((entry) => [Math.trunc(entry.number), entry]));
    batch.scenes.forEach((scene, i) => {
      const entry = byNumber.get(batch.from + i + 1);
      if (!entry) return;
      states[scene.id] = stateFrom(entry, scene);
      read += 1;
    });
  }

  const missed = scenes.flatMap((scene, i) => stale.has(scene.id) && !currentState(states, scene) ? [i + 1] : []);
  options.onExecution?.(composeExecution({
    artifact: "scene_states",
    scope: "project",
    correlationId: options.correlationId,
    promptVersion: PROMPT_VERSIONS.sceneState,
    provider: provider.name,
    model,
    format,
    source: !missed.length ? "llm" : read ? "hybrid" : "deterministic",
    fallbackReason: missed.length ? failure?.reason ?? "short_collection" : undefined,
    detail: missed.length
      ? [`no physical state for scene ${missed.join(", ")}`, failure?.detail].filter(Boolean).join("; ")
      : undefined,
    attempted: { total: stale.size, fromLlm: read },
    startedAt,
  }));
  return { states, fresh: read > 0 };
}