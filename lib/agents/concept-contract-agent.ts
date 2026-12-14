import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";
import {
  ENTITY_KINDS,
  RELATION_PREDICATES,
  REQUIREMENT_KINDS,
  containsQuote,
  type ContractContent,
  type ContractEntity,
  type Requirement,
} from "@/lib/schemas/concept-contract";
import type { Project } from "@/lib/schemas/project";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import { executeArtifact, providerCall, type ExecutionCollector } from "@/lib/agents/provenance";
import { BUILDER_VERSION, PROMPT_VERSIONS } from "@/lib/agents/prompt-version";

/**
 * The Concept Requirements reader (SPEC-013 slice 3).
 *
 * Lists the facts the finished film must keep, each quoting the words of the
 * concept it rests on. It decides nothing about the film: its output is a
 * proposal the user reviews, and nothing reaches another agent until they
 * approve it. Every quotation is checked against the text before anything is
 * kept, because a model asked for requirements will otherwise supply some.
 */
export const CONCEPT_CONTRACT_SYSTEM = [
  "You are the Concept Requirements reader for a film storyboarding system. The user message holds",
  "a film concept exactly as its writer typed it (typedConcept) and, when they accepted an AI",
  "expansion of it, the concept as saved (savedConcept). List the facts the finished film must",
  "keep, so every later planning stage can be checked against them. You decide nothing about the",
  "film.",
  "",
  "Return JSON with four lists.",
  "- requirements: each fact the concept states that the film must keep — who is in it, where it",
  "  happens, which objects matter, where people and things are relative to each other, what",
  "  happens and in what order, any state that must not change, and anything the concept rules out.",
  "  One fact per item. For each give: kind (entity, location, relationship, event, state or",
  "  exclusion); statement — the fact in plain, positive, physical words a prompt could use, such",
  "  as 'the roof stays intact' rather than 'no missing roof'; strength — hard when the concept",
  "  states it plainly, soft when it only implies it; quote — the shortest exact words of the",
  "  concept the fact rests on, copied character for character; entityIds — the entities it",
  "  concerns; relation — for a relationship, its subject, predicate and object as entity ids.",
  "- entities: the people, groups, objects, vehicles and places the requirements name. Give each",
  "  a short id (lowercase with hyphens, like car-1), a kind, a label, aliases — the exact words",
  "  the concept uses for it, brand and model names included — a parentId when it sits inside",
  "  another entity (a car in a car park in a park), and attributes only where the concept states",
  "  one, as name and value pairs.",
  "- flexible: details the concept leaves open that the film may choose freely, such as a colour,",
  "  the time of day or what extras wear, one short phrase each. List only what a reader might",
  "  otherwise mistake for a requirement.",
  "- questions: at most five things the concept leaves ambiguous that would change what is on",
  "  screen, each phrased as a question to the writer.",
  "",
  "Rules:",
  "- Every requirement must quote the concept. If no words state or plainly imply it, it is not a",
  "  requirement: put it in flexible or questions instead.",
  "- Never invent a requirement, a name, a brand, a model or a colour the concept does not state.",
  "- Quote typedConcept wherever the fact is there. Quote savedConcept only for a fact that is in",
  "  savedConcept and not in typedConcept. An empty typedConcept means the writer typed nothing.",
  "- Keep every skin tone, ethnicity, age and build the concept gives someone, in its own words.",
  "- Requirements are about the story. Leave out style, camera and editing unless the concept",
  "  makes one of them a requirement.",
  "- One requirement per fact. Merge requirements that say the same thing in other words, and",
  "  leave out one another already covers: 'the dog is in the film' is already said by 'the dog",
  "  sleeps under the kitchen table'. Merge, never drop: every fact the concept states still needs",
  "  a requirement.",
  "- A state that holds for only part of the film says when it begins or ends: 'the van stays",
  "  parked until the family drives away', not 'the van never moves' when the concept later has",
  "  it leave.",
  "- No two requirements may contradict each other. Before answering, check each state against",
  "  every event and every other state; where two clash, word them so both hold, or keep the one",
  "  the concept states more plainly and move the other to questions.",
  "Return only valid JSON.",
].join("\n");

/**
 * What the model returns. No length limits, because llama.cpp cannot express
 * them in a grammar, and no records, which strict JSON schema refuses — the
 * attributes come back as name and value pairs instead.
 */
export const conceptExtractionSchema = z.object({
  requirements: z.array(
    z.object({
      kind: z.enum(REQUIREMENT_KINDS),
      statement: z.string(),
      strength: z.enum(["hard", "soft"]),
      quote: z.string(),
      entityIds: z.array(z.string()),
      relation: maybe(
        z.object({ subject: z.string(), predicate: z.enum(RELATION_PREDICATES), object: z.string() }),
      ),
    }),
  ),
  entities: maybe(
    z.array(
      z.object({
        id: z.string(),
        kind: z.enum(ENTITY_KINDS),
        label: z.string(),
        aliases: z.array(z.string()),
        parentId: maybe(z.string()),
        attributes: maybe(z.array(z.object({ name: z.string(), value: z.string() }))),
      }),
    ),
  ),
  flexible: maybe(z.array(z.string())),
  questions: maybe(z.array(z.string())),
});
export type ConceptExtraction = z.infer<typeof conceptExtractionSchema>;

/** The reviewable lists, and how many proposed requirements could not be verified. */
export type ExtractedContract = Omit<ContractContent, "adherence"> & { dropped: number };

const MAX_FLEXIBLE = 10;
const MAX_QUESTIONS = 5;

const clean = (text: string | undefined) => (text ?? "").replace(/\s+/g, " ").trim();
const entityId = (text: string) =>
  clean(text).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
