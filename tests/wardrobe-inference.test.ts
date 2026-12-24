import { describe, expect, it } from "vitest";
import {
  foldWardrobeChanges,
  inferUndressChanges,
  mendInferredUndress,
  wardrobeContradictions,
  wardrobeTimeline,
} from "@/lib/agents/wardrobe";
import { castPromptSuffix } from "@/lib/agents/cast";
import type { Project } from "@/lib/schemas/project";
import type { Character } from "@/lib/schemas/character";
import type { SceneDraft } from "@/lib/schemas/storyboard";

/**
 * The storyboard model restated the opening outfit on scenes 1-4 and never
 * recorded the undressing, so the timeline said "lingerie" to the end while the
 * cards read "nude" from scene 11 on, and prompts carried both.
 */

const TLB: Character = {
  id: "c-1",
  name: "TLBr3f",
  description: "a middle-aged blonde woman with blue eyes",
  wardrobe: "matching black lace bra and panties",
} as Character;
const MAN: Character = {
  id: "c-2",
  name: "Daniel",
  description: "a tall man",
  wardrobe: "a grey suit",
} as Character;

const project = (wardrobeChanges: Project["wardrobeChanges"] = {}): Project =>
  ({ id: "p", wardrobeChanges, characterWardrobe: {} }) as Project;

function scene(n: number, over: Partial<SceneDraft> = {}) {
  return {
    id: `p-scene-${String(n).padStart(3, "0")}`,
    sceneNumber: n,
    title: `Segment ${n}`,
    sceneObjective: "",
    visualDescription: "A club stage.",
    actionDescription: "TLBr3f spins around the pole.",
    storyBeat: "She dances.",
    charactersPresent: ["TLBr3f"],
    ...over,
  } as Pick<
    SceneDraft,
    | "id" | "sceneNumber" | "title" | "sceneObjective" | "visualDescription" | "actionDescription"
    | "storyBeat" | "dialogue" | "continuityNotes" | "charactersPresent"
  >;
}

const nude = (n: number) =>
  scene(n, { actionDescription: "TLBr3f rises into a Carousel Spin, her nude body displayed." });

describe("inferring the undressing the storyboard left out", () => {
  const scenes = [scene(1), scene(2), scene(3), nude(4), scene(5), nude(6)];

  it("marks the first scene that states nudity, and the timeline carries it forward", () => {
    const inferred = inferUndressChanges(project(), scenes, [TLB]);
    expect(inferred.wardrobeChanges).toEqual({
      "p-scene-004": [{ characterId: "c-1", wardrobe: "nude", mode: "between", origin: "story" }],
    });
    const timeline = wardrobeTimeline(inferred, scenes, [TLB]);
    expect(timeline.get("p-scene-003")!.end["c-1"]).toBe("matching black lace bra and panties");
    expect(timeline.get("p-scene-004")!.start["c-1"]).toBe("nude");
    expect(timeline.get("p-scene-005")!.start["c-1"]).toBe("nude");
  });

  it("leaves the contradiction check nothing to flag afterwards", () => {
    const before = wardrobeContradictions(project(), scenes, [TLB]);
    expect(before.map((s) => s.sceneNumber)).toContain(6);
    const after = wardrobeContradictions(inferUndressChanges(project(), scenes, [TLB]), scenes, [TLB]);
    expect(after).toEqual([]);
  });

  it("does nothing when nobody is dressed or there is no cast", () => {
    expect(inferUndressChanges(project(), scenes, [])).toEqual(project());
    const already = project({ "p-scene-002": [{ characterId: "c-1", wardrobe: "nude", mode: "between" }] });
    expect(inferUndressChanges(already, scenes, [TLB])).toBe(already);
  });

  it("never overwrites a change on the scene, whoever made it", () => {
    const robed = project({
      "p-scene-004": [{ characterId: "c-1", wardrobe: "a hotel robe", mode: "within", origin: "story" }],
    });
    const result = inferUndressChanges(robed, scenes, [TLB]);
    expect(result.wardrobeChanges?.["p-scene-004"]).toEqual(robed.wardrobeChanges!["p-scene-004"]);
  });

  it("will not guess who is bare when two pinned characters are in the scene", () => {
    const crowded = [scene(1), nude(2)].map((s) => ({ ...s, charactersPresent: ["TLBr3f", "Daniel"] }));
    expect(inferUndressChanges(project(), crowded, [TLB, MAN]).wardrobeChanges).toEqual({});
  });

  it("ignores sex-act vocabulary that does not say anyone is unclothed", () => {
    const climax = [
      scene(1, { actionDescription: "TLBr3f reaches the climax of her routine, thrusting her hips." }),
    ];
    expect(inferUndressChanges(project(), climax, [TLB]).wardrobeChanges).toEqual({});
  });

  it("is rebuilt from the new cards when the storyboard is regenerated", () => {
    const first = inferUndressChanges(project(), scenes, [TLB]);
    const clothed = [scene(1), scene(2), scene(3), scene(4)];
    const refolded = foldWardrobeChanges(
      first, clothed.map((s) => ({ id: s.id, wardrobeChanges: [] })), [TLB],
    );
    expect(refolded.wardrobeChanges?.["p-scene-004"]).toBeUndefined();
    expect(inferUndressChanges(refolded, clothed, [TLB]).wardrobeChanges).toEqual({});
  });

  it("does not read a bare chest as nude, which would erase the rest of the outfit", () => {
    const topless = [
      scene(1, {
        visualDescription: "TLBr3f stands at the bar, topless in white shorts.",
        actionDescription: "Her bare chest catches the amber light.",
      }),
      scene(2, { actionDescription: "TLBr3f laughs, half-naked, at the bar." }),
    ];
    expect(inferUndressChanges(project(), topless, [TLB]).wardrobeChanges).toEqual({});
  });
});

