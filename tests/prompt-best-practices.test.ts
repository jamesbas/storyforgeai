import { afterEach, describe, it, expect, vi } from "vitest";
import {
  negatedTraitsIn,
  negativeTerms,
  normaliseNegative,
  positiveConstraintClause,
  withMultiSubjectGuards,
  withNegatedTraits,
  withoutCharacterNegatives,
  withoutCharacterScopedTerms,
  withoutContradictions,
  unfoldableTerms,
} from "@/lib/agents/negative-prompt";
import { familyOf, negativePromptReaches, supportsNegativePrompt } from "@/lib/wangp/family";
import { imagePromptDirective, videoPromptDirective, hasNativeAudio } from "@/lib/agents/model-directives";
import { gateImagePrompt } from "@/lib/agents/prompt-gate";
import { WORDS_PER_SECOND } from "@/lib/agents/media-prompt-spec";
import { buildImageManifest, buildVideoManifest } from "@/lib/services/wangp-service";
import { setWangpClient } from "@/lib/wangp/factory";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import type { WangpModelSchema } from "@/lib/schemas/wangp";
import { FixtureWangpClient, type FixtureModelType } from "@/tests/fixtures/wangp-image-models";

/**
 * Prompt construction judged against each model developer's own guidance.
 *
 * The families disagree in ways a single undifferentiated prompt cannot serve:
 * FLUX discards a negative prompt outright, Wan asks for motion and camera and
 * little else, LTX writes its soundtrack from the same text.
 */

describe("reading a negative prompt as a sampler does", () => {
  it("strips the negation that a text encoder cannot act on", () => {
    expect(normaliseNegative("no watermarks, no distorted anatomy, low quality")).toBe(
      "watermarks, distorted anatomy, low quality",
    );
  });

  it("handles the other ways a person writes an exclusion", () => {
    expect(negativeTerms("without glasses, avoid blur, not elderly")).toEqual([
      "glasses",
      "blur",
      "elderly",
    ]);
  });

  /** A term repeated twice pulls twice as hard, and terms arrive from several appenders. */
  it("drops duplicates that separate appenders cannot see", () => {
    expect(normaliseNegative("watermark, no watermark, WATERMARK")).toBe("watermark");
  });

  it("leaves an already-clean list alone", () => {
    const clean = "watermark, distorted anatomy, low quality";
    expect(normaliseNegative(clean)).toBe(clean);
  });

  it("survives a prompt that is only negations", () => {
    expect(normaliseNegative("no, not, ,")).toBe("");
  });
});

/**
 * The agents write `dark skin for Dane`, which reads as per-person direction
 * and is nothing of the sort: a negative prompt has no addressee, so the
 * sampler steers the whole frame away from dark skin — including the character
 * who is supposed to have it.
 */
describe("exclusions the agents aimed at one character", () => {
  const CAST = ["Dane", "Mara"];

  it("drops them when more than one person is in frame", () => {
    expect(
      withoutCharacterScopedTerms("blur, dark skin for Dane, short hair for Mara", CAST, 3),
    ).toBe("blur");
  });

  /** The agents write both prepositions; catching one left the other unchecked. */
  it("catches the 'on <name>' phrasing as well as 'for <name>'", () => {
    expect(withoutCharacterScopedTerms("blur, black hair on Mara", CAST, 3)).toBe("blur");
    expect(withoutCharacterScopedTerms("blur, blue eyes to Dane", CAST, 3)).toBe("blur");
  });

  /** Anchored to a cast name, so an ordinary term containing "on" survives. */
  it("leaves a term that merely contains a preposition alone", () => {
    expect(withoutCharacterScopedTerms("reflections on glass, blur", CAST, 3)).toBe(
      "reflections on glass, blur",
    );
  });

  /** With one person the scope is redundant rather than wrong. */
  it("keeps the trait and drops the name when the frame holds one person", () => {
    expect(withoutCharacterScopedTerms("blur, dark skin for Dane", CAST, 1)).toBe(
      "blur, dark skin",
    );
  });

  /** An exclusion that cannot be aimed is a liability, so silence is not consent. */
  it("drops them when the prompt states no population", () => {
    expect(withoutCharacterScopedTerms("blur, dark skin for Dane", CAST, null)).toBe("blur");
  });

  it("leaves an ordinary term that merely contains 'for' alone", () => {
    expect(withoutCharacterScopedTerms("lit for daylight, blur", CAST, 3)).toBe(
      "lit for daylight, blur",
    );
  });

  it("does nothing without a cast to match against", () => {
    expect(withoutCharacterScopedTerms("dark skin for Dane", [], 3)).toBe("dark skin for Dane");
  });
});

