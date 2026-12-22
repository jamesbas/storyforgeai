import { randomUUID } from "node:crypto";
import type { ImageRenderDetails } from "@/lib/schemas/render-details";
import type { WangpJob } from "@/lib/schemas/wangp";

/**
 * The image job each project is rendering right now.
 *
 * In memory only: it describes a running job, and is worth nothing once that
 * job ends or the process does. Kept apart from the scene queue because a
 * single scene's render and a one-frame preview never enter that queue.
 */

export type RenderTarget = {
  projectId: string;
  sceneId: string;
  sceneNumber: number;
  frame: "start" | "end";
  /** Which correction this is, when a frame takes one swap per character. */
  swap?: { character: string; pass: number; of: number };
};

export type ActiveRender = Omit<RenderTarget, "projectId"> & {
  /** `waiting` until WanGP accepts the job: another render, or the planning model, has the GPU. */
  state: "waiting" | "running";
  /** WanGP's own name for what it is doing, e.g. "loading_model". */
  phase?: string;
  step?: number;
  totalSteps?: number;
  /** 0–100, as WanGP reports it. */
  progress: number;
  /** Since WanGP accepted the job; while waiting, since it was asked for. */
  elapsedSeconds: number;
  details: ImageRenderDetails;
};

type Entry = Omit<ActiveRender, "elapsedSeconds"> & { projectId: string; since: number };

const globalRef = globalThis as unknown as { __storyforgeActiveRenders?: Map<string, Entry> };
const entries = () => (globalRef.__storyforgeActiveRenders ??= new Map());

export type RenderHandle = {
  /** Report the job after submission and after each poll. */
  onProgress: (job: WangpJob) => void;
  /** Whole seconds since WanGP accepted the job; undefined when it never did. */
  seconds: () => number | undefined;
  end: () => void;
};

export function beginRender(target: RenderTarget, details: ImageRenderDetails): RenderHandle {
  const id = randomUUID();
  let accepted: number | undefined;
  entries().set(id, { ...target, details, state: "waiting", progress: 0, since: Date.now() });
  return {
    onProgress: (job) => {
      const entry = entries().get(id);
      if (!entry) return;
      accepted ??= Date.now();
      entries().set(id, {
        ...entry,
        state: "running",
        since: accepted,
        phase: job.phase,
        step: job.step,
        totalSteps: job.totalSteps,
        progress: job.progress,
      });
    },
    seconds: () => (accepted === undefined ? undefined : Math.max(1, Math.round((Date.now() - accepted) / 1000))),
    end: () => void entries().delete(id),
  };
}

/** The project's running image job, else the one waiting longest. */
export function getActiveRender(projectId: string): ActiveRender | null {
  const mine = [...entries().values()].filter((entry) => entry.projectId === projectId);
  const entry = mine.find((candidate) => candidate.state === "running") ?? mine[0];
  if (!entry) return null;
  const { projectId: _projectId, since, ...rest } = entry;
  return { ...rest, elapsedSeconds: Math.max(0, Math.round((Date.now() - since) / 1000)) };
}