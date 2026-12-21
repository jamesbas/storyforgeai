// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "@/lib/config";
import { logEvent } from "@/lib/telemetry";
import { loadImagesAsDataUrls } from "@/lib/media/data-url";
import { createProject, generateStoryboard, getProjectRecord, updateProjectModels } from "@/lib/services/project-service";
import { generateSceneMedia } from "@/lib/services/media-service";
import { buildImageManifest } from "@/lib/services/wangp-service";
import { projectSchema } from "@/lib/schemas/project";
import { repository } from "@/lib/db/store";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import { setWangpClient } from "@/lib/wangp/factory";
import { FixtureWangpClient } from "@/tests/fixtures/wangp-image-models";

vi.mock("@/lib/telemetry", async (original) => ({
  ...(await original<typeof import("@/lib/telemetry")>()),
  logEvent: vi.fn(),
}));

/**
 * The Native keyframe preset (SPEC-014 M5): keyframes at the rendering model's
 * own size, clips exactly as they were, and vision calls that cope with 16 MP.
 */

const logged = (event: string) =>
  vi.mocked(logEvent).mock.calls.filter(([name]) => name === event).map(([, payload]) => payload);

/**
 * Every job the mock renders, with what it was asked for. `jobs` is the mock's
 * own map. The resolution lists are dropped so each preset's size survives
 * (the mock offers three sizes, which would snap every 16:9 preset to one).
 */
class RecordingClient extends MockWangpClient {
  readonly renders: { modelType: string; resolution: string }[] = [];
  async generate(settings: Record<string, unknown>) {
    this.renders.push({ modelType: String(settings.model_type), resolution: String(settings.resolution) });
    return super.generate(settings);
  }
  async getModelSchema(modelType: string) {
    const schema = await super.getModelSchema(modelType);
    return {
      ...schema,
      fields: schema.fields.map((field) => (field.name === "resolution" ? { ...field, allowed: undefined } : field)),
    };
  }
}

let client: RecordingClient;

beforeEach(() => {
  vi.mocked(logEvent).mockClear();
  client = new RecordingClient();
  setWangpClient(client);
});

/** The resolution of the clip (or keyframes) a scene render sent. */
async function sceneResolutions(projectId: string, sceneId: string) {
  client.renders.length = 0;
  await generateSceneMedia(projectId, sceneId);
  const videoTypes = new Set((await client.listModels("video")).map((model) => model.modelType));
  const clip = client.renders.filter((job) => videoTypes.has(job.modelType)).map((job) => job.resolution);
  const frames = client.renders.filter((job) => !videoTypes.has(job.modelType)).map((job) => job.resolution);
  return { clip: clip[0], frames };
}

async function planned(resolutionPreset: "standard" | "high" = "standard") {
  const created = await createProject({
    concept: "A ferry pilot waits out the fog at a quiet harbour.",
    requestedDurationSeconds: 20,
    resolutionPreset,
  });
  const record = await generateStoryboard(created.id);
  return { id: record.project.id, sceneId: record.storyboard!.scenes[0]!.id };
}

describe("clips never render at Native", () => {
  it("refuses Native as a clip preset", async () => {
    const { id } = await planned();
    await expect(updateProjectModels(id, { videoResolutionPreset: "native" })).rejects.toThrow();
  });

  it("pins clips to the keyframe preset they followed, and renders them exactly as before", async () => {
    const { id, sceneId } = await planned("standard");
    const before = await sceneResolutions(id, sceneId);

    const updated = await updateProjectModels(id, { resolutionPreset: "native" });

    expect(updated.project.resolutionPreset).toBe("native");
    expect(updated.project.videoResolutionPreset).toBe("standard");
    const after = await sceneResolutions(id, sceneId);
    expect(after.clip).toBe("1280x720");
    expect(after.clip).toBe(before.clip);
    // The mock publishes no definition, so Native keyframes render at High (§12).
    expect(before.frames).toContain("1280x720");
    expect(new Set(after.frames)).toEqual(new Set(["1920x1088"]));
  });

  it("leaves a clip preset the project already has alone", async () => {
    const { id } = await planned("high");
    await updateProjectModels(id, { videoResolutionPreset: "draft" });
    const updated = await updateProjectModels(id, { resolutionPreset: "native" });
    expect(updated.project.videoResolutionPreset).toBe("draft");
  });

  it("renders a stray stored Native clip preset at High, and says so", async () => {
    const { id, sceneId } = await planned("standard");
    const record = await getProjectRecord(id);
    await repository.update(id, { ...record, project: { ...record.project, resolutionPreset: "native" } });

    expect((await sceneResolutions(id, sceneId)).clip).toBe("1920x1088");
    expect(logged("wangp.resolution.native_video")).not.toHaveLength(0);
  });

  /** SPEC-014 Step 8: the default model starts new projects at Native, never their clips. */
  it("keeps a new project's clips at 1280x720 when it starts at Native", async () => {
    const created = await createProject({
      concept: "A ferry pilot waits out the fog at a quiet harbour.",
      requestedDurationSeconds: 20,
    });
    expect(created.resolutionPreset).toBe("native");
    const record = await generateStoryboard(created.id);

    expect((await sceneResolutions(created.id, record.storyboard!.scenes[0]!.id)).clip).toBe("1280x720");
  });
});

