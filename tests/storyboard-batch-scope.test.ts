import { describe, it, expect, vi } from "vitest";
import { storyboardAgent } from "@/lib/agents/storyboard-agent";
import { planningPayloadForSegments } from "@/lib/agents/creative-context";
import type { CreativePlans } from "@/lib/agents/creative-context";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import type { AgentContext } from "@/lib/agents/types";
import type { Project } from "@/lib/schemas/project";

/**
 * A scene card written against somebody else's beat.
 *
 * The storyboard is requested four cards at a time and carefully slices the
 * beats to match — but the Agentic Canvas plans went over whole, and
 * `sceneIntent` and `sceneShotPlans` are keyed by segment across the entire
 * project. So a call writing scenes 5 to 8 was given four beats and all
 * twenty-seven of the Director's intents, which is the rest of the film in
 * detail.
 *
 * Live on a 27-segment project, scene 8 ("The Encirclement") came back as
 * intents 8, 11 and 12 merged into one card: it opened on the men closing in,
 * then spun her, then had Leroy enter her — four later scenes of action
 * compressed into one twenty-second shot, while beat 8 was only "Leroy lifts
 * the hem of her sundress while Ray and Bill stand up".
 */

const project = {
  id: "p",
  title: "A piece",
  concept: "x",
  segmentCount: 12,
  segmentSeconds: 20,
  finalTrimSeconds: 0,
  modelStrategy: "auto",
  style: "cinematic",
  tone: "neutral",
  creativeMode: "film_short",
} as unknown as Project;

const plans = {
  directorialPlan: {
    projectId: "p",
    creativeThesis: "The thesis for the whole piece.",
    pacingStrategy: "steady",
    emotionalArc: ["a"],
    performanceDirection: ["d"],
    sceneIntent: Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [String(i + 1), `intent for segment ${i + 1}`]),
    ),
    approvalNotes: ["n"],
  },
  cinematographyPlan: {
    projectId: "p",
    cameraLanguage: "The camera language for the whole piece.",
    lensAndFramingRules: ["35mm"],
    movementRules: ["m"],
    lightingRules: ["li"],
    sceneShotPlans: Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [String(i + 1), `shot for segment ${i + 1}`]),
    ),
    transitionLanguage: ["Continuous"],
  },
} as unknown as CreativePlans;

function ctx(): AgentContext {
  return {
    project,
    brief: { logline: "l", synopsis: "s" },
    storyPlan: {
      projectId: "p",
      title: "T",
      logline: "l",
      emotionalProgression: Array.from({ length: 12 }, (_, i) => `feeling ${i + 1}`),
      segmentBeats: Array.from({ length: 12 }, (_, i) => `beat ${i + 1}`),
    },
    visualBible: {
      projectId: "p",
      artDirection: "a",
      colorPalette: ["c"],
      lightingRules: ["l"],
      cameraStyle: "s",
      characters: [],
      locations: [],
      props: [],
      negativeRules: [],
    },
    cast: [],
    plans,
  } as unknown as AgentContext;
}

/** Answers every batch with the right number of cards, recording what it saw. */
function recording() {
  const payloads: Record<string, unknown>[] = [];
  const systems: string[] = [];
  const provider = {
    name: "fake",
    async generateJson(system: string, user: string) {
      systems.push(system);
      const payload = JSON.parse(user) as { segmentNumbers: number[] };
      payloads.push(payload);
      return {
        scenes: payload.segmentNumbers.map((n) => ({
          id: `s-${n}`,
          projectId: "p",
          sceneNumber: n,
          title: `Scene ${n}`,
          visualDescription: `visual ${n}`,
          actionDescription: `action ${n}`,
          cameraMovement: "static",
          startTimeSeconds: 0,
          endTimeSeconds: 20,
          targetDurationSeconds: 20,
        })),
      };
    },
  } as unknown as PlanningProvider;
  return { provider, payloads, systems };
}

describe("the plans a storyboard batch is shown", () => {
  it("gives a batch only the scene intents for its own scenes", async () => {
    const { provider, payloads } = recording();
    await storyboardAgent(ctx(), provider);

    const second = payloads[1] as {
      segmentNumbers: number[];
      sceneIntent: Record<string, string>;
      plans: { directorialPlan: Record<string, unknown> };
    };
    expect(second.segmentNumbers).toEqual([5, 6, 7, 8]);
    expect(Object.keys(second.sceneIntent)).toEqual(["5", "6", "7", "8"]);
    expect(second.plans.directorialPlan).not.toHaveProperty("sceneIntent");
    // The live fault: intent 11 was in view while writing scene 8, and got used.
    expect(JSON.stringify(payloads[1])).not.toContain("segment 11");
  });

  it("scopes the shot plans the same way", async () => {
    const { provider, payloads } = recording();
    await storyboardAgent(ctx(), provider);

    const second = payloads[1] as {
      sceneShotPlans: Record<string, string>;
      plans: { cinematographyPlan: Record<string, unknown> };
    };
    expect(Object.keys(second.sceneShotPlans)).toEqual(["5", "6", "7", "8"]);
    expect(second.plans.cinematographyPlan).not.toHaveProperty("sceneShotPlans");
  });

  /** Thesis, camera language and the rest are meant to apply to every scene. */
  it("keeps the project-level plan fields whole", async () => {
    const { provider, payloads } = recording();
    await storyboardAgent(ctx(), provider);

    const second = payloads[1] as {
      plans: {
        directorialPlan: { creativeThesis: string };
        cinematographyPlan: { cameraLanguage: string; lensAndFramingRules: string[] };
      };
    };
    expect(second.plans.directorialPlan.creativeThesis).toBe("The thesis for the whole piece.");
    expect(second.plans.cinematographyPlan.cameraLanguage).toBe(
      "The camera language for the whole piece.",
    );
    expect(second.plans.cinematographyPlan.lensAndFramingRules).toEqual(["35mm"]);
  });

  it("pairs each beat with its segment number so a card cannot take the wrong one", async () => {
    const { provider, payloads } = recording();
    await storyboardAgent(ctx(), provider);

    const second = payloads[1] as { beatsBySegment: Record<string, string>; segmentBeats?: unknown };
    expect(second.beatsBySegment).toEqual({
      "5": "beat 5",
      "6": "beat 6",
      "7": "beat 7",
      "8": "beat 8",
    });
    // Once: the same beats also went as a list, repeating every one in every request.
    expect(second.segmentBeats).toBeUndefined();
  });

  it("tells the batch not to bring a later beat forward", async () => {
    const { provider, payloads } = recording();
    await storyboardAgent(ctx(), provider);

    const second = payloads[1] as { batchInstructions: string };
    expect(second.batchInstructions).toContain("This request covers scenes 5 to 8 of 12");
    expect(second.batchInstructions).toContain("do not merge two beats into one card");
    expect(second.batchInstructions).toContain("covers its own segment's beat and stops there");
  });
});

