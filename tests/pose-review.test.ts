import { describe, expect, it } from "vitest";
import {
  actionPoseOptions, applyEdits, cardPoseOptions, changesOnlyPose, editPrompt, promptPoseOptions, promptsFollowing, type FixableScene,
} from "@/lib/agents/pose-fix-agent";
import { cardPoseKey, poseConflicts, posesToReview } from "@/lib/agents/pose-review";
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

  const lift = { number: 2, kind: "impossible", statements: ["A crate floats at his shoulder", "nobody has hold of it"], why: "Nothing carries the crate." };
  const twoFaults = [board[0]!, card("b", `${KISS} A crate floats at his shoulder and nobody has hold of it.`), board[2]!];
  const found = (result: { reviews: Parameters<typeof poseConflicts>[2] }, scenes = twoFaults) =>
    poseConflicts(project, scenes, result.reviews, "b").map(({ why, sure }) => [why, sure]);

  it.each([
    ["each reading finds a different one, and neither is agreed", [{ conflicts: [conflict(2)] }, { conflicts: [lift] }, none], 3,
      [["Their mouths are far apart.", false], ["Nothing carries the crate.", false]]],
    ["a third reading confirms one of the two", [{ conflicts: [conflict(2)] }, { conflicts: [lift] }, { conflicts: [lift] }], 3, [["Nothing carries the crate.", false]]],
    ["both readings find both", [{ conflicts: [conflict(2), lift] }], 2, [["Their mouths are far apart.", true], ["Nothing carries the crate.", true]]],
  ])("agrees on a problem, not on a card: %s", async (_name, answers, readings, expected) => {
    const { result, count } = await review({ pose_cards: turns(...answers) }, twoFaults);
    expect(count("pose_cards")).toBe(readings);
    expect(found(result)).toEqual(expected);
  });

  it("does not call a card clean on claims that quote nothing in it", async () => {
    const invented = { ...conflict(2), statements: ["Carl floats", "Nina is made of glass"] };
    const { result } = await review({ pose_cards: () => ({ conflicts: [invented] }) });
    expect(poseConflicts(project, board, result.reviews, "b")).toEqual([]);
    expect(posesToReview(project, board, result.reviews).cards).toEqual([1]);
  });

  it("takes no claim about a card that rests wholly on another, or reaches back past a cut", async () => {
    const claim = (statements: string[]) => ({ pose_cards: () => ({ conflicts: [{ ...conflict(2), statements }] }) });
    const tied = "sits roped to the foot of the pole";
    expect(found((await review(claim([tied, "cannot rise"]))).result, board)).toEqual([]);
    expect(found((await review(claim([tied, "Nina kisses him on the mouth"]))).result, board)).toHaveLength(1);
    const cut = [board[0]!, { ...board[1]!, transitionIn: "Hard cut" }, board[2]!];
    expect(found((await review(claim([tied, "Nina kisses him on the mouth"]), cut)).result, cut)).toEqual([]);
  });

  it("reads what a card says we see beside what happens in it, and again when that or who is in it changes", async () => {
    const wall = card("b", "Carl stands behind Nina and ties her apron.", { visualDescription: "Nina's back is flat to the wall.", transitionIn: "Hard cut" });
    const { result, calls } = await review({
      pose_cards: () => ({ conflicts: [{ number: 1, kind: "impossible", statements: ["Nina's back is flat to the wall", "Carl stands behind Nina"], why: "No room." }] }),
    }, [wall]);
    expect(calls[0]!.payload!.cards).toMatchObject([{ visual: "Nina's back is flat to the wall." }]);
    expect(poseConflicts(project, [wall], result.reviews, "b")).toHaveLength(1);
    for (const changed of [{ visualDescription: "Nina is out in the yard." }, { frameVisibility: { start: ["Nina"], end: ["Nina"] } }]) {
      expect(posesToReview(project, [{ ...wall, ...changed }], result.reviews).cards).toEqual([0]);
    }
  });

  it("keeps a review made before 3.67, which had less of the card in its key, until the card changes", () => {
    const one = card("b", KISS, { visualDescription: "A yard." });
    // As it was keyed then: title, beat and action alone.
    const old = "1s-tsv5z5";
    expect(cardPoseKey(project, [one], 0)).not.toBe(old);
    const reviews = { b: { card: { key: old, conflicts: [] } } };
    expect(posesToReview(project, [one], reviews).cards).toEqual([]);
    expect(posesToReview(project, [{ ...one, actionDescription: "Carl waves." }], reviews).cards).toEqual([0]);
  });

  it("answers for its own opening after a cut, even where the last scene ends on the same words", async () => {
    const shared = `Wide shot. ${KISS}`;
    const scenes = [
      { ...board[0]!, prompts: { startFramePrompt: "Nina sits.", endFramePrompt: shared } },
      { ...board[1]!, transitionIn: "Hard cut", prompts: { startFramePrompt: shared, endFramePrompt: "Carl waves." } },
    ];
    const model = recordingProvider({ pose_cards: () => none, pose_prompts: (payload) => ({ conflicts: (payload!.frames as { number: number; prompt: string }[]).filter((f) => f.prompt === shared).map((f) => conflict(f.number)) }) });
    const result = await ensurePoseReviews(project, scenes as never, {}, model.provider, { only: new Set(["b"]) });
    expect(poseConflicts(project, scenes as never, result!.reviews, "b")).toMatchObject([{ where: "start" }]);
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

describe("reading a scene as it plays", () => {
  const CLIP = "Nina kisses him on the mouth. Then Carl walks up to her.";
  const played = (prompts: Record<string, string> = {}, extra: Partial<FixableScene> = {}) => ({
    ...card("b", "Carl walks up to Nina and she kisses him.", { transitionIn: "Hard cut", ...extra }),
    prompts: { startFramePrompt: "Nina sits. Carl is at the gate.", endFramePrompt: "Nina kisses Carl.", videoPromptSegment: CLIP, ...prompts },
  });
  const late = (over = {}) => ({ conflicts: [{ number: 1, in: "clip", kind: "order", statements: ["Nina kisses him on the mouth", "Then Carl walks up to her"], why: "He is not there yet.", ...over }] });
  const read = async (scene: ReturnType<typeof played>, answer: unknown = late(), settings = project) => {
    const model = recordingProvider({ pose_cards: () => none, pose_prompts: () => none, pose_action: () => answer });
    const result = await ensurePoseReviews(settings, [scene], {}, model.provider);
    return { reviews: result!.reviews, sent: model.calls.find((call) => call.agent === "pose_action")?.payload?.scenes as Record<string, string>[] | undefined };
  };

  it("sends the card with everything the scene renders from, and says which text has to change", async () => {
    const { reviews, sent } = await read(played({ endFrameEditPrompt: "Edit the supplied reference frame. Carl is beside her." }));
    expect(sent).toEqual([{
      number: 1, card: "Carl walks up to Nina and she kisses him.", opening: "Nina sits. Carl is at the gate.", closing: "Nina kisses Carl.",
      edit: "Edit the supplied reference frame. Carl is beside her.", clip: CLIP,
    }]);
    expect(poseConflicts(project, [played({ endFrameEditPrompt: "Edit the supplied reference frame. Carl is beside her." })], reviews, "b"))
      .toMatchObject([{ code: "action_order", where: "clip", sure: true }]);
  });

  it("puts a finding on the text whose words it quotes, whatever the answer called it", async () => {
    const { reviews } = await read(played(), late({ in: "edit", kind: "who" }));
    expect(poseConflicts(project, [played()], reviews, "b")).toMatchObject([{ code: "action_who", where: "clip" }]);
  });

  it("is read again on its own when only the clip changes", async () => {
    const { reviews } = await read(played());
    const next = played({ videoPromptSegment: "Carl walks up. Nina kisses him." });
    expect(posesToReview(project, [next], reviews)).toEqual({ cards: [], prompts: [], actions: [0] });
  });

  it.each([
    ["a clip nobody renders", played({ videoPromptFamily: "deferred" }), project, false],
    ["a project that renders no clips", played(), { ...project, generationMode: "keyframes_only" as const }, false],
    ["one person in two stills and nothing between them", played({ videoPromptSegment: "" }, { frameVisibility: { start: ["Nina"], end: ["Nina"] } }), project, undefined],
  ])("leaves out %s", async (_name, scene, settings, clip) => {
    const { sent } = await read(scene as never, none, settings as never);
    expect(clip === undefined ? sent : sent && "clip" in sent[0]!).toBe(clip);
  });

  it("offers a way that passes the same reading and keeps every spoken line", async () => {
    const spoken = played({ videoPromptSegment: `${CLIP} Carl says, "Hold still."` });
    const option = (label: string, ...edits: [string, string][]) => ({ label, edits: edits.map(([find, replace]) => ({ find, replace })) });
    const model = recordingProvider({
      pose_action_fix: () => ({ options: [
        option("He is quiet", ['Carl says, "Hold still."', "Carl says nothing."]),
        option("Still late", ["Nina kisses him on the mouth.", "Nina kisses him on the mouth quickly."]),
        option("He walks up first", ["Nina kisses him on the mouth.", "Carl walks up to her."], ["Then Carl walks up to her.", "Then Nina kisses him."]),
      ] }),
      pose_action: (payload) => /quickly/.test(JSON.stringify(payload)) ? late({ statements: ["Nina kisses him on the mouth quickly", "Then Carl walks up to her"] }) : none,
    });
    const options = await actionPoseOptions(poseCaller(model.provider), project, spoken, "clip", "He is not there yet.");
    expect(options).toEqual([{ label: "He walks up first", after: 'Carl walks up to her. Then Nina kisses him. Carl says, "Hold still."' }]);
    expect(model.calls[0]!.payload).toMatchObject({ wrong: "clip", scene: { clip: spoken.prompts.videoPromptSegment } });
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
    ["a waistband is lowered", "pose", "Her jeans are on.", "Her jeans are on, the waistband lowered to her hips.", false],
    ["her top is lifted", "pose", "Nina wears a top.", "Nina lifts her top to her ribs.", false],
    ["he lowers himself onto a blanket", "pose", "Carl stands by the blanket.", "Carl lowers himself onto the blanket.", true],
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

  it("does not hold a way out of one problem to another already on record", async () => {
    const other = { code: "pose_impossible" as const, where: "card" as const, statements: ["Nina kisses him on the mouth", "a flag hangs straight out"], why: "There is no wind." };
    const scenes = [board[0]!, card("b", `${KISS} In still air a flag hangs straight out.`), board[2]!];
    const model = recordingProvider({
      pose_card_fix: () => ({ options: [option("He kneels", "Carl kneels beside her.")] }), pose_story: () => KEPT,
      pose_cards: () => ({ conflicts: [{ number: 2, kind: "impossible", statements: other.statements, why: other.why }] }),
    });
    const search = (known: typeof other[]) => cardPoseOptions(poseCaller(model.provider), project, scenes, 1, "Too far apart.", { upTo: "none", known });
    expect(await search([])).toHaveLength(0);
    expect(await search([other])).toHaveLength(1);
  });

  it("does not believe that nothing has to follow while the closing picture still says the old pose", async () => {
    const [before, after] = ["Carl stands upright beside her. Nina waves.", "Carl kneels low beside her. Nina waves."];
    const follow = async (prompts: Record<string, string>, ...answers: unknown[]) => {
      const model = recordingProvider({ pose_follow: turns(...answers) });
      return { out: await promptsFollowing(poseCaller(model.provider), before, after, prompts), calls: model.calls.length };
    };
    const nothing = { edits: [] };
    expect(await follow({ endFramePrompt: before }, nothing)).toEqual({ out: null, calls: 2 });
    expect((await follow({ endFramePrompt: before }, nothing, { edits: [{ field: "endFramePrompt", find: "Carl stands upright beside her.", replace: "Carl kneels low beside her." }] })).out)
      .toEqual({ endFramePrompt: after });
    // An opening may still show it, and so may a clip that begins there, once that has been asked twice.
    expect(await follow({ startFramePrompt: before }, nothing)).toEqual({ out: {}, calls: 1 });
    expect(await follow({ videoPromptSegment: before }, nothing)).toEqual({ out: {}, calls: 2 });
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
