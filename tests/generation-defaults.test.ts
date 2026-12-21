import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * App-wide defaults for a new project's models, LoRAs and step counts.
 *
 * The point is the LoRA stack: a dozen deliberate choices, each with a strength
 * and a trigger word, previously rebuilt by hand for every project. Two rules
 * carry the weight — an existing project is never re-pinned by a later change
 * to these, and a stack is only inherited where the model it was chosen for is
 * the model the project actually lands on.
 */

const dirs: string[] = [];

/**
 * What `tests/setup.ts` points the data directory at.
 *
 * Restored rather than unset after each case: deleting it would leave
 * `config.dataDir` on its production default, and the next module to read it
 * would be writing into the real `./projects`.
 */
const SHARED_DATA_DIR = process.env.STORYFORGE_DATA_DIR;

async function isolated() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "storyforge-defaults-"));
  dirs.push(dir);
  process.env.STORYFORGE_DATA_DIR = dir;
  // `config` reads the data directory once at import, so without this every
  // test would share one store — and it would be the real one under ./projects.
  vi.resetModules();

  const defaults = await import("@/lib/services/generation-defaults-service");
  const projects = await import("@/lib/services/project-service");
  const { MockWangpClient: Mock } = await import("@/lib/wangp/mock-client");
  const { setWangpClient: set } = await import("@/lib/wangp/factory");
  set(new Mock());
  return { defaults, projects };
}

