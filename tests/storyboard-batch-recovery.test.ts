import { describe, expect, it } from "vitest";
import type { ZodType, ZodTypeDef } from "zod";
import { storyboardAgent } from "@/lib/agents/storyboard-agent";
import type { PlanningProvider, ProviderResult } from "@/lib/agents/llm/provider";
import type { AgentContext } from "@/lib/agents/types";
import type { Project } from "@/lib/schemas/project";

/**
 * A batch of cards lost to a reply that was nearly right.
 *
 * Live on WanGP's engine a 16-scene storyboard kept 10 cards: whole batches of
 * three were discarded because one card left out `status`, or `sceneNumber`, or
 * because the model's JSON slipped once. All of those fields are derived, and
 * the slip did not recur when the same batch was asked again.
 */

const project = {
  id: "p",
  title: "A piece",
  concept: "x",
  segmentCount: 6,
  segmentSeconds: 20,
  finalTrimSeconds: 0,
  modelStrategy: "auto",
  style: "cinematic",
  tone: "neutral",
  creativeMode: "film_short",
  dialogueRequired: false,
} as unknown as Project;

function ctx(): AgentContext {
  return {
    project,
    brief: { logline: "l", synopsis: "s" },
    storyPlan: {
      projectId: "p",
      title: "T",
      logline: "l",
      emotionalProgression: Array.from({ length: 6 }, (_, i) => `feeling ${i + 1}`),
      segmentBeats: Array.from({ length: 6 }, (_, i) => `beat ${i + 1}`),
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
  } as unknown as AgentContext;
}

/** A card as a model writes it: content only, none of the bookkeeping. */
const card = (n: number) => ({
  title: `Model scene ${n}`,
  sceneObjective: "o",
  storyBeat: `beat ${n}`,
  visualDescription: "v",
  actionDescription: "a",
  cameraMovement: "static",
  transitionIn: "Cut",
  transitionOut: "Cut",
});

/** Answers each request through the real schema, failing the ones `fail` picks. */
function provider(fail: (call: number, segments: number[]) => ProviderResult<never> | null) {
  const calls: number[][] = [];
  const result: PlanningProvider = {
    name: "test",
    generateJson: async () => null,
    async generate<T>(_system: string, user: string, schema: ZodType<T, ZodTypeDef, unknown>) {
      const segments = (JSON.parse(user) as { segmentNumbers: number[] }).segmentNumbers;
      calls.push(segments);
      const failure = fail(calls.length, segments);
      if (failure) return failure as ProviderResult<T>;
      const parsed = schema.safeParse({ scenes: segments.map(card) });
      return parsed.success
        ? { ok: true as const, value: parsed.data, provider: "test", model: "m" }
        : { ok: false as const, reason: "schema_mismatch" as const, provider: "test", detail: parsed.error.message };
    },
  };
  return { provider: result, calls };
}

describe("storyboard batches that come back nearly right", () => {
  it("accepts cards without ids, numbering, timing or status, and derives them", async () => {
    const { provider: model } = provider(() => null);
    const scenes = await storyboardAgent(ctx(), model);
    expect(scenes.map((s) => s.title)).toEqual([1, 2, 3, 4, 5, 6].map((n) => `Model scene ${n}`));
    expect(scenes.map((s) => [s.id, s.sceneNumber, s.startTimeSeconds, s.status])).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => [`p-scene-00${n}`, n, (n - 1) * 20, "planned"]),
    );
  });

  it("asks once more for a batch whose reply was malformed, and keeps the second answer", async () => {
    const { provider: model, calls } = provider((call) =>
      call === 1 ? { ok: false, reason: "unparseable_json", provider: "test" } : null,
    );
    const ctxWithFallbacks = ctx();
    const scenes = await storyboardAgent(ctxWithFallbacks, model);
    expect(calls.map((segments) => segments[0])).toEqual([1, 1, 5]);
    expect(scenes.every((s) => s.title.startsWith("Model scene"))).toBe(true);
    expect(ctxWithFallbacks.fallbacks).toBeUndefined();
  });

  it("does not repeat a request that failed outright, and names the scenes the builder wrote", async () => {
    const { provider: model, calls } = provider((_call, segments) =>
      segments[0] === 5 ? { ok: false, reason: "request_failed", detail: "Request timed out.", provider: "test" } : null,
    );
    const context = ctx();
    const scenes = await storyboardAgent(context, model);
    expect(calls.map((segments) => segments[0])).toEqual([1, 5]);
    expect(scenes.slice(4).some((s) => s.title.startsWith("Model scene"))).toBe(false);
    expect(context.fallbacks).toEqual([
      expect.objectContaining({ reason: "scene_count_short", scenes: ["p-scene-005", "p-scene-006"] }),
    ]);
  });
});
