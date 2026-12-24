import { z } from "zod";
import { approvedContract, type ConceptContract } from "@/lib/schemas/concept-contract";
import { isPoseCode } from "@/lib/schemas/pose-review";
import type { KeyframeCheckMode } from "@/lib/types";

/**
 * What a batch does with each scene's keyframes as they render. An explicit
 * choice wins; otherwise a project with approved requirements checks and flags,
 * and any other project renders exactly as it always did.
 */
export function keyframeCheckMode(
  project: { keyframeCheck?: KeyframeCheckMode },
  contract: ConceptContract | undefined,
): KeyframeCheckMode {
  if (project.keyframeCheck) return project.keyframeCheck;
  return approvedContract(contract)?.requirements.length ? "flag" : "off";
}

/**
 * On-demand review of one scene: its card, prompts and — at the deep level —
 * its neighbours, its story beat and its rendered keyframes.
 *
 * Findings, never verdicts. Whether a scene "passed" is computed by the app
 * from the findings, their acceptance and whether the inputs have changed
 * since; a model is never asked to authorise anything.
 */

/**
 * `keyframes` looks only at the rendered frames, against the seats, headcount,
 * place, wardrobe and action the scene requires (SPEC-013 Phase 3). It is what a
 * batch runs as each scene's keyframes render, and it can be run by hand.
 */
export const SCENE_CHECK_DEPTHS = ["quick", "deep", "keyframes"] as const;
export const sceneCheckDepthSchema = z.enum(SCENE_CHECK_DEPTHS);
export type SceneCheckDepth = z.infer<typeof sceneCheckDepthSchema>;
/** The checks a rerun can run first: both read the prompts that are about to render. */
export const CHECK_FIRST_DEPTHS = ["quick", "deep"] as const satisfies readonly SceneCheckDepth[];

export const FINDING_CATEGORIES = [
  "identity",
  "story",
  "action",
  "continuity",
  "staging",
  "model_contract",
  /** Leaves out or contradicts an approved concept requirement (SPEC-013). */
  "concept",
] as const;

export const FINDING_FIELDS = [
  "card",
  "startFramePrompt",
  "endFramePrompt",
  "endFrameEditPrompt",
  "videoPromptSegment",
  "startImage",
  "endImage",
] as const;
export const findingFieldSchema = z.enum(FINDING_FIELDS);
export type FindingField = z.infer<typeof findingFieldSchema>;

/** The prompt fields a fix may rewrite. */
export const FIXABLE_FIELDS = [
  "startFramePrompt",
  "endFramePrompt",
  "endFrameEditPrompt",
  "videoPromptSegment",
] as const satisfies readonly FindingField[];
export type FixableField = (typeof FIXABLE_FIELDS)[number];

export const findingSeveritySchema = z.enum(["info", "warning", "error"]);
export type FindingSeverity = z.infer<typeof findingSeveritySchema>;

export const evidenceSchema = z.object({
  /** Where the excerpt is quoted from: a field, `card`, `people:<name>`, `storyBeat`, … */
  source: z.string().max(80),
  excerpt: z.string().max(400),
});

export const sceneFindingSchema = z.object({
  id: z.string(),
  code: z.string().max(60),
  category: z.enum(FINDING_CATEGORIES),
  severity: findingSeveritySchema,
  certainty: z.enum(["contradiction", "likely", "underspecified"]),
  /** `rule` is a deterministic check, `model` the text review, `vision` the frame review. */
  origin: z.enum(["rule", "model", "vision"]),
  field: findingFieldSchema,
  evidence: z.array(evidenceSchema).max(4).default([]),
  explanation: z.string().max(1200),
  suggestedFix: z.string().max(1200).optional(),
  /** Marked intentional. Bound to the inputs it was accepted against. */
  accepted: z.object({ at: z.string(), inputHash: z.string() }).optional(),
  /** A fix for it was applied after the check. Only a fresh check confirms it worked. */
  fixed: z.object({ at: z.string(), summary: z.string().max(400).optional() }).optional(),
});
export type SceneFinding = z.infer<typeof sceneFindingSchema>;

export const sceneCheckSchema = z.object({
  depth: sceneCheckDepthSchema,
  checkedAt: z.string(),
  /** Hash of exactly what the check read; a different current hash means out of date. */
  inputHash: z.string(),
  /**
   * The scene's inputs after the fixes applied from this check's findings.
   * While the scene still hashes to this, nothing but those fixes has touched
   * it, so the remaining findings can still be fixed — though the check itself
   * stays out of date until it is run again.
   */
  fixedInputHash: z.string().optional(),
  /** `text+vision` only when frames were actually sent to a vision model. */
  mode: z.enum(["text", "text+vision"]),
  /**
   * `failed` when the model call produced nothing usable — the rule findings
   * are still reported, but the scene is never shown as passed on them alone.
   */
  coverage: z.enum(["complete", "partial", "failed"]),
  findings: z.array(sceneFindingSchema),
  model: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  detail: z.string().max(500).optional(),
  /**
   * Whether the recorded physical state was part of this check: `included`,
   * `partly` when some of the scene's own texts had not been read,
   * `nothing_recorded` when the card gives it nothing to look at, or `unread`
   * when there was no current reading of the card. Absent where the project does
   * not track it, and on results from before this was recorded.
   */
  physical: z.enum(["included", "partly", "nothing_recorded", "unread"]).optional().catch(undefined),
});
export type SceneCheck = z.infer<typeof sceneCheckSchema>;

