import { describe, expect, it } from "vitest";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import {
  requirementDrops,
  requirementSentences,
  sceneRequirementChecks,
  seatNamedBySide,
  withRequirementClauses,
} from "@/lib/agents/requirement-gate";
import { countWords } from "@/lib/agents/media-prompt-spec";
import { conceptContractSchema, type ConceptContract } from "@/lib/schemas/concept-contract";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import {
  HANDOFF_IMAGE_ANSWER,
  HANDOFF_VIDEO_ANSWER,
  bmwContract,
  bmwProject,
  handoffDraft,
  recordingProvider,
} from "@/tests/fixtures/concept-drift-bmw";

/**
 * SPEC-013 §8.4: the requirement gate on a written frame prompt.
 *
 * A synthetic contract shaped like the case that motivated it: a couple seated
 * in named seats of a particular car, parked in a lot that sits on a trail.
 */
function seatedContract(): ConceptContract {
  return conceptContractSchema.parse({
    version: 1,
    revision: 1,
    originalConcept: "Mara and her husband sit in their silver Volvo V60 in a trailhead parking lot.",
    originalConceptHash: "synthetic",
    adherence: "balanced",
    approval: "approved",
    approvedAt: "2026-12-14T00:00:00.000Z",
    entities: [
      { id: "mara", kind: "person", label: "Mara, the wife", aliases: ["Mara", "the wife", "the passenger"] },
      { id: "husband", kind: "person", label: "The husband", aliases: ["the husband", "the driver"] },
      { id: "walker", kind: "person", label: "A man walking by", aliases: ["the man"] },
      {
        id: "car", kind: "vehicle", label: "Silver Volvo V60", aliases: ["the silver Volvo", "the car"],
        attributes: { make: "Volvo", model: "V60", colour: "silver" },
      },
      { id: "driver-seat", kind: "object", label: "Driver seat", aliases: ["the driver seat"], parentId: "car" },
      { id: "passenger-seat", kind: "object", label: "Passenger seat", aliases: ["the passenger seat", "the seat"], parentId: "car" },
      { id: "window", kind: "object", label: "Car passenger window", aliases: ["the open window"], parentId: "car" },
      { id: "trail", kind: "location", label: "Lakeside trail", aliases: ["the trail"] },
      { id: "lot", kind: "location", label: "Trailhead parking lot", aliases: ["the parking lot", "the lot"], parentId: "trail" },
      { id: "gravel", kind: "location", label: "Gravel surface", aliases: ["the gravel"], parentId: "lot" },
    ],
    requirements: [
      {
        id: "R01", kind: "entity", statement: "A silver Volvo V60 appears in the film.", strength: "hard",
        source: { kind: "user_approved" }, entityIds: ["car"],
      },
      {
        id: "R02", kind: "location", statement: "The story takes place in a trailhead parking lot.", strength: "hard",
        source: { kind: "user_approved" }, entityIds: ["lot", "trail"],
      },
      {
        id: "R03", kind: "relationship", statement: "Mara sits in the passenger seat.", strength: "hard",
        source: { kind: "user_approved" }, entityIds: ["mara", "passenger-seat"],
        relation: { subject: "mara", predicate: "seated_in", object: "passenger-seat" },
      },
      {
        id: "R04", kind: "relationship", statement: "The husband sits in the driver seat.", strength: "soft",
        source: { kind: "user_approved" }, entityIds: ["husband", "driver-seat"],
        relation: { subject: "husband", predicate: "seated_in", object: "driver-seat" },
      },
      {
        id: "R05", kind: "entity", statement: "A man walks by the car.", strength: "hard",
        source: { kind: "user_approved" }, entityIds: ["walker"],
      },
    ],
  });
}

const SCENE = {
  id: "scene-1", sceneNumber: 1, title: "Parked", storyBeat: "They wait in the car.",
  actionDescription: "Mara and her husband sit in the parked car.", visualDescription: "Medium shot.",
};

const checks = () => sceneRequirementChecks(seatedContract(), undefined, SCENE);
const dropped = (text: string) => requirementDrops(text, checks()).map((d) => `${d.id}:${d.reason}`);
const SETTING = "Medium shot, eye level. In the trailhead parking lot, the silver Volvo V60 is parked.";

