import { conceptRequirementsPayload } from "@/lib/agents/concept-requirements";
import type { WorldBible } from "@/lib/schemas/canvas";
import type { ConceptContract } from "@/lib/schemas/concept-contract";

/**
 * The World Bible's rules as the Story Architect sees them.
 *
 * Every later planner receives the whole bible, but the arc was written without
 * it, so a beat could need something the bible forbids and the storyboard was
 * left to reconcile the two. Only the three lists a beat can break are sent;
 * locations, motifs and anchors describe how a scene looks, not what may happen.
 */
export type WorldRules = Partial<
  Pick<WorldBible, "universeRules" | "continuityConstraints" | "forbiddenContradictions">
>;

/**
 * A rule about a numbered segment restates the arc the bible was written beside.
 *
 * Half the stored bibles have one ("in segment 5 the door is unlocked"). Sent
 * back, it would hold a rewritten arc to the plot it is meant to replace.
 */
const NUMBERED_SEGMENT = /\b(?:segments?|scenes?|beats?)\s*#?\d/i;

const worldFacts = (rules: readonly string[] | undefined): string[] | undefined => {
  const kept = (rules ?? []).filter((rule) => rule.trim() && !NUMBERED_SEGMENT.test(rule));
  return kept.length ? kept : undefined;
};

export function worldRulesPayload(worldBible: WorldBible | undefined): WorldRules | undefined {
  const rules: WorldRules = {
    universeRules: worldFacts(worldBible?.universeRules),
    continuityConstraints: worldFacts(worldBible?.continuityConstraints),
    forbiddenContradictions: worldFacts(worldBible?.forbiddenContradictions),
  };
  return Object.values(rules).some(Boolean) ? rules : undefined;
}

/**
 * Binds the arc to the world's rules, below what the user asked for.
 *
 * A bible is written by a model and can outlive a change of direction, so it
 * never overrides the concept, the brief (which carries the selected direction)
 * or an approved requirement.
 */
export function worldRulesDirective(
  rules: WorldRules | undefined,
  contract: ConceptContract | undefined,
): string {
  if (!rules) return "";
  const first = conceptRequirementsPayload(contract)
    ? "The approved conceptRequirements, the concept and the brief"
    : "The concept and the brief";
  return (
    " worldRules in the user message are this world's rules, from its World Bible. Every beat " +
    `must be able to happen under them, and none may break one. ${first} come first: where a rule ` +
    "contradicts them, follow them and ignore that rule."
  );
}