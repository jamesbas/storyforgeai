import { describe, expect, it } from "vitest";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import { bindingIsCurrent, ensureRequirementBinding } from "@/lib/agents/requirement-binding";
import type { ConceptContract, Requirement } from "@/lib/schemas/concept-contract";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import {
  HANDOFF_IMAGE_ANSWER,
  HANDOFF_VIDEO_ANSWER,
  bmwContract,
  bmwProject,
  handoffDraft,
  recordingProvider,
} from "@/tests/fixtures/concept-drift-bmw";

/**
 * SPEC-013 Phase 2: the render-prompt handoff.
 *
 * The prompt writers saw only the scene card, so a fact the card summarised
 * away — the car's make, which seat someone is in — could not come back. Each
 * scene's requests now carry the approved requirements bound to it: standing
 * facts everywhere, and an event or a passing state only where a card shows it.
 */

const WAVE: Requirement = {
  id: "R06", kind: "event", statement: "The passerby waves goodbye as he walks on.", strength: "hard",
  source: { kind: "user_approved" }, entityIds: [], observable: "when_in_shot",
};

function setup(contract: ConceptContract = bmwContract({ requirements: [...bmwContract().requirements, WAVE] })) {
  const project = bmwProject();
  const first = handoffDraft(project);
  const second: SceneDraft = {
    ...first,
    id: `${project.id}-scene-002`,
    sceneNumber: 2,
    title: "Goodbye",
    storyBeat: "The passerby waves goodbye and walks on.",
    actionDescription: "The passerby waves goodbye to the couple and walks away along the path.",
  };
  return { project, contract, drafts: [first, second] };
}

const idsIn = (payload: Record<string, unknown> | undefined) =>
  ((payload?.requirements as { items?: { id: string }[] } | undefined)?.items ?? []).map((item) => item.id);

describe("the requirements a scene's prompts are given", () => {
  it("are the standing facts plus what that scene shows, and nothing from another scene", async () => {
    const { project, contract, drafts } = setup();
    const { provider, calls } = recordingProvider({
      // R99 is not a requirement, R01 is said to belong to one scene only, and
      // R06 is placed where the card shows it.
      requirement_binding: () => ({ throughout: ["R03"], scenes: [{ number: 1, ids: ["R01"] }, { number: 2, ids: ["R06", "R99"] }] }),
      image_prompt: () => HANDOFF_IMAGE_ANSWER,
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });

    const bound = await ensureRequirementBinding(contract, drafts, provider);
    expect(bound?.fresh).toBe(true);
    // R01 names the car, so it holds wherever the car is in view; R05 lists
    // segment 1, so it goes exactly there whatever the model said.
    expect(bound?.binding).toMatchObject({
      revision: contract.revision,
      throughout: ["R01", "R03"],
      scenes: [{ requirementIds: ["R05"] }, { requirementIds: ["R06"] }],
      unbound: [],
    });

    await attachScenePrompts(project, drafts, provider, { contract, binding: bound!.binding });

    const rendering = calls.filter((call) => call.agent === "image_prompt" || call.agent === "video_prompt");
    const forScene = (n: number) => rendering.filter((call) => (call.payload?.scene as { sceneNumber: number }).sceneNumber === n);
    expect(forScene(1).length).toBeGreaterThanOrEqual(2);
    expect(forScene(2).length).toBeGreaterThanOrEqual(2);
    for (const call of forScene(1)) expect(idsIn(call.payload)).toEqual(["R01", "R03", "R05"]);
    for (const call of forScene(2)) expect(idsIn(call.payload)).toEqual(["R01", "R03", "R06"]);
    for (const call of rendering) {
      expect(call.system).toContain("They outrank the scene card");
      expect(call.user).toContain("The car is a BMW.");
    }
  });

  it("are not sent, and no binding is made, until the contract is approved", async () => {
    const { project, drafts } = setup();
    const contract = bmwContract({ approval: "draft", approvedAt: undefined });
    const { provider, calls } = recordingProvider({
      image_prompt: () => HANDOFF_IMAGE_ANSWER,
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });

    expect(await ensureRequirementBinding(contract, drafts, provider)).toBeUndefined();
    await attachScenePrompts(project, drafts, provider, { contract });

    expect(calls.some((call) => call.agent === "requirement_binding")).toBe(false);
    for (const call of calls) {
      expect(call.payload).not.toHaveProperty("requirements");
      expect(call.system).not.toContain("They outrank the scene card");
    }
  });

  it("keep a binding until a card or the approved revision changes", async () => {
    const { contract, drafts } = setup();
    const { provider, calls } = recordingProvider({ requirement_binding: () => ({ throughout: [], scenes: [] }) });
    const { binding } = (await ensureRequirementBinding(contract, drafts, provider))!;
    const stored = { ...contract, binding };

    expect(bindingIsCurrent(stored, binding, drafts)).toBe(true);
    expect(await ensureRequirementBinding(stored, drafts, provider)).toEqual({ binding, fresh: false });
    expect(calls).toHaveLength(1);

    const edited = [drafts[0]!, { ...drafts[1]!, actionDescription: "The passerby walks off without a word." }];
    expect(bindingIsCurrent(stored, binding, edited)).toBe(false);
    expect(bindingIsCurrent({ ...stored, revision: stored.revision + 1 }, binding, drafts)).toBe(false);
  });

  it("is not saved when the model gave no reading of the cards", async () => {
    const { contract, drafts } = setup();
    const { provider } = recordingProvider();

    const bound = await ensureRequirementBinding(contract, drafts, provider);

    // The fallback still scopes this run — standing facts everywhere, segment
    // requirements where they say — but is not kept as if the cards were read.
    expect(bound).toMatchObject({ fresh: false, binding: { throughout: ["R01", "R03"], unbound: ["R06"] } });
  });
});

/**
 * The seat rule names car seats in its examples, so a scene with nobody seated
 * and no vehicle must not be sent it: a story without a car should not be
 * handed one.
 */
describe("the rule for naming seats", () => {
  it("is given only to a scene whose card has a seat or a vehicle in it", async () => {
    const project = bmwProject();
    const car = handoffDraft(project);
    const kitchen: SceneDraft = {
      ...car,
      id: `${project.id}-scene-002`,
      sceneNumber: 2,
      title: "Morning Coffee",
      storyBeat: "Mara pours coffee in a quiet kitchen.",
      visualDescription: "Medium shot, eye level. Mara stands at the kitchen counter in morning light.",
      actionDescription: "Mara pours coffee into a white mug and looks out of the window.",
    };
    const { provider, calls } = recordingProvider({
      image_prompt: () => HANDOFF_IMAGE_ANSWER,
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });

    await attachScenePrompts(project, [car, kitchen], provider);

    const systems = (n: number) => calls
      .filter((call) => (call.payload?.scene as { sceneNumber?: number } | undefined)?.sceneNumber === n)
      .map((call) => call.system);
    expect(systems(1).length).toBeGreaterThan(0);
    for (const system of systems(1)) expect(system).toContain("Name a seat by its role");
    expect(systems(2).length).toBeGreaterThan(0);
    for (const system of systems(2)) expect(system).not.toMatch(/Name a seat|driver's seat|passenger seat/i);
  });
});
