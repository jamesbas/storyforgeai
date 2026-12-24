import { describe, it, expect, beforeEach } from "vitest";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import { setWangpClient } from "@/lib/wangp/factory";
import { sendsFrameReferences } from "@/lib/services/media-service";
import { createProject, getProjectRecord, updateProjectModels } from "@/lib/services/project-service";
import { repository } from "@/lib/db/store";
import { GET as modelChoice } from "@/app/api/projects/[projectId]/model-choice/route";
import type { Project } from "@/lib/schemas/project";
import type { WangpModel, WangpModelSchema } from "@/lib/schemas/wangp";
import {
  buildImageManifest,
  buildVideoManifest,
  previewModelChoice,
} from "@/lib/services/wangp-service";
import { catalogueEntry, FixtureWangpClient, v2Schema, type FixtureModelType } from "@/tests/fixtures/wangp-image-models";

/**
 * What the settings screen promises "Automatic" will do.
 *
 * The value of naming the resolved model is entirely in it being the same model
 * the render uses, so that is what is asserted: the preview and the manifest
 * builders are compared against each other rather than against a fixed name,
 * which would only prove the mock catalogue has not changed.
 */
beforeEach(() => {
  setWangpClient(new MockWangpClient());
});

describe("previewModelChoice", () => {
  it("names the model the video build actually resolves", async () => {
    const preview = await previewModelChoice({ modelStrategy: "auto" });
    const manifest = await buildVideoManifest({
      sceneId: "s1",
      prompt: "A held shot of an empty road.",
      modelStrategy: "auto",
    });
    expect(preview.video?.modelType).toBe(manifest.modelType);
  });

  it("names the model the keyframe build actually resolves", async () => {
    const preview = await previewModelChoice({ modelStrategy: "auto" });
    const manifest = await buildImageManifest({
      sceneId: "s1",
      purpose: "start_frame",
      prompt: "An empty road at dawn.",
      modelStrategy: "auto",
    });
    expect(preview.image?.modelType).toBe(manifest.modelType);
  });

  it("follows the project's pin rather than the ranking", async () => {
    const preview = await previewModelChoice({ modelStrategy: "auto" });
    const pinned = await previewModelChoice({
      modelStrategy: "auto",
      videoModel: preview.video?.modelType,
    });
    expect(pinned.video?.modelType).toBe(preview.video?.modelType);
  });

  it("accounts for reference images narrowing the image choice", async () => {
    const withRefs = await previewModelChoice({
      modelStrategy: "auto",
      needsReferenceImages: true,
    });
    const manifest = await buildImageManifest({
      sceneId: "s1",
      purpose: "start_frame",
      prompt: "An empty road at dawn.",
      modelStrategy: "auto",
      imageRefs: ["/refs/mara.png"],
    });
    expect(withRefs.image?.modelType).toBe(manifest.modelType);
  });

  /**
   * The case the settings screen missed. Turning character reference
   * photographs off leaves a project reference-free only if nothing else sends
   * one — and under `reuse_end_frame` every scene after the first renders its
   * end frame against the frame it inherited. A project pinned to Krea 2 Turbo
   * ran scene 1 on the pin and every scene after it on Flux 2 Klein, losing the
   * Krea LoRA with it, while the screen showed no warning at all.
   */
  it("counts a carried frame as a reference image, with the library off", () => {
    const project = (over: Partial<Project> = {}) =>
      ({ sceneContinuity: "reuse_end_frame", useCharacterReferenceImages: false, ...over }) as Project;

    expect(sendsFrameReferences(project())).toBe(true);
    expect(sendsFrameReferences(project({ sceneContinuity: "cut" }))).toBe(false);
  });

  it("answers with null rather than throwing when nothing fits", async () => {
    class EmptyClient extends MockWangpClient {
      async listModels() {
        return [];
      }
    }
    setWangpClient(new EmptyClient());
    await expect(previewModelChoice({ modelStrategy: "auto" })).resolves.toEqual({
      image: null,
      video: null,
      pinMissing: { image: false, video: false },
    });
  });

  /**
   * The settings screen used to state a reason it could not know. A pin that is
   * present in the catalogue and still overridden was reported as absent from
   * it, which sent the reader looking for a model that was there all along.
   */
  it("separates a pin that is absent from one that was overridden", async () => {
    const present = await previewModelChoice({ modelStrategy: "auto" });
    const known = await previewModelChoice({
      modelStrategy: "auto",
      videoModel: present.video?.modelType,
    });
    expect(known.pinMissing.video).toBe(false);

    const unknown = await previewModelChoice({
      modelStrategy: "auto",
      videoModel: "no_such_model",
    });
    expect(unknown.pinMissing.video).toBe(true);
  });
});

