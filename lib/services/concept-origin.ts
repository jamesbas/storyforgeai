import { createHash } from "node:crypto";
import type { ConceptOrigin } from "@/lib/schemas/concept-contract";

/**
 * The concept as typed, recorded at creation (SPEC-013 FR-1). Server-only:
 * hashing uses node:crypto. Kept apart from the contract service, which reads
 * projects back through the project service that calls this.
 */

/** SHA-256 of the text as given — no trimming, so the hash proves the exact words. */
export function conceptHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function conceptOriginFor(typed: string, recordedAt: string): ConceptOrigin {
  return { typed, typedHash: conceptHash(typed), recordedAt };
}
