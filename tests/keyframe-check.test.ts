import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ZodType, ZodTypeDef } from "zod";

/**
 * The vision model, and the images it is shown. A keyframe check is answered
 * from `vision.answers` in order; every other agent is declined, so planning
 * falls back to its builders. Each image is the frame's path, so a test can
 * tell exactly which frames were looked at.
 */
const vision = vi.hoisted(() => ({
  answers: [] as unknown[],
  calls: [] as { user: string; images: string[] }[],
  available: true,
}));
vi.mock("@/lib/agents/llm/provider", async (original) => ({
  ...(await original<typeof import("@/lib/agents/llm/provider")>()),
  visionAvailable: async () => vision.available,
  getPlanningProvider: () => ({
    name: "fake-vision",
    generateJson: async <T,>(system: string, user: string, schema: ZodType<T, ZodTypeDef, unknown>, options?: { images?: string[] }) => {
      if (!system.startsWith("You are the Keyframe Check")) return null;
      vision.calls.push({ user, images: [...(options?.images ?? [])] });
      const answer = vision.answers.shift() ?? { findings: [] };
      return schema.parse(answer);
    },
  }),
}));
vi.mock("@/lib/agents/qc-agent", async (original) => ({
  ...(await original<typeof import("@/lib/agents/qc-agent")>()),
  loadQcImages: async (paths: readonly (string | undefined)[]) => paths.filter((p): p is string => Boolean(p)).map((p) => `frame:${p}`),
}));

import { createProject, generateStoryboard, getProjectRecord } from "@/lib/services/project-service";
import { generateProjectMediaPhased, generateSceneMedia } from "@/lib/services/media-service";
import { checkSceneNow, summariseSceneChecks } from "@/lib/services/scene-check-service";
import { createCharacter, setReferenceImage } from "@/lib/services/character-service";
import { failingKeyframes, runKeyframeCheck, type SceneCheckInput } from "@/lib/agents/scene-check";
import { keyframeCheckMode, type ModelFinding, type SceneCheck } from "@/lib/schemas/scene-check";
import { repository } from "@/lib/db/store";
import { setWangpClient } from "@/lib/wangp/factory";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { bmwContract } from "@/tests/fixtures/concept-drift-bmw";

/**
 * SPEC-013 Phase 3: each scene's keyframes are looked at as they render —
 * before the clip and before the end frame is carried on — and, when asked,
 * a failing frame is rendered once more on a new seed.
 */

const seatWrong = (field: "startImage" | "endImage" = "endImage"): ModelFinding => ({
  code: "seat_wrong", category: "concept", severity: "error", certainty: "contradiction", field,
  evidence: [{ source: "requirement:R03", excerpt: "The husband and wife stay seated inside the car." }],
  explanation: "The wife is drawn behind the wheel.",
});

beforeEach(() => {
  setWangpClient(new MockWangpClient());
  vision.answers = [];
  vision.calls = [];
  vision.available = true;
});

async function oneScene(options: { contract?: boolean; keyframeCheck?: "off" | "flag" | "rerender" } = {}): Promise<ProjectRecord> {
  const created = await createProject({
    concept: "A husband and wife sit in their parked BMW in a park's parking area.",
    requestedDurationSeconds: 20,
    sceneContinuity: "cut",
    generationMode: "keyframes_only",
    ...(options.keyframeCheck ? { keyframeCheck: options.keyframeCheck } : {}),
  });
  const record = await generateStoryboard(created.id);
  const updated: ProjectRecord = {
    ...record,
    ...(options.contract === false ? {} : { conceptContract: bmwContract() }),
    project: { ...record.project, ...(options.keyframeCheck ? { keyframeCheck: options.keyframeCheck } : {}) },
  };
  await repository.update(record.project.id, updated);
  return updated;
}

/** The frame paths each vision call was shown, in order. */
const shown = () => vision.calls.map((call) => call.images.map((image) => image.replace(/^frame:/, "")));