/**
 * The same defect one layer up, and the one that actually shipped. A character
 * library entry carried "overweight, obese, heavy-set, …" to keep one woman
 * slim; it was appended whole to every frame she appeared in, including the
 * three-handers whose positive prompt describes two heavy-set men.
 */
describe("a character's own stored exclusions in a crowded frame", () => {
  const CAST = [
    { negativePrompt: "overweight, obese, heavy-set, soft midsection" },
    { negativePrompt: "" },
  ];

  it("drops them where they cannot be aimed", () => {
    expect(
      withoutCharacterNegatives("blur, overweight, heavy-set, low quality", CAST, 3),
    ).toBe("blur, low quality");
  });

  /** With one person in frame the list is about the only body there. */
  it("keeps them when the frame holds one person", () => {
    expect(withoutCharacterNegatives("blur, overweight", CAST, 1)).toBe("blur, overweight");
  });

  /** Silence about population is not consent, exactly as for scoped terms. */
  it("drops them when the prompt states no population", () => {
    expect(withoutCharacterNegatives("blur, obese", CAST, null)).toBe("blur");
  });

  it("leaves exclusions no character asked for alone", () => {
    expect(withoutCharacterNegatives("watermark, extra limbs", CAST, 3)).toBe(
      "watermark, extra limbs",
    );
  });

  it("does nothing when no character carries a list", () => {
    const none = [{ negativePrompt: "" }];
    expect(withoutCharacterNegatives("blur, overweight", none, 3)).toBe("blur, overweight");
  });
});

/**
 * The two halves of one job asking for opposite things. Live: a positive
 * prompt reading "the heavy-set black man in his 40s" against a negative
 * carrying "heavy-set", so the sampler was given no build it was allowed to
 * draw.
 */
describe("an exclusion the positive prompt is asking for", () => {
  it("drops the term the prompt describes", () => {
    const prompt = "Medium shot. The heavy-set black man in his 40s kneels on the bed.";
    expect(withoutContradictions("blur, heavy-set, watermark", prompt)).toBe("blur, watermark");
  });

  it("keeps an exclusion the prompt never asks for", () => {
    expect(withoutContradictions("blur, heavy-set", "A lean man stands in a doorway.")).toBe(
      "blur, heavy-set",
    );
  });

  /** Letters in common are not a request; only a whole word is. */
  it("does not drop a term merely contained in a longer word", () => {
    expect(withoutContradictions("art, blur", "A heart monitor beeps in the dark.")).toBe(
      "art, blur",
    );
  });

  /**
   * The shipped case. Two men described "with short cropped hair" went out in
   * the same job as an exclusion reading "Short hair", because an exact phrase
   * match cannot see the adjective in the middle — so the render was pulled
   * both ways on the one feature telling them apart.
   */
  it("sees a term the prompt asks for with a word in the middle", () => {
    const prompt = "Two men with short cropped hair lean over the bed.";
    expect(withoutContradictions("blur, short hair", prompt)).toBe("blur");
  });

  /** Two words far apart are two things, not the term. */
  it("does not join words from opposite ends of the prompt", () => {
    const prompt = "A short man stands by the door. She brushes her hair.";
    expect(withoutContradictions("short hair", prompt)).toBe("short hair");
  });
});

/**
 * The agents write exclusions about build and lighting; nothing they produce is
 * ever aimed at the model drawing one person twice or growing a spare limb,
 * which is what a crowded or entangled shot actually does.
 */
