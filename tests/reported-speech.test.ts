import { describe, expect, it } from "vitest";

import { isExplicitScene } from "@/lib/agents/explicitness";
import { depictsSexAct } from "@/lib/agents/prompt-gate";
import type { SceneDraft } from "@/lib/schemas/storyboard";

function draft(fields: Partial<SceneDraft>): SceneDraft {
  return {
    id: "p-scene-003",
    projectId: "p",
    sceneNumber: 3,
    startTimeSeconds: 0,
    endTimeSeconds: 20,
    targetDurationSeconds: 20,
    title: "The Verdict",
    sceneObjective: "",
    storyBeat: "",
    visualDescription: "",
    actionDescription: "",
    cameraMovement: "",
    transitionIn: "cut",
    transitionOut: "cut",
    continuityNotes: "",
    subjectFaceVisible: true,
    charactersPresent: [],
    ...fields,
  } as SceneDraft;
}

describe("an act somebody talks about is not an act the frame shows", () => {
  it("does not read a reported answer as a depicted act", () => {
    // The scene that prompted this: a clothed two-shot of two faces, where the
    // only explicit words on the card are what a character says out loud.
    const scene = draft({
      storyBeat: "The man answers that he finds her attractive and wouldn't mind having her suck his cock.",
      visualDescription: "Close-up two-shot, both faces lit warm, dark panelling behind them.",
      actionDescription: "He sets the tray down and turns toward them, hands open and still.",
    });
    expect(depictsSexAct(scene)).toBe(false);
  });

  it.each([
    ["says", "She says she wants him inside her."],
    ["asks", "He asks whether she would ride him."],
    ["admits", "She admits she has thought about his cock all evening."],
    ["imagines", "He imagines her straddling him on the chaise."],
    ["offers", "She offers to go down on him later."],
  ])("treats a %s clause as talk, not action", (_verb, storyBeat) => {
    expect(depictsSexAct(draft({ storyBeat }))).toBe(false);
  });

  it("still sees an act that follows the speech in the same sentence", () => {
    // The clause ends at the conjunction that returns to what is shown, so
    // stripping the talk must not take the action with it.
    const scene = draft({
      actionDescription: "She says his name as he thrusts into her.",
    });
    expect(depictsSexAct(scene)).toBe(true);
  });

  it.each([
    ["while", "He tells her to stay quiet while she straddles him."],
    ["when", "She whispers a warning when he enters her."],
  ])("keeps the act after a %s clause", (_word, actionDescription) => {
    expect(depictsSexAct(draft({ actionDescription }))).toBe(true);
  });

  it("still sees a plainly depicted act", () => {
    const scene = draft({
      actionDescription: "She straddles him on the chaise, taking him inside her.",
    });
    expect(depictsSexAct(scene)).toBe(true);
  });

  it("still sees an act described elsewhere on a card that also has dialogue", () => {
    const scene = draft({
      storyBeat: "He says he has waited all night for this.",
      actionDescription: "He penetrates her from behind, her hands braced on the headboard.",
    });
    expect(depictsSexAct(scene)).toBe(true);
  });
});

/**
 * Live: "the heat shimmer takes him" — a walker vanishing into the haze — had
 * the closing frame of a film asked for anatomy and a position.
 */
describe("everyday prose that shares a word with an act", () => {
  it.each([
    "Marcus keeps walking and the heat shimmer takes him — the boil erases him.",
    "He takes her mouth again.",
    "She enters her car and shuts the door.",
    "He engages her in conversation.",
    "The climax: the car pulls out of the lot.",
    "A boy is riding his bicycle along the lane.",
    "Two friends are riding horses across the field, and she mounts her mare again.",
    "He straddles the bench and mounts the camera on its tripod.",
    "A television is mounted on the wall.",
    "Sunlight penetrates the canopy.",
    "The rocket thrusts upward through the cloud.",
    "She cocks her head and listens to the cock crow.",
    "Dick hands her the map.",
    "A same-sex couple waits at the counter.",
  ])("is not an act: %j", (actionDescription) => {
    expect(depictsSexAct(draft({ actionDescription }))).toBe(false);
  });

  it.each([
    "He takes her from behind against the counter.",
    "Mara takes him into her mouth.",
    "He enters her slowly.",
    "She climaxes with her head thrown back.",
    "Mara straddles Theo.",
    "She is riding him, her hands on his chest.",
    "Naked, she keeps riding slowly.",
  ])("is still an act: %j", (actionDescription) => {
    expect(depictsSexAct(draft({ actionDescription }))).toBe(true);
  });
});

/** A scene that reads as explicit is one, whatever its project is for, so everyday words must not make it so. */
describe("everyday uses of explicit words", () => {
  it.each(["Sunlight penetrates the canopy.", "She cocks her head and listens.", "The cold wind penetrates his coat."])(
    "do not make a scene explicit: %j", (actionDescription) => {
      expect(isExplicitScene(draft({ actionDescription }))).toBe(false);
    });
  it.each(["He penetrates her from behind.", "She takes his cock in her hand."])("still do where they mean it: %j", (actionDescription) => {
    expect(isExplicitScene(draft({ actionDescription }))).toBe(true);
  });
});
