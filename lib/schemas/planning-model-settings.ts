import { z } from "zod";

/**
 * Suggestions for the model picker, not a list of what is allowed.
 *
 * Any model id the server knows can be used, so a new release needs no change
 * here: these only seed the autocomplete alongside whatever LM Studio reports.
 */
export const PLANNING_MODELS = [
  "gemma4-26b-a4b-qat-uncensored-hauhaucs-balanced-mtp",
  "qwen3.5-9b-uncensored-hauhaucs-aggressive",
  "qwen3.8-9b-heretic-uncensored-nvfp4@q4_k_m",
  "qwen3.8-9b-heretic-uncensored-nvfp4@q8_0",
  "huihui-qwen3.8-27b-abliterated",
  "qwen3.8-27b-heretic-ara-16gb-vram-xs-mtp",
] as const;

/**
 * The stages a planning model can be chosen for.
 *
 * Named after the system-prompt scopes the agents already declare on every
 * call, so a stage needs no new plumbing at the call sites: the provider reads
 * the scope it was handed.
 */
export const PLANNING_STAGES = ["storyboard", "agentic_canvas", "render_prompts"] as const;
export type PlanningStage = (typeof PLANNING_STAGES)[number];

export const PLANNING_STAGE_LABELS: Record<PlanningStage, { title: string; detail: string }> = {
  storyboard: {
    title: "Story and storyboard",
    detail: "Expand with AI, reading the brief, the story arc, the visual bible and the scene cards.",
  },
  agentic_canvas: {
    title: "Creative plans",
    detail: "World bible, director, cinematographer and art direction plans.",
  },
  render_prompts: {
    title: "Prompt writing",
    detail: "Image and video prompts, and the prompt tools.",
  },
};

/**
 * A model id as the server names it.
 *
 * Free text, because the right list is whatever is installed this month. The
 * id reaches the LM Studio CLI as an argument, so it may not start with a dash
 * and cannot carry anything but the characters real ids use.
 */
export const modelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._@:/+-]*$/, "Not a valid model id");

const stageModelsShape = {
  storyboard: modelIdSchema.nullable(),
  agentic_canvas: modelIdSchema.nullable(),
  render_prompts: modelIdSchema.nullable(),
};

/**
 * Where planning calls run.
 *
 * `server` is the OpenAI-compatible endpoint in OPENAI_BASE_URL (LM Studio,
 * Ollama, llama.cpp) or OpenAI itself. `wangp` is WanGP's own engine, run by
 * `wangp-llm-server/` — text only, so image reading is off while it is chosen.
 */
export const PLANNING_ENGINES = ["server", "wangp"] as const;
export type PlanningEngine = (typeof PLANNING_ENGINES)[number];

export const PLANNING_ENGINE_LABELS: Record<PlanningEngine, string> = {
  server: "LM Studio (OpenAI-compatible server)",
  wangp: "WanGP engine",
};

const engineSchema = z.enum(PLANNING_ENGINES);

/** Thinking tokens per call on WanGP's engine before it is told to answer. 0 is no thinking. */
export const WANGP_THINKING_BUDGETS = [0, 1024, 2048, 4096, 8192] as const;
export const wangpThinkingBudgetSchema = z.number().int().min(0).max(32768);

/** A thinking budget per stage on WanGP's engine. A stage left null follows the default budget. */
const stageThinkingShape = {
  storyboard: wangpThinkingBudgetSchema.nullable(),
  agentic_canvas: wangpThinkingBudgetSchema.nullable(),
  render_prompts: wangpThinkingBudgetSchema.nullable(),
};

export const EMPTY_STAGE_THINKING: Record<PlanningStage, number | null> = {
  storyboard: null,
  agentic_canvas: null,
  render_prompts: null,
};

export const updatePlanningModelSettingsSchema = z.object({
  /** The model for every stage without its own. Null follows OPENAI_MODEL. */
  model: modelIdSchema.nullable(),
  /** Per-stage models. A stage left out keeps its saved value; null clears it. */
  stages: z.object(stageModelsShape).partial().strict().optional(),
  /** The model sent images. Left out keeps the saved value; null follows OPENAI_VISION_MODEL. */
  visionModel: modelIdSchema.nullable().optional(),
  /** Left out keeps the saved engine; null follows PLANNING_ENGINE. */
  engine: engineSchema.nullable().optional(),
  /** Left out keeps the saved budget; null follows WANGP_LLM_THINKING_BUDGET. */
  wangpThinkingBudget: wangpThinkingBudgetSchema.nullable().optional(),
  /** Per-stage budgets. A stage left out keeps its saved value; null follows the budget above. */
  wangpStageThinking: z.object(stageThinkingShape).partial().strict().optional(),
}).strict();

export const planningModelSettingsSchema = z.object({
  version: z.literal(2),
  model: modelIdSchema.nullable(),
  stages: z.object(stageModelsShape).strict(),
  // Optional so a file saved before the vision choice existed still reads.
  visionModel: modelIdSchema.nullable().optional(),
  // Optional for the same reason, before the engine choice existed.
  engine: engineSchema.nullable().optional(),
  wangpThinkingBudget: wangpThinkingBudgetSchema.nullable().optional(),
  wangpStageThinking: z.object(stageThinkingShape).strict().optional(),
}).strict();

/** The first release: one model for everything, chosen from six presets. */
export const legacyPlanningModelSettingsSchema = z.object({
  version: z.literal(1),
  model: modelIdSchema.nullable(),
}).strict();

export type PlanningModelSettings = z.infer<typeof planningModelSettingsSchema>;

export const EMPTY_STAGE_MODELS: PlanningModelSettings["stages"] = {
  storyboard: null,
  agentic_canvas: null,
  render_prompts: null,
};

export type PlanningModelSettingsView = PlanningModelSettings & {
  defaultModel: string;
  /** The model used for any call that names no stage. */
  effectiveModel: string;
  /** What each stage will actually use. */
  effectiveStages: Record<PlanningStage, string>;
  /** OPENAI_VISION_MODEL, or "" when unset. */
  defaultVisionModel: string;
  /** The model images are sent to, or "" when there is none and images are not read. */
  effectiveVisionModel: string;
  /** PLANNING_ENGINE. */
  defaultEngine: PlanningEngine;
  /** Where calls actually go: the WanGP engine only when it is enabled. */
  effectiveEngine: PlanningEngine;
  /** Whether WANGP_LLM_ENABLED makes the WanGP engine a choice. */
  wangpAvailable: boolean;
  /** The model id the WanGP engine serves, e.g. wangp/qwen4_35b_a3b. */
  wangpModel: string;
  /** WANGP_LLM_THINKING_BUDGET (0 when thinking is off). */
  defaultWangpThinkingBudget: number;
  /** Thinking tokens per call on WanGP's engine; 0 is no thinking. */
  effectiveWangpThinkingBudget: number;
  /** What each stage will actually use on WanGP's engine. */
  effectiveWangpStageThinking: Record<PlanningStage, number>;
};