/** Krea 2 Turbo and Qwen 2.1 as a Wan2GP 21.33 server describes them. */
class RecipeClient extends MockWangpClient {
  static readonly MODELS: FixtureModelType[] = ["krea2_turbo", "qwen_image_21_7B"];

  async listModels(output?: "image" | "video" | "audio"): Promise<WangpModel[]> {
    if (output && output !== "image") return super.listModels(output);
    const images = RecipeClient.MODELS.map((modelType): WangpModel => {
      const entry = catalogueEntry(modelType);
      return {
        modelType,
        name: modelType === "krea2_turbo" ? "Krea 2 Turbo" : "Qwen Image 2.1",
        metadata: { ...entry.metadata, mediaInputs: { image: { reference: true, multipleReferences: true } } },
      };
    });
    return output ? images : [...images, ...await super.listModels()];
  }

  async getModelSchema(modelType: string): Promise<WangpModelSchema> {
    if (!RecipeClient.MODELS.includes(modelType as FixtureModelType)) return super.getModelSchema(modelType);
    const schema = v2Schema(modelType as FixtureModelType);
    // The fixture keeps only the profile's keys; a manifest also needs these.
    return {
      ...schema,
      defaultSettings: { ...schema.defaultSettings, prompt: "", resolution: "1280x720" },
      fields: [...schema.fields, { name: "prompt", type: "string" }, { name: "resolution", type: "string" }],
    };
  }
}

describe("image steps on the settings screen", () => {
  const stepsShown = async (projectId: string) => {
    const response = await modelChoice(new Request("http://localhost/"), { params: Promise.resolve({ projectId }) });
    return ((await response.json()) as { image: { steps?: Record<string, unknown> } }).image.steps;
  };

  /** The report's switch: a count is remembered for one model and comes back with it. */
  it("follows the model, remembering a count per model", async () => {
    setWangpClient(new RecipeClient());
    const { id } = await createProject({
      concept: "Two climbers wait out a storm in a bothy.",
      requestedDurationSeconds: 40,
      imageModel: "krea2_turbo",
    });

    await updateProjectModels(id, { imageStepsFor: { modelType: "krea2_turbo", steps: 12 } });
    expect(await stepsShown(id)).toEqual({
      value: 12, reason: "project_override", recipe: 8, override: { steps: 12 },
    });

    await updateProjectModels(id, { imageModel: "qwen_image_21_7B" });
    expect(await stepsShown(id)).toEqual({ value: 40, reason: "recipe", recipe: 40 });

    await updateProjectModels(id, { imageModel: "krea2_turbo" });
    expect(await stepsShown(id)).toMatchObject({ value: 12, reason: "project_override" });

    // The keyframe render reads the same answer.
    const { project } = await getProjectRecord(id);
    const manifest = await buildImageManifest({
      sceneId: "s1",
      purpose: "start_frame",
      prompt: "An empty bothy at dawn.",
      modelStrategy: project.modelStrategy,
      modelType: project.imageModel,
      stepOverrides: project,
      frame: { aspectRatio: project.aspectRatio, resolutionPreset: project.resolutionPreset },
    });
    expect(manifest.settings.num_inference_steps).toBe(12);

    await updateProjectModels(id, { imageStepsFor: { modelType: "krea2_turbo", steps: null } });
    expect(await stepsShown(id)).toEqual({ value: 8, reason: "accelerated", recipe: 8 });
  });

  /**
   * SPEC-014 §10.2 "Removal": a pre-3.42 count is folded under the pin as the
   * record loads, so the screen shows it as that model's own setting.
   */
  it("shows a pre-3.42 count as the pinned model's setting, and Reset removes it", async () => {
    setWangpClient(new RecipeClient());
    const { id } = await createProject({
      concept: "Two climbers wait out a storm in a bothy.",
      requestedDurationSeconds: 40,
      imageModel: "qwen_image_21_7B",
    });
    // As an older build saved it: one count, no per-model map.
    const record = await getProjectRecord(id);
    await repository.update(id, { ...record, project: { ...record.project, imageSteps: 12 } });

    expect(await stepsShown(id)).toEqual({
      value: 12, reason: "project_override", recipe: 40, override: { steps: 12 },
    });

    await updateProjectModels(id, { imageStepsFor: { modelType: "qwen_image_21_7B", steps: null } });
    expect(await stepsShown(id)).toEqual({ value: 40, reason: "recipe", recipe: 40 });
    const { project } = await getProjectRecord(id);
    expect(project.imageSteps).toBeUndefined();
    expect(project.imageStepsByModel).toBeUndefined();
  });
});