export const sceneChecksSchema = z.record(
  z.object({
    quick: sceneCheckSchema.optional(),
    deep: sceneCheckSchema.optional(),
    keyframes: sceneCheckSchema.optional(),
  }),
);
export type SceneChecks = z.infer<typeof sceneChecksSchema>;

export type SceneCheckStatus = "not_checked" | "passed" | "issues" | "incomplete" | "out_of_date";

/** Findings still asking for attention: warnings and errors nobody has accepted. */
export function openFindings(check: SceneCheck): SceneFinding[] {
  return check.findings.filter((finding) =>
    finding.severity !== "info" && finding.accepted?.inputHash !== check.inputHash);
}

/** The status a check earns, judged against the scene's current inputs. */
export function sceneCheckStatus(check: SceneCheck | undefined, currentHash: string): SceneCheckStatus {
  if (!check) return "not_checked";
  if (check.inputHash !== currentHash) return "out_of_date";
  if (openFindings(check).length) return "issues";
  if (check.coverage !== "complete") return "incomplete";
  return "passed";
}

/** Out of date only because fixes from its own findings were applied, so the rest can still be fixed. */
export function changedOnlyByFixes(check: SceneCheck | undefined, currentHash: string): boolean {
  return Boolean(check && check.inputHash !== currentHash && check.fixedInputHash === currentHash);
}

/**
 * The findings of a check that a batch may still fix: open, not already fixed,
 * from a check that still describes the scene (or that only its own fixes moved).
 */
export function findingsToFix(check: SceneCheck | undefined, currentHash: string | undefined): SceneFinding[] {
  if (!check || !currentHash) return [];
  if (check.inputHash !== currentHash && !changedOnlyByFixes(check, currentHash)) return [];
  // A pose has several ways out and each is checked first, which happens on the scene.
  return openFindings(check).filter((finding) => !finding.fixed && !isPoseCode(finding.code));
}

/** "Fix issues across scenes": the findings picked, and what to do once they are fixed. */
export const sceneCheckFixRunSchema = z.object({
  items: z.array(z.object({
    sceneId: z.string().min(1),
    depth: sceneCheckDepthSchema,
    findingId: z.string().min(1),
  })).min(1).max(1000),
  /** Render the keyframes again for every scene whose frames the fixes changed. */
  rerender: z.boolean().default(true),
  /** Check those keyframes once they render, where the project does not already. */
  recheck: z.boolean().default(true),
});
export type SceneCheckFixRunRequest = z.infer<typeof sceneCheckFixRunSchema>;

/** What the model returns: findings only, each citing where it read them. */
export const modelFindingSchema = z.object({
  code: z.string().max(60),
  category: z.enum(FINDING_CATEGORIES),
  severity: findingSeveritySchema,
  certainty: z.enum(["contradiction", "likely", "underspecified"]),
  field: findingFieldSchema,
  evidence: z.array(evidenceSchema).max(4),
  explanation: z.string().max(1200),
  suggestedFix: z.string().max(1200).optional(),
});
export type ModelFinding = z.infer<typeof modelFindingSchema>;

export const modelCheckSchema = z.object({
  findings: z.array(modelFindingSchema).max(15),
});

/** Request bodies. `thenRender` is "check first": render the scenes that pass. */
export const sceneCheckRunSchema = z.object({
  sceneIds: z.array(z.string().min(1)).min(1).max(200),
  depth: sceneCheckDepthSchema,
  thenRender: z.enum(["keyframes", "video"]).optional(),
}).refine((run) => !run.thenRender || (CHECK_FIRST_DEPTHS as readonly string[]).includes(run.depth), {
  message: "Only a quick or deep check can run before a render; a keyframe check needs frames that exist.",
  path: ["depth"],
});

export const sceneFindingAcceptSchema = z.object({
  depth: sceneCheckDepthSchema,
  findingId: z.string().min(1),
  accepted: z.boolean(),
});

export const sceneCheckFixPreviewSchema = z.object({
  depth: sceneCheckDepthSchema,
  findingId: z.string().min(1),
});

/**
 * Applying a previewed fix: the text and the hash of what it replaces, and —
 * optionally — the finding it was for, so that finding can be marked fixed.
 */
const fixedFindingRef = {
  depth: sceneCheckDepthSchema.optional(),
  findingId: z.string().min(1).optional(),
  summary: z.string().max(400).optional(),
};
export const sceneCheckFixApplySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("prompt"),
    sceneId: z.string().min(1),
    field: z.enum(FIXABLE_FIELDS),
    after: z.string().min(1).max(8000),
    sourceHash: z.string().min(1),
    ...fixedFindingRef,
  }),
  z.object({
    kind: z.literal("card"),
    sceneId: z.string().min(1),
    field: z.enum(["sceneObjective", "storyBeat", "visualDescription", "actionDescription", "cameraMovement"]),
    after: z.string().min(1).max(4000),
    sourceHash: z.string().min(1),
    ...fixedFindingRef,
  }),
]);