afterEach(async () => {
  if (SHARED_DATA_DIR) process.env.STORYFORGE_DATA_DIR = SHARED_DATA_DIR;
  else delete process.env.STORYFORGE_DATA_DIR;
  vi.resetModules();
  await Promise.all(dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

const CONCEPT = { concept: "A courier crosses a flooded city.", requestedDurationSeconds: 60 };

/** The defaults file as an older build wrote it, in the current test's data directory. */
const defaultsFile = () => path.join(process.env.STORYFORGE_DATA_DIR!, "library", "generation-defaults.json");

async function writeDefaultsFile(contents: Record<string, unknown>): Promise<void> {
  await fs.mkdir(path.dirname(defaultsFile()), { recursive: true });
  await fs.writeFile(defaultsFile(), JSON.stringify(contents), "utf8");
}

describe("saving the defaults", () => {
  it("starts empty on a fresh install", async () => {
    const { defaults } = await isolated();
    const saved = await defaults.getGenerationDefaults();

    expect(saved.imageModel).toBeUndefined();
    expect(saved.videoModel).toBeUndefined();
    expect(saved.loras).toEqual({ image: [], video: [] });
  });

  it("round-trips models, steps and LoRAs", async () => {
    const { defaults } = await isolated();
    await defaults.saveGenerationDefaults({
      imageModel: "krea2_turbo_edit",
      videoModel: "ltxv_13B",
      imageStepsFor: { modelType: "krea2_turbo_edit", steps: 12 },
      videoSteps: 30,
      loras: { image: [{ name: "look.safetensors", strength: 0.8 }], video: [] },
    });

    const saved = await defaults.getGenerationDefaults();
    expect(saved.imageModel).toBe("krea2_turbo_edit");
    expect(saved.videoModel).toBe("ltxv_13B");
    expect(saved.imageStepsByModel).toEqual({ krea2_turbo_edit: 12 });
    expect(saved.videoSteps).toBe(30);
    expect(saved.loras.image[0]?.name).toBe("look.safetensors");
  });

  /**
   * SPEC-014 §10.2 "Removal": a single count from before 3.42 is folded in as
   * the file loads, under the model it was saved with, and the next save
   * writes it that way.
   */
  it("folds a single image step count into the map as the defaults load", async () => {
    const { defaults } = await isolated();
    await writeDefaultsFile({ version: 1, imageModel: "krea2_turbo", imageSteps: 12, loras: { image: [], video: [] }, updatedAt: "2026-12-10T18:22:52.094Z" });

    const loaded = await defaults.getGenerationDefaults();
    expect(loaded.imageSteps).toBeUndefined();
    expect(loaded.imageStepsByModel).toEqual({ krea2_turbo: 12 });

    await defaults.saveGenerationDefaults({ videoSteps: 8 });
    const onDisk = JSON.parse(await fs.readFile(defaultsFile(), "utf8")) as Record<string, unknown>;
    expect(onDisk.imageSteps).toBeUndefined();
    expect(onDisk.imageStepsByModel).toEqual({ krea2_turbo: 12 });
  });

  /** One saved with no default model was chosen for Krea 2 Turbo Edit, the default then. */
  it("files an unpinned single count under the pre-3.46 default model", async () => {
    const { defaults } = await isolated();
    await writeDefaultsFile({ version: 1, imageSteps: 12, loras: { image: [], video: [] }, updatedAt: "2026-12-10T18:22:52.094Z" });

    expect((await defaults.getGenerationDefaults()).imageStepsByModel).toEqual({ krea2_turbo_edit: 12 });
  });

  it("removes one model's count and keeps the rest", async () => {
    const { defaults } = await isolated();
    await defaults.saveGenerationDefaults({ imageStepsFor: { modelType: "krea2_turbo", steps: 12 } });
    await defaults.saveGenerationDefaults({ imageStepsFor: { modelType: "qwen_image_21_7B", steps: 30 } });
    await defaults.saveGenerationDefaults({ imageStepsFor: { modelType: "krea2_turbo", steps: null } });

    expect((await defaults.getGenerationDefaults()).imageStepsByModel).toEqual({ qwen_image_21_7B: 30 });
  });

  /** An empty box is how a pin is cleared, and must not read as "unchanged". */
  it("clears a pin when it is set to empty", async () => {
    const { defaults } = await isolated();
    await defaults.saveGenerationDefaults({ imageModel: "krea2_turbo_edit" });
    await defaults.saveGenerationDefaults({ imageModel: "" });

    expect((await defaults.getGenerationDefaults()).imageModel).toBeUndefined();
  });

  it("leaves untouched fields alone", async () => {
    const { defaults } = await isolated();
    await defaults.saveGenerationDefaults({
      imageModel: "krea2_turbo_edit",
      imageStepsFor: { modelType: "krea2_turbo_edit", steps: 8 },
    });
    await defaults.saveGenerationDefaults({ videoModel: "ltxv_13B" });

    const saved = await defaults.getGenerationDefaults();
    expect(saved.imageModel).toBe("krea2_turbo_edit");
    expect(saved.imageStepsByModel).toEqual({ krea2_turbo_edit: 8 });
    expect(saved.videoModel).toBe("ltxv_13B");
  });

  it("refuses a step count outside the range a model accepts", async () => {
    const { defaults } = await isolated();
    await expect(
      defaults.saveGenerationDefaults({ imageStepsFor: { modelType: "krea2_turbo", steps: 0 } }),
    ).rejects.toThrow();
    await expect(
      defaults.saveGenerationDefaults({ imageStepsFor: { modelType: "krea2_turbo", steps: 201 } }),
    ).rejects.toThrow();
  });

  /** A bare filename, never a path: it is resolved inside WanGP's lora folder. */
  it("refuses a LoRA name that is a path", async () => {
    const { defaults } = await isolated();
    await expect(
      defaults.saveGenerationDefaults({
        loras: { image: [{ name: "../escape.safetensors", strength: 1 }], video: [] },
      }),
    ).rejects.toThrow();
  });
});

describe("what a new project inherits", () => {
  it("starts from the saved models and steps", async () => {
    const { defaults, projects } = await isolated();
    await defaults.saveGenerationDefaults({
      imageModel: "krea2_turbo_edit",
      imageStepsFor: { modelType: "krea2_turbo_edit", steps: 12 },
      videoSteps: 30,
    });
    await defaults.saveGenerationDefaults({ imageStepsFor: { modelType: "qwen_image_21_7B", steps: 30 } });

    const project = await projects.createProject(CONCEPT);

    expect(project.imageModel).toBe("krea2_turbo_edit");
    expect(project.imageStepsByModel).toEqual({ krea2_turbo_edit: 12, qwen_image_21_7B: 30 });
    expect(project.imageSteps).toBeUndefined();
    expect(project.videoSteps).toBe(30);
  });



  /** A choice about this project outranks a standing preference. */
  it("lets an explicit choice win", async () => {
    const { defaults, projects } = await isolated();
    await defaults.saveGenerationDefaults({ imageModel: "krea2_turbo_edit" });

    const project = await projects.createProject({ ...CONCEPT, imageModel: "flux_krea" });

    expect(project.imageModel).toBe("flux_krea");
  });

  /**
   * The rule that makes this safe to change at any time: a project owns its
   * settings from the moment it exists, so a later edit here cannot re-pin a
   * storyboard part-way through a render.
   */
  it("never reaches back into a project that already exists", async () => {
    const { defaults, projects } = await isolated();
    await defaults.saveGenerationDefaults({ imageModel: "krea2_turbo_edit" });
    const project = await projects.createProject(CONCEPT);

    await defaults.saveGenerationDefaults({ imageModel: "flux_krea", imageStepsFor: { modelType: "flux_krea", steps: 44 } });

    const reloaded = (await projects.getProjectRecord(project.id)).project;
    expect(reloaded.imageModel).toBe("krea2_turbo_edit");
    expect(reloaded.imageSteps).toBeUndefined();
    expect(reloaded.imageStepsByModel).toBeUndefined();
  });

  it("leaves a project unpinned when nothing is configured", async () => {
    const { projects } = await isolated();
    const project = await projects.createProject(CONCEPT);

    expect(project.loras).toBeUndefined();
    expect(project.imageSteps).toBeUndefined();
    expect(project.imageStepsByModel).toBeUndefined();
  });
});

/**
 * SPEC-014 Step 8 (D7): new projects start on FLUX 3 Klein at Native, while
 * saved defaults and existing projects keep what they have.
 */
describe("the built-in default image model", () => {
  it("starts a new project on FLUX 3 Klein at Native, with clips at Standard", async () => {
    const { projects } = await isolated();
    const project = await projects.createProject(CONCEPT);

    expect(project.imageModel).toBe("flux3_klein_nvfp4");
    expect(project.resolutionPreset).toBe("native");
    expect(project.videoResolutionPreset).toBe("standard");
  });

  it("keeps Standard where the model has no native size for the shape", async () => {
    const { projects } = await isolated();
    // FLUX 3 Klein has no measured square size (Q3).
    const square = await projects.createProject({ ...CONCEPT, aspectRatio: "1:1" });
    expect(square.resolutionPreset).toBe("standard");
    expect(square.videoResolutionPreset).toBeUndefined();
  });

  it("leaves saved defaults and a chosen quality as they are", async () => {
    const { defaults, projects } = await isolated();
    await defaults.saveGenerationDefaults({ imageModel: "krea2_turbo" });

    const saved = await projects.createProject(CONCEPT);
    expect(saved.imageModel).toBe("krea2_turbo");
    expect(saved.resolutionPreset).toBe("standard");
    expect(saved.videoResolutionPreset).toBeUndefined();

    const chosen = await projects.createProject({ ...CONCEPT, imageModel: "flux3_klein_nvfp4", resolutionPreset: "high" });
    expect(chosen.resolutionPreset).toBe("high");
    expect(chosen.videoResolutionPreset).toBeUndefined();
  });

  /** A pre-3.42 count saved with no model was chosen for Krea 2 Turbo Edit, the default then. */
  it("does not hand an unpinned legacy step count to the new default", async () => {
    const { projects } = await isolated();
    await writeDefaultsFile({ version: 1, imageSteps: 12, loras: { image: [], video: [] }, updatedAt: "2026-12-10T18:22:52.094Z" });

    const project = await projects.createProject(CONCEPT);

    expect(project.imageModel).toBe("flux3_klein_nvfp4");
    expect(project.imageStepsByModel).toEqual({ krea2_turbo_edit: 12 });
    expect(project.imageSteps).toBeUndefined();
  });
});
