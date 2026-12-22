import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";

/**
 * Where each person's body and each important object is at the first and last
 * instant of a scene (docs/build-specs, physical plausibility Phase 3).
 *
 * Every other record of a scene is prose, so nothing could notice that somebody
 * handcuffed at the end of one frame was free in the next, or that a key had
 * changed pockets. This is that record: read once from the finished cards,
 * carried from scene to scene, and compared with the prompts.
 *
 * Three states, never two. "Not restrained" and "not mentioned" are different
 * facts, and treating the second as the first would raise a finding at every
 * card that leaves something out.
 */

export const POSTURES = [
  "standing", "sitting", "kneeling", "crouching", "lying", "leaning", "hanging", "moving", "unstated",
] as const;
export const HAND_ACTIONS = ["free", "holds", "touches", "reaches", "bound", "unstated"] as const;
/** Six coarse bands: enough to tell "arms overhead" from "chest pocket" without a measurement. */
export const HAND_HEIGHTS = ["above_head", "head", "chest", "waist", "floor", "unstated"] as const;
export const RESTRAINT_STATES = ["held", "free", "unstated"] as const;

const handShape = {
  does: z.enum(HAND_ACTIONS),
  /** What it holds, touches or reaches for: "the brass key". */
  target: z.string(),
  height: z.enum(HAND_HEIGHTS),
};
const restraintShape = {
  state: z.enum(RESTRAINT_STATES),
  /** What holds them: "handcuffs". */
  by: z.string(),
  /** What that is fixed to: "the column". */
  to: z.string(),
};
const changeSchema = z.object({ subject: z.string(), change: z.string(), cause: z.string() });
const objectSchema = z.object({
  name: z.string(),
  /** A person's name, "nobody" when it rests somewhere, or "unstated". */
  holder: z.string(),
  where: z.string(),
});

/**
 * What the reader is asked for: the shape that passed the trial.
 *
 * Plain enums and no length limits, because this is what a grammar is built
 * from. It is not what an answer is held to; see `sceneStateAnswerSchema`.
 */
const answerFrame = z.object({
  people: z.array(z.object({
    name: z.string(),
    posture: z.enum(POSTURES),
    place: z.string(),
    leftHand: z.object(handShape),
    rightHand: z.object(handShape),
    restraint: z.object(restraintShape),
  })),
  objects: z.array(objectSchema),
});
const plainAnswer = z.object({
  scenes: z.array(z.object({
    number: z.number(),
    start: answerFrame,
    end: answerFrame,
    changes: maybe(z.array(changeSchema)),
  })),
});

// The stored form. Nothing here can fail: a record that does not parse vanishes
// from the project list, so a stray value becomes "unstated" or an empty string.
const text = z.string().catch("");
const unstatedHand = { does: "unstated", target: "", height: "unstated" } as const;
const storedHand = z.object({
  does: z.enum(HAND_ACTIONS).catch("unstated"),
  target: text,
  height: z.enum(HAND_HEIGHTS).catch("unstated"),
}).catch(unstatedHand);
const storedRestraint = z.object({
  state: z.enum(RESTRAINT_STATES).catch("unstated"),
  by: text,
  to: text,
}).catch({ state: "unstated", by: "", to: "" });
const storedFrame = z.object({
  people: z.array(z.object({
    name: text,
    posture: z.enum(POSTURES).catch("unstated"),
    place: text,
    leftHand: storedHand,
    rightHand: storedHand,
    restraint: storedRestraint,
  })).catch([]),
  objects: z.array(z.object({ name: text, holder: z.string().catch("unstated"), where: text })).catch([]),
}).catch({ people: [], objects: [] });
const storedChanges = z.array(z.object({ subject: text, change: text, cause: text })).catch([]);

export type FrameState = z.output<typeof storedFrame>;
export type PersonState = FrameState["people"][number];
export type HandState = PersonState["leftHand"];
export type ObjectState = FrameState["objects"][number];
export type StateChange = z.output<typeof storedChanges>[number];

export const sceneStateSchema = z.object({
  /** `cardFingerprint` of the card it was read from, so an edited card is read again. */
  card: text,
  start: storedFrame,
  end: storedFrame,
  changes: storedChanges,
  /** `user` once edited by hand: kept until the card changes, never read over. */
  source: z.enum(["model", "user"]).catch("model"),
});
export type SceneState = z.output<typeof sceneStateSchema>;

/** Keyed by scene id, like attempts and previews. */
export const sceneStatesSchema = z.record(sceneStateSchema);
export type SceneStates = Record<string, SceneState>;

const lenientAnswer = z.object({
  scenes: z.array(z.object({
    number: z.coerce.number().catch(0),
    start: storedFrame,
    end: storedFrame,
    changes: storedChanges,
  })).catch([]),
});

/**
 * The answer as it is read. WanGP's engine refuses `json_schema`, so an enum is
 * a request rather than a guarantee, and one stray word would otherwise lose the
 * whole batch: the answer is put through the stored form before it is checked.
 */
export const sceneStateAnswerSchema = z.preprocess((raw) => {
  const read = lenientAnswer.safeParse(raw);
  return read.success ? read.data : raw;
}, plainAnswer);
export type SceneStateAnswer = z.output<typeof sceneStateAnswerSchema>;

const field = z.string().trim().max(200);
const editedFrame = z.object({
  people: z.array(z.object({
    name: field.min(1),
    posture: z.enum(POSTURES),
    place: field,
    leftHand: z.object({ ...handShape, target: field }),
    rightHand: z.object({ ...handShape, target: field }),
    restraint: z.object({ ...restraintShape, by: field, to: field }),
  })).max(20),
  objects: z.array(z.object({ name: field.min(1), holder: field, where: field })).max(20),
});
/** A hand edit from the scene card. */
export const sceneStatePatchSchema = z.object({
  start: editedFrame,
  end: editedFrame,
  changes: z.array(z.object({ subject: field.min(1), change: field, cause: field.min(1) })).max(20),
});
export type SceneStatePatch = z.infer<typeof sceneStatePatchSchema>;