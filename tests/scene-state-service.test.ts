import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST, PUT } from "@/app/api/projects/[projectId]/scenes/[sceneId]/state/route";
import { sceneStateTimeline } from "@/lib/agents/scene-state";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { resetAgentRuns } from "@/lib/services/agent-runs";
import {
  createProject, duplicateProject, generateStoryboard, getProjectRecord, importProject,
  regenerateAllScenePrompts, updateProjectModels, updateSceneCard,
} from "@/lib/services/project-service";
import { deleteScene } from "@/lib/services/scene-order-service";
import { recordingProvider } from "@/tests/fixtures/concept-drift-bmw";
import { cuffed, frame, object, person } from "@/tests/fixtures/scene-state";

vi.mock("@/lib/agents/llm/provider", async (original) => ({
  ...await original<typeof import("@/lib/agents/llm/provider")>(),
  getPlanningProvider: vi.fn(() => null),
}));

/** Keeping, correcting and re-reading the recorded physical state (Phase 3). */

const read = (payload: Record<string, unknown> | undefined) => ({
  scenes: (payload!.cards as { number: number }[]).map(({ number }) => ({
    number, start: frame([person("Mara")]), end: frame([person("Mara", { posture: "sitting" })]), changes: [],
  })),
});

const useModel = () => {
  const recorder = recordingProvider({ scene_state: read });
  vi.mocked(getPlanningProvider).mockReturnValue(recorder.provider);
  return recorder;
};
const readerCalls = (recorder: ReturnType<typeof useModel>) => recorder.calls.filter((call) => call.agent === "scene_state");

async function seeded(): Promise<ProjectRecord> {
  const project = await createProject({ concept: "Mara waits in a kitchen for the kettle.", requestedDurationSeconds: 30 });
  return generateStoryboard(project.id);
}
const props = (record: ProjectRecord, sceneId: string) => ({ params: Promise.resolve({ projectId: record.project.id, sceneId }) });
const put = (record: ProjectRecord, sceneId: string, body: unknown) =>
  PUT(new Request("http://localhost/state", { method: "PUT", body: JSON.stringify(body) }), props(record, sceneId));
const edit = { start: frame(), end: frame([person("Mara", { restraint: cuffed })], [object("kettle", "Mara", "in her hand")]), changes: [] };

beforeEach(() => {
  resetAgentRuns();
  vi.mocked(getPlanningProvider).mockReturnValue(null);
});
afterEach(() => vi.clearAllMocks());

describe("recorded physical state", () => {
  it("is on for a new project and read with its storyboard", async () => {
    const recorder = useModel();
    const record = await seeded();
    expect(record.project.physicalChecks).toBe("on");
    expect(readerCalls(recorder)).toHaveLength(1);
    expect(Object.keys((await getProjectRecord(record.project.id)).sceneStates!)).toEqual(record.storyboard!.scenes.map((s) => s.id));
  });

  it("is read once for the whole board and not again until a card changes", async () => {
    const record = await seeded();
    expect(record.sceneStates).toBeUndefined();
    const recorder = useModel();
    await regenerateAllScenePrompts(record.project.id, { passes: ["video"] });
    await regenerateAllScenePrompts(record.project.id, { passes: ["video"] });
    expect(readerCalls(recorder)).toHaveLength(1);

    await updateProjectModels(record.project.id, { physicalChecks: "off" });
    await updateSceneCard(record.project.id, record.storyboard!.scenes[0]!.id, { actionDescription: "Mara leaves." });
    await regenerateAllScenePrompts(record.project.id, { passes: ["video"] });
    expect(readerCalls(recorder)).toHaveLength(1);
  });

  it("keeps a correction through a rewrite, stops using it when the card changes, and reads again on request", async () => {
    const record = await seeded();
    const [scene] = record.storyboard!.scenes;
    const recorder = useModel();
    expect((await put(record, scene!.id, edit)).status).toBe(200);
    await regenerateAllScenePrompts(record.project.id, { passes: ["video"] });
    expect((await getProjectRecord(record.project.id)).sceneStates![scene!.id]).toMatchObject({ source: "user", end: edit.end });

    await updateSceneCard(record.project.id, scene!.id, { actionDescription: "Mara fills the kettle at the sink." });
    const changed = await getProjectRecord(record.project.id);
    expect(changed.sceneStates![scene!.id]!.source).toBe("user");
    expect(sceneStateTimeline(changed.project, changed.storyboard!.scenes, changed.sceneStates).has(scene!.id)).toBe(false);

    const before = readerCalls(recorder).length;
    expect((await POST(new Request("http://localhost/state", { method: "POST" }), props(record, scene!.id))).status).toBe(200);
    const calls = readerCalls(recorder).slice(before);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.payload!.cards).toHaveLength(1);
    expect((await getProjectRecord(record.project.id)).sceneStates![scene!.id]).toMatchObject({ source: "model" });
  });

  it("refuses a malformed correction, and any where state is not tracked", async () => {
    const record = await seeded();
    const id = record.storyboard!.scenes[0]!.id;
    expect((await put(record, id, { ...edit, start: { people: [{ name: "Mara" }], objects: [] } })).status).toBe(400);
    await updateProjectModels(record.project.id, { physicalChecks: "off" });
    expect((await put(record, id, edit)).status).toBe(400);
    expect((await getProjectRecord(record.project.id)).sceneStates).toBeUndefined();
  });

  it("changes nothing when a card cannot be read", async () => {
    const record = await seeded();
    const id = record.storyboard!.scenes[0]!.id;
    await put(record, id, edit);
    vi.mocked(getPlanningProvider).mockReturnValue(recordingProvider({}).provider);
    expect((await POST(new Request("http://localhost/state", { method: "POST" }), props(record, id))).status).toBe(400);
    expect((await getProjectRecord(record.project.id)).sceneStates![id]).toMatchObject({ source: "user" });
  });

  it("goes with a copy and an import under the new scene ids, and leaves with a deleted scene", async () => {
    const record = await seeded();
    const [first, second] = record.storyboard!.scenes;
    await put(record, first!.id, edit);
    await put(record, second!.id, edit);
    const source = await getProjectRecord(record.project.id);

    const copy = await getProjectRecord((await duplicateProject(record.project.id)).id);
    const imported = await getProjectRecord((await importProject(JSON.parse(JSON.stringify(source)))).project.id);
    for (const next of [copy, imported]) {
      expect(next.sceneStates![next.storyboard!.scenes[0]!.id]).toEqual(source.sceneStates![first!.id]);
      expect(sceneStateTimeline(next.project, next.storyboard!.scenes, next.sceneStates).size).toBe(2);
    }

    const { record: after } = await deleteScene(record.project.id, first!.id);
    expect(Object.keys(after.sceneStates!)).toEqual([second!.id]);
  });
});