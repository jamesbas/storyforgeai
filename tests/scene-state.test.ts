import { describe, expect, it } from "vitest";
import { rebuiltPrompts } from "@/lib/agents/cast-sheet";
import { attachScenePrompts } from "@/lib/agents/prompt-agents";
import { framePromptBody } from "@/lib/agents/scene-cast";
import {
  missingFacts, sceneStateTimeline, stateFacts, STATE_LINE_WORDS, withStateFacts,
} from "@/lib/agents/scene-state";
import { ensureSceneStates } from "@/lib/agents/scene-state-agent";
import { wardrobeTimeline } from "@/lib/agents/wardrobe";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import { sceneStateAnswerSchema, type SceneStates } from "@/lib/schemas/scene-state";
import { projectRecordSchema, sceneDraftSchema, type SceneDraft } from "@/lib/schemas/storyboard";
import { recordingProvider } from "@/tests/fixtures/concept-drift-bmw";
import {
  KEY_SENTENCE, NADIA_SENTENCE, NAMED_CAMERA, PLAIN_CAMERA, WAREHOUSE_BUDGETS, WAREHOUSE_VIDEO_ANSWER,
  warehouseBible, warehouseDrafts, warehouseImageAnswers, warehousePlan, warehouseProject,
} from "@/tests/fixtures/physics-warehouse";
import { cuffed, frame, hand, object, person, released, stateOf, warehouseStates } from "@/tests/fixtures/scene-state";

/**
 * Physical state across scenes (physical plausibility, Phase 3): read once from
 * the cards, carried forward, and stated in the prompts.
 */

const tracked = (over: Parameters<typeof warehouseProject>[0] = {}) => warehouseProject({ physicalChecks: "on", ...over });

function board(count: number, transitionIn = "Continuous"): SceneDraft[] {
  const [first] = warehouseDrafts(warehouseProject());
  return Array.from({ length: count }, (_, i) => sceneDraftSchema.parse({
    ...first, id: `s${i + 1}`, sceneNumber: i + 1, transitionIn,
    actionDescription: `Nadia waits by the post, moment ${i + 1}.`,
  }));
}

describe("reading a model's answer", () => {
  it("takes a stray or missing value as unstated instead of losing the batch", () => {
    const { scenes: [scene] } = sceneStateAnswerSchema.parse({
      scenes: [{
        number: "2",
        start: { people: [{ name: "Nadia", posture: "slouching", leftHand: { does: "waves", target: "", height: "high" } }], objects: null },
        end: { people: "nobody", objects: [{ name: "brass key", where: "on the table" }] },
      }],
    });
    expect(scene).toMatchObject({ number: 2, end: { people: [], objects: [{ name: "brass key", holder: "unstated" }] }, changes: [] });
    expect(scene!.start.people[0]).toEqual(person("Nadia"));
  });

  it("refuses an answer that is not a list of scenes", () => {
    expect(sceneStateAnswerSchema.safeParse("I could not do that").success).toBe(false);
  });

  it("never makes a stored project unreadable", () => {
    const project = warehouseProject();
    expect(projectRecordSchema.parse({ project }).sceneStates).toBeUndefined();
    const record = projectRecordSchema.parse({ project, sceneStates: { s1: { start: 4, source: "robot" } } });
    expect(record.sceneStates!.s1).toEqual({ card: "", start: frame(), end: frame(), changes: [], source: "model" });
  });
});

