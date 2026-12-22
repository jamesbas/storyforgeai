import { describe, expect, it, vi } from "vitest";
import { runStoryboardOrchestrator } from "@/lib/agents/orchestrator";
import { cinematographerAgent, directorAgent, worldBuilderAgent } from "@/lib/agents/canvas-agents";
import { planningProject } from "@/lib/agents/creative-context";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import { PHYSICAL_RULES, isRealisticStyle } from "@/lib/agents/physical-wording";
import { storyArchitectAgent } from "@/lib/agents/story-architect-agent";
import { repository } from "@/lib/db/store";
import { STYLE_PRESETS } from "@/lib/presets";
import type { WorldBible } from "@/lib/schemas/canvas";
import type { Project } from "@/lib/schemas/project";
import { createProject, generateStoryPlan, getProjectRecord } from "@/lib/services/project-service";
import {
  BMW_CONCEPT,
  bmwContract,
  bmwProject,
  bmwWorldBible,
  recordingProvider,
  storyboardAnswer,
} from "@/tests/fixtures/concept-drift-bmw";

/**
 * Physical plausibility, Phase 2a: the arc is written knowing the world's
 * rules, and the planners are told how to word bodies, distances and restraints.
 */

const live = vi.hoisted(() => ({ provider: null as PlanningProvider | null }));
vi.mock("@/lib/agents/llm/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents/llm/provider")>()),
  getPlanningProvider: () => live.provider,
}));

const worldBible = (projectId: string): WorldBible => ({
  ...bmwWorldBible(projectId),
  universeRules: ["The car never moves."],
  continuityConstraints: ["The side window is open.", "In segment 5 the passerby leaves."],
  forbiddenContradictions: ["Nobody gets out of the car."],
});

/** `worldBible` without the rule that only restates the arc it was written beside. */
const RULES = {
  universeRules: ["The car never moves."],
  continuityConstraints: ["The side window is open."],
  forbiddenContradictions: ["Nobody gets out of the car."],
};

async function planningCalls(project: Project, bible?: WorldBible) {
  const { provider, calls } = recordingProvider({ storyboard: () => storyboardAnswer(project) });
  const plans = bible ? { worldBible: bible } : undefined;
  await runStoryboardOrchestrator(project, { provider, plans });
  await worldBuilderAgent(project, provider, { plans });
  await directorAgent(project, provider, { plans });
  await cinematographerAgent(project, provider, { plans });
  return calls;
}

describe("the World Bible's rules and the Story Architect", () => {
  it("reach the arc written with the storyboard, below the concept and the brief", async () => {
    const project = bmwProject();
    const calls = await planningCalls(project, worldBible(project.id));
    const architect = calls.find((c) => c.agent === "story_architect")!;

    expect(architect.payload?.worldRules).toEqual(RULES);
    expect(architect.system).toContain("The concept and the brief come first");
  });

  it("reach an arc rewritten on request", async () => {
    const { id } = await createProject({ concept: BMW_CONCEPT, requestedDurationSeconds: 20 });
    await repository.update(id, { ...(await getProjectRecord(id)), worldBible: worldBible(id) });
    const recorder = recordingProvider();
    live.provider = recorder.provider;

    await generateStoryPlan(id);

    expect(recorder.calls.find((c) => c.agent === "story_architect")!.payload?.worldRules).toEqual(RULES);
  });

  it("hold in every window of a long arc, below the approved requirements", async () => {
    const project = bmwProject({ segmentCount: 12 });
    const { provider, calls } = recordingProvider({
      story_architect: () => ({
        projectId: project.id, title: "t", logline: "l",
        emotionalProgression: ["calm"], segmentBeats: ["The couple wait in the car."],
      }),
    });
    await storyArchitectAgent(
      { project, contract: bmwContract(), plans: { worldBible: worldBible(project.id) } },
      provider,
    );

    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) {
      expect(call.payload?.worldRules).toEqual(RULES);
      expect(call.system).toContain("The approved conceptRequirements, the concept and the brief come first");
      expect(call.system).toContain(PHYSICAL_RULES.storyArchitect);
    }
  });

  it("change nothing in the request when there is no bible, or only plot in it", async () => {
    const project = bmwProject();
    const plotOnly = { ...bmwWorldBible(project.id), universeRules: ["Scene 2 ends the story."] };
    for (const bible of [undefined, plotOnly]) {
      const calls = await planningCalls(project, bible);
      const architect = calls.find((c) => c.agent === "story_architect")!;
      expect(architect.user).toBe(
        JSON.stringify({ project: planningProject(project), brief: architect.payload?.brief }),
      );
      expect(architect.system).not.toContain("worldRules");
    }
  });
});

describe("the physical wording rules", () => {
  const RULE_FOR = {
    world_builder: PHYSICAL_RULES.worldBuilder,
    story_architect: PHYSICAL_RULES.storyArchitect,
    storyboard: PHYSICAL_RULES.storyboard,
    director: PHYSICAL_RULES.sharedFacts,
    cinematographer: PHYSICAL_RULES.sharedFacts,
  };

  it("give each planner its own rule on a realistic project", async () => {
    const project = bmwProject();
    const calls = await planningCalls(project, worldBible(project.id));
    for (const [agent, rule] of Object.entries(RULE_FOR)) {
      const stated = Object.values(PHYSICAL_RULES).filter((r) =>
        calls.find((c) => c.agent === agent)!.system.includes(r));
      expect(stated, agent).toEqual([rule]);
    }
  });

  it("mention World Bible facts only when there is a World Bible", async () => {
    const calls = await planningCalls(bmwProject());
    expect(calls.some((c) => c.system.includes(PHYSICAL_RULES.sharedFacts))).toBe(false);
  });

  it.each(["surreal dreamlike", "Pixar-like"])("say nothing in a %s project", async (style) => {
    const project = bmwProject({ style });
    const calls = await planningCalls(project, worldBible(project.id));
    for (const call of calls) {
      for (const rule of Object.values(PHYSICAL_RULES)) expect(call.system, call.agent).not.toContain(rule);
    }
  });

  /** Listed so that a preset added later is classified on purpose. */
  it("treat these presets, and typed styles like them, as non-realistic", () => {
    expect(STYLE_PRESETS.map((p) => p.value).filter((value) => !isRealisticStyle(value))).toEqual([
      "animated 3d", "2d animation", "anime", "watercolor illustration", "graphic novel", "surreal dreamlike",
    ]);
    for (const style of ["stop-motion puppets", "dark fantasy", "hand-painted storybook"]) {
      expect(isRealisticStyle(style), style).toBe(false);
    }
    for (const style of ["dreamy, soft-focus romance", "hyperreal", "", undefined]) {
      expect(isRealisticStyle(style), String(style)).toBe(true);
    }
  });
});