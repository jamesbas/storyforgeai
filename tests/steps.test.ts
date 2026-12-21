import { afterEach, describe, it, expect, vi } from "vitest";
import {
  applyImageStepsPatch,
  foldLegacyImageSteps,
  imageStepOverride,
  resolveSteps,
} from "@/lib/wangp/steps";
import { stepFloorFor } from "@/lib/wangp/resolution";
import { buildVideoManifest, previewImageSteps } from "@/lib/services/wangp-service";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import { setWangpClient } from "@/lib/wangp/factory";
import type { LoraSelection } from "@/lib/schemas/lora";
import type { KeyframeResolutionPreset, ResolutionPreset } from "@/lib/types";
import {
  catalogueEntry,
  v1Schema,
  v2Schema,
  type FixtureModelType,
} from "@/tests/fixtures/wangp-image-models";

/**
 * Denoising step counts.
 *
 * WanGP servers before 21.33 reported saved UI state as a model's defaults.
 * `qwen_image_edit_plus2_20B` came back with `num_inference_steps: 4`,
 * `guidance_scale: 1` and a Lightning accelerator LoRA already attached — tuned
 * as a set. StoryForgeAI writes `activated_loras` on every job, so the
 * accelerator was stripped and the four steps survived, and every keyframe came
 * back a smear. That rule still holds for video and for untrusted servers.
 */

const lora = (name: string): LoraSelection => ({ name, strength: 1 });
const FLOOR = 30;