describe("carrying state from scene to scene", () => {
  const held = person("Nadia", { posture: "standing", restraint: cuffed });

  it("opens a continuing scene on the last ending, and lets nothing unstated overwrite it", () => {
    const scenes = board(2);
    const timeline = sceneStateTimeline(tracked(), scenes, {
      s1: stateOf(scenes[0]!, { start: frame([held]), end: frame([held], [object("brass key", "Nadia", "in her pocket")]) }),
      s2: stateOf(scenes[1]!, { start: frame([person("Nadia")]), end: frame([person("Nadia")], [object("the brass key")]) }),
    });
    expect(timeline.get("s2")!.start.people[0]).toMatchObject({ posture: "standing", restraint: cuffed });
    expect(timeline.get("s2")!.end.people[0]).toMatchObject({ posture: "standing", restraint: cuffed });
    expect(timeline.get("s2")!.end.objects[0]).toMatchObject({ holder: "Nadia", where: "in her pocket" });
  });

  it("starts bodies afresh at a real cut and keeps who has what", () => {
    const states = (scenes: SceneDraft[]): SceneStates => ({
      s1: stateOf(scenes[0]!, { end: frame([held], [object("brass key", "Nadia")]) }),
      s2: stateOf(scenes[1]!, { start: frame([person("Nadia")], [object("brass key")]), end: frame([person("Nadia")], [object("brass key")]) }),
    });
    const byTransition = board(2, "Cut to");
    const bySetting = board(2);
    for (const timeline of [
      sceneStateTimeline(tracked(), byTransition, states(byTransition)),
      sceneStateTimeline(tracked({ sceneContinuity: "cut" }), bySetting, states(bySetting)),
    ]) {
      expect(timeline.get("s2")!.start.people[0]!.restraint.state).toBe("unstated");
      expect(timeline.get("s2")!.start.objects[0]!.holder).toBe("Nadia");
      expect(timeline.get("s2")!.seam).toBeUndefined();
    }
  });

  it("carries nothing across a scene nobody has read", () => {
    const scenes = board(3);
    const timeline = sceneStateTimeline(tracked(), scenes, {
      s1: stateOf(scenes[0]!, { end: frame([held]) }),
      s3: stateOf(scenes[2]!, { start: frame([person("Nadia")]) }),
    });
    expect([...timeline.keys()]).toEqual(["s1", "s3"]);
    expect(timeline.get("s3")!.start.people[0]!.restraint.state).toBe("unstated");
  });

  it("is empty when the project does not track it, or its style need not obey physics", () => {
    const scenes = board(1);
    const states = { s1: stateOf(scenes[0]!, { end: frame([held]) }) };
    expect(sceneStateTimeline(warehouseProject(), scenes, states).size).toBe(0);
    expect(sceneStateTimeline(tracked({ style: "surreal dream logic" }), scenes, states).size).toBe(0);
    expect(sceneStateTimeline(tracked(), scenes, states).size).toBe(1);
  });
});