describe("which requirements a word can settle", () => {
  it("checks the vehicle, the place and each seat, and never a person by name", () => {
    expect(checks().map((check) => `${check.id}:${check.kind}`)).toEqual([
      "R01:named", "R02:named", "R03:seat", "R04:seat",
    ]);
  });

  it("checks nothing without an approved contract", () => {
    expect(sceneRequirementChecks(undefined, undefined, SCENE)).toEqual([]);
    expect(sceneRequirementChecks({ ...seatedContract(), approval: "draft" }, undefined, SCENE)).toEqual([]);
  });
});

describe("the vehicle is named by what makes it that vehicle", () => {
  it("is dropped when the car is in view but only as 'the car'", () => {
    expect(dropped("Medium shot. In the parking lot, Mara sits in the passenger seat of the car.")).toEqual(["R01:missing"]);
  });

  it("is kept by its make or its model", () => {
    expect(dropped("Medium shot. In the parking lot, Mara sits in the passenger seat of the Volvo.")).toEqual([]);
    expect(dropped("Medium shot. In the parking lot, Mara sits in the passenger seat of the V60.")).toEqual([]);
  });

  it("is not asked of a frame with no vehicle in it", () => {
    expect(dropped("Wide shot. A heron stands in the reeds beside the parking lot.")).toEqual([]);
  });
});

describe("the place is the most specific one the requirement names", () => {
  it("is not kept by naming only the trail the lot sits on", () => {
    expect(dropped("Wide shot. The silver Volvo V60 is parked beside the sandy trail.")).toEqual(["R02:missing"]);
  });

  it("is kept by the lot, or by a place inside it", () => {
    expect(dropped("Wide shot. The silver Volvo V60 is parked in the lot.")).toEqual([]);
    expect(dropped("Wide shot. The silver Volvo V60 is parked on the gravel.")).toEqual([]);
  });

  it("is not asked of a close-up, which has no place in it", () => {
    expect(dropped("Close-up, eye level. Mara sits in the passenger seat of the Volvo.")).toEqual([]);
  });

  it("asks nothing of an extreme close-up on a detail", () => {
    expect(dropped("Extreme close-up, eye level. Mara's hand grips the seat fabric of the car.")).toEqual([]);
  });
});

describe("a seated person is put in their own seat by its role", () => {
  it("accepts the role however it is worded", () => {
    expect(dropped(`${SETTING} Mara sits in the front passenger's seat.`)).toEqual([]);
    expect(dropped(`${SETTING} Mara sits in the front passenger seat beside the husband in the driver seat.`)).toEqual([]);
  });

  it("is dropped for a seat named by its side or a seat named generically", () => {
    expect(dropped(`${SETTING} Mara sits in the right-hand seat.`)).toEqual(["R03:missing"]);
    expect(dropped(`${SETTING} Mara sits in the seat.`)).toEqual(["R03:missing"]);
  });

  it("is contradicted when the frame seats them in another seat", () => {
    expect(dropped(`${SETTING} Mara sits in the driver seat. The passenger seat is empty.`)).toEqual(["R03:contradicted"]);
  });

  it("is not asked of a frame the person is not named in", () => {
    expect(dropped(`${SETTING} A heron lands on the bonnet.`)).toEqual([]);
  });

  it("flags a seat named by its side only where a seat is required", () => {
    expect(seatNamedBySide("Mara sits in the right-hand seat.", checks())).toBe(true);
    expect(seatNamedBySide("Mara sits in the left rear seat.", checks())).toBe(true);
    expect(seatNamedBySide("Mara sits on the left of the frame.", checks())).toBe(false);
    expect(seatNamedBySide("Mara sits in the right-hand seat.", [])).toBe(false);
  });
});

describe("the repair", () => {
  it("protects only the first sentence that carries each requirement from a trim", () => {
    const text = `${SETTING} Mara sits in the passenger seat. The Volvo's paint is dusty. The Volvo's tyres are new.`;
    expect(requirementSentences(text, checks())).toEqual([
      "In the trailhead parking lot, the silver Volvo V60 is parked.",
      "Mara sits in the passenger seat.",
    ]);
  });
  it("states what is missing once, in physical words, and repeats nothing", () => {
    const text = "Medium shot. Mara sits in the right-hand seat of the car.";
    const once = withRequirementClauses(text, requirementDrops(text, checks()));
    expect(once).toBe(
      `${text} The vehicle is the silver Volvo V60. The setting is the trailhead parking lot. Mara sits in the passenger seat.`,
    );
    expect(requirementDrops(once, checks())).toEqual([]);
    expect(withRequirementClauses(once, requirementDrops(text, checks()))).toBe(once);
  });

  it("leaves a contradiction for the retry or a person rather than stating both seats", () => {
    const text = `${SETTING} Mara sits in the driver seat.`;
    expect(withRequirementClauses(text, requirementDrops(text, checks()))).toBe(text);
  });
});

