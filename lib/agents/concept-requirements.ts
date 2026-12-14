import {
  approvedContract,
  type AdherenceMode,
  type ConceptContract,
} from "@/lib/schemas/concept-contract";

/**
 * The approved Concept Contract as the planning agents see it (SPEC-013 §8.6).
 *
 * Statements only: the quotes, entities and relations exist so a requirement
 * can be checked, and an agent writing a plan needs the requirement, not its
 * evidence. Absent unless an approved contract states something, so every
 * payload of a project without one is exactly what it was before.
 */
export type ConceptRequirementsPayload = {
  adherence: AdherenceMode;
  requirements: { id: string; statement: string; strength: "hard" | "soft"; segments?: number[] }[];
};

export function conceptRequirementsPayload(
  contract: ConceptContract | undefined,
): ConceptRequirementsPayload | undefined {
  const approved = approvedContract(contract);
  if (!approved?.requirements.length) return undefined;
  return {
    adherence: approved.adherence,
    requirements: approved.requirements.map((requirement) => ({
      id: requirement.id,
      statement: requirement.statement,
      strength: requirement.strength,
      ...(requirement.segments?.length ? { segments: requirement.segments } : {}),
    })),
  };
}

export const SOFT_REQUIREMENTS: Record<AdherenceMode, string> = {
  strict: "Soft requirements hold as firmly as hard ones.",
  balanced: "A soft requirement may give way where the story needs it; a hard one never does.",
  exploratory: "Soft requirements are the user's preferences: follow them where they fit.",
};

/**
 * Tells a planning agent the requirements outrank everything else it is given.
 *
 * No mode lets a planner break a hard requirement. Proposing a different story
 * is the Variant Explorer's job, and a change to a hard fact reaches the
 * contract only through the user approving it.
 */
export function conceptRequirementsDirective(contract: ConceptContract | undefined): string {
  const payload = conceptRequirementsPayload(contract);
  if (!payload) return "";
  return (
    " The user approved the conceptRequirements in the user message. They are the highest " +
    "authority in this request: no plan, selected direction, brief, Visual Bible entry or cast " +
    "description overrides a hard requirement, and nothing you write may contradict one. Each " +
    "applies to the segments it lists, or to the whole piece when it lists none. " +
    SOFT_REQUIREMENTS[payload.adherence] +
    " Where the requirements say nothing, decide freely."
  );
}