describe("the Scene State Reader", () => {
  const answer = (payload: Record<string, unknown> | undefined) => ({
    scenes: (payload!.cards as { number: number }[]).map(({ number }) => ({
      number, start: frame([person("Nadia")]), end: frame([person("Nadia", { posture: "standing" })]),
      changes: [
        { subject: "Nadia", change: "stands", cause: "waits by the post" },
        { subject: "Nadia", change: "freed", cause: "Omar unlocks the cuffs" },
      ],
    })),
  });

  it("makes 9 calls for 50 scenes, hands each call the last ending, and 1 after one card is edited", async () => {
    const scenes = board(50);
    const first = recordingProvider({ scene_state: answer });
    const read = await ensureSceneStates(tracked(), scenes, undefined, first.provider);
    expect(first.calls).toHaveLength(9);
    expect(first.calls[0]!.payload).not.toHaveProperty("previousEnd");
    expect(first.calls[1]!.payload!.previousEnd).toMatchObject({ people: [{ name: "Nadia", posture: "standing" }] });
    expect(read).toMatchObject({ fresh: true });
    expect(Object.keys(read!.states)).toHaveLength(50);

    const again = recordingProvider({ scene_state: answer });
    expect((await ensureSceneStates(tracked(), scenes, read!.states, again.provider))!.fresh).toBe(false);
    expect(again.calls).toHaveLength(0);

    const edited = scenes.map((s) => (s.id === "s20" ? { ...s, actionDescription: "Nadia sits down." } : s));
    await ensureSceneStates(tracked(), edited, read!.states, again.provider);
    expect(again.calls).toHaveLength(1);
    expect((again.calls[0]!.payload!.cards as { number: number }[]).map((c) => c.number)).toEqual([20]);
  });

  it("drops a change whose cause is not in the card", async () => {
    const { provider } = recordingProvider({ scene_state: answer });
    const read = await ensureSceneStates(tracked(), board(1), undefined, provider);
    expect(read!.states.s1!.changes.map((change) => change.change)).toEqual(["stands"]);
  });

  it("never reads over a state edited by hand, and stops using it once its card changes", async () => {
    const [scene] = board(1);
    const mine = stateOf(scene!, { source: "user", end: frame([person("Nadia", { restraint: cuffed })]) });
    const edited = { ...scene!, actionDescription: "Nadia walks to the door." };
    const { provider, calls } = recordingProvider({ scene_state: answer });
    const read = await ensureSceneStates(tracked(), [edited], { s1: mine }, provider);
    expect(calls).toHaveLength(0);
    expect(read!.states.s1).toEqual(mine);
    expect(sceneStateTimeline(tracked(), [edited], read!.states).size).toBe(0);
  });

  it("leaves a scene it could not read without a state, keeps the rest, and says so", async () => {
    const executions: ArtifactExecution[] = [];
    const { provider } = recordingProvider({
      scene_state: (payload) => (payload!.cards as { number: number }[])[0]!.number === 1 ? "no" : answer(payload),
    });
    const read = await ensureSceneStates(tracked(), board(8), undefined, provider, { onExecution: (e) => executions.push(e) });
    expect(Object.keys(read!.states)).toEqual(["s7", "s8"]);
    expect(executions).toHaveLength(1);
    expect(executions[0]).toMatchObject({ artifact: "scene_states", source: "hybrid", attempted: { total: 8, fromLlm: 2 } });
    expect(executions[0]!.detail).toContain("scene 1, 2, 3, 4, 5, 6");
  });

  it("makes no call for a project that does not track state, a surreal one, or without a model", async () => {
    const { provider, calls } = recordingProvider({ scene_state: answer });
    expect(await ensureSceneStates(warehouseProject(), board(2), undefined, provider)).toBeUndefined();
    expect(await ensureSceneStates(tracked({ style: "surreal dream logic" }), board(2), undefined, provider)).toBeUndefined();
    expect(await ensureSceneStates(tracked(), board(2), undefined, null)).toEqual({ states: {}, fresh: false });
    expect(calls).toHaveLength(0);
  });
});

