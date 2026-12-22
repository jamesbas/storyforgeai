import type { AcceleratorProfileSummary } from "@/lib/wangp/accelerator-profile";

/**
 * StoryForge's own notes on WanGP's image accelerator profiles.
 *
 * From side-by-side keyframe renders (SPEC-016 P2: Appendix A prompt, two
 * seeds, 1280×720 and Native, RTX 5070 Ti), scored against the model's own
 * recipe. WanGP's `recommended` mark is a general pick and did not hold for
 * keyframes — it marks Pruna v0.1 8 Steps, which tested draft-only — so a note
 * here replaces it. Only a profile StoryForge has not tested shows WanGP's mark.
 *
 * Pure: imported by the settings screen.
 */

export type ImageProfileNote = {
  verdict: "recommended" | "fastest" | "draft";
  /** Shown beside the profile's name. */
  advice: string;
  /** Measured speed-up over the model's recipe at Native, rounded. */
  nativeSpeedup: number;
  /** Visibly worse below Native (a mesh texture over the frame). */
  avoidBelowNative?: boolean;
};

const NOTES: Readonly<Record<string, ImageProfileNote>> = {
  "accelerator_profile:qwen21/Viggle Turbo v0.2.1 6 Steps.json": {
    verdict: "recommended",
    advice: "recommended for keyframes",
    nativeSpeedup: 8,
  },
  "accelerator_profile:qwen21/Viggle Turbo v0.2 5 Steps.json": {
    verdict: "recommended",
    advice: "recommended for keyframes",
    nativeSpeedup: 9,
  },
  "accelerator_profile:qwen21/Viggle Turbo 4 Steps.json": {
    verdict: "fastest",
    advice: "fastest; small text softens",
    nativeSpeedup: 11,
  },
  "accelerator_profile:qwen21/Pruna v0.1 8 Steps.json": {
    verdict: "draft",
    advice: "draft only",
    nativeSpeedup: 7,
  },
  "accelerator_profile:qwen21/Pruna v0.1 5 Steps.json": {
    verdict: "draft",
    advice: "draft only",
    nativeSpeedup: 10,
  },
  "accelerator_profile:minimax_h3_image/pDMD 4 Steps.json": {
    verdict: "recommended",
    advice: "recommended at Native",
    nativeSpeedup: 1.3,
  },
  "accelerator_profile:minimax_h3_image/pDMD 2 Steps.json": {
    verdict: "draft",
    advice: "draft only; avoid below Native",
    nativeSpeedup: 2,
    avoidBelowNative: true,
  },
};

/** StoryForge's note for a profile it has tested, by WanGP's setting id. */
export function imageProfileNote(id: string): ImageProfileNote | undefined {
  return Object.hasOwn(NOTES, id) ? NOTES[id] : undefined;
}

/**
 * What the picker says about a profile: StoryForge's note when it has one,
 * otherwise whether WanGP suggests it (SPEC-016 Q1).
 */
export function imageProfileAdvice(
  profile: Pick<AcceleratorProfileSummary, "id" | "recommended">,
): { note?: ImageProfileNote; wangpSuggestion: boolean } {
  const note = imageProfileNote(profile.id);
  return note ? { note, wangpSuggestion: false } : { wangpSuggestion: profile.recommended };
}

/**
 * The profiles the picker lists. "(Reset)" profiles return the model to its
 * recipe, which None already does because every job starts from WanGP's factory
 * settings (SPEC-016 D6); one already chosen stays listed so the select shows it.
 */
export function pickableImageProfiles<T extends Pick<AcceleratorProfileSummary, "id" | "name">>(
  profiles: readonly T[],
  selected?: string,
): T[] {
  return profiles.filter((profile) => profile.id === selected || !/\(reset\)\s*$/i.test(profile.name));
}
