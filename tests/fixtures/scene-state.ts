import type { FrameState, HandState, ObjectState, PersonState, SceneState, SceneStates } from "@/lib/schemas/scene-state";
import type { SceneDraft } from "@/lib/schemas/storyboard";
import { cardFingerprint } from "@/lib/storyboard/card-fingerprint";

/** Builders for physical states: everything unstated until a test says otherwise. */

export const hand = (over: Partial<HandState> = {}): HandState => ({ does: "unstated", target: "", height: "unstated", ...over });

export const person = (name: string, over: Partial<PersonState> = {}): PersonState => ({
  name, posture: "unstated", place: "", leftHand: hand(), rightHand: hand(),
  restraint: { state: "unstated", by: "", to: "" }, ...over,
});

export const cuffed = { state: "held", by: "handcuffs", to: "iron ring" } as const;
export const released = { state: "free", by: "", to: "" } as const;

export const object = (name: string, holder = "unstated", where = ""): ObjectState => ({ name, holder, where });

export const frame = (people: PersonState[] = [], objects: ObjectState[] = []): FrameState => ({ people, objects });

export const stateOf = (scene: SceneDraft, over: Partial<SceneState> = {}): SceneState => ({
  card: cardFingerprint(scene), start: frame(), end: frame(), changes: [], source: "model", ...over,
});

const NADIA_HELD = person("Nadia", {
  posture: "standing", place: "against the wooden post", restraint: cuffed,
  leftHand: hand({ does: "bound", height: "above_head" }), rightHand: hand({ does: "bound", height: "above_head" }),
});
const OMAR_FREE = person("Omar", { posture: "standing", place: "in front of Nadia", restraint: released });
const KEY = object("brass key", "Nadia", "in Nadia's waistcoat pocket");

/** What the warehouse cards say: she is held and has the key throughout. */
export function warehouseStates(drafts: readonly SceneDraft[]): SceneStates {
  return {
    [drafts[0]!.id]: stateOf(drafts[0]!, {
      start: frame([NADIA_HELD], [KEY, object("waistcoat", "Nadia", "worn")]),
      end: frame([NADIA_HELD, OMAR_FREE], [KEY]),
    }),
    [drafts[1]!.id]: stateOf(drafts[1]!, { start: frame([NADIA_HELD, OMAR_FREE], [KEY]), end: frame([NADIA_HELD, OMAR_FREE], [KEY]) }),
  };
}