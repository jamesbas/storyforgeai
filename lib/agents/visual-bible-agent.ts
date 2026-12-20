import { visualBibleSchema, type VisualBible } from "@/lib/schemas/agents";
import { buildVisualBible } from "@/lib/agents/mock-agents";
import { castSystemDirective } from "@/lib/agents/cast";
import { plainClothing } from "@/lib/agents/clothing-wording";
import { conceptVisualsDirective, conceptVisualsPayload } from "@/lib/agents/concept-visuals";
import {
  conceptPeople,
  conceptPeopleDirective,
  conceptPeoplePayload,
  conceptPeopleRepairDirective,
  missingConceptPeople,
  withConceptPeople,
} from "@/lib/agents/concept-people";
import { planningCast, planningProject, precedenceDirective } from "@/lib/agents/creative-context";
import { conceptRequirementsDirective, conceptRequirementsPayload } from "@/lib/agents/concept-requirements";
import { planningPayloadOutline } from "@/lib/agents/segment-windows";
import { executeArtifact, providerCall } from "@/lib/agents/provenance";
import { BUILDER_VERSION, PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import type { Character } from "@/lib/schemas/character";
import type { AgentContext } from "@/lib/agents/types";
import type { PlanningProvider } from "@/lib/agents/llm/provider";

export const VISUAL_BIBLE_SYSTEM =
  "You are the Visual Bible Agent. Create a continuity guide that keeps all generated " +
  "images and videos visually consistent. Define characters, locations, props, color " +
  "palette, lighting, camera style, and negative rules. Return only valid JSON matching " +
  "the VisualBible schema." +
  // The bible's description of an unpinned character is what every later prompt
  // reads. "An open shirt that reveals his biceps" was drawn, in every frame, as
  // no shirt at all, and a patron became a naked man in a club full of clothed
  // ones. An image model renders the skin those words point at.
  " For every character who is not in the supplied cast, state what they wear as complete, " +
  "specific garments with colours and fastenings — \"a black short-sleeved shirt, buttoned, and " +
  "dark jeans\" — and never describe clothing as open, unbuttoned, revealing or worn over a " +
  "bare chest unless the concept says that is the point." +
  // Every prompt reads this description. "A mask cut smooth over the eyes and
  // nose with no eye holes" reached each frame that named the man, and each
  // one rendered the eye holes.
  " Describe every garment, accessory and feature by what is there, never by what is missing: " +
  "'a smooth, unbroken leather surface over the eyes', not 'no eye holes'; 'sleeveless', not " +
  "'no sleeves'. An image model draws what a description names, including what it says is absent.";

export async function visualBibleAgent(
  ctx: AgentContext,
  provider: PlanningProvider | null,
): Promise<VisualBible> {
  const cast = ctx.cast ?? [];
  const people = conceptPeople(ctx.project.concept, cast.map((c) => c.name));

  // The plan documents are handed over with their per-scene entries condensed:
  // this writes one project-level bible, and the full maps grow with the piece.
  const conceptVisuals = conceptVisualsPayload(ctx.conceptVisuals);
  const conceptPeopleQuoted = conceptPeoplePayload(people);
  const user = JSON.stringify({
    project: planningProject(ctx.project),
    conceptRequirements: conceptRequirementsPayload(ctx.contract),
    brief: ctx.brief,
    cast: planningCast(cast),
    plans: planningPayloadOutline(ctx.plans),
    ...(conceptVisuals ? { conceptVisuals } : {}),
    ...(conceptPeopleQuoted ? { conceptPeople: conceptPeopleQuoted } : {}),
  });
  const system =
    VISUAL_BIBLE_SYSTEM +
    conceptRequirementsDirective(ctx.contract) +
    castSystemDirective(cast) +
    precedenceDirective(cast, ctx.plans, ctx.contract) +
    conceptVisualsDirective(ctx.conceptVisuals) +
    conceptPeopleDirective(people);

  const { value, execution } = await executeArtifact<VisualBible>({
    artifact: "visual_bible",
    scope: "project",
    correlationId: ctx.correlationId,
    promptVersion: PROMPT_VERSIONS.visualBible,
    builderVersion: BUILDER_VERSION,
    provider,
    onExecution: ctx.onExecution,
    llm: provider
      ? async () => {
          const options = { systemPromptScope: "storyboard" as const };
          const first = await providerCall(provider, system, user, visualBibleSchema, options)();
          if (!first.ok) return first;
          const missing = missingConceptPeople(people, first.value.characters, cast);
          if (!missing.length) return first;
          // One retry naming what was dropped. A local model told the rule once
          // in a long system prompt drops it; told which phrase it lost, it
          // puts it back.
          const retried = await providerCall(
            provider,
            system + conceptPeopleRepairDirective(missing),
            `${user}\nPrevious answer to rewrite:\n${JSON.stringify(first.value)}`,
            visualBibleSchema,
            options,
          )();
          return retried.ok &&
            missingConceptPeople(people, retried.value.characters, cast).length < missing.length
            ? retried
            : first;
        }
      : undefined,
    fallback: () => buildVisualBible(ctx.project, cast, ctx.plans),
  });

  return execution.source === "llm"
    ? withPinnedCast(
        withConceptPeople(withPlainClothing({ ...value, projectId: ctx.project.id }, cast), people, cast),
        cast,
      )
    : value;
}

/**
 * Re-word clothing the renderer would draw as none, for everyone who is not in
 * the cast. A pinned character's description is the library's and is not touched.
 */
function withPlainClothing(bible: VisualBible, cast: readonly Character[]): VisualBible {
  const pinned = new Set(cast.map((c) => c.name.toLowerCase()));
  return {
    ...bible,
    characters: bible.characters.map((character) =>
      pinned.has(character.name.toLowerCase())
        ? character
        : { ...character, description: plainClothing(character.description) },
    ),
  };
}

/**
 * Guarantee the pinned cast survives into the bible even if the model dropped,
 * renamed or paraphrased a character. The library description wins on conflict —
 * that is the entire contract of pinning one.
 */
function withPinnedCast(bible: VisualBible, cast: readonly Character[]): VisualBible {
  if (cast.length === 0) return bible;
  const pinned = cast.map((c) => ({ name: c.name, description: c.description }));
  const pinnedNames = new Set(pinned.map((c) => c.name.toLowerCase()));
  const rest = bible.characters.filter((c) => !pinnedNames.has(c.name.toLowerCase()));
  return { ...bible, characters: [...pinned, ...rest] };
}