describe("image CFG on the settings screen", () => {
  const guidanceShown = async (projectId: string) => {
    const response = await modelChoice(new Request("http://localhost/"), { params: Promise.resolve({ projectId }) });
    return ((await response.json()) as { image: { guidance?: Record<string, unknown> } }).image.guidance;
  };
  const project = (imageModel: string) => createProject({
    concept: "Two climbers wait out a storm in a bothy.",
    requestedDurationSeconds: 40,
    imageModel,
  });

  /** D3 and D5: StoryForge's 4 until the user sets one, for that model only. */
  it("shows the CFG a keyframe runs at, and remembers a value per model", async () => {
    setWangpClient(new FixtureWangpClient(["qwen_image_21_7B", "krea2_turbo"]));
    const { id } = await project("qwen_image_21_7B");
    expect(await guidanceShown(id)).toEqual({
      exposed: true, value: 4, source: "storyforge", auto: 4, autoSource: "storyforge", recipe: 4,
    });

    await updateProjectModels(id, { imageGuidanceFor: { modelType: "qwen_image_21_7B", guidance: 5 } });
    expect(await guidanceShown(id)).toMatchObject({ value: 5, source: "override", auto: 4, override: 5 });

    // Krea 2 Turbo is guidance-free: no field to offer, and the Qwen value stays with Qwen.
    await updateProjectModels(id, { imageModel: "krea2_turbo" });
    expect(await guidanceShown(id)).toEqual({ exposed: false, source: "recipe", autoSource: "recipe" });

    await updateProjectModels(id, { imageModel: "qwen_image_21_7B" });
    expect(await guidanceShown(id)).toMatchObject({ value: 5, source: "override" });

    await updateProjectModels(id, { imageGuidanceFor: { modelType: "qwen_image_21_7B", guidance: null } });
    expect(await guidanceShown(id)).toMatchObject({ value: 4, source: "storyforge" });
    expect((await getProjectRecord(id)).project.imageGuidanceByModel).toBeUndefined();
  });

  it("refuses a value the model cannot take while WanGP answers", async () => {
    const bounded = (schema: WangpModelSchema): WangpModelSchema => ({
      ...schema,
      fields: schema.fields.map((field) => (field.name === "guidance_scale" ? { ...field, min: 1, max: 10 } : field)),
    });
    setWangpClient(new FixtureWangpClient(["flux2_klein_base_9b", "krea2_turbo"], undefined, bounded));
    const { id } = await project("flux2_klein_base_9b");

    await expect(updateProjectModels(id, { imageGuidanceFor: { modelType: "flux2_klein_base_9b", guidance: 12 } }))
      .rejects.toThrow("flux2_klein_base_9b accepts Guidance (CFG) from 1 to 10; got 12.");
    await expect(updateProjectModels(id, { imageGuidanceFor: { modelType: "krea2_turbo", guidance: 2 } }))
      .rejects.toThrow("krea2_turbo has no Guidance (CFG) setting");
    await expect(updateProjectModels(id, { imageGuidanceFor: { modelType: "flux2_klein_base_9b", guidance: 51 } }))
      .rejects.toThrow();

    await updateProjectModels(id, { imageGuidanceFor: { modelType: "flux2_klein_base_9b", guidance: 6 } });
    expect((await getProjectRecord(id)).project.imageGuidanceByModel).toEqual({ flux2_klein_base_9b: 6 });
  });
});

