import { describe, expect, it } from "vitest";
import { deriveEndFraming, deriveFraming } from "@/lib/agents/media-prompt-builder";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import { framePromptBody } from "@/lib/agents/scene-cast";
import { buildSceneCheckInput, sceneCheckSources } from "@/lib/agents/scene-check";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import type { Scene } from "@/lib/schemas/storyboard";
import { recordingProvider } from "@/tests/fixtures/concept-drift-bmw";
import {
  EYE_LEVEL_PLAN,
  KEY_SENTENCE,
  NADIA_SENTENCE,
  NAMED_CAMERA,
  OMAR_SENTENCE,
  PLAIN_CAMERA,
  WAREHOUSE_BUDGETS,
  WAREHOUSE_VIDEO_ANSWER,
  warehouseBible,
  warehouseDrafts,
  warehouseImageAnswers,
  warehousePlan,
  warehouseProject,
  warehouseRecord,
} from "@/tests/fixtures/physics-warehouse";

/**
 * Phase 0 baseline for docs/build-specs/StoryForge-Physics-Plausibility-Build-Spec.md.
 *
 * A characterization, not a specification: assertions marked BASELINE pin what
 * the pipeline gets wrong today and are the ones Phase 1 flips. Update them
 * deliberately, never to make a failure go away. The unmarked ones are the
 * controls, and must hold before and after.
 */

async function write(camera: string = NAMED_CAMERA) {
  const project = warehouseProject();
  const bible = warehouseBible(project);
  const answers = warehouseImageAnswers(camera);
  const { provider, calls } = recordingProvider({
    image_prompt: (payload) => answers[(payload?.scene as Scene).sceneNumber - 1],
    video_prompt: () => WAREHOUSE_VIDEO_ANSWER,
  });
  const executions: ArtifactExecution[] = [];
  const scenes = await attachScenePrompts(project, warehouseDrafts(project), provider, {
    visualBible: bible,
    plans: { cinematographyPlan: warehousePlan(project.id) },
    budgets: WAREHOUSE_BUDGETS,
    onExecution: (execution) => executions.push(execution),
  });
  return { project, bible, scenes, calls, executions };
}

describe("Phase 0 baseline: the trim and the people it describes (RC1, RC2)", () => {
  it("deletes the only sentence saying someone is restrained, when the camera line names them", async () => {
    const { scenes, executions } = await write(NAMED_CAMERA);
    const { endFramePrompt, promptWarnings } = scenes[0]!.prompts;
    const body = framePromptBody(endFramePrompt);

    expect(body).toContain(NAMED_CAMERA);
    expect(body).toContain(OMAR_SENTENCE);
    // BASELINE (RC1): the camera line is "the first sentence naming" Nadia, so
    // it is what the trim keeps for her. Her pose and her restraint go.
    expect(body).not.toContain(NADIA_SENTENCE);
    expect(body).not.toMatch(/handcuff|overhead/i);
    // BASELINE: "that waistcoat pocket" now points at nobody.
    expect(body).toContain(KEY_SENTENCE);
    // BASELINE: described by nothing in the prose, she gets the full sheet
    // instead, which says what she looks like and not that she is held.
    expect(endFramePrompt).toMatch(/Character continuity \u2014 Nadia:/);

    // BASELINE (RC2): "Nadia's left" counts as naming her, so nothing reports it.
    expect(promptWarnings ?? []).toEqual([]);
    const image = executions.find((e) => e.artifact === `${scenes[0]!.id}.image_prompt`)!;
    expect(image.detail).toContain("trimmed=over_budget");
    expect(image.detail).not.toMatch(/participant|pose|undescribed/);
  });

  it("keeps everyone described when the same answer has no names in its camera line", async () => {
    const { scenes, executions } = await write(PLAIN_CAMERA);
    const body = framePromptBody(scenes[0]!.prompts.endFramePrompt);

    expect(body).toContain(OMAR_SENTENCE);
    expect(body).toContain(NADIA_SENTENCE);
    // Still over its limit, so the difference is what the trim chose to keep.
    expect(executions.find((e) => e.artifact === `${scenes[0]!.id}.image_prompt`)!.detail)
      .toContain("trimmed=over_budget");
  });
});

