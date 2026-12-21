import type { WangpModel } from "@/lib/schemas/wangp";

/**
 * Which model lineage a checkpoint belongs to.
 *
 * The families differ in ways a prompt has to respect. Black Forest Labs states
 * plainly that FLUX has no conventional negative prompting, so an exclusion sent
 * as a negative prompt is discarded; Qwen ships an official negative prompt in
 * its own Diffusers example; Wan asks for motion and camera and little else;
 * LTX generates audio from the same prompt that drives the picture. Sending one
 * undifferentiated prompt to all of them means writing for none of them.
 *
 * MiniMax H3 is split by how StoryForge supplies conditioning. `minimax` is
 * the keyframe side — FL2VA and its one-ended relatives — which takes
 * `image_start` / `image_end` positionally. `minimax_ref2va` takes `image_refs`,
 * using native keyframe inputs as well when its schema declares them. Omni
 * supports both modes and is routed through this reference-capable family.
 * Both families support sliding-window continuation and standard LoRA settings.
 */
export type ModelFamily =
  | "flux"
  | "qwen"
  | "wan"
  | "ltx"
  | "krea"
  | "fibo"
  | "fibo_turbo"
  | "minimax"
  | "minimax_ref2va"
  | "unknown";

/** Both H3 variants, for the traits the lineage really does share. */
export function isMinimaxFamily(family: ModelFamily): boolean {
  return family === "minimax" || family === "minimax_ref2va";
}

const FAMILY_LABELS: Record<ModelFamily, string> = {
  flux: "FLUX",
  qwen: "Qwen",
  wan: "Wan",
  ltx: "LTX",
  krea: "Krea",
  fibo: "Fibo 2.0 Dev",
  fibo_turbo: "Fibo 2.0 Edit Turbo",
  minimax: "MiniMax H3, first and last frame",
  minimax_ref2va: "MiniMax H3, reference mode",
  unknown: "an unrecognised model",
};

/** How a family is named to the user. */
export function familyLabel(family: string | undefined): string {
  return FAMILY_LABELS[(family ?? "unknown") as ModelFamily] ?? "an unrecognised model";
}

/** Longest tokens first, so `ltxv` is not mistaken for something shorter. */
const FAMILY_TOKENS: ReadonlyArray<readonly [ModelFamily, readonly string[]]> = [
  ["flux", ["flux"]],
  ["qwen", ["qwen"]],
  ["ltx", ["ltxv", "ltx"]],
  ["wan", ["wan"]],
  ["krea", ["krea"]],
  ["minimax", ["minimax", "_h3_"]],
];

/**
 * Identify a family from WanGP's own metadata, falling back to the model type.
 *
 * WanGP reports `metadata.family` for the models that have one, but it names
 * the LoRA directory rather than the lineage (`ltx2_22B` variants report
 * `ltx2`), so both strings are searched.
 */
export function familyOf(modelType: string | undefined, declared?: string): ModelFamily {
  const haystack = `${declared ?? ""} ${modelType ?? ""}`.toLocaleLowerCase();
  if (haystack.includes("fibo")) return haystack.includes("turbo") ? "fibo_turbo" : "fibo";
  for (const [family, tokens] of FAMILY_TOKENS) {
    if (!tokens.some((token) => haystack.includes(token))) continue;
    // Anchor reference-mode tokens to H3 so unrelated Omni models stay in
    // their own families.
    return family === "minimax" && (haystack.includes("ref2va") || haystack.includes("omni"))
      ? "minimax_ref2va"
      : family;
  }
  return "unknown";
}

export function familyOfModel(model: Pick<WangpModel, "modelType" | "metadata">): ModelFamily {
  const base = model.metadata.baseModelType;
  const declared = base?.toLowerCase().includes("fibo")
    ? `${model.metadata.family ?? ""} ${base}`
    : model.metadata.family;
  return familyOf(model.modelType, declared);
}

export function isFiboFamily(family: ModelFamily): boolean {
  return family === "fibo" || family === "fibo_turbo";
}

/**
 * Whether a negative prompt reaches the render at all, by family.
 *
 * Since 3.43 this is the fallback: image jobs on a server that publishes WanGP's
 * v2 model definition decide from that model's own flags and the CFG the job
 * actually runs at (`negativeReach` in `image-capabilities.ts`). These family
 * rules still decide every video job and every image job on MCP v1.
 *
 * FLUX is the documented exception: BFL's guidance is to describe the desired
 * alternative positively instead. Krea's hosted and open workflows do not
 * consistently expose negative conditioning either, so it is treated the same
 * way — the exclusion still travels, but as a positive constraint.
 *
 * Krea was measured rather than assumed, because the fold it triggers is not
 * free. `scripts/krea-negative-ab.ts` rendered a ripe tomato twice through
 * `krea2_turbo_edit` at a fixed seed, once with `negative_prompt: "red"` and
 * once without; the tomato is red in both and the two frames are otherwise
 * indistinguishable. The checkpoint declares the field and discards it. That
 * holds for Turbo; RAW is the exception, handled in `negativePromptReaches`.
 *
 * MiniMax H3 is here on direct evidence rather than documentation: a live WanGP
 * schema dump of `minimax_h3_fl2va` declares no `negative_prompt` field, so
 * `setIf` drops it and every exclusion was being discarded in silence.
 *
 * `unknown` keeps the negative prompt: WanGP only sets fields a model's schema
 * declares, so an unrecognised model that has no negative field ignores it
 * harmlessly, whereas dropping it from one that does would lose the constraint.
 */
export function supportsNegativePrompt(family: ModelFamily): boolean {
  return family !== "flux" && family !== "krea" && family !== "fibo_turbo" && !isMinimaxFamily(family);
}

/**
 * Whether an exclusion sent as a negative prompt actually reaches the render.
 *
 * Two independent reasons it might not: the family ignores the field, or this
 * particular checkpoint never declares it. LTX is why both are needed — a live
 * dump shows `ltx2_22B_distilled_1_1` declaring `negative_prompt` and every
 * `ltx2_25_*` checkpoint dropping it, so the family alone cannot answer for a
 * lineage that changed mid-life.
 *
 * `declared` is undefined wherever the schema has not been read, which keeps
 * the family's answer. A schema can only ever take the negative away, never
 * grant it: FLUX declares the field and still ignores it.
 *
 * `modelType` matters for one family. Krea 2's RAW checkpoints sample with
 * ordinary guidance (WanGP's presets: 3.5 for RAW, 2 for RAW Edit), and WanGP's
 * pipeline applies negative conditioning whenever guidance is active. Turbo
 * forces guidance off and reaches the negative only through NAG above its
 * neutral 1.0, which is where the A/B in `scripts/krea-negative-ab.ts` measured
 * it being discarded — so Turbo still folds and RAW now passes through.
 */
export function negativePromptReaches(family: ModelFamily, declared?: boolean, modelType?: string): boolean {
  if (declared === false) return false;
  return supportsNegativePrompt(family) || (family === "krea" && isKreaGuided(modelType));
}

/** A Krea 2 RAW checkpoint, which samples with guidance rather than distilled. */
export function isKreaGuided(modelType: string | undefined): boolean {
  return /(?:^|_)raw(?:_|$)/i.test(modelType ?? "");
}