describe("the gate in the prompt writer", () => {
  const budgets = { version: 1 as const, imageWords: 300, wordsPerExtraPerson: 75, imageMaxWords: 600, videoWords: 250 };

  it("holds an image prompt under what a 512-token encoder reads, and a long-context model only under the limits", async () => {
    const ceiling = async (imageModel: string) => {
      const project = bmwProject({ imageModel });
      const { provider, calls } = recordingProvider({
        image_prompt: () => HANDOFF_IMAGE_ANSWER,
        video_prompt: () => HANDOFF_VIDEO_ANSWER,
      });
      await attachScenePrompts(project, [handoffDraft(project)], provider, { budgets });
      const system = calls.find((call) => call.agent === "image_prompt")!.system;
      return { words: Number(system.match(/within (\d+) words/)?.[1]), system };
    };
    // Three people: 300 + 2 × 75 = 450 words, which a 512-token encoder would cut short.
    const krea = await ceiling("krea2_raw");
    const flux = await ceiling("flux2_klein_9b");
    const flux3 = await ceiling("flux3_klein_nvfp4");
    expect(krea.words).toBe(350);
    expect(flux.words).toBe(350);
    expect(flux3.words).toBe(450);
    expect(krea.system).toContain("Krea reads only about the first 380 words");
    expect(flux.system).not.toContain("Krea reads only");
  });

  it("keeps a requirement's sentence when an over-long prompt is trimmed", async () => {
    const project = bmwProject({ imageModel: "krea2_turbo" });
    const filler = Array.from({ length: 120 }, (_, i) => `Detail${i} of the scenery is visible.`).join(" ");
    const long = `${HANDOFF_IMAGE_ANSWER.startFramePrompt} ${filler} The car is a BMW.`;
    const { provider } = recordingProvider({
      image_prompt: () => ({ ...HANDOFF_IMAGE_ANSWER, startFramePrompt: long, endFramePrompt: long }),
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });
    const executions: ArtifactExecution[] = [];
    const [scene] = await attachScenePrompts(project, [handoffDraft(project)], provider, {
      budgets, contract: bmwContract(), onExecution: (e) => executions.push(e),
    });
    expect(executions.find((e) => e.artifact.endsWith(".image_prompt"))?.detail).toContain("trimmed=over_budget");
    for (const prompt of [scene!.prompts.startFramePrompt, scene!.prompts.endFramePrompt]) {
      expect(countWords(prompt)).toBeLessThanOrEqual(350);
      expect(prompt).toContain("The car is a BMW.");
      expect(prompt).not.toContain("Detail119");
    }
  });

  it("reports a requirement the retry and the repair could not restore", async () => {
    const project = bmwProject();
    const contract = seatedContract();
    const draft = { ...handoffDraft(project), actionDescription: "Mara sits in the parked Volvo in the trailhead parking lot." };
    const seatedWrong =
      "Medium shot, eye level. In the trailhead parking lot, Mara sits in the driver seat of the silver Volvo V60. " +
      "Exactly one person is in frame.";
    const { provider, calls } = recordingProvider({
      image_prompt: () => ({ startFramePrompt: seatedWrong, endFramePrompt: seatedWrong, imageNegativePrompt: "blur" }),
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });
    const executions: ArtifactExecution[] = [];
    const [scene] = await attachScenePrompts(project, [{ ...draft, frameVisibility: { start: ["Mara"], end: ["Mara"] } }], provider, {
      contract, onExecution: (e) => executions.push(e),
    });
    const [, retry] = calls.filter((call) => call.agent === "image_prompt");
    expect(retry!.system).toContain('R03 "Mara sits in the passenger seat."');
    expect(retry!.system).toContain("remove the sentence that seats them elsewhere");
    // Not appended: the prompt would then seat her in both.
    expect(scene!.prompts.startFramePrompt).not.toContain("Mara sits in the passenger seat.");
    expect(executions.find((e) => e.artifact.endsWith(".image_prompt"))?.detail).toContain("requirements=R03");
    expect(scene!.prompts.promptWarnings).toContain("start: requirement_dropped (R03)");
  });
});
