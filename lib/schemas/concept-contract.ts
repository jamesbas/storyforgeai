import { z } from "zod";

/**
 * The Concept Contract (SPEC-013): the user's approved requirements, held apart
 * from every derived plan so each stage can be checked against what was asked
 * for rather than against the stage before it.
 *
 * The schemas here are deliberately structural. A stored record that fails
 * `projectRecordSchema` is skipped on load — the whole project disappears from
 * the list — so a rule like "every quote is in the concept" must never be able
 * to fail a load. Those rules live in `contractIssues`, which is for the moment
 * a contract is written, not read.
 */

/**
 * The concept as the user typed it, recorded once when the project is created.
 *
 * Accepting an Expand with AI suggestion replaces the text in the concept box,
 * so `project.concept` alone cannot say which words were the user's. This can:
 * it is the box's content from just before the first suggestion was accepted,
 * or the concept itself when none was. Empty when the concept was written from
 * reference images alone. Absent on projects created before it was recorded.
 *
 * Kept on the record rather than the project so `planningProject` never sends
 * it to a planning agent.
 */
export const conceptOriginSchema = z.object({
  typed: z.string(),
  /** SHA-256 of `typed`, so a contract can show which text it was drawn from. */
  typedHash: z.string(),
  recordedAt: z.string(),
});
export type ConceptOrigin = z.infer<typeof conceptOriginSchema>;

export const ADHERENCE_MODES = ["strict", "balanced", "exploratory"] as const;
export type AdherenceMode = (typeof ADHERENCE_MODES)[number];

export const REQUIREMENT_KINDS = [
  "entity", "location", "relationship", "event", "state", "exclusion",
] as const;

export const ENTITY_KINDS = ["person", "group", "object", "vehicle", "location"] as const;

/** Generic on purpose: a couple inside a car and a cat under a table are the same shape. */
export const RELATION_PREDICATES = [
  "inside", "outside", "seated_in", "adjacent_to", "speaks_to", "looks_toward", "through",
  "holds", "wears",
] as const;

export const contractEntitySchema = z.object({
  id: z.string(),
  kind: z.enum(ENTITY_KINDS),
  label: z.string(),
  /**
   * The exact words that name it. Matched as written, so a three-letter brand
   * counts where a stem match would discard it.
   */
  aliases: z.array(z.string()).default([]),
  /** The entity or location this one sits inside: a car in a car park in a park. */
  parentId: z.string().optional(),
  /** Only what the user stated. An unstated paint colour stays absent, not a default. */
  attributes: z.record(z.string()).default({}),
});
export type ContractEntity = z.infer<typeof contractEntitySchema>;

export const requirementSchema = z.object({
  /** "R01", "R02"…; stable for the life of the contract and never reused. */
  id: z.string(),
  kind: z.enum(REQUIREMENT_KINDS),
  /** Positive physical wording, as a prompt should state it. */
  statement: z.string(),
  strength: z.enum(["hard", "soft"]),
  source: z.object({
    kind: z.enum(["original_concept", "user_approved"]),
    /** The words of the typed concept this rests on, when it rests on them. */
    quote: z.string().optional(),
  }),
  entityIds: z.array(z.string()).default([]),
  relation: z
    .object({
      subject: z.string(),
      predicate: z.enum(RELATION_PREDICATES),
      object: z.string(),
      via: z.string().optional(),
    })
    .optional(),
  /** Segment numbers it applies to. Absent means the whole project. */
  segments: z.array(z.number().int().positive()).optional(),
  /** Whether a frame can show it, so a close-up that hides it is not a failure. */
  observable: z.enum(["when_in_shot", "always", "never"]).default("when_in_shot"),
});
export type Requirement = z.infer<typeof requirementSchema>;

export const conceptContractSchema = z.object({
  version: z.literal(1),
  /** Increases by one each time the user changes an approved contract. */
  revision: z.number().int().positive(),
  /** The text the requirements were drawn from: the typed concept where it is known. */
  originalConcept: z.string(),
  originalConceptHash: z.string(),
  adherence: z.enum(ADHERENCE_MODES),
  approval: z.enum(["draft", "approved"]),
  approvedAt: z.string().optional(),
  requirements: z.array(requirementSchema).default([]),
  entities: z.array(contractEntitySchema).default([]),
});
export type ConceptContract = z.infer<typeof conceptContractSchema>;

