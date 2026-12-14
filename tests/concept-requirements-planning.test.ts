import { describe, expect, it } from "vitest";
import { runStoryboardOrchestrator } from "@/lib/agents/orchestrator";
import {
  artDirectorAgent,
  cinematographerAgent,
  directorAgent,
  worldBuilderAgent,
} from "@/lib/agents/canvas-agents";
import type { StoryPlan } from "@/lib/schemas/agents";
import type { CreativeVariant } from "@/lib/schemas/canvas";
import type { ConceptContract } from "@/lib/schemas/concept-contract";
import {
  bmwContract,
  bmwProject,
  bmwWorldBible,
  recordingProvider,
  storyboardAnswer,
  type AgentLabel,
  type RecordedCall,
} from "@/tests/fixtures/concept-drift-bmw";

/**
 * SPEC-013 Phase 1, slice 5: once the user approves a Concept Contract, its
 * requirements reach every planning agent as the highest authority, above the
 * plans, the selected direction and the cast. Until then nothing changes.
 */

const STATED = {
  adherence: "strict",
  requirements: [
    { id: "R01", statement: "The car is a BMW.", strength: "hard" },
    { id: "R03", statement: "The husband and wife stay seated inside the car.", strength: "hard" },
    { id: "R05", statement: "The car's roof, doors and pillars stay intact.", strength: "soft", segments: [1] },
  ],
};

const project = bmwProject();

async function storyboardRun(contract: ConceptContract | undefined) {
  const { provider, calls } = recordingProvider({ storyboard: () => storyboardAnswer(project) });
  let arc: StoryPlan | undefined;
  await runStoryboardOrchestrator(project, {
    provider,
    contract,
    plans: { worldBible: bmwWorldBible(project.id) },
    selectedVariant: { id: "v-park", name: "At the park", summary: "", risks: [] } as unknown as CreativeVariant,
    onStoryPlan: (plan) => (arc = plan),
  });
  return { calls, arc };
}

const call = (calls: RecordedCall[], agent: AgentLabel) => calls.find((c) => c.agent === agent)!;

describe("approved concept requirements in the planning stages", () => {
  it("reach the storyboard's planners as the highest authority, ahead of the plans", async () => {
    const { calls } = await storyboardRun(bmwContract());

    for (const agent of ["story_architect", "visual_bible", "storyboard"] as const) {
      expect(call(calls, agent).payload?.conceptRequirements).toEqual(STATED);
      expect(call(calls, agent).system).toContain("They are the highest authority in this request");
    }
    for (const agent of ["visual_bible", "storyboard"] as const) {
      expect(call(calls, agent).system).toContain(
        "obey them in this order: the approved conceptRequirements, then the Visual Bible",
      );
    }
  });

  it("are recorded on the arc with the direction it was planned for", async () => {
    const { arc } = await storyboardRun(bmwContract({ revision: 3 }));
    expect(arc?.writtenAgainst).toMatchObject({ selectedVariantId: "v-park", contractRevision: 3 });
  });

  it("change no request until the contract is approved", async () => {
    const none = await storyboardRun(undefined);
    const draft = await storyboardRun(bmwContract({ approval: "draft", approvedAt: undefined }));
    const sent = (calls: RecordedCall[]) => calls.map((c) => [c.system, c.user]);

    expect(sent(draft.calls)).toEqual(sent(none.calls));
    expect(none.calls.some((c) => `${c.system}${c.user}`.includes("conceptRequirements"))).toBe(false);
    expect(draft.arc?.writtenAgainst?.contractRevision).toBeUndefined();
  });

  /**
   * The arc's `writtenAgainst` is bookkeeping for staleness checks: a direction
   * id or a revision number means nothing to a model, so it is not sent.
   */
  it("reach the canvas agents, which are shown the arc but not its bookkeeping", async () => {
    const { provider, calls } = recordingProvider();
    const storyPlan: StoryPlan = {
      projectId: project.id,
      title: "Parked at the Park",
      logline: "A couple chats with passersby from their car.",
      emotionalProgression: ["warmth"],
      segmentBeats: ["A passerby stops at the open side window."],
      writtenAgainst: { selectedVariantId: "v-park", contractRevision: 1 },
    };
    const ctx = { contract: bmwContract(), storyPlan, plans: { worldBible: bmwWorldBible(project.id) } };

    await worldBuilderAgent(project, provider, ctx);
    await directorAgent(project, provider, ctx);
    await cinematographerAgent(project, provider, ctx);
    await artDirectorAgent(project, provider, ctx);

    for (const agent of ["world_builder", "director", "cinematographer", "art_director"] as const) {
      expect(call(calls, agent).payload?.conceptRequirements).toEqual(STATED);
      expect(call(calls, agent).system).toContain("They are the highest authority in this request");
      expect(call(calls, agent).user).toContain("A passerby stops at the open side window.");
      expect(call(calls, agent).user).not.toContain("writtenAgainst");
    }
  });
});
