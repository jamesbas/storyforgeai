import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "@/lib/config";
import { ValidationError } from "@/lib/errors";
import {
  buildImageManifest,
  previewImageGuidance,
  previewImageSteps,
} from "@/lib/services/wangp-service";
import {
  createProject,
  duplicateProject,
  getProjectRecord,
  importProject,
  updateProjectModels,
} from "@/lib/services/project-service";
import { parseAcceleratorProfile, profileGuidance } from "@/lib/wangp/accelerator-profile";
import { imageProfileAdvice, imageProfileNote, pickableImageProfiles } from "@/lib/wangp/image-profile-notes";
import { IMAGE_PROFILES } from "@/scripts/image-ab/tests";
import { setWangpClient } from "@/lib/wangp/factory";
import { resetLoraCatalogCache } from "@/lib/wangp/lora-catalog";
import type { WangpModelSchema } from "@/lib/schemas/wangp";
import {
  catalogueEntry,
  FixtureWangpClient,
  v2Schema,
  WANGP_IMAGE_PROFILES,
  type FixtureModelType,
} from "@/tests/fixtures/wangp-image-models";

/**
 * SPEC-016 P1: WanGP accelerator profiles on keyframes. A profile owns the step
 * count, CFG, sampler and custom settings it sets; the user's values for that
 * model are kept and reported as set aside.
 */

const VIGGLE = "accelerator_profile:qwen21/Viggle Turbo v0.2.1 6 Steps.json";
const PDMD4 = "accelerator_profile:minimax_h3_image/pDMD 4 Steps.json";
const TURBO_ALPHA = "accelerator_profile:flux/Turbo Alpha 10 Steps.json";

const applied = (model: FixtureModelType, id: string) =>
  parseAcceleratorProfile(id, WANGP_IMAGE_PROFILES[model]!.find((profile) => profile.id === id)!.content);
const VIGGLE_LORA = (WANGP_IMAGE_PROFILES.qwen_image_21_7B!.find((profile) => profile.id === VIGGLE)!
  .content.activated_loras as string[])[0];
const model = (modelType: FixtureModelType) => ({ ...catalogueEntry(modelType), name: modelType });

/** Live image schemas declare the LoRA and reference fields the fixtures leave out. */
const withLoras = (schema: WangpModelSchema): WangpModelSchema => ({
  ...schema,
  fields: [
    ...schema.fields,
    { name: "activated_loras", type: "array" },
    { name: "loras_multipliers", type: "string" },
    { name: "negative_prompt", type: "string" },
  ],
});

afterEach(() => {
  setWangpClient(undefined);
  vi.restoreAllMocks();
});

describe("the step count under an accelerator profile", () => {
  const qwen = model("qwen_image_21_7B");
  const schema = v2Schema("qwen_image_21_7B");

  it("is the profile's, at any preset, with the user's count for the model set aside", () => {
    const decision = previewImageSteps(
      qwen, schema, [], { imageStepsByModel: { qwen_image_21_7B: 50 } }, "high", undefined, undefined,
      applied("qwen_image_21_7B", VIGGLE),
    );
    expect(decision).toMatchObject({ steps: 6, reason: "accelerator_profile", setAside: 50 });
    expect(decision).not.toHaveProperty("override");
  });

  it("still yields to an absolute count from a script", () => {
    const decision = previewImageSteps(qwen, schema, [], {}, "high", 12, undefined, applied("qwen_image_21_7B", VIGGLE));
    expect(decision).toMatchObject({ steps: 12, reason: "project_override" });
  });

  it("falls through to the usual resolution when the profile sets no count", () => {
    const countless = parseAcceleratorProfile("accelerator_profile:qwen21/Sampler only.json", { sample_solver: "pruna" });
    expect(previewImageSteps(qwen, schema, [], {}, "high", undefined, undefined, countless))
      .toEqual(previewImageSteps(qwen, schema, [], {}, "high"));
  });
});

describe("the CFG under an accelerator profile", () => {
  it("is the profile's, written by the profile, with the user's value set aside", () => {
    const decision = previewImageGuidance(
      model("qwen_image_21_7B"), v2Schema("qwen_image_21_7B"), { imageGuidanceByModel: { qwen_image_21_7B: 5 } },
      undefined, applied("qwen_image_21_7B", VIGGLE),
    );
    expect(decision).toEqual({ effective: 1, source: "accelerator_profile", setAside: 5 });
  });

  it("follows the usual rules under a profile that sets none", () => {
    const turboAlpha = applied("flux_krea", TURBO_ALPHA);
    expect(profileGuidance(turboAlpha)).toBeUndefined();
    const flux = model("flux_krea");
    const schema = v2Schema("flux_krea");
    expect(previewImageGuidance(flux, schema, {}, undefined, turboAlpha)).toEqual(previewImageGuidance(flux, schema, {}));
  });
});

