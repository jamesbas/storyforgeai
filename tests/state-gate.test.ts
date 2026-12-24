import { describe, expect, it } from "vitest";
import {
  buildSceneCheckInput, quotableSources, ruleFindings, runQuickCheck, sceneCheckInputHash, sceneCheckSources,
  STATE_REVIEW_DIRECTIVE, verifiedFindings,
} from "@/lib/agents/scene-check";
import { storedPromptWarnings, storedSceneImageContext } from "@/lib/agents/prompt-validation";
import { sceneStateTimeline, type ResolvedState } from "@/lib/agents/scene-state";
import { stateIssues } from "@/lib/agents/state-gate";
import type { FrameState, SceneStates } from "@/lib/schemas/scene-state";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";
import { recordingProvider } from "@/tests/fixtures/concept-drift-bmw";
import {
  warehouseBible, warehouseDrafts, warehouseImageAnswers, warehouseProject, warehouseRecord,
} from "@/tests/fixtures/physics-warehouse";
import { cuffed, frame, hand, object, person, released, stateOf, warehouseStates } from "@/tests/fixtures/scene-state";

/** The rules about bodies and objects that a scene's recorded state can break (Phase 3). */

const resolved = (start: FrameState, end: FrameState, changes: ResolvedState["changes"] = []): ResolvedState => ({ start, end, changes });
const codes = (state: ResolvedState) => stateIssues(state).map((issue) => issue.code);

describe("restraint_lost", () => {
  const held = frame([person("Priya", { restraint: { state: "held", by: "harness", to: "rope" } })]);
  const free = frame([person("Priya", { restraint: released })]);

  it("is raised when someone held is free, or held by something else elsewhere, with no cause", () => {
    expect(codes(resolved(held, free))).toEqual(["restraint_lost"]);
    expect(codes(resolved(frame([person("Priya", { restraint: cuffed })]),
      frame([person("Priya", { restraint: { state: "held", by: "rope", to: "chair" } })])))).toEqual(["restraint_lost"]);
  });

  it("is not raised for a release the card shows, however it names the subject", () => {
    for (const subject of ["Priya", "her harness", "the rope"]) {
      expect(codes(resolved(held, free, [{ subject, change: "comes off", cause: "Tom unclips the rope" }]))).toEqual([]);
    }
  });

  it("is not raised when the end does not say, or calls the same cuffs something else", () => {
    expect(codes(resolved(held, frame([person("Priya")])))).toEqual([]);
    expect(codes(resolved(frame([person("Priya", { restraint: cuffed })]),
      frame([person("Priya", { restraint: { state: "held", by: "steel cuffs", to: "iron ring" } })])))).toEqual([]);
  });
});

describe("a cause that only describes the result", () => {
  const [ana, ben] = [person("Ana", { restraint: cuffed }), person("Ben")];
  const freed = frame([person("Ana", { restraint: released }), ben]);
  const phone = (holder: string) => frame([person("Ana"), ben], [object("phone", holder)]);

  it("does not explain a release or a handover", () => {
    expect(codes(resolved(frame([ana, ben]), freed,
      [{ subject: "Ana", change: "no longer cuffed", cause: "Ana stands at the far window with nothing on her wrists" }]))).toEqual(["restraint_lost"]);
    expect(codes(resolved(phone("Ben"), phone("Ana"),
      [{ subject: "phone", change: "passes to Ana", cause: "Ana reads the phone, which is in her right hand" }]))).toEqual(["object_moved"]);
  });

  it("gives any other verb the benefit of the doubt", () => {
    expect(codes(resolved(frame([ana, ben]), freed,
      [{ subject: "Ana", change: "freed", cause: "Ana shrugs the cuffs onto the floor" }]))).toEqual([]);
    expect(codes(resolved(phone("Ben"), phone("Ana"),
      [{ subject: "phone", change: "passes to Ana", cause: "Ana plucks the phone from Ben's jacket" }]))).toEqual([]);
  });
});

