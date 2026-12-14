import { createHash } from "node:crypto";
import type { ConceptOrigin } from "@/lib/schemas/concept-contract";

/**
 * Concept Contract services (SPEC-013). Server-only: hashing uses node:crypto,
 * which is why this is not in the schema module the browser also imports.
 */

/** SHA-256 of the text as given — no trimming, so the hash proves the exact words. */
export function conceptHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function conceptOriginFor(typed: string, recordedAt: string): ConceptOrigin {
  return { typed, typedHash: conceptHash(typed), recordedAt };
}