describe("a keyframe rendered under an accelerator profile", () => {
  const render = (
    modelType: FixtureModelType,
    extra: Partial<Parameters<typeof buildImageManifest>[0]> = {},
    served: FixtureModelType[] = [modelType],
  ) => {
    setWangpClient(new FixtureWangpClient(served, undefined, withLoras));
    return buildImageManifest({
      sceneId: "s1", purpose: "start_frame", modelStrategy: "auto", modelType, seed: 7,
      prompt: "Medium shot, eye level. A lighthouse keeper climbs the spiral stair with a lantern.",
      negativePrompt: "blurry, low quality, distorted anatomy",
      ...extra,
    });
  };
  const profiles = (map: Record<string, string>) => ({ acceleratorProfiles: { imageAcceleratorProfiles: map } });

  it("runs the profile's steps, CFG, sampler and cache, and folds the exclusions at its CFG 1", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const standard = await render("qwen_image_21_7B");
    expect(standard.settings).toMatchObject({
      guidance_scale: 4, sample_solver: "default", negative_prompt: "blurry, low quality, distorted anatomy",
    });

    const manifest = await render("qwen_image_21_7B", profiles({ qwen_image_21_7B: VIGGLE }));
    expect(manifest.settings).toMatchObject({
      num_inference_steps: 6,
      guidance_scale: 1,
      sample_solver: "viggle_v02",
      custom_settings: { qwen21_kv_cache: "Disabled", rgba: "Disabled" },
      negative_prompt: "",
      activated_loras: [VIGGLE_LORA],
      loras_multipliers: "1",
    });
    expect(String(manifest.settings.prompt).length).toBeGreaterThan(String(standard.settings.prompt).length);
    const resolved = log.mock.calls.map(([entry]) => String(entry))
      .filter((entry) => entry.includes("wangp.image_settings.resolved"))
      .map((entry) => JSON.parse(entry) as Record<string, unknown>);
    expect(resolved.at(-1)).toMatchObject({
      guidance: 1, guidanceSource: "accelerator_profile", negativePath: "folded",
      acceleratorProfile: "Viggle Turbo v0.2.1 6 Steps",
    });
    expect(resolved[0]).not.toHaveProperty("acceleratorProfile");
  });

  it("puts the profile's LoRA first, replaces an accelerator LoRA and keeps a style LoRA", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "sf-profile-loras-"));
    const before = config.wangp.loraRoot;
    try {
      await fs.mkdir(path.join(root, "qwen21"));
      await fs.writeFile(path.join(root, "qwen21", "lighthouse-style.safetensors"), "x");
      await fs.writeFile(path.join(root, "qwen21", "qwen-image-2.1-lightning-8step.safetensors"), "x");
      Object.assign(config.wangp, { loraRoot: root });
      resetLoraCatalogCache();
      const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
      const manifest = await render("qwen_image_21_7B", {
        ...profiles({ qwen_image_21_7B: VIGGLE }),
        loras: [
          { name: "qwen-image-2.1-lightning-8step.safetensors", strength: 1 },
          { name: "lighthouse-style.safetensors", strength: 0.7 },
        ],
      });
      expect(manifest.settings.activated_loras).toEqual([
        VIGGLE_LORA,
        "lighthouse-style.safetensors",
      ]);
      expect(manifest.settings.loras_multipliers).toBe("1 0.7");
      const replaced = log.mock.calls.map(([entry]) => String(entry))
        .find((entry) => entry.includes("wangp.accelerator_profile.loras_replaced"));
      expect(JSON.parse(replaced!)).toMatchObject({
        profile: "Viggle Turbo v0.2.1 6 Steps", replacedLoras: ["qwen-image-2.1-lightning-8step.safetensors"],
      });
    } finally {
      Object.assign(config.wangp, { loraRoot: before });
      resetLoraCatalogCache();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it("keeps Native's size, as H3 Image at 5472x3072 under pDMD 4", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const manifest = await render("minimax_h3_image", {
      ...profiles({ minimax_h3_image: PDMD4 }),
      frame: { aspectRatio: "16:9", resolutionPreset: "native" },
    });
    expect(manifest.settings).toMatchObject({ resolution: "5472x3072", num_inference_steps: 4, guidance_scale: 1 });
  });

  it("changes nothing for a model without a profile, or one chosen for another model", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    for (const modelType of ["qwen_image_21_7B", "minimax_h3_image", "flux3_klein_nvfp4"] as const) {
      const plain = await render(modelType);
      expect((await render(modelType, profiles({ flux3_klein_base: "accelerator_profile:x/Elsewhere.json" }))).settings)
        .toEqual(plain.settings);
    }
    // The pin is not installed, so H3 renders: Qwen's profile stays with Qwen.
    const substituted = await render("qwen_image_21_7B", profiles({ qwen_image_21_7B: VIGGLE }), ["minimax_h3_image"]);
    expect(substituted.modelType).toBe("minimax_h3_image");
    expect(substituted.settings).toEqual((await render("minimax_h3_image")).settings);
  });

  it("refuses a profile the rendering model no longer offers", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    await expect(render("qwen_image_21_7B", profiles({ qwen_image_21_7B: "accelerator_profile:qwen21/Gone.json" })))
      .rejects.toThrow(ValidationError);
    await expect(render("qwen_image_21_7B", profiles({ qwen_image_21_7B: "accelerator_profile:qwen21/Gone.json" })))
      .rejects.toThrow(/"Gone" is not offered .* under Image speed-ups/);
  });
});

