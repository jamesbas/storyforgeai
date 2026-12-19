import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { config } from "@/lib/config";
import { enqueuePlanning, planningCallsPending } from "@/lib/agents/llm/provider";
import { ValidationError } from "@/lib/errors";
import type { PlanningEngine } from "@/lib/schemas/planning-model-settings";
import { logEvent } from "@/lib/telemetry";
import { getPlanningEngine, getPlanningModel } from "@/lib/services/planning-model-settings-service";
import {
  getWangpLlmHealth,
  startWangpLlm,
  stopWangpLlm,
  type LlmActivity,
  type LlmCallTotals,
  type WangpLlmState,
} from "@/lib/services/wangp-llm-service";

/**
 * Control of the local planning runtime: LM Studio, or WanGP's own engine.
 *
 * Planning and generation compete for the same GPU. LM Studio holds its model
 * resident well past the end of planning (its default idle TTL is an hour), so
 * on a single-GPU machine the next WanGP render finds no VRAM and dies with an
 * out-of-memory hint. Ejecting the planning model between phases is what makes
 * the two halves of the pipeline coexist.
 *
 * LM Studio's status is read over its REST API; load and unload go through its
 * `lms` CLI, which is the only interface that exposes them. WanGP's engine runs
 * in a process of its own (wangp-llm-service), and unloading it ends it.
 */

const run = promisify(execFile);

export type LlmRuntimeStatus = {
  /** Which runtime this describes: the one planning calls currently go to. */
  engine: PlanningEngine;
  /** Whether runtime control is configured at all. */
  enabled: boolean;
  /** Whether the runtime answered. WanGP's engine not answering just means it is not loaded. */
  reachable: boolean;
  /** The model StoryForgeAI is configured to plan with. */
  configuredModel: string;
  /** Model ids currently resident in memory. */
  loadedModels: string[];
  /** Whether the configured planning model is one of them. */
  configuredModelLoaded: boolean;
  /** WanGP's engine only: where its process is between stopped and ready. */
  state?: WangpLlmState;
  /** Why the WanGP engine failed, when it did. */
  detail?: string;
};

type LmStudioModel = { id?: unknown; state?: unknown };

/**
 * LM Studio's REST API sits alongside the OpenAI-compatible one: the configured
 * base URL ends in `/v1`, the native API lives at `/api/v0` on the same origin.
 */
function restBase(): string | null {
  const base = config.openai.baseUrl;
  if (!base) return null;
  try {
    return new URL(base).origin;
  } catch {
    return null;
  }
}

export async function getLlmRuntimeStatus(): Promise<LlmRuntimeStatus> {
  if ((await getPlanningEngine()) === "wangp") return wangpRuntimeStatus();
  return lmStudioStatus();
}

export type LlmThroughput = {
  engine: PlanningEngine;
  /** The completion in progress. Null between calls, or when the engine cannot report it. */
  activity: LlmActivity | null;
  /** The completion before it. */
  last: LlmCallTotals | null;
};

/**
 * How fast the planning model is writing, for the live meter beside a running agent.
 *
 * Only WanGP's engine reports this while it works. LM Studio shows it in its own
 * window, and an OpenAI-style answer arrives whole, so there is nothing to poll.
 * Polled every second while an agent runs, so a slow answer must not pile requests up.
 */
export async function getLlmThroughput(): Promise<LlmThroughput> {
  if ((await getPlanningEngine()) !== "wangp") return { engine: "server", activity: null, last: null };
  const health = await getWangpLlmHealth(1500);
  return { engine: "wangp", activity: health.activity ?? null, last: health.last ?? null };
}

async function wangpRuntimeStatus(): Promise<LlmRuntimeStatus> {
  const [health, configuredModel] = await Promise.all([getWangpLlmHealth(), getPlanningModel()]);
  const ready = health.state === "ready";
  return {
    engine: "wangp",
    enabled: true,
    reachable: health.reachable,
    configuredModel,
    loadedModels: ready ? [health.model] : [],
    configuredModelLoaded: ready,
    state: health.state,
    ...(health.error ? { detail: health.error } : {}),
  };
}

