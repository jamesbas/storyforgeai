import { describe, expect, it } from "vitest";
import { runStoryboardOrchestrator } from "@/lib/agents/orchestrator";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import { projectSetting, settingSuffix } from "@/lib/agents/setting-anchor";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import {
  BMW_CONCEPT,
  HANDOFF_IMAGE_ANSWER,
  HANDOFF_VIDEO_ANSWER,
  REQUIREMENT_IDS,
  bmwContract,
  bmwProject,
  bmwWorldBible,
  cardText,
  handoffDraft,
  recordingProvider,
  requirementsIn,
  storyboardAnswer,
} from "@/tests/fixtures/concept-drift-bmw";

/**
 * Phase 0 baseline for docs/enhancement-assessment/storyforge assessment.md,
 * finding F01 (and F04).
 *
 * A characterization, not a specification: every assertion here pins what the
 * pipeline does today, so the loss is on record before anything changes it.
 * When the Phase 2 requirement handoff lands, the assertions marked BASELINE
 * are the ones expected to flip — update them deliberately, never to make a
 * failure go away. The handoff has landed: the first test is now the
 * contract-less case, which must not change, and its flipped counterpart runs
 * with an approved contract.
 *
 * The concept states five requirements (R01 BMW, R02 parking area, R03 seated
 * inside, R04 side window, R05 intact roof). The Storyboard Artist returns a
 * valid card that keeps R02–R04 and summarises R01/R05 away. The question is
 * what crosses from that card into the prompts that are actually rendered.
 */
