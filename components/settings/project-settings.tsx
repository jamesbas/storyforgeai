"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChecksTable } from "@/components/shared/checks-table";
import { CollapsibleSection } from "@/components/shared/collapsible-section";
import Link from "next/link";
import { LoraSelector } from "@/components/settings/lora-selector";
import { VideoSpeedups } from "@/components/settings/video-speedups";
import { ImageSpeedups } from "@/components/settings/image-speedups";
import type { ReferenceCompression } from "@/lib/wangp/reference-compression";
import { ConceptImages } from "@/components/settings/concept-images";
import { ClimaxSettings } from "@/components/settings/climax-settings";
import { StorySettings } from "@/components/settings/story-settings";
import { DialogueSyncPanel } from "@/components/storyboard/dialogue-sync-panel";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import type { LoraSelectionSet } from "@/lib/schemas/lora";
import type { WangpModel } from "@/lib/schemas/wangp";
import type { Character } from "@/lib/schemas/character";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { DialogueDepth, KeyframeCheckMode, KeyframeResolutionPreset, ResolutionPreset } from "@/lib/types";
import { keyframeCheckMode } from "@/lib/schemas/scene-check";
import { isRealisticStyle } from "@/lib/agents/physical-wording";
import { physicalChecksOn } from "@/lib/agents/scene-state";
import { KEYFRAME_RESOLUTION_PRESETS, MAX_SEGMENT_SECONDS, MIN_SEGMENT_SECONDS, RESOLUTION_PRESETS } from "@/lib/types";
import { RESOLUTION_DOCS } from "@/lib/presets";
import { clampPreset, resolveResolution, videoResolutionCeiling } from "@/lib/wangp/resolution";
import { clipLengthGuidance } from "@/lib/wangp/clip-length";
import {
  ESTIMATE_HARDWARE,
  FL2VA_ESTIMATE_MINUTES,
  ref2vaAcceleratedMinutes,
  ref2vaEstimateMinutes,
} from "@/lib/wangp/render-estimate";
import { familyOf, isMinimaxFamily, type ModelFamily } from "@/lib/wangp/family";
import { isStandardQwen21Model } from "@/lib/wangp/qwen21";
import { imageStepOverride, type ImageStepOverride } from "@/lib/wangp/steps";
import type {
  ImageGuidanceChoice,
  ImageNativeChoice,
  ImageSizesChoice,
  ImageProfileChoice,
  ImageStepsChoice,
} from "@/lib/services/wangp-service";

type ModelsResponse = { models: WangpModel[]; total: number; availabilityKnown: boolean };

/** What a job would actually run on, and whether WanGP is answering. */
type ModelChoice = {
  status: {
    enabled: boolean;
    mode: "mock" | "live";
    url: string;
    ok: boolean;
    /** Whether WanGP accepts the reference-image paths every render sends. */
    filesystemReads?: boolean;
  };
  /** Why this project sends reference images, which decides what the notice says. */
  refsNeededFor?: { characters: boolean; carriedFrames: boolean };
  /** Pins WanGP has never heard of, as opposed to pins it overrode for a reason. */
  pinMissing?: { image: boolean; video: boolean };
  image: {
    modelType: string;
    name: string;
    steps?: ImageStepsChoice;
    guidance?: ImageGuidanceChoice;
    /** The Native keyframe size; null when none is known (renders at High). */
    native?: ImageNativeChoice;
  sizes?: ImageSizesChoice;
    /** The accelerator profile applied to this model, which then sets its steps and CFG. */
    profile?: ImageProfileChoice;
  } | null;
  video: { modelType: string; name: string } | null;
};

type SettingsPatch = {
  audience?: string;
  tone?: string;
  style?: string;
  imageModel?: string;
  videoModel?: string;
  videoTier?: "fl2va" | "ref2va";
  imageStepsFor?: { modelType: string; steps: number | null };
  imageGuidanceFor?: { modelType: string; guidance: number | null };
  imageAcceleratorProfileFor?: { modelType: string; profileId: string | null };
  videoSteps?: number | null;
  videoAcceleratorProfile?: string | null;
  referenceCompression?: ReferenceCompression;
  resolutionPreset?: KeyframeResolutionPreset;
  videoResolutionPreset?: ResolutionPreset;
  segmentSeconds?: number;
  qcEnabled?: boolean;
  dialogueDepth?: DialogueDepth;
  sceneCheckDepth?: "quick" | "deep";
  checkFirst?: "off" | "quick" | "deep";
  keyframeCheck?: KeyframeCheckMode;
  physicalChecks?: "on" | "off";
  physicalFixes?: "auto" | "all" | "flag";
  characterWardrobe?: Record<string, string>;
  useCharacterReferenceImages?: boolean;
  videoCharacterReferences?: boolean;
  videoReferencesPerCharacter?: number;
  endFrameReferences?: boolean;
  loras?: LoraSelectionSet;
  climax?: string | null;
  aftermathScenes?: number | null;
};

const CARD_TITLE = {
  story: "Story settings",
  concept: "Concept images",
  climax: "Story climax",
  dialogue: "Dialogue",
  models: "Generation models",
  output: "Size, clip length and steps",
  checks: "Scene check",
  loras: "LoRAs for this storyboard",
  wardrobe: "Starting wardrobe",
} as const;
type SettingsCard = keyof typeof CARD_TITLE;

/** Which card each setting is on, so its "Saved" shows there. A setting added without one does not compile. */
const CARD_OF: Record<keyof SettingsPatch, SettingsCard> = {
  audience: "story",
  tone: "story",
  style: "story",
  climax: "climax",
  aftermathScenes: "climax",
  dialogueDepth: "dialogue",
  imageModel: "models",
  videoModel: "models",
  videoTier: "models",
  useCharacterReferenceImages: "models",
  videoCharacterReferences: "models",
  videoReferencesPerCharacter: "models",
  endFrameReferences: "models",
  resolutionPreset: "output",
  videoResolutionPreset: "output",
  segmentSeconds: "output",
  imageStepsFor: "output",
  imageGuidanceFor: "output",
  imageAcceleratorProfileFor: "output",
  videoSteps: "output",
  videoAcceleratorProfile: "output",
  referenceCompression: "output",
  qcEnabled: "checks",
  sceneCheckDepth: "checks",
  checkFirst: "checks",
  keyframeCheck: "checks",
  physicalChecks: "checks",
  physicalFixes: "checks",
  loras: "loras",
  characterWardrobe: "wardrobe",
};

type SaveNotice = { card: SettingsCard; ok: boolean; at: number; reason?: string };

/** What a card's heading says of the last change on it. */
function CardStatus({ card, notice, unsaved = false }: { card: SettingsCard; notice: SaveNotice | null; unsaved?: boolean }) {
  if (unsaved) return <span className="text-amber-200">Not saved yet</span>;
  if (notice?.card !== card) return null;
  return notice.ok ? <span className="text-emerald-400">✓ Saved</span> : <span className="text-red-300">Not saved</span>;
}

const SAVED_SHOWN_MS = 4000;

/**
 * The same news where it cannot be missed: a heading can be off the screen when
 * the setting changed is at the foot of a long card. A failure stays until the
 * next change, because the setting on screen is then not the one stored.
 */
