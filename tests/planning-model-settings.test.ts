// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createServer, type Server } from "node:http";
import { z } from "zod";
import { PLANNING_MODELS } from "@/lib/schemas/planning-model-settings";

const { runLms } = vi.hoisted(() => ({ runLms: vi.fn() }));
vi.mock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), {
    [Symbol.for("nodejs.util.promisify.custom")]: runLms,
  }),
}));

const DEFAULT_MODEL = "environment-planner";
const MODEL_A = PLANNING_MODELS[0];
const MODEL_B = PLANNING_MODELS[3];
let dir: string;
const servers: Server[] = [];

type LlmRequest = {
  model: string;
  response_format?: { type: string };
  messages: { role: string; content: unknown }[];
};

async function endpoint(options: {
  rejectFormatsFor?: string;
  beforeReply?: () => Promise<void>;
  loadedModel?: string;
} = {}) {
  const requests: LlmRequest[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET") {
      res.end(JSON.stringify({ data: [{ id: options.loadedModel, state: "loaded" }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk.toString();
    const body = JSON.parse(raw) as LlmRequest;
    requests.push(body);
    await options.beforeReply?.();
    if (body.model === options.rejectFormatsFor && body.response_format?.type !== "text") {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: { message: "response_format unsupported" } }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }],
    }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address");
  vi.stubEnv("OPENAI_BASE_URL", `http://127.0.0.1:${address.port}/v1`);
  return requests;
}

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "storyforge-planning-model-"));
  vi.stubEnv("STORYFORGE_DATA_DIR", dir);
  vi.stubEnv("OPENAI_MODEL", DEFAULT_MODEL);
  vi.stubEnv("OPENAI_VISION_MODEL", "vision-planner");
  vi.stubEnv("OPENAI_BASE_URL", "");
  vi.stubEnv("OPENAI_API_KEY", "local-test");
  vi.stubEnv("OPENAI_RESPONSE_FORMAT", "auto");
  vi.stubEnv("AI_PLANNING_ENABLED", "true");
  vi.stubEnv("LLM_RUNTIME_CONTROL_ENABLED", "true");
  vi.stubEnv("LMSTUDIO_CLI_PATH", "test-lms");
  runLms.mockReset().mockResolvedValue({ stdout: "loaded", stderr: "" });
  vi.resetModules();
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  })));
  vi.unstubAllEnvs();
  vi.resetModules();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("app-wide planning model settings", () => {
  it("uses OPENAI_MODEL by default and the built-in default when unset", async () => {
    const { getPlanningModelSettings } = await import("@/lib/services/planning-model-settings-service");
    expect(await getPlanningModelSettings()).toEqual({
      version: 2,
      model: null,
      stages: { storyboard: null, agentic_canvas: null, render_prompts: null },
      defaultModel: DEFAULT_MODEL,
      effectiveModel: DEFAULT_MODEL,
      effectiveStages: {
        storyboard: DEFAULT_MODEL, agentic_canvas: DEFAULT_MODEL, render_prompts: DEFAULT_MODEL,
      },
      visionModel: null,
      defaultVisionModel: "vision-planner",
      effectiveVisionModel: "vision-planner",
      engine: null,
      defaultEngine: "server",
      effectiveEngine: "server",
      wangpAvailable: false,
      wangpModel: "wangp/qwen4_35b_a3b",
      wangpThinkingBudget: null,
      defaultWangpThinkingBudget: 0,
      effectiveWangpThinkingBudget: 0,
      wangpStageThinking: { storyboard: null, agentic_canvas: null, render_prompts: null },
      effectiveWangpStageThinking: { storyboard: 0, agentic_canvas: 0, render_prompts: 0 },
    });
    vi.stubEnv("OPENAI_MODEL", "");
    vi.resetModules();
    const service = await import("@/lib/services/planning-model-settings-service");
    expect(await service.getPlanningModel()).toBe("gpt-4o-mini");
  });

  it("persists each of the six presets across module reloads and can restore the default", async () => {
    const { savePlanningModelSettings } = await import("@/lib/services/planning-model-settings-service");
    expect(PLANNING_MODELS).toHaveLength(6);
    for (const model of PLANNING_MODELS) {
      await savePlanningModelSettings({ model });
      vi.resetModules();
      const service = await import("@/lib/services/planning-model-settings-service");
      expect(await service.getPlanningModel()).toBe(model);
    }
    const service = await import("@/lib/services/planning-model-settings-service");
    await service.savePlanningModelSettings({ model: null });
    expect(await service.getPlanningModel()).toBe(DEFAULT_MODEL);
    vi.stubEnv("OPENAI_MODEL", "new-environment-default");
    vi.resetModules();
    const reloaded = await import("@/lib/services/planning-model-settings-service");
    expect(await reloaded.getPlanningModel()).toBe("new-environment-default");
  });

  it("rejects malformed or unknown choices without changing the saved model", async () => {
    const service = await import("@/lib/services/planning-model-settings-service");
    await service.savePlanningModelSettings({ model: MODEL_A });
    for (const input of [{}, null, { model: "" }, { model: "--all" }, { model: 42 },
      { model: MODEL_B, baseUrl: "http://example.invalid" }]) {
      await expect(service.savePlanningModelSettings(input)).rejects.toThrow();
    }
    expect(await service.getPlanningModel()).toBe(MODEL_A);
  });

  it("serializes concurrent saves into a complete, readable record", async () => {
    const service = await import("@/lib/services/planning-model-settings-service");
    await Promise.all(PLANNING_MODELS.map((model) => service.savePlanningModelSettings({ model })));
    expect(await service.getPlanningModel()).toBe(PLANNING_MODELS.at(-1));
  });

  it("surfaces corrupt settings instead of silently choosing another model", async () => {
    await fs.mkdir(path.join(dir, "library"));
    await fs.writeFile(path.join(dir, "library", "planning-model-settings.json"), "not json");
    const service = await import("@/lib/services/planning-model-settings-service");
    await expect(service.getPlanningModel()).rejects.toThrow(/settings are invalid/i);
    const { GET } = await import("@/app/api/settings/planning-model/route");
    expect((await GET()).status).toBe(500);
  });

  it("provides an uncached settings API with validation and no connection secrets", async () => {
    const { GET, PUT } = await import("@/app/api/settings/planning-model/route");
    const initial = await GET();
    expect(initial.headers.get("cache-control")).toBe("no-store");
    expect(await initial.json()).toEqual({
      settings: {
        version: 2,
        model: null,
        stages: { storyboard: null, agentic_canvas: null, render_prompts: null },
        defaultModel: DEFAULT_MODEL,
        effectiveModel: DEFAULT_MODEL,
        effectiveStages: {
          storyboard: DEFAULT_MODEL, agentic_canvas: DEFAULT_MODEL, render_prompts: DEFAULT_MODEL,
        },
        visionModel: null,
        defaultVisionModel: "vision-planner",
        effectiveVisionModel: "vision-planner",
        engine: null,
        defaultEngine: "server",
        effectiveEngine: "server",
        wangpAvailable: false,
        wangpModel: "wangp/qwen4_35b_a3b",
        wangpThinkingBudget: null,
        defaultWangpThinkingBudget: 0,
        effectiveWangpThinkingBudget: 0,
        wangpStageThinking: { storyboard: null, agentic_canvas: null, render_prompts: null },
        effectiveWangpStageThinking: { storyboard: 0, agentic_canvas: 0, render_prompts: 0 },
      },
      available: [],
      availableVision: [],
    });
    const request = (model: unknown) => new Request("http://localhost/api/settings/planning-model", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model }),
    });
    const saved = await PUT(request(MODEL_B));
    expect(saved.status).toBe(200);
    expect(saved.headers.get("cache-control")).toBe("no-store");
    expect((await saved.json()).settings.effectiveModel).toBe(MODEL_B);
    expect((await PUT(request("--all"))).status).toBe(400);
    const reset = await PUT(request(null));
    expect((await reset.json()).settings.effectiveModel).toBe(DEFAULT_MODEL);
  });
});