describe("guarding a shot that holds more than one body", () => {
  it("adds the guards when the prompt states more than one person", () => {
    const guarded = withMultiSubjectGuards("blur", 3);
    expect(guarded).toContain("duplicated person");
    expect(guarded).toContain("cloned face");
    expect(guarded).toContain("extra limbs");
    expect(guarded).toContain("fused bodies");
    expect(guarded.startsWith("blur")).toBe(true);
  });

  /** On a single figure there is far less to catch, and a term with no work still pulls. */
  it("leaves a single-figure shot alone", () => {
    expect(withMultiSubjectGuards("blur", 1)).toBe("blur");
    expect(withMultiSubjectGuards("blur", null)).toBe("blur");
  });

  it("does not repeat a guard the scene already carries", () => {
    const guarded = withMultiSubjectGuards("blur, twins", 2);
    expect(guarded.match(/twins/g)).toHaveLength(1);
  });
});

/**
 * A description reading "no sharp edges" or "without a mouth" embeds the very
 * thing it rules out. A robot whose prompt said it had no mouth rendered with a
 * working one, which invalidated a prompt-format experiment before anyone
 * noticed why.
 */
describe("recovering a trait the positive prompt asked to be absent", () => {
  it("names it in the negative, where a sampler can act on it", () => {
    const negative = withNegatedTraits("blur", "a robot with no sharp angular edges");
    expect(negative).toContain("sharp angular edges");
    expect(negative).toContain("blur");
  });

  /** "no nose or mouth" is two traits; one run-on term suppresses neither well. */
  it("reads 'without' as well as 'no', and splits a pair", () => {
    const negative = withNegatedTraits("", "a face without a nose or mouth");
    expect(negative).toContain("nose");
    expect(negative).toContain("mouth");
    expect(negative).not.toContain("nose mouth");
  });

  it("skips words too general to suppress on their own", () => {
    expect(negatedTraitsIn("with no other")).toEqual([]);
  });

  /**
   * "No one is cropped at or above the neck" is a sentence about the framing.
   * Harvested as a trait it produced the exclusion `is cropped`, which folded
   * back into the positive prompt on Krea as "the frame is free of … is cropped
   * and is left as" — two fragments of English in every prompt that carried a
   * framing note.
   */
  it("does not harvest a clause as though it were a thing", () => {
    const framing =
      "No one is cropped at or above the neck, and no one is left as an unlit silhouette.";
    expect(negatedTraitsIn(framing)).toEqual([]);
    expect(withNegatedTraits("blur", framing)).toBe("blur");
  });

  it("leaves a prompt that states no absences alone", () => {
    expect(withNegatedTraits("blur, watermark", "a bright kitchen")).toBe("blur, watermark");
  });

  it("does not add a term the negative already carries", () => {
    const negative = withNegatedTraits("mouth", "a robot without a mouth");
    expect(negative.match(/mouth/g)).toHaveLength(1);
  });
});

