import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as rewritePrompts } from "@/app/api/projects/[projectId]/prompts/route";
import { POST as rewriteScenePrompts } from "@/app/api/projects/[projectId]/scenes/[sceneId]/prompts/route";
import { getPlanningProvider } from "@/lib/agents/llm/provider";
import { mayBePlain, poseConflicts, uncheckedScenes, usableSuggestions } from "@/lib/agents/pose-review";
import { settlePrompts } from "@/lib/agents/pose-settle";
import { promptsKey } from "@/lib/agents/prompt-notes";
import { latestExecution } from "@/lib/schemas/provenance";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { getAgentRun, getAgentRunResult, resetAgentRuns, stopAgentRun } from "@/lib/services/agent-runs";
import { actOnPose, physicsSummary, runPhysicsCheck, startPhysicsCheck, undoPoseFix } from "@/lib/services/pose-service";
import {
  createProject, duplicateProject, generateStoryboard, getProjectRecord, regenerateScenesPrompts, updateProjectModels, updateSceneCard, updateScenePrompts,
} from "@/lib/services/project-service";
import { recordingProvider, type AgentLabel } from "@/tests/fixtures/concept-drift-bmw";

vi.mock("@/lib/agents/llm/provider", async (original) => ({
  ...await original<typeof import("@/lib/agents/llm/provider")>(),
  getPlanningProvider: vi.fn(() => null),
}));

/** Correcting poses as a storyboard is written, by hand afterwards, and taking it back. */

type Payload = Record<string, unknown> | undefined;
type Card = { number: number; beat: string; action: string };
type Frame = { number: number; prompt: string };
const BAD = "Carl stands upright beside her and kisses her on the mouth while she sits tied to the pole.";
const GOOD = "Carl kneels beside her and kisses her on the mouth while she sits tied to the pole.";
const KEPT = { place: false, held: false, covered: false, who: false, outcome: false, against: false, note: "" };
const FREED = "Carl unties her, lifts her to her feet and kisses her on the mouth.";

/** Finds the standing kiss wherever it is, and answers with one way to settle it. */
function useModel(fix: { to?: string; kind?: string } = {}, more: Partial<Record<AgentLabel, (payload: Payload) => unknown>> = {}) {
  const { to = GOOD, kind = "pose" } = fix;
  const found = (number: number) => ({ number, kind: "impossible", statements: [BAD], why: "Their mouths are far apart." });
  const edits = (text: string) => ({ find: text, replace: to });
  const recorder = recordingProvider({
    pose_cards: (payload) => ({ conflicts: (payload!.cards as Card[]).filter((card) => card.action.includes(BAD)).map((card) => found(card.number)) }),
    pose_prompts: (payload) => ({ conflicts: (payload!.frames as Frame[]).filter((frame) => frame.prompt.includes(BAD)).map((frame) => found(frame.number)) }),
    pose_card_fix: (payload) => ({
      options: [{
        label: "Settled", why: "", kind,
        edits: (["beat", "visual", "action"] as const).flatMap((field) => {
          const card = (payload!.cards as (Card & Record<string, unknown>)[]).find((c) => c.number === payload!.number)!;
          return String(card[field]).includes(BAD) ? [{ number: card.number, field, ...edits(BAD) }] : [];
        }),
      }],
    }),
    pose_prompt_fix: () => ({ options: [{ label: "Settled", kind, edits: [edits(BAD)] }] }),
    pose_action: () => ({ conflicts: [] }),
    pose_story: () => KEPT,
    pose_follow: (payload) => ({
      edits: Object.entries(payload!.prompts as Record<string, string>).filter(([, text]) => text.includes(BAD)).map(([field]) => ({ field, ...edits(BAD) })),
    }),
    ...more,
  });
  vi.mocked(getPlanningProvider).mockReturnValue(recorder.provider);
  return { ...recorder, count: (agent: AgentLabel) => recorder.calls.filter((call) => call.agent === agent).length };
}

/** The recorder's model, which now also writes a clip. */
const useClip = ({ provider }: ReturnType<typeof useModel>, videoPromptSegment: string) =>
  vi.mocked(getPlanningProvider).mockReturnValue({
    ...provider,
    generateJson: async (...args: Parameters<typeof provider.generateJson>) =>
      args[0].startsWith("You are the Video Prompt Agent") ? args[2].parse({ videoPromptSegment, videoNegativePrompt: "blur" }) : provider.generateJson(...args),
  } as typeof provider);

