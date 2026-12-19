"use client";

import { useCallback, useState } from "react";
import { AsyncStatus } from "@/components/shared/async-status";
import { CollapsibleSection } from "@/components/shared/collapsible-section";
import { useLoadEffect } from "@/components/shared/use-load-effect";
import {
  PLANNING_ENGINES,
  PLANNING_ENGINE_LABELS,
  PLANNING_MODELS,
  PLANNING_STAGES,
  PLANNING_STAGE_LABELS,
  WANGP_THINKING_BUDGETS,
  type PlanningModelSettingsView,
  type PlanningStage,
} from "@/lib/schemas/planning-model-settings";

type Key = "model" | PlanningStage | "vision";
type Fields = Record<Key, string>;

/** The select value that reveals the free-text box. */
const CUSTOM = "__custom__";

const toFields = (settings: PlanningModelSettingsView): Fields => ({
  model: settings.model ?? "",
  storyboard: settings.stages.storyboard ?? "",
  agentic_canvas: settings.stages.agentic_canvas ?? "",
  render_prompts: settings.stages.render_prompts ?? "",
  vision: settings.visionModel ?? "",
});

/** An empty value means "follow the default"; anything else is a model id. */
const orNull = (value: string) => (value.trim() === "" ? null : value.trim());

const budgetField = (budget: number | null | undefined) => (budget === null || budget === undefined ? "" : String(budget));
const budgetLabel = (budget: number) => (budget === 0 ? "Off" : `${budget.toLocaleString("en-US")} tokens`);
const stageThinkingFields = (saved?: Partial<Record<PlanningStage, number | null>>): Record<PlanningStage, string> =>
  Object.fromEntries(PLANNING_STAGES.map((stage) => [stage, budgetField(saved?.[stage])])) as Record<PlanningStage, string>;

const controlClass =
  "w-full rounded-md border border-white/10 bg-panel/60 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent";