describe("object_moved", () => {
  const people = [person("Ana"), person("Ben")];
  const at = (holder: string, name = "brass key") => frame(people, [object(name, holder)]);

  it("is raised when the holder changes with nothing to move it", () => {
    expect(codes(resolved(at("Ana"), at("Ben")))).toEqual(["object_moved"]);
    expect(codes(resolved(at("nobody"), at("Ben")))).toEqual(["object_moved"]);
  });

  it("is not raised for a handover, an unstated holder, or something worn", () => {
    expect(codes(resolved(at("Ana"), at("Ben"), [{ subject: "Ben", change: "takes the key", cause: "Ana gives him the key" }]))).toEqual([]);
    expect(codes(resolved(at("Ana"), at("unstated")))).toEqual([]);
    expect(codes(resolved(at("Ana", "wool jacket"), at("Ben", "wool jacket")))).toEqual([]);
    expect(codes(resolved(at("Ana"), at("the table")))).toEqual([]);
  });

  it("lets what is in a container go with it, and still reports it when the container stays put", () => {
    const flask = frame(people, [object("tea", "Ana", "in the flask")]);
    const poured = frame(people, [object("tea", "Ben", "in the tin cup"), object("tin cup", "Ben")]);
    expect(codes(resolved(flask, poured, [{ subject: "tin cup", change: "passes to Ben", cause: "hands him the tin cup" }]))).toEqual([]);
    expect(codes(resolved(flask, poured))).toEqual(["object_moved"]);
  });
});

describe("hand_conflict", () => {
  it("is raised for something in a tied hand, or two things in one hand", () => {
    const tied = person("Ana", { leftHand: hand({ does: "bound" }), rightHand: hand({ does: "bound" }) });
    expect(codes(resolved(frame([tied], [object("phone", "Ana", "in her right hand")]), frame()))).toEqual(["hand_conflict"]);
    const full = person("Ana", { rightHand: hand({ does: "holds", target: "the lantern" }) });
    expect(codes(resolved(frame([full], [object("map", "Ana", "in her right hand"), object("lantern", "Ana", "in her right hand")]), frame())))
      .toEqual(["hand_conflict"]);
  });

  it("is not raised for a tied hand's pocketed key, or one thing in each hand", () => {
    const tied = person("Ana", { leftHand: hand({ does: "bound" }), rightHand: hand({ does: "bound" }) });
    expect(codes(resolved(frame([tied], [object("key", "Ana", "in her waistcoat pocket")]), frame()))).toEqual([]);
    const full = person("Ana", { rightHand: hand({ does: "holds", target: "the lantern" }) });
    expect(codes(resolved(frame([full], [object("map", "Ana", "in her left hand"), object("lantern", "Ana", "in her right hand")]), frame()))).toEqual([]);
  });
});

describe("which hand something is in", () => {
  const holding = (where: string) => frame(
    [person("Ana", { leftHand: hand({ does: "bound" }), rightHand: hand({ does: "free" }) })], [object("brass key", "Ana", where)]);
  it.each([["in left hand", true], ["in Ana's left hand", true], ["in her left hand", true], ["in right hand", false], ["in one hand", false]])(
    "reads %j the same whoever's hand it is said to be", (where, tied) => {
      expect(codes(resolved(holding(where), frame()))).toEqual(tied ? ["hand_conflict"] : []);
    });
});

describe("reach_mismatch", () => {
  const reaching = (target: string, over = {}) => person("Ana", {
    posture: "standing", rightHand: hand({ does: "reaches", target, height: "above_head" }), ...over,
  });

  it("is raised when hands overhead reach for something at the chest or below", () => {
    expect(codes(resolved(frame([reaching("brass key")], [object("brass key", "Ana", "in her chest pocket")]), frame())))
      .toEqual(["reach_mismatch"]);
    expect(codes(resolved(frame([reaching("her belt")]), frame()))).toEqual(["reach_mismatch"]);
  });

  it("is not raised for somebody else's pocket where they stand higher, and still is where they do not", () => {
    const pocket = (place: string) => codes(resolved(frame([reaching("Bo's chest pocket"), person("Bo", { place })]), frame()));
    expect(pocket("on the platform above her")).toEqual([]);
    expect(pocket("in front of her")).toEqual(["reach_mismatch"]);
  });

  it("is not raised for a high shelf, a lowered hand, or a body that is not upright", () => {
    expect(codes(resolved(frame([reaching("the lamp")], [object("lamp", "nobody", "on the shelf above the floor boards")]), frame()))).toEqual([]);
    expect(codes(resolved(frame([reaching("her belt", { rightHand: hand({ does: "reaches", target: "her belt", height: "waist" }) })]), frame()))).toEqual([]);
    expect(codes(resolved(frame([reaching("the floor", { posture: "hanging" })]), frame()))).toEqual([]);
  });
});