/** Three scenes written without a model, so nothing has been checked. */
async function board(settings: Record<string, unknown> = {}): Promise<ProjectRecord> {
  const project = await createProject({ concept: "Carl finds Nina tied to a pole.", requestedDurationSeconds: 30, segmentSeconds: 10 });
  if (Object.keys(settings).length) await updateProjectModels(project.id, settings);
  return generateStoryboard(project.id);
}
const at = (record: ProjectRecord, index: number) => record.storyboard!.scenes[index]!;
const open = (record: ProjectRecord, index: number) => poseConflicts(record.project, record.storyboard!.scenes, record.poseReviews, at(record, index).id);
/** The same board with the impossible kiss in the second card and its closing prompt. */
async function withKiss(settings?: Record<string, unknown>): Promise<ProjectRecord> {
  const { project, ...record } = await board(settings);
  const second = record.storyboard!.scenes[1]!;
  await updateSceneCard(project.id, second.id, { actionDescription: BAD });
  return updateScenePrompts(project.id, second.id, { endFramePrompt: `Medium shot, eye level. ${BAD} Exactly two people are in frame.` });
}

beforeEach(() => { resetAgentRuns(); vi.mocked(getPlanningProvider).mockReturnValue(null); });
afterEach(() => vi.clearAllMocks());

