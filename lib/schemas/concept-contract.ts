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
    /**
     * `original_concept`: quoted from the concept as typed. `accepted_suggestion`:
     * quoted from an Expand with AI suggestion the user accepted, so only ever a
     * proposal until they keep it. `user_approved`: written or kept by the user.
     */
    kind: z.enum(["original_concept", "accepted_suggestion", "user_approved"]),
    /** The words this rests on, when it rests on any. */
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

/** The two lists of things the concept leaves open. */
export const OPEN_LISTS = ["flexible", "questions"] as const;
export type OpenList = (typeof OPEN_LISTS)[number];

/** One way to settle an open item, written as a requirement the user can adopt as it stands. */
export const requirementOptionSchema = z.object({
  kind: z.enum(REQUIREMENT_KINDS),
  statement: z.string(),
  strength: z.enum(["hard", "soft"]),
});
export type RequirementOption = z.infer<typeof requirementOptionSchema>;

/**
 * Suggested ways to settle one item in `flexible` or `questions`, matched to it
 * by its text. Advice only: nothing here binds an agent until the user adopts
 * an option as a requirement and approves it.
 */
export const openItemSuggestionSchema = z.object({
  list: z.enum(OPEN_LISTS),
  item: z.string(),
  options: z.array(requirementOptionSchema).default([]),
  /** Requirements that already settle the item, so it can simply go. */
  settledBy: z.array(z.string()).default([]),
});
export type OpenItemSuggestion = z.infer<typeof openItemSuggestionSchema>;

/**
 * Which requirements each scene must show, as the Requirement Binder read the
 * cards (SPEC-013 Phase 2).
 *
 * Most requirements name no segment, and a requirement with none would otherwise
 * reach every frame — including "she is left breathless" in the opening shot.
 * `throughout` holds what is true wherever its subject is in view (who someone
 * is, where they sit, the place, the car, what they wear); a scene's own list
 * holds what happens in it or starts there. Valid only for the revision and the
 * cards it was made from: `card` fingerprints each scene's text, so an edited
 * card or a new revision is bound again.
 */
export const requirementBindingSchema = z.object({
  revision: z.number(),
  throughout: z.array(z.string()).default([]),
  scenes: z
    .array(z.object({ sceneId: z.string(), card: z.string(), requirementIds: z.array(z.string()).default([]) }))
    .default([]),
  /** Requirements no scene was found to show, so no frame is asked for them. */
  unbound: z.array(z.string()).default([]),
});
export type RequirementBinding = z.infer<typeof requirementBindingSchema>;

export const conceptContractSchema = z.object({
  version: z.literal(1),
  /**
   * Identifies the approved content. It moves on only when content whose
   * revision was approved changes, so withdrawing and re-approving the same
   * requirements does not put every arc out of date. See `revisedContract`.
   */
  revision: z.number().int().positive(),
  /** The text the requirements were drawn from: the typed concept where it is known. */
  originalConcept: z.string(),
  originalConceptHash: z.string(),
  adherence: z.enum(ADHERENCE_MODES),
  approval: z.enum(["draft", "approved"]),
  /** When this revision was approved. Kept by a withdrawal; cleared by a change. */
  approvedAt: z.string().optional(),
  /** Must keep. The only list any agent is held to, and only once approved. */
  requirements: z.array(requirementSchema).default([]),
  /** Found only in an accepted suggestion: shown for the user to keep or dismiss. */
  proposals: z.array(requirementSchema).default([]),
  /** Details the concept leaves open, so nobody mistakes them for requirements. */
  flexible: z.array(z.string()).default([]),
  /** What the concept leaves ambiguous that would change what is on screen. */
  questions: z.array(z.string()).default([]),
  entities: z.array(contractEntitySchema).default([]),
  /**
   * Suggestions for the open items. Not reviewed content: storing them neither
   * changes the revision nor withdraws an approval.
   */
  suggestions: z.array(openItemSuggestionSchema).default([]),
  /** Where each requirement applies on the current storyboard. Not reviewed content. */
  binding: requirementBindingSchema.optional(),
});
export type ConceptContract = z.infer<typeof conceptContractSchema>;

/** The parts of a contract a person reviews and edits. */
export type ContractContent = Pick<
  ConceptContract,
  "adherence" | "requirements" | "proposals" | "flexible" | "questions" | "entities"
>;

/** A save from the review panel. Ids may be blank on new requirements; the server assigns them. */
export const conceptContractUpdateSchema = z.object({
  adherence: z.enum(ADHERENCE_MODES),
  requirements: z.array(requirementSchema),
  proposals: z.array(requirementSchema),
  flexible: z.array(z.string()),
  questions: z.array(z.string()),
  approve: z.boolean(),
});
export type ConceptContractUpdate = z.infer<typeof conceptContractUpdateSchema>;