function SaveToast({ notice }: { notice: SaveNotice | null }) {
  const [gone, setGone] = useState<number | null>(null);
  const at = notice?.ok ? notice.at : null;
  useEffect(() => {
    if (at === null) return;
    const timer = setTimeout(() => setGone(at), SAVED_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [at]);
  if (!notice || (notice.ok && gone === notice.at)) return null;
  return (
    <p
      role={notice.ok ? "status" : "alert"}
      data-testid="settings-save-toast"
      className={`fixed bottom-4 right-4 z-50 max-w-sm rounded-md border px-4 py-3 text-sm shadow-lg ${notice.ok
        ? "border-emerald-500/50 bg-emerald-950 text-emerald-200" : "border-red-500/50 bg-red-950 text-red-200"}`}
    >
      <strong>{notice.ok ? "✓ Saved" : "Not saved"}</strong> — {CARD_TITLE[notice.card]}
      {notice.reason ? <span className="mt-1 block text-xs">{notice.reason}</span> : null}
    </p>
  );
}
const CHECK_SELECT = "mt-1 block max-w-full rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm text-slate-200";

const PHYSICS_HINT = {
  auto:
    "Looks for poses a body could not hold. If only a pose has to change, StoryForge fixes it and carries on. " +
    "Anything that would change your story, such as untying someone or opening clothing, waits for you with a fix ready to use.",
  all:
    "Also makes fixes that move somebody, untie them or open clothing, as long as the same people still do the same thing. " +
    "A fix that changes who does it or what happens still waits for you. Every fix can be undone.",
  flag: "Looks for poses a body could not hold and lists them on the scene, with suggestions. Nothing is changed for you.",
  off: "Impossible poses are not looked for unless you turn this on.",
} as const;

const KEYFRAME_HINT: Record<KeyframeCheckMode, string> = {
  off: "Finished images are not checked unless you press Check keyframes on a scene.",
  flag: "Looks at each new image for missing or extra people, or the wrong place, clothing or action, and lists what it finds on the scene.",
  rerender:
    "Does the same, then renders each image that fails once more and keeps the better one. It can re-render a good image over a small clothing detail.",
};

/** One check: what it is, when it happens, what the chosen option does, and what it costs. */
function CheckSetting({ label, when, hint, time, children }: {
  label: string;
  when: string;
  hint: string;
  time?: string;
  children: ReactNode;
}) {
  return (
    <div className="text-xs">
      <p className="text-slate-300">
        <strong>{label}</strong> <span className="text-slate-500">— {when.charAt(0).toLowerCase() + when.slice(1)}</span>
      </p>
      {children}
      <p className="mt-1 text-slate-500">
        {hint}{time ? <span className="text-slate-400"> {time}</span> : null}
      </p>
    </div>
  );
}

/**
 * Per-project settings.
 *
 * Model pins only affect future generations, so they stay editable for the life
 * of the project. When WanGP reports installation state, the lists default to
 * installed models only. MCP v2 omits that state, so its full catalog remains
 * visible rather than presenting an empty picker.
 */
export function ProjectSettings({ projectId }: { projectId: string }) {
  const [record, setRecord] = useState<ProjectRecord | null>(null);
  const [imageModels, setImageModels] = useState<WangpModel[]>([]);
  const [videoModels, setVideoModels] = useState<WangpModel[]>([]);
  const [counts, setCounts] = useState({ image: 0, video: 0 });
  const [availabilityKnown, setAvailabilityKnown] = useState(true);
  const [showAll, setShowAll] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<SaveNotice | null>(null);
  const savedIn = useCallback((card: SettingsCard) => setNotice({ card, ok: true, at: Date.now() }), []);
  const conceptSaved = useCallback(() => savedIn("concept"), [savedIn]);
  const [cast, setCast] = useState<Character[]>([]);
  const [wardrobe, setWardrobe] = useState<Record<string, string>>({});
  const [loras, setLoras] = useState<LoraSelectionSet>({ image: [], video: [] });
  const [clipSeconds, setClipSeconds] = useState<number | null>(null);
  const [confirmClip, setConfirmClip] = useState(false);
  const [choice, setChoice] = useState<ModelChoice | null>(null);
  /** The model that is sent images, "" when there is none, null until known. */
  const [visionModel, setVisionModel] = useState<string | null>(null);

  const loadModels = useCallback(async (all: boolean, rediscover = false) => {
    const suffix = all ? "" : "&installed=1";
    const get = async (output: "image" | "video", refresh = false) => {
      const response = await fetch(`/api/wangp/models?output=${output}${suffix}${refresh ? "&refresh=1" : ""}`, {
        cache: "no-store",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Could not load ${output} models from WanGP`);
      }
      return response.json() as Promise<ModelsResponse>;
    };

    // One catalogue backs both lists, so only the first request asks for a
    // re-read and the second is sent after it. In parallel they race: the
    // video request would discard the catalogue the image request had just
    // walked and walk it a second time.
    const img = await get("image", rediscover);
    const vid = await get("video");
    setImageModels(img.models);
    setVideoModels(vid.models);
    setCounts({ image: img.total, video: vid.total });
    setAvailabilityKnown(img.availabilityKnown || vid.availabilityKnown);
  }, []);

  const refreshModels = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      await loadModels(showAll, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to reach WanGP. Model lists are unavailable.");
    } finally {
      setRefreshing(false);
    }
  }, [loadModels, showAll]);

  // Every pin, likeness and continuity setting on this screen feeds the
  // resolution, so the preview has to be refetched after a save. Left to the
  // mount effect alone it went on describing the previous pin, and the notice
  // below then reported a perfectly good model as unused.
  const loadChoice = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/model-choice`);
      if (res.ok) setChoice((await res.json()) as ModelChoice);
    } catch {
      // Advisory only: the pickers still work without knowing the default.
    }
  }, [projectId]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`/api/projects/${projectId}`);
        if (res.ok) {
          const next = (await res.json()) as ProjectRecord;
          setRecord(next);
          setWardrobe(next.project.characterWardrobe ?? {});
          setLoras(next.project.loras ?? { image: [], video: [] });
        }
        await loadModels(showAll);
      } catch {
        setError("Failed to reach WanGP. Model lists are unavailable.");
      }
      await loadChoice();
    })();
  }, [projectId, showAll, loadModels, loadChoice]);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/settings/planning-model", { cache: "no-store" });
        if (res.ok) {
          const { settings } = (await res.json()) as { settings?: { effectiveVisionModel?: string } };
          setVisionModel(settings?.effectiveVisionModel ?? null);
        }
      } catch {
        // Left unknown, so nothing is claimed about it either way.
      }
    })();
  }, []);

  // Only the characters this project pinned are worth showing here.
  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/characters");
        if (res.ok) setCast(((await res.json()) as { characters: Character[] }).characters);
      } catch {
        // The library is optional; model pins still work without it.
      }
    })();
  }, []);

  const save = useCallback(
    async (patch: SettingsPatch) => {
      const card = CARD_OF[Object.keys(patch)[0] as keyof SettingsPatch];
      setBusy(true);
      setNotice(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/models`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) {
          const detail = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(detail?.error ?? "Failed to save settings");
        }
        const next = (await res.json()) as ProjectRecord;
        setRecord(next);
        // A model change drops LoRAs that no longer fit it. Any other card leaves picks not yet saved alone.
        if (card === "loras" || card === "models") setLoras(next.project.loras ?? { image: [], video: [] });
        setNotice({ card, ok: true, at: Date.now() });
        await loadChoice();
      } catch (e) {
        setNotice({ card, ok: false, at: Date.now(), reason: e instanceof Error ? e.message : "The change could not be saved." });
      } finally {
        setBusy(false);
      }
    },
    [projectId, loadChoice],
  );

  if (!record) {
    return <p className="text-sm text-slate-400">Loading settings…</p>;
  }

  const { project } = record;
  const physicsChoice = project.physicalChecks !== "on" ? "off" : project.physicalFixes ?? "auto";
  const keyframeMode = keyframeCheckMode(project, record.conceptContract);
  const lorasChanged = JSON.stringify(loras) !== JSON.stringify(project.loras ?? { image: [], video: [] });
  const wardrobeChanged = Object.keys({ ...wardrobe, ...project.characterWardrobe })
    .some((id) => (wardrobe[id] ?? "").trim() !== (project.characterWardrobe?.[id] ?? "").trim());
  const resolvedImageType = choice?.image?.modelType ?? project.imageModel ?? "";
  const standardQwen21 = isStandardQwen21Model({
    modelType: resolvedImageType,
    baseModelType: imageModels.find((model) => model.modelType === resolvedImageType)?.metadata.baseModelType,
  });
  const usesCharacters = Boolean(project.useCharacterLibrary && project.characterIds?.length);

  // Guidance is keyed on the pinned video model. An unpinned project gets none,
  // deliberately: advice written for one model and applied to another is worse
  // than silence.
  const videoFamily = familyOf(
    project.videoModel,
    videoModels.find((m) => m.modelType === project.videoModel)?.metadata.family,
  );
  const videoCeiling = videoResolutionCeiling(videoFamily);
  const clipAdvice = clipLengthGuidance(videoFamily);

  // The tier is offered only where a checkpoint exists to serve it, and only
  // where WanGP says the weights are actually present. V2 omits availability,
  // so unknown models remain eligible rather than hiding the whole tier.
  const h3Of = (family: ModelFamily) =>
    videoModels.find(
      (m) =>
        familyOf(m.modelType, m.metadata.family) === family &&
        (m.metadata.availability ?? "available") === "available",
    );
  const h3Fl2va = h3Of("minimax");
  const h3Ref2va = h3Of("minimax_ref2va");
  // Scene casts vary; the project's opted-in cast is the only count available
  // here, held at the per-scene cap so the estimate cannot promise less than
  // the renderer will refuse.
  const castSize = Math.min(usesCharacters ? project.characterIds?.length ?? 1 : 1, 3);

  const wangpReachable = choice ? choice.status.ok : undefined;
  // Clips never render at Native; a stray one renders at High, as on the server.
  const videoPreset =
    project.videoResolutionPreset ??
    (project.resolutionPreset === "native" ? "high" : project.resolutionPreset);
  const pendingClip = clipSeconds ?? project.segmentSeconds;

  // Two independent reasons a job carries reference images. Naming the wrong
  // one sends the reader to a setting that will not fix anything: turning the
  // character library off leaves every carried frame exactly as it was.
  const characterRefs = choice?.refsNeededFor?.characters ?? false;
  const carriedFrames = choice?.refsNeededFor?.carriedFrames ?? false;
  const refsExplanation = carriedFrames
    ? ", because every scene after the first renders its end frame against the frame it carried" +
      " over, and the pinned model accepts no reference images. Pin a model marked ✓ refs — the" +
      " Identity Edit variant of the same family keeps its LoRAs — or set scene continuity to" +
      " Cut." +
      (characterRefs ? " Character reference photographs need one too." : "")
    : ", because this project sends character reference photographs and the pinned model does not" +
      " accept them. Pin a model marked ✓ refs, or switch the likeness setting below to" +
      " description and face swap to keep this pin.";

  const picker = (
    label: string,
    value: string | undefined,
    options: WangpModel[],
    total: number,
    onChange: (next: string) => void,
    /** Annotate reference-image support (image models only). */
    showReferenceSupport = false,
    /** What this picker resolves to when left on Automatic. */
    resolved?: { modelType: string; name: string } | null,
    /** Whether the pin is absent from WanGP's catalogue, as opposed to overridden. */
    pinMissing = false,
  ) => (
    <label className="block space-y-1">
      <span className="text-sm text-slate-300">{label}</span>
      <select
        className="w-full rounded-md border border-white/10 bg-panel/60 px-3 py-2 text-sm"
        value={value ?? ""}
        disabled={busy}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Automatic (best ranked)</option>
        {options.map((m) => (
          <option key={m.modelType} value={m.modelType}>
            {m.name} — {m.modelType}
            {showReferenceSupport && m.metadata.mediaInputs?.image?.reference ? " ✓ refs" : ""}
            {m.metadata.availability && m.metadata.availability !== "available"
              ? ` (${m.metadata.availability})`
              : ""}
          </option>
        ))}
      </select>
      {resolved && resolved.modelType !== value ? (
        value ? (
          // A pin that cannot take reference images is overridden at render
          // time, so a picker showing it unqualified reports a model no job
          // will run on.
          <span className="block rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200">
            {showReferenceSupport && carriedFrames && !characterRefs && !pinMissing
              ? "This pin only renders the first scene. "
              : "This pin is not being used. "}
            Renders run on <strong>{resolved.name}</strong> — <code>{resolved.modelType}</code>
            {pinMissing
              ? ", because the pinned model is not in WanGP's catalogue."
              : showReferenceSupport
                ? refsExplanation
                : ", because it cannot serve this project's current settings."}
          </span>
        ) : (
          <span className="block text-[11px] text-slate-400">
            Currently renders on <strong className="text-slate-200">{resolved.name}</strong> —{" "}
            <code>{resolved.modelType}</code>
          </span>
        )
      ) : null}
      <span className="text-[11px] text-slate-500">
        {total === 0
          ? wangpReachable === false
            ? "WanGP is not answering, so no models can be listed."
            : "WanGP reported no models of this kind."
          : `${options.length} of ${total} shown`}
        {value && !options.some((m) => m.modelType === value)
          ? ` · current pin "${value}" is not in this list`
          : ""}
      </span>
    </label>
  );

  return (
    <div className="space-y-6">
      <header className="flex items-baseline justify-between">
        <div>
          <h1 className="text-xl font-semibold">Settings — {project.title}</h1>
          <p className="text-sm text-slate-400">
            {project.segmentCount} scenes · {project.segmentSeconds}s per clip ·{" "}
            {project.generatedDurationSeconds}s generated
          </p>
        </div>
        <Link href={`/storyboard/${projectId}`} className="text-sm text-accent underline underline-offset-2">
          Back to storyboard
        </Link>
      </header>

      <p className="text-xs text-slate-500">
        Looking for the character library?{" "}
        <Link href="/settings" className="text-accent underline underline-offset-2">
          Global settings
        </Link>{" "}
        holds the configuration shared by every project.
      </p>

      {error ? (
        <p className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
          {error}
        </p>
      ) : null}

      <CollapsibleSection
        title={CARD_TITLE.story}
        testId="story-section"
        description="Who it is for, its tone and its visual style."
        status={<CardStatus card="story" notice={notice} />}
      >
        <StorySettings project={project} busy={busy} onSave={(patch) => void save(patch)} />
      </CollapsibleSection>

      <ConceptImages
        projectId={projectId}
        initial={project.conceptImages ?? []}
        initialVisuals={record.conceptVisuals}
        initialFidelity={record.conceptFidelity}
        status={<CardStatus card="concept" notice={notice} />}
        onSaved={conceptSaved}
      />

      <CollapsibleSection
        title={CARD_TITLE.climax}
        testId="climax-section"
        description="The one event the story builds to, and how many scenes follow it."
        status={<CardStatus card="climax" notice={notice} />}
      >
        <ClimaxSettings
          key={`${project.climax ?? ""}|${project.aftermathScenes ?? ""}`}
          climax={project.climax ?? ""}
          aftermath={project.aftermathScenes}
          segmentCount={project.segmentCount}
          hasArc={Boolean(record.storyPlan)}
          busy={busy}
          onSave={(climax, aftermathScenes) =>
            save({ climax: climax.trim() || null, aftermathScenes: aftermathScenes ?? null })
          }
        />
      </CollapsibleSection>

      <CollapsibleSection
        title={CARD_TITLE.models}
        testId="models-section"
        description="Which models make the images and clips, and what each is shown."
        status={<CardStatus card="models" notice={notice} />}
      >
        <div className="flex items-baseline justify-end">
          <div className="flex items-center gap-3">
            {availabilityKnown ? (
              <label className="flex items-center gap-2 text-[11px] text-slate-400">
                <input
                  type="checkbox"
                  checked={showAll}
                  onChange={(e) => setShowAll(e.target.checked)}
                />
                Show models that are not installed
              </label>
            ) : null}
            <button
              type="button"
              onClick={() => void refreshModels()}
              disabled={refreshing}
              className="shrink-0 rounded-md border border-white/10 px-2 py-1.5 text-[11px] text-slate-400 hover:text-slate-200 disabled:opacity-50"
            >
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
          </div>
        </div>
        <p className="text-xs text-slate-500">
          {availabilityKnown
            ? "Uninstalled models still work, but WanGP downloads the weights before rendering — often tens of gigabytes, with no progress shown here."
            : "This WanGP MCP contract does not report which model weights are installed, so the full catalog is shown and a selected model may download before rendering."} {""}
          The list is cached briefly; Refresh reads it again now.
        </p>

        {wangpReachable === false ? (
          <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            WanGP is not answering at <code>{choice?.status.url}</code>, so no models can be listed
            and nothing will render. Your existing pins are kept — start WanGP and reload this page.
          </p>
        ) : null}

        {choice?.status.filesystemReads === false ? (
          <p
            data-testid="wangp-filesystem-reads"
            className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
          >
            WanGP was started without filesystem reads, so it will refuse every keyframe and clip:
            each one is sent a reference image by path. Restart Wan2GP with{" "}
            <code>--mcp-allow-read-file-system</code> to render. Model pins below still work.
          </p>
        ) : null}

        {picker(
          "Image model (start and end frames)",
          project.imageModel,
          imageModels,
          counts.image,
          (next) => save({ imageModel: next }),
          true,
          choice?.image,
          choice?.pinMissing?.image ?? false,
        )}
        {standardQwen21 ? (
          <p className="text-xs text-slate-400" data-testid="qwen21-generation-preset">
            Standard Qwen Image 2.1 uses INT8 KV Cache, Guidance (CFG) 4, and FlowMatch Euler
            for keyframes and previews, unless you set a CFG value below. These are sent
            explicitly rather than inherited from Wan2GP&apos;s UI defaults. LoRAs are read from
            the qwen21 folder. The Turbo checkpoint keeps its own guidance and sampler defaults.
          </p>
        ) : null}
        {picker(
          "Video model (clips)",
          project.videoModel,
          videoModels,
          counts.video,
          (next) => save({ videoModel: next }),
          false,
          choice?.video,
          choice?.pinMissing?.video ?? false,
        )}

        {isMinimaxFamily(videoFamily) && (h3Fl2va || h3Ref2va) ? (
          <div className="space-y-2 rounded-md border border-white/10 bg-canvas/40 p-3">
            <h4 className="text-sm font-semibold">How MiniMax H3 is given the shot</h4>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="video-tier"
                className="mt-0.5 accent-accent"
                disabled={busy || !h3Fl2va}
                checked={videoFamily !== "minimax_ref2va"}
                onChange={() => save({ videoTier: "fl2va", videoModel: h3Fl2va?.modelType })}
              />
              <span>
                <strong>First and last frame</strong> — about {FL2VA_ESTIMATE_MINUTES} min per clip.
                The two keyframes are pinned to the opening and closing moments and the model
                generates the path between them.
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="video-tier"
                className="mt-0.5 accent-accent"
                disabled={busy || !h3Ref2va}
                checked={videoFamily === "minimax_ref2va"}
                onChange={() => save({ videoTier: "ref2va", videoModel: h3Ref2va?.modelType })}
              />
              <span>
                <strong>Reference mode</strong> — about {ref2vaEstimateMinutes(castSize)} min per
                clip with {castSize === 1 ? "1 character" : `${castSize} characters`}{" "}
                in the scene. Holds each pinned character&apos;s face for the whole clip, not just
                at its two ends. Costs roughly 5 more minutes per character.
                {h3Ref2va ? "" : " No reference-mode checkpoint is installed."}
              </span>
            </label>
            <p className="text-[11px] text-slate-500">
              Times measured on {ESTIMATE_HARDWARE} at 832×480, without step skipping. Yours will
              differ — the ratio between the two options is the part that travels. Selecting{" "}
              <em>Spectrum</em> step skipping for this model in the WanGP UI took reference mode to
              about {ref2vaAcceleratedMinutes(castSize)} min with no visible cost, and StoryForgeAI
              inherits whatever is set there.
            </p>
          </div>
        ) : null}

        {usesCharacters ? (
          <div className="space-y-2 rounded-md border border-white/10 bg-canvas/40 p-3">
            <h4 className="text-sm font-semibold">
              How a character&apos;s likeness reaches the keyframes
            </h4>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="character-references"
                className="mt-0.5 accent-accent"
                disabled={busy}
                checked={project.useCharacterReferenceImages !== false}
                onChange={() => save({ useCharacterReferenceImages: true })}
              />
              <span>
                <strong>Reference photograph</strong> — strongest likeness.
                <span className="block text-slate-500">
                  Saved photos of the frame&apos;s selected character are sent in order, up to the
                  resolved image model&apos;s capacity. A carried frame reserves capacity separately
                  and uses the Control Image input when supported.
                  {" "}
                  The photo conditions the whole frame rather than one figure in it, so on a shot
                  with several people the model can apply the likeness to more than one of them. The
                  image model must accept reference images (marked{" "}
                  <span className="font-semibold">✓ refs</span>); if the pinned one cannot,
                  StoryForgeAI substitutes one that can rather than dropping the characters silently.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="character-references"
                className="mt-0.5 accent-accent"
                disabled={busy}
                checked={project.useCharacterReferenceImages === false}
                onChange={() => save({ useCharacterReferenceImages: false })}
              />
              <span>
                <strong>Description and face swap only</strong> — no photograph is sent.
                <span className="block text-slate-500">
                  Nothing bleeds onto other people in the shot, and any image model can be used. The
                  likeness comes from the written description and is corrected afterwards by the face
                  swap, so it needs a character with face swap enabled to hold up.
                </span>
              </span>
            </label>
            <p className="text-[11px] text-slate-500">
              This governs the two keyframes. Reference mode sends its own character photographs to
              the video model, set separately below.
            </p>
          </div>
        ) : null}

        {/*
          The reason to run reference mode at all. It was folded into the keyframe
          setting, so choosing description-and-swap there quietly left the clip
          taking identity from the start frame — the exact dependency this family
          exists to escape.
        */}
        {usesCharacters && videoFamily === "minimax_ref2va" ? (
          <div className="space-y-2 rounded-md border border-white/10 bg-canvas/40 p-3">
            <h4 className="text-sm font-semibold">
              Whether the video model is shown each character
            </h4>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="video-character-references"
                className="mt-0.5 accent-accent"
                disabled={busy}
                checked={project.videoCharacterReferences !== false}
                onChange={() => save({ videoCharacterReferences: true })}
              />
              <span>
                <strong>Send each character&apos;s photograph</strong> — holds the face for the whole
                clip.
                <span className="block text-slate-500">
                  Each photo is handed over as a named subject and tied to that character in the
                  prompt, so it fixes one person rather than drifting across the shot the way a
                  keyframe reference can. This is what reference mode is for. Costs roughly 5 more
                  minutes per character, and at most 3 characters in a scene.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="video-character-references"
                className="mt-0.5 accent-accent"
                disabled={busy}
                checked={project.videoCharacterReferences === false}
                onChange={() => save({ videoCharacterReferences: false })}
              />
              <span>
                <strong>Keyframes only</strong> — faster, and identity comes from the two frames.
                <span className="block text-slate-500">
                  The clip is told to keep the faces the start frame established. Identity can drift
                  across a twenty-second shot, which is the cost of the time saved — and it makes
                  reference mode behave much like first-and-last-frame.
                </span>
              </span>
            </label>
            {project.videoCharacterReferences !== false ? (
              <label className="mt-1 flex flex-wrap items-center gap-2 border-t border-white/10 pt-2 text-xs text-slate-300">
                <span>Photographs sent per character</span>
                <select
                  className="rounded border border-white/10 bg-canvas px-2 py-1 text-xs"
                  disabled={busy}
                  value={project.videoReferencesPerCharacter ?? 1}
                  onChange={(event) =>
                    save({ videoReferencesPerCharacter: Number(event.target.value) })
                  }
                >
                  {[1, 2, 3, 4].map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
                <span className="w-full text-slate-500">
                  More angles of the same face give the model more to hold on to, and this is the
                  one model family where that is worth doing — it conditions identity across the
                  whole clip rather than placing a picture in a frame. Each extra photograph adds
                  roughly 5 minutes per clip, and a character with fewer stored photographs simply
                  sends what it has.
                </span>
              </label>
            ) : null}
          </div>
        ) : null}

        {(project.sceneContinuity ?? "reuse_end_frame") === "reuse_end_frame" ? (
          <div className="space-y-2 rounded-md border border-white/10 bg-canvas/40 p-3">
            <h4 className="text-sm font-semibold">How a scene picks up where the last one ended</h4>
            <p className="text-xs text-slate-500">
              Either way the previous scene&apos;s end frame becomes this scene&apos;s start frame,
              so the join itself is never in question. This is only about whether the model is also
              shown that picture while it renders the closing frame.
            </p>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="end-frame-references"
                className="mt-0.5 accent-accent"
                disabled={busy}
                checked={project.endFrameReferences !== false}
                onChange={() => save({ endFrameReferences: true })}
              />
              <span>
                <strong>Show it the carried frame</strong> — strongest continuity.
                <span className="block text-slate-500">
                  Wardrobe, hair, set and lighting hold across the join because the model can see
                  them. Qwen uses it as the Control Image, separate from character references;
                  reference-only models use it as their main reference. This confines the project to models
                  marked <span className="font-semibold">✓ refs</span> — a pin that accepts none
                  renders the first scene and is substituted for every scene after it, its LoRAs
                  going with it.
                  {" "}New or rewritten image prompts describe editing a source image into the
                  closing frame: the carried frame, or — for scene 1 and any scene after a cut —
                  that scene&apos;s own start frame, such as a photograph you import. An own start
                  frame is only sent when the pinned model accepts a source image, so it never
                  causes a substitution.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-300">
              <input
                type="radio"
                name="end-frame-references"
                className="mt-0.5 accent-accent"
                disabled={busy}
                checked={project.endFrameReferences === false}
                onChange={() => save({ endFrameReferences: false })}
              />
              <span>
                <strong>Prompt and face swap only</strong> — keeps your pinned model.
                <span className="block text-slate-500">
                  No picture is sent, so any image model can render every scene and its LoRAs stay
                  loaded throughout. Continuity then rests on the prompts describing wardrobe and
                  set consistently, and on the face swap for identity. Choose this when the look of
                  a particular model matters more than the set matching frame to frame.
                </span>
              </span>
            </label>
          </div>
        ) : null}

      </CollapsibleSection>

      <CollapsibleSection
        title={CARD_TITLE.output}
        testId="output-section"
        description="How big the images and clips are, how long each clip runs, and how much work goes into each."
        status={<CardStatus card="output" notice={notice} />}
      >
        <div className="space-y-3">
          <h3 className="text-sm font-semibold">Resolution</h3>
          <p className="text-xs text-slate-500">
            Sets the frame size. The shape comes from the
            project&apos;s {project.aspectRatio} aspect ratio, so only the quality changes here.
            Keyframes and clips are set separately because a heavy video model can make a large
            clip impractical without there being any reason to render the keyframes small — and the
            keyframes are what fix identity, wardrobe and set. Existing media is left alone —
            re-render a scene to pick up a new size.
          </p>

          {(
            [
              ["Keyframes", project.resolutionPreset, undefined, undefined, KEYFRAME_RESOLUTION_PRESETS] as const,
              ["Clips", videoPreset, videoCeiling, videoFamily, RESOLUTION_PRESETS] as const,
            ]
          ).map(([label, current, ceiling, family, presets]) => (
            <div key={label} className="space-y-1">
              <span className="text-xs text-slate-400">{label}</span>
              <div className="flex flex-wrap gap-2">
                {presets.map((preset) => {
                  const active = current === preset;
                  const held = preset !== "native" && clampPreset(preset, ceiling) !== preset;
                  return (
                    <button
                      key={preset}
                      type="button"
                      disabled={busy}
                      title={held ? `${RESOLUTION_DOCS[preset]} — held down for this model` : RESOLUTION_DOCS[preset]}
                      onClick={() => {
                        if (active) return;
                        void save(
                          label === "Keyframes"
                            ? { resolutionPreset: preset }
                            : { videoResolutionPreset: preset as ResolutionPreset },
                        );
                      }}
                      className={`rounded-md border px-3 py-1.5 text-xs capitalize disabled:opacity-50 ${
                        active
                          ? "border-accent bg-accent/15 text-accent"
                          : "border-white/10 text-slate-400 hover:border-white/25"
                      } ${held ? "line-through decoration-slate-500" : ""}`}
                    >
                      {preset}
                      <span className="ml-2 font-mono text-[10px] text-slate-500">
                        {preset === "native" && choice?.image?.native
                          ? choice.image.native.size
                          : (label === "Keyframes" && preset !== "native" && choice?.image?.sizes?.[preset]) ||
                            resolveResolution({
                              aspectRatio: project.aspectRatio,
                              preset,
                              fallback: "model default",
                              family,
                            })}
                      </span>
                    </button>
                  );
                })}
              </div>
              {label === "Keyframes" && choice?.image && choice.image.native !== undefined ? (
                <p className="text-xs text-slate-400" data-testid="keyframe-native-hint">
                  {oneSizeHint(choice.image.sizes, choice.image.name, project.aspectRatio)}
                  {nativeHint(choice.image.native, choice.image.name)}
                </p>
              ) : null}
            </div>
          ))}

          {videoCeiling ? (
            <p className="text-xs text-slate-400" data-testid="video-resolution-ceiling">
              This video model is held at <strong>{videoCeiling}</strong> for clips however this is
              set: it is slow enough at larger sizes that its own developers recommend rendering
              small and upscaling afterwards, which is what happens here.
            </p>
          ) : null}

          {isMinimaxFamily(videoFamily) ? (
            <p className="text-xs text-slate-400" data-testid="video-resolution-h3">
              MiniMax H3 renders clips natively at every size offered here, on a 32-pixel grid —
              hence 1280×704 rather than 1280×720. The H3 render times on this screen were measured
              at draft; standard is a little over twice the pixels and high four to five times, and
              the time grows at least as fast.
            </p>
          ) : null}
        </div>

        <div className="space-y-2 border-t border-white/10 pt-4">
          <h3 className="text-sm font-semibold">Clip length</h3>
          <p className="text-xs text-slate-500">
            How long each scene&apos;s clip runs. The scene count does not change, so making clips
            shorter makes the whole piece shorter. Only affects clips rendered from here on.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="number"
              aria-label="Clip length in seconds"
              min={MIN_SEGMENT_SECONDS}
              max={MAX_SEGMENT_SECONDS}
              value={pendingClip}
              disabled={busy}
              onChange={(e) => setClipSeconds(Number(e.target.value))}
              className="w-20 rounded-md border border-white/10 bg-black/30 px-2 py-1 text-xs"
            />
            <span className="text-xs text-slate-500">
              seconds · {MIN_SEGMENT_SECONDS}–{MAX_SEGMENT_SECONDS}
            </span>
            <button
              type="button"
              disabled={busy || pendingClip === project.segmentSeconds}
              onClick={() => setConfirmClip(true)}
              className="rounded-md border border-white/15 px-3 py-1 text-xs font-semibold text-slate-200 hover:border-accent disabled:opacity-50"
            >
              Change clip length
            </button>
          </div>
          {clipAdvice ? (
            <p className="text-xs text-slate-400" data-testid="clip-length-advice">
              {clipAdvice.singleWindowSeconds >= MAX_SEGMENT_SECONDS ? (
                <>
                  This model renders up to {clipAdvice.singleWindowSeconds}s in one pass, so every
                  clip length available here is a single pass with no stitched seam inside it.
                </>
              ) : (
                <>
                  This model renders up to {clipAdvice.singleWindowSeconds}s in one pass. Longer
                  clips are stitched together from overlapping passes inside WanGP, where
                  StoryForgeAI can neither tune the join nor see that it happened —{" "}
                  <strong>{clipAdvice.recommendedSeconds}s</strong> is recommended so every seam is
                  one you control between scenes.
                </>
              )}
            </p>
          ) : null}
        </div>

        <ConfirmDialog
          open={confirmClip}
          title="Change clip length?"
          confirmLabel={`Use ${pendingClip}s clips`}
          busy={busy}
          busyLabel="Saving…"
          onCancel={() => setConfirmClip(false)}
          onConfirm={() => {
            setConfirmClip(false);
            void save({ segmentSeconds: pendingClip });
          }}
        >
          <p>
            Every one of this project&apos;s {project.segmentCount} scenes will be retimed from{" "}
            {project.segmentSeconds}s to {pendingClip}s, taking the finished piece from{" "}
            {project.segmentCount * project.segmentSeconds}s to{" "}
            {project.segmentCount * pendingClip}s.
          </p>
          <p className="mt-2">
            The storyboard is not re-planned and no scene is added or removed. Clips already
            rendered keep their current length until you render them again.
          </p>
        </ConfirmDialog>

        <div className="space-y-2 border-t border-white/10 pt-4">
          <h3 className="text-sm font-semibold">Denoising steps</h3>
          <p className="text-xs text-slate-500">
            Leave blank to use the model&apos;s own count. For keyframes that is the recipe WanGP
            publishes for the model that renders them, at every quality: a distilled model keeps
            its few steps, which is both faster and better than forcing more. A number you type is
            remembered for that model only, so switching models never carries it across, and
            switching back brings it back. A step count in an accelerator LoRA&apos;s name
            (<code>Lightning-8steps</code> → 8) still wins. Clips, and keyframes on a WanGP older
            than 21.33, decide automatically from the model and its LoRAs and hold a floor that
            scales with quality. An image speed-up profile, below, sets the keyframe steps and CFG
            while it is chosen.
          </p>
          <div className="flex flex-wrap gap-4">
            <ImageStepsField
              project={project}
              image={choice?.image ?? null}
              busy={busy}
              onSave={(patch) => void save(patch)}
            />
            <label className="text-xs text-slate-400">
              <span className="block">Video steps</span>
              <input
                type="number"
                min={1}
                max={200}
                defaultValue={project.videoSteps ?? ""}
                placeholder="auto"
                disabled={busy}
                onBlur={(e) => {
                  const raw = e.target.value.trim();
                  const next = raw === "" ? null : Number(raw);
                  if (next !== null && (!Number.isInteger(next) || next < 1 || next > 200)) return;
                  if ((project.videoSteps ?? null) !== next) void save({ videoSteps: next });
                }}
                className="mt-1 w-28 rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm outline-none focus:border-accent"
              />
            </label>
          </div>
          <ImageGuidanceField
            image={choice?.image ?? null}
            busy={busy}
            onSave={(patch) => void save(patch)}
          />
        </div>

        <ImageSpeedups
          modelType={resolvedImageType || undefined}
          modelName={choice?.image?.name}
          profileId={resolvedImageType ? project.imageAcceleratorProfiles?.[resolvedImageType] : undefined}
          atNative={project.resolutionPreset === "native" && choice?.image?.native !== null}
          standardQwen21={standardQwen21}
          busy={busy}
          onSave={(patch) => void save(patch)}
        />

        <VideoSpeedups
          modelType={choice?.video?.modelType ?? project.videoModel}
          modelName={choice?.video?.name}
          profileId={project.videoAcceleratorProfile}
          compression={project.referenceCompression}
          busy={busy}
          onSave={(patch) => void save(patch)}
        />
      </CollapsibleSection>

      <CollapsibleSection
        title={CARD_TITLE.dialogue}
        testId="dialogue-section"
        description="How much the scenes speak, and copying lines back from the video prompts."
        status={<CardStatus card="dialogue" notice={notice} />}
      >
        <div className="space-y-2" data-testid="dialogue-depth-settings">
          <h3 className="text-sm font-semibold">Dialogue depth</h3>
          {project.dialogueRequired ? (
            <>
              <label className="text-xs text-slate-400">
                How much the scenes speak
                <select
                  value={project.dialogueDepth ?? "auto"}
                  disabled={busy}
                  onChange={(e) => void save({ dialogueDepth: e.target.value as DialogueDepth })}
                  className="mt-1 block rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm text-slate-200"
                >
                  <option value="auto">Auto — each scene decides</option>
                  <option value="full">Full — conversation</option>
                  <option value="brief">Brief — a line or two</option>
                </select>
              </label>
              <p className="text-xs text-slate-500">
                <strong>Auto</strong> lets the Storyboard Artist choose Full, Brief or Silent for
                each scene from its beat. <strong>Full</strong> and <strong>Brief</strong> hold every
                scene with someone on screen to that depth; scenes with nobody in them stay silent.
                Full also writes each speaking scene toward its target length during the build.
                Applies the next time the storyboard is generated — existing scenes keep their
                lines; use the Dialogue Writer on the storyboard to change them.
              </p>
            </>
          ) : (
            <p className="text-xs text-slate-500">
              Dialogue is off for this project, so every scene is silent.
            </p>
          )}
        </div>
        {record.storyboard?.scenes.length ? (
          <div className="space-y-3 border-t border-white/10 pt-4" data-testid="dialogue-sync-settings">
            <h3 className="text-sm font-semibold">Copy dialogue back to the scene cards</h3>
            <p className="text-sm text-slate-400">
              Generation speaks each scene card&apos;s dialogue: it decides which quoted words in the
              video prompt are dialogue, who says each line and whose voice sample is used. If you
              changed what characters say in the video prompts, copy that wording back to the scene
              cards here. Every scene is previewed first and nothing is saved until you apply it; the
              prompts themselves are not changed.
            </p>
            <DialogueSyncPanel projectId={projectId} scope="project" disabled={busy} onApplied={(next) => {
              setRecord(next);
              savedIn("dialogue");
            }} />
          </div>
        ) : null}
      </CollapsibleSection>

      <CollapsibleSection
        title={CARD_TITLE.checks}
        testId="checks-section"
        description="Physics, keyframe and quality checks."
        status={<CardStatus card="checks" notice={notice} />}
      >
        <div className="space-y-4" data-testid="scene-check-settings">
          <p className="text-xs text-slate-500">
            How StoryForge checks its own work, in the order it happens. Only the first makes prompts
            slower to write. Not sure? Pick the options marked <em>recommended</em>.
          </p>
          <ChecksTable />
          {visionModel ? (
            <p className="text-xs text-slate-500" data-testid="vision-in-use">
              Images are looked at by <code>{visionModel}</code>, set under AI planning models in{" "}
              <Link href="/settings" className="text-accent underline underline-offset-2">Global settings</Link>.
            </p>
          ) : null}
          {visionModel === "" ? (
            <p className="text-xs text-amber-200" data-testid="no-vision-model">
              No model here can look at images. Check keyframes will find nothing, and the QC agent can only
              compare the prompts with the scene card. Choose a vision model under AI planning models in{" "}
              <Link href="/settings" className="underline underline-offset-2">Global settings</Link>.
            </p>
          ) : null}

          <CheckSetting
            label="Physics checks"
            when="While scene cards and prompts are written"
            hint={PHYSICS_HINT[physicsChoice]}
            time={physicsChoice === "off" ? undefined
              : physicsChoice === "flag" ? "Adds about 3 minutes for every six scenes."
              : "Adds about 3 minutes for every six scenes, plus about two minutes for each problem it finds."}
          >
            <select
              value={physicsChoice}
              disabled={busy}
              aria-label="Physics checks"
              data-testid="physical-checks"
              onChange={(e) => void save(e.target.value === "off"
                ? { physicalChecks: "off" }
                : { physicalChecks: "on", physicalFixes: e.target.value as "auto" | "all" | "flag" })}
              className={CHECK_SELECT}
            >
              <option value="auto">Fix poses, ask me about the rest (recommended)</option>
              <option value="all">Fix everything it can, even where small details of the story change</option>
              <option value="flag">Only tell me</option>
              <option value="off">Off</option>
            </select>
          </CheckSetting>
          {isRealisticStyle(project.style) ? null : (
            <p className="text-xs text-amber-200">
              This project&apos;s style does not follow everyday physics, so physics is not checked here.
            </p>
          )}
          {physicalChecksOn(project) ? (
            <p className="text-xs text-slate-500">
              Already have a storyboard? Press <strong>Physics check</strong> on its page. Turning this on
              does not check it for you.
            </p>
          ) : null}
          {physicalChecksOn(project) && project.endFrameReferences === false &&
          (project.sceneContinuity ?? "reuse_end_frame") === "reuse_end_frame" ? (
            <p className="text-xs text-amber-200" data-testid="set-redrawn-note">
              Each keyframe in this project redraws the set from text, so walls and fixtures may change
              from one to the next. <strong>Show it the carried frame</strong>, under Generation models, keeps them.
            </p>
          ) : null}

          <CheckSetting
            label="Check keyframes after they render"
            when="After the images are made, before the clips"
            hint={KEYFRAME_HINT[keyframeMode]}
            time={keyframeMode === "off" ? undefined
              : keyframeMode === "flag" ? "Adds about 20 seconds a scene." : "Adds about 20 seconds a scene, plus a new render and a second look for each frame that fails."}
          >
            <select
              value={project.keyframeCheck ?? "default"}
              disabled={busy}
              aria-label="Check keyframes after they render"
              data-testid="keyframe-check-mode"
              onChange={(e) => void save({
                keyframeCheck: e.target.value === "default" ? undefined : e.target.value as KeyframeCheckMode,
              })}
              className={CHECK_SELECT}
            >
              {project.keyframeCheck ? null : (
                <option value="default">
                  Default — {keyframeMode === "flag"
                    ? "check and flag (approved requirements)"
                    : "off (no approved requirements)"}
                </option>
              )}
              <option value="flag">Check and flag (recommended)</option>
              <option value="rerender">Check and re-render once</option>
              <option value="off">Off</option>
            </select>
          </CheckSetting>

          <CheckSetting
            label="QC agent"
            when="After a scene has finished rendering"
            hint={project.qcEnabled
              ? "Grades each finished scene against its card. One that fails is marked Needs review, with notes on the scene. Nothing is rendered again for you."
              : "Finished scenes are not graded. Worth turning on for a final version, when you want a second opinion on every scene."}
            time={project.qcEnabled ? "Adds one more AI call for each scene." : undefined}
          >
            <select
              value={project.qcEnabled ? "on" : "off"}
              disabled={busy}
              aria-label="QC agent"
              onChange={(e) => void save({ qcEnabled: e.target.value === "on" })}
              className={CHECK_SELECT}
            >
              <option value="off">Off (recommended)</option>
              <option value="on">Grade every finished scene</option>
            </select>
          </CheckSetting>

          <CheckSetting
            label="Check scenes before re-rendering them"
            when="When you choose scenes to render again"
            hint={(project.checkFirst ?? "off") === "off"
              ? "They render straight away."
              : "Each is checked first. A scene with an error waits until you fix it or choose to render it anyway. Full runs are never held."}
          >
            <select
              value={project.checkFirst ?? "off"}
              disabled={busy}
              aria-label="Check scenes before re-rendering them"
              onChange={(e) => void save({ checkFirst: e.target.value as "off" | "quick" | "deep" })}
              className={CHECK_SELECT}
            >
              <option value="off">Off (recommended)</option>
              <option value="quick">Quick check first</option>
              <option value="deep">Deep check first</option>
            </select>
          </CheckSetting>

          <CheckSetting
            label="Scene check starts on"
            when="When you run one yourself"
            hint={(project.sceneCheckDepth ?? "quick") === "quick"
              ? "Reads the prompts against the scene card. You can still pick Deep each time."
              : "Also reads the scenes either side and looks at the finished keyframes. Slower. You can still pick Quick each time."}
          >
            <select
              value={project.sceneCheckDepth ?? "quick"}
              disabled={busy}
              aria-label="Scene check starts on"
              onChange={(e) => void save({ sceneCheckDepth: e.target.value as "quick" | "deep" })}
              className={CHECK_SELECT}
            >
              <option value="quick">Quick (recommended)</option>
              <option value="deep">Deep</option>
            </select>
          </CheckSetting>

          <details className="text-xs text-slate-500">
            <summary className="cursor-pointer hover:text-slate-300">More detail</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li>
                <strong>Physics fixes</strong> are listed under Physics on each scene, with what they
                replaced and an Undo. Text you edited yourself is checked, and only changed if you press{" "}
                <strong>Fix … for me</strong> on the storyboard page.
              </li>
              <li>
                Physics checks also keep track of who is held and who has each object. Correct a wrong
                reading on the scene&apos;s <strong>Physical state</strong> row.
              </li>
              <li>
                The <strong>QC agent</strong> judges a scene against its card and prompts as they are now,
                including anything Physics checks corrected. It is not told what Physics checks found.
              </li>
              <li>
                A full run checks every keyframe before any clip is made. Where a run has already made its
                clips, <strong>Check and re-render once</strong> only flags. A re-rendered end frame is
                carried into the next scene.
              </li>
              <li>
                Problems appear on each scene&apos;s <strong>Scene check</strong> panel. You can run any
                check from there at any time, whatever is chosen here.
              </li>
            </ul>
          </details>
        </div>
      </CollapsibleSection>

      <CollapsibleSection
        title={CARD_TITLE.loras}
        testId="loras-section"
        description="Extra styles or likenesses applied to every scene."
        status={<CardStatus card="loras" notice={notice} unsaved={lorasChanged} />}
      >
        <div>
          <p className="text-xs text-slate-500">
            Applied to every scene unless a scene overrides them. The lists are filtered to the
            LoRAs installed for the model pinned above, so changing a model can drop selections
            that do not exist for the new one.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Some LoRAs do nothing unless a trigger word appears in the prompt. Where one is known
            it is shown beneath the LoRA — add it to your concept or scene prompts.
          </p>
        </div>

        <div className="space-y-1">
          <span className="text-sm text-slate-300">Image LoRAs (start and end frames)</span>
          <LoraSelector
            projectId={projectId}
            kind="image"
            modelType={project.imageModel}
            value={loras.image}
            disabled={busy}
            onChange={(next) => setLoras((current) => ({ ...current, image: next }))}
          />
        </div>

        <div className="space-y-1">
          <span className="text-sm text-slate-300">Video LoRAs (clips)</span>
          <LoraSelector
            projectId={projectId}
            kind="video"
            modelType={project.videoModel}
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
          Save LoRAs
        </button>
        {lorasChanged ? <span className="ml-3 text-xs text-amber-200">Not saved yet</span> : null}
      </CollapsibleSection>

      {usesCharacters ? (
        <CollapsibleSection
          title={CARD_TITLE.wardrobe}
          testId="wardrobe-section"
          description="What each character wears at the start of this story."
          status={<CardStatus card="wardrobe" notice={notice} unsaved={wardrobeChanged} />}
        >
          <div>
            <p className="text-xs text-slate-500">
              Costume belongs to the story, so it is set here rather than on the character. Name
              specific garments, colours and materials — a scene&apos;s start and end frames are
              separate renders, so an unstated outfit gets reinvented and the character changes
              clothes mid-shot. Applies to scenes generated from now on.
            </p>
            <p className="mt-1 text-xs text-slate-500">
              This is what they wear at the top of the piece. To change clothes partway through, use{" "}
              <strong>Wardrobe change</strong> on the scene card where it happens.
            </p>
          </div>
          {cast
            .filter((character) => project.characterIds?.includes(character.id))
            .map((character) => (
              <label key={character.id} className="block space-y-1">
                <span className="text-sm text-slate-300">{character.name}</span>
                <input
                  maxLength={500}
                  disabled={busy}
                  value={wardrobe[character.id] ?? ""}
                  onChange={(e) =>
                    setWardrobe((current) => ({ ...current, [character.id]: e.target.value }))
                  }
                  placeholder={
                    character.wardrobe
                      ? `Library default: ${character.wardrobe}`
                      : `What ${character.name} wears in this story`
                  }
                  className="w-full rounded-md border border-white/10 bg-canvas px-3 py-2 text-sm outline-none focus:border-accent"
                />
              </label>
            ))}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void save({
                characterWardrobe: Object.fromEntries(
                  Object.entries(wardrobe).filter(([, value]) => value.trim() !== ""),
                ),
              })
            }
            className="rounded-md bg-accent-solid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            Save wardrobe
          </button>
          {wardrobeChanged ? <span className="ml-3 text-xs text-amber-200">Not saved yet</span> : null}
        </CollapsibleSection>
      ) : null}

      <SaveToast notice={notice} />
    </div>
  );
}

/**
 * Guidance (CFG) for the model that will render, offered only where that model
 * has a CFG setting. Like the step count, a value is remembered for that model
 * alone and bounded by what it publishes. An accelerator profile that sets the
 * CFG owns it: the field shows the profile's value and keeps the user's aside.
 */
function ImageGuidanceField({
  image,
  busy,
  onSave,
}: {
  image: { modelType: string; name: string; guidance?: ImageGuidanceChoice; profile?: ImageProfileChoice } | null;
  busy: boolean;
  onSave: (patch: { imageGuidanceFor: { modelType: string; guidance: number | null } }) => void;
}) {
  const guidance = image?.guidance;
  if (!image || !guidance?.exposed) return null;
  const { modelType, name } = image;
  const byProfile = guidance.source === "accelerator_profile";
  const override = byProfile ? undefined : guidance.override;
  const lowest = Math.max(0, guidance.min ?? 0);
  const highest = Math.min(50, guidance.max ?? 50);
  const accepts = (value: number) =>
    Number.isFinite(value) && value >= lowest && value <= highest &&
    (!guidance.allowed?.length || guidance.allowed.includes(value));
  const autoLabel = byProfile
    ? `${guidance.value} (set by ${image.profile?.name ?? "the accelerator profile"})`
    : guidance.auto === undefined
      ? "auto"
      : `Auto · ${guidance.auto} (${guidance.autoSource === "storyforge" ? "StoryForge setting" : `${name} recipe`})`;
  const reset = () => onSave({ imageGuidanceFor: { modelType, guidance: null } });

  return (
    <div className="text-xs text-slate-400" data-testid="image-guidance">
      <label>
        <span className="block">Guidance (CFG) · {name}</span>
        <input
          key={`${modelType}:${override ?? ""}:${byProfile}`}
          type="number"
          min={lowest}
          max={highest}
          step={guidance.step ?? "any"}
          defaultValue={override ?? ""}
          placeholder={override === undefined ? autoLabel : "auto"}
          disabled={busy || byProfile}
          onBlur={(e) => {
            const raw = e.target.value.trim();
            if (raw === "") {
              if (override !== undefined) reset();
              return;
            }
            const next = Number(raw);
            if (accepts(next) && next !== override) onSave({ imageGuidanceFor: { modelType, guidance: next } });
          }}
          className="mt-1 w-72 max-w-full rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm outline-none focus:border-accent disabled:opacity-60"
        />
      </label>
      {byProfile ? (
        guidance.setAside !== undefined ? (
          <span className="mt-1 block text-slate-500">
            your {guidance.setAside} for {name} is kept for when the profile is off
          </span>
        ) : null
      ) : (
        <span className="mt-1 block text-slate-500">
          {[
            guidance.allowed?.length
              ? `Accepts ${guidance.allowed.join(", ")}.`
              : guidance.min !== undefined || guidance.max !== undefined
                ? `Accepts ${lowest} to ${highest}.`
                : undefined,
            "Higher follows the prompt, and any exclusions sent as a negative prompt, more strictly.",
          ].filter(Boolean).join(" ")}
        </span>
      )}
      {override !== undefined ? (
        <span className="mt-1 flex flex-wrap items-center gap-2 text-slate-500">
          your setting for {name}
          {guidance.auto !== undefined ? `; recommended is ${guidance.auto}` : ""}
          <button
            type="button"
            disabled={busy}
            onClick={reset}
            className="rounded border border-white/10 px-2 py-0.5 text-slate-300 hover:border-accent disabled:opacity-50"
          >
            Reset to recommended
          </button>
        </span>
      ) : null}
    </div>
  );
}

/** "Lightning-8steps" rather than a full filename. */
function loraLabel(name: string): string {
  return name.replace(/\.(safetensors|ckpt|pt|bin)$/i, "");
}

/** Said where a model offers nothing smaller, so three buttons showing one size do not look like a fault. */
function oneSizeHint(sizes: ImageSizesChoice | undefined, modelName: string, aspectRatio: string): string {
  if (!sizes || sizes.draft !== sizes.standard || sizes.standard !== sizes.high) return "";
  return `Draft, Standard and High are the same on ${modelName}: ${sizes.high.replace("x", "×")}, the closest ${aspectRatio} size it offers. `;
}

/**
 * What Native means for the rendering model. The measured time is a text-only
 * render: reference images (a carried frame, character photos) add to it.
 */
function nativeHint(native: ImageNativeChoice, modelName: string): string {
  if (!native) return `No native size known for ${modelName}; Native keyframes render at High.`;
  const size = native.size.replace("x", "×");
  const cost = native.measured
    ? ` · about ${Math.round(native.measured.seconds)} s per keyframe text-only (measured on ${native.measured.gpu}); reference images add time`
    : " · not yet timed";
  return `Native on ${modelName}: ${size}${cost}. Clips keep their own quality.`;
}

/** Why the automatic count is what it is, as the placeholder says it. */
function autoStepsLabel(steps: ImageStepsChoice, modelName: string, profileName?: string): string {
  switch (steps.reason) {
    case "accelerator_profile":
      return `set by ${profileName ?? "the accelerator profile"}`;
    case "recipe":
    case "model_guidance":
      return `${modelName} recipe`;
    case "accelerated":
      return steps.recipe !== undefined ? `${modelName} recipe` : `${modelName} default`;
    case "lora_step_hint":
      return steps.lora ? `from ${loraLabel(steps.lora)} LoRA` : "from an accelerator LoRA";
    case "model_default":
      return `${modelName} default`;
    case "floor":
      return "no recipe from WanGP";
    default:
      return modelName;
  }
}

/**
 * The image step count for the model that will render.
 *
 * A count belongs to one model, so the box is labelled with it and edits only
 * its entry. With WanGP unreachable it still edits the pinned model's entry
 * from the stored settings; with no pin there is no model to key it to. An
 * accelerator profile with a step count owns it: the box shows the profile's
 * count and keeps the user's aside.
 */
function ImageStepsField({
  project,
  image,
  busy,
  onSave,
}: {
  project: ProjectRecord["project"];
  image: { modelType: string; name: string; steps?: ImageStepsChoice; profile?: ImageProfileChoice } | null;
  busy: boolean;
  onSave: (patch: { imageStepsFor?: { modelType: string; steps: number | null } }) => void;
}) {
  const modelType = image?.modelType ?? project.imageModel;
  if (!modelType) {
    return (
      <label className="text-xs text-slate-400">
        <span className="block">Image steps</span>
        <input
          type="number"
          disabled
          placeholder="auto"
          className="mt-1 w-28 rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm opacity-60"
        />
        <span className="mt-1 block text-slate-500">Connect WanGP to set image steps per model</span>
      </label>
    );
  }

  const name = image?.name ?? modelType;
  const steps = image?.modelType === modelType ? image.steps : undefined;
  const byProfile = steps?.reason === "accelerator_profile";
  // Without WanGP's answer, read the same rule the render uses from the stored settings.
  const override: Pick<ImageStepOverride, "steps"> | undefined = steps
    ? steps.override
    : imageStepOverride(project, modelType);

  const reset = () => onSave({ imageStepsFor: { modelType, steps: null } });
  const caption = override ? `your setting for ${name}` : undefined;
  const placeholder = !steps || override
    ? "auto"
    : byProfile
      ? `${steps.value} (${autoStepsLabel(steps, name, image?.profile?.name)})`
      : `Auto · ${steps.value} (${autoStepsLabel(steps, name)})`;

  return (
    <div className="text-xs text-slate-400" data-testid="image-steps">
      <label>
        <span className="block">Image steps · {name}</span>
        <input
          key={`${modelType}:${override?.steps ?? ""}:${byProfile}`}
          type="number"
          min={1}
          max={200}
          defaultValue={override?.steps ?? ""}
          placeholder={placeholder}
          disabled={busy || byProfile}
          onBlur={(e) => {
            const raw = e.target.value.trim();
            if (raw === "") {
              if (override) reset();
              return;
            }
            const next = Number(raw);
            if (!Number.isInteger(next) || next < 1 || next > 200) return;
            if (next !== override?.steps) {
              onSave({ imageStepsFor: { modelType, steps: next } });
            }
          }}
          className="mt-1 w-72 max-w-full rounded-md border border-white/10 bg-canvas px-2 py-1.5 text-sm outline-none focus:border-accent disabled:opacity-60"
        />
      </label>
      {byProfile && steps?.setAside ? (
        <span className="mt-1 block text-slate-500">
          your {steps.setAside.steps} for {name} is kept for when the profile is off
        </span>
      ) : null}
      {caption ? (
        <span className="mt-1 flex flex-wrap items-center gap-2 text-slate-500">
          {caption}
          <button
            type="button"
            disabled={busy}
            onClick={reset}
            className="rounded border border-white/10 px-2 py-0.5 text-slate-300 hover:border-accent disabled:opacity-50"
          >
            Reset to recommended
          </button>
        </span>
      ) : null}
    </div>
  );
}