/**
 * Live: a card pushed a dress up over the hips and kept it on, and the phrase
 * for what that left bare was read as the whole body. She was recorded as
 * undressed from there to the last of eighteen scenes, while every card and
 * prompt kept the dress.
 */
describe("a card that bares a part and keeps the clothes on", () => {
  const DRESSED = { ...TLB, wardrobe: "short black dress with thin straps, black lace briefs" } as Character;
  const MOVED = "short black dress still on her shoulders, its hem shoved up and bunched at her waist, black lace briefs hooked aside";
  const pushed = (action: string, changes: { character: string; newWardrobe: string; depictedOnScreen: boolean }[] = []) =>
    ({ ...scene(2, { actionDescription: action }), wardrobeChanges: changes });
  const HIKED = "He shoves the hem of her black dress up over her hips, her bare buttocks against the brick.";

  it.each([
    ["the dress is pushed up", HIKED, false],
    ["the words are of a part", "Her naked thighs show below the black dress.", false],
    ["she is bare beneath it", "She is naked under the black dress.", false],
    ["the dress comes off", "He pulls her black dress off and drops it, her bare buttocks against the brick.", true],
    ["nothing is said of any clothes", "She bends over the rail, her bare buttocks to the light.", true],
    ["it says so outright, whatever lies about", "She stands naked beside the black dress.", true],
    ["only the bar has a top", "She lies back on the bar top, her bare buttocks to the light.", true],
  ])("records her as undressed only where nothing stays on: %s", (_name, action, undressed) => {
    const inferred = inferUndressChanges(project(), [scene(1), pushed(action)], [{ ...DRESSED, wardrobe: `${DRESSED.wardrobe}, grey knit top` } as Character]);
    expect(Boolean(inferred.wardrobeChanges?.["p-scene-002"])).toBe(undressed);
  });

  it("records how the outfit has moved instead of taking it for the same one again", () => {
    const cards = [scene(1), pushed(HIKED, [{ character: "TLBr3f", newWardrobe: MOVED, depictedOnScreen: true }])];
    const folded = foldWardrobeChanges(project(), cards, [DRESSED]);
    expect(folded.wardrobeChanges?.["p-scene-002"]).toMatchObject([{ wardrobe: MOVED, mode: "within" }]);
  });

  describe("in a storyboard written before that was known", () => {
    const wrong = { characterId: "c-1", wardrobe: "nude", mode: "between" as const };
    const recorded = (origin?: "story") => project({ "p-scene-002": [{ ...wrong, ...(origin ? { origin } : {}) }] });
    const proposal = [{ character: "TLBr3f", newWardrobe: MOVED, depictedOnScreen: true }];

    it("takes the outfit the storyboard proposed, or leaves the one before it", () => {
      const mended = mendInferredUndress(recorded("story"), [scene(1), pushed(HIKED, proposal), scene(3)], [DRESSED]);
      expect(mended.wardrobeChanges?.["p-scene-002"]).toMatchObject([{ wardrobe: MOVED, origin: "story" }]);
      expect(mendInferredUndress(recorded("story"), [scene(1), pushed(HIKED), scene(3)], [DRESSED]).wardrobeChanges).toEqual({});
    });

    it("still undresses her at the later card that says so", () => {
      const mended = mendInferredUndress(recorded("story"), [scene(1), pushed(HIKED), scene(3), nude(4)], [DRESSED]);
      expect(Object.keys(mended.wardrobeChanges ?? {})).toEqual(["p-scene-004"]);
    });

    it.each([
      ["somebody typed it", recorded(), HIKED],
      ["the card says it outright", recorded("story"), "She stands naked beside the black dress."],
      ["the card says nothing of it", recorded("story"), "She slips into the bath."],
      ["the dress came off", recorded("story"), "He pulls her black dress off, her bare buttocks against the brick."],
    ])("leaves it where %s", (_name, before, action) => {
      expect(mendInferredUndress(before, [scene(1), pushed(action, proposal)], [DRESSED])).toBe(before);
    });
  });
});
describe("the undressed-scene check and a partial outfit", () => {
  const topless = [
    scene(1, { actionDescription: "A man pinches each of TLBr3f's nipples; she stays topless." }),
  ];
  const wearing = (outfit: string) =>
    ({ id: "p", wardrobeChanges: {}, characterWardrobe: { "c-1": outfit } }) as unknown as Project;

  it("leaves a topless scene alone when the outfit covers nothing above the waist", () => {
    expect(wardrobeContradictions(wearing("white shorts"), topless, [TLB])).toEqual([]);
  });

  it("still flags it when the outfit covers the chest", () => {
    expect(wardrobeContradictions(wearing("black lace bra and panties"), topless, [TLB]))
      .toHaveLength(1);
  });
});

