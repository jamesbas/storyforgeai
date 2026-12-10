import type { WangpModelSchema } from "@/lib/schemas/wangp";

/**
 * MiniMax H3 reference compression (WanGP v21.10+).
 *
 * Leaves the flat and static parts of reference pictures and videos out of the
 * model's input for up to about twice as fast Ref2VA steps. Character
 * photographs reach H3 with their backgrounds removed, so much of every
 * reference is exactly the flat area it drops.
 *
 * WanGP publishes it as a model custom setting, only on the H3 variants that
 * support it (not VDN, FastH3 or the sparse-attention models), so its presence
 * in the schema is the whole availability test — an older WanGP simply never
 * offers it.
 */
export const REFERENCE_COMPRESSION_SETTING = "h3_reference_compression";
/**
 * WanGP also offers "strong", but it only changes how much of a reference
 * *video* is dropped; pictures follow their own threshold. StoryForge sends
 * pictures only, so "strong" would behave exactly like "on".
 */
export const REFERENCE_COMPRESSION_LEVELS = ["off", "on"] as const;
export type ReferenceCompression = (typeof REFERENCE_COMPRESSION_LEVELS)[number];

export function offersReferenceCompression(schema: Pick<WangpModelSchema, "customSettings">): boolean {
  return Boolean(schema.customSettings?.some((setting) => setting.id === REFERENCE_COMPRESSION_SETTING));
}
