import { describe, it, expect } from "vitest";
import { checkImagePromptFit, checkPromptFamily, promptsPredateGuidance } from "@/lib/agents/prompt-family";
import { familyLabel } from "@/lib/wangp/family";
import { namedImageRenderTarget } from "@/lib/wangp/image-capabilities";

/**
 * Noticing that a prompt was written for a model the project no longer uses.
 *
 * The failure this guards against is silent by nature: a clip prompt written
 * for LTX renders perfectly well on H3, it is simply far too short and uses the
 * wrong camera words. Nothing in the output says so.
 */

const scene = (prompts: {
  videoSoundscape?: string;
  videoScore?: string;
  videoPromptFamily?: string;
}) => ({ prompts });

describe("a stamped storyboard", () => {
  it("spots prompts written for another family", () => {
    const check = checkPromptFamily({
      videoModel: "minimax_h3_fl2va",
      scenes: [scene({ videoPromptFamily: "ltx" })],
    });
    expect(check).toEqual({
      writtenFor: "ltx",
      certainty: "stamped",
      staleScenes: 1,
      totalScenes: 1,
      deferred: false,
    });
  });

  it("reports clip prompts that were deliberately never written, with or without a pin", () => {
    const scenes = [
      scene({ videoPromptFamily: "deferred" }),
      scene({ videoPromptFamily: "wan" }),
    ];
    for (const videoModel of ["minimax_h3_fl2va", undefined]) {
      expect(checkPromptFamily({ videoModel, scenes })).toEqual({
        writtenFor: "deferred",
        certainty: "stamped",
        staleScenes: 1,
        totalScenes: 2,
        deferred: true,
      });
    }
  });

  it("says nothing when the family still matches", () => {
    expect(
      checkPromptFamily({
        videoModel: "minimax_h3_fl2va",
        scenes: [scene({ videoPromptFamily: "minimax" })],
      }),
    ).toBeNull();
  });

  it("treats the two H3 variants as different", () => {
    expect(
      checkPromptFamily({
        videoModel: "minimax_h3_ref2va",
        scenes: [scene({ videoPromptFamily: "minimax" })],
      })?.writtenFor,
    ).toBe("minimax");
  });
});

describe("a storyboard written before the stamp existed", () => {
  // `videoSoundscape` is requested by one branch of the directive only, so its
  // presence identifies the author even with no stamp to read.
  it("infers that H3 did not write prompts carrying no soundscape", () => {
    const check = checkPromptFamily({
      videoModel: "minimax_h3_fl2va",
      scenes: [scene({}), scene({})],
    });
    expect(check?.certainty).toBe("inferred");
  });

  it("infers that H3 did write prompts carrying one", () => {
    expect(
      checkPromptFamily({
        videoModel: "minimax_h3_fl2va",
        scenes: [scene({ videoSoundscape: "Rain on glass." })],
      }),
    ).toBeNull();
  });

  it("catches the reverse move, away from H3", () => {
    const check = checkPromptFamily({
      videoModel: "ltx2_22B_distilled_1_1",
      scenes: [scene({ videoSoundscape: "Rain on glass." })],
    });
    expect(check).toMatchObject({ writtenFor: "minimax", certainty: "inferred" });
  });

  it("stays quiet where the inference proves nothing", () => {
    // Neither family asks for the field, so its absence says nothing at all.
    expect(
      checkPromptFamily({ videoModel: "ltx2_22B_distilled_1_1", scenes: [scene({})] }),
    ).toBeNull();
  });

  it("prefers the stamp over the inference when both are available", () => {
    expect(
      checkPromptFamily({
        videoModel: "minimax_h3_fl2va",
        scenes: [scene({ videoPromptFamily: "minimax" })],
      }),
    ).toBeNull();
  });
});

describe("a partly stale storyboard", () => {
  // The case that motivated counting: one good scene used to silence the rest.
  it("warns when only some scenes look wrong", () => {
    const check = checkPromptFamily({
      videoModel: "minimax_h3_fl2va",
      scenes: [scene({ videoSoundscape: "Rain on glass." }), scene({}), scene({})],
    });
    expect(check).toMatchObject({ staleScenes: 2, totalScenes: 3, certainty: "inferred" });
  });

  it("counts a half-rewritten storyboard", () => {
    const check = checkPromptFamily({
      videoModel: "minimax_h3_fl2va",
      scenes: [scene({ videoPromptFamily: "minimax" }), scene({ videoPromptFamily: "ltx" })],
    });
    expect(check).toMatchObject({ staleScenes: 1, totalScenes: 2, writtenFor: "ltx" });
  });

  it("accepts a score alone as evidence H3 wrote the scene", () => {
    // A shot with no ambience but a score is still an H3-written scene.
    expect(
      checkPromptFamily({
        videoModel: "minimax_h3_fl2va",
        scenes: [scene({ videoScore: "Low strings, slow." })],
      }),
    ).toBeNull();
  });

  it("ignores whitespace masquerading as an answer", () => {
    const check = checkPromptFamily({
      videoModel: "minimax_h3_fl2va",
      scenes: [scene({ videoSoundscape: "   " })],
    });
    expect(check?.staleScenes).toBe(1);
  });
});

