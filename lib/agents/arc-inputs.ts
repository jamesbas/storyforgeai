import { approvedContract, type ConceptContract } from "@/lib/schemas/concept-contract";
import { latestExecution } from "@/lib/schemas/provenance";
import type { ProjectRecord } from "@/lib/schemas/storyboard";

/**
 * What an arc was planned for beyond the concept and the climax settings: the
 * creative direction selected and the approved Concept Contract revision.
 *
 * The Story Architect records them in `StoryPlan.writtenAgainst`, so an arc
 * written for one direction is not silently reused once another is chosen
 * (SPEC-013 §8.7). Pure, so the canvas can read it in the browser.
 */
export type ArcInputs = { selectedVariantId: string | null; contractRevision?: number };

export function arcInputsOf(source: {
  selectedVariant?: { id: string };
  contract?: ConceptContract;
}): ArcInputs {
  const revision = approvedContract(source.contract)?.revision;
  return {
    selectedVariantId: source.selectedVariant?.id ?? null,
    ...(revision !== undefined ? { contractRevision: revision } : {}),
  };
}

export type ArcInputChange = "direction" | "requirements";

/**
 * What has changed since the arc was written.
 *
 * An arc from before the direction was recorded is not judged on it: nothing
 * says which direction it was planned for, and calling every older arc stale
 * would rewrite them all. An unrecorded contract revision needs no such
 * allowance — it means the arc was planned without approved requirements,
 * which is exactly what it says.
 */
export function arcInputChanges(
  record: Pick<ProjectRecord, "storyPlan" | "selectedVariantId" | "conceptContract">,
): ArcInputChange[] {
  if (!record.storyPlan) return [];
  const then = record.storyPlan.writtenAgainst;
  const changes: ArcInputChange[] = [];
  if (then?.selectedVariantId !== undefined && then.selectedVariantId !== (record.selectedVariantId ?? null)) {
    changes.push("direction");
  }
  if ((then?.contractRevision ?? 0) !== (approvedContract(record.conceptContract)?.revision ?? 0)) {
    changes.push("requirements");
  }
  return changes;
}

/**
 * Whether the beats were edited by hand after the arc was last written. Those
 * beats are the user's now, so nothing replaces them without being asked.
 */
export function arcEditedByHand(record: Pick<ProjectRecord, "executions" | "history">): boolean {
  const writtenAt = latestExecution(record.executions, "story_plan")?.finishedAt;
  const editedAt = (record.history ?? [])
    .filter((entry) => entry.action === "story_plan.edited")
    .map((entry) => entry.at)
    .sort()
    .pop();
  return Boolean(editedAt && (!writtenAt || editedAt > writtenAt));
}