describe("planning model consumers", () => {
  it("uses the current choice on actual completion requests and provenance without recreating the provider", async () => {
    const requests = await endpoint();
    const service = await import("@/lib/services/planning-model-settings-service");
    const { getPlanningProvider } = await import("@/lib/agents/llm/provider");
    const provider = getPlanningProvider()!;
    const generate = () => provider.generate!("Test agent", "Test request", z.object({ ok: z.boolean() }));

    expect(await generate()).toMatchObject({ ok: true, model: DEFAULT_MODEL });
    await service.savePlanningModelSettings({ model: MODEL_A });
    expect(await generate()).toMatchObject({ ok: true, model: MODEL_A });
    await service.savePlanningModelSettings({ model: MODEL_B });
    expect(await generate()).toMatchObject({ ok: true, model: MODEL_B });
    await service.savePlanningModelSettings({ model: null });
    expect(await generate()).toMatchObject({ ok: true, model: DEFAULT_MODEL });
    expect(requests.map((request) => request.model)).toEqual([
      DEFAULT_MODEL, MODEL_A, MODEL_B, DEFAULT_MODEL,
    ]);
  });

  /**
   * A mistyped OPENAI_VISION_MODEL used to be fixable only by editing
   * .env.local and restarting. The saved choice now wins, and null restores it.
   */
  it("sends images to the saved vision model, keeps it when a save leaves it out, and can restore the default", async () => {
    const requests = await endpoint();
    const service = await import("@/lib/services/planning-model-settings-service");
    const { getPlanningProvider, visionIsSeparateModel } = await import("@/lib/agents/llm/provider");
    const look = () => getPlanningProvider()!.generate!(
      "Vision agent", "Inspect image", z.object({ ok: z.boolean() }),
      { images: ["data:image/png;base64,test"] },
    );

    await service.savePlanningModelSettings({ model: null, visionModel: MODEL_A });
    expect(await look()).toMatchObject({ ok: true, model: MODEL_A });
    // A planning-only save from an older client must not erase the vision choice.
    await service.savePlanningModelSettings({ model: MODEL_B });
    expect(await look()).toMatchObject({ ok: true, model: MODEL_A });
    await service.savePlanningModelSettings({ model: MODEL_A });
    expect(await visionIsSeparateModel()).toBe(false);
    await service.savePlanningModelSettings({ model: null, visionModel: null });
    expect(await look()).toMatchObject({ ok: true, model: "vision-planner" });
    expect(requests.map((request) => request.model)).toEqual([MODEL_A, MODEL_A, "vision-planner"]);
    await expect(service.savePlanningModelSettings({ model: null, visionModel: "--all" })).rejects.toThrow();
  });

  it("keeps the separate vision model and its image attachments unchanged", async () => {
    const requests = await endpoint();
    const service = await import("@/lib/services/planning-model-settings-service");
    await service.savePlanningModelSettings({ model: MODEL_A });
    const { getPlanningProvider } = await import("@/lib/agents/llm/provider");
    const result = await getPlanningProvider()!.generate!(
      "Vision agent", "Inspect image", z.object({ ok: z.boolean() }),
      { images: ["data:image/png;base64,test"] },
    );
    expect(result).toMatchObject({ ok: true, model: "vision-planner" });
    expect(requests[0]?.model).toBe("vision-planner");
    expect(requests[0]?.messages[1]?.content).toEqual([
      { type: "text", text: "Inspect image" },
      { type: "image_url", image_url: { url: "data:image/png;base64,test" } },
    ]);
  });

  it("does not carry one model's response-format failures over to a different model", async () => {
    const requests = await endpoint({ rejectFormatsFor: MODEL_A });
    const service = await import("@/lib/services/planning-model-settings-service");
    await service.savePlanningModelSettings({ model: MODEL_A });
    const { getPlanningProvider } = await import("@/lib/agents/llm/provider");
    const provider = getPlanningProvider()!;
    const generate = () => provider.generate!("Test agent", "Test request", z.object({ ok: z.boolean() }));
    expect(await generate()).toMatchObject({ ok: true, format: "text" });
    await service.savePlanningModelSettings({ model: MODEL_B });
    expect(await generate()).toMatchObject({ ok: true, format: "json_schema" });
    await service.savePlanningModelSettings({ model: MODEL_A });
    expect(await generate()).toMatchObject({ ok: true, format: "text" });
    expect(requests.map((request) => request.response_format?.type)).toEqual([
      "json_schema", "json_object", "text", "json_schema", "text",
    ]);
  });

  it("does not change an in-flight request when a new model is saved", async () => {
    let release!: () => void;
    let arrived!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const seen = new Promise<void>((resolve) => { arrived = resolve; });
    const requests = await endpoint({ beforeReply: async () => { arrived(); await gate; } });
    const service = await import("@/lib/services/planning-model-settings-service");
    const { getPlanningProvider } = await import("@/lib/agents/llm/provider");
    const result = getPlanningProvider()!.generate!("Test", "Test", z.object({ ok: z.boolean() }));
    await seen;
    try {
      await service.savePlanningModelSettings({ model: MODEL_B });
    } finally {
      release();
    }
    expect(await result).toMatchObject({ ok: true, model: DEFAULT_MODEL });
    expect(requests[0]?.model).toBe(DEFAULT_MODEL);
  });

  it("uses the saved model for LM Studio status and the Load for planning command", async () => {
    await endpoint({ loadedModel: MODEL_B });
    const service = await import("@/lib/services/planning-model-settings-service");
    await service.savePlanningModelSettings({ model: MODEL_B });
    const { getLlmRuntimeStatus, loadPlanningModel } = await import("@/lib/services/llm-runtime-service");
    expect(await getLlmRuntimeStatus()).toMatchObject({
      configuredModel: MODEL_B, configuredModelLoaded: true, reachable: true,
    });
    await loadPlanningModel();
    expect(runLms).toHaveBeenCalledWith("test-lms", ["load", MODEL_B, "-y"], expect.any(Object));
    await service.savePlanningModelSettings({ model: null });
    await loadPlanningModel();
    expect(runLms).toHaveBeenLastCalledWith(
      "test-lms", ["load", DEFAULT_MODEL, "-y"], expect.any(Object),
    );
  });
});

