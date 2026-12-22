// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProject, generateStoryboard, getProjectRecord } from "@/lib/services/project-service";
import { enqueueKeyframeRerun, resetSceneQueue, waitForQueue } from "@/lib/services/scene-queue";
import {
  adoptScenePreview,
  generateSceneKeyframe,
  importAttemptFrame,
  regenerateSceneKeyframes,
} from "@/lib/services/media-service";
import { getActiveRender, type ActiveRender } from "@/lib/services/active-render";
import { measurePrompt } from "@/lib/services/render-details";
import { renderDetailsFor } from "@/lib/schemas/render-details";
import type { WangpJob } from "@/lib/schemas/wangp";
import { textEncoderFor } from "@/lib/wangp/image-capabilities";
import { registerPromptTokenizer, resetPromptTokenizers } from "@/lib/wangp/prompt-tokens";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import { setWangpClient } from "@/lib/wangp/factory";
import { tinyPngBytes } from "@/tests/fixtures/images";

const words = (count: number) => Array.from({ length: count }, (_, i) => `w${i}`).join(" ");

afterEach(() => resetPromptTokenizers());

describe("how long a prompt is to the model that reads it", () => {
  const krea = textEncoderFor("krea2_turbo");

  it("estimates tokens from words until the tokenizer is there, then counts them", () => {
    expect(measurePrompt(words(100), krea, false)).toMatchObject({
      words: 100, tokens: 135, tokensExact: false, tokenLimit: 507, overLimit: undefined,
    });
    registerPromptTokenizer("qwen", () => 142);
    expect(measurePrompt(words(100), krea, false)).toMatchObject({ words: 100, tokens: 142, tokensExact: true });
  });

  it("says the end is cut, unless the model reads on with reference images", () => {
    expect(measurePrompt(words(371), krea, false).overLimit).toBe("cut");
    expect(measurePrompt(words(371), krea, true).overLimit).toBe("advice");
    expect(measurePrompt(words(371), textEncoderFor("z_image_turbo"), true).overLimit).toBe("cut");
  });

  it("claims no limit for a model without a known one", () => {
    expect(measurePrompt(words(900), textEncoderFor("qwen_image_21_7B"), false)).toMatchObject({
      tokenLimit: undefined, overLimit: undefined,
    });
  });
});

/** Records every submission, and what the project reports as rendering at each poll. */
class WatchedClient extends MockWangpClient {
  sent: Record<string, unknown>[] = [];
  seen: (ActiveRender | null)[] = [];
  projectId = "";
  override async generate(settings: Record<string, unknown>): Promise<WangpJob> {
    this.sent.push(settings);
    this.seen.push(getActiveRender(this.projectId));
    return super.generate(settings);
  }
  override async getJob(jobId: string): Promise<WangpJob> {
    this.seen.push(getActiveRender(this.projectId));
    const job = await super.getJob(jobId);
    return job.status === "running" ? { ...job, phase: "inference", step: 4, totalSteps: 8 } : job;
  }
}

describe("a keyframe's render details", () => {
  let client: WatchedClient;
  let projectId: string;
  let sceneIds: string[];

  beforeEach(async () => {
    resetSceneQueue();
    client = new WatchedClient();
    setWangpClient(client);
    const project = await createProject({
      concept: "A courier crosses a flooded city.",
      requestedDurationSeconds: 40,
      generationMode: "keyframes_only",
    } as Parameters<typeof createProject>[0]);
    projectId = client.projectId = project.id;
    sceneIds = (await generateStoryboard(projectId)).storyboard!.scenes.map((scene) => scene.id);
  });

  const latest = async (sceneId: string) => (await getProjectRecord(projectId)).attempts![sceneId]!.at(-1)!;

  it("shows the job while it runs, and nothing once it ends or fails", async () => {
    await generateSceneKeyframe(projectId, sceneIds[0]!, "end_frame");
    expect(client.seen[0]).toMatchObject({ sceneId: sceneIds[0], sceneNumber: 1, frame: "end", state: "waiting" });
    expect(client.seen.at(-1)).toMatchObject({ state: "running", phase: "inference", step: 4, totalSteps: 8 });
    expect(getActiveRender(projectId)).toBeNull();

    client.generate = async () => { throw new Error("CUDA error"); };
    await expect(generateSceneKeyframe(projectId, sceneIds[0]!, "end_frame")).rejects.toThrow("CUDA");
    expect(getActiveRender(projectId)).toBeNull();
  });

  it("saves what was sent for each frame, matched to the file it made", async () => {
    await enqueueKeyframeRerun(projectId, [sceneIds[0]!]);
    await waitForQueue();
    const attempt = await latest(sceneIds[0]!);
    const start = renderDetailsFor(attempt.frameRenders, attempt.startImagePath)!;
    const end = renderDetailsFor(attempt.frameRenders, attempt.endImagePath)!;
    expect([start, end].map((entry) => ({
      prompt: entry.prompt, size: entry.size, steps: entry.steps, seed: entry.seed,
    }))).toEqual(client.sent.map((settings) => ({
      prompt: settings.prompt, size: settings.resolution, steps: settings.num_inference_steps, seed: settings.seed,
    })));
    expect(start.prompt).not.toBe(end.prompt);
  });

  it("follows a kept preview, and is dropped with a frame that is imported over", async () => {
    const sceneId = sceneIds[0]!;
    await regenerateSceneKeyframes(projectId, sceneId);
    const before = await latest(sceneId);
    const preview = (await generateSceneKeyframe(projectId, sceneId, "start_frame")).previews![sceneId]!;
    const previewed = renderDetailsFor(preview.frameRenders, preview.startFramePath)!;

    await adoptScenePreview(projectId, sceneId, "start_frame");
    const adopted = await latest(sceneId);
    expect(renderDetailsFor(adopted.frameRenders, adopted.startImagePath)).toEqual(previewed);
    expect(renderDetailsFor(adopted.frameRenders, adopted.endImagePath))
      .toEqual(renderDetailsFor(before.frameRenders, before.endImagePath));

    await importAttemptFrame(projectId, sceneId, "start_frame", new File([tinyPngBytes()], "a.png", { type: "image/png" }));
    const imported = await latest(sceneId);
    expect(renderDetailsFor(imported.frameRenders, imported.startImagePath)).toBeUndefined();
    expect(imported.frameRenders).toHaveLength(1);
  });
});