/** SPEC-016: what an accelerator profile sets, and the user's values it sets aside. */
describe("an image accelerator profile on the settings screen", () => {
  const imageShown = async (projectId: string) => {
    const response = await modelChoice(new Request("http://localhost/"), { params: Promise.resolve({ projectId }) });
    return ((await response.json()) as { image: Record<string, unknown> }).image;
  };

  it("shows the profile's count and CFG, with the user's values for the model set aside", async () => {
    setWangpClient(new FixtureWangpClient(["qwen_image_21_7B"]));
    const { id } = await createProject({
      concept: "Two climbers wait out a storm in a bothy.",
      requestedDurationSeconds: 40,
      imageModel: "qwen_image_21_7B",
    });
    await updateProjectModels(id, {
      imageStepsFor: { modelType: "qwen_image_21_7B", steps: 50 },
      imageGuidanceFor: { modelType: "qwen_image_21_7B", guidance: 5 },
    });
    expect(await imageShown(id)).toMatchObject({
      steps: { value: 50, reason: "project_override" },
      guidance: { value: 5, source: "override" },
    });

    const viggle = "accelerator_profile:qwen21/Viggle Turbo v0.2.1 6 Steps.json";
    await updateProjectModels(id, { imageAcceleratorProfileFor: { modelType: "qwen_image_21_7B", profileId: viggle } });
    const shown = await imageShown(id);
    expect(shown).toMatchObject({
      profile: { id: viggle, name: "Viggle Turbo v0.2.1 6 Steps", steps: 6, guidance: 1 },
      steps: { value: 6, reason: "accelerator_profile", setAside: { steps: 50 } },
      guidance: { value: 1, source: "accelerator_profile", setAside: 5, override: 5 },
    });
    expect(shown.steps).not.toHaveProperty("override");

    await updateProjectModels(id, { imageAcceleratorProfileFor: { modelType: "qwen_image_21_7B", profileId: null } });
    const cleared = await imageShown(id);
    expect(cleared).not.toHaveProperty("profile");
    expect(cleared).toMatchObject({ steps: { value: 50 }, guidance: { value: 5 } });
  });
});

/** SPEC-014 M5: what Native renders, shown before it is chosen (R6). */
describe("the Native keyframe size on the settings screen", () => {
  const nativeShown = async (projectId: string) => {
    const response = await modelChoice(new Request("http://localhost/"), { params: Promise.resolve({ projectId }) });
    return ((await response.json()) as { image: { native?: unknown } }).image.native;
  };
  const project = (imageModel: string, aspectRatio: Project["aspectRatio"] = "16:9") => createProject({
    concept: "Two climbers wait out a storm in a bothy.",
    requestedDurationSeconds: 40,
    imageModel,
    aspectRatio,
  });

  it("names the size and the measured text-only cost for the rendering model", async () => {
    setWangpClient(new FixtureWangpClient(["minimax_h3_image", "qwen_image_21_turbo_7B", "krea2_turbo_edit"]));

    const h3 = await project("minimax_h3_image");
    expect(await nativeShown(h3.id)).toEqual({ size: "5472x3072", measured: { seconds: 40, gpu: "RTX 5070 Ti" } });

    // Follows the project's shape, and a model with sizes but no timing has no cost.
    const turbo = await project("qwen_image_21_turbo_7B", "9:16");
    expect(await nativeShown(turbo.id)).toEqual({ size: "1536x2752" });

    // No known size: the screen says Native renders at High.
    const krea = await project("krea2_turbo_edit");
    expect(await nativeShown(krea.id)).toBeNull();
  });

  /** The Standard button said 1280x720 on a model that renders nothing that small. */
  it("gives the size each other quality really renders at", async () => {
    const offered = ["5472x3072", "2496x1664", "2720x1536", "1664x2496", "1536x2720"];
    setWangpClient(new FixtureWangpClient(["minimax_h3_image", "krea2_turbo_edit"], undefined, (schema) => ({
      ...schema,
      fields: schema.modelType === "minimax_h3_image"
        ? [...schema.fields.filter((field) => field.name !== "resolution"), { name: "resolution", type: "string", allowed: offered }]
        : schema.fields,
    })));
    const sizesShown = async (projectId: string) => {
      const response = await modelChoice(new Request("http://localhost/"), { params: Promise.resolve({ projectId }) });
      return ((await response.json()) as { image: { sizes?: unknown } }).image.sizes;
    };
    expect(await sizesShown((await project("minimax_h3_image")).id))
      .toEqual({ draft: "2720x1536", standard: "2720x1536", high: "2720x1536" });
    expect(await sizesShown((await project("krea2_turbo_edit")).id))
      .toEqual({ draft: "848x480", standard: "1280x720", high: "1920x1088" });
  });
});
