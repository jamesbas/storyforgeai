import { describe, expect, it } from "vitest";
import { applyEdits, cardPoseOptions, changesOnlyPose, editPrompt, promptPoseOptions, type FixableScene } from "@/lib/agents/pose-fix-agent";
import { poseConflicts, posesToReview } from "@/lib/agents/pose-review";
import { ensurePoseReviews, isQuoted, poseCaller } from "@/lib/agents/pose-review-agent";
import { recordingProvider, type AgentLabel } from "@/tests/fixtures/concept-drift-bmw";

/** Whether bodies could do what cards and prompts say, and the ways out when they could not. */

const project = { physicalChecks: "on" as const, style: "cinematic", sceneContinuity: "reuse_end_frame" as const };
const card = (id: string, action: string, extra: Partial<FixableScene> = {}): FixableScene => ({
  id, title: id, storyBeat: "", visualDescription: "", actionDescription: action, transitionIn: "Continuous", ...extra,
});
const TIED = "Nina sits roped to the foot of the pole and cannot rise.";
const KISS = "Carl stands upright beside her. Nina kisses him on the mouth.";
const board = [card("a", TIED), card("b", KISS), card("c", "A guard calls from the gate.")];

type Payload = Record<string, unknown> | undefined;
type Answers = Partial<Record<AgentLabel, (payload: Payload) => unknown>>;
const conflict = (number: number, kind = "impossible") => ({
  number, kind, statements: ["Carl stands upright beside her", "Nina kisses him on the mouth"], why: "Their mouths are far apart.",
});
/** One answer for each reading in turn. */
const turns = (...answers: unknown[]) => { let i = 0; return () => answers[Math.min(i++, answers.length - 1)]; };
const none = { conflicts: [] };
const KEPT = { place: false, held: false, covered: false, who: false, outcome: false, against: false, note: "" };
const review = async (answers: Answers, scenes = board, stored = {}) => {
  const model = recordingProvider(answers);
  const result = await ensurePoseReviews(project, scenes, stored, model.provider);
  return { result: result!, count: (agent: AgentLabel) => model.calls.filter((call) => call.agent === agent).length, calls: model.calls };
};