describe("Phase 0 baseline: camera height read from the card (RC3)", () => {
  const [card] = warehouseDrafts(warehouseProject());

  it("takes raised arms for a raised camera, over a plan that says eye level", async () => {
    // BASELINE (RC3): "both arms stretched overhead".
    expect(deriveFraming(card!, EYE_LEVEL_PLAN).cameraHeight).toBe("high angle");
    // The plan is not the cause: without those words, or a ruled-out move, it is read correctly.
    const lowered = {
      ...card!, cameraMovement: "Slow push-in at eye level.",
      visualDescription: card!.visualDescription.replace("overhead", "above her"),
    };
    expect(deriveFraming(lowered, EYE_LEVEL_PLAN).cameraHeight).toBe("eye level");

    // BASELINE: and the image writer is told to open the frame that way.
    const { calls } = await write();
    const image = calls.find((call) => call.agent === "image_prompt")!;
    expect((image.payload?.frameFraming as { end: string }).end).toBe("Medium wide shot, high angle, 40mm.");
  });

  it("takes a move the card rules out for the move itself", () => {
    const ruledOut = { ...card!, visualDescription: "Nadia stands against a wooden post." };
    // BASELINE (RC3): "No zoom, no arc, no Dutch roll."
    expect(deriveFraming(ruledOut, EYE_LEVEL_PLAN).cameraHeight).toBe("dutch angle");
  });

  it("closes a descending shot at the height it opened on", () => {
    const plan = "STARTS EWS \u2192 ENDS WS, 40mm, boom down from overhead to 1.6 m eye level, three-quarter front.";
    const opening = deriveFraming({ ...card!, visualDescription: "A prop warehouse.", cameraMovement: "" }, plan);
    // A camera that really is overhead must keep reading as high.
    expect(opening.cameraHeight).toBe("high angle");
    // BASELINE: the plan's closing height is never read.
    expect(deriveEndFraming(opening, plan)).toMatchObject({ shotSize: "Wide shot", cameraHeight: "high angle" });
  });
});

describe("Phase 0 baseline: what a scene check is told about a carried opening (RC4)", () => {
  const openingOf = (record: ReturnType<typeof warehouseRecord>) => {
    const sources = sceneCheckSources(record, record.storyboard!.scenes[1]!.id, [])!;
    return { sources, told: buildSceneCheckInput(sources, "quick").generation.opensOnPreviousFrame };
  };

  it("says the opening was not carried in, when the image was and only the text differs", async () => {
    const { project, bible, scenes } = await write();
    expect(scenes[1]!.prompts.startFramePrompt).not.toBe(scenes[0]!.prompts.endFramePrompt);

    const { sources, told } = openingOf(warehouseRecord(project, scenes, bible));
    // The record knows, and the sources already carry it.
    expect(sources.startInherited).toBe(true);
    // BASELINE (RC4): the reviewer is told otherwise, from comparing the prompts.
    expect(told).toBe(false);
  });

  it("says it was carried in when the opening prompt is the previous closing prompt, and never across a cut", async () => {
    const { project, bible, scenes } = await write();
    const copied = [scenes[0]!, {
      ...scenes[1]!,
      prompts: { ...scenes[1]!.prompts, startFramePrompt: scenes[0]!.prompts.endFramePrompt },
    }];
    expect(openingOf(warehouseRecord(project, copied, bible)).told).toBe(true);

    const cut = { ...warehouseRecord({ ...project, sceneContinuity: "cut" }, scenes, bible), attempts: {} };
    expect(openingOf(cut).told).toBe(false);
  });
});