describe("folding exclusions into the prompt for models that ignore them", () => {
  /** BFL's point is not that FLUX ignores negatives but that naming the alternative works. */
  it("names what to render instead of what to avoid", () => {
    const clause = positiveConstraintClause("blurry, cluttered, distorted anatomy");
    expect(clause).toContain("crisp subject detail");
    expect(clause).toContain("sparse, uncluttered setting");
    expect(clause).toContain("correct natural anatomy");
  });

  /**
   * The reverse of what this used to assert. Carrying an unmapped term through
   * as "the frame is free of X" looked like preserving the author's intent and
   * was the opposite: a model that cannot process negation reads it as X. A
   * three-hander whose exclusions named four muscle attributes — all written to
   * protect one woman's build — rendered two men the prompt calls "heavy-set"
   * as muscular, in every take that carried the clause and none that did not.
   */
  it("drops a term it has no alternative for, rather than naming it", () => {
    expect(positiveConstraintClause("glasses, moustache")).toBe("");
    expect(unfoldableTerms("glasses, moustache")).toEqual(["glasses", "moustache"]);
  });

  /** The loss is real, so it has to be reportable. */
  it("does not count a term it can render as an alternative as lost", () => {
    expect(unfoldableTerms("blurry, glasses")).toEqual(["glasses"]);
    expect(unfoldableTerms("twins, extra limbs")).toEqual([]);
  });

  it("still names what to render for the terms it can map", () => {
    const clause = positiveConstraintClause("glasses, blurry, moustache");
    expect(clause).toContain("crisp subject detail");
    expect(clause).not.toContain("glasses");
    expect(clause).not.toContain("free of");
  });

  it("says nothing when there is nothing to exclude", () => {
    expect(positiveConstraintClause("")).toBe("");
  });

  it("does not repeat one alternative for two terms that share it", () => {
    const clause = positiveConstraintClause("watermark, signature, logo");
    expect(clause.match(/clean unmarked surfaces/g)).toHaveLength(1);
  });

  /**
   * The guards protect a crowded frame in negative form and wreck it in
   * positive form. A live Krea render of a three-hander came back with the same
   * woman twice and neither of the two men, having been told the frame was free
   * of "twins" and "the same face twice" and to render "a single subject".
   */
  describe("on a frame that states more than one person", () => {
    const guarded = withMultiSubjectGuards("blur", 3);

    it("never spells a duplication guard out as an absence", () => {
      const clause = positiveConstraintClause(guarded, 3);
      for (const term of ["twins", "the same face twice", "cloned face", "fused bodies"]) {
        expect(clause).not.toContain(term);
      }
    });

    it("never asks a three-hander for a single subject", () => {
      expect(positiveConstraintClause(guarded, 3)).not.toContain("a single correctly formed subject");
    });

    it("states the population instead, which a sampler can construct", () => {
      expect(positiveConstraintClause(guarded, 3)).toContain("exactly three distinct people");
    });

    /** Nothing else the negative carried may be lost on the way through. */
    it("still folds the ordinary exclusions", () => {
      expect(positiveConstraintClause(guarded, 3)).toContain("crisp subject detail");
    });

    /** A guard about a body rather than a headcount still maps cleanly. */
    it("keeps the anatomy alternative", () => {
      expect(positiveConstraintClause(guarded, 3)).toContain("correct natural anatomy");
    });
  });

  /**
   * Naming duplication in a positive prompt is the worse failure, so a guard is
   * dropped even where there is no stated population to replace it with.
   */
  it("drops a duplication guard when the headcount is unknown", () => {
    const clause = positiveConstraintClause("blur, twins", null);
    expect(clause).not.toContain("twins");
    expect(clause).toContain("crisp subject detail");
  });

  /** On one figure the alternative was always right, and still is. */
  it("keeps the single-subject alternative on a solo frame", () => {
    expect(positiveConstraintClause("extra limbs", 1)).toContain("a single correctly formed subject");
  });
});

/**
 * A keyframe is one held instant. The check for time-passing language existed
 * from v1.75 but sat behind two early returns, so it only ever ran on sexually
 * explicit scenes — while the legacy builder was writing "<camera> begins from
 * here" into every still it produced.
 */