describe("WanGP's engine as the planning engine", () => {
  const WANGP_MODEL = "wangp/qwen4_35b_a3b";

  /** Answers as wangp_llm_server.py does: ready, and no json_schema. */
  type Reply = { message: { content: string }; finish_reason: string };
  const OK: Reply = { message: { content: '{"ok":true}' }, finish_reason: "stop" };
  async function wangpServer(reply: (request: LlmRequest & { thinking_budget?: number }) => Reply = () => OK) {
    const requests: LlmRequest[] = [];
    const server = createServer(async (req, res) => {
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/health") {
        res.end(JSON.stringify({ state: "ready", model: WANGP_MODEL, pid: process.pid }));
        return;
      }
      let raw = "";
      for await (const chunk of req) raw += chunk.toString();
      const body = JSON.parse(raw) as LlmRequest;
      requests.push(body);
      if (body.response_format?.type === "json_schema") {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: { message: "response_format json_schema is not supported" } }));
        return;
      }
      res.end(JSON.stringify({ choices: [reply(body)] }));
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    vi.stubEnv("WANGP_LLM_URL", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("WANGP_LLM_ENABLED", "true");
    return requests;
  }

  it("sends every stage and every image to WanGP's engine once chosen, with its thinking budget, and switches back", async () => {
    const lmStudio = await endpoint();
    const wangp = await wangpServer();
    const service = await import("@/lib/services/planning-model-settings-service");
    await service.savePlanningModelSettings({
      model: MODEL_A, stages: { render_prompts: MODEL_B }, engine: "wangp", wangpThinkingBudget: 2048,
    });
    // A save from a client that does not know about engines keeps the choices.
    await service.savePlanningModelSettings({ model: MODEL_A, stages: { render_prompts: MODEL_B } });
    expect(await service.getPlanningModelSettings()).toMatchObject({
      engine: "wangp",
      effectiveEngine: "wangp",
      wangpAvailable: true,
      effectiveModel: WANGP_MODEL,
      effectiveStages: { storyboard: WANGP_MODEL, agentic_canvas: WANGP_MODEL, render_prompts: WANGP_MODEL },
      effectiveVisionModel: WANGP_MODEL,
      effectiveWangpThinkingBudget: 2048,
    });

    const { getPlanningProvider, visionIsSeparateModel } = await import("@/lib/agents/llm/provider");
    const provider = getPlanningProvider()!;
    const schema = z.object({ ok: z.boolean() });
    expect(await provider.generate!("Prompt agent", "Write", schema, { systemPromptScope: "render_prompts" }))
      .toMatchObject({ ok: true, provider: "wangp-engine", model: WANGP_MODEL, format: "json_object" });
    expect(await provider.generate!("Vision agent", "Inspect", schema, { images: ["data:image/png;base64,test"] }))
      .toMatchObject({ ok: true, model: WANGP_MODEL });
    // The planning model reads the images itself rather than handing them to a second model.
    expect(await visionIsSeparateModel()).toBe(false);
    // The engine keeps no prompt cache between requests, so priming would only cost time.
    await provider.prime!("Prompt agent", "Write", schema);

    expect(wangp.map((request) => request.response_format?.type)).toEqual(["json_schema", "json_object", "json_object"]);
    expect(wangp[2]?.messages[1]?.content).toEqual([
      { type: "text", text: "Inspect" },
      { type: "image_url", image_url: { url: "data:image/png;base64,test" } },
    ]);
    expect(wangp.map((request) => (request as { thinking_budget?: number }).thinking_budget)).toEqual([2048, 2048, 2048]);
    expect(lmStudio).toEqual([]);

    // A stage with its own budget sends that; the others follow the default.
    await service.savePlanningModelSettings({ model: MODEL_A, wangpStageThinking: { render_prompts: 0, storyboard: 4096 } });
    await service.savePlanningModelSettings({ model: MODEL_A, wangpStageThinking: { agentic_canvas: 1024 } });
    expect((await service.getPlanningModelSettings()).effectiveWangpStageThinking).toEqual({
      storyboard: 4096, agentic_canvas: 1024, render_prompts: 0,
    });
    for (const scope of ["storyboard", "agentic_canvas", "render_prompts"] as const) {
      await provider.generate!("Agent", "Write", schema, { systemPromptScope: scope });
    }
    await provider.generate!("Agent", "Write", schema);
    expect(wangp.slice(3).map((request) => (request as { thinking_budget?: number }).thinking_budget))
      .toEqual([4096, 1024, 0, 2048]);
    await service.savePlanningModelSettings({
      model: MODEL_A, wangpStageThinking: { storyboard: null, agentic_canvas: null, render_prompts: null },
    });

    await service.savePlanningModelSettings({ model: MODEL_A, engine: null, wangpThinkingBudget: 0 });
    expect(await provider.generate!("Prompt agent", "Write", schema))
      .toMatchObject({ ok: true, provider: "openai-compatible", model: MODEL_A });
    expect(lmStudio.map((request) => request.model)).toEqual([MODEL_A]);
    // LM Studio has its own reasoning budget; the WanGP field is not sent to it.
    expect(lmStudio[0]).not.toHaveProperty("thinking_budget");
  });

  /**
   * Live, an answer interrupted when its thinking ran out came back as a bare
   * prompt once in fifteen, and never when there was no thinking to interrupt.
   */
  it.each([
    ["asks again without thinking when an answer cannot be used", { thinking: 1024, images: [], finish: "stop" }, [1024, 0], true],
    ["does not ask again when there was no thinking to blame", { thinking: 0, images: [], finish: "stop" }, [0], false],
    ["does not ask again for an answer there was no room for", { thinking: 1024, images: [], finish: "length" }, [1024], false],
    ["does not ask again about images, which are never read with thinking", { thinking: 1024, images: ["data:image/png;base64,test"], finish: "stop" }, [1024], false],
  ])("%s", async (_name, { thinking, images, finish }, budgets, ok) => {
    const wangp = await wangpServer((request) => ok && request.thinking_budget === 0
      ? OK : { message: { content: "A man stands at a bar." }, finish_reason: finish });
    const service = await import("@/lib/services/planning-model-settings-service");
    await service.savePlanningModelSettings({ model: MODEL_A, engine: "wangp", wangpThinkingBudget: thinking });
    const { getPlanningProvider } = await import("@/lib/agents/llm/provider");
    const result = await getPlanningProvider()!.generate!("Prompt agent", "Write", z.object({ ok: z.boolean() }), { images });
    expect(result.ok).toBe(ok);
    const answered = wangp.filter((request) => request.response_format?.type !== "json_schema");
    expect(answered.map((request) => (request as { thinking_budget?: number }).thinking_budget)).toEqual(budgets);
  });

  it("will not save WanGP's engine as the choice when it is not enabled", async () => {
    const service = await import("@/lib/services/planning-model-settings-service");
    await expect(service.savePlanningModelSettings({ model: null, engine: "wangp" })).rejects.toThrow("not enabled");
    expect(await service.getPlanningEngine()).toBe("server");
  });
});