/** The contract when it binds anything: approved. A draft constrains nothing. */
export function approvedContract(contract: ConceptContract | undefined): ConceptContract | undefined {
  return contract?.approval === "approved" ? contract : undefined;
}

export type ContractIssueCode =
  | "requirement_id_format"
  | "duplicate_requirement_id"
  | "duplicate_entity_id"
  | "unknown_entity"
  | "unknown_parent"
  | "parent_cycle"
  | "relation_missing"
  | "quote_missing"
  | "quote_not_in_concept"
  | "approved_without_timestamp";

export type ContractIssue = { code: ContractIssueCode; at: string; message: string };

const REQUIREMENT_ID = /^R\d{2,}$/;

/** Case, curly quotes and spacing are not what makes a quotation honest. */
function normalised(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * What is wrong with a contract, before it is saved. Empty means it is sound.
 *
 * The quotation rule is the one that matters most: a requirement claiming to
 * come from the concept must cite words that are in it, the way a Scene Check
 * finding must cite its evidence. A model asked to find requirements will
 * otherwise supply some.
 */
export function contractIssues(contract: ConceptContract): ContractIssue[] {
  const issues: ContractIssue[] = [];
  const entityIds = new Set<string>();
  for (const entity of contract.entities) {
    if (entityIds.has(entity.id)) {
      issues.push({ code: "duplicate_entity_id", at: `entities.${entity.id}`, message: `Entity id ${entity.id} is used twice.` });
    }
    entityIds.add(entity.id);
  }
  const parents = new Map(contract.entities.map((entity) => [entity.id, entity.parentId]));
  for (const entity of contract.entities) {
    if (entity.parentId === undefined) continue;
    if (!entityIds.has(entity.parentId)) {
      issues.push({ code: "unknown_parent", at: `entities.${entity.id}`, message: `${entity.id} sits inside ${entity.parentId}, which is not an entity.` });
      continue;
    }
    const seen = new Set([entity.id]);
    for (let at = parents.get(entity.id); at !== undefined; at = parents.get(at)) {
      if (seen.has(at)) {
        issues.push({ code: "parent_cycle", at: `entities.${entity.id}`, message: `${entity.id} ends up inside itself.` });
        break;
      }
      seen.add(at);
    }
  }

  const concept = normalised(contract.originalConcept);
  const requirementIds = new Set<string>();
  for (const requirement of contract.requirements) {
    const at = `requirements.${requirement.id}`;
    if (!REQUIREMENT_ID.test(requirement.id)) {
      issues.push({ code: "requirement_id_format", at, message: `${requirement.id} is not of the form R01.` });
    }
    if (requirementIds.has(requirement.id)) {
      issues.push({ code: "duplicate_requirement_id", at, message: `Requirement id ${requirement.id} is used twice.` });
    }
    requirementIds.add(requirement.id);

    const referenced = [
      ...requirement.entityIds,
      ...(requirement.relation
        ? [requirement.relation.subject, requirement.relation.object, ...(requirement.relation.via ? [requirement.relation.via] : [])]
        : []),
    ];
    for (const id of new Set(referenced)) {
      if (!entityIds.has(id)) {
        issues.push({ code: "unknown_entity", at, message: `${requirement.id} refers to ${id}, which is not an entity.` });
      }
    }
    if (requirement.kind === "relationship" && !requirement.relation) {
      issues.push({ code: "relation_missing", at, message: `${requirement.id} is a relationship with no relation stated.` });
    }

    if (requirement.source.kind === "original_concept") {
      const quote = requirement.source.quote?.trim();
      if (!quote) {
        issues.push({ code: "quote_missing", at, message: `${requirement.id} says it comes from the concept but quotes none of it.` });
      } else if (!concept.includes(normalised(quote))) {
        issues.push({ code: "quote_not_in_concept", at, message: `${requirement.id} quotes "${quote}", which is not in the concept.` });
      }
    }
  }

  if (contract.approval === "approved" && !contract.approvedAt) {
    issues.push({ code: "approved_without_timestamp", at: "approval", message: "An approved contract must say when it was approved." });
  }
  return issues;
}