async function lmStudioStatus(): Promise<LlmRuntimeStatus> {
  const base = restBase();
  const status: LlmRuntimeStatus = {
    engine: "server",
    enabled: config.llmRuntime.enabled && base !== null,
    reachable: false,
    configuredModel: await getPlanningModel(),
    loadedModels: [],
    configuredModelLoaded: false,
  };
  if (!status.enabled || !base) return status;

  try {
    const res = await fetch(`${base}/api/v0/models`, {
      // Never serve this from a cache. The whole point of the reading is that it
      // changes underneath us — the model may be loaded or unloaded from LM
      // Studio's own window between two calls.
      cache: "no-store",
      // A dead LM Studio must not hang the storyboard screen.
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return status;
    const body = (await res.json()) as { data?: LmStudioModel[] };
    const loaded = (body.data ?? [])
      .filter((m) => m.state === "loaded")
      .map((m) => (typeof m.id === "string" ? m.id : ""))
      .filter(Boolean);

    status.reachable = true;
    status.loadedModels = loaded;
    status.configuredModelLoaded = loaded.includes(status.configuredModel);
  } catch {
    // Unreachable is a normal state, not an error: LM Studio may simply be shut.
  }
  return status;
}

/**
 * Every text model the server can load, for the model pickers.
 *
 * Best effort: LM Studio being shut is a normal state, and an empty answer
 * leaves the pickers as free-text boxes. Embedding models are left out, since
 * they cannot plan.
 */
export async function listServerModels(): Promise<string[]> {
  return (await serverModels()).filter((m) => m.type !== "embeddings").map((m) => m.id);
}

/** The models LM Studio reports as able to see (`vlm`), for the vision model picker. */
export async function listServerVisionModels(): Promise<string[]> {
  return (await serverModels()).filter((m) => m.type === "vlm").map((m) => m.id);
}

async function serverModels(): Promise<{ id: string; type: unknown }[]> {
  const base = restBase();
  if (!base) return [];
  try {
    const res = await fetch(`${base}/api/v0/models`, {
      cache: "no-store",
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { data?: (LmStudioModel & { type?: unknown })[] };
    return (body.data ?? [])
      .filter((m) => typeof m.id === "string" && m.id)
      .map((m) => ({ id: m.id as string, type: m.type }));
  } catch {
    return [];
  }
}

async function lms(args: string[]): Promise<string> {
  if (!config.llmRuntime.enabled) {
    throw new ValidationError(
      "LM Studio runtime control is disabled. Set OPENAI_BASE_URL to your LM Studio server.",
    );
  }
  try {
    // execFile, not exec: arguments are passed as an array with no shell, so
    // nothing here can be turned into shell injection. The model id comes from
    // validated settings or environment configuration, not this request.
    const { stdout, stderr } = await run(config.llmRuntime.cliPath, args, {
      timeout: config.llmRuntime.timeoutMs,
      windowsHide: true,
    });
    return `${stdout}${stderr}`.trim();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/ENOENT/.test(message)) {
      throw new ValidationError(
        "Could not find the LM Studio CLI (`lms`). Install it with LM Studio, or set LMSTUDIO_CLI_PATH.",
      );
    }
    throw new ValidationError(`LM Studio CLI failed: ${message}`);
  }
}

async function unloadLmStudio(): Promise<void> {
  const output = await lms(["unload", "--all"]);
  logEvent("llm.runtime", { action: "unload", output: output.slice(0, 200) });
}

/** LM Studio's loaded models, or none when it is not configured or not answering. */
async function lmStudioLoaded(): Promise<string[]> {
  if (!config.llmRuntime.enabled) return [];
  const status = await lmStudioStatus();
  return status.reachable ? status.loadedModels : [];
}

/**
 * Evict every loaded planning model, freeing the GPU for generation.
 *
 * Both runtimes, whichever is selected: switching engines in Settings can leave
 * the other one holding the card.
 */
export async function unloadPlanningModel(): Promise<LlmRuntimeStatus> {
  if ((await getPlanningEngine()) === "wangp") {
    await stopWangpLlm();
    if ((await lmStudioLoaded()).length > 0) await unloadLmStudio();
  } else {
    if (config.wangpLlm.enabled) await stopWangpLlm();
    // Unconditional, as before: with LM Studio control off this explains why.
    await unloadLmStudio();
  }
  return getLlmRuntimeStatus();
}

/** Shared automatic handoff for batches and individual live renders. */
export async function unloadPlanningModelForGeneration(): Promise<string[]> {
  if (!config.llmRuntime.unloadBeforeBatch) return [];
  const unloaded: string[] = [];

  if (config.wangpLlm.enabled) {
    // Queued behind the planning call in progress, if any, so a render never stops the engine mid-answer: that cut
    // a storyboard call short, and the process, stopped mid-generation, hung holding the GPU.
    await enqueuePlanning(async () => {
      const health = await getWangpLlmHealth();
      // stopWangpLlm confirms the process is gone, or throws.
      if (await stopWangpLlm()) unloaded.push(health.model);
    });
  }

  if (!config.llmRuntime.enabled) return unloaded;
  const before = await lmStudioStatus();
  if (!before.reachable || before.loadedModels.length === 0) return unloaded;

  await unloadLmStudio();
  const after = await lmStudioStatus();
  if (!after.reachable) {
    throw new ValidationError(
      "Could not verify that LM Studio unloaded its models. Check LM Studio and retry generation.",
    );
  }
  if (after.loadedModels.length > 0) {
    throw new ValidationError(
      "LM Studio still reports loaded models after unloading. Unload them in LM Studio and retry generation.",
    );
  }
  return [...unloaded, ...before.loadedModels];
}

/**
 * Stop the WanGP engine once the work that started it is over and nothing else wants it.
 *
 * Renders unload it before they start, but a keyframe check run after a render is
 * the last thing to use it: without this it held the card for its whole idle
 * timeout. Queued on the planning chain so it never cuts a call short, and it
 * stands down if another call is waiting or an agent, canvas or check still runs.
 */
export async function releasePlanningEngineWhenIdle(reason: string): Promise<boolean> {
  if (!config.wangpLlm.enabled || (await getPlanningEngine()) !== "wangp") return false;
  return enqueuePlanning(async () => {
    // Loaded here: the busy check reaches the render queue, which reaches this module.
    const { isGenerationBusy } = await import("@/lib/services/generation-busy");
    if (planningCallsPending() > 1 || isGenerationBusy()) return false;
    const stopped = await stopWangpLlm();
    if (stopped) logEvent("llm.runtime", { action: "release", engine: "wangp", reason });
    return stopped;
  });
}

/**
 * Load the configured planning model.
 *
 * The model key is resolved from saved settings or the environment default,
 * rather than accepting an arbitrary model in the load request. The other
 * runtime is emptied first: two planning models do not fit on one card.
 */
export async function loadPlanningModel(): Promise<LlmRuntimeStatus> {
  if ((await getPlanningEngine()) === "wangp") {
    if ((await lmStudioLoaded()).length > 0) await unloadLmStudio();
    const health = await startWangpLlm();
    logEvent("llm.runtime", { action: "load", model: health.model, engine: "wangp" });
    return getLlmRuntimeStatus();
  }
  const model = await getPlanningModel();
  if (!model) throw new ValidationError("No planning model is configured (OPENAI_MODEL).");
  if (config.wangpLlm.enabled) await stopWangpLlm();
  const output = await lms(["load", model, "-y"]);
  logEvent("llm.runtime", { action: "load", model, output: output.slice(0, 200) });
  return getLlmRuntimeStatus();
}
