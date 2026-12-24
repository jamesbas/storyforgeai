import { describe, it, expect } from "vitest";
import { resolveResolution, stepFloorFor } from "@/lib/wangp/resolution";
import { imageModelProfile } from "@/lib/wangp/image-capabilities";
import { familyOfModel } from "@/lib/wangp/family";
import { catalogueEntry, v1Schema, v2Schema, type FixtureModelType } from "@/tests/fixtures/wangp-image-models";

/**
 * Frame size and quality.
 *
 * Both inputs were inert: every manifest wrote `DEFAULT_RESOLUTION` whatever
 * the project said, so a 9:16 short rendered landscape and draft/standard/high
 * changed nothing at all. The Help page described behaviour the build did not
 * have.
 */

const base = { fallback: "1280x720" as const };

describe("frame size from aspect ratio", () => {
  it("renders portrait for a vertical project", () => {
    expect(resolveResolution({ ...base, aspectRatio: "9:16", preset: "standard" })).toBe("720x1280");
  });

  it("renders square for a square project", () => {
    expect(resolveResolution({ ...base, aspectRatio: "1:1", preset: "standard" })).toBe("768x768");
  });

  it("scales along the preset", () => {
    expect(resolveResolution({ ...base, aspectRatio: "16:9", preset: "draft" })).toBe("848x480");
    expect(resolveResolution({ ...base, aspectRatio: "16:9", preset: "standard" })).toBe("1280x720");
    expect(resolveResolution({ ...base, aspectRatio: "16:9", preset: "high" })).toBe("1920x1088");
  });

  /** Every dimension must be a multiple of 16 or the model rejects it. */
  it("only produces sizes a diffusion model accepts", () => {
    for (const aspect of ["16:9", "9:16", "1:1"] as const) {
      for (const preset of ["draft", "standard", "high"] as const) {
        const [w, h] = resolveResolution({ ...base, aspectRatio: aspect, preset })
          .split("x")
          .map(Number);
        expect(w! % 16).toBe(0);
        expect(h! % 16).toBe(0);
      }
    }
  });

  /** Custom is the escape hatch: we cannot infer a shape, so the env value stands. */
  it("uses the configured fallback for a custom ratio", () => {
    expect(resolveResolution({ ...base, aspectRatio: "custom", preset: "high" })).toBe("1280x720");
  });
});

/**
 * H3's `vae_block_size` is 32 and WanGP floors every dimension onto it, which
 * is why its own UI lists 1280x704. These are the sizes Wan2GP renders.
 */
describe("MiniMax H3's 32-pixel grid", () => {
  it.each([
    ["16:9", "draft", "832x480"],
    ["16:9", "standard", "1280x704"],
    ["16:9", "high", "1920x1088"],
    ["9:16", "standard", "704x1280"],
    ["1:1", "high", "1024x1024"],
  ] as const)("renders %s %s at %s", (aspectRatio, preset, expected) => {
    for (const family of ["minimax", "minimax_ref2va"] as const) {
      expect(resolveResolution({ ...base, aspectRatio, preset, family })).toBe(expected);
    }
  });

  it("stays within WanGP's 2048x2048 budget for H3 at every preset", () => {
    for (const aspectRatio of ["16:9", "9:16", "1:1"] as const) {
      for (const preset of ["draft", "standard", "high"] as const) {
        const [w, h] = resolveResolution({ ...base, aspectRatio, preset, family: "minimax" })
          .split("x")
          .map(Number);
        expect(w! % 32).toBe(0);
        expect(h! % 32).toBe(0);
        expect(w! * h!).toBeLessThanOrEqual(2048 * 2048);
      }
    }
  });

  it("leaves other families on the table's 16-pixel sizes", () => {
    expect(resolveResolution({ ...base, aspectRatio: "16:9", preset: "standard", family: "wan" }))
      .toBe("1280x720");
  });
});

