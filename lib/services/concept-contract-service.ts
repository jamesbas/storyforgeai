import { randomUUID } from "node:crypto";
import { repository } from "@/lib/db/store";
import { PrerequisiteError, ValidationError } from "@/lib/errors";
import { conceptContractAgent } from "@/lib/agents/concept-contract-agent";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import {
  conceptContractUpdateSchema,
  contractIssues,
  nextRequirementId,
  revisedContract,
  type ConceptContract,
  type ConceptContractUpdate,
  type ContractContent,
  type Requirement,
} from "@/lib/schemas/concept-contract";
import { appendExecution, type ArtifactExecution } from "@/lib/schemas/provenance";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { trackAgentRun } from "@/lib/services/agent-runs";
import { conceptHash } from "@/lib/services/concept-origin";
import { appendHistory, getProjectRecord } from "@/lib/services/project-service";
import { assertIdle } from "@/lib/services/scene-feedback-service";
import { logEvent } from "@/lib/telemetry";

/**
 * Finding, editing and approving a project's Concept Contract (SPEC-013,
 * slices 3–4). Nothing here reaches an agent: an approved contract is read by
 * the planning stages through `concept-requirements.ts`.
 */

/**
 * The words requirements are drawn from. `typed` is what the user wrote before
 * accepting any suggestion; a project from before that was recorded has only
 * the saved concept, which then counts as theirs.
 */
export function contractSource(record: ProjectRecord): { typed: string; saved: string } {
  return { typed: record.conceptOrigin?.typed ?? record.project.concept, saved: record.project.concept };
}

/**
 * Ask the reader for the concept's requirements and store them as a draft.
 *
 * A contract that was approved is replaced too, and is a draft again until the
 * user approves the new lists — the panel says so before it is pressed.
 */
export async function extractConceptContract(projectId: string): Promise<ProjectRecord> {
  const before = await getProjectRecord(projectId);
  await assertIdle(projectId, "finding the concept's requirements");
  return trackAgentRun(projectId, "contract", "Concept requirements", async () => {
    const texts = contractSource(before);
    const executions: ArtifactExecution[] = [];
    const found = await conceptContractAgent({ ...texts, project: before.project }, getPlanningProvider(), {
      onExecution: (execution) => executions.push(execution),
      correlationId: randomUUID(),
    });
    const { dropped, ...lists } = found;

    // Read again after the model call, so the write carries nothing stale.
    const record = await getProjectRecord(projectId);
    const previous = record.conceptContract;
    const now = new Date().toISOString();
    const content: ContractContent = { adherence: previous?.adherence ?? "strict", ...lists };
    const anchored = { originalConcept: texts.typed, originalConceptHash: conceptHash(texts.typed) };
    const contract: ConceptContract = previous
      ? revisedContract({ ...previous, ...anchored }, content, false, now)
      : { version: 1, revision: 1, approval: "draft", ...anchored, ...content };
    const issues = contractIssues(contract);
    if (issues.length) {
      throw new Error(`The concept reader produced an unsound contract: ${issues.map((i) => i.code).join(", ")}`);
    }

    const updated: ProjectRecord = {
      ...record,
      conceptContract: contract,
      executions: executions.reduce<ArtifactExecution[] | undefined>(
        (all, execution) => appendExecution(all, execution),
        record.executions,
      ),
      history: appendHistory(
        record,
        "concept_contract.found",
        `${contract.requirements.length} requirements, ${contract.proposals.length} proposals`,
      ),
    };
    await repository.update(projectId, updated);
    logEvent("concept_contract.found", {
      projectId,
      requirements: contract.requirements.length,
      proposals: contract.proposals.length,
      dropped,
    });
    return updated;
  });
}

/** Trim what the panel sent, drop empty entries, and number what is new. */
function cleanedContent(input: ConceptContractUpdate, previous: ConceptContract): ContractContent {
  const tidy = (requirement: Requirement): Requirement => ({
    ...requirement,
    id: requirement.id.trim(),
    statement: requirement.statement.replace(/\s+/g, " ").trim(),
  });
  const requirements = input.requirements.map(tidy).filter((requirement) => requirement.statement);
  const proposals = input.proposals.map(tidy).filter((requirement) => requirement.statement);
  // Past the highest id in use now or before, so a deleted id is not handed out again.
  let next = Number(nextRequirementId({
    requirements: [...requirements, ...previous.requirements],
    proposals: [...proposals, ...previous.proposals],
  }).slice(1));
  const numbered = (requirement: Requirement): Requirement =>
    requirement.id ? requirement : { ...requirement, id: `R${String(next++).padStart(2, "0")}` };
  const lines = (items: readonly string[]) =>
    items.map((item) => item.replace(/\s+/g, " ").trim()).filter(Boolean);

  return {
    adherence: input.adherence,
    requirements: requirements.map(numbered),
    proposals: proposals.map(numbered),
    flexible: lines(input.flexible),
    questions: lines(input.questions),
    // Not editable in the panel: a requirement's entity links come from the reader.
    entities: previous.entities,
  };
}

/**
 * Save the panel's edits, approving them or not.
 *
 * Refused while anything else is running on the project: a storyboard or crew
 * run writes back the record it read when it started, which would quietly undo
 * a change saved in the middle of it.
 */
export async function saveConceptContract(projectId: string, raw: unknown): Promise<ProjectRecord> {
  const input = conceptContractUpdateSchema.parse(raw);
  const record = await getProjectRecord(projectId);
  const previous = record.conceptContract;
  if (!previous) throw new PrerequisiteError("Find the concept's requirements before editing them.");
  await assertIdle(projectId, "changing the concept requirements");

  const content = cleanedContent(input, previous);
  if (input.approve && content.requirements.length === 0) {
    throw new ValidationError("Add at least one requirement to approve. With none, there is nothing for the agents to keep.");
  }
  const contract = revisedContract(previous, content, input.approve, new Date().toISOString());
  const issues = contractIssues(contract);
  if (issues.length) {
    throw new ValidationError(issues.map((issue) => issue.message).join(" "), { issues });
  }

  const action = input.approve
    ? "concept_contract.approved"
    : previous.approval === "approved" ? "concept_contract.withdrawn" : "concept_contract.saved";
  const updated: ProjectRecord = {
    ...record,
    conceptContract: contract,
    project: { ...record.project, updatedAt: new Date().toISOString() },
    history: appendHistory(record, action, `revision ${contract.revision}`),
  };
  await repository.update(projectId, updated);
  logEvent("concept_contract.saved", {
    projectId, approval: contract.approval, revision: contract.revision,
    requirements: contract.requirements.length,
  });
  return updated;
}
