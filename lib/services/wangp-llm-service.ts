import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "@/lib/config";
import { ValidationError } from "@/lib/errors";
import { logEvent } from "@/lib/telemetry";

/**
 * The WanGP LLM server's process: started when planning needs the model, ended
 * to give the GPU back.
 *
 * Ending the process is the unload. WanGP's engine keeps experts in VRAM and
 * more in pinned RAM through its own allocators, and only process exit returns
 * all of it — measured live, 14.6 GB in use dropped to the 1.5 GB idle baseline.
 *
 * The server is spawned detached with an idle timeout of its own, so a restart
 * of StoryForgeAI keeps a loaded model rather than orphaning it, and a forgotten
 * one still lets go of the card.
 */

export type WangpLlmState = "stopped" | "starting" | "loading" | "ready" | "failed";

export type WangpLlmHealth = {
  state: WangpLlmState;
  /** Whether the server process answered. */
  reachable: boolean;
  model: string;
  error: string;
  pid?: number;
  /** The completion in progress, for a live tokens-per-second display. */
  activity?: LlmActivity | null;
  /** The completion before it. */
  last?: LlmCallTotals | null;
};

export type LlmActivity = {
  /** Reading the prompt, which the engine does in one step before the first token, or writing the answer. */
  phase: "reading" | "writing";
  promptTokens: number;
  completionTokens: number;
  maxTokens: number;
  /** Average writing speed so far in this completion. */
  tokensPerSecond: number;
  /** Since the request reached the engine. */
  seconds: number;
  /** The first call after loading, which first spends a few seconds preparing the engine. */
  warmingUp: boolean;
};

export type LlmCallTotals = {
  promptTokens: number;
  completionTokens: number;
  tokensPerSecond: number;
  readTokensPerSecond: number;
  seconds: number;
};

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0);

function activityOf(raw: unknown): LlmActivity | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  return {
    phase: a.phase === "writing" ? "writing" : "reading",
    promptTokens: count(a.promptTokens),
    completionTokens: count(a.completionTokens),
    maxTokens: count(a.maxTokens),
    tokensPerSecond: count(a.tokensPerSecond),
    seconds: count(a.seconds),
    warmingUp: a.warmingUp === true,
  };
}

function totalsOf(raw: unknown): LlmCallTotals | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  return {
    promptTokens: count(t.promptTokens),
    completionTokens: count(t.completionTokens),
    tokensPerSecond: count(t.tokensPerSecond),
    readTokensPerSecond: count(t.readTokensPerSecond),
    seconds: count(t.seconds),
  };
}

/** Exported for tests, which cannot wait out real load times. */
export const wangpLlmTiming = { pollMs: 1000, stopTimeoutMs: 30_000, killTimeoutMs: 15_000 };

const ENGINE_NAME = /^[A-Za-z0-9_]+$/;
const QUANTIZATION = /^[A-Za-z0-9_]*$/;

let child: ChildProcess | null = null;
let childExit: string | null = null;
let starting: Promise<WangpLlmHealth> | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function wangpLlmModelId(): string {
  return `wangp/${config.wangpLlm.engine}`;
}

function origin(): string {
  try {
    return new URL(config.wangpLlm.url).origin;
  } catch {
    throw new ValidationError(`WANGP_LLM_URL is not a valid URL: ${config.wangpLlm.url}`);
  }
}

/** The OpenAI-compatible base URL the planning provider calls. */
export function wangpLlmBaseUrl(): string {
  return `${origin()}/v1`;
}

export function wangpLlmLogPath(): string {
  return config.wangpLlm.logPath || path.join(os.tmpdir(), "storyforge-wangp-llm.log");
}