describe("reviewing poses", () => {
  it.each([
    ["two readings agree", turns({ conflicts: [conflict(2)] }), 2, true],
    ["the third settles a disagreement for it", turns({ conflicts: [conflict(2)] }, none, { conflicts: [conflict(2)] }), 3, true],
    ["the third settles a disagreement against it", turns({ conflicts: [conflict(2)] }, none, none), 3, false],
  ])("reports a pose when %s", async (_name, pose_cards, readings, reported) => {
    const { result, count } = await review({ pose_cards });
    expect(count("pose_cards")).toBe(readings);
    // Only what the first two both found may be corrected unasked.
    expect(poseConflicts(project, board, result.reviews, "b").map((found) => found.sure)).toEqual(reported ? [readings === 2] : []);
    expect(posesToReview(project, board, result.reviews).cards).toEqual([]);
  });

  it("leaves unread what it could not read or agree on, rather than calling it clean", async () => {
    const nothing = await review({});
    expect(nothing.result.fresh).toBe(false);
    expect(posesToReview(project, board, nothing.result.reviews).cards).toEqual([0, 1, 2]);
    // Two usable readings that differ, and a third that never came.
    const split = await review({ pose_cards: turns({ conflicts: [conflict(2)] }, none, "no", "no") });
    expect(posesToReview(project, board, split.result.reviews).cards).toEqual([1]);
  });

  it("holds a claim to words that are there", () => {
    expect(isQuoted(KISS, ["Carl stands upright", "Nina kisses him"])).toBe(true);
    expect(isQuoted(KISS, ["Carl stands upright", "Carl kneels"])).toBe(false);
    expect(isQuoted(KISS, ["Carl stands upright beside her. Nina kisses him"])).toBe(true);
  });

  it("reads a card again when one it carries on from changes, up to the cut before it", async () => {
    const { result } = await review({ pose_cards: () => none });
    const freed = [card("a", "Carl unties Nina."), board[1]!, board[2]!];
    expect(posesToReview(project, freed, result.reviews).cards).toEqual([0, 1, 2]);
    const cut = [board[0]!, { ...board[1]!, transitionIn: "Hard cut" }, board[2]!];
    const read = (await review({ pose_cards: () => none }, cut)).result;
    expect(posesToReview(project, [freed[0]!, cut[1]!, cut[2]!], read.reviews).cards).toEqual([0]);
  });

  it("sends the cards before as context and takes no finding about them", async () => {
    const { result } = await review({ pose_cards: () => none });
    const edited = [board[0]!, board[1]!, card("c", "Nina kisses him on the mouth again.")];
    const again = await review({ pose_cards: () => ({ conflicts: [conflict(2)] }) }, edited, result.reviews);
    const sent = again.calls[0]!.payload!.cards as { number: number }[];
    expect(sent.map(({ number }) => number)).toEqual([1, 2, 3]);
    expect(poseConflicts(project, edited, again.result.reviews, "b")).toEqual([]);
  });

  it("reads a picture two scenes share once, and leaves it to the scene that ends on it", async () => {
    const shared = `Wide shot. ${KISS}`;
    const scenes = [
      { ...board[0]!, prompts: { startFramePrompt: "Nina sits.", endFramePrompt: shared } },
      { ...board[1]!, prompts: { startFramePrompt: shared, endFramePrompt: "Carl waves." } },
    ];
    const { result, calls } = await review({
      pose_cards: () => none,
      pose_prompts: (payload) => ({ conflicts: (payload!.frames as { number: number; prompt: string }[]).filter((f) => f.prompt === shared).map((f) => conflict(f.number, "pose_missing")) }),
    }, scenes as never);
    expect(calls.find((call) => call.agent === "pose_prompts")!.payload!.frames).toHaveLength(3);
    expect(poseConflicts(project, scenes, result.reviews, "a")).toMatchObject([{ code: "pose_missing", where: "end" }]);
    expect(poseConflicts(project, scenes, result.reviews, "b")).toEqual([]);
  });

  it("reads what a prompt says bodies do, and not the cast and wardrobe StoryForge adds after it", async () => {
    const frame = `Wide shot. ${KISS}`;
    const scenes = [{ ...board[1]!, prompts: { startFramePrompt: "Nina sits.", endFramePrompt: `${frame} Wardrobe continuity — Carl wears nothing.` } }];
    const { calls } = await review({ pose_cards: () => none, pose_prompts: () => none }, scenes as never);
    const sent = calls.find((call) => call.agent === "pose_prompts")!.payload!.frames as { prompt: string }[];
    expect(sent.map(({ prompt }) => prompt)).toEqual(["Nina sits.", frame]);
  });

  it.each([["the checks are off", { ...project, physicalChecks: "off" as const }], ["bodies need not obey physics", { ...project, style: "anime" }]])(
    "asks nobody where %s", async (_name, other) => {
      const model = recordingProvider({ pose_cards: () => none });
      expect(await ensurePoseReviews(other, board, undefined, model.provider)).toBeUndefined();
      expect(model.calls).toHaveLength(0);
    });
});