describe("state_seam_conflict", () => {
  const [first, second] = warehouseDrafts(warehouseProject());
  const across = (transitionIn: string, end: FrameState, start: FrameState, changes: ResolvedState["changes"] = []) => {
    const next = { ...second!, transitionIn };
    const states: SceneStates = { [first!.id]: stateOf(first!, { end }), [next.id]: stateOf(next, { start, changes }) };
    return codes(sceneStateTimeline(warehouseProject({ physicalChecks: "on" }), [first!, next], states).get(next.id)!);
  };
  const held = frame([person("Nadia", { posture: "standing", restraint: cuffed })], [object("brass key", "Nadia")]);

  it("is raised when a continuing card opens differently from how the last one ended", () => {
    expect(across("Continuous", held, frame([person("Nadia", { restraint: released })]))).toEqual(["state_seam_conflict"]);
    expect(across("Continuous", held, frame([person("Nadia", { posture: "lying" })]))).toEqual(["state_seam_conflict"]);
    expect(across("Continuous", held, frame([person("Nadia"), person("Omar")], [object("brass key", "Omar")]))).toEqual(["state_seam_conflict"]);
  });

  it("is not raised at a cut, for what the card leaves out, or for a change it explains", () => {
    expect(across("Cut to", held, frame([person("Nadia", { restraint: released })]))).toEqual([]);
    expect(across("Continuous", held, frame([person("Nadia", { posture: "leaning" })]))).toEqual([]);
    expect(across("Continuous", held, frame([person("Nadia", { restraint: released })]),
      [{ subject: "Nadia", change: "freed", cause: "Omar unlocks her" }])).toEqual([]);
  });
});

describe("saying each thing once", () => {
  const drafts = warehouseDrafts(warehouseProject());
  const [first, second] = drafts;
  const at = (states: SceneStates) => {
    const timeline = sceneStateTimeline(warehouseProject({ physicalChecks: "on" }), drafts, states);
    return drafts.map((draft) => codes(timeline.get(draft.id)!));
  };

  it("reports a carried pose in the scene it began in, and a release at the seam only there", () => {
    const reaching = frame([person("Omar", { posture: "standing", rightHand: hand({ does: "reaches", target: "his belt", height: "above_head" }) })]);
    expect(at({ [first!.id]: stateOf(first!, { end: reaching }), [second!.id]: stateOf(second!, { start: reaching, end: reaching }) }))
      .toEqual([["reach_mismatch"], []]);
    const free = frame([person("Nadia", { restraint: released })]);
    expect(at({ [first!.id]: stateOf(first!, { end: frame([person("Nadia", { restraint: cuffed })]) }), [second!.id]: stateOf(second!, { start: free, end: free }) }))
      .toEqual([[], ["state_seam_conflict"]]);
  });
});