/**
 * The storyboard re-sends ~20K tokens of plans with every batch. A local
 * server only skips re-reading them when each call opens with the same bytes
 * as the last, so nothing batch-specific may come before the shared material.
 */
describe("what consecutive storyboard batches share", () => {
  it("sends every batch the same system prompt", async () => {
    const { provider, systems } = recording();
    await storyboardAgent(ctx(), provider);

    expect(systems).toHaveLength(3);
    expect(new Set(systems).size).toBe(1);
    expect(systems[0]).toContain("batchInstructions");
  });

  it("opens every batch with the same project-wide material, ahead of anything batch-specific", async () => {
    const { provider, payloads } = recording();
    await storyboardAgent(ctx(), provider);

    const shared = (p: Record<string, unknown>) =>
      JSON.stringify({ project: p.project, brief: p.brief, visualBible: p.visualBible, plans: p.plans });
    expect(Object.keys(payloads[0]!).slice(0, 4)).toEqual(["project", "brief", "visualBible", "plans"]);
    expect(shared(payloads[1]!)).toBe(shared(payloads[0]!));
    expect(shared(payloads[2]!)).toBe(shared(payloads[0]!));
    expect(Object.keys(payloads[0]!).at(-1)).toBe("batchInstructions");
  });

  it("primes the server once with a prefix every batch opens with", async () => {
    const { provider, payloads, systems } = recording();
    const primed: { system: string; user: string }[] = [];
    const users: string[] = [];
    const base = provider.generateJson.bind(provider);
    Object.assign(provider, {
      prime: async (system: string, user: string) => void primed.push({ system, user }),
      generateJson: (...args: Parameters<PlanningProvider["generateJson"]>) => {
        users.push(args[1]);
        return base(...args);
      },
    });
    await storyboardAgent(ctx(), provider);

    expect(primed).toHaveLength(1);
    expect(primed[0]!.system).toBe(systems[0]);
    expect(users).toHaveLength(payloads.length);
    for (const user of users) {
      expect(user.startsWith(primed[0]!.user)).toBe(true);
      expect(user.slice(primed[0]!.user.length)).toMatch(/^,"cast":/);
    }
  });

  it("does not prime a storyboard that fits in one call", async () => {
    const { provider } = recording();
    const primed: string[] = [];
    Object.assign(provider, { prime: async (_s: string, user: string) => void primed.push(user) });
    await storyboardAgent({ ...ctx(), project: { ...project, segmentCount: 3 } } as AgentContext, provider);

    expect(primed).toHaveLength(0);
  });

  it("writes as many cards per call as STORYBOARD_CARDS_PER_CALL allows", async () => {
    vi.stubEnv("STORYBOARD_CARDS_PER_CALL", "2");
    vi.resetModules();
    try {
      const { storyboardAgent: fresh } = await import("@/lib/agents/storyboard-agent");
      const { provider, payloads } = recording();
      const drafts = await fresh(ctx(), provider);

      expect(payloads.map((p) => p.segmentNumbers)).toEqual([
        [1, 2], [3, 4], [5, 6], [7, 8], [9, 10], [11, 12],
      ]);
      expect(drafts).toHaveLength(12);
      expect(Object.keys((payloads[2] as { sceneIntent: object }).sceneIntent)).toEqual(["5", "6"]);
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("planningPayloadForSegments", () => {
  it("keeps entries however the plan keyed them", () => {
    const oddlyKeyed = {
      directorialPlan: {
        ...(plans.directorialPlan as object),
        sceneIntent: { "Scene 5": "intent five", "6": "intent six" },
      },
    } as unknown as CreativePlans;

    const scoped = planningPayloadForSegments(oddlyKeyed, [5, 6]);

    expect(scoped?.directorialPlan?.sceneIntent).toEqual({
      "5": "intent five",
      "6": "intent six",
    });
  });

  it("returns nothing when there are no plans to scope", () => {
    expect(planningPayloadForSegments(undefined, [1, 2])).toBeUndefined();
    expect(planningPayloadForSegments({}, [1, 2])).toBeUndefined();
  });
});
