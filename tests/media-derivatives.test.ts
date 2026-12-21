// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { config } from "@/lib/config";
import {
  derivativePaths,
  ensurePreview,
  ensureVideoInput,
  VIDEO_INPUT_MAX_PIXELS,
} from "@/lib/media/derivatives";
import { encodeMediaRef, mediaUrl } from "@/lib/media/ref-codec";
import { GET as mediaAsset } from "@/app/api/projects/[projectId]/media/[assetId]/route";
import { createProject, getProjectRecord } from "@/lib/services/project-service";
import { buildVideoManifest } from "@/lib/services/wangp-service";
import { repository } from "@/lib/db/store";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import { setWangpClient } from "@/lib/wangp/factory";

/**
 * Smaller copies of a Native keyframe (SPEC-014 M5): a thumbnail for the
 * storyboard and a ≤ 4 MP input for the clip. Every other preset's frame is
 * served and sent as it always was.
 */

// Inside the approved media root, so the asset route will serve it.
const dir = path.resolve(config.dataDir, "derivatives-test");

async function frame(name: string, width: number, height: number): Promise<string> {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await sharp({ create: { width, height, channels: 3, background: { r: 40, g: 90, b: 140 } } }).png().toFile(file);
  return file;
}

const sizeOf = async (file: string) => {
  const { width = 0, height = 0 } = await sharp(file).metadata();
  return { width, height };
};

beforeEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
  setWangpClient(new MockWangpClient());
});

afterAll(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("ensurePreview", () => {
  it("writes one 1536-px copy beside a Native frame and reuses it", async () => {
    const source = await frame("native.png", 5472, 3072);

    const first = await ensurePreview(source);
    expect(first).toBe(derivativePaths(source).preview);
    expect(await sizeOf(first)).toEqual({ width: 1536, height: 862 });
    const written = (await fs.stat(first)).mtimeMs;

    expect(await ensurePreview(source)).toBe(first);
    expect((await fs.stat(first)).mtimeMs).toBe(written);
  });

  it("rebuilds the copy when the source is newer", async () => {
    const source = await frame("native.png", 5472, 3072);
    const preview = await ensurePreview(source);
    const stale = new Date(Date.now() - 60_000);
    await fs.utimes(preview, stale, stale);

    await ensurePreview(source);

    expect((await fs.stat(preview)).mtimeMs).toBeGreaterThan(stale.getTime());
  });

  it("serves a frame of any other preset as it is, writing nothing", async () => {
    const source = await frame("high.png", 1920, 1088);
    expect(await ensurePreview(source)).toBe(source);
    await expect(fs.access(derivativePaths(source).preview)).rejects.toThrow();
  });
});

describe("ensureVideoInput", () => {
  it("holds a 16.8 MP keyframe to 4 MP and keeps its shape", async () => {
    const source = await frame("native.png", 5472, 3072);

    const input = await ensureVideoInput(source);

    expect(input).toBe(derivativePaths(source).videoInput);
    const { width, height } = await sizeOf(input);
    expect(width * height).toBeLessThanOrEqual(VIDEO_INPUT_MAX_PIXELS);
    expect(width / height).toBeCloseTo(5472 / 3072, 2);
  });

  it("sends a 1280x720 keyframe unchanged", async () => {
    const source = await frame("standard.png", 1280, 720);
    expect(await ensureVideoInput(source)).toBe(source);
  });

  it("falls back to the original when the source cannot be decoded", async () => {
    await fs.mkdir(dir, { recursive: true });
    const source = path.join(dir, "broken.png");
    await fs.writeFile(source, Buffer.from([1, 2, 3, 4]));
    expect(await ensureVideoInput(source)).toBe(source);
  });
});

describe("a clip's start and end frames", () => {
  it("receive the 4 MP copy of a Native keyframe and the original otherwise", async () => {
    const native = await frame("native-start.png", 5472, 3072);
    const standard = await frame("standard-end.png", 1280, 720);

    const manifest = await buildVideoManifest({
      sceneId: "s1",
      prompt: "A held shot of an empty road.",
      modelStrategy: "auto",
      modelType: "wan_i2v_14b",
      imageStart: native,
      imageEnd: standard,
      frame: { aspectRatio: "16:9", resolutionPreset: "standard" },
    });

    expect(manifest.settings.image_start).toBe(derivativePaths(native).videoInput);
    expect(manifest.settings.image_end).toBe(standard);
  });
});

/**
 * StoryForge never deletes a keyframe file (they are WanGP's outputs), so a copy
 * lives as long as its original. These are the names any future deletion of a
 * keyframe must remove with it.
 */
describe("derivativePaths", () => {
  it("names each copy beside its original, from its stem", () => {
    const source = path.join(dir, "2026-12-21_seed777_frame.jpg");
    expect(derivativePaths(source)).toEqual({
      preview: path.join(dir, "2026-12-21_seed777_frame.preview-1536.jpg"),
      videoInput: path.join(dir, "2026-12-21_seed777_frame.video-4mp.jpg"),
    });
  });
});

describe("the media route's preview variant", () => {
  async function projectWithFrame(file: string) {
    const { id } = await createProject({ concept: "A lighthouse at dusk.", requestedDurationSeconds: 20 });
    const record = await getProjectRecord(id);
    const attempt = {
      id: "attempt-1",
      sceneId: "scene-1",
      attemptNumber: 1,
      startImagePath: file,
      promptWarnings: [],
      settingsIds: [],
      approved: false,
      createdAt: new Date().toISOString(),
    };
    await repository.update(id, { ...record, attempts: { "scene-1": [attempt] } });
    const assetId = encodeMediaRef({ kind: "scene", sceneId: "scene-1", attemptId: "attempt-1", role: "start_frame" });
    return { id, assetId };
  }

  const get = (projectId: string, assetId: string, query: string) =>
    mediaAsset(new Request(`http://localhost${mediaUrl(projectId, assetId)}${query}`), {
      params: Promise.resolve({ projectId, assetId }),
    });

  it("serves the thumbnail copy of a Native frame", async () => {
    const source = await frame("native.png", 5472, 3072);
    const { id, assetId } = await projectWithFrame(source);

    const response = await get(id, assetId, "?v=1&variant=preview");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/jpeg");
    const body = Buffer.from(await response.arrayBuffer());
    expect(await sharp(body).metadata()).toMatchObject({ width: 1536, height: 862 });
  });

  it("refuses a variant it does not know", async () => {
    const source = await frame("native.png", 5472, 3072);
    const { id, assetId } = await projectWithFrame(source);

    expect((await get(id, assetId, "?variant=original")).status).toBe(400);
    expect((await get(id, assetId, "?variant=../../secrets")).status).toBe(400);
  });
});