function childRunning(): boolean {
  return child !== null && child.exitCode === null && child.signalCode === null && childExit === null;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function getWangpLlmHealth(timeoutMs = 3000): Promise<WangpLlmHealth> {
  const model = wangpLlmModelId();
  try {
    const res = await fetch(`${origin()}/health`, { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) {
      const body = (await res.json()) as {
        state?: unknown; model?: unknown; error?: unknown; pid?: unknown; activity?: unknown; last?: unknown;
      };
      const state = body.state === "ready" || body.state === "failed" ? body.state : "loading";
      return {
        state,
        reachable: true,
        model: typeof body.model === "string" ? body.model : model,
        error: typeof body.error === "string" ? body.error : "",
        ...(typeof body.pid === "number" ? { pid: body.pid } : {}),
        activity: activityOf(body.activity),
        last: totalsOf(body.last),
      };
    }
  } catch {
    // Not answering is the normal unloaded state.
  }
  if (childRunning()) return { state: "starting", reachable: false, model, error: "" };
  if (childExit) return { state: "failed", reachable: false, model, error: childExit };
  return { state: "stopped", reachable: false, model, error: "" };
}

function resolvePython(): string {
  if (config.wangpLlm.python) return config.wangpLlm.python;
  // Pinokio renames this folder between WanGP versions, as the MCP launcher found.
  for (const folder of ["venv", "env", ".venv"]) {
    const candidate = path.join(config.wangpLlm.appDir, folder, "Scripts", "python.exe");
    if (fs.existsSync(candidate)) return candidate;
    const posix = path.join(config.wangpLlm.appDir, folder, "bin", "python");
    if (fs.existsSync(posix)) return posix;
  }
  throw new ValidationError(
    `No WanGP Python was found under ${config.wangpLlm.appDir}. Set WANGP_LLM_APP_DIR to WanGP's app folder, or WANGP_LLM_PYTHON.`,
  );
}

function serverScript(): string {
  const script =
    config.wangpLlm.serverScript || path.join(process.cwd(), "wangp-llm-server", "wangp_llm_server.py");
  if (!fs.existsSync(script)) throw new ValidationError(`The WanGP LLM server script is missing: ${script}`);
  return script;
}

export function wangpLlmServerArgs(script: string): string[] {
  const { engine, quantization, thinking, maxTokens, idleExitSeconds, appDir } = config.wangpLlm;
  // Passed as an argument array with no shell, but an engine name that looks like
  // a flag would still be read as one.
  if (!ENGINE_NAME.test(engine)) throw new ValidationError(`WANGP_LLM_ENGINE is not an engine name: ${engine}`);
  if (!QUANTIZATION.test(quantization)) {
    throw new ValidationError(`WANGP_LLM_QUANTIZATION is not a quantization name: ${quantization}`);
  }
  const url = new URL(config.wangpLlm.url);
  return [
    "-u", script,
    "--app", appDir,
    "--host", url.hostname.replace(/^\[|\]$/g, ""),
    "--port", url.port || "80",
    "--engine", engine,
    "--quantization", quantization,
    "--thinking", thinking ? "on" : "off",
    "--max-tokens", String(maxTokens),
    "--idle-exit-seconds", String(Math.max(0, idleExitSeconds)),
  ];
}

function spawnServer(): void {
  const python = resolvePython();
  const args = wangpLlmServerArgs(serverScript());
  const log = wangpLlmLogPath();
  const fd = fs.openSync(log, "a");
  childExit = null;
  try {
    const started = spawn(python, args, {
      cwd: path.dirname(args[1]!),
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
      // WanGP's progress bars would otherwise fill the log with carriage returns.
      env: { ...process.env, TQDM_DISABLE: "1", PYTHONUNBUFFERED: "1" },
    });
    child = started;
    started.on("error", (err) => {
      childExit = `Could not start the WanGP LLM server: ${err.message}`;
    });
    started.on("exit", (code, signal) => {
      if (child === started) {
        childExit = `The WanGP LLM server exited (${signal ?? `code ${code}`}) before it was ready. See ${log}.`;
      }
    });
    started.unref();
  } finally {
    fs.closeSync(fd);
  }
  logEvent("llm.wangp", { action: "spawn", engine: config.wangpLlm.engine, log });
}

async function waitUntilReady(): Promise<WangpLlmHealth> {
  const deadline = Date.now() + config.wangpLlm.startTimeoutMs;
  for (;;) {
    const health = await getWangpLlmHealth();
    if (health.state === "ready") return health;
    if (health.state === "failed") {
      throw new ValidationError(`WanGP's engine failed to load: ${health.error}`);
    }
    if (health.state === "stopped") throw new ValidationError("The WanGP LLM server stopped while loading.");
    if (Date.now() >= deadline) {
      throw new ValidationError(
        `WanGP's engine was not ready within ${Math.round(config.wangpLlm.startTimeoutMs / 1000)} s. See ${wangpLlmLogPath()}.`,
      );
    }
    await sleep(wangpLlmTiming.pollMs);
  }
}

async function start(): Promise<WangpLlmHealth> {
  if (!config.wangpLlm.enabled) {
    throw new ValidationError("WanGP's engine is not enabled. Set WANGP_LLM_ENABLED=true.");
  }
  const health = await getWangpLlmHealth();
  if (health.state === "ready") return health;
  if (health.state === "failed" && health.reachable) {
    // A load can fail for want of memory that is free now; one fresh process is worth a try.
    await stopWangpLlm();
  }
  if (health.state === "starting") {
    // A process of ours that is not answering when a new start begins is not loading: a start that spawns waits for
    // it inside the same shared promise. It is stuck — live, an engine half-exited after a shutdown cost ten minutes
    // per planning call here — so it is cleared and replaced.
    await stopWangpLlm();
  }
  if (!(await getWangpLlmHealth()).reachable) spawnServer();
  const ready = await waitUntilReady();
  logEvent("llm.wangp", { action: "ready", model: ready.model });
  return ready;
}

/**
 * Start the server if it is not running and wait until the model is loaded.
 * Concurrent callers share one start.
 */
export function startWangpLlm(): Promise<WangpLlmHealth> {
  starting ??= start().finally(() => {
    starting = null;
  });
  return starting;
}

/**
 * Kill a process and its children. Used only on an engine that was asked to stop and did not: the hang seen
 * live left a half-exited engine holding the port, 15 GB of VRAM and the GPU at 100% until its launcher (the
 * venv `python.exe`, which starts the real interpreter as a child) was killed.
 */
async function forceKill(pids: readonly number[]): Promise<void> {
  for (const pid of new Set(pids)) {
    if (!processAlive(pid)) continue;
    await new Promise<void>((resolve) => {
      if (process.platform === "win32") {
        // execFile with an argument array, no shell; the pid is a number we read ourselves.
        execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve());
      } else {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          // already gone
        }
        resolve();
      }
    });
    logEvent("llm.wangp", { action: "force_killed", pid });
  }
}