describe("an image accelerator profile on a project", () => {
  const project = () => createProject({
    concept: "A lighthouse keeper's last night before the light is automated.",
    requestedDurationSeconds: 40,
    imageModel: "qwen_image_21_7B",
  });

  it("is set, kept per model, refused when not offered, and cleared", async () => {
    setWangpClient(new FixtureWangpClient(["qwen_image_21_7B", "minimax_h3_image"]));
    const { id } = await project();
    await updateProjectModels(id, { imageAcceleratorProfileFor: { modelType: "qwen_image_21_7B", profileId: VIGGLE } });
    await updateProjectModels(id, { imageAcceleratorProfileFor: { modelType: "minimax_h3_image", profileId: PDMD4 } });
    expect((await getProjectRecord(id)).project.imageAcceleratorProfiles)
      .toEqual({ qwen_image_21_7B: VIGGLE, minimax_h3_image: PDMD4 });

    await expect(updateProjectModels(id, {
      imageAcceleratorProfileFor: { modelType: "minimax_h3_image", profileId: VIGGLE },
    })).rejects.toThrow(/"Viggle Turbo v0.2.1 6 Steps" is not offered for minimax_h3_image/);

    await updateProjectModels(id, { imageAcceleratorProfileFor: { modelType: "minimax_h3_image", profileId: null } });
    await updateProjectModels(id, { imageAcceleratorProfileFor: { modelType: "qwen_image_21_7B", profileId: null } });
    expect((await getProjectRecord(id)).project.imageAcceleratorProfiles).toBeUndefined();
  });

  it("goes with a duplicate and an import", async () => {
    setWangpClient(new FixtureWangpClient(["qwen_image_21_7B"]));
    const { id } = await project();
    await updateProjectModels(id, { imageAcceleratorProfileFor: { modelType: "qwen_image_21_7B", profileId: VIGGLE } });
    expect((await duplicateProject(id)).imageAcceleratorProfiles).toEqual({ qwen_image_21_7B: VIGGLE });
    const record = await getProjectRecord(id);
    const { project: imported } = await importProject(JSON.parse(JSON.stringify(record)));
    expect(imported.imageAcceleratorProfiles).toEqual({ qwen_image_21_7B: VIGGLE });
  });
});

describe("StoryForge's notes in the image profile picker", () => {
  const PRUNA_8 = "accelerator_profile:qwen21/Pruna v0.1 8 Steps.json";
  const KLEIN_BASE = IMAGE_PROFILES.flux3_klein_base[0];
  const H3_RESET = "accelerator_profile:minimax_h3_image/H3-Image 6 Steps (Reset).json";

  it("has a note for every profile tested on the GPU and none for an untested one", () => {
    const tested = [...IMAGE_PROFILES.qwen_image_21_7B, ...IMAGE_PROFILES.minimax_h3_image];
    expect(tested.filter((id) => !imageProfileNote(id))).toEqual([]);
    expect(imageProfileNote(KLEIN_BASE)).toBeUndefined();
    expect(imageProfileNote("toString")).toBeUndefined();
  });

  it("shows WanGP's recommended mark only where StoryForge has no note", () => {
    expect(imageProfileAdvice({ id: PRUNA_8, recommended: true })).toMatchObject({
      note: { verdict: "draft" },
      wangpSuggestion: false,
    });
    expect(imageProfileAdvice({ id: KLEIN_BASE, recommended: true })).toEqual({ wangpSuggestion: true });
    expect(imageProfileAdvice({ id: KLEIN_BASE, recommended: false })).toEqual({ wangpSuggestion: false });
  });

  it("hides a (Reset) profile unless it is the one already chosen", () => {
    const listed = [
      { id: H3_RESET, name: "H3-Image 6 Steps (Reset)" },
      { id: PDMD4, name: "pDMD 4 Steps" },
    ];
    expect(pickableImageProfiles(listed).map((profile) => profile.id)).toEqual([PDMD4]);
    expect(pickableImageProfiles(listed, H3_RESET).map((profile) => profile.id)).toEqual([H3_RESET, PDMD4]);
  });
});