describe("time passing in a still frame", () => {
  const card = {
    id: "s1",
    actionDescription: "Mara lifts the red mug from the desk and carries it to the window.",
    visualDescription: "A woman at a desk in a grey office.",
    storyBeat: "She takes her tea to the window.",
    sceneObjective: "Show the pause.",
  } as unknown as Parameters<typeof gateImagePrompt>[2]["scene"];

  const ctx = { scene: card, participants: [], explicit: false };
  const codesFor = (prompt: string) => gateImagePrompt(prompt, "start", ctx);

  it("rejects a camera move named in a still", () => {
    const prompt =
      "Medium shot, eye level. Mara lifts the red mug from the desk and carries it toward the " +
      "window as the camera pushes in on her.";
    expect(codesFor(prompt)).toContain("motion_in_still");
  });

  it("rejects a stated duration", () => {
    const prompt =
      "Medium shot, eye level. Over eight seconds Mara lifts the red mug from the desk and " +
      "carries it to the window.";
    expect(codesFor(prompt)).toContain("motion_in_still");
  });

  it("rejects a transition", () => {
    const prompt =
      "Medium shot, eye level. Mara lifts the red mug from the desk, carries it to the window, " +
      "then cuts to the street below.";
    expect(codesFor(prompt)).toContain("motion_in_still");
  });

  /**
   * The v1.77 lesson: a check that fires on correct prose triggers a repair
   * that damages it. A still may describe a pose caught mid-action.
   */
  it("passes a pose held at one instant", () => {
    const prompt =
      "Medium shot, eye level. Mara stands beside the desk, her right hand closed around the red " +
      "mug and lifted to chest height, her body already turned toward the window.";
    expect(codesFor(prompt)).not.toContain("motion_in_still");
  });

  it("passes a locked-off framing statement", () => {
    const prompt =
      "Medium shot, eye level, fixed camera. Mara holds the red mug at the desk, facing the " +
      "window, caught mid-stride between the two.";
    expect(codesFor(prompt)).not.toContain("motion_in_still");
  });

  /** It ran on explicit scenes before and must go on doing so. */
  it("still catches the rhythm wording it was written for", () => {
    const prompt =
      "Close-up. Mara lifts the red mug to the window, her hand moving back and forth rhythmically.";
    expect(codesFor(prompt)).toContain("motion_in_still");
  });
});

describe("identifying the model family", () => {
  it("recognises the checkpoints this project actually pins", () => {
    expect(familyOf("flux2_klein_base_9b")).toBe("flux");
    expect(familyOf("qwen_image_edit_plus2_20B")).toBe("qwen");
    expect(familyOf("ltx2_22B_distilled_1_1")).toBe("ltx");
    expect(familyOf("wan2_2_i2v_A14B")).toBe("wan");
  });

  /** Taken from a live catalogue listing, so a new release inherits the profile. */
  it("recognises the LTX 2.5 checkpoints", () => {
    expect(familyOf("ltx2_25_22B")).toBe("ltx");
    expect(familyOf("ltx2_25_22B_distilled")).toBe("ltx");
    expect(familyOf("ltx2_25_22B_distilled_nvfp4")).toBe("ltx");
  });

  it("prefers WanGP's own metadata when it has any", () => {
    expect(familyOf("some_variant", "ltx2")).toBe("ltx");
  });

  it("admits when it does not know", () => {
    expect(familyOf("hunyuan_video")).toBe("unknown");
    expect(familyOf(undefined)).toBe("unknown");
  });

  /**
   * The routing decision. FLUX and Krea have no dependable negative prompt, and
   * a live schema dump shows MiniMax H3 declares no such field at all; an
   * unknown model keeps one, because WanGP only sets fields a schema declares,
   * so an unusable negative is discarded harmlessly anyway.
   */
  it("withholds a negative prompt only from the families that discard it", () => {
    expect(supportsNegativePrompt("flux")).toBe(false);
    expect(supportsNegativePrompt("krea")).toBe(false);
    expect(supportsNegativePrompt("minimax")).toBe(false);
    expect(supportsNegativePrompt("qwen")).toBe(true);
    expect(supportsNegativePrompt("wan")).toBe(true);
    expect(supportsNegativePrompt("ltx")).toBe(true);
    expect(supportsNegativePrompt("unknown")).toBe(true);
  });
});

