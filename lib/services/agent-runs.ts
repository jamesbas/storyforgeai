import type { AgentProgress, ProgressReporter } from "@/lib/agents/types";
import { logEvent } from "@/lib/telemetry";

/**
 * Which agent is running, for whom, right now.
 *
 * The Agentic Canvas tracked this in component state, so navigating away and
 * back showed an idle screen while the run was still going on the server — and
 * the buttons unlocked, inviting a second run onto a GPU already busy with the
 * first. Run state has to outlive the component that started it, so it lives
 * here and the UI reads it back.
 *
 * Pinned to `globalThis` for the same reason the scene queue is: Next.js
 * hot-module reload would otherwise hand each route handler a fresh module.
 */
export type AgentRun = {
  projectId: string;
  /** Matches the canvas agent's `key`, so the UI can light the right card. */
  agentKey: string;
  agentName: string;
  startedAt: string;
  /** Where it has got to, with when this step began so the time left can be judged. */
  progress?: AgentProgress & { since: string };
  /** Whether it can be asked to stop, and whether it has been. */
  canStop?: boolean;
  stopping?: boolean;
};

/** How the last job with something to say ended, for a page that was not there to hear it. */
export type AgentRunResult = { agentName: string; finishedAt: string; message: string; failed?: boolean };

/** What a job uses to say where it is and to hear that it should finish early. */
export type RunHandle = {
  onProgress: ProgressReporter;
  shouldStop: () => boolean;
  /** From here on the job can be asked to stop: what matters most of it is saved. */
  allowStop: () => void;
};

const globalRef = globalThis as unknown as {
  __storyforgeAgentRuns?: Map<string, AgentRun>;
  __storyforgeAgentResults?: Map<string, AgentRunResult>;
};
const results = () => (globalRef.__storyforgeAgentResults ??= new Map());

export const getAgentRunResult = (projectId: string): AgentRunResult | null => results().get(projectId) ?? null;
export const clearAgentRunResult = (projectId: string): void => void results().delete(projectId);

/**
 * Run a tracked job without anybody waiting on it. A page that asked for half
 * an hour of work used to hold one request open for all of it, and lost the
 * answer with the connection. How it ended is kept for whoever looks next.
 */
export function runInBackground<T>(projectId: string, agentName: string, job: Promise<T>, summary: (result: T) => string): void {
  clearAgentRunResult(projectId);
  const end = (message: string, failed: boolean) =>
    void results().set(projectId, { agentName, finishedAt: new Date().toISOString(), message, ...(failed ? { failed } : {}) });
  job.then((result) => end(summary(result), false), (error: unknown) => end(error instanceof Error ? error.message : String(error), true));
}

function store(): Map<string, AgentRun> {
  globalRef.__storyforgeAgentRuns ??= new Map();
  return globalRef.__storyforgeAgentRuns;
}

/** The run in flight for a project, or null when nothing is running. */
export function getAgentRun(projectId: string): AgentRun | null {
  return store().get(projectId) ?? null;
}

/** Every agent run in flight, across projects — for the GPU-wide busy check. */
export function listAgentRuns(): AgentRun[] {
  return [...store().values()];
}

/**
 * Record a run for its duration.
 *
 * The entry is cleared in `finally`, so a failed agent does not leave the
 * project looking permanently busy — the failure mode that made the stored
 * project status untrustworthy in the first place.
 */
export async function trackAgentRun<T>(
  projectId: string,
  agentKey: string,
  agentName: string,
  task: (run: RunHandle) => Promise<T>,
  options: { canStop?: boolean } = {},
): Promise<T> {
  const runs = store();
  runs.set(projectId, {
    projectId,
    agentKey,
    agentName,
    startedAt: new Date().toISOString(),
    ...(options.canStop ? { canStop: true } : {}),
  });
  const handle: RunHandle = {
    onProgress: (progress) => {
      const run = runs.get(projectId);
      if (!run) return;
      const same = run.progress?.phase === progress.phase && run.progress.total === progress.total;
      runs.set(projectId, {
        ...run,
        progress: { saved: run.progress?.saved, ...progress, since: same ? run.progress!.since : new Date().toISOString() },
      });
    },
    shouldStop: () => Boolean(runs.get(projectId)?.stopping),
    allowStop: () => {
      const run = runs.get(projectId);
      if (run) runs.set(projectId, { ...run, canStop: true });
    },
  };
  logEvent("agent.run_started", { projectId, agent: agentKey });
  const began = Date.now();
  try {
    return await task(handle);
  } finally {
    runs.delete(projectId);
    logEvent("agent.run_finished", { projectId, agent: agentKey, seconds: Math.round((Date.now() - began) / 1000) });
  }
}

/**
 * Ask a run to finish early. It ends after the step it is on, keeping what it
 * has done. False when nothing is running or what is cannot be stopped.
 */
export function stopAgentRun(projectId: string): boolean {
  const run = store().get(projectId);
  if (!run?.canStop) return false;
  store().set(projectId, { ...run, stopping: true });
  logEvent("agent.run_stopping", { projectId, agent: run.agentKey });
  return true;
}

/** Test seam. */
export function resetAgentRuns(): void {
  results().clear();
  store().clear();
}