describe("whether a batch checks keyframes", () => {
  it("checks by default only where requirements are approved, and an explicit choice wins", () => {
    expect(keyframeCheckMode({}, bmwContract())).toBe("flag");
    expect(keyframeCheckMode({}, undefined)).toBe("off");
    expect(keyframeCheckMode({}, bmwContract({ approval: "draft" }))).toBe("off");
    expect(keyframeCheckMode({ keyframeCheck: "off" }, bmwContract())).toBe("off");
    expect(keyframeCheckMode({ keyframeCheck: "rerender" }, undefined)).toBe("rerender");
  });

  it("does not call the vision model when it is off", async () => {
    const record = await oneScene({ contract: false });
    await generateSceneMedia(record.project.id, record.storyboard!.scenes[0]!.id);
    expect(vision.calls).toHaveLength(0);
    expect((await getProjectRecord(record.project.id)).sceneChecks).toBeUndefined();
  });
});

describe("checking a scene's keyframes as they render", () => {
  it("flags what the frames show wrong, on the scene's own check, before anything else is rendered", async () => {
    vision.answers = [{ findings: [seatWrong()] }];
    const record = await oneScene();
    const sceneId = record.storyboard!.scenes[0]!.id;

    await generateSceneMedia(record.project.id, sceneId);

    const stored = await getProjectRecord(record.project.id);
    const attempt = stored.attempts![sceneId]![0]!;
    expect(shown()).toEqual([[attempt.startImagePath, attempt.endImagePath]]);
    expect(JSON.parse(vision.calls[0]!.user)).toMatchObject({
      attached: ["start", "end"],
      requirements: [{ id: "R01" }, { id: "R03" }, { id: "R05" }],
    });
    const check = stored.sceneChecks?.[sceneId]?.keyframes;
    expect(check).toMatchObject({ depth: "keyframes", coverage: "complete", mode: "text+vision" });
    expect(check!.findings).toEqual([expect.objectContaining({ code: "seat_wrong", category: "concept", origin: "vision" })]);
    expect((await summariseSceneChecks(stored))[sceneId]!.keyframes).toBe("issues");
  });

  it("can be run by hand on any project's current frames, whatever the batch setting", async () => {
    const record = await oneScene({ contract: false });
    const sceneId = record.storyboard!.scenes[0]!.id;
    await generateSceneMedia(record.project.id, sceneId);
    expect(vision.calls).toHaveLength(0);

    vision.answers = [{ findings: [{ ...seatWrong(), code: "person_duplicated", explanation: "She is drawn twice." }] }];
    const check = await checkSceneNow(record.project.id, sceneId, "keyframes");

    const stored = await getProjectRecord(record.project.id);
    const attempt = stored.attempts![sceneId]![0]!;
    expect(shown()).toEqual([[attempt.startImagePath, attempt.endImagePath]]);
    expect(check.findings).toEqual([expect.objectContaining({ code: "person_duplicated", category: "staging" })]);
    expect((await summariseSceneChecks(stored))[sceneId]!.keyframes).toBe("issues");
  });

  it("renders a failing frame once more on a new seed, and keeps it when it comes back clean", async () => {
    vision.answers = [{ findings: [seatWrong()] }, { findings: [] }];
    const record = await oneScene({ keyframeCheck: "rerender" });
    const sceneId = record.storyboard!.scenes[0]!.id;
    const seedBefore = (await getProjectRecord(record.project.id)).project.sceneSeeds?.[sceneId];

    await generateSceneMedia(record.project.id, sceneId);

    const stored = await getProjectRecord(record.project.id);
    const attempt = stored.attempts![sceneId]![0]!;
    const [first, second] = shown();
    // Only the failing end frame was rendered again; the start frame stayed.
    expect(second![0]).toBe(first![0]);
    expect(second![1]).not.toBe(first![1]);
    expect(attempt.endImagePath).toBe(second![1]);
    expect(stored.sceneChecks?.[sceneId]?.keyframes?.findings).toEqual([]);
    expect(stored.project.sceneSeeds?.[sceneId]).not.toBe(seedBefore);
  });

  it("keeps the original frame, its check and its seed when the re-render is no better", async () => {
    vision.answers = [{ findings: [seatWrong()] }, { findings: [seatWrong()] }];
    const record = await oneScene({ keyframeCheck: "rerender" });
    const sceneId = record.storyboard!.scenes[0]!.id;

    await generateSceneMedia(record.project.id, sceneId);

    const stored = await getProjectRecord(record.project.id);
    const [first] = shown();
    expect(vision.calls).toHaveLength(2);
    expect(stored.attempts![sceneId]![0]!.endImagePath).toBe(first![1]);
    expect(stored.sceneChecks?.[sceneId]?.keyframes?.findings).toHaveLength(1);
    expect((await summariseSceneChecks(stored))[sceneId]!.keyframes).toBe("issues");
  });

  it("goes on rendering, marked unchecked, without a vision model", async () => {
    vision.available = false;
    const record = await oneScene();
    const sceneId = record.storyboard!.scenes[0]!.id;

    await generateSceneMedia(record.project.id, sceneId);

    const stored = await getProjectRecord(record.project.id);
    expect(stored.attempts![sceneId]).toHaveLength(1);
    expect(stored.sceneChecks?.[sceneId]?.keyframes).toMatchObject({
      coverage: "failed", detail: expect.stringContaining("No vision model"),
    });
  });
});

