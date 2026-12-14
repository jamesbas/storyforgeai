import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";
import {
  REQUIREMENT_KINDS,
  type OpenItemSuggestion,
  type OpenList,
  type Requirement,
  type RequirementOption,
} from "@/lib/schemas/concept-contract";
import type { Project } from "@/lib/schemas/project";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import { executeArtifact, providerCall, type ExecutionCollector } from "@/lib/agents/provenance";
import { BUILDER_VERSION, PROMPT_VERSIONS } from "@/lib/agents/prompt-version";

/**
 * Suggested ways to settle what the concept leaves open.
 *
 * The reader lists details the concept leaves free and questions it leaves
 * unanswered; settling one used to mean writing a requirement from nothing.
 * This offers a few ready-made ones per item for the user to adopt, and says
 * when a requirement already settles an item. It decides nothing: an option
 * binds no agent until the user adopts it and approves the list.
 */
export const CONCEPT_OPTIONS_SYSTEM = [
  "You are the Concept Options writer for a film storyboarding system. The user message holds a",
  "film concept (concept), the requirements its writer has set (requirements: id, statement and",
  "strength), and numbered open items (openItems): details the concept leaves free (flexible) and",
  "questions it leaves unanswered (question). Offer the writer ready-made ways to settle each one.",
  "",
  "Return JSON with items: one per open item, each with",
  "- index: the open item's number;",
  "- settledBy: the ids of requirements that already answer the item outright, or an empty list;",
  "- options: when settledBy is empty, two or three different ways the film could settle the item,",
  "  each a requirement the writer can adopt as it stands: kind (entity, location, relationship,",
  "  event, state or exclusion); statement, one fact in plain, positive, physical words a prompt",
  "  could use, naming people and things as the concept does; strength, hard when the rest of the",
  "  film would have to follow it, soft for a look or a detail that may give way.",
  "",
  "Rules:",
  "- An option must never contradict a requirement, and never repeat one.",
  "- The options for one item must differ in substance, not only in wording.",
  "- For a question, each option answers it one way. For a free detail, each option fixes it one",
  "  way.",
  "- Stay inside the concept: its people, its place and its tone. Add no new character.",
  "- Keep every skin tone, ethnicity, age and build the concept or a requirement gives someone.",
  "Return only valid JSON.",
].join("\n");

/** What the model returns. No length limits: llama.cpp cannot express them in a grammar. */
export const conceptOptionsSchema = z.object({
  items: z.array(
    z.object({
      index: z.number(),
      settledBy: maybe(z.array(z.string())),
      options: maybe(
        z.array(
          z.object({
            kind: z.enum(REQUIREMENT_KINDS),
            statement: z.string(),
            strength: z.enum(["hard", "soft"]),
          }),
        ),
      ),
    }),
  ),
});
export type ConceptOptions = z.infer<typeof conceptOptionsSchema>;

export type OpenItem = { list: OpenList; item: string };
export type RequirementContext = Pick<Requirement, "id" | "statement" | "strength">;

const MAX_OPTIONS = 3;

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Keep what can be offered.
 *
 * Answers are matched to items by number, so an item named back with different
 * wording still lands. Unknown requirement ids are dropped, an item a
 * requirement settles needs no options, options that repeat a requirement or
 * each other go, and a relationship becomes a state because an option carries
 * no relation. An item left with nothing is left out, so it can be asked again.
 */
export function suggestionsFromOptions(
  answer: ConceptOptions,
  items: readonly OpenItem[],
  requirements: readonly RequirementContext[],
): OpenItemSuggestion[] {
  const ids = new Map(requirements.filter((r) => r.id).map((r) => [r.id.toUpperCase(), r.id]));
  const taken = new Set(requirements.map((r) => clean(r.statement).toLowerCase()));
  const seen = new Set<number>();
  const suggestions: OpenItemSuggestion[] = [];
  for (const answered of answer.items) {
    const index = Math.trunc(answered.index);
    const item = items[index];
    if (!item || seen.has(index)) continue;
    seen.add(index);

    const settledBy = [...new Set((answered.settledBy ?? [])
      .map((id) => ids.get(clean(id).toUpperCase()))
      .filter((id): id is string => id !== undefined))];
    const statements = new Set(taken);
    const options: RequirementOption[] = [];
    for (const raw of settledBy.length ? [] : answered.options ?? []) {
      const statement = clean(raw.statement);
      const key = statement.toLowerCase();
      if (!statement || statements.has(key)) continue;
      statements.add(key);
      options.push({ kind: raw.kind === "relationship" ? "state" : raw.kind, statement, strength: raw.strength });
      if (options.length === MAX_OPTIONS) break;
    }
    if (settledBy.length || options.length) suggestions.push({ ...item, options, settledBy });
  }
  return suggestions;
}

export async function conceptOptionsAgent(
  input: {
    concept: string;
    items: readonly OpenItem[];
    requirements: readonly RequirementContext[];
    project: Pick<Project, "style" | "tone" | "creativeMode">;
  },
  provider: PlanningProvider | null,
  options: { onExecution?: ExecutionCollector; correlationId?: string } = {},
): Promise<OpenItemSuggestion[]> {
  const user = JSON.stringify({
    concept: input.concept,
    film: { style: input.project.style, tone: input.project.tone, creativeMode: input.project.creativeMode },
    requirements: input.requirements.map((r) => ({ id: r.id || "new", statement: r.statement, strength: r.strength })),
    openItems: input.items.map((item, index) => ({
      index,
      kind: item.list === "flexible" ? "flexible" : "question",
      text: item.item,
    })),
  });

  const { value } = await executeArtifact<OpenItemSuggestion[]>({
    artifact: "concept_options",
    scope: "project",
    correlationId: options.correlationId,
    promptVersion: PROMPT_VERSIONS.conceptOptions,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: options.onExecution,
    llm: provider
      ? async () => {
          const result = await providerCall(provider, CONCEPT_OPTIONS_SYSTEM, user, conceptOptionsSchema, {
            systemPromptScope: "storyboard",
          })();
          return result.ok
            ? { ...result, value: suggestionsFromOptions(result.value, input.items, input.requirements) }
            : result;
        }
      : undefined,
    // Without a model there is nobody to suggest anything; the items stay open
    // for the user to settle by hand.
    fallback: () => [],
  });
  return value;
}