/**
 * A request for suggestions: the open items to settle, and the requirements as
 * the panel holds them, unsaved edits included, so no suggestion contradicts
 * what the user has just written.
 */
export const requirementOptionsRequestSchema = z.object({
  items: z.array(z.object({ list: z.enum(OPEN_LISTS), item: z.string() })).min(1),
  requirements: z
    .array(z.object({ id: z.string(), statement: z.string(), strength: z.enum(["hard", "soft"]) }))
    .optional(),
});
export type RequirementOptionsRequest = z.infer<typeof requirementOptionsRequestSchema>;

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

/** Case, curly quotes, spacing and edge punctuation are not what makes a quotation honest. */
function normalised(text: string): string {
  return text
    .toLocaleLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .replace(/^[\s"'.,;:!?]+|[\s"'.,;:!?]+$/g, "");
}

/** Whether `quote` is words of `text`, ignoring case, curly quotes and spacing. */
export function containsQuote(text: string, quote: string): boolean {
  const wanted = normalised(quote);
  return wanted.length > 0 && normalised(text).includes(wanted);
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

  // One id space across both lists, so keeping a proposal never collides.
  const requirementIds = new Set<string>();
  const listed = [
    ...contract.requirements.map((requirement) => ({ requirement, list: "requirements" })),
    ...contract.proposals.map((requirement) => ({ requirement, list: "proposals" })),
  ];
  for (const { requirement, list } of listed) {
    const at = `${list}.${requirement.id}`;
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

    const quote = requirement.source.quote?.trim();
    if (requirement.source.kind !== "user_approved" && !quote) {
      issues.push({ code: "quote_missing", at, message: `${requirement.id} says where it comes from but quotes none of it.` });
    } else if (requirement.source.kind === "original_concept" && quote && !containsQuote(contract.originalConcept, quote)) {
      issues.push({ code: "quote_not_in_concept", at, message: `${requirement.id} quotes "${quote}", which is not in the concept.` });
    }
  }

  if (contract.approval === "approved" && !contract.approvedAt) {
    issues.push({ code: "approved_without_timestamp", at: "approval", message: "An approved contract must say when it was approved." });
  }
  return issues;
}

/** The next unused requirement id, across requirements and proposals. */
export function nextRequirementId(content: Pick<ConceptContract, "requirements" | "proposals">): string {
  const used = [...content.requirements, ...content.proposals]
    .map((requirement) => /^R(\d+)$/.exec(requirement.id)?.[1])
    .filter((digits): digits is string => digits !== undefined)
    .map(Number);
  const next = (used.length ? Math.max(...used) : 0) + 1;
  return `R${String(next).padStart(2, "0")}`;
}

function sameContent(a: ContractContent, b: ContractContent): boolean {
  const pick = (c: ContractContent) => JSON.stringify([
    c.adherence, c.requirements, c.proposals, c.flexible, c.questions, c.entities,
  ]);
  return pick(a) === pick(b);
}

/**
 * The contract after a save or an approval.
 *
 * The revision identifies approved content, so it moves on only when content
 * whose revision was approved changes. Approving the same content again, or
 * withdrawing approval and restoring it, keeps the revision — and with it every
 * arc planned to it. A change clears `approvedAt`, so the old approval date can
 * never vouch for content nobody approved.
 */
export function revisedContract(
  previous: ConceptContract,
  content: ContractContent,
  approve: boolean,
  now: string,
): ConceptContract {
  const changed = !sameContent(previous, content);
  const revision = changed && previous.approvedAt ? previous.revision + 1 : previous.revision;
  const approvedAt = approve
    ? (changed || !previous.approvedAt ? now : previous.approvedAt)
    : changed ? undefined : previous.approvedAt;
  return {
    ...previous,
    ...content,
    revision,
    approval: approve ? "approved" : "draft",
    approvedAt,
    suggestions: liveSuggestions(previous.suggestions, content),
  };
}

/**
 * The suggestions whose item is still open, without references to requirements
 * that are gone. An item settled by adopting an option leaves its list, and its
 * suggestions go with it.
 */
export function liveSuggestions(
  suggestions: readonly OpenItemSuggestion[],
  content: Pick<ConceptContract, "requirements" | "flexible" | "questions">,
): OpenItemSuggestion[] {
  const ids = new Set(content.requirements.map((requirement) => requirement.id));
  return suggestions
    .filter((suggestion) => content[suggestion.list].includes(suggestion.item))
    .map((suggestion) => ({ ...suggestion, settledBy: suggestion.settledBy.filter((id) => ids.has(id)) }));
}