describe("as StoryForge writes", () => {
  it("puts a new card right before any prompt is written from it", async () => {
    const project = await createProject({ concept: "Carl finds Nina tied to a pole.", requestedDurationSeconds: 30, segmentSeconds: 10 });
    const impossible = (card: Card) => card.number === 2 && !card.action.includes("kneels");
    const model = useModel({}, {
      pose_cards: (payload) => ({
        conflicts: (payload!.cards as Card[]).filter(impossible).map((card) => ({ number: 2, statements: [card.action], why: "Too far apart." })),
      }),
      pose_card_fix: (payload) => {
        const card = (payload!.cards as Card[]).find((c) => c.number === 2)!;
        return { options: [{ label: "He kneels", why: "", kind: "pose", edits: [{ number: 2, field: "action", find: card.action, replace: `${card.action} Carl kneels.` }] }] };
      },
    });
    const record = await generateStoryboard(project.id);
    expect(at(record, 1).actionDescription).toMatch(/Carl kneels\.$/);
    expect(record.poseFixes).toMatchObject([{ by: "auto", where: "card", label: "He kneels" }]);
    const agents = model.calls.map((call) => call.agent);
    expect(agents.lastIndexOf("pose_card_fix")).toBeLessThan(agents.indexOf("image_prompt"));
    expect(JSON.stringify(model.calls.filter((call) => call.agent === "image_prompt").map((call) => call.payload))).toContain("Carl kneels.");
  });

  it("keeps the storyboard when the check breaks", async () => {
    const project = await createProject({ concept: "Carl finds Nina tied to a pole.", requestedDurationSeconds: 30, segmentSeconds: 10 });
    useModel({}, { pose_cards: () => { throw new Error("out of memory"); }, pose_prompts: () => { throw new Error("out of memory"); } });
    const record = await generateStoryboard(project.id);
    expect(record.storyboard!.scenes).toHaveLength(3);
    expect(record.poseFixes).toBeUndefined();
  });

  it("puts a prompt right without asking, carries it to the next opening, and records what it did", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const text = at(record, 1).prompts.endFramePrompt;
    useModel({}, { image_prompt: () => ({ startFramePrompt: at(record, 1).prompts.startFramePrompt, endFramePrompt: text, imageNegativePrompt: "watermark" }) });
    const after = await regenerateScenesPrompts(id, [at(record, 1).id], { passes: ["image"] });
    expect(at(after, 1).prompts.endFramePrompt).toContain(GOOD);
    expect(at(after, 1).prompts.endFramePrompt).not.toContain(BAD);
    expect(at(after, 2).prompts.startFramePrompt).toBe(at(after, 1).prompts.endFramePrompt);
    expect(after.poseFixes).toMatchObject([{ by: "auto", where: "end", sceneId: at(record, 1).id }]);
    // The card is the writer's own text: found, and left for them.
    expect(at(after, 1).actionDescription).toBe(BAD);
    expect((await getProjectRecord(id)).storyboard).toEqual(after.storyboard);
  });

  it.each([
    ["the way out unties somebody", {}, { to: FREED }, {}],
    ["the way out changes the story in words no rule knows", {}, {}, { pose_story: () => ({ ...KEPT, place: true }) }],
    ["nobody can say whether the story is the same", {}, {}, { pose_story: () => "no" }],
    ["the project only wants to be told", { physicalFixes: "flag" }, {}, {}],
  ])("changes nothing and asks when %s", async (_name, settings, fix, more) => {
    const record = await withKiss(settings);
    const text = at(record, 1).prompts.endFramePrompt;
    useModel(fix, { ...more, image_prompt: () => ({ startFramePrompt: at(record, 1).prompts.startFramePrompt, endFramePrompt: text, imageNegativePrompt: "watermark" }) });
    const after = await regenerateScenesPrompts(record.project.id, [at(record, 1).id], { passes: ["image"] });
    expect(at(after, 1).prompts.endFramePrompt).toContain(BAD);
    expect(after.poseFixes).toBeUndefined();
    expect(open(after, 1).map((conflict) => conflict.where)).toEqual(expect.arrayContaining(["end"]));
  });

  it("keeps a fix that needs agreement as a suggestion, and does not look for it twice", async () => {
    const { project, storyboard } = await withKiss();
    const scenes = storyboard!.scenes;
    const put = (all: readonly (typeof scenes)[number][]) => [...all];
    const model = useModel({ to: FREED });
    const tried = await settlePrompts(project, scenes, undefined, model.provider, { put });
    const found = tried!.reviews[scenes[1]!.id]!.prompts!.conflicts.find((c) => c.where === "end")!;
    expect(mayBePlain(found)).toBe(false);
    expect(usableSuggestions(scenes, found)).toMatchObject([{ label: "Settled", story: "unties, opens or moves something" }]);
    const asked = model.count("pose_prompt_fix");
    await settlePrompts(project, scenes, tried!.reviews, model.provider, { put });
    expect(model.count("pose_prompt_fix")).toBe(asked);
    // One given up on before suggestions were kept is worth another look.
    expect(mayBePlain({ ...found, options: undefined })).toBe(true);
  });

  it("stops when asked, between one problem and the next", async () => {
    const { project, storyboard } = await withKiss();
    const model = useModel();
    const stopped = await settlePrompts(project, storyboard!.scenes, undefined, model.provider, { put: (all) => [...all], shouldStop: () => true });
    expect(stopped?.fixes ?? []).toEqual([]);
    expect(model.count("pose_prompt_fix")).toBe(0);
  });

  it("can be stopped once the prompts are saved, which keeps them and leaves the rest to settle", async () => {
    const record = await withKiss();
    const { id } = record.project;
    let early: boolean | undefined;
    const model = useModel({}, {
      image_prompt: () => { early = stopAgentRun(id); return { startFramePrompt: at(record, 1).prompts.startFramePrompt, endFramePrompt: `Medium shot, eye level. ${BAD}`, imageNegativePrompt: "watermark" }; },
      pose_prompts: (payload) => {
        stopAgentRun(id);
        return { conflicts: (payload!.frames as Frame[]).filter((frame) => frame.prompt.includes(BAD)).map((frame) => ({ number: frame.number, kind: "impossible", statements: [BAD], why: "Their mouths are far apart." })) };
      },
    });
    const after = await regenerateScenesPrompts(id, [at(record, 1).id], { passes: ["image"] });
    expect(early).toBe(false);
    expect(at(after, 1).prompts.endFramePrompt).toContain(BAD);
    expect(model.count("pose_prompt_fix")).toBe(0);
  });

  it("makes a fix that unties somebody without asking where the project says to, but not one that changes what happens", async () => {
    const image = (record: ProjectRecord) => ({ image_prompt: () => ({ startFramePrompt: at(record, 1).prompts.startFramePrompt, endFramePrompt: `Medium shot, eye level. ${BAD}`, imageNegativePrompt: "watermark" }) });
    const first = await withKiss({ physicalFixes: "all" });
    useModel({ to: FREED }, image(first));
    const after = await regenerateScenesPrompts(first.project.id, [at(first, 1).id], { passes: ["image"] });
    expect(at(after, 1).prompts.endFramePrompt).toContain(FREED);
    const second = await withKiss({ physicalFixes: "all" });
    useModel({ to: FREED }, { ...image(second), pose_story: () => ({ ...KEPT, held: true, outcome: true }) });
    const kept = await regenerateScenesPrompts(second.project.id, [at(second, 1).id], { passes: ["image"] });
    expect(at(kept, 1).prompts.endFramePrompt).toContain(BAD);
  });

  it("leaves a frame it did not write alone, and every frame when only the clip was written", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const scene = at(record, 1).id;
    const model = useModel({}, { image_prompt: () => ({ startFramePrompt: "Wide shot. Carl walks up.", endFramePrompt: "Wide shot. Carl waves.", imageNegativePrompt: "watermark" }) });
    const start = await regenerateScenesPrompts(id, [scene], { passes: ["image"], frames: ["start"] });
    // What was said of the pair is still said of it with the kept frame back in place.
    expect(latestExecution(start.executions, `${scene}.image_prompt`)!.written).toBe(promptsKey("image", at(start, 1).prompts));
    expect(at(start, 1).prompts.endFramePrompt).toBe(at(record, 1).prompts.endFramePrompt);
    expect(open(start, 1).map((conflict) => conflict.where)).toContain("end");
    const agents = () => model.calls.map((call) => call.agent).filter((agent) => agent.startsWith("pose_"));
    const before = agents().length;
    useClip(model, "Carl walks up to her while the rain falls.");
    const clip = await regenerateScenesPrompts(id, [scene], { passes: ["video"] });
    expect(at(clip, 1).prompts.endFramePrompt).toBe(at(record, 1).prompts.endFramePrompt);
    // How the scene plays is another matter now, and is the only thing read.
    expect(agents().slice(before)).toEqual(["pose_action", "pose_action"]);
  });

  it("keeps a way to put a clip right, never makes it unasked, and uses it when told to", async () => {
    const record = await withKiss({ physicalFixes: "all" });
    const { id } = record.project;
    const scene = at(record, 1).id;
    const [late, first] = ["Carl kisses her. Then he walks up to her.", "Carl walks up to her and kisses her."];
    await updateScenePrompts(id, scene, { videoPromptSegment: late });
    const model = useModel({}, {
      pose_cards: () => ({ conflicts: [] }), pose_prompts: () => ({ conflicts: [] }),
      pose_action: (payload) => ({
        conflicts: (payload!.scenes as { number: number; clip?: string }[]).filter(({ clip }) => clip?.includes(late))
          .map(({ number }) => ({ number, in: "clip", kind: "order", statements: ["Carl kisses her", "Then he walks up to her"], why: "He is not there yet." })),
      }),
      pose_action_fix: () => ({ options: [{ label: "He walks up first", edits: [{ find: "Carl kisses her.", replace: first }, { find: "Then he walks up to her.", replace: "They stay there." }] }] }),
    });
    await runPhysicsCheck(id, { sceneIds: [scene] });
    const tried = await runPhysicsCheck(id, { sceneIds: [scene], fix: true });
    expect(tried).toMatchObject({ fixed: 0, open: 1, offered: 1 });
    expect(at(tried.record, 1).prompts.videoPromptSegment).toBe(late);
    const used = await runPhysicsCheck(id, { sceneIds: [scene], accept: true });
    expect(used).toMatchObject({ fixed: 1, open: 0 });
    expect(at(used.record, 1).prompts.videoPromptSegment).toBe(`${first} They stay there.`);
    // Nothing leads on from a clip, so no other prompt was touched.
    expect(model.count("pose_follow")).toBe(0);
    const back = await undoPoseFix(id, used.record.poseFixes!.at(-1)!.id);
    expect(at(back, 1).prompts.videoPromptSegment).toBe(late);
    expect(open(back, 1)).toEqual([]);
  });

  it("asks nobody and changes nothing where the checks are off", async () => {
    const record = await withKiss({ physicalChecks: "off" });
    const model = useModel();
    await regenerateScenesPrompts(record.project.id, [at(record, 1).id], { passes: ["image"] });
    expect(model.calls.filter((call) => call.agent.startsWith("pose_"))).toHaveLength(0);
    await expect(runPhysicsCheck(record.project.id, {})).rejects.toThrow("Turn on Physics checks");
  });
});