describe("in a phased batch", () => {
  function referenceUpload(): File {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    return { type: "image/png", size: bytes.byteLength, arrayBuffer: async () => bytes.buffer } as unknown as File;
  }

  it("checks each scene before the next inherits its end frame, and stays current after the face swap", async () => {
    const character = await setReferenceImage((await createCharacter({
      name: "Mara", description: "A woman in her forties with dark hair.", faceSwap: true,
    })).id, referenceUpload());
    const created = await createProject({
      concept: "Mara waits in her parked BMW in a park's parking area.",
      requestedDurationSeconds: 40,
      useCharacterLibrary: true,
      characterIds: [character.id],
      sceneContinuity: "reuse_end_frame",
    });
    const record = await generateStoryboard(created.id);
    await repository.update(record.project.id, { ...record, conceptContract: bmwContract() });
    const [first, second] = record.storyboard!.scenes;

    await generateProjectMediaPhased(record.project.id, record.storyboard!.scenes.map((scene) => scene.id));

    const stored = await getProjectRecord(record.project.id);
    expect(vision.calls).toHaveLength(2);
    const [firstShown, secondShown] = shown();
    // The second scene opens on the first scene's end frame, as checked.
    expect(secondShown![0]).toBe(firstShown![1]);
    expect(JSON.parse(vision.calls[1]!.user).attached).toEqual(["start", "end"]);
    const summary = await summariseSceneChecks(stored);
    for (const scene of [first!, second!]) {
      expect(stored.sceneChecks?.[scene.id]?.keyframes?.coverage).toBe("complete");
      expect(summary[scene.id]!.keyframes).toBe("passed");
    }
  });
});

describe("the keyframe check itself", () => {
  const input = {
    version: "scene-check-v1", depth: "keyframes",
    scene: {
      sceneNumber: 2, title: "", sceneObjective: "", storyBeat: "", visualDescription: "",
      actionDescription: "He hands her the keys.", cameraMovement: "", continuityNotes: [],
      frameVisibility: { start: ["Ana", "Ben"], end: ["Ana", "Ben"] }, dialogue: [], targetDurationSeconds: 5,
    },
    prompts: { startFramePrompt: "Ana and Ben stand by the car.", endFramePrompt: "Ben hands Ana the keys." },
    people: [], wardrobe: { start: {}, end: {} },
    generation: { rendersVideo: false, opensOnPreviousFrame: true },
    frames: { start: "a.png", end: "b.png" },
  } as SceneCheckInput;

  it("never reports a carried-in start frame again", async () => {
    vision.answers = [{ findings: [seatWrong("startImage"), { ...seatWrong("endImage"), code: "act_not_shown", severity: "warning", explanation: "No keys." }] }];
    const { getPlanningProvider } = await import("@/lib/agents/llm/provider");
    const check = await runKeyframeCheck({
      input, provider: getPlanningProvider(), images: ["frame:a.png", "frame:b.png"], attached: ["start", "end"],
      visionConfigured: true, startInherited: true, sceneId: "s2",
    });
    expect(check.findings.map((f) => [f.field, f.code, f.category])).toEqual([["endImage", "act_not_shown", "action"]]);
    expect(failingKeyframes(check)).toEqual(["end"]);
    expect(failingKeyframes({ ...check, findings: check.findings.map((f) => ({ ...f, severity: "info" as const })) } as SceneCheck)).toEqual([]);
  });
});
