"use client";

import { useState } from "react";
import { AUDIENCE_PRESETS, CUSTOM_PRESET_VALUE, STYLE_PRESETS, TONE_PRESETS, type PresetOption } from "@/lib/presets";
import type { Project } from "@/lib/schemas/project";

type StoryField = "audience" | "tone" | "style";
const CHOICES: readonly { field: StoryField; label: string; presets: readonly PresetOption[] }[] = [
  { field: "audience", label: "Audience", presets: AUDIENCE_PRESETS },
  { field: "tone", label: "Tone", presets: TONE_PRESETS },
  { field: "style", label: "Style", presets: STYLE_PRESETS },
];
const FIELD = "rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm text-slate-200 disabled:opacity-50";

/**
 * One of the choices made on the New project page. A listed one saves as it is
 * picked; wording of your own saves on a button, because every half-typed one
 * would otherwise be what the next prompts are written for.
 */
function StoryChoice({ label, presets, saved, busy, onSave }: {
  label: string;
  presets: readonly PresetOption[];
  saved: string | undefined;
  busy: boolean;
  onSave: (value: string) => void;
}) {
  /** Wording being typed, null while there is none. */
  const [draft, setDraft] = useState<string | null>(null);
  const listed = presets.find((preset) => preset.value === saved);
  const typing = draft !== null && draft.trim() !== saved;
  const custom = typing || Boolean(saved && !listed);
  const text = (draft ?? saved ?? "").trim();
  return (
    <div>
      <label className="block text-sm text-slate-300">
        {label}
        <select
          value={custom ? CUSTOM_PRESET_VALUE : saved ?? ""}
          disabled={busy}
          onChange={(e) => {
            if (e.target.value === CUSTOM_PRESET_VALUE) return setDraft(listed ? "" : saved ?? "");
            setDraft(null);
            onSave(e.target.value);
          }}
          className={`mt-1 block w-full max-w-md ${FIELD}`}
        >
          {saved ? null : <option value="" disabled>Not set</option>}
          {presets.map((preset) => <option key={preset.value} value={preset.value}>{preset.label}</option>)}
          <option value={CUSTOM_PRESET_VALUE}>Custom…</option>
        </select>
      </label>
      {custom ? (
        <div className="mt-2 flex max-w-md flex-wrap items-center gap-3">
          <input
            aria-label={`${label} (custom)`}
            value={draft ?? saved ?? ""}
            maxLength={500}
            disabled={busy}
            placeholder={`Describe the ${label.toLowerCase()} in your own words`}
            onChange={(e) => setDraft(e.target.value)}
            className={`min-w-0 flex-1 ${FIELD}`}
          />
          <button
            type="button"
            disabled={busy || !typing || !text}
            onClick={() => onSave(text)}
            className="rounded-md border border-white/10 px-3 py-1.5 text-sm hover:border-accent disabled:opacity-50"
          >
            Save {label.toLowerCase()}
          </button>
          {typing ? <span className="text-xs text-amber-200">Not saved yet</span> : null}
        </div>
      ) : listed ? <p className="mt-1 max-w-2xl text-xs text-slate-500">{listed.description}</p> : null}
    </div>
  );
}

export function StorySettings({ project, busy, onSave }: {
  project: Pick<Project, StoryField>;
  busy: boolean;
  onSave: (patch: Partial<Record<StoryField, string>>) => void;
}) {
  return (
    <div className="space-y-4" data-testid="story-settings">
      <p className="max-w-2xl text-xs text-slate-400">
        Whatever is written from now on uses these. Scene cards, prompts, pictures and clips you already have stay as
        they are. To use them in the pictures and clips, <strong>rewrite the prompts</strong> on the storyboard page
        and render again. To change the story as well, run the <strong>Agentic canvas</strong> again, then regenerate
        the storyboard.
      </p>
      {CHOICES.map(({ field, label, presets }) => (
        <StoryChoice key={field} label={label} presets={presets} saved={project[field]} busy={busy} onSave={(value) => onSave({ [field]: value })} />
      ))}
    </div>
  );
}