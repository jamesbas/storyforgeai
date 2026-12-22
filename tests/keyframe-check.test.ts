import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ZodType, ZodTypeDef } from "zod";

/**
 * The vision model, and the images it is shown. A keyframe check is answered
 * from `vision.answers` in order; every other agent is declined, so planning
 * falls back to its builders. Each image is the frame's path, so a test can
 * tell exactly which frames were looked at.
 */
const vision = vi.hoisted(() => ({
  answers: [] as unknown[],
  calls: [] as { system: string; user: string; images: string[] }[],
  order: [] as ("render" | "check")[],
  available: true,
  onCheck: undefined as (() => void) | undefined,
}));
/**
 * The character library is one file under the data dir, shared by every test
 * file that runs alongside this one; a face-swapped cast member written there
 * concurrently can be lost. Set before any module reads the config.
 */
const dataDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "storyforge-keyframe-check-"));
  process.env.STORYFORGE_DATA_DIR = dir;
  return dir;
});
vi.mock("@/lib/agents/llm/provider", async (original) => ({
  ...(await original<typeof import("@/lib/agents/llm/provider")>()),
  visionAvailable: async () => vision.available,
  getPlanningProvider: () => ({
    name: "fake-vision",
    generateJson: async <T,>(system: string, user: string, schema: ZodType<T, ZodTypeDef, unknown>, options?: { images?: string[] }) => {
      if (!system.startsWith("You are the Keyframe Check")) return null;
      vision.calls.push({ system, user, images: [...(options?.images ?? [])] });
      vision.order.push("check");
      vision.onCheck?.();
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
import { cancelQueue, enqueueKeyframeRerun, enqueueProjectScenes, resetSceneQueue, waitForQueue } from "@/lib/services/scene-queue";
import {
  checkKeyframesAfterRun,
  checkSceneNow,
  getSceneCheckProgress,
  summariseSceneChecks,
} from "@/lib/services/scene-check-service";
import { createCharacter, setReferenceImage } from "@/lib/services/character-service";
import {
  buildSceneCheckInput, failingKeyframes, KEYFRAME_CHECK_SYSTEM, KEYFRAME_STATE_DIRECTIVE, runKeyframeCheck, sceneCheckSources,
  type SceneCheckInput,
} from "@/lib/agents/scene-check";
import { keyframeCheckMode, type ModelFinding, type SceneCheck } from "@/lib/schemas/scene-check";
import { repository } from "@/lib/db/store";
import { setWangpClient } from "@/lib/wangp/factory";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { bmwContract } from "@/tests/fixtures/concept-drift-bmw";
import {
  warehouseBible, warehouseDrafts, warehouseImageAnswers, warehouseProject, warehouseRecord,
} from "@/tests/fixtures/physics-warehouse";
import { cuffed, frame, person, stateOf, warehouseStates } from "@/tests/fixtures/scene-state";
import type { Scene } from "@/lib/schemas/storyboard";

/**
 * SPEC-013 Phase 3: keyframes are looked at once they have rendered — a
 * phased batch checks all of them after its last keyframe and before the face
 * swap and the clips, so WanGP and the vision model swap the GPU once rather
 * than per scene — and, when asked, failing frames are rendered once more.
 */

const seatWrong = (field: "startImage" | "endImage" = "endImage"): ModelFinding => ({
  code: "seat_wrong", category: "concept", severity: "error", certainty: "contradiction", field,
  evidence: [{ source: "requirement:R03", excerpt: "The husband and wife stay seated inside the car." }],
  explanation: "The wife is drawn behind the wheel.",
});

afterAll(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  setWangpClient(new MockWangpClient());
  vision.answers = [];
  vision.calls = [];
  vision.order = [];
  vision.available = true;
  vision.onCheck = undefined;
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

/** Every WanGP job and every vision call, in the order they happened. */
class SequencedWangp extends MockWangpClient {
  async generate(settings: Record<string, unknown>) {
    vision.order.push("render");
    return super.generate(settings);
  }
}

async function settled(projectId: string): Promise<void> {
  for (let i = 0; i < 200 && getSceneCheckProgress(projectId).active; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function referenceUpload(): File {
  const bytes = new Uint8Array([1, 2, 3, 4]);
  return { type: "image/png", size: bytes.byteLength, arrayBuffer: async () => bytes.buffer } as unknown as File;
}

/** Two scenes, a face-swapped cast member and carried continuity: the batch that runs phased. */
async function phasedProject(keyframeCheck?: "flag" | "rerender"): Promise<ProjectRecord> {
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
  const updated: ProjectRecord = {
    ...record,
    conceptContract: bmwContract(),
    project: {
      ...record.project,
      ...(keyframeCheck ? { keyframeCheck } : {}),
      // Pinned up front, so a test can tell whether a re-render moved one.
      sceneSeeds: Object.fromEntries(record.storyboard!.scenes.map((scene, index) => [scene.id, 1000 + index])),
    },
  };
  await repository.update(record.project.id, updated);
  return updated;
}

describe("whether a batch checks keyframes", () => {
  it("checks by default only where requirements are approved, and an explicit choice wins", () => {
    expect(keyframeCheckMode({}, bmwContract())).toBe("flag");
    expect(keyframeCheckMode({}, undefined)).toBe("off");
    expect(keyframeCheckMode({}, bmwContract({ approval: "draft" }))).toBe("off");
    expect(keyframeCheckMode({ keyframeCheck: "off" }, bmwContract())).toBe("off");
    expect(keyframeCheckMode({ keyframeCheck: "rerender" }, undefined)).toBe("rerender");
  });

  it("is not switched on by a recorded state: it looks for a lost restraint only once chosen", async () => {
    const record = await oneScene({ contract: false });
    const scene = { ...record.storyboard!.scenes[0]!, frameVisibility: { start: ["Mara"], end: ["Mara"] } };
    const held = frame([person("Mara", { restraint: cuffed })]);
    const tracked: ProjectRecord = {
      ...record,
      storyboard: { ...record.storyboard!, scenes: [scene] },
      sceneStates: { [scene.id]: stateOf(scene, { start: held, end: held }) },
    };
    expect(tracked.project.physicalChecks).toBe("on");
    await repository.update(record.project.id, tracked);
    await generateSceneMedia(record.project.id, scene.id);
    await checkKeyframesAfterRun(record.project.id, [scene.id]);
    await settled(record.project.id);
    expect(vision.calls).toHaveLength(0);

    const latest = await getProjectRecord(record.project.id);
    await repository.update(record.project.id, { ...latest, project: { ...latest.project, keyframeCheck: "flag" } });
    await checkKeyframesAfterRun(record.project.id, [scene.id]);
    await settled(record.project.id);
    expect(vision.calls).toHaveLength(1);
    expect(vision.calls[0]!.user).toContain("Mara is held by handcuffs fixed to the iron ring.");
  });
  it("does not call the vision model when it is off", async () => {
    const record = await oneScene({ contract: false });
    const sceneId = record.storyboard!.scenes[0]!.id;
    await generateSceneMedia(record.project.id, sceneId);
    await checkKeyframesAfterRun(record.project.id, [sceneId]);
    await settled(record.project.id);
    expect(vision.calls).toHaveLength(0);
    expect((await getProjectRecord(record.project.id)).sceneChecks).toBeUndefined();
  });
});

describe("a phased batch", () => {
  it("renders every keyframe first, then checks them all, then swaps faces and renders clips", async () => {
    setWangpClient(new SequencedWangp());
    vision.answers = [{ findings: [seatWrong()] }, { findings: [] }];
    const record = await phasedProject();
    const [first, second] = record.storyboard!.scenes;

    await generateProjectMediaPhased(record.project.id, record.storyboard!.scenes.map((scene) => scene.id));

    // Scene 1's start and end, scene 2's end (its start is carried), then both
    // checks back to back — one load of the vision model — and only then the rest.
    expect(vision.order.slice(0, 5)).toEqual(["render", "render", "render", "check", "check"]);
    expect(vision.order.slice(5)).not.toContain("check");
    expect(vision.order.slice(5)).toContain("render");
    const [firstShown, secondShown] = shown();
    expect(secondShown![0]).toBe(firstShown![1]);

    const stored = await getProjectRecord(record.project.id);
    const summary = await summariseSceneChecks(stored);
    // Flagged, not re-rendered: the frames checked are the frames kept.
    expect(stored.attempts![first!.id]![0]!.endImageSourcePath ?? stored.attempts![first!.id]![0]!.endImagePath).toBe(firstShown![1]);
    expect(summary[first!.id]!.keyframes).toBe("issues");
    // Still current after the face swap rewrote the attempts.
    expect(summary[second!.id]!.keyframes).toBe("passed");
  });

  it("re-renders the failing frames together, re-checks them together, and carries a kept end frame on", async () => {
    setWangpClient(new SequencedWangp());
    vision.answers = [{ findings: [seatWrong()] }, { findings: [] }, { findings: [] }];
    const record = await phasedProject("rerender");
    const [first, second] = record.storyboard!.scenes;
    const seedBefore = (await getProjectRecord(record.project.id)).project.sceneSeeds?.[first!.id];

    await generateProjectMediaPhased(record.project.id, record.storyboard!.scenes.map((scene) => scene.id));

    const checks = vision.order.map((step, index) => step === "check" ? index : -1).filter((index) => index >= 0);
    // Two first checks, then the re-render(s), then the second check(s), with no
    // vision call between any two renders of a group.
    expect(vision.order.slice(0, 5)).toEqual(["render", "render", "render", "check", "check"]);
    expect(vision.order[5]).toBe("render");
    expect(checks.length).toBeGreaterThanOrEqual(3);
    const regroup = vision.order.slice(5, checks[2]);
    expect(regroup.every((step) => step === "render")).toBe(true);

    const stored = await getProjectRecord(record.project.id);
    const rerenderedEnd = shown()[2]![1]!;
    const attemptOne = stored.attempts![first!.id]![0]!;
    const attemptTwo = stored.attempts![second!.id]![0]!;
    expect(attemptOne.endImageSourcePath ?? attemptOne.endImagePath).toBe(rerenderedEnd);
    // The next scene opens on the frame that was kept, not the one replaced.
    expect(attemptTwo.startImageSourcePath ?? attemptTwo.startImagePath).toBe(rerenderedEnd);
    expect(stored.project.sceneSeeds?.[first!.id]).not.toBe(seedBefore);
    const summary = await summariseSceneChecks(stored);
    expect(summary[first!.id]!.keyframes).toBe("passed");
    expect(summary[second!.id]!.keyframes).toBe("passed");
  });

  it("keeps the original frames, check and seed when the re-render is no better", async () => {
    vision.answers = [{ findings: [seatWrong()] }, { findings: [] }, { findings: [seatWrong()] }];
    const record = await phasedProject("rerender");
    const [first, second] = record.storyboard!.scenes;
    const seedBefore = (await getProjectRecord(record.project.id)).project.sceneSeeds?.[first!.id];

    await generateProjectMediaPhased(record.project.id, record.storyboard!.scenes.map((scene) => scene.id));

    const stored = await getProjectRecord(record.project.id);
    const [firstShown] = shown();
    const attemptOne = stored.attempts![first!.id]![0]!;
    const attemptTwo = stored.attempts![second!.id]![0]!;
    expect(attemptOne.endImageSourcePath ?? attemptOne.endImagePath).toBe(firstShown![1]);
    expect(attemptTwo.startImageSourcePath ?? attemptTwo.startImagePath).toBe(firstShown![1]);
    expect(stored.project.sceneSeeds?.[first!.id]).toBe(seedBefore);
    expect(stored.sceneChecks?.[first!.id]?.keyframes?.findings).toHaveLength(1);
  });
});

describe("keyframes rendered scene by scene", () => {
  it("are checked once the run is over, and only flagged", async () => {
    vision.answers = [{ findings: [seatWrong()] }];
    const record = await oneScene({ keyframeCheck: "rerender" });
    const sceneId = record.storyboard!.scenes[0]!.id;

    await generateSceneMedia(record.project.id, sceneId);
    expect(vision.calls).toHaveLength(0);
    await checkKeyframesAfterRun(record.project.id, [sceneId]);
    await settled(record.project.id);

    const stored = await getProjectRecord(record.project.id);
    const attempt = stored.attempts![sceneId]![0]!;
    expect(shown()).toEqual([[attempt.startImagePath, attempt.endImagePath]]);
    expect(stored.attempts![sceneId]).toHaveLength(1);
    expect(stored.sceneChecks?.[sceneId]?.keyframes?.findings).toEqual([
      expect.objectContaining({ code: "seat_wrong", category: "concept", origin: "vision" }),
    ]);
    expect((await summariseSceneChecks(stored))[sceneId]!.keyframes).toBe("issues");
  });

  it("is marked unchecked, not passed, without a vision model", async () => {
    vision.available = false;
    const record = await oneScene();
    const sceneId = record.storyboard!.scenes[0]!.id;
    await generateSceneMedia(record.project.id, sceneId);
    await checkKeyframesAfterRun(record.project.id, [sceneId]);
    await settled(record.project.id);

    expect((await getProjectRecord(record.project.id)).sceneChecks?.[sceneId]?.keyframes).toMatchObject({
      coverage: "failed", detail: expect.stringContaining("No vision model"),
    });
  });

  it("can be run by hand on any project's current frames, whatever the batch setting", async () => {
    const record = await oneScene({ contract: false });
    const sceneId = record.storyboard!.scenes[0]!.id;
    await generateSceneMedia(record.project.id, sceneId);

    vision.answers = [{ findings: [{ ...seatWrong(), code: "person_duplicated", explanation: "She is drawn twice." }] }];
    const check = await checkSceneNow(record.project.id, sceneId, "keyframes");

    const stored = await getProjectRecord(record.project.id);
    const attempt = stored.attempts![sceneId]![0]!;
    expect(shown()).toEqual([[attempt.startImagePath, attempt.endImagePath]]);
    expect(check.findings).toEqual([expect.objectContaining({ code: "person_duplicated", category: "staging" })]);
    expect((await summariseSceneChecks(stored))[sceneId]!.keyframes).toBe("issues");
  });
});

describe("a keyframe rerun of selected scenes", () => {
  async function twoScenes(keyframeCheck: "flag" | "rerender"): Promise<ProjectRecord> {
    const created = await createProject({
      concept: "A husband and wife sit in their parked BMW in a park's parking area.",
      requestedDurationSeconds: 40,
      sceneContinuity: "reuse_end_frame",
      generationMode: "keyframes_only",
    });
    const record = await generateStoryboard(created.id);
    const updated: ProjectRecord = {
      ...record,
      conceptContract: bmwContract(),
      project: {
        ...record.project,
        keyframeCheck,
        sceneSeeds: Object.fromEntries(record.storyboard!.scenes.map((scene, index) => [scene.id, 2000 + index])),
      },
    };
    await repository.update(record.project.id, updated);
    return updated;
  }
  const endOf = (record: ProjectRecord, sceneId: string) => {
    const attempts = record.attempts?.[sceneId] ?? [];
    return (attempts.find((a) => a.approved) ?? attempts[attempts.length - 1])?.endImagePath;
  };
  const startOf = (record: ProjectRecord, sceneId: string) => {
    const attempts = record.attempts?.[sceneId] ?? [];
    return (attempts.find((a) => a.approved) ?? attempts[attempts.length - 1])?.startImagePath;
  };

  beforeEach(() => resetSceneQueue());

  it("renders the failing scene again together after the run, keeps the better frame, and the next scene follows it", async () => {
    setWangpClient(new SequencedWangp());
    // First checks: scene 1 wrong, scene 2 fine. Second checks: both fine.
    vision.answers = [{ findings: [seatWrong()] }, { findings: [] }, { findings: [] }, { findings: [] }];
    const record = await twoScenes("rerender");
    const [first, second] = record.storyboard!.scenes;

    await enqueueKeyframeRerun(record.project.id, [first!.id, second!.id]);
    await waitForQueue();

    // The run's renders, both checks, the re-renders (scene 1 on a new seed and
    // scene 2 to follow it), then both second checks — never interleaved.
    const firstCheck = vision.order.indexOf("check");
    expect(vision.order.slice(firstCheck, firstCheck + 2)).toEqual(["check", "check"]);
    const regroup = vision.order.slice(firstCheck + 2);
    const nextCheck = regroup.indexOf("check");
    expect(nextCheck).toBeGreaterThan(0);
    expect(regroup.slice(0, nextCheck).every((step) => step === "render")).toBe(true);
    expect(regroup.slice(nextCheck)).toEqual(["check", "check"]);

    const stored = await getProjectRecord(record.project.id);
    expect(stored.attempts![first!.id]).toHaveLength(2);
    expect(stored.project.sceneSeeds?.[first!.id]).not.toBe(2000);
    expect(stored.project.sceneSeeds?.[second!.id]).toBe(2001);
    expect(startOf(stored, second!.id)).toBe(endOf(stored, first!.id));
    const summary = await summariseSceneChecks(stored);
    expect(summary[first!.id]!.keyframes).toBe("passed");
    expect(summary[second!.id]!.keyframes).toBe("passed");
  });

  it("puts everything back when the new frame is no better, the scene that follows included", async () => {
    vision.answers = [{ findings: [seatWrong()] }, { findings: [] }, { findings: [seatWrong()] }, { findings: [] }];
    const record = await twoScenes("rerender");
    const [first, second] = record.storyboard!.scenes;

    await enqueueKeyframeRerun(record.project.id, [first!.id, second!.id]);
    await waitForQueue();

    const stored = await getProjectRecord(record.project.id);
    expect(stored.attempts![first!.id]).toHaveLength(1);
    expect(stored.attempts![second!.id]).toHaveLength(1);
    expect(stored.project.sceneSeeds?.[first!.id]).toBe(2000);
    expect(startOf(stored, second!.id)).toBe(endOf(stored, first!.id));
    expect(stored.sceneChecks?.[first!.id]?.keyframes?.findings).toHaveLength(1);
    expect((await summariseSceneChecks(stored))[first!.id]!.keyframes).toBe("issues");
  });

  it("checks nothing once the run is cancelled, not even the scenes it already rendered", async () => {
    const record = await twoScenes("flag");
    const [first, second] = record.storyboard!.scenes;
    class CancellingWangp extends MockWangpClient {
      async generate(settings: Record<string, unknown>) {
        cancelQueue(record.project.id);
        return super.generate(settings);
      }
    }
    setWangpClient(new CancellingWangp());

    await enqueueKeyframeRerun(record.project.id, [first!.id, second!.id]);
    await waitForQueue();
    await settled(record.project.id);

    const stored = await getProjectRecord(record.project.id);
    expect(stored.attempts![first!.id]).toHaveLength(1);
    expect(stored.attempts?.[second!.id] ?? []).toHaveLength(0);
    expect(vision.calls).toHaveLength(0);
    expect(getSceneCheckProgress(record.project.id).entries).toEqual([]);
  });

  it("stops re-rendering when cancelled while the run's frames are checked", async () => {
    vision.answers = [{ findings: [seatWrong()] }, { findings: [] }];
    const record = await twoScenes("rerender");
    const [first, second] = record.storyboard!.scenes;
    vision.onCheck = () => cancelQueue(record.project.id);

    await enqueueKeyframeRerun(record.project.id, [first!.id, second!.id]);
    await waitForQueue();

    const stored = await getProjectRecord(record.project.id);
    expect(vision.calls).toHaveLength(1);
    expect(stored.attempts![first!.id]).toHaveLength(1);
    expect(stored.project.sceneSeeds?.[first!.id]).toBe(2000);
  });

  it("only flags when the run made a clip", async () => {
    vision.answers = [{ findings: [seatWrong()] }];
    const record = await oneScene({ keyframeCheck: "rerender" });
    const sceneId = record.storyboard!.scenes[0]!.id;
    await repository.update(record.project.id, {
      ...(await getProjectRecord(record.project.id)),
      project: { ...(await getProjectRecord(record.project.id)).project, generationMode: "video_segments" },
    });

    await enqueueProjectScenes(record.project.id, { includeGenerated: true });
    await waitForQueue();
    await settled(record.project.id);

    const stored = await getProjectRecord(record.project.id);
    expect(vision.calls).toHaveLength(1);
    expect(stored.attempts![sceneId]).toHaveLength(1);
    expect(stored.sceneChecks?.[sceneId]?.keyframes?.findings).toHaveLength(1);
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

describe("the keyframe check against the recorded state", () => {
  const HELD = "Nadia stands against the wooden post, held by handcuffs fixed to the iron ring, both hands above the head.";
  const KEY = "The brass key is in Nadia's waistcoat pocket.";

  async function look(options: { scene?: 0 | 1; findings?: ModelFinding[]; tracked?: boolean } = {}) {
    const project = warehouseProject({ physicalChecks: options.tracked === false ? "off" : "on" });
    const answers = warehouseImageAnswers();
    const scenes = warehouseDrafts(project).map((draft, i): Scene => ({
      ...draft, prompts: { ...answers[i]!, videoPromptSegment: "", videoNegativePrompt: "", promptQualityChecklist: [] },
    }));
    const record = { ...warehouseRecord(project, scenes, warehouseBible(project)), sceneStates: warehouseStates(scenes) };
    const sources = sceneCheckSources(record, scenes[options.scene ?? 0]!.id, [])!;
    vision.answers = [{ findings: options.findings ?? [] }];
    const { getPlanningProvider } = await import("@/lib/agents/llm/provider");
    const check = await runKeyframeCheck({
      input: buildSceneCheckInput(sources, "keyframes"), provider: getPlanningProvider(), images: ["frame:a.png", "frame:b.png"],
      attached: ["start", "end"], visionConfigured: true, startInherited: Boolean(sources.startInherited), sceneId: sources.scene.id,
    });
    return { check, call: vision.calls.at(-1)! };
  }
  const finding = (code: string, excerpt: string, explanation: string, field: "startImage" | "endImage" = "endImage"): ModelFinding => ({
    code, category: "staging", severity: "error", certainty: "contradiction", field,
    evidence: [{ source: "state", excerpt }], explanation,
  });

  it("asks about restraints and owners only where there is a state, and never of a carried start frame", async () => {
    const plain = await look({ tracked: false });
    expect(plain.call.system).toBe(KEYFRAME_CHECK_SYSTEM);
    expect(plain.call.user).not.toContain("\"held\"");

    const own = await look();
    expect(own.call.system).toBe(KEYFRAME_CHECK_SYSTEM + KEYFRAME_STATE_DIRECTIVE);
    expect(JSON.parse(own.call.user).expected).toMatchObject({ start: { held: [HELD, KEY] }, end: { held: [HELD, KEY] } });

    const carried = await look({ scene: 1, findings: [finding("restraint_broken", HELD, "Nadia's wrists are free.", "startImage")] });
    expect(JSON.parse(carried.call.user).expected.start).not.toHaveProperty("held");
    expect(JSON.parse(carried.call.user).expected.end.held).toEqual([HELD, KEY]);
    expect(carried.check.findings).toEqual([]);
  });

  it("keeps what the picture contradicts, as advice that a re-render can act on", async () => {
    const { check } = await look({ findings: [
      finding("restraint_broken", "held by handcuffs fixed to the iron ring", "Nadia's arms hang at her sides; the cuffs are not visible."),
      finding("object_misplaced", KEY, "The brass key is clipped to Omar's jacket instead of being in Nadia's pocket."),
    ] });
    expect(check.findings.map((f) => [f.code, f.severity, f.category])).toEqual([
      ["restraint_broken", "warning", "continuity"], ["object_misplaced", "warning", "continuity"],
    ]);
    expect(failingKeyframes(check)).toEqual(["end"]);
    const dropped = await look({ findings: [finding("object_misplaced", KEY, "The brass key lies on the floor beside the post.")] });
    expect(dropped.check.findings.map((f) => f.code)).toEqual(["object_misplaced"]);
  });

  it("drops what the picture merely does not show, and anything about someone who is not in it", async () => {
    const { check } = await look({ findings: [
      finding("object_misplaced", KEY, "The brass key is not visible in Nadia's waistcoat pocket."),
      finding("object_misplaced", KEY, "The brass key hangs outside Nadia's pocket rather than inside it."),
      finding("object_misplaced", "Omar has the lantern", "Omar has no lantern."),
    ] });
    expect(check.findings).toEqual([]);

    const absent = await look({ findings: [
      { ...finding("person_missing", "Nadia", "Nadia is missing from the frame."), evidence: [] },
      finding("restraint_broken", HELD, "Nadia is missing, so nothing holds her."),
    ] });
    expect(absent.check.findings.map((f) => f.code)).toEqual(["person_missing"]);
  });
});
