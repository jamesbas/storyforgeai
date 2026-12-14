import { describe, expect, it } from "vitest";

import { ACT_GUARD, gateImagePrompt, inventedGarments, repairImagePrompt, withoutActGuard } from "@/lib/agents/prompt-gate";
import type { ImageGateContext } from "@/lib/agents/prompt-gate";
import type { SceneDraft, ScenePrompts } from "@/lib/schemas/storyboard";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import { buildCreativeBrief, buildSceneDrafts, buildStoryPlan, buildVisualBible } from "@/lib/agents/mock-agents";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import { createProject, updateProjectModels } from "@/lib/services/project-service";

const GUARD = ACT_GUARD;

function ctx(participants: string[] = []): ImageGateContext {
  return {
    scene: {
      id: "p-scene-013",
      actionDescription: "Mara straddles Theo, naked.",
      visualDescription: "",
      storyBeat: "",
    } as SceneDraft,
    participants,
    explicit: true,
    establishedWardrobe: { start: "nude", end: "nude" },
    wardrobeChange: false,
  } as ImageGateContext;
}

const count = (text: string) => text.split(GUARD).length - 1;

describe("the act guard is stated once", () => {
  it("does not repeat a sentence the prompt already carries", () => {
    // Live, one scene shipped with the guard twice in the same prompt. A
    // diffusion model weights a repeated sentence twice.
    const repaired = repairImagePrompt(
      `Two figures on the chaise, Mara wearing a silk robe. ${GUARD}`,
      "start",
      ["wardrobe_contradicts_act"],
      ctx(),
    );
    expect(count(repaired)).toBe(1);
  });

  it("is added when the frame dresses a participant", () => {
    const repaired = repairImagePrompt(
      "Two figures on the chaise, Mara wearing a silk robe.",
      "start",
      ["wardrobe_contradicts_act"],
      ctx(),
    );
    expect(repaired).toContain(GUARD);
    expect(repaired).not.toContain("robe");
  });

  /** A copy of the guard with nothing left to correct is an echo, and is dropped. */
  it("is removed when the frame dresses nobody", () => {
    const repaired = repairImagePrompt(
      `Two figures on the chaise. ${GUARD}`,
      "start",
      ["wardrobe_contradicts_act"],
      ctx(),
    );
    expect(repaired).toBe("Two figures on the chaise.");
  });
});

describe("garment words that are not clothing anyone wears", () => {
  it.each([
    "Sweat coats her skin as Mara arches back.",
    "The position suits them both.",
    "Mara begins to dress.",
    "Mara is barefoot, no shoes.",
    "Mara lies back without a bra.",
    "Mara stands in her birthday suit.",
  ])("does not flag %j", (prompt) => {
    expect(inventedGarments(prompt, "nude")).toEqual([]);
  });

  it("still flags a coat somebody wears", () => {
    expect(inventedGarments("Theo in a long grey coat.", "nude")).toEqual(["coat"]);
  });
});

describe("a clothed onlooker beside the act", () => {
  const scope = { participants: ["Mara", "Theo"], others: ["Jules"] };

  it.each([
    "Mara straddles Theo while a waiter in a white shirt watches from the door.",
    "Mara straddles Theo. The bartender, in a black shirt, polishes a glass.",
    "Mara straddles Theo as Jules, in a grey suit, looks on.",
  ])("leaves the onlooker's clothes out of the check: %j", (prompt) => {
    expect(inventedGarments(prompt, "nude", scope)).toEqual([]);
  });

  it("still counts clothing on a participant named beside the onlooker", () => {
    expect(inventedGarments("A waiter watches Mara in her red dress.", "nude", scope)).toEqual(["dress"]);
  });

  it("does not trip the gate or earn the guard", () => {
    const prompt =
      "Medium shot. Mara straddles Theo, his cock (penis) inside her pussy (vagina), while a " +
      "waiter wearing a white shirt watches from the door. Exactly 3 people are in frame.";
    const gate = ctx(["Mara", "Theo"]);
    expect(gateImagePrompt(prompt, "start", gate)).not.toContain("wardrobe_contradicts_act");
    const repaired = repairImagePrompt(prompt, "start", ["wardrobe_contradicts_act"], gate);
    expect(repaired).toContain("waiter wearing a white shirt");
    expect(repaired).not.toContain(GUARD);
  });
});

describe("withoutActGuard", () => {
  it("removes every copy and leaves the rest of the prompt intact", () => {
    expect(withoutActGuard(`Medium shot. ${GUARD} Warm light. ${GUARD}`)).toBe("Medium shot. Warm light.");
  });
});

/**
 * Live, the opening shot of a parked car was read as undressing: its card had
 * "a strip of dry dirt" and, in a woman's description, "medium sized breasts".
 * The repair then wrote the act sentence into a frame with no act and replaced
 * her bikini with "naked".
 */