const distinct = (items: readonly string[], limit = Infinity) => {
  const seen = new Set<string>();
  return items.map(clean).filter((item) => {
    const key = item.toLowerCase();
    if (!item || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
};

/**
 * Keep only what the texts support.
 *
 * A requirement quoting the typed concept is a requirement. One quoting only
 * the suggestion the user accepted is a proposal: the user's own words come
 * first (D6), and the suggestion's additions wait for them to keep one. One
 * quoting neither is dropped and counted. References to entities that do not
 * exist are removed, and a relationship left without its relation becomes a
 * state, so the result always passes `contractIssues`.
 */
export function contractFromExtraction(
  extraction: ConceptExtraction,
  texts: { typed: string; saved: string },
): ExtractedContract {
  const entities: ContractEntity[] = [];
  for (const raw of extraction.entities ?? []) {
    const id = entityId(raw.id);
    if (!id || entities.some((entity) => entity.id === id)) continue;
    const parentId = raw.parentId ? entityId(raw.parentId) : "";
    entities.push({
      id,
      kind: raw.kind,
      label: clean(raw.label) || id,
      aliases: distinct(raw.aliases),
      ...(parentId && parentId !== id ? { parentId } : {}),
      attributes: Object.fromEntries(
        (raw.attributes ?? [])
          .map((attribute) => [clean(attribute.name), clean(attribute.value)] as const)
          .filter(([name, value]) => name && value),
      ),
    });
  }
  const known = new Set(entities.map((entity) => entity.id));
  for (const entity of entities) {
    if (entity.parentId !== undefined && !known.has(entity.parentId)) delete entity.parentId;
  }
  // Break any loop at the entity that closes it.
  const parentOf = (id: string) => entities.find((entity) => entity.id === id)?.parentId;
  for (const entity of entities) {
    const seen = new Set([entity.id]);
    for (let at = entity.parentId; at !== undefined; at = parentOf(at)) {
      if (seen.has(at)) {
        delete entity.parentId;
        break;
      }
      seen.add(at);
    }
  }

  const expanded = clean(texts.saved) !== clean(texts.typed);
  const requirements: Requirement[] = [];
  const proposals: Requirement[] = [];
  const statements = new Set<string>();
  let dropped = 0;
  for (const raw of extraction.requirements) {
    const statement = clean(raw.statement);
    const quote = clean(raw.quote);
    if (statements.has(statement.toLowerCase())) continue;
    const fromTyped = containsQuote(texts.typed, quote);
    const fromSaved = !fromTyped && expanded && containsQuote(texts.saved, quote);
    if (!statement || (!fromTyped && !fromSaved)) {
      dropped += 1;
      continue;
    }
    statements.add(statement.toLowerCase());
    const subject = raw.relation ? entityId(raw.relation.subject) : "";
    const object = raw.relation ? entityId(raw.relation.object) : "";
    const relation = raw.relation && known.has(subject) && known.has(object)
      ? { subject, predicate: raw.relation.predicate, object }
      : undefined;
    (fromTyped ? requirements : proposals).push({
      id: "",
      kind: raw.kind === "relationship" && !relation ? "state" : raw.kind,
      statement,
      strength: raw.strength,
      source: { kind: fromTyped ? "original_concept" : "accepted_suggestion", quote },
      entityIds: distinct(raw.entityIds.map(entityId)).filter((id) => known.has(id)),
      ...(relation ? { relation } : {}),
      observable: "when_in_shot",
    });
  }
  [...requirements, ...proposals].forEach((requirement, index) => {
    requirement.id = `R${String(index + 1).padStart(2, "0")}`;
  });

  return {
    requirements,
    proposals,
    entities,
    flexible: distinct(extraction.flexible ?? [], MAX_FLEXIBLE),
    questions: distinct(extraction.questions ?? [], MAX_QUESTIONS),
    dropped,
  };
}

const nothingFound = (): ExtractedContract => ({
  requirements: [], proposals: [], entities: [], flexible: [], questions: [], dropped: 0,
});

export async function conceptContractAgent(
  input: {
    typed: string;
    saved: string;
    project: Pick<Project, "style" | "tone" | "creativeMode" | "requestedDurationSeconds">;
  },
  provider: PlanningProvider | null,
  options: { onExecution?: ExecutionCollector; correlationId?: string } = {},
): Promise<ExtractedContract> {
  const expanded = clean(input.saved) !== clean(input.typed);
  const user = JSON.stringify({
    typedConcept: input.typed,
    ...(expanded ? { savedConcept: input.saved } : {}),
    film: {
      style: input.project.style,
      tone: input.project.tone,
      creativeMode: input.project.creativeMode,
      runningTimeSeconds: input.project.requestedDurationSeconds,
    },
  });

  const { value } = await executeArtifact<ExtractedContract>({
    artifact: "concept_contract",
    scope: "project",
    correlationId: options.correlationId,
    promptVersion: PROMPT_VERSIONS.conceptContract,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: options.onExecution,
    llm: provider
      ? async () => {
          const result = await providerCall(provider, CONCEPT_CONTRACT_SYSTEM, user, conceptExtractionSchema, {
            systemPromptScope: "storyboard",
          })();
          return result.ok ? { ...result, value: contractFromExtraction(result.value, input) } : result;
        }
      : undefined,
    outcome: (found) =>
      found.dropped
        ? { detail: `${found.dropped} proposed requirement${found.dropped === 1 ? "" : "s"} dropped: the quotation is not in the concept` }
        : {},
    // Without a model there is nothing to read the concept with. The user
    // writes the requirements by hand instead.
    fallback: nothingFound,
  });
  return value;
}