async function waitForExit(pids: readonly number[], timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pids.every((pid) => !processAlive(pid))) return true;
    if (Date.now() >= deadline) return false;
    await sleep(wangpLlmTiming.pollMs);
  }
}

/**
 * End the server, and with it every byte of VRAM and pinned RAM it held.
 * Resolves true when a running server was stopped, false when none was running.
 *
 * The server finishes the generation in progress cleanly before it exits. One that
 * has still not exited when the time is up is killed, with its launcher, rather
 * than left holding the GPU.
 */
export async function stopWangpLlm(): Promise<boolean> {
  const health = await getWangpLlmHealth();
  const launcher = childRunning() ? child?.pid : undefined;
  if (!health.reachable) {
    // A child of ours that is not answering is either still binding its port or stuck; neither should outlive a stop.
    if (launcher !== undefined) {
      await forceKill([launcher]);
      child = null;
      childExit = null;
    }
    return false;
  }
  await fetch(`${origin()}/shutdown`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
  // Ours no longer, whatever happens next: a later start must never wait on a process that was told to stop.
  child = null;
  childExit = null;

  // The process, not the port: a server that stops answering may still hold the card.
  const pids = [health.pid, launcher].filter((pid): pid is number => pid !== undefined);
  const gone = pids.length
    ? await waitForExit(pids, wangpLlmTiming.stopTimeoutMs)
    : await (async () => {
        const deadline = Date.now() + wangpLlmTiming.stopTimeoutMs;
        while ((await getWangpLlmHealth()).reachable) {
          if (Date.now() >= deadline) return false;
          await sleep(wangpLlmTiming.pollMs);
        }
        return true;
      })();
  if (!gone) {
    logEvent("llm.wangp", { action: "stop_timeout", pids });
    await forceKill(pids);
    if (!(await waitForExit(pids, wangpLlmTiming.killTimeoutMs))) {
      throw new ValidationError(
        "The WanGP LLM server did not exit, even when killed. End its python.exe in Task Manager before generating, or the render may run out of memory.",
      );
    }
  }
  logEvent("llm.wangp", { action: "stopped", model: health.model });
  return true;
}
