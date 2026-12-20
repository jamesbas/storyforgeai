import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ZodType, ZodTypeDef } from "zod";

/**
 * "Fix issues across scenes": the picked findings are fixed without a review
 * of each, then the keyframes they changed are rendered again and checked.
 *
 * The vision model answers keyframe checks from `fake.answers`; the fixer
 * appends a sentence to the field it is given, or — for `person_missing` —
 * returns it unchanged, which is a frame whose prompt already asks for it.
 */
const fake = vi.hoisted(() => ({
  answers: [] as unknown[],
  checks: 0,
  fixes: 0,
  onFix: undefined as (() => void) | undefined,
}));
const dataDir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "storyforge-fix-run-"));
  process.env.STORYFORGE_DATA_DIR = dir;
  return dir;
});
vi.mock("@/lib/agents/llm/provider", async (original) => ({
  ...(await original<typeof import("@/lib/agents/llm/provider")>()),
  visionAvailable: async () => true,
  getPlanningProvider: () => ({
    name: "fake",
    generateJson: async <T,>(system: string, user: string, schema: ZodType<T, ZodTypeDef, unknown>) => {
      if (system.startsWith("You are the Keyframe Check")) {
        fake.checks += 1;
        return schema.parse(fake.answers.shift() ?? { findings: [] });
      }
      if (system.startsWith("You repair one field")) {
        fake.fixes += 1;
        fake.onFix?.();
        const request = JSON.parse(user) as { finding: { code: string }; text: string };
        const revised = request.finding.code === "person_missing" ? request.text : `${request.text} The frame is a tight close-up.`;
        return schema.parse({ revised, summary: "Tightened the framing." });
      }
      return null;
    },
  }),
}));
vi.mock("@/lib/agents/qc-agent", async (original) => ({
  ...(await original<typeof import("@/lib/agents/qc-agent")>()),
  loadQcImages: async (paths: readonly (string | undefined)[]) => paths.filter((p): p is string => Boolean(p)),
}));

import { createProject, generateStoryboard, getProjectRecord } from "@/lib/services/project-service";
import { enqueueKeyframeRerun, resetSceneQueue, waitForQueue } from "@/lib/services/scene-queue";
import { checkSceneNow, getSceneCheckProgress } from "@/lib/services/scene-check-service";
import {
  cancelFixRun,
  fixRunTiming,
  getFixRun,
  resetFixRuns,
  startFixRun,
} from "@/lib/services/scene-check-fix-run";
import { repository } from "@/lib/db/store";
import { setWangpClient } from "@/lib/wangp/factory";
import { MockWangpClient } from "@/lib/wangp/mock-client";
import type { ModelFinding } from "@/lib/schemas/scene-check";
import type { ProjectRecord } from "@/lib/schemas/storyboard";