describe("the Scene Check with a recorded state", () => {
  function record(physicalChecks?: "on" | "off", states?: (scenes: Scene[]) => SceneStates, style = "cinematic"): ProjectRecord {
    const project = warehouseProject({ physicalChecks, style });
    const answers = warehouseImageAnswers();
    const scenes = warehouseDrafts(project).map((draft, i): Scene => ({
      ...draft,
      prompts: {
        ...answers[i]!, videoPromptSegment: "Omar holds out his hands.", videoNegativePrompt: "", promptQualityChecklist: [],
      },
    }));
    return { ...warehouseRecord(project, scenes, warehouseBible(project)), sceneStates: states?.(scenes) };
  }
  const sources = (from: ProjectRecord, index = 0) => sceneCheckSources(from, from.storyboard!.scenes[index]!.id, [])!;
  const broken = (scenes: Scene[]): SceneStates => {
    const states = warehouseStates(scenes);
    const [first] = scenes;
    states[first!.id]!.end = frame([person("Nadia", { restraint: released })], [object("silver coin", "Nadia", "in her left hand")]);
    return states;
  };

  it("leaves every stored check current unless the project tracks state and has some", () => {
    const depths = ["quick", "deep", "keyframes"] as const;
    const hashes = (from: ProjectRecord) => depths.map((depth) => sceneCheckInputHash(buildSceneCheckInput(sources(from), depth)));
    const before = hashes(record());
    expect(hashes(record(undefined, warehouseStates))).toEqual(before);
    expect(hashes(record("on"))).toEqual(before);
    expect(hashes(record("on", warehouseStates, "surreal dream logic"))).toEqual(hashes(record(undefined, undefined, "surreal dream logic")));

    const after = hashes(record("on", warehouseStates));
    expect(after[0]).not.toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    // An edited state dates the look at the frames too (Phase 4), but only where it gives them something to show.
    expect(after[2]).not.toBe(before[2]);
    const nothingHeld = (scenes: Scene[]): SceneStates => Object.fromEntries(scenes.map((scene) =>
      [scene.id, stateOf(scene, { start: frame([person("Nadia")]), end: frame([person("Nadia")]) })]));
    expect(hashes(record("on", nothingHeld))[2]).toBe(before[2]);
  });

  it("reports what is wrong as advice, on the card and on the prompt, and never as an error", () => {
    const findings = ruleFindings(sources(record("on", broken)));
    const byCode = Object.fromEntries(findings.map((finding) => [finding.code, finding]));
    expect(byCode.restraint_lost).toMatchObject({ field: "card", severity: "warning", origin: "rule", category: "continuity" });
    expect(byCode.restraint_lost!.evidence[0]!.source).toBe("state");
    expect(byCode.state_missing_in_prompt).toMatchObject({ field: "endFramePrompt", severity: "warning" });
    expect(byCode.state_missing_in_prompt!.explanation).toContain("Nadia has the silver coin in her left hand");
    // Only an open error holds a render under "check first".
    expect(findings.filter((finding) => finding.severity === "error")).toEqual([]);
    expect(ruleFindings(sources(record(undefined, broken)))).toEqual(ruleFindings(sources(record())));
  });

  it("raises nothing about an opening carried in from the last scene", () => {
    const from = record("on", (scenes) => {
      const states = warehouseStates(scenes);
      states[scenes[0]!.id]!.end.objects.push(object("silver coin", "Nadia", "in her pocket"));
      return states;
    });
    expect(ruleFindings(sources(from, 1)).filter((finding) => finding.field === "startFramePrompt")).toEqual([]);
    const [, second] = from.storyboard!.scenes;
    const stored = storedPromptWarnings(second!, storedSceneImageContext(from.project, second!, [], from.storyboard!.visualBible,
      from.storyboard!.scenes, undefined, undefined, from.sceneStates));
    expect(stored.filter((warning) => warning.startsWith("start: state_missing_in_prompt"))).toEqual([]);
  });

  it("tells the reviewer about the state only when there is one, and lets it be quoted", async () => {
    const run = async (from: ProjectRecord) => {
      const { provider, calls } = recordingProvider({ scene_check: () => ({ findings: [] }) });
      await runQuickCheck({ input: buildSceneCheckInput(sources(from), "quick"), rules: [], provider, sceneId: "s1" });
      return calls[0]!;
    };
    const [plain, tracked] = [await run(record()), await run(record("on", warehouseStates))];
    expect(tracked.system).toBe(plain.system + STATE_REVIEW_DIRECTIVE);
    expect(plain.payload).not.toHaveProperty("state");
    expect(tracked.payload!.state).toMatchObject({ changes: [] });
    expect(quotableSources(buildSceneCheckInput(sources(record("on", warehouseStates)), "quick")).state).toContain("brass key: Nadia has it");
  });

  it("holds a model finding that rests on the state to a warning, and no other", () => {
    const input = buildSceneCheckInput(sources(record("on", warehouseStates)), "quick");
    const finding = (source: string, excerpt: string) => ({
      code: "state_contradicted", category: "continuity" as const, severity: "error" as const, certainty: "contradiction" as const,
      field: "endFramePrompt" as const, evidence: [{ source, excerpt }], explanation: "She is free.",
    });
    const { kept } = verifiedFindings([
      finding("state", "held by handcuffs fixed to the iron ring"), finding("card", "her wrists handcuffed to the iron ring"),
    ], input, "model");
    expect(kept.map((item) => item.severity)).toEqual(["warning", "error"]);
  });
});