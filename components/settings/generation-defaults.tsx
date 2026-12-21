"use client";

import { useCallback, useState } from "react";
import { LoraSelector } from "@/components/settings/lora-selector";
import { AsyncStatus } from "@/components/shared/async-status";
import { CollapsibleSection } from "@/components/shared/collapsible-section";
import { useLoadEffect } from "@/components/shared/use-load-effect";
import type { GenerationDefaults, UpdateGenerationDefaultsInput } from "@/lib/schemas/generation-defaults";
import type { LoraSelectionSet } from "@/lib/schemas/lora";
import type { WangpModel } from "@/lib/schemas/wangp";
import { foldLegacyImageSteps } from "@/lib/wangp/steps";

type ModelsResponse = { models: WangpModel[]; total: number; availabilityKnown: boolean };

const field =
  "w-full rounded-md border border-white/10 bg-panel/60 px-3 py-2 text-sm text-slate-100 outline-none focus:border-accent";
const label = "text-xs font-semibold uppercase tracking-wide text-slate-400";

/**
 * The models and LoRAs a new project starts from.
 *
 * Read once when a project is created and copied onto it. Nothing here reaches
 * back into a project that already exists — a storyboard part-way through a
 * render must not have its pins changed underneath it — so these are a starting
 * point rather than a policy.
 */
