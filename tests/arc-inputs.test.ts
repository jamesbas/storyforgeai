import { describe, expect, it, vi } from "vitest";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import { arcEditedByHand, arcInputChanges } from "@/lib/agents/arc-inputs";
import {
  createProject,
  generateStoryboard,
  generateVariants,
  getProjectRecord,
  selectVariant,
  updatePlan,
} from "@/lib/services/project-service";
import type { StoryPlan } from "@/lib/schemas/agents";
import {
  BMW_CONCEPT,
  bmwContract,
  recordingProvider,
  storyboardAnswer,
} from "@/tests/fixtures/concept-drift-bmw";

/**
 * SPEC-013 Phase 1, slice 6 (assessment F10): an arc planned for one creative
 * direction, or one set of approved requirements, is not silently reused once
 * the user has chosen another. The storyboard rewrites it first — unless the
 * user edited its beats, which are then theirs and only flagged.
 */

const live = vi.hoisted(() => ({ provider: null as PlanningProvider | null }));
vi.mock("@/lib/agents/llm/provider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents/llm/provider")>()),
  getPlanningProvider: () => live.provider,
}));

const arc = (writtenAgainst: StoryPlan["writtenAgainst"]) => ({
  storyPlan: {
    projectId: "p", title: "t", logline: "l", emotionalProgression: [], segmentBeats: ["b"], writtenAgainst,
  } as StoryPlan,
});

describe("what an arc was planned for", () => {
  it("notices requirements approved, revised or withdrawn since, and ignores a draft", () => {
    const unplanned = arc({ selectedVariantId: null });
    const planned = arc({ selectedVariantId: null, contractRevision: 1 });

    expect(arcInputChanges({ ...unplanned, conceptContract: bmwContract() })).toEqual(["requirements"]);
    expect(arcInputChanges({ ...planned, conceptContract: bmwContract() })).toEqual([]);
    expect(arcInputChanges({ ...planned, conceptContract: bmwContract({ revision: 2 }) })).toEqual(["requirements"]);
    expect(arcInputChanges(planned)).toEqual(["requirements"]);
    expect(arcInputChanges({
      ...unplanned, conceptContract: bmwContract({ approval: "draft", approvedAt: undefined }),
    })).toEqual([]);
  });

  /** Calling every arc from before this was recorded stale would rewrite them all. */
  it("judges the direction only on arcs that recorded one", () => {
    expect(arcInputChanges({ ...arc({}), selectedVariantId: "v2" })).toEqual([]);
    expect(arcInputChanges({ ...arc({ selectedVariantId: null }), selectedVariantId: "v2" })).toEqual(["direction"]);
    expect(arcInputChanges({ ...arc({ selectedVariantId: "v2" }), selectedVariantId: "v2" })).toEqual([]);
  });
});

describe("changing the direction after the arc is written", () => {
  async function seeded() {
    const created = await createProject({
      concept: BMW_CONCEPT, requestedDurationSeconds: 20, generationMode: "storyboard_only",
    });
    let written = 0;
    const recorder = recordingProvider({
      story_architect: () => ({
        projectId: created.id,
        title: "Parked at the Park",
        logline: "A couple chats with passersby from their parked car.",
        emotionalProgression: ["warmth"],
        segmentBeats: [`Arc ${++written}: a passerby stops at the open side window.`],
      }),
      storyboard: () => storyboardAnswer(created),
    });
    live.provider = recorder.provider;
    // Nothing answers the Variant Explorer, so these are the builder's directions.
    const variants = (await generateVariants(created.id)).variants!;
    await selectVariant(created.id, variants[0]!.id);
    const first = await generateStoryboard(created.id);
    const architect = () => recorder.calls.filter((c) => c.agent === "story_architect");
    return { id: created.id, variants, first, architect };
  }

  it("rewrites the arc for the new direction before drafting the cards", async () => {
    const { id, variants, first, architect } = await seeded();
    expect(first.storyPlan!.segmentBeats[0]).toMatch(/^Arc 1:/);
    expect(first.storyPlan!.writtenAgainst?.selectedVariantId).toBe(variants[0]!.id);

    // The direction it was written for is still selected: the model's arc stands.
    await generateStoryboard(id);
    expect(architect()).toHaveLength(1);

    await selectVariant(id, variants[1]!.id);
    const second = await generateStoryboard(id);

    expect(architect()).toHaveLength(2);
    expect(architect()[1]!.user).toContain(variants[1]!.name);
    expect(second.storyPlan!.segmentBeats[0]).toMatch(/^Arc 2:/);
    expect(second.storyPlan!.writtenAgainst?.selectedVariantId).toBe(variants[1]!.id);
  });

  it("keeps beats the user edited, and leaves them flagged", async () => {
    const { id, variants, architect } = await seeded();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await updatePlan(id, "story", { segmentBeats: ["The couple wave from their parked car."] });

    await selectVariant(id, variants[1]!.id);
    const after = await generateStoryboard(id);

    expect(architect()).toHaveLength(1);
    expect(after.storyPlan!.segmentBeats).toEqual(["The couple wave from their parked car."]);
    const record = await getProjectRecord(id);
    expect(arcInputChanges(record)).toEqual(["direction"]);
    expect(arcEditedByHand(record)).toBe(true);
  });
});
