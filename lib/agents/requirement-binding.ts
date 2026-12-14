import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";
import {
  approvedContract,
  type ConceptContract,
  type Requirement,
  type RequirementBinding,
} from "@/lib/schemas/concept-contract";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import { executeArtifact, providerCall, type ExecutionCollector } from "@/lib/agents/provenance";
import { BUILDER_VERSION, PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import { SOFT_REQUIREMENTS } from "@/lib/agents/concept-requirements";

/**
 * Which approved requirements each scene's image and video prompts must keep
 * (SPEC-013 Phase 2, the render-prompt handoff).
 *
 * The prompt writers used to see the scene card and nothing of the concept, so
 * whatever a card summarised away — the car's make, which seat someone is in,
 * that the place is a parking lot — had no way back into a frame. Handing them
 * every requirement is no better: most name no segment, and "she is left
 * breathless" would reach the opening shot. So the cards are read once to bind
 * each requirement to where it applies, and each frame is given only those.
 */

type BindableScene = Pick<
  SceneDraft,
  "id" | "sceneNumber" | "title" | "storyBeat" | "actionDescription" | "visualDescription"
>;

/** Relations that describe how things stand, not something that happens. */
const STANDING_PREDICATES = new Set(["inside", "outside", "seated_in", "adjacent_to", "wears"]);

/**
 * True wherever its subject is in view: who or what something is, the place,
 * and a standing arrangement such as who sits where. Bound throughout whatever
 * the model says, because leaving one out of a frame is exactly the drift this
 * exists to stop.
 */
export function standingRequirement(requirement: Requirement): boolean {
  if (requirement.segments?.length) return false;
  if (requirement.kind === "entity" || requirement.kind === "location") return true;
  return requirement.kind === "relationship" &&
    requirement.relation !== undefined &&
    STANDING_PREDICATES.has(requirement.relation.predicate);
}

/** A short fingerprint of what a card says, so a card edited since is bound again. */
export function cardFingerprint(scene: BindableScene): string {
  const text = [scene.title, scene.storyBeat, scene.actionDescription, scene.visualDescription].join("\n");
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = (Math.imul(hash, 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

/** Whether a stored binding was made for this revision and exactly these cards. */
export function bindingIsCurrent(
  contract: ConceptContract,
  binding: RequirementBinding | undefined,
  scenes: readonly BindableScene[],
): binding is RequirementBinding {
  if (!binding || binding.revision !== contract.revision || binding.scenes.length !== scenes.length) {
    return false;
  }
  const stored = new Map(binding.scenes.map((entry) => [entry.sceneId, entry.card]));
  return scenes.every((scene) => stored.get(scene.id) === cardFingerprint(scene));
}

export const REQUIREMENT_BINDER_SYSTEM = [
  "You are the Requirement Binder for a film storyboarding system. The user message holds the",
  "requirements the writer approved for the film (requirements: id, kind, statement) and the",
  "storyboard's scene cards in order (scenes: number, title, beat, action). Decide where each",
  "requirement applies, so each scene's image and video prompts are asked for exactly the",
  "requirements that scene shows.",
  "",
  "Return JSON with:",
  "- throughout: the ids of requirements true in every scene where their subject is in view —",
  "  who someone is, how they look and what they wear, where they sit or stand, the place, the",
  "  vehicle, the time of day, anything that holds for the whole film;",
  "- scenes: one entry per scene, with its number and ids: the requirements that scene shows",
  "  happening, or that begin, hold for a while or end in it.",
  "",
  "Rules:",
  "- An event belongs only to the scenes whose cards show it, never to the whole film.",
  "- A state that begins with an event starts at that event's scene and continues until the",
  "  scene that ends it; list it under each of those scenes.",
  "- An id in throughout is not repeated under a scene.",
  "- Leave out a requirement no scene shows rather than forcing it onto the nearest one.",
  "- Use only the ids given.",
  "Return only valid JSON.",
].join("\n");

/** What the model returns. No length limits: llama.cpp cannot express them in a grammar. */
export const requirementBindingAnswerSchema = z.object({
  throughout: maybe(z.array(z.string())),
  scenes: maybe(z.array(z.object({ number: z.number(), ids: z.array(z.string()) }))),
});
export type RequirementBindingAnswer = z.infer<typeof requirementBindingAnswerSchema>;

/**
 * The model's answer, held to the rules it cannot be trusted with: only known
 * ids, a requirement with segments goes exactly there, a standing fact goes
 * everywhere, and what is throughout is not listed again under a scene.
 */
export function bindingFromAnswer(
  answer: RequirementBindingAnswer,
  contract: ConceptContract,
  scenes: readonly BindableScene[],
): RequirementBinding {
  const requirements = contract.requirements;
  const known = new Map(requirements.map((r) => [r.id.toUpperCase(), r.id]));
  const idOf = (raw: string) => known.get(raw.trim().toUpperCase());
  const segmented = new Set(requirements.filter((r) => r.segments?.length).map((r) => r.id));

  const throughout = new Set(
    (answer.throughout ?? []).map(idOf).filter((id): id is string => id !== undefined && !segmented.has(id)),
  );
  for (const requirement of requirements) if (standingRequirement(requirement)) throughout.add(requirement.id);

  const byNumber = new Map<number, Set<string>>();
  for (const entry of answer.scenes ?? []) {
    const ids = byNumber.get(Math.trunc(entry.number)) ?? new Set<string>();
    for (const raw of entry.ids) {
      const id = idOf(raw);
      if (id && !throughout.has(id) && !segmented.has(id)) ids.add(id);
    }
    byNumber.set(Math.trunc(entry.number), ids);
  }
  for (const requirement of requirements) {
    for (const number of requirement.segments ?? []) {
      const ids = byNumber.get(number) ?? new Set<string>();
      ids.add(requirement.id);
      byNumber.set(number, ids);
    }
  }

  const order = (ids: Iterable<string>) => {
    const set = new Set(ids);
    return requirements.map((r) => r.id).filter((id) => set.has(id));
  };
  const bound = new Set([...throughout, ...[...byNumber.values()].flatMap((ids) => [...ids])]);
  return {
    revision: contract.revision,
    throughout: order(throughout),
    scenes: scenes.map((scene) => ({
      sceneId: scene.id,
      card: cardFingerprint(scene),
      requirementIds: order(byNumber.get(scene.sceneNumber) ?? []),
    })),
    unbound: requirements.map((r) => r.id).filter((id) => !bound.has(id)),
  };
}

/** Without a model: standing facts and exclusions throughout, segment-scoped ones where they say. */
export function deterministicBinding(contract: ConceptContract, scenes: readonly BindableScene[]): RequirementBinding {
  return bindingFromAnswer(
    {
      throughout: contract.requirements
        .filter((r) => !r.segments?.length && r.kind === "exclusion")
        .map((r) => r.id),
    },
    contract,
    scenes,
  );
}

/**
 * Bind the approved requirements to these scenes, reusing a binding still
 * current for them. Undefined without an approved contract that states
 * something, so a project without one makes no call.
 *
 * `fresh` is true only for a binding the model wrote, which is the only kind
 * worth saving: a stored fallback would count as current and stand in for a
 * real reading of the cards from then on.
 */
export async function ensureRequirementBinding(
  contract: ConceptContract | undefined,
  scenes: readonly BindableScene[],
  provider: PlanningProvider | null,
  options: { onExecution?: ExecutionCollector; correlationId?: string } = {},
): Promise<{ binding: RequirementBinding; fresh: boolean } | undefined> {
  const approved = approvedContract(contract);
  if (!approved?.requirements.length || scenes.length === 0) return undefined;
  if (bindingIsCurrent(approved, approved.binding, scenes)) return { binding: approved.binding, fresh: false };
  if (!provider) return { binding: deterministicBinding(approved, scenes), fresh: false };

  const user = JSON.stringify({
    requirements: approved.requirements.map((r) => ({ id: r.id, kind: r.kind, statement: r.statement })),
    scenes: scenes.map((scene) => ({
      number: scene.sceneNumber,
      title: scene.title,
      beat: scene.storyBeat,
      action: scene.actionDescription,
    })),
  });
  const { value, execution } = await executeArtifact<RequirementBinding>({
    artifact: "requirement_binding",
    scope: "project",
    correlationId: options.correlationId,
    promptVersion: PROMPT_VERSIONS.requirementBinding,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: options.onExecution,
    llm: async () => {
      const result = await providerCall(provider, REQUIREMENT_BINDER_SYSTEM, user, requirementBindingAnswerSchema, {
        systemPromptScope: "storyboard",
      })();
      return result.ok ? { ...result, value: bindingFromAnswer(result.value, approved, scenes) } : result;
    },
    outcome: (binding) =>
      binding.unbound.length ? { detail: `no scene shows ${binding.unbound.join(", ")}` } : {},
    fallback: () => deterministicBinding(approved, scenes),
  });
  return { binding: value, fresh: execution.source === "llm" };
}

/** The contract carrying a binding worth keeping, or unchanged. */
export function contractWithBinding<C extends ConceptContract | undefined>(
  contract: C,
  bound: { binding: RequirementBinding; fresh: boolean } | undefined,
): C {
  return contract && bound?.fresh ? { ...contract, binding: bound.binding } : contract;
}

/**
 * The approved requirements bound to one scene, in contract order: everything
 * throughout plus what the scene itself shows, without the ones no frame can
 * show. Empty without an approved contract. A binding from another revision is
 * ignored rather than trusted, and the deterministic one stands in.
 */
export function sceneRequirements(
  contract: ConceptContract | undefined,
  binding: RequirementBinding | undefined,
  scene: BindableScene,
): Requirement[] {
  const approved = approvedContract(contract);
  if (!approved?.requirements.length) return [];
  const scoped = binding && binding.revision === approved.revision ? binding : deterministicBinding(approved, [scene]);
  const own = scoped.scenes.find((entry) => entry.sceneId === scene.id)?.requirementIds ?? [];
  const ids = new Set([...scoped.throughout, ...own]);
  return approved.requirements.filter((r) => ids.has(r.id) && r.observable !== "never");
}

/** The requirements one scene's prompts are given, as the prompt writers see them. */
export type SceneRequirementsPayload = {
  instruction: string;
  items: { id: string; statement: string; strength: "hard" | "soft" }[];
};

/**
 * The approved requirements this scene must keep: everything bound throughout,
 * plus what the scene itself shows. A requirement no frame can show
 * (`observable: "never"`) is left out. Undefined when there is nothing to say,
 * so a project without a contract sends exactly the bytes it always did.
 */
export function sceneRequirementsPayload(
  contract: ConceptContract | undefined,
  binding: RequirementBinding | undefined,
  scene: BindableScene,
): SceneRequirementsPayload | undefined {
  const items = sceneRequirements(contract, binding, scene)
    .map((r) => ({ id: r.id, statement: r.statement, strength: r.strength }));
  if (!items.length) return undefined;
  return {
    instruction:
      "Approved requirements for this scene. State each one this frame can show, in plain physical " +
      "words; they outrank the scene card's wording.",
    items,
  };
}

/** Tells a prompt writer the scene's requirements outrank everything else it is given. */
export function sceneRequirementsDirective(contract: ConceptContract | undefined): string {
  const approved = approvedContract(contract);
  if (!approved?.requirements.length) return "";
  return (
    " The user approved the requirements in the user message (requirements.items): facts this " +
    "scene must keep. They outrank the scene card, the plans and the Visual Bible. State each one " +
    "this frame can show, in plain physical words, and contradict none of them; name the place, the " +
    "vehicle and every seat as they do. " +
    SOFT_REQUIREMENTS[approved.adherence]
  );
}
