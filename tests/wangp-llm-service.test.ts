// @vitest-environment node
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import { createServer, type Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * WanGP's engine runs in a process StoryForgeAI starts and ends. The fake below
 * answers the way wangp_llm_server.py does; spawn is stubbed so no Python runs.
 */

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: spawnMock, default: { spawn: spawnMock } }));

type Health = { state: string; model?: string; error?: string; pid?: number } | null;

let dir: string;
let server: Server;
let health: () => Health;
let shutdowns: { contentType: string | undefined }[];

function fakeChild() {
  return Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, unref: vi.fn(), kill: vi.fn() });
}

async function loadService() {
  vi.resetModules();
  const service = await import("@/lib/services/wangp-llm-service");
  service.wangpLlmTiming.pollMs = 5;
  service.wangpLlmTiming.stopTimeoutMs = 200;
  return service;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "storyforge-wangp-llm-"));
  const script = path.join(dir, "wangp_llm_server.py");
  await fs.writeFile(script, "");
  shutdowns = [];
  health = () => null;
  server = createServer((req, res) => {
    if (req.url === "/shutdown") shutdowns.push({ contentType: req.headers["content-type"] });
    const body = req.url === "/health" ? health() : { state: "stopping" };
    res.statusCode = body ? 200 : 503;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(body ?? { error: "not yet" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no test server address");

  vi.stubEnv("WANGP_LLM_ENABLED", "true");
  vi.stubEnv("WANGP_LLM_URL", `http://127.0.0.1:${address.port}`);
  vi.stubEnv("WANGP_LLM_PYTHON", path.join(dir, "python.exe"));
  vi.stubEnv("WANGP_LLM_SERVER_SCRIPT", script);
  vi.stubEnv("WANGP_LLM_APP_DIR", path.join(dir, "wangp"));
  vi.stubEnv("WANGP_LLM_LOG", path.join(dir, "server.log"));
  vi.stubEnv("WANGP_LLM_ENGINE", "qwen4_35b_a3b");
  vi.stubEnv("WANGP_LLM_QUANTIZATION", "gguf_iq4_xs");
  spawnMock.mockReset().mockImplementation(fakeChild);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
  await fs.rm(dir, { recursive: true, force: true });
});

describe("WanGP LLM server process", () => {
  it("starts the server once for concurrent callers and waits until the model is loaded", async () => {
    let polls = 0;
    health = () => {
      if (spawnMock.mock.calls.length === 0) return null;
      polls += 1;
      return polls < 3 ? { state: "loading" } : { state: "ready", model: "wangp/qwen4_35b_a3b", pid: 4242 };
    };
    const { startWangpLlm } = await loadService();

    const [first, second] = await Promise.all([startWangpLlm(), startWangpLlm()]);

    expect(first).toMatchObject({ state: "ready", reachable: true, model: "wangp/qwen4_35b_a3b", pid: 4242 });
    expect(second).toEqual(first);
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [python, args, options] = spawnMock.mock.calls[0]!;
    expect(python).toBe(path.join(dir, "python.exe"));
    expect(args).toEqual(expect.arrayContaining(["--engine", "qwen4_35b_a3b", "--quantization", "gguf_iq4_xs", "--thinking", "off"]));
    expect(args.slice(args.indexOf("--app"), args.indexOf("--app") + 2)).toEqual(["--app", path.join(dir, "wangp")]);
    // Detached, so a StoryForgeAI restart does not orphan or kill a loaded model.
    expect(options).toMatchObject({ detached: true, windowsHide: true, env: expect.objectContaining({ TQDM_DISABLE: "1" }) });
  });

  it("leaves a server that is already ready alone", async () => {
    health = () => ({ state: "ready", model: "wangp/qwen4_35b_a3b", pid: 1 });
    const { startWangpLlm } = await loadService();
    expect(await startWangpLlm()).toMatchObject({ state: "ready" });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("reports a failed load with WanGP's error instead of waiting out the timeout", async () => {
    health = () => (spawnMock.mock.calls.length ? { state: "failed", error: "ImportError: a WanGP module was renamed" } : null);
    const { startWangpLlm } = await loadService();
    await expect(startWangpLlm()).rejects.toThrow("ImportError: a WanGP module was renamed");
  });

  it("reports a server that exits before it answers", async () => {
    spawnMock.mockImplementation(() => {
      const child = fakeChild();
      setTimeout(() => child.emit("exit", 2, null), 1);
      return child;
    });
    const { startWangpLlm } = await loadService();
    await expect(startWangpLlm()).rejects.toThrow(/exited \(code 2\) before it was ready/);
  });

  it("stops the server and waits until its process has exited", async () => {
    health = () => ({ state: "ready", model: "wangp/qwen4_35b_a3b", pid: 4242 });
    let alive = 2;
    const kill = vi.spyOn(process, "kill").mockImplementation(((pid: number) => {
      expect(pid).toBe(4242);
      if (alive-- > 0) return true;
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    }) as typeof process.kill);
    const { stopWangpLlm } = await loadService();

    expect(await stopWangpLlm()).toBe(true);
    // A JSON content type is what the server demands, so a web page cannot trigger it.
    expect(shutdowns).toEqual([{ contentType: "application/json" }]);
    expect(kill).toHaveBeenCalledTimes(3);
  });

  it("refuses to report the GPU free while the process lives on", async () => {
    health = () => ({ state: "ready", model: "wangp/qwen4_35b_a3b", pid: 4242 });
    vi.spyOn(process, "kill").mockImplementation((() => true) as typeof process.kill);
    const { stopWangpLlm } = await loadService();
    await expect(stopWangpLlm()).rejects.toThrow("did not exit");
  });

  it("has nothing to stop when no server is running", async () => {
    const { stopWangpLlm } = await loadService();
    expect(await stopWangpLlm()).toBe(false);
    expect(shutdowns).toEqual([]);
  });

  it("will not pass an engine name that reads as a flag", async () => {
    vi.stubEnv("WANGP_LLM_ENGINE", "--app");
    const { startWangpLlm } = await loadService();
    await expect(startWangpLlm()).rejects.toThrow("not an engine name");
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
