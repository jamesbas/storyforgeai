"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ASPECT_RATIOS,
  CREATIVE_MODES,
  GENERATION_MODES,
  MAX_CLIMAX_CHARACTERS,
  MAX_CONCEPT_CHARACTERS,
  MAX_SEGMENT_SECONDS,
  MIN_SEGMENT_SECONDS,
  KEYFRAME_RESOLUTION_PRESETS,
  SEGMENT_SECONDS,
  type DialogueDepth,
  type KeyframeResolutionPreset,
} from "@/lib/types";
import { beatBudget } from "@/lib/agents/beat-budget";
import { computeSegmentation } from "@/lib/duration";
import { ClimaxFields } from "@/components/shared/climax-fields";
import {
  AUDIENCE_PRESETS,
  CUSTOM_PRESET_VALUE,
  STYLE_PRESETS,
  TONE_PRESETS,
  type PresetOption,
} from "@/lib/presets";
import type { CreateProjectInput } from "@/lib/schemas/intake";
import type { Character } from "@/lib/schemas/character";
import type { GenerationDefaults } from "@/lib/schemas/generation-defaults";
import { AsyncStatus } from "@/components/shared/async-status";

export type NewProjectFormProps = {
  /**
   * `references` are uploaded after the project exists — the upload route is
   * keyed by project id, so there is nowhere to put them until then.
   */
  onSubmit: (
    values: CreateProjectInput,
    references: File[],
    options: { findRequirements: boolean },
  ) => Promise<void> | void;
  submitting?: boolean;
};

/**
 * What the suggestion was actually written from.
 *
 * Attaching pictures and getting back prose that reads as though they were seen
 * is the failure worth guarding against: without a vision model the provider
 * drops them silently and answers from the text alone.
 */
function suggestionStatus(result: {
  imagesRead?: number;
  imagesSupplied?: number;
  visionAvailable?: boolean;
  fromImagesOnly?: boolean;
  readFirst?: boolean;
}): string {
  const supplied = result.imagesSupplied ?? 0;
  if (supplied === 0) return "Suggestion ready. Review it below.";
  if (!result.visionAvailable) {
    return (
      "Suggestion ready, but written from your text alone — no vision model is configured, so " +
      "the images were not read. Set OPENAI_VISION_MODEL to have them looked at."
    );
  }
  const read = result.imagesRead ?? 0;
  if (read === 0) {
    return "Suggestion ready, but none of the images could be read. Review it below.";
  }
  const skipped = supplied - read;
  const tail = skipped > 0 ? ` ${skipped} could not be read.` : "";
  const how = result.readFirst ? " The vision model read the images; the planning model wrote it." : "";
  const images = `${read} reference image${read === 1 ? "" : "s"}`;
  if (result.fromImagesOnly) {
    return `Suggestion ready, written from ${images} alone.${tail}${how} Review it below.`;
  }
  return `Suggestion ready, written from your concept and ${images}.${tail}${how} Review it below.`;
}

/**
 * What this project will be pinned to, in one line.
 *
 * Null when nothing is configured, so a fresh install shows no note at all
 * rather than a sentence saying nothing will happen.
 */
function describeDefaults(defaults: GenerationDefaults): string | null {
  const parts: string[] = [];
  if (defaults.imageModel) parts.push(`image model ${defaults.imageModel}`);
  if (defaults.videoModel) parts.push(`video model ${defaults.videoModel}`);
  const loras = defaults.loras.image.length + defaults.loras.video.length;
  if (loras > 0) parts.push(`${loras} LoRA${loras === 1 ? "" : "s"}`);
  if (parts.length === 0) return null;
  return `This project will start with your saved defaults: ${parts.join(", ")}.`;
}

