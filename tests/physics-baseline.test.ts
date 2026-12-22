import { describe, expect, it } from "vitest";
import { deriveEndFraming, deriveFraming } from "@/lib/agents/media-prompt-builder";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import { framePromptBody } from "@/lib/agents/scene-cast";
import type { PlanningProvider } from "@/lib/agents/llm/provider";
import {
  buildSceneCheckInput,
  CARRIED_OPENING_DIRECTIVE,
  QUICK_SYSTEM,
  ruleFindings,
  runDeepCheck,
  runQuickCheck,
  sceneCheckSources,
} from "@/lib/agents/scene-check";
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
 * The case study of docs/build-specs/StoryForge-Physics-Plausibility-Build-Spec.md.
 *
 * Phase 0 pinned what the pipeline got wrong here, in assertions marked
 * BASELINE. Phase 1 fixed it and flipped them, and each says so. The unmarked
 * ones are the controls: they held before the change and must hold after it.
 */

type ImageAnswer = ReturnType<typeof warehouseImageAnswers>[number];

async function write(
  camera: string = NAMED_CAMERA,
  edit: (answer: ImageAnswer) => ImageAnswer = (a) => a,
  budgets = WAREHOUSE_BUDGETS,
) {
  const project = warehouseProject();
  const bible = warehouseBible(project);
  const answers = warehouseImageAnswers(camera).map(edit);
  const { provider, calls } = recordingProvider({
    image_prompt: (payload) => answers[(payload?.scene as Scene).sceneNumber - 1],
    video_prompt: () => WAREHOUSE_VIDEO_ANSWER,
  });
  const executions: ArtifactExecution[] = [];
  const scenes = await attachScenePrompts(project, warehouseDrafts(project), provider, {
    visualBible: bible,
    plans: { cinematographyPlan: warehousePlan(project.id) },
    budgets,
    onExecution: (execution) => executions.push(execution),
  });
  return { project, bible, scenes, calls, executions };
}