describe("cases that must never warn", () => {
  it("claims nothing when no model is pinned", () => {
    expect(checkPromptFamily({ videoModel: undefined, scenes: [scene({})] })).toBeNull();
  });

  it("claims nothing for an unrecognised model", () => {
    expect(checkPromptFamily({ videoModel: "some_new_thing", scenes: [scene({})] })).toBeNull();
  });

  it("claims nothing without a storyboard", () => {
    expect(checkPromptFamily({ videoModel: "minimax_h3_fl2va", scenes: [] })).toBeNull();
  });
});

describe("guidance that has moved on", () => {
  // A prompt can be stale because the wording the agents were given changed,
  // with nothing about the project having moved — which the family check
  // cannot see, and which left the rewrite unreachable when it was the only
  // thing wrong.
  it("spots a scene written under an older version", () => {
    expect(promptsPredateGuidance(["video-prompt-v1"], "video-prompt-v2")).toBe(true);
  });

  it("stays quiet when every scene is current", () => {
    expect(promptsPredateGuidance(["video-prompt-v2", "video-prompt-v2"], "video-prompt-v2")).toBe(
      false,
    );
  });

  it("claims nothing for a scene with no recorded version", () => {
    expect(promptsPredateGuidance([undefined, undefined], "video-prompt-v2")).toBe(false);
  });

  it("flags a partly rewritten storyboard", () => {
    expect(promptsPredateGuidance(["video-prompt-v2", "video-prompt-v1"], "video-prompt-v2")).toBe(
      true,
    );
  });
});

describe("familyLabel", () => {
  it("names both H3 variants apart", () => {
    expect(familyLabel("minimax")).toContain("first and last");
    expect(familyLabel("minimax_ref2va")).toContain("reference");
  });

  it("falls back rather than showing a raw token", () => {
    expect(familyLabel(undefined)).toBe("an unrecognised model");
    expect(familyLabel("not_a_family")).toBe("an unrecognised model");
  });
});

/**
 * SPEC-014 M4: keyframe prompts longer than the model they render on reads.
 * The 22-of-34 case: a storyboard written for Qwen Image 2.1 (no ceiling, 416–441
 * words) rendered on Krea 2, which stops at about 370.
 */
describe("keyframe prompts that do not fit the rendering model", () => {
  const words = (count: number) =>
    `Medium shot, eye level. ${Array.from({ length: count - 4 }, (_, i) => `w${i}`).join(" ")}`;
  const frame = (id: string, length: number, stamp: { imagePromptFamily?: string; imagePromptCeiling?: number } = {}) => ({
    id,
    prompts: { startFramePrompt: words(length), endFramePrompt: words(Math.min(length, 120)), ...stamp },
  });
  const krea = namedImageRenderTarget({ pin: "krea2_turbo_general_edit_v2" });
  const flux2 = namedImageRenderTarget({ pin: "flux2_klein_9b" });
  const zImage = namedImageRenderTarget({ pin: "z_image" });
  const h3 = namedImageRenderTarget({ pin: "minimax_h3_image" });

  it("flags scenes written for a long-context model and rendering on Krea", () => {
    const scenes = [
      frame("s1", 416, { imagePromptFamily: "qwen21" }),
      frame("s2", 441, { imagePromptFamily: "qwen21" }),
      frame("s3", 200, { imagePromptFamily: "qwen21" }),
    ];
    expect(checkImagePromptFit({ target: krea, scenes })).toEqual({
      staleScenes: 2,
      staleSceneIds: ["s1", "s2"],
      totalScenes: 3,
      writtenFor: "qwen21",
      certainty: "stamped",
    });
  });

  it("leaves scenes sized for a 512-token model alone on another one", () => {
    expect(checkImagePromptFit({
      target: flux2,
      scenes: [frame("s1", 340, { imagePromptFamily: "krea", imagePromptCeiling: 350 })],
    })).toBeNull();
  });

  it("infers it from length alone where a scene has no stamp", () => {
    expect(checkImagePromptFit({ target: zImage, scenes: [frame("s1", 441)] })).toMatchObject({
      staleScenes: 1, staleSceneIds: ["s1"], writtenFor: "unknown", certainty: "inferred",
    });
  });

  it("does not flag an unstamped scene that already fits", () => {
    expect(checkImagePromptFit({ target: zImage, scenes: [frame("s1", 300)] })).toBeNull();
  });

  it("claims nothing for a model that reads long prompts", () => {
    expect(checkImagePromptFit({ target: h3, scenes: [frame("s1", 900)] })).toBeNull();
  });

  it("reads an edit prompt too", () => {
    const scene = frame("s1", 100);
    scene.prompts = { ...scene.prompts, endFrameEditPrompt: words(400) } as typeof scene.prompts;
    expect(checkImagePromptFit({ target: krea, scenes: [scene] })?.staleSceneIds).toEqual(["s1"]);
  });

  it("follows the short-context limit the user saved", () => {
    const raised = namedImageRenderTarget({ pin: "krea2_turbo", settings: { shortEncoderMaxWords: 500 } });
    expect(checkImagePromptFit({ target: raised, scenes: [frame("s1", 441)] })).toBeNull();
  });

  it("clears once the rewrite has stamped the scenes for this ceiling", () => {
    expect(checkImagePromptFit({
      target: krea,
      scenes: [frame("s1", 350, { imagePromptFamily: "krea", imagePromptCeiling: 350 })],
    })).toBeNull();
  });
});
