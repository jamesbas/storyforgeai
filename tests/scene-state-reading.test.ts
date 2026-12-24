import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { resetAgentRuns } from "@/lib/services/agent-runs";
import {
  createProject, generateStoryboard, getProjectRecord, updateProjectModels, updateSceneCard,
} from "@/lib/services/project-service";
import { cancelSceneChecks, enqueueSceneChecks, getSceneCheckProgress } from "@/lib/services/scene-check-service";
import { readUnreadCards } from "@/lib/services/scene-state-reading";
import { updateSceneState } from "@/lib/services/scene-state-service";
import { recordingProvider, type AgentLabel } from "@/tests/fixtures/concept-drift-bmw";
import { cuffed, frame, person } from "@/tests/fixtures/scene-state";

vi.mock("@/lib/agents/llm/provider", async (original) => ({
  ...await original<typeof import("@/lib/agents/llm/provider")>(),
  getPlanningProvider: vi.fn(() => null),
}));

/** Reading the scene cards of a storyboard written before physical checks were on. */

type Payload = Record<string, unknown> | undefined;
const read = (payload: Payload) => ({
  scenes: (payload!.cards as { number: number }[]).map(({ number }) => ({
    number, start: frame([person("Mara", { restraint: cuffed })]), end: frame([person("Mara", { restraint: cuffed })]), changes: [],
  })),
});

function useModel(answers: Partial<Record<AgentLabel, (payload: Payload) => unknown>> = {}) {
  const clean = () => ({ conflicts: [] });
  const recorder = recordingProvider({ scene_state: read, scene_check: () => ({ findings: [] }), pose_cards: clean, pose_prompts: clean, pose_action: clean, ...answers });
  vi.mocked(getPlanningProvider).mockReturnValue(recorder.provider);
  return { ...recorder, agents: () => recorder.calls.map((call) => call.agent) };
}

/** Twelve scenes, so reading them takes two calls. No model wrote it, so nothing has been read. */
async function unreadBoard(): Promise<ProjectRecord> {
  const project = await createProject({ concept: "Mara waits by the harbour wall.", requestedDurationSeconds: 120, segmentSeconds: 10 });
  const record = await generateStoryboard(project.id);
  expect(record.storyboard!.scenes).toHaveLength(12);
  expect(record.sceneStates).toBeUndefined();
  return record;
}
const readAll = (record: ProjectRecord) => readUnreadCards(record.project.id);
const settled = (projectId: string) => vi.waitFor(() => expect(getSceneCheckProgress(projectId).active).toBe(false), { timeout: 5000, interval: 10 });

beforeEach(() => {
  resetAgentRuns();
  vi.mocked(getPlanningProvider).mockReturnValue(null);
});
afterEach(() => vi.clearAllMocks());

describe("reading the cards nobody has read", () => {
  it("reads every card and changes no prompt, no card and no correction", async () => {
    const record = await unreadBoard();
    const third = record.storyboard!.scenes[2]!;
    await updateSceneState(record.project.id, third.id, { start: frame(), end: frame([person("Mara")]), changes: [] });
    const model = useModel();
    expect(await readAll(record)).toMatchObject({ read: 11, missed: [] });
    expect(new Set(model.agents())).toEqual(new Set(["scene_state"]));
    const after = await getProjectRecord(record.project.id);
    expect(after.storyboard).toEqual(record.storyboard);
    expect(Object.keys(after.sceneStates!)).toHaveLength(12);
    expect(after.sceneStates![third.id]!.source).toBe("user");

    const again = useModel();
    expect(await readAll(record)).toMatchObject({ read: 0, missed: [] });
    expect(again.calls).toHaveLength(0);
  });

  it("reads what a card says we see, and takes a cause quoted from there", async () => {
    const record = await unreadBoard();
    const [first] = record.storyboard!.scenes;
    await updateSceneCard(record.project.id, first!.id, { visualDescription: "Mara slips the cuffs off by the wall.", actionDescription: "A gull calls." });
    const change = { subject: "Mara", change: "freed", cause: "Mara slips the cuffs off" };
    const model = useModel({ scene_state: (payload) => ({ scenes: read(payload).scenes.map((scene) => ({ ...scene, changes: scene.number === 1 ? [change] : [] })) }) });
    await readAll(record);
    expect((model.calls[0]!.payload!.cards as { visual: string }[])[0]!.visual).toBe("Mara slips the cuffs off by the wall.");
    expect((await getProjectRecord(record.project.id)).sceneStates![first!.id]!.changes).toEqual([change]);
  });

  it("keeps a card edited while it was being read, and leaves that one unread", async () => {
    const record = await unreadBoard();
    const [first] = record.storyboard!.scenes;
    let edited: Promise<unknown> | undefined;
    const { provider } = useModel();
    vi.mocked(getPlanningProvider).mockReturnValue({
      ...provider,
      generateJson: async (...args: Parameters<typeof provider.generateJson>) => {
        edited ??= updateSceneCard(record.project.id, first!.id, { actionDescription: "Mara runs for the boat." });
        await edited;
        return provider.generateJson(...args);
      },
    } as typeof provider);
    expect(await readAll(record)).toMatchObject({ read: 11, missed: [1] });
    const after = await getProjectRecord(record.project.id);
    expect(after.storyboard!.scenes[0]!.actionDescription).toBe("Mara runs for the boat.");
    expect(after.sceneStates![first!.id]).toBeUndefined();
  });

  it("says which cards it could not read, and reads nothing where nothing is tracked", async () => {
    const record = await unreadBoard();
    useModel({ scene_state: (payload) => (payload!.cards as { number: number }[])[0]!.number === 1 ? "no" : read(payload) });
    expect(await readAll(record)).toMatchObject({ read: 6, missed: [1, 2, 3, 4, 5, 6] });

    await updateProjectModels(record.project.id, { physicalChecks: "off" });
    const off = useModel();
    expect(await readAll(record)).toMatchObject({ read: 0, missed: [] });
    expect(off.calls).toHaveLength(0);
  });
});