export function NewProjectForm({ onSubmit, submitting = false }: NewProjectFormProps) {
  const [concept, setConcept] = useState("");
  // What the box held before the first accepted Expand with AI suggestion
  // replaced it. Null while the concept is entirely the user's own text.
  const [typedConcept, setTypedConcept] = useState<string | null>(null);
  // Not a project setting: it decides where the form goes next. Off unless
  // asked for, because reading the concept takes the planning model a while.
  const [findRequirements, setFindRequirements] = useState(false);
  const [climax, setClimax] = useState("");
  const [aftermathScenes, setAftermathScenes] = useState<number | undefined>(undefined);
  const [references, setReferences] = useState<File[]>([]);
  const [duration, setDuration] = useState(60);
  const [segmentSeconds, setSegmentSeconds] = useState<number>(SEGMENT_SECONDS);
  const [aspectRatio, setAspectRatio] = useState<(typeof ASPECT_RATIOS)[number]>("16:9");
  // Empty lets the project choose: Native where its image model has a native
  // size, Standard otherwise (SPEC-014 Step 8).
  const [resolutionPreset, setResolutionPreset] = useState<KeyframeResolutionPreset | "">("");
  const [style, setStyle] = useState("cinematic");
  const [tone, setTone] = useState("inspirational");
  const [audience, setAudience] = useState("general audience");
  const [creativeMode, setCreativeMode] = useState<(typeof CREATIVE_MODES)[number]>("film_short");
  const [generationMode, setGenerationMode] =
    useState<(typeof GENERATION_MODES)[number]>("video_segments");
  const [narrationRequired, setNarration] = useState(false);
  // On by default: since dialogue modes, unchecked means every scene is silent,
  // where before the flag was ignored and scenes spoke anyway.
  const [dialogueRequired, setDialogue] = useState(true);
  const [dialogueDepth, setDialogueDepth] = useState<DialogueDepth>("auto");
  const [musicRequired, setMusic] = useState(false);
  const [sfxRequired, setSfx] = useState(false);
  const [useCharacterLibrary, setUseCharacterLibrary] = useState(false);
  const [characterIds, setCharacterIds] = useState<string[]>([]);
  const [characterWardrobe, setCharacterWardrobe] = useState<Record<string, string>>({});
  const [characters, setCharacters] = useState<Character[]>([]);
  const [defaultsNote, setDefaultsNote] = useState<string | null>(null);
  const [enhancing, setEnhancing] = useState(false);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [enhanceStatus, setEnhanceStatus] = useState<string | null>(null);
  const [enhanceFailed, setEnhanceFailed] = useState(false);
  // A blank box with pictures attached asks for a concept written from them.
  const fromImagesOnly = concept.trim() === "" && references.length > 0;

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/characters");
        if (res.ok) setCharacters(((await res.json()) as { characters: Character[] }).characters);
      } catch {
        // non-fatal: the library is optional, the form still works without it
      }
    })();
  }, []);

  // Saying what a project will be pinned to, rather than letting it be
  // discovered afterwards on the settings screen.
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/settings/generation-defaults", { cache: "no-store" });
        if (!res.ok) return;
        const { defaults } = (await res.json()) as { defaults: GenerationDefaults };
        setDefaultsNote(describeDefaults(defaults));
      } catch {
        // non-fatal: the note is informational, and the defaults still apply
      }
    })();
  }, []);

  const toggleCharacter = useCallback((id: string) => {
    setCharacterIds((current) =>
      current.includes(id) ? current.filter((c) => c !== id) : [...current, id],
    );
  }, []);

  /**
   * Ask the planning model to expand the concept. The answer is shown for
   * approval rather than written into the field: the concept is the one thing
   * every downstream agent reads, so replacing it silently would hand the film
   * to whatever the model happened to invent.
   */
  const requestSuggestion = useCallback(async () => {
    setEnhancing(true);
    setEnhanceFailed(false);
    setSuggestion(null);
    setEnhanceStatus(
      fromImagesOnly
        ? `Writing a concept from ${references.length} reference image${references.length === 1 ? "" : "s"}\u2026`
        : references.length > 0
          ? `Expanding your concept, reading ${references.length} reference image${references.length === 1 ? "" : "s"}\u2026`
          : "Expanding your concept\u2026",
    );
    try {
      // Multipart only when there are pictures to send; the route still takes
      // JSON, and a plain expansion has no reason to pay for a form body.
      let body: BodyInit;
      let headers: HeadersInit | undefined;
      const fields = {
        concept,
        requestedDurationSeconds: Number(duration),
        style,
        tone,
        audience,
        creativeMode,
      };
      if (references.length > 0) {
        const form = new FormData();
        for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
        for (const file of references) form.append("images", file);
        body = form;
      } else {
        body = JSON.stringify(fields);
        headers = { "content-type": "application/json" };
      }

      const res = await fetch("/api/concept/enhance", { method: "POST", body, ...(headers ? { headers } : {}) });
      if (!res.ok) {
        const errorBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errorBody.error ?? "Could not expand the concept.");
      }
      const result = (await res.json()) as {
        concept: string;
        imagesRead?: number;
        imagesSupplied?: number;
        visionAvailable?: boolean;
        fromImagesOnly?: boolean;
        readFirst?: boolean;
      };
      setSuggestion(result.concept);
      setEnhanceStatus(suggestionStatus(result));
    } catch (e) {
      setEnhanceFailed(true);
      setEnhanceStatus(e instanceof Error ? e.message : "Could not expand the concept.");
    } finally {
      setEnhancing(false);
    }
  }, [concept, duration, style, tone, audience, creativeMode, references, fromImagesOnly]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    await onSubmit(
      {
        concept,
        ...(typedConcept !== null ? { typedConcept } : {}),
        requestedDurationSeconds: Number(duration),
        segmentSeconds: Number(segmentSeconds),
        aspectRatio,
        ...(resolutionPreset ? { resolutionPreset } : {}),
        style,
        tone,
        audience: audience || undefined,
        creativeMode,
        generationMode,
        narrationRequired,
        dialogueRequired,
        dialogueDepth: dialogueRequired ? dialogueDepth : "auto",
        musicRequired,
        sfxRequired,
        useCharacterLibrary,
        characterIds: useCharacterLibrary ? characterIds : [],
        // Only send wardrobe for characters actually in this project.
        characterWardrobe: useCharacterLibrary
          ? Object.fromEntries(
              characterIds
                .map((id) => [id, characterWardrobe[id]?.trim() ?? ""])
                .filter(([, value]) => value !== ""),
            )
          : {},
        ...(climax.trim() ? { climax: climax.trim() } : {}),
        ...(aftermathScenes !== undefined ? { aftermathScenes } : {}),
      },
      references,
      { findRequirements },
    );
  }

  const field = "rounded-md border border-white/10 bg-canvas px-3 py-2 text-sm outline-none focus:border-accent";
  const label = "block text-xs font-medium uppercase tracking-wide text-slate-400";
  const conceptTooLong = concept.length > MAX_CONCEPT_CHARACTERS;
  // Every scene is the same fixed length, so a brief describing more actions
  // than there are scenes is compressed — and the only cheap fix is the one
  // that is still available here.
  const budget = beatBudget({
    concept,
    requestedDurationSeconds: Number(duration),
    segmentSeconds: Number(segmentSeconds),
  });
  const sceneCount =
    duration > 0 && segmentSeconds >= MIN_SEGMENT_SECONDS && segmentSeconds <= MAX_SEGMENT_SECONDS
      ? computeSegmentation(Number(duration), Number(segmentSeconds)).segmentCount
      : 0;
  const climaxTooLong = climax.length > MAX_CLIMAX_CHARACTERS;

  /**
   * Preset dropdown with a free-text escape hatch.
   *
   * These fields are interpolated verbatim into image and video prompts, so any
   * wording is valid — the presets exist to make the useful values one click
   * away, not to restrict them.
   */
  const presetPicker = (
    id: string,
    labelText: string,
    presets: readonly PresetOption[],
    value: string,
    onChange: (next: string) => void,
  ) => {
    const isPreset = presets.some((p) => p.value === value);
    return (
      <div>
        <label htmlFor={id} className={label}>
          {labelText}
        </label>
        <select
          id={id}
          value={isPreset ? value : CUSTOM_PRESET_VALUE}
          onChange={(e) => onChange(e.target.value === CUSTOM_PRESET_VALUE ? "" : e.target.value)}
          className={`mt-1 w-full ${field}`}
        >
          {presets.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
          <option value={CUSTOM_PRESET_VALUE}>Custom…</option>
        </select>
        {!isPreset && (
          <input
            aria-label={`${labelText} (custom)`}
            required
            value={value}
            onChange={(e) => onChange(e.target.value)}
            placeholder={`Describe the ${labelText.toLowerCase()} in your own words`}
            className={`mt-2 w-full ${field}`}
          />
        )}
      </div>
    );
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-5" aria-label="New project">
      <div>
        <div className="flex items-baseline justify-between gap-3">
          <label htmlFor="concept" className={label}>
            Concept
          </label>
          <button
            type="button"
            onClick={() => void requestSuggestion()}
            disabled={
              enhancing || conceptTooLong || (concept.trim().length === 0 && references.length === 0)
            }
            title={
              concept.trim().length === 0 && references.length === 0
                ? "Type a concept, or attach reference images to write one from them"
                : undefined
            }
            className="text-xs text-accent underline underline-offset-2 disabled:no-underline disabled:opacity-40"
          >
            {enhancing
              ? fromImagesOnly
                ? "Writing…"
                : "Expanding…"
              : fromImagesOnly
                ? "Write from images"
                : "Expand with AI"}
          </button>
        </div>
        <textarea
          id="concept"
          name="concept"
          required
          value={concept}
          onChange={(e) => {
            setConcept(e.target.value);
            // Clearing the box is starting again: what comes next is typed.
            if (e.target.value.trim() === "") setTypedConcept(null);
          }}
          rows={4}
          placeholder="A short film about a lighthouse keeper who befriends a storm."
          className={`mt-1 w-full ${field}`}
        />
        <p
          data-testid="concept-length"
          className={`mt-1 text-right text-xs ${
            conceptTooLong ? "text-red-300" : "text-slate-500"
          }`}
        >
          {concept.length.toLocaleString("en-GB")} /{" "}
          {MAX_CONCEPT_CHARACTERS.toLocaleString("en-GB")} characters
          {conceptTooLong ? " — too long to create a project" : ""}
        </p>
        <p className="mt-1 text-xs text-slate-500">
          Every agent downstream reads this and nothing else describes your idea, so a fuller
          concept produces a fuller film. Expand with AI develops the opening, causal progression,
          escalation and ending while preserving your premise, or write the whole thing yourself.
          Or leave it empty, attach reference images below, and press{" "}
          <strong>Write from images</strong> for a concept drawn from the pictures alone.
        </p>
        <AsyncStatus
          message={enhanceStatus}
          busy={enhancing}
          failed={enhanceFailed}
          className="mt-1"
          testId="concept-enhance-status"
        />
        {suggestion !== null ? (
          <div
            data-testid="concept-suggestion"
            className="mt-2 rounded-md border border-accent/40 bg-panel/60 p-3"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-400">
              Suggested concept
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm text-slate-200">{suggestion}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  // Only the first acceptance records it: expanding an
                  // expansion leaves the user's own words where they were.
                  setTypedConcept((current) => current ?? concept);
                  setConcept(suggestion);
                  setSuggestion(null);
                  setEnhanceStatus("Concept replaced. Edit it freely before creating.");
                }}
                className="rounded-md bg-accent-solid px-3 py-1.5 text-xs font-semibold text-white"
              >
                Use this
              </button>
              <button
                type="button"
                onClick={() => {
                  setSuggestion(null);
                  setEnhanceStatus("Suggestion discarded. Your concept is unchanged.");
                }}
                className="rounded-md border border-white/10 px-3 py-1.5 text-xs text-slate-300"
              >
                Keep mine
              </button>
            </div>
          </div>
        ) : null}
      </div>

      <div>
        <label htmlFor="references" className={label}>
          Reference images <span className="normal-case tracking-normal">— optional</span>
        </label>
        <p className="mt-1 text-xs text-slate-500">
          Pictures whose look you want, from outside this project. They are read into a written
          description the planning agents use; the concept above still leads. Add none and nothing
          changes. Add some before pressing <strong>Expand with AI</strong> and they are read into
          the expansion too, so a picture can shape the story rather than only the look. Leave the
          concept empty and the button becomes <strong>Write from images</strong>, which writes a
          concept from the pictures alone for you to review.
        </p>
        <input
          id="references"
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          onChange={(e) => setReferences(Array.from(e.target.files ?? []).slice(0, 6))}
          className={`mt-2 text-xs text-slate-400 file:mr-3 file:rounded-md file:border file:border-white/10 file:bg-panel/60 file:px-3 file:py-1.5 file:text-xs file:text-slate-200`}
        />
        {references.length > 0 ? (
          <p className="mt-1 text-xs text-slate-400" data-testid="reference-count">
            {references.length} image{references.length === 1 ? "" : "s"} will be uploaded once the
            project is created, and read now if you press{" "}
            <strong>{fromImagesOnly ? "Write from images" : "Expand with AI"}</strong>.
          </p>
        ) : null}
      </div>
      {defaultsNote ? (
        <p className="text-xs text-slate-400" data-testid="generation-defaults-note">
          {defaultsNote} Change them for this project afterwards under Project → Settings, or change
          what every new project starts from under{" "}
          <Link href="/settings" className="text-accent underline underline-offset-2">
            Settings
          </Link>
          .
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="duration" className={label}>
            Duration (seconds)
          </label>
          <input
            id="duration"
            name="requestedDurationSeconds"
            type="number"
            min={1}
            max={3600}
            required
            value={duration}
            onChange={(e) => setDuration(Number(e.target.value))}
            className={`mt-1 w-full ${field}`}
          />
        </div>
        <div>
          <label htmlFor="segmentSeconds" className={label}>
            Clip length (seconds)
          </label>
          <input
            id="segmentSeconds"
            name="segmentSeconds"
            type="number"
            min={MIN_SEGMENT_SECONDS}
            max={MAX_SEGMENT_SECONDS}
            required
            value={segmentSeconds}
            onChange={(e) => setSegmentSeconds(Number(e.target.value))}
            className={`mt-1 w-full ${field}`}
          />
          <p className="mt-1 text-[11px] text-slate-500">
            {MIN_SEGMENT_SECONDS}–{MAX_SEGMENT_SECONDS}s per clip.{" "}
            {segmentSeconds >= MIN_SEGMENT_SECONDS && segmentSeconds <= MAX_SEGMENT_SECONDS && duration > 0
              ? `${Math.ceil(duration / segmentSeconds)} scenes to generate.`
              : ""}
          </p>
        </div>
        {budget ? (
          <div
            className="rounded-md border border-amber-400/30 bg-amber-400/5 p-2.5 sm:col-span-2"
            data-testid="beat-budget-warning"
          >
            <p className="text-[11px] text-amber-200/90">
              Your concept describes about {budget.impliedBeats} distinct actions, but{" "}
              {duration}s only gives {budget.availableScenes} scenes. Every scene is the same
              length, so the extra action has to be compressed — usually by rushing the middle and
              filling the end.
            </p>
            <button
              type="button"
              onClick={() => setDuration(budget.suggestedDurationSeconds)}
              data-testid="raise-duration"
              className="mt-2 rounded-md border border-amber-400/40 px-2.5 py-1 text-[11px] text-amber-100 hover:border-amber-300"
            >
              Raise to {budget.suggestedDurationSeconds}s
            </button>
            <span className="ml-2 text-[10px] text-slate-500">
              Or shorten the concept. This is an estimate — create it anyway if you disagree.
            </span>
          </div>
        ) : null}
        <div className="sm:col-span-2">
          <ClimaxFields
            climax={climax}
            aftermath={aftermathScenes}
            segmentCount={sceneCount}
            onClimaxChange={setClimax}
            onAftermathChange={setAftermathScenes}
            field={field}
            label={label}
          />
        </div>
        <div>
          <label htmlFor="aspectRatio" className={label}>
            Aspect ratio
          </label>
          <select
            id="aspectRatio"
            value={aspectRatio}
            onChange={(e) => setAspectRatio(e.target.value as (typeof ASPECT_RATIOS)[number])}
            className={`mt-1 w-full ${field}`}
          >
            {ASPECT_RATIOS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
        {presetPicker("style", "Style", STYLE_PRESETS, style, setStyle)}
        {presetPicker("tone", "Tone", TONE_PRESETS, tone, setTone)}
        {presetPicker("audience", "Audience", AUDIENCE_PRESETS, audience, setAudience)}
        <div>
          <label htmlFor="resolutionPreset" className={label}>
            Resolution
          </label>
          <select
            id="resolutionPreset"
            value={resolutionPreset}
            onChange={(e) => setResolutionPreset(e.target.value as KeyframeResolutionPreset | "")}
            className={`mt-1 w-full ${field}`}
          >
            <option value="">automatic (native where the image model has one, else standard)</option>
            {KEYFRAME_RESOLUTION_PRESETS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="creativeMode" className={label}>
            Creative mode
          </label>
          <select
            id="creativeMode"
            value={creativeMode}
            onChange={(e) => setCreativeMode(e.target.value as (typeof CREATIVE_MODES)[number])}
            className={`mt-1 w-full ${field}`}
          >
            {CREATIVE_MODES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="generationMode" className={label}>
            Generation mode
          </label>
          <select
            id="generationMode"
            value={generationMode}
            onChange={(e) =>
              setGenerationMode(e.target.value as (typeof GENERATION_MODES)[number])
            }
            className={`mt-1 w-full ${field}`}
          >
            {GENERATION_MODES.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </div>

      <fieldset className="flex flex-wrap gap-4 text-sm">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={narrationRequired} onChange={(e) => setNarration(e.target.checked)} />
          Narration
        </label>
        <label className="flex items-center gap-2" title="Characters speak on screen. Unchecked makes every scene silent.">
          <input type="checkbox" checked={dialogueRequired} onChange={(e) => setDialogue(e.target.checked)} />
          Dialogue
        </label>
        {dialogueRequired ? (
          <label className="flex items-center gap-2" title="How much the scenes speak. Full and Brief apply to every scene with someone on screen; scenes with nobody in them stay silent.">
            <span className="sr-only">Dialogue depth</span>
            <select
              aria-label="Dialogue depth"
              value={dialogueDepth}
              onChange={(e) => setDialogueDepth(e.target.value as DialogueDepth)}
              className="rounded-md border border-white/10 bg-canvas px-2 py-0.5 text-sm text-slate-200"
            >
              <option value="auto">Auto — each scene decides</option>
              <option value="full">Full — conversation</option>
              <option value="brief">Brief — a line or two</option>
            </select>
          </label>
        ) : null}
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={musicRequired} onChange={(e) => setMusic(e.target.checked)} />
          Music
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={sfxRequired} onChange={(e) => setSfx(e.target.checked)} />
          SFX
        </label>
      </fieldset>

      {/*
        `min-w-0` is load-bearing: a <fieldset> defaults to `min-inline-size:
        min-content`, so without it the element refuses to shrink and a long
        character description drags the whole page wider than the viewport,
        pushing the sidebar off screen.
      */}
      <fieldset className="min-w-0 space-y-3 rounded-md border border-white/10 bg-canvas/40 p-3">
        <legend className="px-1 text-xs font-medium uppercase tracking-wide text-slate-400">
          Characters
        </legend>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={useCharacterLibrary}
            onChange={(e) => setUseCharacterLibrary(e.target.checked)}
          />
          Use saved character descriptions
        </label>
        <p className="text-[11px] text-slate-500">
          Locks the selected characters&apos; appearance into the visual bible, the scene cards, and
          every image and video prompt, so the same person looks the same in every clip. Wardrobe is
          set per project — the same character can wear something different in the next story.
        </p>

        {useCharacterLibrary ? (
          characters.length === 0 ? (
            <p className="text-xs text-slate-400">
              No characters saved yet.{" "}
              <Link href="/settings" className="text-accent underline underline-offset-2">
                Add one in Settings
              </Link>
              .
            </p>
          ) : (
            <ul className="space-y-2">
              {characters.map((character) => (
                <li key={character.id} className="min-w-0">
                  <label className="flex min-w-0 items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="mt-1 flex-none"
                      checked={characterIds.includes(character.id)}
                      onChange={() => toggleCharacter(character.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{character.name}</span>
                      {/*
                        Clamped rather than truncated: these descriptions run to
                        several hundred words, and `truncate` sets
                        `white-space: nowrap`, which makes the min-content width
                        the full length of the text. No `block` here — the
                        line-clamp utility supplies its own `display`, and a
                        display utility alongside it wins and cancels the clamp.
                      */}
                      <span
                        className="line-clamp-2 break-words text-xs text-slate-500"
                        title={character.description}
                      >
                        {character.description}
                      </span>
                    </span>
                  </label>
                  {characterIds.includes(character.id) ? (
                    <div className="ml-6 mt-1">
                      <input
                        aria-label={`Wardrobe for ${character.name}`}
                        maxLength={500}
                        value={characterWardrobe[character.id] ?? character.wardrobe ?? ""}
                        onChange={(e) =>
                          setCharacterWardrobe((current) => ({
                            ...current,
                            [character.id]: e.target.value,
                          }))
                        }
                        placeholder={`What ${character.name} wears in this story — e.g. a fitted white tank top, black tailored trousers, black ankle boots`}
                        className={`w-full ${field}`}
                      />
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )
        ) : null}
      </fieldset>

      <div>
        <label className="flex items-start gap-2 text-sm text-slate-200">
          <input
            type="checkbox"
            checked={findRequirements}
            onChange={(e) => setFindRequirements(e.target.checked)}
            aria-describedby="find-requirements-help"
            className="mt-1"
          />
          <span>List the facts the film must keep</span>
        </label>
        <p id="find-requirements-help" className="ml-6 mt-0.5 text-xs text-slate-500">
          After the project is created, StoryForge lists what your concept says the film must keep,
          for you to review and approve on the Agentic Canvas. Nothing applies until you approve it.
        </p>
      </div>

      <button
        type="submit"
        disabled={submitting || conceptTooLong || climaxTooLong}
        className="rounded-md bg-accent-solid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
      >
        {submitting ? "Creating…" : "Create Storyboard"}
      </button>
    </form>
  );
}