export function GenerationDefaults() {
  const [defaults, setDefaults] = useState<GenerationDefaults | null>(null);
  const [loras, setLoras] = useState<LoraSelectionSet>({ image: [], video: [] });
  const [imageModels, setImageModels] = useState<WangpModel[]>([]);
  const [videoModels, setVideoModels] = useState<WangpModel[]>([]);
  const [availabilityKnown, setAvailabilityKnown] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  const loadModels = useCallback(async (all: boolean) => {
    const suffix = all ? "" : "&installed=1";
    const get = async (output: "image" | "video") => {
      const response = await fetch(`/api/wangp/models?output=${output}${suffix}`, { cache: "no-store" });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Could not load ${output} models from WanGP`);
      }
      return response.json() as Promise<ModelsResponse>;
    };
    // One catalogue backs both lists, so the second request is sent after the
    // first rather than racing it into a second walk of the same models.
    const img = await get("image");
    const vid = await get("video");
    setImageModels(img.models);
    setVideoModels(vid.models);
    setAvailabilityKnown(img.availabilityKnown || vid.availabilityKnown);
  }, []);

  const load = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      try {
        const res = await fetch("/api/settings/generation-defaults", { cache: "no-store" });
        if (!res.ok) throw new Error("Could not load the defaults");
        const body = (await res.json()) as { defaults: GenerationDefaults };
        if (isCurrent()) {
          setDefaults(body.defaults);
          setLoras(body.defaults.loras);
        }
        await loadModels(false);
      } catch (e) {
        if (isCurrent()) {
          setFailed(true);
          setStatus(e instanceof Error ? e.message : "Could not load the defaults");
        }
      }
    },
    [loadModels],
  );

  useLoadEffect(load);

  const save = useCallback(
    async (patch: UpdateGenerationDefaultsInput) => {
      setBusy(true);
      setFailed(false);
      setStatus("Saving\u2026");
      try {
        const res = await fetch("/api/settings/generation-defaults", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? "Could not save the defaults");
        }
        const body = (await res.json()) as { defaults: GenerationDefaults };
        setDefaults(body.defaults);
        setLoras(body.defaults.loras);
        setStatus("Saved. New projects will start from this.");
      } catch (e) {
        setFailed(true);
        setStatus(e instanceof Error ? e.message : "Could not save the defaults");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  if (!defaults) {
    return (
      <CollapsibleSection testId="generation-defaults-section" title="Default models & LoRAs">
        <AsyncStatus testId="generation-defaults-status" message={status} failed={failed} busy />
      </CollapsibleSection>
    );
  }

  // Read the way the server does: a single count saved with a default model
  // belongs to that model, and is filed under it by the next save.
  const steps = foldLegacyImageSteps(defaults);
  const imageModel = defaults.imageModel;
  const imageModelSteps = imageModel ? steps.imageStepsByModel?.[imageModel] : undefined;

  return (
    <CollapsibleSection
      testId="generation-defaults-section"
      title="Default models & LoRAs"
      description="What a newly created project starts from, so a LoRA stack is built once rather than for every project. Existing projects are never changed by this — they own their own pins, and each can still be set differently under Project → Settings. A LoRA that the project's model does not have is dropped when the project is created, since a catalogue belongs to one model family."
    >

      {availabilityKnown ? (
        <label className="flex items-center gap-2 text-xs text-slate-400">
          <input
            type="checkbox"
            checked={showAll}
            onChange={(e) => {
              const next = e.target.checked;
              setShowAll(next);
              setFailed(false);
              setStatus(null);
              void loadModels(next).catch((error) => {
                setFailed(true);
                setStatus(error instanceof Error ? error.message : "Could not load WanGP models");
              });
            }}
          />
          Show models that are not installed
        </label>
      ) : (
        <p className="text-xs text-slate-500">
          This WanGP MCP contract does not report which model weights are installed, so the full
          catalog is shown and a selected model may download before rendering.
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <ModelField
          id="default-image-model"
          title="Image model"
          models={imageModels}
          value={defaults.imageModel}
          disabled={busy}
          onChange={(next) => void save({ imageModel: next })}
        />
        <ModelField
          id="default-video-model"
          title="Video model"
          models={videoModels}
          value={defaults.videoModel}
          disabled={busy}
          onChange={(next) => void save({ videoModel: next })}
        />
        <StepsField
          key={`image-steps:${imageModel ?? ""}:${imageModelSteps ?? ""}`}
          id="default-image-steps"
          title={imageModel ? `Image steps · ${imageModel}` : "Image steps"}
          value={imageModelSteps}
          disabled={busy || !imageModel}
          placeholder={imageModel ? "Model's recipe" : "Choose an image model first"}
          onChange={(next) => {
            if (!imageModel || (next ?? undefined) === imageModelSteps) return;
            void save({ imageStepsFor: { modelType: imageModel, steps: next ?? null } });
          }}
        />
        <StepsField
          id="default-video-steps"
          title="Video steps"
          value={defaults.videoSteps}
          disabled={busy}
          onChange={(next) => void save({ videoSteps: next })}
        />
      </div>

      <RememberedSteps
        byModel={steps.imageStepsByModel}
        legacy={steps.imageSteps}
        disabled={busy}
        onRemove={(modelType) => void save({ imageStepsFor: { modelType, steps: null } })}
        onRemoveLegacy={() => void save({ imageSteps: null })}
      />

      <div className="space-y-4 border-t border-white/10 pt-4">
        <p className="text-xs text-slate-500">
          LoRAs are listed for the models pinned above, so changing one can drop selections that do
          not exist for the new model.
        </p>
        <div className="space-y-2">
          <span className="text-sm text-slate-300">Image LoRAs (start and end frames)</span>
          <LoraSelector
            kind="image"
            modelType={defaults.imageModel}
            value={loras.image}
            disabled={busy}
            onChange={(next) => setLoras((current) => ({ ...current, image: next }))}
          />
        </div>
        <div className="space-y-2">
          <span className="text-sm text-slate-300">Video LoRAs (clips)</span>
          <LoraSelector
            kind="video"
            modelType={defaults.videoModel}
            value={loras.video}
            disabled={busy}
            onChange={(next) => setLoras((current) => ({ ...current, video: next }))}
          />
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void save({ loras })}
          className="rounded-md bg-accent-solid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          Save default LoRAs
        </button>
      </div>

      <AsyncStatus testId="generation-defaults-status" message={status} failed={failed} busy={busy} />
    </CollapsibleSection>
  );
}

function ModelField({
  id,
  title,
  models,
  value,
  disabled,
  onChange,
}: {
  id: string;
  title: string;
  models: WangpModel[];
  value?: string;
  disabled: boolean;
  onChange: (next: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className={label}>
        {title}
      </label>
      <select
        id={id}
        data-testid={id}
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className={`mt-1 ${field}`}
      >
        <option value="">No default — chosen per project</option>
        {models.map((model) => (
          <option key={model.modelType} value={model.modelType}>
            {model.name} ({model.modelType})
          </option>
        ))}
      </select>
    </div>
  );
}

function StepsField({
  id,
  title,
  value,
  disabled,
  placeholder = "Model default",
  onChange,
}: {
  id: string;
  title: string;
  value?: number;
  disabled: boolean;
  placeholder?: string;
  onChange: (next: number | undefined) => void;
}) {
  const [draft, setDraft] = useState(value ? String(value) : "");
  return (
    <div>
      <label htmlFor={id} className={label}>
        {title}
      </label>
      <input
        id={id}
        data-testid={id}
        type="number"
        min={1}
        max={200}
        value={draft}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => onChange(Number(draft) || undefined)}
        className={`mt-1 ${field}`}
      />
    </div>
  );
}

/**
 * Every image step count a new project will inherit, one per model, each
 * removable. A count saved before they were per model, with no model to file
 * it under, goes to the model new projects used when it was saved (Krea 2
 * Turbo Edit before 3.46, or `DEFAULT_IMAGE_MODEL`), not to the new default.
 */
function RememberedSteps({
  byModel,
  legacy,
  disabled,
  onRemove,
  onRemoveLegacy,
}: {
  byModel?: Record<string, number>;
  legacy?: number;
  disabled: boolean;
  onRemove: (modelType: string) => void;
  onRemoveLegacy: () => void;
}) {
  const entries = Object.entries(byModel ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (!entries.length && legacy === undefined) return null;
  const remove = "rounded border border-white/10 px-2 py-0.5 text-xs text-slate-300 hover:border-accent disabled:opacity-50";
  return (
    <div className="space-y-2" data-testid="remembered-steps">
      <span className={label}>Remembered step counts</span>
      <p className="text-xs text-slate-500">
        Image step counts new projects start with, each used only when that model renders.
      </p>
      <ul className="space-y-1 text-sm text-slate-300">
        {entries.map(([modelType, steps]) => (
          <li key={modelType} className="flex items-center gap-3">
            <span>
              <code>{modelType}</code>: {steps}
            </span>
            <button type="button" disabled={disabled} onClick={() => onRemove(modelType)} className={remove}>
              Remove
            </button>
          </li>
        ))}
        {legacy !== undefined ? (
          <li className="flex items-center gap-3">
            <span>older setting: {legacy}, for the image model new projects used before 3.46</span>
            <button type="button" disabled={disabled} onClick={onRemoveLegacy} className={remove}>
              Remove
            </button>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
