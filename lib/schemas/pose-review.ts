import { z } from "zod";

/**
 * What a scene's card or prompts ask of a body that it cannot do
 * (docs/build-specs, physical plausibility Phase 6).
 *
 * `scene-state` records where everybody is. This is the judgement that record
 * cannot make: whether a hand can get there, whether anything holds a body up,
 * whether the place is free. Read from the finished text, kept until it changes.
 */

export const POSE_CODES = [
  /** The words cannot all be true. */
  "pose_impossible",
  /** The contact can happen, but the prompt never gives the pose that makes it. */
  "pose_missing",
] as const;
export type PoseCode = (typeof POSE_CODES)[number];
export const isPoseCode = (code: string): code is PoseCode => (POSE_CODES as readonly string[]).includes(code);

export const POSE_PLACES = ["card", "start", "end"] as const;
export type PosePlace = (typeof POSE_PLACES)[number];

// Nothing here can fail: a record that does not parse vanishes from the project list.
const text = z.string().catch("");
const textChanges = z.array(z.object({ sceneId: text, field: text, before: text, after: text })).catch([]);

/** A way to settle a problem that passed the check and needs somebody to agree to it. */
export const poseSuggestionSchema = z.object({
  label: text,
  why: z.string().optional().catch(undefined),
  /** What of the story it changes, in words, where it changes any. */
  story: z.string().optional().catch(undefined),
  changes: textChanges,
});
export type PoseSuggestion = z.output<typeof poseSuggestionSchema>;

export const poseConflictSchema = z.object({
  code: z.enum(POSE_CODES).catch("pose_impossible"),
  where: z.enum(POSE_PLACES).catch("card"),
  /** The words that do not fit together, as the text has them. */
  statements: z.array(z.string()).catch([]),
  why: text,
  /** The first two readings both found it. One a third had to settle is only noted, never corrected unasked. */
  sure: z.boolean().optional().catch(undefined),
  /** StoryForge looked for a plain correction and found none, so it does not look again. */
  tried: z.boolean().optional().catch(undefined),
  /** Ways to settle it, found while looking for a plain one. */
  options: z.array(poseSuggestionSchema).optional().catch(undefined),
  /** The writer meant it. Not reported again until the text changes. */
  kept: z.boolean().optional().catch(undefined),
});
export type PoseConflict = z.output<typeof poseConflictSchema>;

const reviewSchema = z.object({
  /** Of everything it was read from, so changed text is reviewed again. */
  key: text,
  conflicts: z.array(poseConflictSchema).catch([]),
});
export type PoseReview = z.output<typeof reviewSchema>;

export const scenePoseReviewSchema = z.object({
  card: reviewSchema.optional().catch(undefined),
  prompts: reviewSchema.optional().catch(undefined),
});
export type ScenePoseReview = z.output<typeof scenePoseReviewSchema>;

/** A pose corrected in a card or prompt, kept so it can be seen and undone. */
export const poseFixSchema = z.object({
  id: text,
  at: text,
  /** The scene whose text could not be so. A change to it can reach into others. */
  sceneId: text,
  where: z.enum(POSE_PLACES).catch("card"),
  /** `auto` when StoryForge made it without asking. */
  by: z.enum(["auto", "user"]).catch("user"),
  problem: text,
  label: text,
  changes: textChanges,
  undone: z.boolean().optional().catch(undefined),
});
export type PoseFix = z.output<typeof poseFixSchema>;
export const poseFixesSchema = z.array(poseFixSchema);

/** Keyed by scene id, like the recorded states. */
export const poseReviewsSchema = z.record(scenePoseReviewSchema);
export type PoseReviews = Record<string, ScenePoseReview>;

/**
 * What the reviewer is asked for. WanGP's engine takes the schema as a request
 * rather than a rule, so the answer is put through the lenient form first and
 * one odd value costs one conflict, not the batch.
 */
const plainAnswer = z.object({
  conflicts: z.array(z.object({
    number: z.number(),
    kind: z.enum(["impossible", "pose_missing"]),
    statements: z.array(z.string()),
    why: z.string(),
  })),
});
const lenientAnswer = z.object({
  conflicts: z.array(z.object({
    number: z.coerce.number().catch(0),
    kind: z.enum(["impossible", "pose_missing"]).catch("impossible"),
    statements: z.array(z.string().catch("")).catch([]),
    why: text,
  }).catch({ number: 0, kind: "impossible", statements: [], why: "" })),
});
export const poseAnswerSchema = z.preprocess((raw) => {
  const read = lenientAnswer.safeParse(raw);
  return read.success ? read.data : raw;
}, plainAnswer);
export type PoseAnswer = z.output<typeof poseAnswerSchema>;