describe("family-tuned agent directives", () => {
  it("tells the image agent to write FLUX exclusions positively", () => {
    // Since 3.43 the Base checkpoints do receive a negative, so it is "may not".
    expect(imagePromptDirective("flux")).toMatch(/may not receive a negative prompt/i);
    expect(imagePromptDirective("flux")).not.toMatch(/has no negative prompt/i);
    expect(imagePromptDirective("flux")).toMatch(/"crisp subject detail" rather than "no blur"/);
  });

  it("tells the image agent to quote literal copy for Qwen", () => {
    expect(imagePromptDirective("qwen")).toMatch(/quotation marks/i);
  });

  /** A directive written for the wrong family is worse than none. */
  it("says nothing when the family is unknown", () => {
    expect(imagePromptDirective("unknown")).toBe("");
    expect(videoPromptDirective("unknown", { segmentSeconds: 8, nativeAudio: false })).toBe("");
  });

  it("gives Wan its motion-plus-camera formula", () => {
    const directive = videoPromptDirective("wan", { segmentSeconds: 8, nativeAudio: false });
    expect(directive).toMatch(/motion plus camera/i);
    expect(directive).toMatch(/fixed camera/i);
  });

  it("asks LTX for audio only when the model writes it", () => {
    const withAudio = videoPromptDirective("ltx", { segmentSeconds: 8, nativeAudio: true });
    expect(withAudio).toMatch(/soundtrack/i);
    expect(withAudio).toContain("8 seconds");

    const silent = videoPromptDirective("ltx", { segmentSeconds: 8, nativeAudio: false });
    expect(silent).not.toMatch(/soundtrack/i);
    expect(silent).toMatch(/present tense/i);
  });

  it("knows LTX is the only family here that writes its own audio", () => {
    expect(hasNativeAudio("ltx")).toBe(true);
    expect(hasNativeAudio("wan")).toBe(false);
  });
});

/**
 * LTX's published guide, which now covers 2.5 in the same document. The rules
 * that needed stating are the ones the general video directive gets wrong for
 * this family, plus the one capability 2.5 added.
 */
describe("what LTX is told, against its own prompting guide", () => {
  const directive = (segmentSeconds: number) =>
    videoPromptDirective("ltx", { segmentSeconds, nativeAudio: true });

  /**
   * 2.5 can cut between shots inside one generation. Every clip here opens on
   * a rendered keyframe and joins the next segment, and the guide says to stay
   * in one take for image-to-video from a first frame.
   */
  it("forbids the cuts LTX 2.5 is newly able to make", () => {
    const text = directive(8);
    expect(text).toMatch(/one continuous take/i);
    expect(text).toContain("hard cut");
    expect(text).toContain("dissolve");
  });

  /**
   * The general directive caps every family at one action plus one smaller
   * movement, which is Wan's formula. LTX asks for a sequence, so the cap has
   * to be lifted explicitly or the two instructions contradict each other.
   */
  it("scales a short progression of the same action with length", () => {
    expect(directive(5)).toMatch(/at most one beat/);
    expect(directive(20)).toMatch(/at most 3 beats/);
    expect(directive(8)).toMatch(/not independent new actions/i);
  });

  it("asks for a chronological sequence rather than one isolated movement", () => {
    expect(directive(12)).toMatch(/chronological sequence/i);
  });

  /** Guide element 6: dialogue quoted, with language and accent where needed. */
  it("asks for the language and accent of a spoken line", () => {
    expect(directive(8)).toMatch(/language and the accent/i);
    expect(directive(8)).toMatch(/quotation marks/i);
  });

  /**
   * The model was told to aim at 2 words a second while the lint warned at
   * 2.5, so a prompt could be told it was under budget and flagged anyway.
   */
  it("quotes the same speech rate the lint enforces", () => {
    expect(directive(20)).toContain(`${Math.round(20 * WORDS_PER_SECOND)} words of speech`);
    expect(directive(20)).toContain("50 words of speech");
  });

  it("keeps the guide's other fundamentals", () => {
    const text = directive(8);
    expect(text).toMatch(/present tense/i);
    expect(text).toMatch(/six short visual and motion sentences at most/i);
    expect(text).toMatch(/spoken lines are additional/i);
    expect(text).toMatch(/never through an emotional label/i);
  });
});

/**
 * A lineage that changed mid-life. Verified against live WanGP schemas:
 * `ltx2_22B_distilled_1_1` declares `negative_prompt`; every `ltx2_25_*`
 * checkpoint dropped it, so an exclusion routed on the family alone was
 * written into a manifest that discards the field.
 */
