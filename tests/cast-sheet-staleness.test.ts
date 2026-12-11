import { describe, expect, it } from "vitest";
import { rebuiltPrompts, sheetIsStale } from "@/lib/agents/cast-sheet";
import { wardrobeTimeline } from "@/lib/agents/wardrobe";
import type { Character } from "@/lib/schemas/character";
import type { Project } from "@/lib/schemas/project";
import type { Scene } from "@/lib/schemas/storyboard";

const MARA = {
  id: "c1",
  name: "Mara",
  description: "A 52-year-old woman.",
  wardrobe: "a black silk slip",
  referenceImagePaths: [],
} as unknown as Character;

const scene = (id: string, sceneNumber: number, tail: string) =>
  ({
    id,
    projectId: "p1",
    sceneNumber,
    title: `Scene ${sceneNumber}`,
    subjectFaceVisible: true,
    charactersPresent: ["Mara"],
    frameVisibility: { start: ["Mara"], end: ["Mara"] },
    prompts: {
      startFramePrompt: `A room.${tail}`,
      endFramePrompt: `A room.${tail}`,
      videoPromptSegment: "She moves. The start frame fixes how Mara looks.",
      imageNegativePrompt: "",
      videoNegativePrompt: "",
    },
  }) as unknown as Scene;

const SHEET =
  " Character continuity — Mara: A 52-year-old woman. Wearing exactly: a black silk slip.";

const project = (wardrobeChanges?: Project["wardrobeChanges"]) =>
  ({ id: "p1", characterWardrobe: { c1: "a black silk slip" }, wardrobeChanges }) as unknown as Project;

describe("cast sheet staleness", () => {
  /**
   * Krea drew "her face and its mirror reflection" as a second woman in the
   * room. The rebuild is how an existing storyboard picks up the clause, so it
   * has to arrive once and then settle.
   */
  it("states a mirror reflection is the person, once, after the headcount", () => {
    const body =
      "Medium shot. Mara stands at the sink, her face and its mirror reflection in the upper third. " +
      "Exactly one person is in frame. Soft light.";
    const s = scene("s1", 1, "");
    const mirrored = { ...s, prompts: { ...s.prompts, startFramePrompt: body } } as Scene;
    const timeline = wardrobeTimeline(project(), [mirrored], [MARA]);

    const once = rebuiltPrompts(mirrored, [MARA], timeline.get("s1")).startFramePrompt;
    expect(once).toContain(
      "Exactly one person is in frame. The mirror shows Mara's own reflection, mirror-reversed inside " +
      "the glass and bounded by the mirror's frame, with the same face, hair and clothing as Mara. Soft light.",
    );
    const settled = { ...mirrored, prompts: { ...mirrored.prompts, ...rebuiltPrompts(mirrored, [MARA], timeline.get("s1")) } } as Scene;
    expect(sheetIsStale(settled, [MARA], timeline.get("s1"))).toBe(false);
  });

  it("adds nothing for a mirror with no one's reflection in it", () => {
    const s = scene("s1", 1, "");
    const plain = {
      ...s,
      prompts: { ...s.prompts, startFramePrompt: "Mara stands below the mirror cabinet. Exactly one person is in frame." },
    } as Scene;
    expect(rebuiltPrompts(plain, [MARA], undefined).startFramePrompt).not.toContain("reflection");
  });

  it("is not stale when the appended text already matches", () => {
    const s = scene("s1", 1, SHEET);
    const timeline = wardrobeTimeline(project(), [s], [MARA]);
    const settled = {
      ...s,
      prompts: { ...s.prompts, ...rebuiltPrompts(s, [MARA], timeline.get("s1")) },
    } as Scene;
    expect(sheetIsStale(settled, [MARA], timeline.get("s1"))).toBe(false);
  });

  /**
   * The case the screen used to miss entirely: setting a costume change leaves
   * the stored prompt saying the old outfit, and the render reads the stored
   * prompt.
   */
  it("goes stale once a costume change is set for the scene", () => {
    const s = scene("s1", 1, SHEET);
    const changed = project({ s1: [{ characterId: "c1", wardrobe: "nude", mode: "between" }] });
    const timeline = wardrobeTimeline(changed, [s], [MARA]);

    expect(sheetIsStale(s, [MARA], timeline.get("s1"))).toBe(true);
    expect(rebuiltPrompts(s, [MARA], timeline.get("s1")).endFramePrompt).toContain(
      "completely naked with no clothing.",
    );
  });

  it("carries a change forward to later scenes", () => {
    const scenes = [scene("s1", 1, SHEET), scene("s2", 2, SHEET)];
    const changed = project({ s1: [{ characterId: "c1", wardrobe: "nude", mode: "between" }] });
    const timeline = wardrobeTimeline(changed, scenes, [MARA]);
    expect(rebuiltPrompts(scenes[1]!, [MARA], timeline.get("s2")).endFramePrompt).toContain(
      "completely naked with no clothing.",
    );
  });

  it("still drops a character the scene does not name", () => {
    const s = scene("s1", 1, SHEET);
    const absent = { ...s, charactersPresent: [], frameVisibility: { start: [], end: [] } } as Scene;
    const timeline = wardrobeTimeline(project(), [absent], [MARA]);
    expect(sheetIsStale(absent, [MARA], timeline.get("s1"))).toBe(true);
    expect(rebuiltPrompts(absent, [MARA], timeline.get("s1")).endFramePrompt).not.toContain(
      "Mara",
    );
  });
});