describe("a frame with no act in it", () => {
  const opening = (extra = ""): ImageGateContext => ({
    ...ctx(["Mara"]),
    scene: {
      id: "p-scene-001",
      actionDescription: "Mara sits in the passenger seat of the parked car.",
      visualDescription: `On the east side a strip of dry dirt, the scrub strip east of the car. Mara, blonde, medium sized breasts.${extra}`,
      storyBeat: "They wait in the car.",
    } as SceneDraft,
    establishedWardrobe: { start: "blue bikini", end: "blue bikini" },
  });
  const prompt = "Wide shot. Mara sits in the passenger seat in a blue bikini and a white t-shirt.";

  it("is not read as undressing because of a strip of ground or a description", () => {
    expect(gateImagePrompt(prompt, "start", opening())).not.toContain("wardrobe_contradicts_act");
  });

  it.each(["She strips off the dress.", "They strip her on the back seat.", "She strips."])(
    "still reads %j as undressing",
    (visualDescription) => {
      const scene = { ...opening().scene, visualDescription } as SceneDraft;
      expect(gateImagePrompt(prompt, "start", { ...opening(), scene })).toContain("wardrobe_contradicts_act");
    },
  );

  it("is never given the act sentence or has clothing taken off", () => {
    const undressed = opening(" She is topless.");
    expect(gateImagePrompt(prompt, "start", undressed)).toContain("wardrobe_contradicts_act");
    const repaired = repairImagePrompt(prompt, "start", ["wardrobe_contradicts_act"], undressed);
    expect(repaired).not.toContain(GUARD);
    expect(repaired).toContain("white t-shirt");
  });
});

describe("the guard does not travel from scene to scene", () => {
  async function setup() {
    const created = await createProject({
      concept: "Mara puts her ceramic cup on a wooden table in a quiet room.",
      requestedDurationSeconds: 60,
      sceneContinuity: "reuse_end_frame",
      generationMode: "keyframes_only",
    });
    // End-frame references on, so each scene opens on a verbatim copy of the last.
    const p = (await updateProjectModels(created.id, { endFrameReferences: true })).project;
    const bible = { ...buildVisualBible(p), characters: [{ name: "Mara", description: "A woman with brown hair." }] };
    const drafts = buildSceneDrafts(p, buildStoryPlan(p), buildCreativeBrief(p), bible).map((scene) => ({
      ...scene,
      visualDescription: "Medium shot, eye level. Mara sits at a wooden table in a quiet room.",
      actionDescription: "Mara puts her ceramic cup on the wooden table.",
      cameraMovement: "Fixed camera",
      transitionIn: "Continuous",
      transitionOut: "Continuous",
    }));
    return { p, bible, drafts };
  }

  async function run(
    { p, bible, drafts }: Awaited<ReturnType<typeof setup>>,
    echo: boolean,
    existing?: Record<string, ScenePrompts>,
    only?: Set<string>,
  ) {
    const shown: string[] = [];
    const provider: PlanningProvider = {
      name: "test",
      generateJson: async (system, user, schema) => {
        const data = JSON.parse(user.split("\nPrevious answer to rewrite:\n")[0]!) as Record<string, unknown>;
        if (system.startsWith("Convert two approved")) return null;
        shown.push(JSON.stringify([data.previousEndFramePrompt, data.carriedFrame, data.openingFrame]));
        const frame = "Medium shot, eye level, front. Mara sits at a wooden table in a quiet room, her " +
          "right hand on a ceramic cup. Exactly one woman is in frame.";
        return schema.parse({
          startFramePrompt: frame,
          // A model that copies the sentence from the frame it was shown.
          endFramePrompt: echo ? `${frame} ${GUARD}` : frame,
          imageNegativePrompt: "watermark",
        });
      },
    };
    const scenes = await attachScenePrompts(p, drafts, provider, { visualBible: bible, existing, only });
    return { scenes, shown };
  }

  it("drops a copy the model wrote itself", async () => {
    const { scenes } = await run(await setup(), true);
    for (const scene of scenes) {
      expect(scene.prompts.startFramePrompt).not.toContain(GUARD);
      expect(scene.prompts.endFramePrompt).not.toContain(GUARD);
    }
  });

  it("does not show the model a previous frame's guard, but keeps the carried opening verbatim", async () => {
    const project = await setup();
    const first = await run(project, false);
    const [one, two] = first.scenes;
    const existing = {
      [one!.id]: { ...one!.prompts, endFramePrompt: `${one!.prompts.endFramePrompt} ${GUARD}` },
      [two!.id]: two!.prompts,
    };
    const { scenes, shown } = await run(project, false, existing, new Set([two!.id]));
    expect(shown.length).toBeGreaterThan(0);
    for (const payload of shown) expect(payload).not.toContain(GUARD);
    // Seam detection compares the carried opening to the frame before it exactly.
    expect(scenes[1]!.prompts.startFramePrompt).toBe(existing[one!.id]!.endFramePrompt);
  });
});