describe("the trim and the people it describes (RC1, RC2)", () => {
  it("keeps the only sentence saying someone is restrained, when the camera line names them", async () => {
    const { scenes, executions } = await write(NAMED_CAMERA);
    const { endFramePrompt, promptWarnings } = scenes[0]!.prompts;
    const body = framePromptBody(endFramePrompt);

    expect(body).toContain(NAMED_CAMERA);
    expect(body).toContain(OMAR_SENTENCE);
    // Flipped in Phase 1 (RC1): the camera line was "the first sentence naming"
    // Nadia, so the trim kept that for her and cut her pose and her restraint.
    expect(body).toContain(NADIA_SENTENCE);
    // Flipped in Phase 1: the key's sentence was kept and "that waistcoat pocket"
    // pointed at nobody. At this length she and the key do not both fit, with or
    // without names in the camera line, and she outranks it.
    expect(body).not.toContain(KEY_SENTENCE);
    // Flipped in Phase 1: described by nothing in the prose, she got the full
    // sheet, which says what she looks like and not that she is held.
    expect(endFramePrompt).not.toContain("Character continuity");

    expect(promptWarnings ?? []).toEqual([]);
    const image = executions.find((e) => e.artifact === `${scenes[0]!.id}.image_prompt`)!;
    expect(image.detail).toContain("trimmed=over_budget");
  });

  it("says a prompt is over its limit rather than cut anyone's description", async () => {
    const { scenes, executions } = await write(NAMED_CAMERA, undefined, { ...WAREHOUSE_BUDGETS, imageWords: 90 });
    const body = framePromptBody(scenes[0]!.prompts.endFramePrompt);
    expect(body).toContain(OMAR_SENTENCE);
    expect(body).toContain(NADIA_SENTENCE);
    expect(executions.find((e) => e.artifact === `${scenes[0]!.id}.image_prompt`)!.detail)
      .toMatch(/unresolved=[^;]*over_budget/);
  });

  it("gives up clothing the prose repeats first, then light, then the set", async () => {
    const outfit = "a navy blue canvas work jacket buttoned to the collar, tan trousers";
    const roomy = await write(PLAIN_CAMERA, undefined, { ...WAREHOUSE_BUDGETS, imageWords: 250 });
    expect(roomy.scenes[0]!.prompts.endFramePrompt).toContain(`Omar is dressed in ${outfit}`);

    const tight = await write(PLAIN_CAMERA, undefined, { ...WAREHOUSE_BUDGETS, imageWords: 175 });
    const { endFramePrompt } = tight.scenes[0]!.prompts;
    expect(endFramePrompt).not.toContain("Omar is dressed in");
    // Her sentence leaves out her trousers and shoes, so her line still says something.
    expect(endFramePrompt).toContain("Nadia is dressed in a dark green wool waistcoat");
    expect(endFramePrompt).toContain("strip of worn white tape");
    expect(endFramePrompt).not.toContain("Warm light from the left");
  });

  it("asks again, by name, when the answer uses someone only to place the camera", async () => {
    const { project, bible, scenes, calls, executions } = await write(NAMED_CAMERA, (answer) => ({
      ...answer, endFramePrompt: answer.endFramePrompt.replace(NADIA_SENTENCE, ""),
    }));

    // Flipped in Phase 1 (RC2): "Nadia's left" counted as naming her, so nothing reported it.
    expect(scenes[0]!.prompts.promptWarnings).toContain("end: person_undescribed");
    const checked = sceneCheckSources(warehouseRecord(project, scenes, bible), scenes[0]!.id, [])!;
    expect(ruleFindings(checked).find((finding) => finding.code === "person_undescribed"))
      .toMatchObject({ field: "endFramePrompt", severity: "error", category: "staging" });
    const [, retry] = calls.filter((call) => call.agent === "image_prompt" &&
      (call.payload?.scene as Scene).sceneNumber === 1);
    expect(retry!.system).toContain("names or counts Nadia without saying anything of them");
    expect(executions.find((e) => e.artifact === `${scenes[0]!.id}.image_prompt`)!.detail)
      .toMatch(/unresolved=[^;]*person_undescribed/);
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

describe("camera height read from the card (RC3)", () => {
  const [card] = warehouseDrafts(warehouseProject());

  it("does not take raised arms for a raised camera", async () => {
    // Flipped in Phase 1 (RC3): "both arms stretched overhead" was read as the camera's height.
    expect(deriveFraming(card!, EYE_LEVEL_PLAN).cameraHeight).toBe("eye level");
    // The plan was not the cause: without those words, or a ruled-out move, it was read correctly.
    const lowered = {
      ...card!, cameraMovement: "Slow push-in at eye level.",
      visualDescription: card!.visualDescription.replace("overhead", "above her"),
    };
    expect(deriveFraming(lowered, EYE_LEVEL_PLAN).cameraHeight).toBe("eye level");

    // Flipped in Phase 1: and the image writer was told to open the frame that way.
    const { calls } = await write();
    const image = calls.find((call) => call.agent === "image_prompt")!;
    expect((image.payload?.frameFraming as { end: string }).end).toBe("Medium wide shot, eye level, 40mm.");
  });

  it("does not take a move the card rules out for the move itself", () => {
    const ruledOut = { ...card!, visualDescription: "Nadia stands against a wooden post." };
    // Flipped in Phase 1 (RC3): "No zoom, no arc, no Dutch roll."
    expect(deriveFraming(ruledOut, EYE_LEVEL_PLAN).cameraHeight).toBe("eye level");
    // The plan is read first, so the card alone has to be right as well.
    expect(deriveFraming(ruledOut, undefined).cameraHeight).toBe("eye level");
  });

  it("closes a descending shot at the height it comes down to", () => {
    const plan = "STARTS EWS \u2192 ENDS WS, 40mm, boom down from overhead to 1.6 m eye level, three-quarter front.";
    const opening = deriveFraming({ ...card!, visualDescription: "A prop warehouse.", cameraMovement: "" }, plan);
    // A camera that really is overhead must keep reading as high.
    expect(opening.cameraHeight).toBe("high angle");
    // Flipped in Phase 1: the plan's closing height was never read.
    expect(deriveEndFraming(opening, plan)).toMatchObject({ shotSize: "Wide shot", cameraHeight: "eye level" });
  });
});

describe("what a scene check is told about a carried opening (RC4)", () => {
  const openingOf = (record: ReturnType<typeof warehouseRecord>) => {
    const sources = sceneCheckSources(record, record.storyboard!.scenes[1]!.id, [])!;
    const input = buildSceneCheckInput(sources, "quick");
    return { sources, input, told: input.generation.opensOnPreviousFrame };
  };

  it("says the opening was carried in when the image was and only the text differs", async () => {
    const { project, bible, scenes } = await write();
    expect(scenes[1]!.prompts.startFramePrompt).not.toBe(scenes[0]!.prompts.endFramePrompt);

    const { sources, told, input } = openingOf(warehouseRecord(project, scenes, bible));
    // The record knows, and the sources already carry it.
    expect(sources.startInherited).toBe(true);
    // Flipped in Phase 1 (RC4): the reviewer was told otherwise, from comparing the prompts.
    expect(told).toBe(true);
    expect(input.generation.carriedStartPrompt).toBe(scenes[0]!.prompts.endFramePrompt);
  });

  it("shows the reviewer the prompt the opening image was drawn from, and only then", async () => {
    const { project, bible, scenes } = await write();
    const record = warehouseRecord(project, scenes, bible);
    const { sources } = openingOf(record);
    const seen: { system: string; payload: Record<string, unknown> }[] = [];
    const provider: PlanningProvider = {
      name: "reviewer",
      generateJson: async (system, user, schema) => {
        seen.push({ system, payload: JSON.parse(user) });
        return schema.parse({ findings: [] });
      },
    };
    const shared = { rules: [], provider, sceneId: "s" };
    await runDeepCheck({
      ...shared, input: buildSceneCheckInput(sources, "deep"), images: ["data:,a", "data:,b"], visionConfigured: true,
    });
    const [review, look] = seen;
    expect(review!.system).toContain(CARRIED_OPENING_DIRECTIVE);
    // The look at the picture is compared with what drew it, not with this scene's own opening.
    expect(look!.payload.startFramePrompt).toBe(scenes[0]!.prompts.endFramePrompt);

    // Scene 1 opens on its own image, so its review reads exactly as it did.
    const first = buildSceneCheckInput(sceneCheckSources(record, scenes[0]!.id, [])!, "quick");
    await runQuickCheck({ ...shared, input: first });
    expect(first.generation).toEqual({ rendersVideo: true, opensOnPreviousFrame: false });
    expect(seen.at(-1)!.system).toBe(QUICK_SYSTEM);
    // A keyframe check never judges a carried opening, so an edit to the scene before cannot date it.
    expect(buildSceneCheckInput(sources, "keyframes").generation).not.toHaveProperty("carriedStartPrompt");
  });

  it("does not hold a scene over an opening prompt nothing renders", async () => {
    const { project, bible, scenes } = await write();
    const unread = [scenes[0]!, {
      ...scenes[1]!, prompts: { ...scenes[1]!.prompts, startFramePrompt: "Medium shot, eye level, from Nadia's left." },
    }];
    const undescribed = (record: ReturnType<typeof warehouseRecord>) =>
      ruleFindings(openingOf(record).sources).filter((finding) => finding.code === "person_undescribed");
    const carried = warehouseRecord(project, unread, bible);
    expect(undescribed(carried)).toEqual([]);
    expect(undescribed({ ...carried, project: { ...project, sceneContinuity: "cut" }, attempts: {} }))
      .toMatchObject([{ field: "startFramePrompt" }]);
  });

  it("goes by the seam until something is rendered, and by the render after that", async () => {
    const { project, bible, scenes } = await write();
    const record = warehouseRecord(project, scenes, bible);
    expect(openingOf({ ...record, attempts: {} }).told).toBe(true);

    const id = scenes[1]!.id;
    const ownStart = record.attempts![id]!.map((attempt) => ({ ...attempt, startImageInherited: undefined }));
    expect(openingOf({ ...record, attempts: { ...record.attempts, [id]: ownStart } }).told).toBe(false);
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
