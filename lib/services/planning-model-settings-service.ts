import { config } from "@/lib/config";
import { ValidationError } from "@/lib/errors";
import { planningModelSettingsStore } from "@/lib/db/planning-model-settings-store";
import {
  EMPTY_STAGE_THINKING,
  PLANNING_STAGES,
  updatePlanningModelSettingsSchema,
  type PlanningEngine,
  type PlanningModelSettings,
  type PlanningModelSettingsView,
  type PlanningStage,
} from "@/lib/schemas/planning-model-settings";
import { wangpLlmModelId } from "@/lib/services/wangp-llm-service";

function view(settings: PlanningModelSettings): PlanningModelSettingsView {
  const thinkingDefault = settings.wangpThinkingBudget ?? config.wangpLlm.thinkingBudget;
  const chosenEngine = settings.engine ?? config.planningEngine;
  const effectiveEngine: PlanningEngine =
    chosenEngine === "wangp" && config.wangpLlm.enabled ? "wangp" : "server";
  const wangpModel = wangpLlmModelId();
  // WanGP's engine serves one model, so it answers every stage.
  const effectiveModel = effectiveEngine === "wangp" ? wangpModel : (settings.model ?? config.openai.model);
  const defaultVisionModel = config.openai.visionModel ?? "";
  return {
    ...settings,
    visionModel: settings.visionModel ?? null,
    engine: settings.engine ?? null,
    defaultModel: config.openai.model,
    effectiveModel,
    effectiveStages: Object.fromEntries(
      PLANNING_STAGES.map((stage) => [
        stage,
        effectiveEngine === "wangp" ? wangpModel : (settings.stages[stage] ?? effectiveModel),
      ]),
    ) as Record<PlanningStage, string>,
    defaultVisionModel,
    // WanGP's engine is a vision-language model: with it chosen it reads the
    // images too, rather than a second model competing for the same GPU.
    effectiveVisionModel: effectiveEngine === "wangp" ? wangpModel : (settings.visionModel ?? defaultVisionModel),
    defaultEngine: config.planningEngine,
    effectiveEngine,
    wangpAvailable: config.wangpLlm.enabled,
    wangpModel,
    wangpThinkingBudget: settings.wangpThinkingBudget ?? null,
    defaultWangpThinkingBudget: config.wangpLlm.thinkingBudget,
    effectiveWangpThinkingBudget: thinkingDefault,
    wangpStageThinking: { ...EMPTY_STAGE_THINKING, ...settings.wangpStageThinking },
    effectiveWangpStageThinking: Object.fromEntries(
      PLANNING_STAGES.map((stage) => [stage, settings.wangpStageThinking?.[stage] ?? thinkingDefault]),
    ) as Record<PlanningStage, number>,
  };
}

export async function getPlanningModelSettings(): Promise<PlanningModelSettingsView> {
  return view(await planningModelSettingsStore.get());
}

/**
 * Thinking tokens for a call on WanGP's engine: the stage's own budget, else the saved default, else
 * WANGP_LLM_THINKING_BUDGET. 0 is no thinking. A call that names no stage gets the default.
 */
export async function getWangpThinkingBudget(stage?: PlanningStage): Promise<number> {
  const settings = await getPlanningModelSettings();
  return stage ? settings.effectiveWangpStageThinking[stage] : settings.effectiveWangpThinkingBudget;
}

/** Where planning calls go: an OpenAI-compatible server, or WanGP's engine. */
export async function getPlanningEngine(): Promise<PlanningEngine> {
  return (await getPlanningModelSettings()).effectiveEngine;
}

/**
 * The model for a call. A call that names its stage gets that stage's model if
 * one is set; everything else, including calls that name no stage, gets the
 * default.
 */
export async function getPlanningModel(stage?: PlanningStage): Promise<string> {
  const settings = await getPlanningModelSettings();
  return stage ? settings.effectiveStages[stage] : settings.effectiveModel;
}

/** The model images are sent to: the saved choice, else OPENAI_VISION_MODEL. "" means none. */
export async function getVisionModel(): Promise<string> {
  return (await getPlanningModelSettings()).effectiveVisionModel;
}

export async function savePlanningModelSettings(raw: unknown): Promise<PlanningModelSettingsView> {
  const input = updatePlanningModelSettingsSchema.parse(raw);
  if (input.engine === "wangp" && !config.wangpLlm.enabled) {
    throw new ValidationError("WanGP's engine is not enabled. Set WANGP_LLM_ENABLED=true and restart.");
  }
  return view(
    await planningModelSettingsStore.update((current) => ({
      version: 2,
      model: input.model,
      stages: { ...current.stages, ...input.stages },
      visionModel: input.visionModel === undefined ? (current.visionModel ?? null) : input.visionModel,
      engine: input.engine === undefined ? (current.engine ?? null) : input.engine,
      wangpThinkingBudget: input.wangpThinkingBudget === undefined
        ? (current.wangpThinkingBudget ?? null)
        : input.wangpThinkingBudget,
      wangpStageThinking: { ...EMPTY_STAGE_THINKING, ...current.wangpStageThinking, ...input.wangpStageThinking },
    })),
  );
}