describe("when nothing is accelerating the model", () => {
  /** The exact case that produced the smeared frames. */
  it("raises a Lightning-tuned default to the floor", () => {
    expect(
      resolveSteps({
        modelType: "qwen_image_edit_plus2_20B",
        modelDefault: 4,
        loras: [],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 30, reason: "floor" });
  });

  /** A model asking for more than the floor knows better than the floor does. */
  it("leaves a higher default alone", () => {
    expect(
      resolveSteps({
        modelType: "flux2_klein_base_9b",
        modelDefault: 50,
        loras: [],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 50, reason: "model_default" });
  });

  it("uses the floor when the model declares no step count", () => {
    expect(
      resolveSteps({
        modelType: "some_model",
        modelDefault: undefined,
        loras: [],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 30, reason: "floor" });
  });
});

describe("when something is accelerating the model", () => {
  /** An 8-step LoRA run at 4 is half-denoised; run at 30 it is over-cooked. */
  it("takes the step count named in the LoRA's filename", () => {
    expect(
      resolveSteps({
        modelType: "qwen_image_edit_plus2_20B",
        modelDefault: 4,
        loras: [lora("Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16.safetensors")],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 8, reason: "lora_step_hint" });
  });

  it("reads other spellings of the hint", () => {
    for (const [name, steps] of [
      ["model-lightning-4step.safetensors", 4],
      ["Hyper-SD-12_steps.safetensors", 12],
      ["lcm-lora-6 steps.safetensors", 6],
      // `_` is a word character, so a `\b` guard missed every hint buried
      // mid-filename. This is MiniMax's own H3 accelerator.
      ["minimax_h3_turbo_4step_ckpt500.safetensors", 4],
      ["minimax_h3_turbo_4steps_ckpt500.safetensors", 4],
      ["hyper_8_steps_bar.safetensors", 8],
    ] as const) {
      expect(
        resolveSteps({
          modelType: "m",
          modelDefault: 4,
          loras: [lora(name)],
          override: undefined,
          floor: FLOOR,
        }),
      ).toEqual({ steps, reason: "lora_step_hint" });
    }
  });

  /** A number that only looks like a hint must not be read as one. */
  it("ignores a count that runs straight into another word", () => {
    expect(
      resolveSteps({
        modelType: "m",
        modelDefault: 6,
        loras: [lora("turbo_4stepsize.safetensors")],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 6, reason: "accelerated" });
  });

  /** No readable count, but the stack is clearly tuned — do not raise it. */
  it("leaves the model default alone for an unlabelled accelerator", () => {
    expect(
      resolveSteps({
        modelType: "qwen_image_edit_plus2_20B",
        modelDefault: 4,
        loras: [lora("qwen-turbo-accelerator.safetensors")],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 4, reason: "accelerated" });
  });

  /**
   * A distilled model needs no LoRA to be fast. Raising LTX-2 distilled from 8
   * to 30 would quadruple every clip for no gain.
   */
  it("leaves a distilled model alone", () => {
    expect(
      resolveSteps({
        modelType: "ltx2_22B_distilled_1_1",
        modelDefault: 8,
        loras: [],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 8, reason: "accelerated" });
  });

  /** A non-accelerator LoRA in the stack must not suppress the floor. */
  it("ignores an ordinary LoRA", () => {
    expect(
      resolveSteps({
        modelType: "qwen_image_edit_plus2_20B",
        modelDefault: 4,
        loras: [lora("Qwen_Snofs_1_3.safetensors")],
        override: undefined,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 30, reason: "floor" });
  });
});

describe("the project override", () => {
  it("wins over everything else", () => {
    expect(
      resolveSteps({
        modelType: "ltx2_22B_distilled_1_1",
        modelDefault: 8,
        loras: [lora("lightning-8steps.safetensors")],
        override: 12,
        floor: FLOOR,
      }),
    ).toEqual({ steps: 12, reason: "project_override" });
  });
});

describe("the resolution preset's step floor", () => {
  /**
   * The floor scales with the preset, but it is the *last* rule consulted. An
   * 8-step Lightning LoRA must run at 8 steps at every preset: raising it to
   * match "high" over-cooks the image just as surely as 4 steps under-cooks it.
   * The preset buys resolution here, not steps.
   */
  it("never moves a LoRA's required step count", () => {
    for (const preset of ["draft", "standard", "high"] as const) {
      expect(
        resolveSteps({
          modelType: "qwen_image_edit_plus2_20B",
          modelDefault: 4,
          loras: [lora("Qwen-Image-Edit-2511-Lightning-8steps.safetensors")],
          override: undefined,
          floor: stepFloorFor(preset, FLOOR),
        }),
      ).toEqual({ steps: 8, reason: "lora_step_hint" });
    }
  });

  /** Nor an accelerated model that declares its own count. */
  it("never moves an accelerated model's own count", () => {
    for (const preset of ["draft", "standard", "high"] as const) {
      expect(
        resolveSteps({
          modelType: "ltx2_22B_distilled_1_1",
          modelDefault: 8,
          loras: [],
          override: undefined,
          floor: stepFloorFor(preset, FLOOR),
        }),
      ).toEqual({ steps: 8, reason: "accelerated" });
    }
  });

  /** It does scale an ordinary model, which is the whole point of the preset. */
  it("scales an unaccelerated model", () => {
    const stepsAt = (preset: "draft" | "standard" | "high") =>
      resolveSteps({
        modelType: "flux2_klein_base_9b",
        modelDefault: undefined,
        loras: [],
        override: undefined,
        floor: stepFloorFor(preset, FLOOR),
      })?.steps;

    expect(stepsAt("draft")).toBe(18);
    expect(stepsAt("standard")).toBe(30);
    expect(stepsAt("high")).toBe(45);
  });
});

/**
 * SPEC-014 M2: image steps follow the rendering model's own recipe.
 *
 * Wan2GP 21.33 publishes pristine defaults, so on a v2 server at 1.30.0 or later
 * the recipe is the count at every preset (D2). "Today" is what the same model
 * resolved to before, and what v1 and older servers still resolve to.
 */
const PRESETS: readonly ResolutionPreset[] = ["draft", "standard", "high"];

type Row = {
  model: FixtureModelType;
  today: [number, number, number];
  after: number;
  reason: "accelerated" | "recipe" | "model_guidance";
};

const TABLE: Row[] = [
  { model: "krea2_turbo_edit", today: [8, 8, 8], after: 8, reason: "accelerated" },
  { model: "krea2_turbo", today: [8, 8, 8], after: 8, reason: "accelerated" },
  { model: "krea2_raw", today: [52, 52, 52], after: 52, reason: "recipe" },
  { model: "krea2_raw_edit", today: [20, 30, 45], after: 20, reason: "recipe" },
  { model: "qwen_image_21_7B", today: [40, 40, 45], after: 40, reason: "recipe" },
  { model: "qwen_image_21_turbo_7B", today: [8, 8, 8], after: 8, reason: "accelerated" },
  { model: "flux3_klein_nvfp4", today: [18, 30, 45], after: 16, reason: "accelerated" },
  { model: "flux3_klein_base", today: [50, 50, 50], after: 50, reason: "recipe" },
  { model: "flux2_klein_9b", today: [18, 30, 45], after: 4, reason: "accelerated" },
  { model: "flux2_klein_4b", today: [18, 30, 45], after: 4, reason: "accelerated" },
  { model: "flux2_klein_base_9b", today: [30, 30, 45], after: 30, reason: "recipe" },
  { model: "fibo2_dev", today: [50, 50, 50], after: 50, reason: "recipe" },
  { model: "fibo2_edit_turbo", today: [4, 4, 4], after: 4, reason: "model_guidance" },
  { model: "minimax_h3_image", today: [18, 30, 45], after: 6, reason: "accelerated" },
  { model: "z_image", today: [18, 30, 45], after: 8, reason: "accelerated" },
  { model: "hidream_o1_dev", today: [28, 30, 45], after: 28, reason: "accelerated" },
  { model: "ming_image_0_2_design", today: [18, 30, 45], after: 12, reason: "recipe" },
  { model: "ideogram4_turbotime", today: [8, 8, 8], after: 8, reason: "accelerated" },
];

const imageSteps = (
  model: FixtureModelType,
  schema: ReturnType<typeof v2Schema>,
  preset: KeyframeResolutionPreset,
  overrides = {},
  loras: LoraSelection[] = [],
) => previewImageSteps(catalogueEntry(model), schema, loras, overrides, preset);

describe("image steps on a trusted recipe", () => {
  it.each(TABLE)("$model runs $after at every preset", ({ model, after, reason }) => {
    for (const preset of PRESETS) {
      expect(imageSteps(model, v2Schema(model), preset)).toMatchObject({ steps: after, reason });
    }
  });

  it.each(TABLE)("$model on MCP v1 resolves as before", ({ model, today }) => {
    expect(PRESETS.map((preset) => imageSteps(model, v1Schema(model), preset)?.steps)).toEqual(today);
  });

  /** Q1: below 1.30.0 the defaults may be saved UI state, so the definition is not evidence either. */
  it.each(TABLE)("$model on a 1.29.9 server resolves as before", ({ model, today }) => {
    const schema = v2Schema(model, { serverVersion: "1.29.9" });
    expect(PRESETS.map((preset) => imageSteps(model, schema, preset)?.steps)).toEqual(today);
  });

  it("still lets an accelerator LoRA's named count win", () => {
    const lightning = [lora("Qwen-Image-2.1-Lightning-8steps.safetensors")];
    expect(imageSteps("qwen_image_21_7B", v2Schema("qwen_image_21_7B"), "high", {}, lightning))
      .toMatchObject({ steps: 8, reason: "lora_step_hint", lora: lightning[0]!.name });
  });

  /** The two projects in the render history that ran a count set for another model. */
  it("keeps a legacy count on the model it was pinned to, as carried over", () => {
    expect(imageSteps("qwen_image_21_7B", v2Schema("qwen_image_21_7B"), "standard", {
      imageModel: "qwen_image_21_7B", imageSteps: 12,
    })).toMatchObject({ steps: 12, reason: "project_override", override: { migrated: true } });
  });

  it("does not hand a legacy count to a substituted model", () => {
    expect(imageSteps("qwen_image_21_7B", v2Schema("qwen_image_21_7B"), "standard", {
      imageModel: "krea2_turbo", imageSteps: 12,
    })).toMatchObject({ steps: 40, reason: "recipe" });
  });

  /** SPEC-014 M5: Native changes the frame size, never a trusted recipe. */
  it.each(TABLE)("$model keeps its recipe at Native, and High's floor on v1", ({ model, today, after, reason }) => {
    expect(imageSteps(model, v2Schema(model), "native")).toMatchObject({ steps: after, reason });
    expect(imageSteps(model, v1Schema(model), "native")?.steps).toBe(today[2]);
  });
});

describe("video steps", () => {
  afterEach(() => setWangpClient(undefined));

  /** The image change must not move a single clip. */
  it("still scale the floor with the clip preset", async () => {
    setWangpClient(new MockWangpClient());
    const stepsAt = async (resolutionPreset: ResolutionPreset) => (await buildVideoManifest({
      sceneId: "s1",
      prompt: "A held shot of an empty road.",
      modelStrategy: "auto",
      modelType: "wan_i2v_14b",
      frame: { aspectRatio: "16:9", resolutionPreset },
    })).settings.num_inference_steps;

    expect(await stepsAt("draft")).toBe(18);
    expect(await stepsAt("high")).toBe(45);
  });
});

describe("imageStepOverride", () => {
  afterEach(() => vi.restoreAllMocks());

  it("prefers the rendering model's own entry", () => {
    expect(imageStepOverride(
      { imageModel: "krea2_turbo", imageSteps: 20, imageStepsByModel: { krea2_turbo: 12 } },
      "krea2_turbo",
    )).toEqual({ steps: 12, reason: "project_override" });
  });

  it("reads a legacy count only for its pin, or for anything when unpinned", () => {
    expect(imageStepOverride({ imageModel: "krea2_turbo", imageSteps: 12 }, "krea2_turbo"))
      .toEqual({ steps: 12, reason: "project_override", migrated: true });
    expect(imageStepOverride({ imageModel: "krea2_turbo", imageSteps: 12 }, "qwen_image_21_7B"))
      .toBeUndefined();
    expect(imageStepOverride({ imageSteps: 12 }, "qwen_image_21_7B"))
      .toEqual({ steps: 12, reason: "legacy_override" });
  });

  it.each([0, 201, 7.5])("ignores and logs a stored %s", (value) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

    expect(imageStepOverride({ imageStepsByModel: { krea2_turbo: value } }, "krea2_turbo")).toBeUndefined();
    expect(log.mock.calls.some(([line]) => String(line).includes("wangp.steps.override_ignored"))).toBe(true);
  });
});

describe("folding the legacy count", () => {
  it("files it under its pin once, leaving an existing entry alone", () => {
    const once = foldLegacyImageSteps({
      imageModel: "krea2_turbo", imageSteps: 12, imageStepsByModel: { qwen_image_21_7B: 40 },
    });
    expect(once).toMatchObject({ imageSteps: undefined, imageStepsByModel: { krea2_turbo: 12, qwen_image_21_7B: 40 } });
    expect(foldLegacyImageSteps(once)).toEqual(once);

    expect(foldLegacyImageSteps({ imageModel: "krea2_turbo", imageSteps: 12, imageStepsByModel: { krea2_turbo: 9 } })
      .imageStepsByModel).toEqual({ krea2_turbo: 9 });
    expect(foldLegacyImageSteps({ imageSteps: 12 })).toEqual({ imageSteps: 12 });
  });

  it("files it under the old pin when the same write changes the pin", () => {
    expect(applyImageStepsPatch({ imageModel: "krea2_turbo", imageSteps: 12 }, {}, "qwen_image_21_7B"))
      .toEqual({ imageSteps: undefined, imageStepsByModel: { krea2_turbo: 12 } });
  });

  /** Reset on a carried-over count has to remove it, not let the fold put it back. */
  it("lets a reset remove a carried-over count", () => {
    expect(applyImageStepsPatch(
      { imageModel: "qwen_image_21_7B", imageSteps: 12 },
      { imageStepsFor: { modelType: "qwen_image_21_7B", steps: null } },
      "qwen_image_21_7B",
    )).toEqual({ imageSteps: undefined, imageStepsByModel: undefined });
  });

  it("treats the legacy field as a count for the pin, and null as clearing it", () => {
    expect(applyImageStepsPatch({ imageModel: "krea2_turbo" }, { imageSteps: 14 }, "krea2_turbo"))
      .toEqual({ imageSteps: undefined, imageStepsByModel: { krea2_turbo: 14 } });
    expect(applyImageStepsPatch({ imageSteps: 14 }, { imageSteps: null }, undefined))
      .toEqual({ imageSteps: undefined, imageStepsByModel: undefined });
  });
});
