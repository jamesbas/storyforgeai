import { z } from "zod";
import { maybe } from "@/lib/schemas/maybe";

/**
 * What one image job was sent, read off the settings WanGP received.
 *
 * Kept on the attempt or preview the render belongs to and matched to a frame
 * by `file`, so a face swap, an undo or a kept preview needs no bookkeeping: a
 * frame's details are whichever entry names the file it was rendered as, and an
 * imported picture has none.
 */
export const imageRenderDetailsSchema = z.object({
  job: z.enum(["keyframe", "face_swap"]),
  modelType: z.string(),
  modelName: z.string(),
  /** The size asked for; for a face swap, the size of the frame it edits. */
  size: maybe(z.string()),
  steps: maybe(z.number()),
  /** `StepResolution["reason"]`, or "face_swap". A string so an older record never fails to parse. */
  stepsSource: maybe(z.string()),
  /** Absent when the model has no CFG setting. */
  guidance: maybe(z.number()),
  guidanceSource: maybe(z.string()),
  /** Whether that CFG switches guidance on for this model. Absent when it is not known. */
  guidanceActive: maybe(z.boolean()),
  seed: maybe(z.number()),
  /** Words and tokens of the prompt as sent, not as written on the card. */
  words: z.number(),
  tokens: z.number(),
  /** False when `tokens` is estimated from the word count. */
  tokensExact: z.boolean(),
  /** What the model's text encoder reads; absent when no limit is known. */
  tokenLimit: maybe(z.number()),
  /**
   * The prompt is longer than that. `advice` for a model that reads on when
   * reference images go with the prompt.
   */
  overLimit: maybe(z.enum(["cut", "advice"])),
  /** What became of the exclusions. */
  negative: maybe(z.enum(["sent", "folded", "dropped", "none"])),
  loras: z.array(z.object({ name: z.string(), multiplier: z.string() })),
  /** Accelerator profile name. */
  profile: maybe(z.string()),
  /** Character photographs sent. */
  photos: z.number(),
  /** A frame was sent to be edited or matched. */
  sourceFrame: z.boolean(),
  prompt: z.string(),
  negativePrompt: maybe(z.string()),
  /** `textKey` of the scene's own prompt this was made from, so a later edit to it shows. */
  written: maybe(z.string()),
  /** Set once the job finishes. */
  file: maybe(z.string()),
  /** From WanGP accepting the job to its finish, model loading included. */
  seconds: maybe(z.number()),
});
export type ImageRenderDetails = z.infer<typeof imageRenderDetailsSchema>;

/** The render behind a frame: the pre-swap original when there is one. */
export function renderDetailsFor(
  renders: readonly ImageRenderDetails[] | undefined,
  path: string | undefined,
  source?: string,
): ImageRenderDetails | undefined {
  const file = source ?? path;
  return file ? renders?.find((entry) => entry.file === file) : undefined;
}

/** Only the entries whose picture is still in use; undefined when none is. */
export function rendersInUse(
  renders: readonly (ImageRenderDetails | undefined)[],
  files: readonly (string | undefined)[],
): ImageRenderDetails[] | undefined {
  const wanted = new Set(files.filter(Boolean));
  const kept = new Map<string, ImageRenderDetails>();
  for (const entry of renders) {
    if (entry?.file && wanted.has(entry.file)) kept.set(entry.file, entry);
  }
  return kept.size ? [...kept.values()] : undefined;
}