describe("the state line", () => {
  const scenes = warehouseDrafts(warehouseProject());
  const state = sceneStateTimeline(tracked(), scenes, warehouseStates(scenes)).get(scenes[0]!.id)!;
  const facts = stateFacts(state, "end", ["Nadia", "Omar"]);
  const people = ["Nadia", "Omar"];
  const LINE =
    "Nadia stands against the wooden post, held by handcuffs fixed to the iron ring, both hands above the head. " +
    "The brass key is in Nadia's waistcoat pocket.";

  it("states who is held and who has the key, never clothing, and only for people in frame", () => {
    expect(facts.map((fact) => fact.sentence).join(" ")).toBe(LINE);
    expect(stateFacts(state, "start", ["Nadia"]).map((fact) => fact.what)).toEqual(["handcuffs", "brass key"]);
    expect(stateFacts(state, "end", ["Omar"])).toEqual([]);
  });

  it("takes the place from however it is worded, and leaves a badge alone", () => {
    const at = frame([person("Nadia")], [
      object("brass key", "Nadia", "seated in the left chest pocket"), object("silver badge", "Nadia", "on her chest"),
    ]);
    expect(stateFacts({ start: at, end: at, changes: [] }, "end", ["Nadia"]).map((fact) => fact.sentence))
      .toEqual(["Nadia has the brass key in the left chest pocket."]);
  });

  it("stays within its word limit, restraints first", () => {
    const crowd = ["Ana", "Ben", "Cal", "Dee", "Eve"];
    const held = frame(crowd.map((name) => person(name, { posture: "standing", place: "against the wall", restraint: cuffed })), [object("lamp", "Ana")]);
    const lines = stateFacts({ start: held, end: held, changes: [] }, "end", crowd);
    expect(lines.length).toBeLessThan(crowd.length);
    expect(lines.map((fact) => fact.sentence).join(" ").split(/\s+/).length).toBeLessThanOrEqual(STATE_LINE_WORDS);
    expect(lines[0]!.kind).toBe("restraint");
  });

  it("goes in after the headcount, ahead of the appended blocks, and only once", () => {
    const prompt = "Medium wide shot. Exactly two people are in frame: Nadia and Omar. Nadia waits. Omar talks. " +
      "Character continuity \u2014 Nadia: a slim woman.";
    const once = withStateFacts(prompt, facts, people);
    expect(once).toBe("Medium wide shot. Exactly two people are in frame: Nadia and Omar. " + LINE +
      " Nadia waits. Omar talks. Character continuity \u2014 Nadia: a slim woman.");
    expect(withStateFacts(once, facts, people)).toBe(once);
  });

  it("adds only what is missing, reading 'that pocket' as the person just described", () => {
    const said = `${PLAIN_CAMERA} ${NADIA_SENTENCE} ${KEY_SENTENCE}`;
    expect(missingFacts(said, facts, people)).toEqual([]);
    expect(missingFacts(`${PLAIN_CAMERA} ${NADIA_SENTENCE}`, facts, people).map((fact) => fact.what)).toEqual(["brass key"]);
    // Someone else's restraint does not count as hers.
    expect(missingFacts("Medium shot. Nadia waits. Omar is handcuffed to the ring. The brass key is in Omar's hand.", facts, people)
      .map((fact) => fact.what)).toEqual(["handcuffs", "brass key"]);
  });

  it("leaves out its pose where the prompt already gives another", () => {
    const prompt = "Medium wide shot. Nadia kneels beside the post. Omar watches.";
    const stated = withStateFacts(prompt, facts, people);
    expect(stated).toContain("Nadia is held by handcuffs fixed to the iron ring.");
    expect(stated).not.toContain("Nadia stands");
  });

  it("asks nothing of a close-up, which cannot show it", () => {
    const prompt = "Close-up, eye level. Nadia's face fills the frame.";
    expect(withStateFacts(prompt, facts, people)).toBe(prompt);
  });
});