describe("stored projects", () => {
  it("parses an old record and a Native one", async () => {
    const { id } = await planned("high");
    const { project } = await getProjectRecord(id);
    expect(projectSchema.parse(project).resolutionPreset).toBe("high");
    expect(projectSchema.parse({ ...project, resolutionPreset: "native" }).resolutionPreset).toBe("native");
    expect(() => projectSchema.parse({ ...project, videoResolutionPreset: "native" })).toThrow();
  });
});

describe("a Native keyframe manifest", () => {
  const sizeFor = async (modelType: string, aspectRatio: "16:9" | "9:16" | "1:1") =>
    (await buildImageManifest({
      sceneId: "s1",
      purpose: "start_frame",
      prompt: "An empty harbour at dawn.",
      modelStrategy: "auto",
      modelType,
      frame: { aspectRatio, resolutionPreset: "native" },
    })).settings.resolution;

  it("renders at the model's measured size", async () => {
    setWangpClient(new FixtureWangpClient(["minimax_h3_image", "qwen_image_21_7B", "krea2_turbo_edit"]));
    expect(await sizeFor("minimax_h3_image", "16:9")).toBe("5472x3072");
    expect(await sizeFor("qwen_image_21_7B", "1:1")).toBe("2048x2048");
    expect(await sizeFor("krea2_turbo_edit", "16:9")).toBe("1920x1088");
    expect(logged("wangp.resolution.resolved").at(-1)).toMatchObject({ preset: "native", nativeSize: null });
  });

  it("renders at High on a server that publishes no definition", async () => {
    setWangpClient(new FixtureWangpClient(["minimax_h3_image"], undefined, (schema) => ({ ...schema, capabilities: undefined })));
    expect(await sizeFor("minimax_h3_image", "16:9")).toBe("1920x1088");
  });
});

/**
 * Vision input (Q5): every non-Native frame goes byte for byte as before; a
 * frame wider than 2048 px is shrunk in memory rather than skipped.
 */
describe("keyframes sent to a vision model", () => {
  const dir = path.resolve(config.dataDir, "vision-input-test");
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  async function write(name: string, bytes: Buffer): Promise<string> {
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, name);
    await fs.writeFile(file, bytes);
    return file;
  }

  it("sends a 1920x1088 frame byte for byte", async () => {
    const bytes = await sharp({ create: { width: 1920, height: 1088, channels: 3, background: "#336699" } }).png().toBuffer();
    const file = await write("high.png", bytes);

    const [image] = await loadImagesAsDataUrls([file], "test");

    expect(image?.url).toBe(`data:image/png;base64,${bytes.toString("base64")}`);
    expect(logged("image.downscaled")).toEqual([]);
  });

  it("sends a 16.8 MP frame over 6 MB at 1536 px instead of skipping it", async () => {
    const width = 5472;
    const height = 3072;
    const bytes = await sharp(randomBytes(width * height * 3), { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 90 })
      .toBuffer();
    expect(bytes.byteLength).toBeGreaterThan(6 * 1024 * 1024);
    const file = await write("native.jpg", bytes);

    const [image] = await loadImagesAsDataUrls([file], "test");

    expect(image?.url).toMatch(/^data:image\/jpeg;base64,/);
    const sent = Buffer.from(image!.url.split(",")[1]!, "base64");
    expect(await sharp(sent).metadata()).toMatchObject({ width: 1536, height: 862 });
    expect(logged("image.downscaled")).toEqual([
      expect.objectContaining({ purpose: "test", path: file, fromPx: "5472x3072", toPx: "1536x862" }),
    ]);
    expect(logged("image.skipped")).toEqual([]);
  }, 30_000);

  it("skips only a file it cannot decode", async () => {
    const broken = await write("broken.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const fine = await write("fine.png", await sharp({ create: { width: 64, height: 36, channels: 3, background: "#000" } }).png().toBuffer());

    const images = await loadImagesAsDataUrls([broken, fine], "test");

    expect(images.map((image) => image.path)).toEqual([fine]);
    expect(logged("image.skipped")).toEqual([expect.objectContaining({ path: broken, reason: "undecodable" })]);
  });
});
