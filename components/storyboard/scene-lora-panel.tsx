"use client";

import { useId, useState } from "react";
import { LoraSelector } from "@/components/settings/lora-selector";
import {
  MAX_LORAS_PER_MODEL,
  type LoraSelection,
  type LoraSelectionSet,
  type SceneLoraOverride,
} from "@/lib/schemas/lora";

const EMPTY: SceneLoraOverride = { mode: "inherit", image: [], video: [] };

/**
 * Add the storyboard's LoRAs to a scene's own list.
 *
 * What the scene already has wins — including its strength for a LoRA both
 * name — so pulling in again never undoes an edit. The per-model ceiling still
 * holds; anything past it is reported rather than silently dropped.
 */
export function mergeLoras(
  current: LoraSelection[],
  incoming: LoraSelection[],
): { merged: LoraSelection[]; skipped: number } {
  const merged = current.map((entry) => ({ ...entry }));
  const names = new Set(merged.map((entry) => entry.name));
  let skipped = 0;
  for (const entry of incoming) {
    if (names.has(entry.name)) continue;
    if (merged.length >= MAX_LORAS_PER_MODEL) {
      skipped += 1;
      continue;
    }
    merged.push({ ...entry, ...(entry.triggerWords ? { triggerWords: [...entry.triggerWords] } : {}) });
    names.add(entry.name);
  }
  return { merged, skipped };
}

/**
 * Which radio is lit. "copy" is a way of *arriving* at an override, not a stored
 * mode — a copied scene saves as an ordinary override, so nothing has to resolve
 * a chain of scenes at generation time and editing one scene cannot silently
 * change another.
 */
type Choice = "inherit" | "override" | "copy";

const CHOICE_LABELS: Record<Choice, string> = {
  inherit: "Use storyboard LoRAs",
  override: "Override for this scene",
  copy: "Copy previous scene's LoRAs",
};

/**
 * Per-scene LoRA override.
 *
 * Overriding replaces the storyboard-wide selection rather than adding to it,
 * so what the scene shows is exactly what it will generate with — no hidden
 * inherited entries stacking underneath.
 */
export function SceneLoraPanel({
  projectId,
  value,
  previousLoras,
  storyboardLoras,
  busy = false,
  onSave,
}: {
  projectId: string;
  value?: SceneLoraOverride;
  /**
   * The immediately preceding scene's override, when it has one. Absent on the
   * first scene and whenever the previous scene inherits — there is then nothing
   * distinct to copy.
   */
  previousLoras?: SceneLoraOverride;
  /**
   * The storyboard-wide selection this scene inherits. Starting an override
   * from it is what lets a scene swap or add one LoRA and keep the rest.
   */
  storyboardLoras?: LoraSelectionSet;
  busy?: boolean;
  onSave: (next: SceneLoraOverride) => void;
}) {
  const [draft, setDraft] = useState<SceneLoraOverride>(value ?? EMPTY);
  const [choice, setChoice] = useState<Choice>(value?.mode === "override" ? "override" : "inherit");
  const [pulled, setPulled] = useState<{ added: number; skipped: number } | null>(null);
  const group = useId();
  const canCopy = previousLoras?.mode === "override";
  const choices: Choice[] = canCopy ? ["inherit", "override", "copy"] : ["inherit", "override"];
  const overriding = draft.mode === "override";
  const storyboardCount = (storyboardLoras?.image.length ?? 0) + (storyboardLoras?.video.length ?? 0);

  const pullStoryboard = (base: SceneLoraOverride): SceneLoraOverride => {
    const image = mergeLoras(base.image, storyboardLoras?.image ?? []);
    const video = mergeLoras(base.video, storyboardLoras?.video ?? []);
    setPulled({
      added: image.merged.length - base.image.length + video.merged.length - base.video.length,
      skipped: image.skipped + video.skipped,
    });
    return { mode: "override", image: image.merged, video: video.merged };
  };

  const pick = (next: Choice) => {
    setChoice(next);
    setPulled(null);
    if (next === "copy" && previousLoras) {
      setDraft({
        mode: "override",
        image: [...previousLoras.image],
        video: [...previousLoras.video],
      });
      return;
    }
    if (next === "override") {
      // An empty override would silently drop every inherited LoRA, so it
      // starts from what the scene was already generating with.
      setDraft(
        !draft.image.length && !draft.video.length && storyboardCount
          ? pullStoryboard(draft)
          : { ...draft, mode: "override" },
      );
      return;
    }
    setDraft({ ...draft, mode: "inherit" });
  };

  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer text-slate-300">
        LoRAs
        <span className="ml-2 text-[11px] text-slate-500">
          {value?.mode === "override"
            ? `overridden (${value.image.length + value.video.length} selected)`
            : "using storyboard selection"}
        </span>
      </summary>

      <div className="mt-2 space-y-3">
        <div className="flex flex-wrap gap-4 text-xs text-slate-300">
          {choices.map((mode) => (
            <label key={mode} className="flex items-center gap-1.5">
              <input
                type="radio"
                name={`lora-mode-${projectId}-${group}`}
                checked={choice === mode}
                disabled={busy}
                onChange={() => pick(mode)}
              />
              {CHOICE_LABELS[mode]}
            </label>
          ))}
        </div>

        {overriding ? (
          <>
            {choice === "copy" ? (
              <p className="text-xs text-slate-400" data-testid="lora-copied-note">
                Copied the previous scene&apos;s selection. Adjust it below if you need to, then
                save.
              </p>
            ) : null}
            {pulled ? (
              <p className="text-xs text-slate-400" data-testid="lora-pulled-note">
                {pulled.added
                  ? `Pulled in ${pulled.added} storyboard ${pulled.added === 1 ? "LoRA" : "LoRAs"}. Add, remove or swap any of them below, then save.`
                  : "Every storyboard LoRA is already in this scene's list."}
                {pulled.skipped
                  ? ` ${pulled.skipped} did not fit under the ${MAX_LORAS_PER_MODEL}-per-model limit.`
                  : ""}
              </p>
            ) : null}
            {storyboardCount > 0 ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => setDraft(pullStoryboard(draft))}
                className="rounded-md border border-white/10 px-2 py-1 text-xs text-slate-300 hover:border-accent disabled:opacity-50"
              >
                Pull in storyboard LoRAs ({storyboardCount})
              </button>
            ) : null}
            <div className="space-y-1">
              <span className="text-xs text-slate-400">Image LoRAs</span>
              <LoraSelector
                projectId={projectId}
                kind="image"
                value={draft.image}
                disabled={busy}
                onChange={(next) => setDraft((current) => ({ ...current, image: next }))}
              />
            </div>
            <div className="space-y-1">
              <span className="text-xs text-slate-400">Video LoRAs</span>
              <LoraSelector
                projectId={projectId}
                kind="video"
                value={draft.video}
                disabled={busy}
                onChange={(next) => setDraft((current) => ({ ...current, video: next }))}
              />
            </div>
          </>
        ) : (
          <p className="text-xs text-slate-500">
            This scene generates with whatever is selected in project settings.
          </p>
        )}

        <button
          type="button"
          disabled={busy}
          onClick={() => onSave(draft)}
          className="rounded-md border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-accent disabled:opacity-50"
        >
          Save scene LoRAs
        </button>
      </div>
    </details>
  );
}