describe("whether an exclusion reaches the render", () => {
  it("passes it through where the checkpoint declares the field", () => {
    expect(negativePromptReaches("ltx", true)).toBe(true);
    expect(negativePromptReaches("wan", true)).toBe(true);
  });

  it("withholds it from an LTX checkpoint that dropped the field", () => {
    expect(negativePromptReaches("ltx", false)).toBe(false);
  });

  /** Nothing has read a schema, so the family's answer stands. */
  it("keeps the family's answer when the schema is unknown", () => {
    expect(negativePromptReaches("ltx", undefined)).toBe(true);
    expect(negativePromptReaches("flux", undefined)).toBe(false);
  });

  /** FLUX declares the field and ignores it, so a schema must not re-enable it. */
  it("never lets a schema grant a negative the family ignores", () => {
    expect(negativePromptReaches("flux", true)).toBe(false);
    expect(negativePromptReaches("krea", true)).toBe(false);
    expect(negativePromptReaches("minimax", true)).toBe(false);
  });
});

/**
 * SPEC-014 M3: on a v2 server an image job's exclusions are routed by the
 * model's own definition and the CFG it runs at, not by family. One case per
 * §15.3 row, through the real manifest builder.
 */
describe("routing a keyframe's exclusions by the guidance it runs at", () => {
  const PROMPT = "A ripe tomato on a plate.";
  const NEGATIVE = "red, distorted anatomy";

  afterEach(() => {
    setWangpClient(undefined);
    vi.restoreAllMocks();
  });

  const keyframe = (model: FixtureModelType, extra: Record<string, unknown> = {}) =>
    buildImageManifest({
      sceneId: "s1", purpose: "start_frame", modelStrategy: "auto", modelType: model,
      prompt: PROMPT, negativePrompt: NEGATIVE,
      // Fibo Edit Turbo edits; it refuses a text-only keyframe.
      ...(model === "fibo2_edit_turbo" ? { imageRefs: ["C:/refs/plate.png"] } : {}),
      ...extra,
    });

  it.each([
    ["krea2_turbo_edit", "folded"],
    ["krea2_raw", "sent"],
    ["krea2_raw_edit", "sent"],
    ["qwen_image_21_7B", "sent"],
    ["qwen_image_21_turbo_7B", "folded"],
    ["qwen_image_edit_plus_20B", "sent"],
    ["flux3_klein_nvfp4", "folded"],
    ["flux3_klein_base", "sent"],
    ["flux2_klein_base_9b", "sent"],
    ["flux2_klein_9b", "folded"],
    ["fibo2_dev", "sent"],
    ["fibo2_edit_turbo", "folded"],
    ["minimax_h3_image", "folded"],
    ["hidream_o1_dev", "folded"],
    ["z_image", "folded"],
    ["ming_image_0_2_design", "folded"],
  ] as const)("%s → %s", async (model, path) => {
    setWangpClient(new FixtureWangpClient([model]));
    const { settings } = await keyframe(model);

    if (path === "sent") {
      expect(settings.negative_prompt).toBe(NEGATIVE);
    } else {
      expect(settings.negative_prompt ?? "").toBe("");
      // "red" has no positive alternative, so only the anatomy clause is folded in.
      expect(String(settings.prompt)).toContain("anatomy");
    }
  });

  /** MCP v1 has no definition to read, so the family rules still decide. */
  it("routes by family on MCP v1, as before", async () => {
    class V1Client extends FixtureWangpClient {
      async getModelSchema(modelType: string): Promise<WangpModelSchema> {
        const { capabilities: _ignored, ...schema } = await super.getModelSchema(modelType);
        return schema;
      }
    }
    setWangpClient(new V1Client(["flux2_klein_base_9b", "qwen_image_21_turbo_7B"]));

    expect((await keyframe("flux2_klein_base_9b")).settings.negative_prompt ?? "").toBe("");
    expect((await keyframe("qwen_image_21_turbo_7B")).settings.negative_prompt).toBe(NEGATIVE);
  });

  it("logs the guidance and what became of the exclusions for every keyframe", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    setWangpClient(new FixtureWangpClient(["z_image"]));
    await keyframe("z_image");

    const line = log.mock.calls.map(([entry]) => String(entry))
      .find((entry) => entry.includes("wangp.image_settings.resolved"));
    expect(JSON.parse(line!)).toMatchObject({
      modelType: "z_image", guidance: null, guidanceSource: "recipe", guidanceActive: false,
      negativePath: "folded", negativeTerms: 2, profileSource: "definition",
    });
    const folded = log.mock.calls.map(([entry]) => String(entry))
      .find((entry) => entry.includes("wangp.negative.folded"));
    expect(JSON.parse(folded!)).toMatchObject({ reason: "guidance_off" });
  });

  describe("the CFG it runs at", () => {
    it("uses the user's value for that model over StoryForge's", async () => {
      setWangpClient(new FixtureWangpClient(["qwen_image_21_7B"]));
      const { settings } = await keyframe("qwen_image_21_7B", {
        guidanceOverrides: { imageGuidanceByModel: { qwen_image_21_7B: 5 } },
      });
      expect(settings.guidance_scale).toBe(5);
    });

    /** A guided Turbo is the point: with CFG raised, its negative starts to count. */
    it("routes by the value actually sent", async () => {
      setWangpClient(new FixtureWangpClient(["qwen_image_21_turbo_7B"]));
      const { settings } = await keyframe("qwen_image_21_turbo_7B", {
        guidanceOverrides: { imageGuidanceByModel: { qwen_image_21_turbo_7B: 3 } },
      });
      expect(settings.guidance_scale).toBe(3);
      expect(settings.negative_prompt).toBe(NEGATIVE);
    });

    it("ignores and logs a value for a model with no CFG setting", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      setWangpClient(new FixtureWangpClient(["krea2_turbo_edit"]));
      const { settings } = await keyframe("krea2_turbo_edit", {
        guidanceOverrides: { imageGuidanceByModel: { krea2_turbo_edit: 2 } },
      });

      expect(settings).not.toHaveProperty("guidance_scale");
      const line = log.mock.calls.map(([entry]) => String(entry))
        .find((entry) => entry.includes("wangp.image_settings.resolved"));
      expect(JSON.parse(line!)).toMatchObject({ guidanceOverrideIgnored: 2, guidanceSource: "recipe" });
    });

    it("refuses a value outside the model's published range", async () => {
      const bounded = (schema: WangpModelSchema): WangpModelSchema => ({
        ...schema,
        fields: schema.fields.map((field) => (field.name === "guidance_scale" ? { ...field, max: 10 } : field)),
      });
      setWangpClient(new FixtureWangpClient(["flux2_klein_base_9b"], undefined, bounded));
      await expect(keyframe("flux2_klein_base_9b", {
        guidanceOverrides: { imageGuidanceByModel: { flux2_klein_base_9b: 12 } },
      })).rejects.toThrow("flux2_klein_base_9b accepts Guidance (CFG) of at most 10; got 12.");
    });
  });
});

/** Clips never read the profile: their routing is the family rule it always was. */
describe("routing a clip's exclusions", () => {
  afterEach(() => setWangpClient(undefined));

  const clip = () => buildVideoManifest({
    sceneId: "s1", prompt: "A held shot of an empty road.", negativePrompt: "red, distorted anatomy",
    modelStrategy: "auto", modelType: "wan_i2v_14b",
  });

  it("still sends Wan its negative prompt", async () => {
    setWangpClient(new MockWangpClient());
    expect((await clip()).settings.negative_prompt).toBe("red, distorted anatomy");
  });

  it("still folds it for a checkpoint that dropped the field", async () => {
    class NoNegative extends MockWangpClient {
      async getModelSchema(modelType: string): Promise<WangpModelSchema> {
        const schema = await super.getModelSchema(modelType);
        const { negative_prompt: _dropped, ...defaultSettings } = schema.defaultSettings;
        return { ...schema, defaultSettings, fields: schema.fields.filter((field) => field.name !== "negative_prompt") };
      }
    }
    setWangpClient(new NoNegative());
    const { settings } = await clip();
    expect(settings.negative_prompt).toBeUndefined();
    expect(String(settings.prompt)).toContain("anatomy");
  });
});