describe("a scene check on cards nobody has read", () => {
  const stored = async (record: ProjectRecord, index = 0) =>
    (await getProjectRecord(record.project.id)).sceneChecks?.[record.storyboard!.scenes[index]!.id]?.quick;

  it("reads them all first, once, and records that the physical checks were included", async () => {
    const record = await unreadBoard();
    const [first, second] = record.storyboard!.scenes;
    const model = useModel();
    await enqueueSceneChecks(record.project.id, [first!.id, second!.id], "quick");
    await settled(record.project.id);
    // The two scenes' cards, prompts and how they play, each read twice, before either is checked.
    expect(model.agents()).toEqual([
      "scene_state", "scene_state", "pose_cards", "pose_cards", "pose_prompts", "pose_prompts", "pose_action", "pose_action", "scene_check", "scene_check",
    ]);
    expect(getSceneCheckProgress(record.project.id).cards).toMatchObject({ state: "done", total: 3 });
    expect(await stored(record)).toMatchObject({ coverage: "complete", physical: "included" });

    await enqueueSceneChecks(record.project.id, [first!.id], "quick");
    await settled(record.project.id);
    expect(model.agents().filter((agent) => agent === "scene_state")).toHaveLength(2);
    expect(getSceneCheckProgress(record.project.id).cards).toBeUndefined();
  });

  it("still checks when they cannot be read, tries once, and says they were left out", async () => {
    const record = await unreadBoard();
    const model = useModel({ scene_state: () => "no", pose_cards: () => "no", pose_prompts: () => "no", pose_action: () => "no" });
    await enqueueSceneChecks(record.project.id, record.storyboard!.scenes.slice(0, 2).map((scene) => scene.id), "quick");
    await settled(record.project.id);
    expect(model.agents().filter((agent) => agent === "scene_state" || agent === "scene_check"))
      .toEqual(["scene_state", "scene_state", "scene_check", "scene_check"]);
    // Two readings, each asked for twice, and then no third.
    expect(model.agents().filter((agent) => agent === "pose_cards")).toHaveLength(4);
    expect(await stored(record)).toMatchObject({ coverage: "complete", physical: "unread" });
  });

  it("does not start planning work after a render, or for a project with the checks off", async () => {
    const record = await unreadBoard();
    const [first] = record.storyboard!.scenes;
    const model = useModel();
    await enqueueSceneChecks(record.project.id, [first!.id], "quick", { afterRender: true });
    await settled(record.project.id);
    expect(model.agents()).toEqual(["scene_check"]);
    expect(await stored(record)).toMatchObject({ physical: "unread" });

    await updateProjectModels(record.project.id, { physicalChecks: "off" });
    await enqueueSceneChecks(record.project.id, [first!.id], "quick");
    await settled(record.project.id);
    expect(model.agents()).toEqual(["scene_check", "scene_check"]);
    expect(await stored(record)).not.toHaveProperty("physical");
  });

  it("stops after the call under way when cancelled, runs no check, and keeps what was read", async () => {
    const record = await unreadBoard();
    const model = useModel({
      scene_state: (payload) => {
        cancelSceneChecks(record.project.id);
        return read(payload);
      },
    });
    await enqueueSceneChecks(record.project.id, [record.storyboard!.scenes[0]!.id], "quick");
    await vi.waitFor(async () => expect(Object.keys((await getProjectRecord(record.project.id)).sceneStates ?? {})).toHaveLength(6));
    await settled(record.project.id);
    expect(model.agents()).toEqual(["scene_state"]);
    expect(await stored(record)).toBeUndefined();
  });
});