afterAll(async () => {
  const { rm } = await import("node:fs/promises");
  await rm(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  setWangpClient(new MockWangpClient());
  resetSceneQueue();
  resetFixRuns();
  fixRunTiming.pollMs = 5;
  fake.answers = [];
  fake.checks = 0;
  fake.fixes = 0;
  fake.onFix = undefined;
});

const wrongFrame = (code: string): ModelFinding => ({
  code, category: "action", severity: "warning", certainty: "likely", field: "endImage", evidence: [],
  explanation: "The end frame does not show what the prompt asks for.",
});

/** Two scenes carrying the end frame on, keyframes rendered on pinned seeds, and each checked once. */
async function checkedProject(): Promise<ProjectRecord> {
  const created = await createProject({
    concept: "A carpenter fits a heavy timber beam into a basement frame.",
    requestedDurationSeconds: 40,
    sceneContinuity: "reuse_end_frame",
    generationMode: "keyframes_only",
  });
  const record = await generateStoryboard(created.id);
  await repository.update(record.project.id, {
    ...record,
    project: {
      ...record.project,
      keyframeCheck: "off",
      sceneSeeds: Object.fromEntries(record.storyboard!.scenes.map((scene, index) => [scene.id, 3000 + index])),
    },
  });
  await enqueueKeyframeRerun(record.project.id);
  await waitForQueue();
  const [first, second] = record.storyboard!.scenes;
  fake.answers = [{ findings: [wrongFrame("act_not_shown")] }, { findings: [wrongFrame("person_missing")] }];
  await checkSceneNow(record.project.id, first!.id, "keyframes");
  await checkSceneNow(record.project.id, second!.id, "keyframes");
  return getProjectRecord(record.project.id);
}

function picks(record: ProjectRecord) {
  return record.storyboard!.scenes.flatMap((scene) =>
    (record.sceneChecks?.[scene.id]?.keyframes?.findings ?? []).map((finding) => ({
      sceneId: scene.id, depth: "keyframes" as const, findingId: finding.id,
    })));
}

async function finished(projectId: string) {
  await vi.waitFor(() => {
    const state = getFixRun(projectId)?.state;
    expect(state === "fixing" || state === "rendering").toBe(false);
  }, { timeout: 10_000 });
  for (let i = 0; i < 500 && getSceneCheckProgress(projectId).active; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return getFixRun(projectId)!;
}

describe("fixing issues across scenes", () => {
  it("fixes every pick without a review, renders the changed keyframes again and checks them", async () => {
    const record = await checkedProject();
    const [first, second] = record.storyboard!.scenes;
    const endBefore = first!.prompts.endFramePrompt;
    const attemptsBefore = (id: string) => record.attempts?.[id]?.length ?? 0;

    await startFixRun(record.project.id, { items: picks(record) });
    const run = await finished(record.project.id);

    expect(run.state).toBe("done");
    // Last scene first, so scene 1's carried end frame cannot put scene 2's check out of date.
    expect(run.items.map((item) => [item.sceneNumber, item.outcome])).toEqual([[2, "new_seed"], [1, "fixed"]]);
    expect(run.rendered).toEqual([1, 2]);
    expect(run.newSeed).toEqual([2]);
    expect(run.checks).toBe("queued");

    const stored = await getProjectRecord(record.project.id);
    const fixedScene = stored.storyboard!.scenes.find((scene) => scene.id === first!.id)!;
    expect(fixedScene.prompts.endFramePrompt).not.toBe(endBefore);
    expect(fixedScene.prompts.endFramePrompt).toContain("tight close-up");
    expect(stored.attempts![first!.id]!.length).toBe(attemptsBefore(first!.id) + 1);
    expect(stored.attempts![second!.id]!.length).toBe(attemptsBefore(second!.id) + 1);
    // The fixed scene keeps its seed; the one whose prompt was already right samples afresh.
    expect(stored.project.sceneSeeds?.[first!.id]).toBe(3000);
    expect(stored.project.sceneSeeds?.[second!.id]).not.toBe(3001);
    // Both checks, then both again on the new frames.
    expect(fake.checks).toBe(4);
  });

  it("stops after the fix in hand when cancelled, and renders nothing", async () => {
    const record = await checkedProject();
    const attempts = (r: ProjectRecord) => record.storyboard!.scenes.map((scene) => r.attempts?.[scene.id]?.length ?? 0);
    fake.onFix = () => cancelFixRun(record.project.id);

    await startFixRun(record.project.id, { items: picks(record) });
    const run = await finished(record.project.id);

    expect(run.state).toBe("cancelled");
    expect(fake.fixes).toBe(1);
    expect(run.items.map((item) => item.outcome)).toEqual(["new_seed", "cancelled"]);
    expect(run.rendered).toBeUndefined();
    expect(attempts(await getProjectRecord(record.project.id))).toEqual(attempts(record));
  });

  it("refuses a pick whose finding is already fixed", async () => {
    const record = await checkedProject();
    await startFixRun(record.project.id, { items: picks(record), rerender: false });
    await finished(record.project.id);

    await expect(startFixRun(record.project.id, { items: picks(record).slice(0, 1) }))
      .rejects.toThrow(/already fixed or accepted/);
  });
});
