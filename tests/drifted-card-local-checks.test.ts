import { describe, expect, it } from "vitest";
import { gateImagePrompt } from "@/lib/agents/prompt-gate";
import { storedPromptWarnings, storedSceneImageContext } from "@/lib/agents/prompt-validation";
import {
  buildSceneCheckInput,
  ruleFindings,
  runQuickCheck,
  sceneCheckInputHash,
  type SceneCheckSources,
} from "@/lib/agents/scene-check";
import { evaluateQc, qcAgent } from "@/lib/agents/qc-agent";
import { sceneCheckStatus } from "@/lib/schemas/scene-check";
import { sceneSchema } from "@/lib/schemas/storyboard";
import type { SceneAttempt } from "@/lib/schemas/generation";
import {
  BMW_CONCEPT,
  REQUIREMENT_IDS,
  bmwContract,
  bmwProject,
  cardText,
  driftedScene,
  recordingProvider,
  requirementsIn,
} from "@/tests/fixtures/concept-drift-bmw";

/**
 * Phase 0 baseline for docs/storyforge assessment.md, findings F02 and F08.
 *
 * A characterization: it pins today's behaviour so the gap is on record. The
 * card below has already lost every requirement of the concept — the couple
 * stand beside an unnamed car on a footpath instead of sitting inside the BMW
 * in the parking area — and its prompts render that card faithfully. Each
 * check grades the prompts against the card, so each one passes. Assertions
 * marked BASELINE are expected to flip once checks read approved requirements.
 */
describe("Phase 0 baseline: a card that has already drifted passes the local checks", () => {
  const project = bmwProject();
  const scene = driftedScene(project);
  const sources: SceneCheckSources = { project, scenes: [scene], scene, cast: [] };

  it("has lost every concept requirement, and contradicts the seated-inside one", () => {
    expect(requirementsIn(BMW_CONCEPT)).toEqual([...REQUIREMENT_IDS]);
    expect(requirementsIn(cardText(scene))).toEqual([]);
    expect(scene.actionDescription).toMatch(/\bstand beside the car\b/);
    for (const text of [scene.prompts.startFramePrompt, scene.prompts.endFramePrompt, scene.prompts.videoPromptSegment]) {
      expect(requirementsIn(text)).toEqual([]);
    }
  });

  it("is schema-valid and raises no prompt-gate, stored-warning or rule finding", () => {
    expect(sceneSchema.safeParse(scene).success).toBe(true);
    const context = storedSceneImageContext(project, scene, []);

    // BASELINE (F08): the gates measure the prompt against the card.
    expect(gateImagePrompt(scene.prompts.startFramePrompt, "start", context)).toEqual([]);
    expect(gateImagePrompt(scene.prompts.endFramePrompt, "end", context)).toEqual([]);
    expect(storedPromptWarnings(scene, context)).toEqual([]);
    expect(ruleFindings(sources)).toEqual([]);
  });

  it("is flagged by the stored-prompt warnings once the approved contract is supplied", () => {
    // Flipped from BASELINE (F08) for the prompts: "a silver car" is the car
    // in view without the make that makes it this car. Advisory only — the
    // stored prompts are not rewritten.
    const context = storedSceneImageContext(project, scene, [], undefined, [scene], bmwContract());
    expect(storedPromptWarnings(scene, context)).toEqual([
      "start: requirement_dropped (R01)",
      "end: requirement_dropped (R01)",
    ]);
    expect(scene.prompts.startFramePrompt).not.toContain("BMW");
  });

  it("is reviewed by Scene Check without the concept and comes back passed", async () => {
    const { provider, calls } = recordingProvider({ scene_check: () => ({ findings: [] }) });
    const input = buildSceneCheckInput(sources, "quick");

    const check = await runQuickCheck({ input, rules: ruleFindings(sources), provider, sceneId: scene.id });

    // A reviewer that follows its instructions — the card is the authority —
    // has nothing to compare the card against.
    const [review] = calls;
    expect(calls).toHaveLength(1);
    expect(review!.agent).toBe("scene_check");
    expect(review!.user).not.toContain(BMW_CONCEPT);
    expect(requirementsIn(`${review!.system} ${review!.user}`)).toEqual([]);
    expect(Object.keys(input)).not.toContain("project");

    // BASELINE (F02): complete coverage, no findings, status passed.
    expect(check.coverage).toBe("complete");
    expect(sceneCheckStatus(check, sceneCheckInputHash(input))).toBe("passed");

    // The deep input adds the beat, neighbours and frames, still not the concept.
    expect(requirementsIn(JSON.stringify(buildSceneCheckInput(sources, "deep")))).toEqual([]);
  });

  it("passes QC on its deterministic path and is shown to the text reviewer without the concept", async () => {
    const attempt: SceneAttempt = {
      id: "attempt-1", sceneId: scene.id, attemptNumber: 1,
      startImagePath: "start.png", endImagePath: "end.png", videoPath: "clip.mp4",
      settingsIds: [], approved: false, createdAt: new Date().toISOString(),
    };

    // BASELINE (F02): the fallback checks only that the outputs exist.
    expect(evaluateQc(scene, attempt).passed).toBe(true);
    expect((await qcAgent(scene, attempt, null)).passed).toBe(true);

    // With a provider the frames are not readable here, so QC reviews text:
    // the scene and its prompts, never the concept they came from.
    const { provider, calls } = recordingProvider({ qc: () => evaluateQc(scene, attempt) });
    const reviewed = await qcAgent(scene, attempt, provider);
    const [qc] = calls;
    expect(qc!.agent).toBe("qc");
    expect(qc!.user).not.toContain(BMW_CONCEPT);
    expect(requirementsIn(qc!.user)).toEqual([]);
    expect(reviewed.passed).toBe(true);
  });
});