describe("a model that restates the outfit it was already given", () => {
  const draft = (id: string, wardrobe: string) => ({
    id,
    wardrobeChanges: [{ character: "TLBr3f", newWardrobe: wardrobe, depictedOnScreen: false }],
  });

  it("is not recorded as a change, while a real difference still is", () => {
    const folded = foldWardrobeChanges(
      project(),
      [
        draft("p-scene-001", "matching black lace bra and panties with silver buckle garter"),
        draft("p-scene-002", "Matching black lace bra and panties with silver buckle garter."),
        draft("p-scene-003", "matching black lace bra and panties with silver buckle garter"),
        draft("p-scene-004", "a hotel robe"),
      ],
      [TLB],
    );
    expect(Object.keys(folded.wardrobeChanges ?? {}).sort()).toEqual(["p-scene-001", "p-scene-004"]);
  });

  it("does not record the pinned outfit as a change either", () => {
    const folded = foldWardrobeChanges(
      project(), [draft("p-scene-001", "Matching black lace bra and panties")], [TLB],
    );
    expect(folded.wardrobeChanges).toEqual({});
  });

  /**
   * Live: a "getting dressed" scene restated the project's outfit in fuller
   * words as an on-screen change, which lifted the same-clothes rule, and the
   * opening frame was written with her top not yet on.
   */
  it("recognises the same outfit in other words, even when depicted on screen", () => {
    const dressed = { ...TLB, wardrobe: "jeans and a white tank top" } as Character;
    const folded = foldWardrobeChanges(project(), [{
      id: "p-scene-001",
      wardrobeChanges: [{
        character: "TLBr3f",
        newWardrobe:
          "Fitted blue denim jeans buttoned closed under her belly, and a white thin-cotton jersey tank top " +
          "now pulled on with its straps over both shoulders \u2014 bare arms and belly uncovered above the waistband.",
        depictedOnScreen: true,
      }],
    }], [dressed]);
    expect(folded.wardrobeChanges).toEqual({});
  });

  it.each([
    ["a different colour", "jeans and a black tank top"],
    ["something added", "jeans, a white tank top and a denim jacket"],
    ["something uncovered", "jeans and a white tank top pulled down to her waist"],
  ])("still records %s", (_label, newWardrobe) => {
    const dressed = { ...TLB, wardrobe: "jeans and a white tank top" } as Character;
    const folded = foldWardrobeChanges(project(), [{
      id: "p-scene-001",
      wardrobeChanges: [{ character: "TLBr3f", newWardrobe, depictedOnScreen: true }],
    }], [dressed]);
    expect(folded.wardrobeChanges?.["p-scene-001"]).toHaveLength(1);
  });

  /**
   * Live: scene 10 pushed the bikini bottoms aside on her hips and scene 11
   * dropped them in her lap. The same garments were named and the same skin
   * described, so scene 11 was folded away and every later keyframe was told
   * the bottoms were still on.
   */
  it("records a garment coming off even when the sentence still names it", () => {
    const folded = foldWardrobeChanges(project(), [
      draft("p-scene-010", "Topless; the bikini top lying in her lap, and the blue bikini bottoms pushed sideways on her hips."),
      draft("p-scene-011", "Topless; the bikini top lying in her lap with the blue bikini bottoms pulled out from under her and dropped on top of it."),
      draft("p-scene-017", "Topless; the bikini top and the blue bikini bottoms both lying in a heap on the seat under her."),
    ], [TLB]);
    expect(Object.keys(folded.wardrobeChanges ?? {}).sort()).toEqual(["p-scene-010", "p-scene-011"]);
  });
});

describe("the cast sheet and a prompt that says the character is naked", () => {
  const frame = { faceVisible: true, tightShot: false };
  const dressed = { "c-1": "matching black lace bra and panties" };

  it("keeps the approved wardrobe rather than adopting the prompt's invented state", () => {
    const suffix = castPromptSuffix(
      [TLB], dressed, frame,
      "Medium wide shot. She is fully naked save for a single garter, gripping the pole.",
    );
    expect(suffix).not.toContain("completely naked");
    expect(suffix).toContain("black lace");
  });

  it("leaves a dressed character dressed when the body does not say otherwise", () => {
    const suffix = castPromptSuffix([TLB], dressed, frame, "Medium shot. She grips the pole.");
    expect(suffix).toContain("black lace bra and panties");
  });

  it("does not override either person's approved wardrobe from generated prose", () => {
    const suffix = castPromptSuffix(
      [TLB, MAN],
      { "c-1": "black lace lingerie", "c-2": "a grey suit" },
      frame,
      "Wide shot. TLBr3f is naked beside the pole. Daniel stands at the bar.",
    );
    expect(suffix).not.toContain("completely naked");
    expect(suffix).toContain("grey suit");
    expect(suffix).toContain("black lace lingerie");
  });
});