describe("correcting poses", () => {
  it.each([
    ["he kneels", "pose", "Carl stands beside her.", "Carl kneels beside her, his face level with hers.", true],
    ["she is held up", "pose", "Nina lies in the air.", "Nina lies in the air, held up by both Carl's hands.", true],
    ["he bends until they are level", "pose", "Carl stands by Nina.", "Carl bends low until his face is level with Nina's.", true],
    ["his free hand and an open palm", "pose", "Carl holds Nina.", "Carl holds Nina with his free hand, his open palm under her back.", true],
    ["he pushes himself up", "pose", "Carl sits by Nina.", "Carl pushes himself up and slides down beside Nina, bare feet on the floor.", true],
    ["the rope goes slack", "pose", "Nina sits, the rope tight.", "Nina stands, the rope slack.", false],
    ["she lifts her veil", "pose", "Nina eats behind the veil.", "Nina lifts the mesh veil and eats.", false],
    ["she breaks loose", "pose", "Nina sits.", "Nina breaks loose and stands.", false],
    ["his shirt is open", "pose", "Nina puts her hand on his chest.", "Nina puts her hand on his chest, his shirt pulled open.", false],
    ["the model calls untying a pose", "pose", "Nina sits roped to the pole.", "Nina, untied, stands by the pole.", false],
    ["a coat is opened", "pose", "Carl listens to her heart.", "Carl unzips her coat and listens to her heart.", false],
    ["the act is called off", "pose", "Nina kisses Carl.", "Nina leans up and stops short of Carl.", false],
    ["the model says it is more than a pose", "opened", "Carl stands.", "Carl kneels.", false],
    ["somebody is gone", "pose", "Carl stands beside Nina.", "Nina sits alone.", false],
  ])("may be made without asking only where a pose changes: %s", (_name, kind, before, after, obvious) => {
    expect(changesOnlyPose(kind as never, before, after, ["Carl", "Nina"])).toBe(obvious);
  });

  it("replaces whole sentences found exactly once, and nothing else", () => {
    expect(applyEdits("One. Two. Three.", [{ find: "Two.", replace: "2." }])).toBe("One. 2. Three.");
    expect(applyEdits("One. Two. Two.", [{ find: "Two.", replace: "2." }])).toBeNull();
    expect(applyEdits("One.", [{ find: "Two.", replace: "2." }])).toBeNull();
    const json = '{"description": "Carl stands."}';
    expect(editPrompt(json, [{ find: "Carl stands.", replace: 'Carl "kneels".' }])).toBeNull();
    expect(editPrompt(json, [{ find: "Carl stands.", replace: "Carl kneels." }])).toBe('{"description": "Carl kneels."}');
  });

  const edits = (replace: string, number = 2) => [{ number, field: "action", find: "Carl stands upright beside her.", replace }];
  const option = (label: string, replace: string, kind = "pose") => ({ label, why: "", kind, edits: edits(replace) });

  it("offers only ways that pass the review, and tells the second try what failed", async () => {
    const model = recordingProvider({
      pose_card_fix: turns(
        { options: [option("He leans", "Carl leans a little beside her.")] },
        { options: [option("He kneels", "Carl kneels beside her.")] },
      ),
      pose_cards: (payload) => ({
        conflicts: JSON.stringify(payload).includes("leans") ? [{ ...conflict(2), statements: ["Carl leans a little beside her", "Nina kisses him on the mouth"] }] : [],
      }),
      pose_story: () => KEPT,
    });
    const options = await cardPoseOptions(poseCaller(model.provider), project, board, 1, "Too far apart.");
    expect(options).toMatchObject([{ label: "He kneels", consent: "none", changes: [{ index: 1, field: "actionDescription", after: "Carl kneels beside her. Nina kisses him on the mouth." }] }]);
    expect(model.calls.filter((call) => call.agent === "pose_card_fix")[1]!.payload!.failed).toMatchObject([{ label: "He leans" }]);
  });

  it("never changes an earlier card", async () => {
    const model = recordingProvider({
      pose_card_fix: () => ({ options: [{ label: "Untied sooner", why: "", kind: "opened", edits: [{ number: 1, field: "action", find: TIED, replace: "Nina stands." }, ...edits("Carl waits beside her.")] }] }),
      pose_cards: () => none, pose_story: () => KEPT,
    });
    expect(await cardPoseOptions(poseCaller(model.provider), project, board, 1, "Too far apart.")).toEqual([]);
  });

  it.each([
    ["only a pose changes", "pose", "Carl kneels beside her.", {}, "none", undefined],
    ["somebody is moved", "pose", "Carl kneels in front of the pole.", { place: true }, "small", "moves somebody"],
    ["something is opened, whatever the model calls it", "pose", "Carl unbuckles his brace and bends to her.", {}, "small", "unties, opens or moves something"],
    ["something is opened and somebody else acts", "opened", "Carl unbuckles his brace and waits for her.", { covered: true, who: true }, "story", "opens or moves clothing or a cover, changes who does it"],
    ["the act is called off", "pose", "Carl leans down and stops short of her.", {}, "story", "changes who is there or what happens"],
    ["the model says it is something else", "other", "Carl kneels beside her.", {}, "story", "changes who does it, the camera or what happens"],
  ])("says what agreement a way needs when %s", async (_name, kind, replace, story, consent, says) => {
    const model = recordingProvider({ pose_card_fix: () => ({ options: [option("One way", replace, kind)] }), pose_cards: () => none, pose_story: () => ({ ...KEPT, ...story }) });
    const [found] = await cardPoseOptions(poseCaller(model.provider), project, board, 1, "Too far apart.", { upTo: "none" });
    expect(found).toMatchObject({ consent });
    expect(found!.story).toBe(says);
  });

  it("still looks at a way that unties somebody where that may be made, after one that changes the story", async () => {
    const model = recordingProvider({
      pose_card_fix: () => ({ options: [option("He leaves", "Carl kneels, then walks off."), option("He unbuckles his brace", "Carl unbuckles his brace and bends to her.", "opened")] }),
      pose_cards: () => none, pose_story: (payload) => ({ ...KEPT, outcome: JSON.stringify(payload).includes("walks off") }),
    });
    const found = await cardPoseOptions(poseCaller(model.provider), project, board, 1, "Too far apart.", { upTo: "small" });
    expect(found.map(({ label, consent }) => [label, consent])).toEqual([["He leaves", "story"], ["He unbuckles his brace", "small"]]);
  });

  it("refuses a way only when a second reading finds a fault in it too", async () => {
    const fault = { conflicts: [{ ...conflict(2), statements: ["Carl kneels beside her", "Nina kisses him on the mouth"] }] };
    const search = async (...readings: unknown[]) => {
      const model = recordingProvider({ pose_card_fix: () => ({ options: [option("He kneels", "Carl kneels beside her.")] }), pose_cards: turns(...readings), pose_story: () => KEPT });
      return cardPoseOptions(poseCaller(model.provider), project, board, 1, "Too far apart.", { upTo: "none" });
    };
    expect(await search(fault, none)).toHaveLength(1);
    expect(await search(fault)).toHaveLength(0);
    expect(await search("no")).toHaveLength(0);
  });

  it.each([
    ["the contact is still to come", "Carl kneels beside her, their faces level but not touching.", "none", undefined],
    ["its wording goes and nothing touches", "Carl kneels beside her, his face level with hers.", "none", undefined],
    ["the start already shows the contact", "Carl kneels beside her, his lips on hers.", "story", "makes the contact sooner"],
    ["the camera is turned", "Carl kneels beside her, their faces level but not touching.", "story", "moves the camera"],
  ])("asks about a prompt correction the model calls a pose only where it is more: %s", async (_name, replace, consent, says) => {
    const [framing, pose] = ["Medium shot, eye level, profile from the left.", "Carl stands beside her, their faces close but not touching."];
    const edits = [{ find: pose, replace }, ...(says === "moves the camera" ? [{ find: framing, replace: "Medium shot, eye level, from the right." }] : [])];
    const model = recordingProvider({ pose_prompt_fix: () => ({ options: [{ label: "One way", kind: "pose", edits }] }), pose_story: () => KEPT, pose_prompts: () => none });
    const [found] = await promptPoseOptions(poseCaller(model.provider), `${framing} ${pose}`, "Too far apart.", { frame: "start", card: KISS }, ["Carl"], { upTo: "small" });
    expect(found).toMatchObject({ consent });
    expect(found!.story).toBe(says);
  });

  it("does not hold a prompt correction to a fault it never touched", async () => {
    const prompt = "A flag hangs in still air, straight out. Carl stands upright beside her. Nina kisses him on the mouth.";
    const model = recordingProvider({
      pose_prompt_fix: () => ({ options: [{ label: "He kneels", kind: "pose", edits: [{ find: "Carl stands upright beside her.", replace: "Carl kneels beside her, his face level with hers." }] }] }),
      pose_story: () => KEPT,
      pose_prompts: () => ({ conflicts: [{ number: 1, kind: "impossible", statements: ["A flag hangs in still air, straight out"], why: "No wind." }, { number: 1, kind: "impossible", statements: ["A flag hangs", "straight out"], why: "No wind." }] }),
    });
    const options = await promptPoseOptions(poseCaller(model.provider), prompt, "Too far apart.", { frame: "end", card: KISS, opening: "Wide shot. Carl is nearer the camera." }, ["Carl"], { upTo: "none" });
    expect(model.calls[0]!.payload).toMatchObject({ card: KISS, frame: "end", opening: "Wide shot. Carl is nearer the camera." });
    expect(options)
      .toMatchObject([{ label: "He kneels", after: expect.stringContaining("A flag hangs in still air, straight out. Carl kneels") }]);
  });
});