describe("Phase 0 baseline: original-concept requirements at the render-prompt handoff", () => {
  it("gives every planning agent the concept and the Image and Video Prompt Agents only the card", async () => {
    const project = bmwProject();
    const { provider, calls } = recordingProvider({
      storyboard: () => storyboardAnswer(project),
      image_prompt: () => HANDOFF_IMAGE_ANSWER,
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });
    const executions: ArtifactExecution[] = [];

    const snapshot = await runStoryboardOrchestrator(project, {
      provider,
      onExecution: (execution) => executions.push(execution),
    });

    // Exactly one call per agent, each answered as written: no retry, no
    // fallback, so nothing below is an artefact of the fixture misfiring.
    expect(calls.map((call) => call.agent)).toEqual([
      "intake", "story_architect", "visual_bible", "storyboard", "image_prompt", "video_prompt",
    ]);
    const rendering = calls.filter((call) => call.agent === "image_prompt" || call.agent === "video_prompt");
    expect(calls.filter((call) => call.answered).map((call) => call.agent))
      .toEqual(["storyboard", "image_prompt", "video_prompt"]);

    // Upstream of the card, every request carries the concept verbatim.
    for (const call of calls.filter((c) => !rendering.includes(c))) {
      expect((call.payload?.project as { concept?: string }).concept).toBe(BMW_CONCEPT);
      expect(requirementsIn(call.user)).toEqual([...REQUIREMENT_IDS]);
    }

    // BASELINE (F01): the render-prompt requests carry four project fields and
    // the card. Whatever the card summarised away has no source left to come
    // back from — not in the payload, not in the system prompt.
    const card = snapshot.scenes[0]!;
    expect(requirementsIn(cardText(card))).toEqual(["R02", "R03", "R04"]);
    for (const call of rendering) {
      expect(Object.keys(call.payload?.project ?? {}).sort())
        .toEqual(["aspectRatio", "id", "segmentSeconds", "style"]);
      expect(call.user).not.toContain(BMW_CONCEPT);
      expect(requirementsIn(call.user)).toEqual(["R02", "R03", "R04"]);
      expect(requirementsIn(call.system)).toEqual([]);
    }

    // BASELINE: so the prompts that render lose R01 and R05, faithfully.
    const { startFramePrompt, endFramePrompt, videoPromptSegment } = card.prompts;
    expect(requirementsIn(startFramePrompt)).toEqual(["R02", "R03", "R04"]);
    expect(requirementsIn(endFramePrompt)).toEqual(["R02", "R03", "R04"]);
    expect(requirementsIn(videoPromptSegment)).toEqual(["R02", "R03", "R04"]);

    // BASELINE: and nothing records the loss. No warning, no degraded
    // provenance, no storyboard fallback.
    expect(card.prompts.promptWarnings ?? []).toEqual([]);
    expect(snapshot.fallbacks).toBeUndefined();
    expect(executions
      .filter((execution) => /\.(?:image|video)_prompt$/.test(execution.artifact))
      .map((execution) => [execution.source, execution.fallbackReason ?? null]))
      .toEqual([["llm", null], ["llm", null]]);
  });

  /**
   * Phase 2 handoff (SPEC-013 §8.3): the same run with the contract approved.
   * The first test above stays as it is — it is the contract-less case, and a
   * project without an approved contract must send exactly those bytes.
   */
  it("hands the Image and Video Prompt Agents the approved requirements once a contract is approved", async () => {
    const project = bmwProject();
    const contract = bmwContract();
    const { provider, calls } = recordingProvider({
      storyboard: () => storyboardAnswer(project),
      requirement_binding: () => ({ throughout: [], scenes: [] }),
      image_prompt: () => HANDOFF_IMAGE_ANSWER,
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });
    const executions: ArtifactExecution[] = [];
    let kept: unknown;

    const snapshot = await runStoryboardOrchestrator(project, {
      provider,
      contract,
      onExecution: (execution) => executions.push(execution),
      onRequirementBinding: (binding) => { kept = binding; },
    });

    // The writer ignored R01 the first time, so the requirement gate spends the
    // one retry on it (SPEC-013 §8.4).
    expect(calls.map((call) => call.agent)).toEqual([
      "intake", "story_architect", "visual_bible", "storyboard", "requirement_binding",
      "image_prompt", "image_prompt", "video_prompt",
    ]);
    expect(kept).toMatchObject({ revision: contract.revision, throughout: ["R01", "R03"] });
    const [first, retry] = calls.filter((c) => c.agent === "image_prompt");
    for (const call of calls.filter((c) => c.agent === "image_prompt" || c.agent === "video_prompt")) {
      // Flipped from BASELINE (F01): the car and the roof now reach the writer.
      expect(requirementsIn(call.user)).toEqual(["R01", "R02", "R03", "R04", "R05"]);
      expect(call.system).toContain("They outrank the scene card");
    }
    expect(first!.system).not.toContain("this is your one retry");
    expect(retry!.system).toContain('R01 "The car is a BMW."');

    // Flipped from BASELINE: a writer that ignores R01 twice no longer ships a
    // frame without it. The repair states it, and the run says it had to.
    const prompts = snapshot.scenes[0]!.prompts;
    expect(requirementsIn(prompts.startFramePrompt)).toContain("R01");
    expect(requirementsIn(prompts.endFramePrompt)).toContain("R01");
    expect(prompts.startFramePrompt.match(/The car is a BMW\./g)).toHaveLength(1);
    expect(prompts.promptWarnings ?? []).not.toContainEqual(expect.stringContaining("requirement_dropped"));
    const image = executions.find((execution) => execution.artifact.endsWith(".image_prompt"))!;
    expect(image).toMatchObject({ source: "hybrid", fallbackReason: "invalid_set" });
    expect(image.detail).toContain("repaired=requirement_dropped");
    expect(image.detail).not.toContain("requirements=");
  });

  /**
   * Bible's single setting statement. It can carry the BMW — and the anchor
   * that exists to keep the setting in every frame then decides the frame
   * already states it, because "parking", "city", "park", "inside" and
   * "parked" all match and the three-letter "BMW" is never counted.
   */
  it("lets a World Bible setting carry the BMW into the payload, then leaves it out of the frame", async () => {
    const project = bmwProject();
    const plans = { worldBible: bmwWorldBible(project.id) };
    const setting = projectSetting(plans);
    expect(setting).toBe("Setting: the parking area of a city park, inside and around a parked BMW.");
    const { provider, calls } = recordingProvider({
      image_prompt: () => HANDOFF_IMAGE_ANSWER,
      video_prompt: () => HANDOFF_VIDEO_ANSWER,
    });

    const [scene] = await attachScenePrompts(project, [handoffDraft(project)], provider, { plans });

    const image = calls.find((call) => call.agent === "image_prompt")!;
    expect(image.payload?.setting).toBe(setting);
    expect(requirementsIn(image.user)).toContain("R01");

    // BASELINE (F04): the suffix is suppressed and R01 rests on the model alone.
    expect(settingSuffix(HANDOFF_IMAGE_ANSWER.startFramePrompt, setting)).toBe("");
    expect(settingSuffix(HANDOFF_IMAGE_ANSWER.endFramePrompt, setting)).toBe("");
    expect(requirementsIn(scene!.prompts.startFramePrompt)).not.toContain("R01");
    expect(requirementsIn(scene!.prompts.endFramePrompt)).not.toContain("R01");
    expect(scene!.prompts.promptWarnings ?? []).toEqual([]);
  });
});