describe("the prompts written with a recorded state", () => {
  async function write(options: {
    states?: boolean; project?: Parameters<typeof warehouseProject>[0]; camera?: string;
    edit?: (text: string) => string; budgets?: typeof WAREHOUSE_BUDGETS;
  } = {}) {
    const project = warehouseProject(options.project);
    const drafts = warehouseDrafts(project);
    const answers = warehouseImageAnswers(options.camera ?? PLAIN_CAMERA)
      .map((answer) => ({ ...answer, endFramePrompt: (options.edit ?? ((text) => text))(answer.endFramePrompt) }));
    const { provider, calls } = recordingProvider({
      image_prompt: (payload) => answers[(payload!.scene as SceneDraft).sceneNumber - 1],
      video_prompt: () => WAREHOUSE_VIDEO_ANSWER,
    });
    const executions: ArtifactExecution[] = [];
    const scenes = await attachScenePrompts(project, drafts, provider, {
      visualBible: warehouseBible(project),
      plans: { cinematographyPlan: warehousePlan(project.id) },
      budgets: options.budgets ?? { ...WAREHOUSE_BUDGETS, imageWords: 300 },
      ...(options.states ? { states: warehouseStates(drafts) } : {}),
      onExecution: (execution) => executions.push(execution),
    });
    return { project, scenes, calls, executions };
  }
  const noKey = (text: string) => text.replace(KEY_SENTENCE, "");

  it("change nothing unless the project tracks state and some was read", async () => {
    const before = await write({ edit: noKey });
    for (const after of [
      await write({ edit: noKey, states: true }),
      await write({ edit: noKey, project: { physicalChecks: "on" } }),
      await write({ edit: noKey, states: true, project: { physicalChecks: "off" } }),
    ]) {
      expect(after.calls.map((call) => call.system + call.user)).toEqual(before.calls.map((call) => call.system + call.user));
      expect(after.scenes.map((scene) => scene.prompts)).toEqual(before.scenes.map((scene) => scene.prompts));
    }
  });

  it("are asked for with the state at both ends and what changes", async () => {
    const { calls } = await write({ states: true, project: { physicalChecks: "on" } });
    for (const agent of ["image_prompt", "video_prompt"]) {
      const { sceneState } = calls.find((call) => call.agent === agent)!.payload as { sceneState: { start: string[]; end: string[] } };
      expect(sceneState.start).toEqual([
        "Nadia: standing, against the wooden post; both hands bound above the head; held by handcuffs fixed to the iron ring",
        "brass key: Nadia has it, in Nadia's waistcoat pocket",
      ]);
      expect(sceneState.end.some((line) => line.startsWith("Omar: "))).toBe(true);
    }
  });

  it("have a fact the model left out put back without a second call, and the run says so", async () => {
    const plain = await write({ edit: noKey });
    const { scenes, calls, executions } = await write({ edit: noKey, states: true, project: { physicalChecks: "on" } });
    expect(framePromptBody(scenes[0]!.prompts.endFramePrompt)).toContain("The brass key is in Nadia's waistcoat pocket.");
    expect(scenes[0]!.prompts.promptWarnings ?? []).toEqual([]);
    expect(calls).toHaveLength(plain.calls.length);
    expect(executions.find((e) => e.artifact === `${scenes[0]!.id}.image_prompt`))
      .toMatchObject({ source: "hybrid", detail: expect.stringContaining("repaired=state_missing_in_prompt") });
  });

  it("keep the object's sentence when they are cut to length", async () => {
    const cut = await write({ camera: NAMED_CAMERA, budgets: WAREHOUSE_BUDGETS });
    expect(cut.scenes[0]!.prompts.endFramePrompt).not.toContain("brass key");
    const kept = await write({ camera: NAMED_CAMERA, budgets: WAREHOUSE_BUDGETS, states: true, project: { physicalChecks: "on" } });
    expect(framePromptBody(kept.scenes[0]!.prompts.endFramePrompt)).toContain(KEY_SENTENCE);
    expect(framePromptBody(kept.scenes[0]!.prompts.endFramePrompt)).toContain(NADIA_SENTENCE);
  });

  it("still report someone nobody describes: the state line does not say who they are", async () => {
    const { scenes } = await write({
      states: true, project: { physicalChecks: "on" }, camera: NAMED_CAMERA,
      edit: (text) => text.replace(NADIA_SENTENCE, ""),
    });
    expect(framePromptBody(scenes[0]!.prompts.endFramePrompt)).toContain("Nadia stands against the wooden post, held by handcuffs");
    expect(scenes[0]!.prompts.promptWarnings).toContain("end: person_undescribed");
  });

  it("never read as out of date because of the line", async () => {
    const { project, scenes } = await write({ edit: noKey, states: true, project: { physicalChecks: "on" } });
    const bible = warehouseBible(project);
    const timeline = wardrobeTimeline(project, scenes, [], bible);
    for (const scene of scenes) {
      const { startFramePrompt, endFramePrompt } = rebuiltPrompts(scene, [], timeline.get(scene.id), bible);
      expect([startFramePrompt, endFramePrompt]).toEqual([scene.prompts.startFramePrompt, scene.prompts.endFramePrompt]);
    }
  });

  it("get the line without a model too", async () => {
    const project = tracked();
    const drafts = warehouseDrafts(project).map((draft) => ({
      ...draft,
      visualDescription: "Nadia stands by a wooden post in a prop warehouse.",
      actionDescription: "Nadia stands still and Omar walks up to her.",
    }));
    const scenes = await attachScenePrompts(project, drafts, null, { budgets: WAREHOUSE_BUDGETS, states: warehouseStates(drafts) });
    expect(framePromptBody(scenes[0]!.prompts.endFramePrompt)).toContain("held by handcuffs fixed to the iron ring");
  });
});