describe("by hand", () => {
  it("checks only the scenes asked for, and changes none of them", async () => {
    const record = await withKiss();
    useModel();
    const result = await runPhysicsCheck(record.project.id, { sceneIds: [at(record, 1).id] });
    expect(result).toMatchObject({ checked: 1, fixed: 0, open: 2, missed: [] });
    expect(result.record.storyboard).toEqual(record.storyboard);
    expect(Object.keys(result.record.poseReviews!)).toEqual([at(record, 1).id]);
  });

  it("corrects what is plain when told to, in the card and the prompts together", async () => {
    const record = await withKiss();
    useModel();
    await runPhysicsCheck(record.project.id, { sceneIds: [at(record, 1).id] });
    const result = await runPhysicsCheck(record.project.id, { sceneIds: [at(record, 1).id], fix: true });
    expect(result).toMatchObject({ open: 0 });
    expect(at(result.record, 1).actionDescription).toBe(GOOD);
    expect(at(result.record, 1).prompts.endFramePrompt).toContain(GOOD);
    expect(at(result.record, 2).prompts.startFramePrompt).toBe(at(result.record, 1).prompts.endFramePrompt);
  });

  it("runs without anybody waiting, saves each fix as it is made, and says at the end what it did", async () => {
    const record = await withKiss();
    const { id } = record.project;
    // The card's fix leaves the closing prompt as it was, so that one is a second problem.
    const model = useModel({}, {
      pose_follow: (payload) => ({
        edits: Object.entries(payload!.prompts as Record<string, string>).filter(([field, text]) => field !== "endFramePrompt" && text.includes(BAD)).map(([field]) => ({ field, find: BAD, replace: GOOD })),
      }),
    });
    const seen: { phase?: string; scene?: number; saved?: number; fixes: number }[] = [];
    vi.mocked(getPlanningProvider).mockReturnValue({
      ...model.provider,
      generateJson: async (...args: Parameters<typeof model.provider.generateJson>) => {
        const progress = getAgentRun(id)?.progress;
        if (progress) seen.push({ phase: progress.phase, scene: progress.sceneNumber, saved: progress.saved, fixes: (await getProjectRecord(id)).poseFixes?.length ?? 0 });
        return model.provider.generateJson(...args);
      },
    } as typeof model.provider);
    await runPhysicsCheck(id, {});
    seen.length = 0;
    await startPhysicsCheck(id, { fix: true });
    expect(getAgentRun(id)).toMatchObject({ agentName: "Fixing physics", canStop: true });
    await expect(startPhysicsCheck(id, {})).rejects.toThrow();
    await vi.waitFor(() => expect(getAgentRunResult(id)).not.toBeNull());
    expect(seen[0]).toMatchObject({ phase: "Fixing scene cards", scene: 2, fixes: 0 });
    // The card was already saved when the prompt left behind by it was being fixed.
    expect(seen.filter(({ phase }) => phase === "Fixing poses").at(-1)).toMatchObject({ scene: 2, saved: 1, fixes: 1 });
    expect(getAgentRun(id)).toBeNull();
    expect(getAgentRunResult(id)!.message).toBe("Fixed 2 poses. Nothing is left to settle.");
  });

  it("reads the next scene again when a corrected ending becomes its opening", async () => {
    const record = await withKiss();
    const { id } = record.project;
    useModel();
    const unread = ({ project, storyboard, poseReviews }: ProjectRecord) => [...uncheckedScenes(project, storyboard!.scenes, poseReviews)];
    expect(unread((await runPhysicsCheck(id, {})).record)).toEqual([]);
    const fixed = await runPhysicsCheck(id, { sceneIds: [at(record, 1).id], fix: true });
    expect(at(fixed.record, 2).prompts.startFramePrompt).toBe(at(fixed.record, 1).prompts.endFramePrompt);
    expect(unread(fixed.record)).toEqual([]);
  });

  it("uses every suggestion it was told to, in cards and prompts", async () => {
    const record = await withKiss();
    const { id } = record.project;
    useModel({ to: FREED });
    await runPhysicsCheck(id, {});
    const tried = await runPhysicsCheck(id, { fix: true });
    expect(tried).toMatchObject({ fixed: 0, offered: tried.open });
    expect(tried.record.storyboard).toEqual(record.storyboard);
    // As the page asks: only the scenes with a suggestion, whose prompts change along with their card.
    const accepted = await runPhysicsCheck(id, { accept: true, sceneIds: [at(record, 1).id] });
    expect(accepted).toMatchObject({ open: 0, missed: [], behind: [] });
    expect(at(accepted.record, 1).actionDescription).toBe(FREED);
    expect(at(accepted.record, 1).prompts.endFramePrompt).toContain(FREED);
    expect(accepted.record.poseFixes!.every((fix) => fix.by === "user")).toBe(true);
  });

  it("says whose prompts could not follow a suggestion used on the card", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const lost = { pose_follow: () => "no" };
    useModel({ to: FREED }, lost);
    await runPhysicsCheck(id, {});
    await runPhysicsCheck(id, { fix: true });
    const used = await runPhysicsCheck(id, { accept: true, sceneIds: [at(record, 1).id] });
    expect(at(used.record, 1).actionDescription).toBe(FREED);
    expect(used.behind).toEqual([2]);
    expect(physicsSummary(used)).toContain("The prompts of scene 2 could not follow the changed card");
  });

  it("lets nothing else rewrite the prompts while it runs, which would undo what it saves", async () => {
    const record = await withKiss();
    const { id } = record.project;
    useModel();
    await runPhysicsCheck(id, {});
    await startPhysicsCheck(id, { fix: true });
    const all = await rewritePrompts(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ projectId: id }) });
    const one = await rewriteScenePrompts(new Request("http://x", { method: "POST" }), { params: Promise.resolve({ projectId: id, sceneId: at(record, 1).id }) });
    expect([all.ok, one.ok]).toEqual([false, false]);
    expect(getAgentRun(id)).toMatchObject({ agentName: "Fixing physics" });
    await vi.waitFor(() => expect(getAgentRunResult(id)).not.toBeNull());
  });

  it("suggests without changing, applies the choice to card and prompts, and puts it all back", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const scene = at(record, 1).id;
    const model = useModel({ to: FREED, kind: "opened" });
    const { options } = await actOnPose(id, scene, { action: "suggest", where: "card", problem: "Too far apart.", wish: "Untie her" });
    expect(options).toMatchObject([{ label: "Settled", changes: [{ field: "actionDescription", before: BAD, after: FREED }] }]);
    expect(model.calls.find((call) => call.agent === "pose_card_fix")!.payload).toMatchObject({ wish: "Untie her" });
    expect((await getProjectRecord(id)).storyboard).toEqual(record.storyboard);

    const done = await actOnPose(id, scene, { action: "apply", where: "card", problem: "Too far apart.", ...options![0] });
    expect(at(done.record!, 1).actionDescription).toBe(FREED);
    expect(at(done.record!, 1).prompts.endFramePrompt).toContain(FREED);
    const [fix] = done.record!.poseFixes!;
    expect(fix).toMatchObject({ by: "user", label: "Settled" });

    const back = await undoPoseFix(id, fix!.id);
    expect(back.storyboard!.scenes.map((s) => [s.actionDescription, s.prompts.startFramePrompt, s.prompts.endFramePrompt, s.prompts.videoPromptSegment]))
      .toEqual(record.storyboard!.scenes.map((s) => [s.actionDescription, s.prompts.startFramePrompt, s.prompts.endFramePrompt, s.prompts.videoPromptSegment]));
    // Taking it back says the pose is meant.
    expect(open(back, 1).filter((conflict) => conflict.where === "card")).toEqual([]);
    await expect(undoPoseFix(id, fix!.id)).rejects.toThrow("already undone");
  });

  it("will not write over text edited since", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const scene = at(record, 1).id;
    useModel();
    const changes = [{ sceneId: scene, field: "actionDescription", before: BAD, after: GOOD }];
    const done = await actOnPose(id, scene, { action: "apply", where: "card", label: "He kneels", changes });
    await updateSceneCard(id, scene, { actionDescription: "Carl walks away." });
    await expect(actOnPose(id, scene, { action: "apply", where: "card", label: "He kneels", changes })).rejects.toThrow("changed since");
    await expect(undoPoseFix(id, done.record!.poseFixes![0]!.id)).rejects.toThrow("edited since");
  });

  it("stops asking about a pose left as it is, until the text changes", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const scene = at(record, 1).id;
    useModel();
    const { record: checked } = await runPhysicsCheck(id, { sceneIds: [scene] });
    const conflict = open(checked, 1).find((c) => c.where === "card")!;
    const kept = await actOnPose(id, scene, { action: "keep", where: "card", problem: conflict.why, kept: true });
    expect(open(kept.record!, 1).map((c) => c.where)).toEqual(["end"]);
    // The same text read again is the same choice.
    expect(open((await runPhysicsCheck(id, { sceneIds: [scene] })).record, 1).map((c) => c.where)).toEqual(["end"]);
    await updateSceneCard(id, scene, { actionDescription: `${BAD} The rain has stopped.` });
    expect(open((await runPhysicsCheck(id, { sceneIds: [scene] })).record, 1).map((c) => c.where)).toEqual(["card", "end"]);
  });

  it("settles, keeps and takes back one of two problems on a card without touching the other", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const scene = at(record, 1).id;
    const LAMP = "The lamp hangs in mid-air with nothing holding it.";
    await updateSceneCard(id, scene, { actionDescription: `${BAD} ${LAMP}` });
    const two = (payload: Payload) => ({
      conflicts: (payload!.cards as Card[]).flatMap(({ number, action }) => [
        ...(action.includes(BAD) ? [{ number, kind: "impossible", statements: [BAD], why: "Their mouths are far apart." }] : []),
        ...(action.includes(LAMP) ? [{ number, kind: "impossible", statements: [LAMP], why: "Nothing holds the lamp." }] : []),
      ]),
    });
    const card = (from: ProjectRecord) => open(from, 1).filter((conflict) => conflict.where === "card").map((conflict) => conflict.why);
    useModel({}, { pose_cards: two });
    expect(card((await runPhysicsCheck(id, { sceneIds: [scene] })).record)).toEqual(["Their mouths are far apart.", "Nothing holds the lamp."]);

    const kept = await actOnPose(id, scene, { action: "keep", where: "card", problem: "Nothing holds the lamp.", kept: true });
    expect(card(kept.record!)).toEqual(["Their mouths are far apart."]);
    expect(card((await runPhysicsCheck(id, { sceneIds: [scene] })).record)).toEqual(["Their mouths are far apart."]);
    await actOnPose(id, scene, { action: "keep", where: "card", problem: "Nothing holds the lamp.", kept: false });

    // The lamp is still there after the kiss is put right, and does not count against the fix.
    const fixed = await runPhysicsCheck(id, { sceneIds: [scene], fix: true });
    expect(at(fixed.record, 1).actionDescription).toBe(`${GOOD} ${LAMP}`);
    expect(card(fixed.record)).toEqual(["Nothing holds the lamp."]);
    const back = await undoPoseFix(id, fixed.record.poseFixes!.find((fix) => fix.where === "card")!.id);
    expect(card(back)).toEqual(["Nothing holds the lamp."]);
  });

  it("brings the prompts along when only what we see of a card is changed", async () => {
    const record = await withKiss();
    const { id } = record.project;
    const scene = at(record, 1);
    const model = useModel();
    const changes = [{ sceneId: scene.id, field: "visualDescription", before: scene.visualDescription, after: "The wall is ten steps behind her." }];
    await actOnPose(id, scene.id, { action: "apply", where: "card", label: "Away from the wall", changes });
    expect(model.calls.find((call) => call.agent === "pose_follow")!.payload).toMatchObject({ before: scene.visualDescription, after: "The wall is ten steps behind her." });
  });

  it("goes with a copy of the project", async () => {
    const record = await withKiss();
    useModel();
    await runPhysicsCheck(record.project.id, {});
    const copy = await duplicateProject(record.project.id);
    expect(open(await getProjectRecord(copy.id), 1)).toHaveLength(2);
  });
});