describe("snapping to what the model offers", () => {
  it("keeps an exact match", () => {
    expect(
      resolveResolution({
        ...base,
        aspectRatio: "16:9",
        preset: "standard",
        allowed: ["640x480", "1280x720", "1920x1088"],
      }),
    ).toBe("1280x720");
  });

  it("takes the closest offered size by pixel count", () => {
    // Target for 16:9 high is 1920x1088; 2048x1152 is far nearer than 848x480.
    expect(
      resolveResolution({
        ...base,
        aspectRatio: "16:9",
        preset: "high",
        allowed: ["848x480", "2048x1152"],
      }),
    ).toBe("2048x1152");
  });

  /**
   * A portrait project must never be snapped to a landscape size. Rendering the
   * wrong shape is a worse answer than rendering a slightly wrong size.
   */
  it("never crosses orientation", () => {
    expect(
      resolveResolution({
        ...base,
        aspectRatio: "9:16",
        preset: "standard",
        allowed: ["1280x720", "1920x1088", "544x960"],
      }),
    ).toBe("544x960");
  });

  /** MiniMax H3 Image's own list: by pixels alone, every 16:9 project got its 3:2 size. */
  it.each([
    ["16:9", "2720x1536"],
    ["9:16", "1536x2720"],
    ["1:1", "2048x2048"],
  ] as const)("keeps a %s project's shape at every quality on H3 Image", (aspectRatio, expected) => {
    const allowed = [
      "4096x4096", "4736x3552", "3552x4736", "5024x3360", "3360x5024", "5472x3072", "3072x5472", "6272x2688",
      "2688x6272", "2048x2048", "2368x1760", "1760x2368", "2496x1664", "1664x2496", "2720x1536", "1536x2720",
    ];
    for (const preset of ["draft", "standard", "high"] as const) {
      expect(resolveResolution({ ...base, aspectRatio, preset, family: "minimax", allowed })).toBe(expected);
    }
  });

  it("still takes the nearest pixel count among sizes of the right shape", () => {
    const allowed = ["2048x1152", "1440x960", "1024x576"];
    expect(resolveResolution({ ...base, aspectRatio: "16:9", preset: "standard", allowed })).toBe("1024x576");
    expect(resolveResolution({ ...base, aspectRatio: "16:9", preset: "high", allowed })).toBe("2048x1152");
  });

  it("falls back to the target when the offered list is unparseable", () => {
    expect(
      resolveResolution({
        ...base,
        aspectRatio: "16:9",
        preset: "standard",
        allowed: ["auto", "native"],
      }),
    ).toBe("1280x720");
  });
});

describe("the step floor", () => {
  it("scales with the preset", () => {
    expect(stepFloorFor("draft", 30)).toBe(18);
    expect(stepFloorFor("standard", 30)).toBe(30);
    expect(stepFloorFor("high", 30)).toBe(45);
    // Native without a trusted recipe renders at High, so it takes High's floor.
    expect(stepFloorFor("native", 30)).toBe(45);
  });

  it("never drops below one step", () => {
    expect(stepFloorFor("draft", 1)).toBe(1);
  });
});

/**
 * Native is the rendering model's own size where one has been measured
 * (SPEC-014 M5); anywhere else it is High (Q3).
 */
describe("the Native keyframe size", () => {
  const native = (modelType: FixtureModelType, aspectRatio: "16:9" | "9:16" | "1:1" | "custom", schema = v2Schema(modelType)) => {
    const model = catalogueEntry(modelType);
    return resolveResolution({
      ...base,
      aspectRatio,
      preset: "native",
      family: familyOfModel(model),
      native: imageModelProfile(schema, model).native?.sizes,
    });
  };

  it.each([
    ["minimax_h3_image", "16:9", "5472x3072"],
    ["minimax_h3_image", "9:16", "3072x5472"],
    ["minimax_h3_image", "1:1", "4096x4096"],
    ["qwen_image_21_7B", "16:9", "2752x1536"],
    ["qwen_image_21_7B", "9:16", "1536x2752"],
    ["qwen_image_21_7B", "1:1", "2048x2048"],
    ["flux3_klein_nvfp4", "16:9", "2048x1152"],
    ["flux3_klein_nvfp4", "9:16", "1152x2048"],
    // No square size was measured for FLUX 3, and none at all for Krea 2.
    ["flux3_klein_nvfp4", "1:1", "1024x1024"],
    ["krea2_turbo_edit", "16:9", "1920x1088"],
    ["krea2_turbo_edit", "9:16", "1088x1920"],
    ["krea2_turbo_edit", "1:1", "1024x1024"],
  ] as const)("renders %s at %s as %s", (modelType, aspectRatio, expected) => {
    expect(native(modelType, aspectRatio)).toBe(expected);
  });

  it("keeps the configured size for a custom aspect ratio", () => {
    expect(native("qwen_image_21_7B", "custom")).toBe(base.fallback);
  });

  it("renders at High without a definition profile (MCP v1)", () => {
    expect(native("minimax_h3_image", "16:9", v1Schema("minimax_h3_image"))).toBe("1920x1088");
    expect(native("qwen_image_21_7B", "9:16", v1Schema("qwen_image_21_7B"))).toBe("1088x1920");
  });
});