export function PlanningModelSettingsForm() {
  const [settings, setSettings] = useState<PlanningModelSettingsView | null>(null);
  const [fields, setFields] = useState<Fields | null>(null);
  // "" follows PLANNING_ENGINE.
  const [engine, setEngine] = useState("");
  // "" follows WANGP_LLM_THINKING_BUDGET.
  const [thinkingBudget, setThinkingBudget] = useState("");
  // Per stage; "" follows the budget above.
  const [stageThinking, setStageThinking] = useState<Record<PlanningStage, string>>(stageThinkingFields());
  // Boxes the user opened to type an id, whatever the id currently is.
  const [typing, setTyping] = useState<Partial<Record<Key, boolean>>>({});
  const [available, setAvailable] = useState<string[]>([]);
  const [availableVision, setAvailableVision] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState<string | null>("Loading planning models...");

  const load = useCallback(async (isCurrent: () => boolean = () => true) => {
    try {
      const res = await fetch("/api/settings/planning-model", { cache: "no-store" });
      const body = (await res.json()) as {
        settings: PlanningModelSettingsView;
        available?: string[];
        availableVision?: string[];
        error?: string;
      };
      if (!res.ok) throw new Error(body.error ?? "Could not load planning model settings.");
      if (!isCurrent()) return;
      setSettings(body.settings);
      setFields(toFields(body.settings));
      setEngine(body.settings.engine ?? "");
      setThinkingBudget(budgetField(body.settings.wangpThinkingBudget));
      setStageThinking(stageThinkingFields(body.settings.wangpStageThinking));
      setAvailable(body.available ?? []);
      setAvailableVision(body.availableVision ?? []);
      setStatus(null);
    } catch (error) {
      if (!isCurrent()) return;
      setFailed(true);
      setStatus(error instanceof Error ? error.message : "Could not load planning model settings.");
    }
  }, []);

  useLoadEffect(load);

  const save = async (next: Fields) => {
    setBusy(true);
    setFailed(false);
    setStatus("Saving...");
    try {
      const res = await fetch("/api/settings/planning-model", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: orNull(next.model),
          stages: Object.fromEntries(PLANNING_STAGES.map((stage) => [stage, orNull(next[stage])])),
          visionModel: orNull(next.vision),
          // Left out when the choice is not offered, so a save cannot change it.
          ...(settings?.wangpAvailable
            ? {
                engine: engine || null,
                wangpThinkingBudget: thinkingBudget === "" ? null : Number(thinkingBudget),
                wangpStageThinking: Object.fromEntries(PLANNING_STAGES.map((stage) => [
                  stage, stageThinking[stage] === "" ? null : Number(stageThinking[stage]),
                ])),
              }
            : {}),
        }),
      });
      const body = (await res.json()) as { settings: PlanningModelSettingsView; error?: string };
      if (!res.ok) throw new Error(body.error ?? "Could not save planning model settings.");
      setSettings(body.settings);
      setFields(toFields(body.settings));
      setEngine(body.settings.engine ?? "");
      setThinkingBudget(budgetField(body.settings.wangpThinkingBudget));
      setStageThinking(stageThinkingFields(body.settings.wangpStageThinking));
      setTyping({});
      setStatus(`Saved. Future AI planning calls will use ${body.settings.effectiveModel} by default.`);
    } catch (error) {
      setFailed(true);
      setStatus(error instanceof Error ? error.message : "Could not save planning model settings.");
    } finally {
      setBusy(false);
    }
  };

  const serverModels = available;
  // As the form stands, not as saved, so the LM Studio pickers hide as soon as the engine is switched.
  const wangpSelected = Boolean(settings?.wangpAvailable) && (engine || settings?.defaultEngine) === "wangp";
  const presets = PLANNING_MODELS.filter((model) => !available.includes(model));

  const picker = (
    key: Key,
    id: string,
    label: string,
    followLabel: string,
    detail?: string,
    lists: { server: string[]; serverLabel: string; presets: readonly string[] } = {
      server: serverModels,
      serverLabel: "On the LM Studio server",
      presets,
    },
  ) => {
    const value = fields![key];
    const listed = new Set<string>([...lists.server, ...lists.presets]);
    // A saved id that is in neither list is shown as typed, not silently dropped.
    const custom = typing[key] === true || (value !== "" && !listed.has(value));
    return (
      <div key={key} className="space-y-1">
        <label htmlFor={id} className="block text-sm font-medium">
          {label}
        </label>
        <select
          id={id}
          className={controlClass}
          value={custom ? CUSTOM : value}
          disabled={busy}
          onChange={(event) => {
            const choice = event.target.value;
            if (choice === CUSTOM) {
              setTyping((current) => ({ ...current, [key]: true }));
              return;
            }
            setTyping((current) => ({ ...current, [key]: false }));
            setFields((current) => (current ? { ...current, [key]: choice } : current));
          }}
        >
          <option value="">{followLabel}</option>
          {lists.server.length ? (
            <optgroup label={lists.serverLabel}>
              {lists.server.map((model) => (
                <option key={model} value={model}>{model}</option>
              ))}
            </optgroup>
          ) : null}
          {lists.presets.length ? (
            <optgroup label="Presets">
              {lists.presets.map((model) => (
                <option key={model} value={model}>{model}</option>
              ))}
            </optgroup>
          ) : null}
          <option value={CUSTOM}>Other model id…</option>
        </select>
        {custom ? (
          <input
            aria-label={`${label}, model id`}
            className={controlClass}
            value={value}
            disabled={busy}
            placeholder="Type the model id exactly as the server names it"
            onChange={(event) =>
              setFields((current) => (current ? { ...current, [key]: event.target.value } : current))
            }
          />
        ) : null}
        {detail ? <p className="text-xs text-slate-500">{detail}</p> : null}
      </div>
    );
  };

  return (
    <CollapsibleSection
      testId="planning-model-section"
      title="AI planning models"
      description="Choose the text model for AI planning calls in every project, optionally a different one for each stage, and the vision model that reads images. Saved across restarts without editing .env.local. Existing artifacts and in-flight requests are unchanged."
    >
      {settings && fields ? (
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save(fields);
          }}
        >
          {settings.wangpAvailable ? (
            <div className="space-y-1">
              <label htmlFor="planning-engine" className="block text-sm font-medium">
                Planning engine
              </label>
              <select
                id="planning-engine"
                className={controlClass}
                value={engine}
                disabled={busy}
                onChange={(event) => setEngine(event.target.value)}
              >
                <option value="">
                  Use environment default ({PLANNING_ENGINE_LABELS[settings.defaultEngine]})
                </option>
                {PLANNING_ENGINES.map((choice) => (
                  <option key={choice} value={choice}>{PLANNING_ENGINE_LABELS[choice]}</option>
                ))}
              </select>
              <p className="text-xs text-slate-500">
                WanGP&apos;s engine runs <code>{settings.wangpModel}</code> on the harness WanGP uses for
                Deepy, several times faster than LM Studio on one consumer GPU. StoryForgeAI starts it when
                planning needs it and ends it before a render. It reads images too, so while it is selected
                it is also the vision model.
              </p>
              {wangpSelected ? (
                <p role="note" data-testid="planning-engine-wangp" className="text-xs text-amber-300">
                  Every stage, and reading images, uses {settings.wangpModel}. The LM Studio model choices
                  are hidden while WanGP&apos;s engine is selected; they are kept, and come back when you
                  switch the engine to LM Studio.
                </p>
              ) : null}
              <label htmlFor="wangp-thinking" className="block pt-2 text-sm font-medium">
                Thinking (WanGP engine)
              </label>
              <select
                id="wangp-thinking"
                className={controlClass}
                value={thinkingBudget}
                disabled={busy}
                onChange={(event) => setThinkingBudget(event.target.value)}
              >
                <option value="">
                  Use environment default ({budgetLabel(settings.defaultWangpThinkingBudget)})
                </option>
                {WANGP_THINKING_BUDGETS.map((budget) => (
                  <option key={budget} value={String(budget)}>{budgetLabel(budget)}</option>
                ))}
              </select>
              <p className="text-xs text-slate-500">
                How long the model may reason before each answer, like LM Studio&apos;s Reasoning Budget: when
                it runs out, the engine tells the model to write its answer. Thinking tokens show in the
                speed meter and add time to every call, but can improve story and prompt writing. It does
                not apply to reading images, which never thinks. Applies from the next call.
              </p>
              <div className="grid gap-4 pt-1 sm:grid-cols-3">
                {PLANNING_STAGES.map((stage) => {
                  const id = `wangp-thinking-${stage}`;
                  const following = thinkingBudget === ""
                    ? settings.defaultWangpThinkingBudget
                    : Number(thinkingBudget);
                  return (
                    <div key={stage} className="space-y-1">
                      <label htmlFor={id} className="block text-sm font-medium">
                        {PLANNING_STAGE_LABELS[stage].title} thinking
                      </label>
                      <select
                        id={id}
                        className={controlClass}
                        value={stageThinking[stage]}
                        disabled={busy}
                        onChange={(event) =>
                          setStageThinking((current) => ({ ...current, [stage]: event.target.value }))
                        }
                      >
                        <option value="">Same as above ({budgetLabel(following)})</option>
                        {WANGP_THINKING_BUDGETS.map((budget) => (
                          <option key={budget} value={String(budget)}>{budgetLabel(budget)}</option>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
              <p className="text-xs text-slate-500">
                A different budget per stage. Prompt writing makes two calls per scene, so thinking there
                multiplies quickly: at 4,096 tokens each prompt takes about 30 seconds instead of 5 to 10.
                Story and creative plans are fewer, longer calls, where thinking costs proportionally less.
              </p>
            </div>
          ) : null}
          {wangpSelected ? null : (
            <>
              {picker(
                "model",
                "planning-model",
                "Planning model",
                `Use environment default (${settings.defaultModel})`,
              )}
              <div className="grid gap-4 sm:grid-cols-3">
                {PLANNING_STAGES.map((stage) =>
                  picker(
                    stage,
                    `planning-model-${stage}`,
                    PLANNING_STAGE_LABELS[stage].title,
                    `Same as planning model (${fields.model || settings.defaultModel})`,
                    PLANNING_STAGE_LABELS[stage].detail,
                  ),
                )}
              </div>
              {picker(
                "vision",
                "vision-model",
                "Vision model",
                settings.defaultVisionModel
                  ? `Use environment default (${settings.defaultVisionModel})`
                  : "None — OPENAI_VISION_MODEL is not set",
                "Reads reference images, keyframes for QC and Deep scene checks. When it differs from the planning model, reference images are described by this model and the story is written by the planning model.",
                { server: availableVision, serverLabel: "Vision models on the LM Studio server", presets: [] },
              )}
              {(() => {
                const vision = fields.vision.trim() || settings.defaultVisionModel;
                // Only when the server answered: an empty list may just mean LM Studio is shut.
                if (!vision || available.length === 0 || available.includes(vision)) return null;
                return (
                  <p role="note" data-testid="vision-model-missing" className="text-xs text-amber-300">
                    LM Studio has no model named {vision}. Anything that sends images will fail
                    (LM Studio answers &quot;No models loaded&quot;) until this matches a model on the
                    server.
                  </p>
                );
              })()}
              <p id="planning-model-help" className="text-xs text-slate-400">
                The lists show the text models LM Studio reports plus a few presets; pick{" "}
                <em>Other model id…</em> for one that is not listed, such as a model released after
                this version. The planning model follows OPENAI_MODEL (gpt-4o-mini when unset) when
                left on the default, and a stage left on &quot;Same as planning model&quot; follows it.
                A different model per stage can be worth it — a larger one for the story, a smaller
                one for the many short prompt calls — but LM Studio has to load each model as its
                stage begins, which takes time and VRAM. Saving does not install or load anything.
                The storyboard&apos;s Load for planning button loads the planning model. AI planning
                must be enabled. The vision model follows OPENAI_VISION_MODEL when left on the
                default; its list shows the models LM Studio marks as vision-capable.
              </p>
            </>
          )}
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-accent px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            Save models
          </button>
        </form>
      ) : null}
      <AsyncStatus
        testId="planning-model-status"
        message={status}
        failed={failed}
        busy={busy || (!settings && !failed)}
      />
    </CollapsibleSection>
  );
}
