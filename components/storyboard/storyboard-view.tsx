"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAgentRun } from "@/components/shared/use-agent-run";
import { useLoadEffect } from "@/components/shared/use-load-effect";
import Link from "next/link";
import { SceneCard } from "@/components/storyboard/scene-card";
import { ScenePicker } from "@/components/storyboard/scene-picker";
import { SceneCheckPanel } from "@/components/storyboard/scene-check-panel";
import {
  CheckedRerunNotice,
  CheckFirstControl,
  SceneCheckTools,
  type CheckFirst,
} from "@/components/storyboard/scene-check-tools";
import { SceneCheckFixAll } from "@/components/storyboard/scene-check-fix-all";
import { keyframeCheckMode } from "@/lib/schemas/scene-check";
import { physicalChecksOn } from "@/lib/agents/scene-state";
import { useSceneChecks } from "@/components/storyboard/use-scene-checks";
import { PhysicsPanel } from "@/components/storyboard/physics-panel";
import { PHYSICS_JOBS, PhysicsTools } from "@/components/storyboard/physics-tools";
import { promptNotes } from "@/lib/agents/prompt-notes";
import { openLinkedScene, openSceneCard, setAllSceneCards } from "@/components/storyboard/scene-card-open";
import { BoardAttention, sceneAttention } from "@/components/storyboard/scene-attention";
import { CheckProgress } from "@/components/storyboard/check-progress";
import { WorkProgress } from "@/components/shared/work-progress";
import { BulkPromptTools } from "@/components/storyboard/bulk-prompt-tools";
import { SelectedScenePromptTools } from "@/components/storyboard/selected-scene-prompt-tools";
import { LlmThroughputMeter } from "@/components/shared/llm-throughput-meter";
import { SelectedSceneDialogueTools } from "@/components/storyboard/selected-scene-dialogue-tools";
import { CreativePlansPanel, planStates } from "@/components/storyboard/creative-plans-panel";
import { NegativePromptRepair } from "@/components/storyboard/negative-prompt-repair";
import { TaskRecoveryPanel } from "@/components/storyboard/task-recovery-panel";
import { OrderImpactDialog } from "@/components/storyboard/order-impact-dialog";
import { InsertSceneDialog } from "@/components/storyboard/insert-scene-dialog";
import { DeleteSceneDialog } from "@/components/storyboard/delete-scene-dialog";
import { chipLabel, phaseLabel } from "@/components/storyboard/phase-labels";
import { ActiveRenderPanel, renderChipLabel } from "@/components/storyboard/render-details";
import { useActiveRender } from "@/components/storyboard/use-active-render";
import { CASCADE_NOTICE, followOnNotice } from "@/components/storyboard/rerun-notices";
import { AsyncStatus } from "@/components/shared/async-status";
import { RunError } from "@/components/shared/run-error";
import { WardrobeCheck } from "@/components/storyboard/wardrobe-check";
import { GENERATION_MODE_DOCS, SCENE_CONTINUITY_OPTIONS } from "@/lib/presets";
import type { GenerationMode, SceneContinuityMode } from "@/lib/types";
import { DEFAULT_SCENE_CONTINUITY, GENERATION_MODES, generationStages } from "@/lib/types";
import { resolveSceneLoras } from "@/lib/lora/scene-selection";
import { effectiveTriggerWords } from "@/lib/lora/trigger-words";
import { latestExecution } from "@/lib/schemas/provenance";
import { promptAuthorshipSentence } from "@/components/storyboard/prompt-authorship";
import type { LoraCatalog, SceneLoraOverride } from "@/lib/schemas/lora";
import type { LlmRuntimeStatus } from "@/lib/services/llm-runtime-service";
import type { PhaseProgress, SceneQueueEntry } from "@/lib/services/scene-queue";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { Character } from "@/lib/schemas/character";
import { handEditedSinceGeneration } from "@/lib/history";
import { familyLabel, familyOf } from "@/lib/wangp/family";
import { checkImagePromptFit, checkPromptFamily, promptsPredateGuidance } from "@/lib/agents/prompt-family";
import { imagePromptFamilyLabel, imageRenderTarget, namedImageRenderTarget } from "@/lib/wangp/image-capabilities";
import type { PromptBudgetSettings } from "@/lib/schemas/prompt-budget-settings";
import type { PromptPass } from "@/lib/agents/prompt-agents";
import { PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import type { MediaDescriptor } from "@/lib/media/refs";
import type { OrderImpact } from "@/lib/storyboard/order-impact";
import type { InsertSceneCard } from "@/lib/schemas/storyboard";

/** A reorder the user has started but not yet confirmed. */
type PendingMove = {
  sceneId: string;
  sceneNumber: number;
  direction: "up" | "down";
  impact: OrderImpact | null;
};

/** An insertion the user has started but not yet submitted. */
type PendingInsert = {
  anchorSceneId: string;
  anchorSceneNumber: number;
  side: "before" | "after";
  impact: OrderImpact | null;
};

/** A deletion the user has started but not yet confirmed. */
type PendingDelete = {
  sceneId: string;
  sceneNumber: number;
  title: string;
  impact: OrderImpact | null;
  hadMedia: boolean;
  cues: number;
};

type QueueSnapshot = { entries: SceneQueueEntry[]; active: boolean; phase?: PhaseProgress };

/** Every picture and clip the record points at, so a change to any of them can be seen. */
function mediaFiles(record: ProjectRecord | null): string {
  if (!record) return "";
  const attempts = Object.values(record.attempts ?? {}).flatMap((list) => list.flatMap((a) => [a.startImagePath, a.endImagePath, a.videoPath]));
  const previews = Object.values(record.previews ?? {}).flatMap((p) => [p.startFramePath, p.endFramePath, p.updatedAt]);
  return [...attempts, ...previews].filter(Boolean).join("|");
}

export function StoryboardView({ projectId }: { projectId: string }) {
  const [record, setRecord] = useState<ProjectRecord | null>(null);
  const [media, setMedia] = useState<MediaDescriptor[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rewritingAll, setRewritingAll] = useState(false);
  const [promptToolsBusy, setPromptToolsBusy] = useState(false);
  const [pendingMove, setPendingMove] = useState<PendingMove | null>(null);
  const [moveRewrite, setMoveRewrite] = useState(false);
  const [moving, setMoving] = useState(false);
  const [pendingInsert, setPendingInsert] = useState<PendingInsert | null>(null);
  const [inserting, setInserting] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** Reorder consequences still outstanding, by scene id. */
  const [orderNotices, setOrderNotices] = useState<Record<string, string>>({});

  /** Empty means every scene, matching the clip queue. */
  const rewritePrompts = useCallback(
    async (sceneIds: string[] = [], passes?: PromptPass[], frames?: ("start" | "end")[]) => {
      setRewritingAll(true);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/prompts`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sceneIds, passes, frames }),
        });
        if (!res.ok) {
          const detail = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(detail?.error ?? "Failed to rewrite prompts");
        }
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to rewrite prompts");
      } finally {
        setRewritingAll(false);
      }
    },
    [projectId],
  );

  const rewriteAllPrompts = useCallback(() => rewritePrompts([]), [rewritePrompts]);
  // Both staleness checks below are about the clip prompt and nothing else, so
  // the button that clears them writes the clip prompt and nothing else. The
  // image pass costs a second model call per scene and would replace start and
  // end frame prompts — hand edits included — that never went stale.
  const rewriteVideoPrompts = useCallback(
    () => rewritePrompts([], ["video"]),
    [rewritePrompts],
  );
  // The mirror case: a change to the keyframe rules or the image model leaves
  // the clip prompts perfectly good, and rewriting them costs a model call per
  // scene to replace text that was never at fault.
  const rewriteImagePrompts = useCallback(
    () => rewritePrompts([], ["image"]),
    [rewritePrompts],
  );

  /**
   * What the keyframes will render on, for the prompt-fit banner: the model
   * the settings screen shows as chosen, and the saved short-context limit.
   * Advisory, so a failure leaves the banner off rather than the page broken.
   */
  const [imageTargetSource, setImageTargetSource] = useState<{
    choice: { modelType: string; name?: string } | null;
    settings?: PromptBudgetSettings;
  } | null>(null);
  const loadImageTarget = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      try {
        const [choiceRes, budgetRes] = await Promise.all([
          fetch(`/api/projects/${projectId}/model-choice`),
          fetch("/api/settings/prompt-budgets", { cache: "no-store" }),
        ]);
        const choice = choiceRes.ok
          ? ((await choiceRes.json()) as { image?: { modelType?: string; name?: string } | null })
          : null;
        const budgets = budgetRes.ok
          ? ((await budgetRes.json()) as { settings?: PromptBudgetSettings })
          : null;
        if (!isCurrent()) return;
        setImageTargetSource({
          choice: choice?.image?.modelType
            ? { modelType: choice.image.modelType, name: choice.image.name }
            : null,
          settings: budgets?.settings,
        });
      } catch {
        if (isCurrent()) setImageTargetSource(null);
      }
    },
    [projectId],
  );
  useLoadEffect(loadImageTarget);

  const loadMedia = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/media`);
    if (res.ok) {
      const data = (await res.json()) as { media: MediaDescriptor[] };
      setMedia(data.media);
    }
  }, [projectId]);

  useEffect(() => {
    document.addEventListener("click", openLinkedScene);
    return () => document.removeEventListener("click", openLinkedScene);
  }, []);

  // The pictures are listed apart from the record. Whatever put a new one on it —
  // this page, another tab, a render that outlived a reload — its files changed.
  const pictures = mediaFiles(record);
  const loadPictures = useCallback(async () => {
    if (pictures) await loadMedia().catch(() => undefined);
  }, [pictures, loadMedia]);
  useLoadEffect(loadPictures);

  const load = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      setError(null);
      const res = await fetch(`/api/projects/${projectId}`);
      if (!isCurrent()) return;
      if (res.status === 404) {
        setError("Project not found");
        setRecord(null);
      } else if (res.ok) {
        setRecord((await res.json()) as ProjectRecord);
        await loadMedia();
      } else {
        setError("Failed to load project");
      }
      if (isCurrent()) setLoading(false);
    },
    [projectId, loadMedia],
  );

  useLoadEffect(load);

  /**
   * A storyboard run outlives this component.
   *
   * Eighteen scene cards plus their prompts is many minutes of work; leaving the
   * page and coming back showed an idle screen with the button unlocked, which
   * invited a second run onto the model already writing the first.
   */
  const { agentKey: remoteAgent, run: remoteRun, last: lastRun, render: remoteRender, follow } = useAgentRun(
    projectId,
    () => void load(),
  );
  const generating = busy || remoteAgent === "storyboard";
  // A job on the server saves as it goes, and would lose to a rewrite or a render begun beside it.
  const working = promptToolsBusy || Boolean(remoteAgent);

  /**
   * Surface what the backend actually said.
   *
   * Generation failures are usually WanGP's own words — an out-of-memory
   * profile hint, a missing reference file, a busy session — and every one of
   * them is actionable. Replacing that with "failed to generate" throws away
   * the only useful part of the response.
   */
  const failureMessage = useCallback(
    async (res: Response, fallback: string): Promise<string> => {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return data.error ?? `${fallback} (HTTP ${res.status} ${res.statusText})`;
    },
    [],
  );

  /**
   * Ask what a move would cost, then hold it for confirmation.
   *
   * The dialog opens immediately and fills in when the preview lands, so a slow
   * answer reads as loading rather than as nothing having happened.
   */
  const startMove = useCallback(
    async (sceneId: string, sceneNumber: number, direction: "up" | "down") => {
      setError(null);
      setMoveRewrite(false);
      setPendingMove({ sceneId, sceneNumber, direction, impact: null });
      try {
        const res = await fetch(
          `/api/projects/${projectId}/scenes/${sceneId}/move?direction=${direction}`,
          { cache: "no-store" },
        );
        if (!res.ok) throw new Error(await failureMessage(res, "Could not check the move"));
        const body = (await res.json()) as { impact: OrderImpact };
        setPendingMove((current) =>
          current && current.sceneId === sceneId ? { ...current, impact: body.impact } : current,
        );
      } catch (e) {
        setPendingMove(null);
        setError(e instanceof Error ? e.message : "Could not check the move");
      }
    },
    [projectId, failureMessage],
  );

  const confirmMove = useCallback(async () => {
    if (!pendingMove) return;
    const { sceneId, direction } = pendingMove;
    setMoving(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/move`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ direction, rewritePrompts: moveRewrite }),
      });
      if (!res.ok) throw new Error(await failureMessage(res, "Could not move the scene"));
      const result = (await res.json()) as {
        record: ProjectRecord;
        impact: OrderImpact;
        rewrittenScenes: string[];
        rewriteError?: string;
      };

      setRecord(result.record);
      setPendingMove(null);

      // The notice outlives the dialog, because the consequence does. A scene
      // whose prompts were just rewritten has had its seam dealt with and must
      // not go on being warned about.
      const repaired = new Set(result.rewrittenScenes);
      setOrderNotices((current) => {
        const next = { ...current };
        for (const scene of result.impact.inheritedFrames) {
          if (repaired.has(scene.id)) continue;
          next[scene.id] =
            "This scene's opening frame was carried over from the scene that used to come " +
            "before it. Re-render its keyframes to match its new neighbour.";
        }
        for (const scene of result.impact.wardrobe) {
          next[scene.id] =
            (next[scene.id] ? `${next[scene.id]} ` : "") +
            "It has also moved to the other side of a costume change, so its wardrobe now " +
            "resolves differently.";
        }
        for (const id of repaired) delete next[id];
        return next;
      });

      if (result.rewriteError) {
        setError(`The scene moved, but rewriting the prompts failed: ${result.rewriteError}`);
      }

      // Back to the control that was just used, so a second move is one press
      // away rather than a hunt down a re-rendered list.
      window.setTimeout(() => {
        const card = document.getElementById(`scene-${sceneId}`);
        card?.scrollIntoView({ block: "center" });
        card
          ?.querySelector<HTMLButtonElement>(`button[aria-label*="${direction}"]`)
          ?.focus();
      }, 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not move the scene");
    } finally {
      setMoving(false);
    }
  }, [pendingMove, projectId, moveRewrite, failureMessage]);

  /** Ask what inserting here would cost, then open the form. */
  const startInsert = useCallback(
    async (anchorSceneId: string, anchorSceneNumber: number, side: "before" | "after") => {
      setError(null);
      setPendingInsert({ anchorSceneId, anchorSceneNumber, side, impact: null });
      try {
        const res = await fetch(
          `/api/projects/${projectId}/scenes/insert?anchorSceneId=${anchorSceneId}&side=${side}`,
          { cache: "no-store" },
        );
        if (!res.ok) throw new Error(await failureMessage(res, "Could not check the insertion"));
        const body = (await res.json()) as { impact: OrderImpact };
        setPendingInsert((current) =>
          current && current.anchorSceneId === anchorSceneId
            ? { ...current, impact: body.impact }
            : current,
        );
      } catch (e) {
        setPendingInsert(null);
        setError(e instanceof Error ? e.message : "Could not check the insertion");
      }
    },
    [projectId, failureMessage],
  );

  const confirmInsert = useCallback(
    async (card: InsertSceneCard, options: { writePrompts: boolean; rewriteFollower: boolean }) => {
      if (!pendingInsert) return;
      setInserting(true);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/insert`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            anchorSceneId: pendingInsert.anchorSceneId,
            side: pendingInsert.side,
            card,
            ...options,
          }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Could not add the scene"));
        const result = (await res.json()) as {
          record: ProjectRecord;
          sceneId: string;
          sceneNumber: number;
          followerSceneId?: string;
          followerFrameStale: boolean;
        };

        setRecord(result.record);
        setPendingInsert(null);

        if (result.followerFrameStale && result.followerSceneId && !options.rewriteFollower) {
          setOrderNotices((current) => ({
            ...current,
            [result.followerSceneId!]:
              "This scene's opening frame was carried over from the scene that used to come " +
              "before it, which is no longer its neighbour. Re-render its keyframes to match.",
          }));
        }

        window.setTimeout(() => {
          openSceneCard(result.sceneId);
          document.getElementById(`scene-${result.sceneId}`)?.scrollIntoView({ block: "start" });
        }, 0);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not add the scene");
      } finally {
        setInserting(false);
      }
    },
    [pendingInsert, projectId, failureMessage],
  );

  /** Ask what removing this scene would cost, then hold it for confirmation. */
  const startDelete = useCallback(
    async (sceneId: string, sceneNumber: number, title: string) => {
      setError(null);
      setPendingDelete({ sceneId, sceneNumber, title, impact: null, hadMedia: false, cues: 0 });
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/delete`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Could not check the deletion"));
        const body = (await res.json()) as {
          impact: OrderImpact;
          hadMedia: boolean;
          cues: number;
        };
        setPendingDelete((current) =>
          current && current.sceneId === sceneId ? { ...current, ...body } : current,
        );
      } catch (e) {
        setPendingDelete(null);
        setError(e instanceof Error ? e.message : "Could not check the deletion");
      }
    },
    [projectId, failureMessage],
  );

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete) return;
    const { sceneId } = pendingDelete;
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/delete`, {
        method: "POST",
      });
      if (!res.ok) throw new Error(await failureMessage(res, "Could not delete the scene"));
      const result = (await res.json()) as { record: ProjectRecord; impact: OrderImpact };

      setRecord(result.record);
      setPendingDelete(null);

      // The scene is gone, so any notice it was carrying goes with it, and the
      // scenes it disturbed pick one up.
      setOrderNotices((current) => {
        const next = { ...current };
        delete next[sceneId];
        for (const scene of result.impact.inheritedFrames) {
          next[scene.id] =
            "This scene's opening frame was carried over from the scene that has just been " +
            "deleted. Re-render its keyframes to match its new neighbour.";
        }
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not delete the scene");
    } finally {
      setDeleting(false);
    }
  }, [pendingDelete, projectId, failureMessage]);


  const generate = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/generate-storyboard`, { method: "POST" });
      if (!res.ok) throw new Error(await failureMessage(res, "Failed to generate storyboard"));
      setRecord((await res.json()) as ProjectRecord);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to generate storyboard");
    } finally {
      setBusy(false);
    }
  }, [projectId, failureMessage]);

  /** Scenes whose hand-written prompts a regeneration would discard. */
  const handEdits = record ? handEditedSinceGeneration(record) : [];
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);

  /**
   * Every regenerate button routes through here, so the guard sits in one place
   * rather than on each of them.
   */
  const requestGenerate = useCallback(() => {
    if (handEdits.length) {
      setConfirmRegenerate(true);
      return;
    }
    void generate();
  }, [handEdits.length, generate]);

  const [sceneBusy, setSceneBusy] = useState<string | null>(null);
  const [llm, setLlm] = useState<LlmRuntimeStatus | null>(null);
  const [llmBusy, setLlmBusy] = useState<null | "load" | "unload">(null);
  const [queue, setQueue] = useState<QueueSnapshot | null>(null);
  const [queueBusy, setQueueBusy] = useState(false);
  /** Scenes ticked for a clip-only rerun. Empty means the whole project. */
  const [videoPicks, setVideoPicks] = useState<string[]>([]);
  /** Scenes ticked for a frames-only rerun. Empty means the whole project. */
  const [keyframePicks, setKeyframePicks] = useState<string[]>([]);
  /** Scenes ticked for a new seed. */
  const [seedPicks, setSeedPicks] = useState<string[]>([]);
  const [seedsBusy, setSeedsBusy] = useState(false);
  const [seedNotice, setSeedNotice] = useState<string | null>(null);
  const [cascadeNotice, setCascadeNotice] = useState<string | null>(null);
  const [openingFramePending, setOpeningFramePending] = useState(false);
  const [openingFrameError, setOpeningFrameError] = useState<string | null>(null);
  const [openingFrameCropped, setOpeningFrameCropped] = useState<{
    from: { width: number; height: number };
    to: { width: number; height: number };
  } | null>(null);
  /**
   * LoRA catalogs, fetched once per model rather than per scene. They are only
   * needed to look up trigger words, which every scene shares.
   */
  const [loraCatalogs, setLoraCatalogs] = useState<{ image?: LoraCatalog; video?: LoraCatalog }>({});
  /** The project's pinned cast, for the per-scene wardrobe panel. */
  const [fetchedCast, setFetchedCast] = useState<Character[]>([]);
  const castEnabled = Boolean(
    record?.project.useCharacterLibrary && record.project.characterIds?.length,
  );
  // Derived rather than reset from an effect: an effect that writes [] on the
  // disabled path is a synchronous state update and an extra render.
  const cast = useMemo(() => (castEnabled ? fetchedCast : []), [castEnabled, fetchedCast]);

  /**
   * Whether this project renders clips at all. The clip phase runs either way —
   * it closes the attempts out — so every label that names it has to know.
   */
  const rendersVideo = record ? generationStages(record.project.generationMode).video : true;

  /** Scenes with keyframes banked. This is the number that moves in phases 1–2. */
  const keyframesDone =
    queue?.entries.filter((e) => e.completedPhase || e.state === "completed").length ?? 0;

  /** Scenes this batch is only rendering a clip for, having found usable frames. */
  const clipOnlyCount =
    queue?.entries.filter((e) => e.scope === "video" && e.state !== "cancelled").length ?? 0;

  /** Scenes this batch is rendering frames for and deliberately stopping there. */
  const framesOnlyCount =
    queue?.entries.filter((e) => e.scope === "keyframes" && e.state !== "cancelled").length ?? 0;

  /**
   * One sentence for the batch, changing only when a phase or a scene does.
   *
   * The visible line recomputes its counts on every three-second poll; feeding
   * that straight to a live region would read the same sentence over and over.
   * Phase name plus completed count moves on real progress and nothing else.
   */
  const batchStatus = (() => {
    if (!queue) return null;
    const done = queue.entries.filter((e) => e.state === "completed").length;
    const failedCount = queue.entries.filter((e) => e.state === "failed").length;
    if (queue.active) {
      const current = queue.phase;
      // No scene is finished before the clip phase, so a completed-scene count
      // reads as zero for hours. Keyframes banked is what is actually moving.
      const beforeClips = current?.phase === "keyframes" || current?.phase === "face_swap";
      const progress = beforeClips
        ? `${keyframesDone} of ${queue.entries.length} scenes have keyframes.`
        : `${done} of ${queue.entries.length} scenes done.`;
      const label = current ? `${phaseLabel(current.phase, rendersVideo)}. ` : "";
      return `${label}${progress}${failedCount ? ` ${failedCount} failed.` : ""}`;
    }
    if (!queue.entries.length) return null;
    return failedCount
      ? `Generation finished. ${done} done, ${failedCount} failed.`
      : `Generation finished. All ${done} scenes done.`;
  })();

  useEffect(() => {
    const ids = record?.project.characterIds;
    if (!castEnabled || !ids?.length) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/characters", { cache: "no-store" });
        if (!res.ok) return;
        const all = ((await res.json()) as { characters?: Character[] }).characters ?? [];
        const byId = new Map(all.map((c) => [c.id, c] as const));
        if (!cancelled) setFetchedCast(ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : [])));
      } catch {
        // The wardrobe panel is optional; the storyboard works without it.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [castEnabled, record?.project.characterIds]);

  const loadLlmStatus = useCallback(async (isCurrent: () => boolean = () => true) => {
    try {
      // `no-store` matters here: without it the browser can answer Refresh from
      // its own cache and report a model as unloaded when it is resident.
      const res = await fetch("/api/llm/status", { cache: "no-store" });
      if (res.ok && isCurrent()) setLlm((await res.json()) as LlmRuntimeStatus);
    } catch {
      // Runtime control is optional; the storyboard works without it.
    }
  }, []);

  useLoadEffect(loadLlmStatus);

  // Trigger words come from the LoRA catalog, so it is fetched once per kind and
  // shared across every scene card.
  useEffect(() => {
    void (async () => {
      const fetchCatalog = async (kind: "image" | "video") => {
        try {
          const res = await fetch(`/api/wangp/loras?projectId=${projectId}&kind=${kind}`, {
            cache: "no-store",
          });
          return res.ok ? ((await res.json()) as LoraCatalog) : undefined;
        } catch {
          return undefined;
        }
      };
      const [image, video] = await Promise.all([fetchCatalog("image"), fetchCatalog("video")]);
      setLoraCatalogs({ image, video });
    })();
  }, [projectId]);

  /**
   * Planning and generation both want the GPU, and on a single card they do not
   * fit together. Unloading between the two phases is what keeps a render from
   * failing with an out-of-memory hint.
   */
  const llmAction = useCallback(
    async (action: "load" | "unload") => {
      setLlmBusy(action);
      setError(null);
      try {
        const res = await fetch(`/api/llm/${action}`, { method: "POST" });
        if (!res.ok) throw new Error(await failureMessage(res, `Failed to ${action} the model`));
        setLlm((await res.json()) as LlmRuntimeStatus);
      } catch (e) {
        setError(e instanceof Error ? e.message : `Failed to ${action} the model`);
      } finally {
        setLlmBusy(null);
      }
    },
    [failureMessage],
  );

  /**
   * Continuity only affects scenes generated from here on, so it stays editable
   * for the life of the project and needs no regeneration to take effect.
   */
  const setContinuity = useCallback(
    async (mode: SceneContinuityMode) => {
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/models`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sceneContinuity: mode }),
        });
        if (!res.ok) throw new Error(`Failed to save continuity (HTTP ${res.status})`);
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to save continuity");
      }
    },
    [projectId],
  );

  /**
   * How far the pipeline may run. Editable because the answer changes as a
   * project matures — you plan first, then decide to render.
   */
  const setGenerationMode = useCallback(
    async (mode: GenerationMode) => {
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/models`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ generationMode: mode }),
        });
        if (!res.ok) throw new Error(`Failed to save generation mode (HTTP ${res.status})`);
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to save generation mode");
      }
    },
    [projectId],
  );

  /**
   * Save one scene's LoRA override.
   *
   * The whole map is sent because the patch replaces it wholesale. A scene that
   * goes back to inheriting drops out of the map entirely rather than being
   * stored as an empty override, so the record does not accumulate entries that
   * say nothing.
   */
  const saveSceneLoras = useCallback(
    async (sceneId: string, override: SceneLoraOverride) => {
      setError(null);
      setSceneBusy(sceneId);
      try {
        const current = { ...(record?.project.sceneLoras ?? {}) };
        if (override.mode === "override") current[sceneId] = override;
        else delete current[sceneId];

        const res = await fetch(`/api/projects/${projectId}/models`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sceneLoras: current }),
        });
        if (!res.ok) {
          const detail = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(detail?.error ?? `Failed to save scene LoRAs (HTTP ${res.status})`);
        }
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to save scene LoRAs");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, record],
  );

  /**
   * Batch generation runs server-side so closing the tab does not abandon it,
   * and strictly in scene order so the continuity modes can read the previous
   * scene's finished attempt. The page just polls for progress.
   */
  const loadQueue = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      try {
        const res = await fetch(`/api/projects/${projectId}/queue`, { cache: "no-store" });
        if (res.ok && isCurrent()) setQueue((await res.json()) as QueueSnapshot);
      } catch {
        // Progress polling is best-effort.
      }
    },
    [projectId],
  );

  useLoadEffect(loadQueue);

  const activeRender = useActiveRender(projectId, Boolean(queue?.active) || sceneBusy !== null || remoteRender !== null);

  /**
   * On-demand scene checks. Re-read whenever the project changes, because an
   * edit can put a result out of date; a checked rerun that queues renders
   * hands over to the render queue's own polling.
   */
  const sceneChecks = useSceneChecks(projectId, record?.project.updatedAt, {
    onRendersQueued: () => {
      void loadQueue();
      void load();
    },
  });
  const [checkFirstChoice, setCheckFirstChoice] = useState<CheckFirst | null>(null);
  const checkFirst: CheckFirst = checkFirstChoice ?? record?.project.checkFirst ?? "off";

  // Poll only while work is outstanding, and refresh the record as scenes land.
  useEffect(() => {
    if (!queue?.active) return;
    const timer = window.setInterval(() => {
      void loadQueue();
      void load();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [queue?.active, loadQueue, load]);

  const generateAll = useCallback(
    async (includeGenerated: boolean) => {
      setQueueBusy(true);
      setError(null);
      try {
        const res = await fetch(
          `/api/projects/${projectId}/queue${includeGenerated ? "?all=1" : ""}`,
          { method: "POST" },
        );
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to queue scenes"));
        setQueue((await res.json()) as QueueSnapshot);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to queue scenes");
      } finally {
        setQueueBusy(false);
      }
    },
    [projectId, failureMessage],
  );

  /**
   * Rebuild clips from the keyframes already on the record.
   *
   * `sceneIds` empty means every scene. On `continue_video` the server extends
   * the selection forward, because each clip there is built from the previous
   * scene's clip — it reports that back so the notice is not a guess.
   */
  const regenerateVideo = useCallback(
    async (sceneIds: string[]) => {
      setQueueBusy(true);
      setError(null);
      setCascadeNotice(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/queue?video=1`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sceneIds }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to queue clips"));
        const body = (await res.json()) as QueueSnapshot & { cascaded?: boolean };
        setQueue(body);
        if (body.cascaded) {
          setCascadeNotice(CASCADE_NOTICE);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to queue clips");
      } finally {
        setQueueBusy(false);
      }
    },
    [projectId, failureMessage],
  );

  /**
   * Re-render keyframes and stop there, leaving the clips alone.
   *
   * The mirror of the clip rerun, for when an image prompt, a seed or an image
   * LoRA changed. The new attempts carry no clip, which is not an oversight:
   * it is the state "Generate all media" already finishes for the price of the
   * clip alone, so judging the frames first costs nothing.
   *
   * `sceneIds` empty means every scene. The server reports back any scene left
   * holding a start frame copied from one of these scenes' old end frames.
   */
  const regenerateKeyframes = useCallback(
    async (sceneIds: string[]) => {
      setQueueBusy(true);
      setError(null);
      setCascadeNotice(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/queue?keyframes=1`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sceneIds }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to queue keyframes"));
        const body = (await res.json()) as QueueSnapshot & { followOn?: number[] };
        setQueue(body);
        if (body.followOn?.length) {
          setCascadeNotice(followOnNotice(body.followOn));
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to queue keyframes");
      } finally {
        setQueueBusy(false);
      }
    },
    [projectId, failureMessage],
  );

  const cancelQueue = useCallback(async () => {    setQueueBusy(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/queue`, { method: "DELETE" });
      if (res.ok) setQueue((await res.json()) as QueueSnapshot);
    } catch {
      // Cancelling is best-effort; the running scene finishes either way.
    } finally {
      setQueueBusy(false);
    }
  }, [projectId]);

  const generateSceneMedia = useCallback(
    async (sceneId: string) => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/generate`, {
          method: "POST",
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to generate scene media"));
        setRecord((await res.json()) as ProjectRecord);
        await loadMedia();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to generate scene media");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, loadMedia, failureMessage],
  );

  /**
   * Render one keyframe so a prompt, model or LoRA change can be judged without
   * paying for the whole scene. Stored as a preview, so it does not disturb the
   * scene's attempts or its approval state.
   */
  const generateSceneKeyframe = useCallback(
    async (sceneId: string, purpose: "start_frame" | "end_frame") => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/keyframe`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ purpose }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to render the keyframe"));
        setRecord((await res.json()) as ProjectRecord);
        await loadMedia();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to render the keyframe");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, loadMedia, failureMessage],
  );

  /**
   * Keep a preview as the scene's real keyframe.
   *
   * Same server-side effect as importing the picture, so the same cascade
   * notice applies — the next scene may be carrying the frame this replaces.
   */
  const adoptScenePreview = useCallback(
    async (sceneId: string, purpose: "start_frame" | "end_frame") => {
      setSceneBusy(sceneId);
      setError(null);
      setCascadeNotice(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/keyframe`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ purpose }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to keep the preview"));
        const result = (await res.json()) as {
          record: ProjectRecord;
          cascadedTo?: { sceneId: string; sceneNumber: number };
        };
        setRecord(result.record);
        await loadMedia();
        if (result.cascadedTo) {
          setCascadeNotice(
            `This project carries each scene's end frame into the next one's start frame, so scene ${result.cascadedTo.sceneNumber} now shows the kept preview as its start frame too. Its clip was built from the old frame — rebuild it from "Regenerate video for selected scenes" above.`,
          );
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to keep the preview");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, loadMedia, failureMessage],
  );

  /** Forget what one picture was rendered with. The picture stays. */
  const removeRenderDetails = useCallback(
    async (sceneId: string, file: string) => {
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/render-details?file=${encodeURIComponent(file)}`, { method: "DELETE" });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to remove the render details"));
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to remove the render details");
      }
    },
    [projectId, failureMessage],
  );

  /** Previews are a scratch pad; this is how they get cleared away. */
  const clearScenePreviews = useCallback(
    async (sceneId: string) => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/keyframe`, {
          method: "DELETE",
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to remove the previews"));
        setRecord((await res.json()) as ProjectRecord);
        await loadMedia();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to remove the previews");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, loadMedia, failureMessage],
  );

  /** A pinned seed makes regeneration reproduce; this is the way out of that. */
  const newSceneSeed = useCallback(
    async (sceneId: string) => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/seed`, {
          method: "DELETE",
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to take a new seed"));
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to take a new seed");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, failureMessage],
  );

  /**
   * The same for several scenes in one request. The re-rolled scenes are then
   * pre-ticked for a keyframe rerun, because a new seed changes nothing until
   * the frames are rendered again — and that is the next thing anyone does.
   */
  const newSceneSeeds = useCallback(
    async (sceneIds: string[]) => {
      setSeedsBusy(true);
      setError(null);
      setSeedNotice(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/seeds`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ sceneIds }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to take new seeds"));
        const { record: next, cleared } = (await res.json()) as {
          record: ProjectRecord;
          cleared: string[];
        };
        setRecord(next);
        setSeedPicks([]);
        if (cleared.length) setKeyframePicks(cleared);
        const skipped = sceneIds.length - cleared.length;
        setSeedNotice(
          cleared.length
            ? `${cleared.length} scene${cleared.length === 1 ? "" : "s"} will sample a new seed on the next render. ` +
                "Nothing has been re-rendered yet — they are ticked below under “Regenerate keyframes for selected scenes”." +
                (skipped ? ` ${skipped} had no seed yet, so they were already going to get a new one.` : "")
            : "None of those scenes had a seed yet — each gets a new one when it is first rendered.",
        );
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to take new seeds");
      } finally {
        setSeedsBusy(false);
      }
    },
    [projectId, failureMessage],
  );

  const setFaceVisible = useCallback(
    async (sceneId: string, subjectFaceVisible: boolean) => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/framing`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ subjectFaceVisible }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to update framing"));
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to update framing");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, failureMessage],
  );

  /**
   * Whether this scene's end frame is rendered against the frame it inherited.
   *
   * Applies from the next render on, like every other continuity setting — the
   * frames already on the record are not touched.
   */
  const setEndFrameReference = useCallback(
    async (sceneId: string, endFrameReference: boolean) => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/framing`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ endFrameReference }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to update the reference"));
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to update the reference");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, failureMessage],
  );

  const swapSceneFace = useCallback(
    async (sceneId: string, purpose: "start_frame" | "end_frame") => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/face-swap`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ purpose }),
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to swap the face"));
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to swap the face");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, failureMessage],
  );

  const revertSceneFace = useCallback(
    async (sceneId: string, purpose: "start_frame" | "end_frame") => {
      setSceneBusy(sceneId);
      setError(null);
      try {
        const res = await fetch(
          `/api/projects/${projectId}/scenes/${sceneId}/face-swap?purpose=${purpose}`,
          { method: "DELETE" },
        );
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to undo the swap"));
        setRecord((await res.json()) as ProjectRecord);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to undo the swap");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, failureMessage],
  );

  /**
   * Replace one of a scene's rendered keyframes with a supplied image.
   *
   * The server reports whether the next scene's carried-over start frame went
   * with it, so the notice is a fact rather than a guess — that scene's card
   * may be a long way down the page.
   */
  const importSceneFrame = useCallback(
    async (sceneId: string, purpose: "start_frame" | "end_frame", file: File) => {
      setSceneBusy(sceneId);
      setError(null);
      setCascadeNotice(null);
      try {
        const body = new FormData();
        body.append("file", file);
        body.append("purpose", purpose);
        const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/import-frame`, {
          method: "POST",
          body,
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to import the image"));
        const result = (await res.json()) as {
          record: ProjectRecord;
          cascadedTo?: { sceneId: string; sceneNumber: number };
        };
        setRecord(result.record);
        await loadMedia();
        if (result.cascadedTo) {
          setCascadeNotice(
            `This project carries each scene's end frame into the next one's start frame, so scene ${result.cascadedTo.sceneNumber} now shows the imported image as its start frame too. Its clip was built from the old frame — rebuild it from "Regenerate video for selected scenes" above.`,
          );
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to import the image");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, failureMessage, loadMedia],
  );

  /**
   * Pin or release the image scene 1 opens on.
   *
   * Not part of an attempt, so it is addressed at the project and works before
   * anything has been generated — which is the only time it can do its job.
   */
  const setOpeningFrame = useCallback(
    async (file: File | null, faceSwap = false) => {
      setError(null);
      // Reported beside the control rather than through the page-level error,
      // which sits at the top of a storyboard that can be twenty scenes long.
      setOpeningFrameError(null);
      setOpeningFramePending(true);
      try {
        let body: FormData | undefined;
        if (file) {
          body = new FormData();
          body.append("file", file);
          body.append("faceSwap", String(faceSwap));
        }
        const res = await fetch(`/api/projects/${projectId}/opening-frame`, {
          method: file ? "POST" : "DELETE",
          body,
        });
        if (!res.ok) throw new Error(await failureMessage(res, "Failed to pin the opening frame"));
        const result = (await res.json()) as {
          record: ProjectRecord;
          cropped?: { from: { width: number; height: number }; to: { width: number; height: number } };
        };
        setRecord(result.record);
        setOpeningFrameCropped(result.cropped ?? null);
        await loadMedia();
      } catch (e) {
        setOpeningFrameError(
          e instanceof Error ? e.message : "Failed to pin the opening frame",
        );
      } finally {
        setOpeningFramePending(false);
      }
    },
    [projectId, failureMessage, loadMedia],
  );

  const approveScene = useCallback(
    async (sceneId: string, attemptId: string) => {
      setSceneBusy(sceneId);
      try {
        const res = await fetch(
          `/api/projects/${projectId}/scenes/${sceneId}/approve-attempt/${attemptId}`,
          { method: "POST" },
        );
        if (!res.ok) throw new Error("Failed to approve attempt");
        setRecord((await res.json()) as ProjectRecord);
        await loadMedia();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to approve attempt");
      } finally {
        setSceneBusy(null);
      }
    },
    [projectId, loadMedia],
  );

  if (loading) return <p className="text-sm text-slate-400">Loading…</p>;
  if (error && !record) return <p role="alert" className="text-sm text-red-300">{error}</p>;
  if (!record) return null;

  const { project, storyboard } = record;
  const stages = generationStages(project.generationMode);
  const continuity = project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY;
  // Scenes the builder wrote because the planning model's reply for them could
  // not be used, in running order. By id, so a moved scene keeps its flag.
  const builderSceneIds = new Set((storyboard?.fallbacks ?? []).flatMap((f) => f.scenes ?? []));
  const builderScenes = (storyboard?.scenes ?? []).filter((scene) => builderSceneIds.has(scene.id));

  // Only a pinned model can make a prompt stale — an unpinned project falls
  // through to the router, so there is no family to disagree with.
  const videoFamily = project.videoModel ? familyOf(project.videoModel) : undefined;
  // A project that renders no clips has no clip prompts to be stale: the storyboard
  // run skips writing them, and the banner returns when the mode changes.
  const promptFamily = stages.video
    ? checkPromptFamily({
        videoModel: project.videoModel,
        scenes: storyboard?.scenes ?? [],
      })
    : null;
  // The wording the agents are given changes between releases, and a prompt
  // written under the old wording is stale even when nothing about the project
  // has moved. Only the video prompt is checked: it is the one whose guidance
  // is model-specific and has actually changed.
  const outdatedGuidance =
    stages.video &&
    promptsPredateGuidance(
      (storyboard?.scenes ?? []).map(
        (scene) => latestExecution(record.executions, `${scene.id}.video_prompt`)?.promptVersion,
      ),
      PROMPT_VERSIONS.videoPrompt,
    );
  // Regenerating the storyboard rewrites prompts as part of the job, so where
  // plans are also out of step the prompt rewrite is the wrong button.
  const plansStale = planStates(record).staleCount > 0;
  // Keyframe prompts longer than the model they render on reads (SPEC-014 M4).
  // Asked of the model WanGP would choose now; without WanGP, of the pin by name.
  const fitTarget = !stages.keyframes || !imageTargetSource
    ? null
    : imageTargetSource.choice
      ? imageRenderTarget({
          modelType: imageTargetSource.choice.modelType,
          source: "model_choice",
          pinned: Boolean(project.imageModel),
          settings: imageTargetSource.settings,
        })
      : project.imageModel
        ? namedImageRenderTarget({ pin: project.imageModel, settings: imageTargetSource.settings })
        : null;
  const imageFit = fitTarget && storyboard
    ? checkImagePromptFit({ target: fitTarget, scenes: storyboard.scenes })
    : null;
  const fitModelName = imageTargetSource?.choice?.name ?? fitTarget?.modelType ?? "the image model";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold">{project.title}</h1>
          <p className="mt-1 text-sm text-slate-400">
            {project.segmentCount} scenes · {project.generatedDurationSeconds}s generated ·{" "}
            {project.finalTrimSeconds}s trim · {project.status}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/variant-review/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Variant review
          </Link>
          <Link
            href={`/agentic-canvas/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Agentic canvas
          </Link>
          <Link
            href={`/generation-console/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Generation console
          </Link>
          <Link
            href={`/assembly/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Assembly
          </Link>
          <Link
            href={`/settings/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Settings
          </Link>
          <button
            onClick={requestGenerate}
            disabled={generating || promptToolsBusy}
            className="rounded-md bg-accent-solid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {generating ? "Generating…" : storyboard ? "Regenerate storyboard" : "Generate storyboard"}
          </button>
          {/* Storyboard runs, prompt rewrites, feedback and checks all call the planning model. */}
          <LlmThroughputMeter active={generating || rewritingAll || promptToolsBusy || Boolean(remoteAgent)} />
          {storyboard && (
            <>
              <a
                href={`/api/projects/${projectId}/export?format=json`}
                className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
              >
                Export JSON
              </a>
              <a
                href={`/api/projects/${projectId}/export?format=md`}
                className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
              >
                Export MD
              </a>
            </>
          )}
        </div>
      </div>

      <RunError message={error} />

      {promptFamily || outdatedGuidance ? (
        <section
          data-testid="stale-prompt-family"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4"
        >
          <h2 className="text-sm font-semibold text-amber-100">
            {promptFamily
              ? promptFamily.deferred
                ? promptFamily.staleScenes === promptFamily.totalScenes
                  ? "Clip prompts have not been written yet"
                  : `${promptFamily.staleScenes} of ${promptFamily.totalScenes} scenes have no clip prompt yet`
                : promptFamily.staleScenes === promptFamily.totalScenes
                ? promptFamily.certainty === "stamped"
                  ? "These prompts were written for a different video model"
                  : "These prompts may have been written for a different video model"
                : `${promptFamily.staleScenes} of ${promptFamily.totalScenes} scenes have prompts written for a different video model`
              : "These prompts were written under older guidance"}
          </h2>
          <p className="mt-1 text-sm text-amber-100/80">
            {!promptFamily ? (
              <>
                The wording the prompt agents are given has changed since these were written, so
                they do not follow the current guidance for{" "}
                <strong>{familyLabel(videoFamily)}</strong>.
              </>
            ) : promptFamily.deferred ? (
              <>
                This storyboard was written while the project only rendered keyframes, so the
                clip prompt agent was skipped to save time and a plain template stands in for it.
              </>
            ) : promptFamily.certainty === "stamped" ? (
              <>
                The clip prompts were written for{" "}
                <strong>{familyLabel(promptFamily.writtenFor)}</strong>, and this project now
                renders on <strong>{familyLabel(videoFamily)}</strong>.
              </>
            ) : (
              <>
                Those scenes predate the record of which model their prompts were written for, and
                they do not read like prompts written for{" "}
                <strong>{familyLabel(videoFamily)}</strong>.
              </>
            )}{" "}
            {promptFamily?.deferred ? (
              <>Rewrite them before rendering clips; without it the clips use the template.</>
            ) : promptFamily ? (
              <>
                They will still render, but each family wants a different kind of writing — length,
                camera vocabulary, and whether the soundtrack is described in fields of its own — so
                the clips will be worse than they need to be.
              </>
            ) : (
              <>
                They will still render. What has changed is what the agents are told to do with a
                scene — most recently, that a shot continuing from the one before it opens on that
                scene&apos;s final frame rather than on its own.
              </>
            )}{" "}
            Rewriting re-runs the video prompt agent against the scene cards you already have; the
            story, shot list, cards and image prompts are untouched.
          </p>
          {/* Two amber banners offering near-identical verbs is how someone ends
              up running the cheaper one twice. Regenerating covers both. */}
          {plansStale ? (
            <p className="mt-2 text-[11px] text-amber-100/70">
              Creative plans have changed too — see below. Regenerating the storyboard rewrites the
              prompts as part of the job, so do that instead and this clears with it.
            </p>
          ) : null}
          <button
            type="button"
            data-testid="rewrite-video-prompts"
            disabled={busy || rewritingAll || working || plansStale}
            onClick={() => void rewriteVideoPrompts()}
            className="mt-3 rounded-md bg-accent-solid px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {rewritingAll
              ? "Rewriting every scene…"
              : `Rewrite all ${storyboard?.scenes.length ?? 0} scenes' video prompts`}
          </button>
          <p className="mt-2 text-[11px] text-amber-100/60">
            One agent call per scene — only the clip prompt is stale, so the start and end frame
            prompts are left as they are. Clip prompt wording you typed by hand is replaced.
          </p>
        </section>
      ) : null}

      {imageFit && fitTarget?.budgetWords !== undefined ? (
        <section
          data-testid="stale-image-prompt-fit"
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-4"
        >
          <h2 className="text-sm font-semibold text-amber-100">
            {imageFit.staleScenes} of {imageFit.totalScenes} scenes have keyframe prompts longer
            than {fitModelName} reads (about {fitTarget.budgetWords} words).
          </h2>
          <p className="mt-1 text-sm text-amber-100/80">
            {imageFit.certainty === "stamped"
              ? imageFit.writtenFor !== "unknown"
                ? <>They were written for <strong>{imagePromptFamilyLabel(imageFit.writtenFor)}</strong>, which reads longer prompts. </>
                : <>They were sized for a model that reads longer prompts. </>
              : <>They predate the record of which model they were sized for. </>}
            The model stops reading partway and drops the rest without a word, and the end is where
            the headcount and the appended cast and wardrobe lines sit. Rewriting re-runs the image
            prompt agent for those scenes only, sized for this model; their clip prompts are
            untouched.
          </p>
          <button
            type="button"
            data-testid="rewrite-keyframe-prompts"
            disabled={busy || rewritingAll || working || plansStale}
            onClick={() => void rewritePrompts(imageFit.staleSceneIds, ["image"])}
            className="mt-3 rounded-md bg-accent-solid px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {rewritingAll ? "Rewriting…" : "Rewrite keyframe prompts"}
          </button>
          <p className="mt-2 text-[11px] text-amber-100/60">
            One agent call per scene. Start and end frame wording you typed by hand in those scenes
            is replaced.
            {plansStale ? " Creative plans have changed too — regenerate the storyboard instead." : ""}
          </p>
        </section>
      ) : null}

      {remoteRun ? (
        <WorkProgress
          projectId={projectId}
          run={remoteRun}
          note={PHYSICS_JOBS.slice(1).includes(remoteRun.agentName) ? "This changes scene cards and prompts, not keyframes. You can leave this page." : "You can leave this page; it carries on."}
        />
      ) : <CheckProgress checks={sceneChecks} />}

      {confirmRegenerate ? (
        <section
          className="rounded-lg border border-red-500/40 bg-red-500/10 p-4"
          data-testid="regenerate-confirm"
        >
          <h2 className="text-sm font-semibold">
            Regenerating rewrites {handEdits.length} hand-edited{" "}
            {handEdits.length === 1 ? "scene" : "scenes"}
          </h2>
          <p className="mt-1 text-sm text-slate-300">
            Every prompt is written afresh, so the wording you typed on{" "}
            {handEdits.slice(0, 6).join(", ")}
            {handEdits.length > 6 ? ` and ${handEdits.length - 6} more` : ""} is replaced. This
            cannot be undone.
          </p>
          <p className="mt-1 text-xs text-slate-400">
            <strong>Export JSON</strong> first if you want a copy to read them back from. It will not
            restore them automatically, but the text will still be there.
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirmRegenerate(false);
                void generate();
              }}
              disabled={generating}
              className="rounded-md bg-accent-solid px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              Regenerate anyway
            </button>
            <button
              type="button"
              onClick={() => setConfirmRegenerate(false)}
              className="rounded-md border border-white/15 px-3 py-1.5 text-xs font-semibold hover:border-accent"
            >
              Keep my edits
            </button>
            <a
              href={`/api/projects/${projectId}/export?format=json`}
              className="rounded-md border border-white/15 px-3 py-1.5 text-xs hover:border-accent"
            >
              Export JSON
            </a>
          </div>
        </section>
      ) : null}

      {storyboard?.fallbacks?.length ? (
        <section
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4"
          data-testid="storyboard-fallback"
        >
          <h2 className="text-sm font-semibold text-amber-200">
            {storyboard.fallbacks.some((f) => f.reason === "no_valid_response")
              ? "These scene cards were not written by the planning model"
              : "Some scene cards were not written by the planning model"}
          </h2>
          {storyboard.fallbacks.map((f) => (
            <p key={f.reason} className="mt-1 text-xs text-amber-200/90">
              {f.reason === "no_valid_response" ? (
                <>
                  The {f.agent} returned nothing usable, so the built-in builder filled every scene
                  card in from the story beats. They are structurally complete and will render, but
                  they are mechanical — the descriptions follow the beats rather than interpreting
                  them.
                </>
              ) : f.reason === "scene_count_short" ? (
                <>
                  The {f.agent} could not use the planning model&apos;s reply for some batches
                  {f.detail ? ` (${f.detail})` : ""}, so the built-in builder wrote those scenes from
                  the story beats; they will read as mechanical.
                </>
              ) : (
                <>
                  The {f.agent} returned more scene cards than this project has segments
                  {f.detail ? ` (${f.detail})` : ""}. The surplus was dropped, so the story may end
                  abruptly rather than resolving.
                </>
              )}
            </p>
          ))}
          <p className="mt-2 text-[11px] text-amber-200/70" data-testid="fallback-prompt-authorship">
            {promptAuthorshipSentence(
              record.executions,
              storyboard.scenes.map((scene) => scene.id),
            )}
          </p>
          {builderScenes.length ? (
            <p className="mt-2 text-xs text-amber-100" data-testid="storyboard-builder-scenes">
              Written by the builder:{" "}
              {builderScenes.map((scene, i) => (
                <span key={scene.id}>
                  {i ? ", " : ""}
                  <a href={`#scene-${scene.id}`} className="underline hover:text-white">
                    scene {scene.sceneNumber}
                  </a>
                </span>
              ))}
              . To have the planning model write them, open <em>Rewrite prompts for selected scenes</em>{" "}
              below, press <em>Pick the builder&apos;s scenes</em>, then <em>Rewrite cards</em>.
            </p>
          ) : null}
          <p className="mt-2 text-[11px] text-amber-200/70">
            The model answered, but not in a form that could be used, even when asked again. That is
            usually a one-off, so rewriting only the scenes above is quicker than regenerating
            everything. If it keeps happening with LM Studio or a hosted model, its answers may be
            cut short: raise <code>OPENAI_MAX_TOKENS</code>, but keep it below the context length the
            model was loaded with, since prompt and output share it.
          </p>
          <button
            type="button"
            onClick={requestGenerate}
            disabled={generating}
            className="mt-3 rounded-md bg-accent-solid px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
          >
            {generating ? "Regenerating…" : "Regenerate storyboard"}
          </button>
        </section>
      ) : null}

      <CreativePlansPanel
        record={record}
        projectId={projectId}
        busy={generating}
        onRegenerate={requestGenerate}
      />

      <TaskRecoveryPanel projectId={projectId} />

      <OrderImpactDialog
        open={pendingMove !== null}
        title={
          pendingMove
            ? `Move scene ${pendingMove.sceneNumber} ${pendingMove.direction}?`
            : "Move scene?"
        }
        confirmLabel="Move the scene"
        impact={pendingMove?.impact ?? null}
        busy={moving}
        rewritePrompts={moveRewrite}
        onRewritePromptsChange={setMoveRewrite}
        onConfirm={() => void confirmMove()}
        onCancel={() => setPendingMove(null)}
      />

      <InsertSceneDialog
        open={pendingInsert !== null}
        anchorSceneNumber={pendingInsert?.anchorSceneNumber ?? 1}
        side={pendingInsert?.side ?? "after"}
        impact={pendingInsert?.impact ?? null}
        busy={inserting}
        onSubmit={(card, options) => void confirmInsert(card, options)}
        onCancel={() => setPendingInsert(null)}
      />

      <DeleteSceneDialog
        open={pendingDelete !== null}
        sceneNumber={pendingDelete?.sceneNumber ?? 1}
        title={pendingDelete?.title ?? ""}
        impact={pendingDelete?.impact ?? null}
        hadMedia={pendingDelete?.hadMedia ?? false}
        cues={pendingDelete?.cues ?? 0}
        busy={deleting}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setPendingDelete(null)}
      />

      <NegativePromptRepair
        record={record}
        projectId={projectId}
        cast={cast}
        onRepaired={() => void load()}
      />

      <WardrobeCheck
        record={record}
        projectId={projectId}
        cast={cast}
        onApplied={() => void load()}
      />

      {llm?.enabled ? (
        <section className="rounded-lg border border-white/10 bg-panel/40 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
                Planning model ({llm.engine === "wangp" ? "WanGP engine" : "LM Studio"})
              </h2>
              <p className="mt-1 text-sm">
                {llm.engine === "wangp" && llm.state === "failed" ? (
                  <span className="text-red-300">Failed to load: {llm.detail}</span>
                ) : llm.engine === "wangp" && (llm.state === "starting" || llm.state === "loading") ? (
                  <span className="text-amber-300">Loading {llm.configuredModel}…</span>
                ) : !llm.reachable && llm.engine !== "wangp" ? (
                  <span className="text-slate-400">LM Studio is not responding.</span>
                ) : llm.loadedModels.length === 0 ? (
                  <span className="text-emerald-400">
                    Unloaded — the GPU is free for image and video generation.
                  </span>
                ) : (
                  <span className="text-amber-300">
                    Loaded: {llm.loadedModels.join(", ")}
                  </span>
                )}
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => void llmAction("load")}
                disabled={llmBusy !== null || (!llm.reachable && llm.engine !== "wangp")}
                className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
              >
                {llmBusy === "load" ? "Loading…" : "Load for planning"}
              </button>
              <button
                onClick={() => void llmAction("unload")}
                disabled={llmBusy !== null || (!llm.reachable && llm.engine !== "wangp")}
                className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
              >
                {llmBusy === "unload" ? "Unloading…" : "Unload to free GPU"}
              </button>
              <button
                onClick={() => void loadLlmStatus()}
                disabled={llmBusy !== null}
                className="rounded-md border border-white/10 px-3 py-2 text-sm hover:border-accent disabled:opacity-50"
              >
                Refresh
              </button>
            </div>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Planning and generation compete for the same GPU. Load the model to write or regenerate a
            storyboard, then unload it before generating media. Configured model:{" "}
            <code>{llm.configuredModel}</code>
            {llm.reachable && !llm.configuredModelLoaded && llm.loadedModels.length > 0
              ? " — note a different model is currently resident."
              : ""}
          </p>
        </section>
      ) : null}

      {storyboard ? (
        <>
          <section className="rounded-lg border border-white/10 bg-panel/40 p-4">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Logline</h2>
            <p className="mt-1">{storyboard.brief.logline}</p>
            <p className="mt-2 text-sm text-slate-400">{storyboard.brief.synopsis}</p>
          </section>

          <section className="rounded-lg border border-white/10 bg-panel/40 p-4">
            <h2
              id="generation-mode-heading"
              className="text-sm font-semibold uppercase tracking-wide text-slate-400"
            >
              Generation mode
            </h2>
            <div className="mt-2">
              <select
                aria-labelledby="generation-mode-heading"
                value={record.project.generationMode}
                onChange={(e) => void setGenerationMode(e.target.value as GenerationMode)}
                className="w-full rounded-md border border-white/10 bg-canvas px-3 py-2 text-sm outline-none focus:border-accent sm:max-w-md"
              >
                {GENERATION_MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {mode.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {GENERATION_MODE_DOCS[record.project.generationMode]}
            </p>
          </section>

          <section className="rounded-lg border border-white/10 bg-panel/40 p-4">
            <h2
              id="scene-continuity-heading"
              className="text-sm font-semibold uppercase tracking-wide text-slate-400"
            >
              Scene continuity
            </h2>
            <div className="mt-2">
              <select
                aria-labelledby="scene-continuity-heading"
                value={record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY}
                onChange={(e) => void setContinuity(e.target.value as SceneContinuityMode)}
                className="w-full rounded-md border border-white/10 bg-canvas px-3 py-2 text-sm outline-none focus:border-accent sm:max-w-md"
              >
                {SCENE_CONTINUITY_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              {
                SCENE_CONTINUITY_OPTIONS.find(
                  (o) => o.value === (record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY),
                )?.description
              }
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              Applies to scenes generated from now on. Scene 1 always renders its own frames, and any
              scene whose predecessor has not been generated yet falls back to a cut.
            </p>
            {videoFamily === "minimax_ref2va" &&
            (record.project.sceneContinuity ?? DEFAULT_SCENE_CONTINUITY) === "reuse_end_frame" ? (
              <p
                data-testid="continuity-ref2va-warning"
                className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
              >
                Reference mode has no positional first frame — the opening is whatever the clip
                prompt describes, so a carried-over frame only holds if the prompt opens on what
                that frame shows. Scenes are written that way, but it depends on the writing agent
                following it, and a scene card that describes a different opening can win. If a
                clip does not begin on the frame above it, rewrite that scene&apos;s prompts before
                reaching for <strong>Cut</strong> — cutting fixes it by removing the continuity you
                chose this setting for.
              </p>
            ) : null}
          </section>

          <section className="rounded-lg border border-white/10 bg-panel/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
                  Batch generation
                </h2>
                <p className="mt-1 text-sm text-slate-300">
                  {!stages.keyframes
                    ? "This project is set to plan only. Change the generation mode above to render media."
                    : queue?.active
                      ? queue.phase?.phase === "keyframes" || queue.phase?.phase === "face_swap"
                        ? `Running — ${keyframesDone} of ${queue.entries.length} scenes have keyframes`
                        : `Running — ${queue.entries.filter((e) => e.state === "completed").length} of ${queue.entries.length} done`
                      : queue?.entries.length
                        ? `Last run: ${queue.entries.filter((e) => e.state === "completed").length} completed, ${queue.entries.filter((e) => e.state === "failed").length} failed`
                        : stages.video
                          ? "Generates every scene in order, one at a time."
                          : "Generates start and end frames for every scene. No clips — the mode is keyframes only."}
                </p>
                {/*
                  A phase can run for an hour without a single scene chip
                  changing, which reads as a stalled job. This is the only signal
                  that work is happening.
                */}
                {queue?.phase ? (
                  <p className="mt-1 text-xs text-accent" data-testid="queue-phase">
                    {phaseLabel(queue.phase.phase, stages.video)} · {queue.phase.completed} of{" "}
                    {queue.phase.total}
                    {queue.phase.failed ? ` · ${queue.phase.failed} failed` : ""}
                    {queue.phase.phase === "keyframes" && stages.video
                      ? " — clips start once every keyframe is done"
                      : ""}
                  </p>
                ) : null}
                {clipOnlyCount > 0 ? (
                  <p className="mt-1 text-xs text-slate-400" data-testid="queue-clip-only">
                    {clipOnlyCount} scene{clipOnlyCount === 1 ? "" : "s"} already had keyframes, so
                    only the clip is being rendered. Any face swap or hand-edited frame is kept.
                  </p>
                ) : null}
                {framesOnlyCount > 0 ? (
                  <p className="mt-1 text-xs text-slate-400" data-testid="queue-frames-only">
                    Keyframes only for {framesOnlyCount} scene
                    {framesOnlyCount === 1 ? "" : "s"}.
                    {stages.video
                      ? " The clips are left for a second pass, so the frames can be judged first."
                      : " The attempts stop there."}
                  </p>
                ) : null}
                <AsyncStatus
                  testId="batch-status"
                  message={batchStatus}
                  busy={Boolean(queue?.active)}
                />
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => void generateAll(false)}
                  disabled={queueBusy || queue?.active || working || !stages.keyframes}
                  className="rounded-md bg-accent-solid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                >
                  {queue?.active ? "Generating…" : "Generate all media"}
                </button>
                <button
                  onClick={() => void generateAll(true)}
                  disabled={queueBusy || queue?.active || working || !stages.keyframes}
                  className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                >
                  Regenerate all
                </button>
                {stages.video ? (
                  <button
                    onClick={() => void regenerateVideo([])}
                    disabled={queueBusy || queue?.active || working}
                    title="Rebuild every clip from the keyframes already rendered. The frames are not touched."
                    className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                  >
                    Regenerate all video
                  </button>
                ) : null}
                {/* The mirror of the clip button. Offered in keyframes-only
                    projects too, where it is simply "do it again". */}
                <button
                  onClick={() => void regenerateKeyframes([])}
                  disabled={queueBusy || queue?.active || working || !stages.keyframes}
                  title="Re-render every scene's keyframes from its image prompts, and stop there. The clips are left alone."
                  className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                >
                  Regenerate all keyframes
                </button>
                {/* Not only inside the staleness warning: prompts also want
                    rewriting after editing scene cards or changing the cast,
                    and a control that appears only when something is wrong
                    cannot be found when nothing is. */}
                <button
                  onClick={() => void rewriteAllPrompts()}
                  disabled={busy || rewritingAll || working || queue?.active}
                  title="Re-run the two prompt agents over every scene card, against the models pinned now. Scene cards, the story and the shot list are untouched; prompt wording you typed by hand is replaced."
                  className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                >
                  {rewritingAll ? "Rewriting prompts…" : "Rewrite all prompts"}
                </button>
                {/* Changing the video model is the common half of that job, and
                    it is half the model calls. */}
                <button
                  onClick={() => void rewriteVideoPrompts()}
                  disabled={busy || rewritingAll || working || queue?.active}
                  title="Re-run only the video prompt agent over every scene card, against the video model pinned now. The start and end frame prompts are left as they are."
                  className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                >
                  {rewritingAll ? "Rewriting prompts…" : "Rewrite all video prompts"}
                </button>
                {/* And the other half, for a change to the keyframe rules. */}
                <button
                  onClick={() => void rewriteImagePrompts()}
                  data-testid="rewrite-image-prompts"
                  disabled={busy || rewritingAll || working || queue?.active}
                  title="Re-run only the image prompt agent over every scene card, against the image model pinned now. The clip prompts are left as they are."
                  className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                >
                  {rewritingAll ? "Rewriting prompts…" : "Rewrite all image prompts"}
                </button>
                {queue?.active ? (
                  <button
                    onClick={() => void cancelQueue()}
                    disabled={queueBusy}
                    className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
                  >
                    Cancel remaining
                  </button>
                ) : null}
              </div>
            </div>

            {cascadeNotice ? (
              <p
                data-testid="queue-cascade-notice"
                className="mt-3 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
              >
                {cascadeNotice}
              </p>
            ) : null}

            {storyboard.scenes.length > 0 ? (
              <BulkPromptTools
                projectId={projectId}
                scenes={storyboard.scenes}
                disabled={generating || rewritingAll || Boolean(remoteAgent) || Boolean(queue?.active) || queueBusy || Boolean(sceneBusy)}
                onSaved={setRecord}
                onBusyChange={setPromptToolsBusy}
              />
            ) : null}

            {storyboard.scenes.length > 0 ? (
              <SelectedScenePromptTools
                projectId={projectId}
                scenes={storyboard.scenes}
                builderSceneIds={builderScenes.map((scene) => scene.id)}
                rendersVideo={stages.video}
                disabled={busy || promptToolsBusy || Boolean(remoteAgent) || Boolean(queue?.active) || queueBusy || Boolean(sceneBusy)}
                rewriting={rewritingAll}
                onRewrite={(sceneIds, request) => rewritePrompts(sceneIds, request.passes, request.frames)}
                onSaved={setRecord}
                onBusyChange={setPromptToolsBusy}
              />
            ) : null}

            {storyboard.scenes.length > 0 ? (
              <SelectedSceneDialogueTools
                projectId={projectId}
                scenes={storyboard.scenes}
                rendersVideo={stages.video}
                disabled={busy || promptToolsBusy || Boolean(remoteAgent) || Boolean(queue?.active) || queueBusy || Boolean(sceneBusy)}
                onSaved={setRecord}
                onBusyChange={setPromptToolsBusy}
              />
            ) : null}

            <BoardAttention record={record} checks={sceneChecks.data?.status} />

            {storyboard.scenes.length > 0 && physicalChecksOn(record.project) ? (
              <PhysicsTools
                projectId={projectId}
                record={record}
                run={remoteRun}
                last={lastRun}
                onStarted={follow}
                onRenderKeyframes={stages.keyframes ? (ids) => void regenerateKeyframes(ids) : undefined}
                disabled={busy || rewritingAll || promptToolsBusy || Boolean(remoteAgent) || Boolean(queue?.active) || queueBusy || Boolean(sceneBusy) || Boolean(sceneChecks.data?.progress.active)}
              />
            ) : null}

            {storyboard.scenes.length > 0 ? (
              <SceneCheckTools
                scenes={storyboard.scenes}
                checks={sceneChecks}
                defaultDepth={record.project.sceneCheckDepth ?? "quick"}
                renderActive={Boolean(queue?.active)}
              />
            ) : null}

            {storyboard.scenes.length > 0 ? (
              <SceneCheckFixAll
                scenes={storyboard.scenes}
                checks={sceneChecks}
                rendersKeyframes={stages.keyframes}
                checksAutomatically={keyframeCheckMode(record.project, record.conceptContract) !== "off"}
                renderActive={Boolean(queue?.active)}
              />
            ) : null}

            {stages.video && storyboard.scenes.length > 0 ? (
              <details className="mt-3 rounded-md border border-white/10 bg-black/20">
                <summary className="cursor-pointer px-3 py-2 text-xs text-slate-400 hover:text-slate-200">
                  Regenerate video for selected scenes
                </summary>
                <div className="space-y-2 px-3 pb-3">
                  <p className="text-xs text-slate-500">
                    Rebuilds only the clip, reusing each scene&apos;s existing keyframes — for when
                    a video prompt or a motion LoRA changed but the frames are fine.
                  </p>
                  <ScenePicker
                    scenes={storyboard.scenes}
                    picked={videoPicks}
                    onChange={setVideoPicks}
                    testId="video-scene-picker"
                  />
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      onClick={() =>
                        void (checkFirst === "off"
                          ? regenerateVideo(videoPicks)
                          : sceneChecks.run(videoPicks, checkFirst, "video"))
                      }
                      disabled={queueBusy || queue?.active || working || videoPicks.length === 0}
                      className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50"
                    >
                      {checkFirst === "off" ? "Regenerate" : "Check, then regenerate"} {videoPicks.length} clip{videoPicks.length === 1 ? "" : "s"}
                    </button>
                    <CheckFirstControl value={checkFirst} onChange={setCheckFirstChoice} testId="video-check-first" />
                  </div>
                </div>
              </details>
            ) : null}

            {stages.keyframes && storyboard.scenes.length > 0 ? (
              <details className="mt-3 rounded-md border border-white/10 bg-black/20">
                <summary className="cursor-pointer px-3 py-2 text-xs text-slate-400 hover:text-slate-200">
                  New seeds for selected scenes
                </summary>
                <div className="space-y-2 px-3 pb-3">
                  <p className="text-xs text-slate-500">
                    Each scene&apos;s seed is pinned, so regenerating it with the same model, prompt,
                    steps and LoRAs gives back the same image. Take new seeds for a fresh attempt at
                    those scenes. You do not need to after changing the image model, prompt, steps
                    or LoRAs — any of those already changes the image.
                  </p>
                  <ScenePicker
                    scenes={storyboard.scenes}
                    picked={seedPicks}
                    onChange={setSeedPicks}
                    testId="seed-scene-picker"
                  />
                  <button
                    onClick={() => void newSceneSeeds(seedPicks)}
                    data-testid="new-seeds-selected"
                    disabled={seedsBusy || queue?.active || seedPicks.length === 0}
                    className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50"
                  >
                    {seedsBusy
                      ? "Taking new seeds…"
                      : `New seed${seedPicks.length === 1 ? "" : "s"} for ${seedPicks.length} scene${seedPicks.length === 1 ? "" : "s"}`}
                  </button>
                  {queue?.active ? (
                    <p className="text-[11px] text-slate-500">
                      Unavailable while a batch is running, since it is rendering from the current
                      seeds.
                    </p>
                  ) : null}
                </div>
              </details>
            ) : null}

            {seedNotice ? (
              <p
                data-testid="new-seeds-notice"
                className="mt-3 rounded-md border border-sky-500/25 bg-sky-500/5 px-3 py-2 text-xs text-sky-200/80"
              >
                {seedNotice}
              </p>
            ) : null}

            {stages.keyframes && storyboard.scenes.length > 0 ? (
              <details className="mt-3 rounded-md border border-white/10 bg-black/20">
                <summary className="cursor-pointer px-3 py-2 text-xs text-slate-400 hover:text-slate-200">
                  Regenerate keyframes for selected scenes
                </summary>
                <div className="space-y-2 px-3 pb-3">
                  <p className="text-xs text-slate-500">
                    Re-renders both frames for the scenes you pick and stops there — for when an
                    image prompt, a seed or an image LoRA changed. Every other scene is left
                    untouched, including its frames and its clip.
                  </p>
                  {stages.video ? (
                    <p className="text-xs text-slate-500">
                      The new attempts deliberately carry no clip, so you can look at the frames
                      before paying for one. <strong>Generate all media</strong> afterwards renders
                      the missing clips and nothing else.
                    </p>
                  ) : null}
                  <ScenePicker
                    scenes={storyboard.scenes}
                    picked={keyframePicks}
                    onChange={setKeyframePicks}
                    testId="keyframe-scene-picker"
                  />
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      onClick={() =>
                        void (checkFirst === "off"
                          ? regenerateKeyframes(keyframePicks)
                          : sceneChecks.run(keyframePicks, checkFirst, "keyframes"))
                      }
                      data-testid="regenerate-selected-keyframes"
                      disabled={queueBusy || queue?.active || working || keyframePicks.length === 0}
                      className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50"
                    >
                      {checkFirst === "off" ? "Regenerate" : "Check, then regenerate"} {keyframePicks.length} scene
                      {keyframePicks.length === 1 ? "" : "s"}&apos; keyframes
                    </button>
                    <CheckFirstControl value={checkFirst} onChange={setCheckFirstChoice} testId="keyframe-check-first" />
                  </div>
                </div>
              </details>
            ) : null}

            {storyboard.scenes.length > 0 ? (
              <CheckedRerunNotice
                checks={sceneChecks}
                scenes={storyboard.scenes}
                onRenderAnyway={(scope, sceneIds) =>
                  void (scope === "keyframes" ? regenerateKeyframes(sceneIds) : regenerateVideo(sceneIds))
                }
              />
            ) : null}

            {activeRender ? (
              <div className="mt-3">
                <ActiveRenderPanel render={activeRender} />
              </div>
            ) : null}

            {queue?.entries.length ? (
              <ul className="mt-3 flex flex-wrap gap-2">
                {queue.entries.map((entry) => (
                  <li
                    key={entry.sceneId}
                    title={entry.error ?? entry.state}
                    className={`rounded-md border text-xs hover:bg-white/5 ${
                      entry.state === "completed"
                        ? "border-emerald-500/40 text-emerald-300"
                        : entry.state === "running"
                          ? "border-accent text-accent"
                          : entry.state === "failed"
                            ? "border-red-500/40 text-red-300"
                            : entry.state === "cancelled"
                              ? "border-white/10 text-slate-500"
                              : "border-white/10 text-slate-400"
                    }`}
                  >
                    <a href={`#scene-${entry.sceneId}`} className="block px-2 py-1">
                      Scene {entry.sceneNumber} ·{" "}
                      {entry.state === "running" && activeRender?.sceneId === entry.sceneId
                        ? renderChipLabel(activeRender)
                        : chipLabel(entry, stages.video)}
                      {entry.attempts > 1 ? ` · try ${entry.attempts}` : ""}
                    </a>
                  </li>
                ))}
              </ul>
            ) : null}

            {/* A tooltip is where an error goes to be missed; the whole point of
                a failure is that it has to be read. */}
            {queue?.entries.some((entry) => entry.state === "failed" && entry.error) ? (
              <ul data-testid="queue-failures" className="mt-3 space-y-2">
                {queue.entries
                  .filter((entry) => entry.state === "failed" && entry.error)
                  .map((entry) => (
                    <li
                      key={`${entry.sceneId}-error`}
                      className="rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200"
                    >
                      <strong>Scene {entry.sceneNumber} failed.</strong> {entry.error}
                    </li>
                  ))}
              </ul>
            ) : null}

            <p className="mt-2 text-[11px] text-slate-500">
              Scenes run one at a time because WanGP generates one job at a time, and because the
              continuity modes need the previous scene finished before the next starts. Generation
              continues server-side if you close this page. A scene that fails does not stop the
              rest, and transient GPU faults are retried automatically.
            </p>
            {llm?.reachable && llm.loadedModels.length > 0 ? (
              <p className="mt-1 text-[11px] text-amber-300/90">
                The planning model is currently holding the GPU. Starting a batch will unload it
                first, because a local LLM and the image/video models cannot share one card.
              </p>
            ) : null}
          </section>

          <section className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-lg font-semibold">Scenes</h2>
              <button type="button" onClick={() => setAllSceneCards(true)} className="rounded-md border border-white/10 px-2.5 py-1 text-xs text-slate-300 hover:border-accent">
                Open all
              </button>
              <button type="button" onClick={() => setAllSceneCards(false)} className="rounded-md border border-white/10 px-2.5 py-1 text-xs text-slate-300 hover:border-accent">
                Close all
              </button>
            </div>
            {storyboard.scenes.map((scene, index) => {
              const attempts = record.attempts?.[scene.id] ?? [];
              const latest = attempts[attempts.length - 1];
              // Generation reads the approved attempt; the card shows the newest
              // one so a fresh render can be judged. When they differ, the
              // frames on screen are not the frames being used.
              const approved = [...attempts].reverse().find((a) => a.approved);
              const superseded =
                approved && latest && approved.id !== latest.id ? approved.attemptNumber : undefined;
              // Only the immediate predecessor can be copied from: an inheriting
              // scene in between means there is no adjacent selection to carry.
              const previousScene = index > 0 ? storyboard.scenes[index - 1] : undefined;
              // Which scene, if any, is actually showing this one's end frame as
              // its start frame. Read off the attempts rather than inferred from
              // the continuity setting, which says what would happen on a fresh
              // render and not what the scene after this one is holding now.
              const nextScene = storyboard.scenes[index + 1];
              const nextLatest = nextScene
                ? (record.attempts?.[nextScene.id] ?? []).at(-1)
                : undefined;
              const endFrameCarriedToScene =
                latest?.endImagePath &&
                nextLatest?.startImageInherited &&
                nextLatest.startImagePath === latest.endImagePath
                  ? nextScene!.sceneNumber
                  : undefined;
              // Mirrors what generation does: resolve the scene's effective LoRAs,
              // then collect only the trigger words each one will contribute — a
              // multi-concept LoRA contributes nothing until a trigger is chosen.
              const triggerWordsFor = (kind: "image" | "video") => {
                const catalog = loraCatalogs[kind];
                if (!catalog?.supported) return [];
                const selected = resolveSceneLoras(record.project, scene.id, kind);
                const byName = new Map(catalog.loras.map((l) => [l.name.toLocaleLowerCase(), l]));
                return [
                  ...new Set(
                    selected.flatMap((s) =>
                      effectiveTriggerWords(
                        s.triggerWords,
                        byName.get(s.name.toLocaleLowerCase())?.triggerWords ?? [],
                      ),
                    ),
                  ),
                ];
              };
              return (
                <SceneCard
                  key={scene.id}
                  scene={scene}
                  attempt={latest}
                  supersededBy={superseded}
                  media={media}
                  busy={sceneBusy === scene.id || working}
                  onGenerate={stages.keyframes ? () => generateSceneMedia(scene.id) : undefined}
                  onApprove={latest ? () => approveScene(scene.id, latest.id) : undefined}
                  projectId={projectId}
                  loraOverride={record.project.sceneLoras?.[scene.id]}
                  previousLoraOverride={
                    previousScene ? record.project.sceneLoras?.[previousScene.id] : undefined
                  }
                  storyboardLoras={record.project.loras}
                  onLoraSave={(next) => void saveSceneLoras(scene.id, next)}
                  triggerWords={{ image: triggerWordsFor("image"), video: triggerWordsFor("video") }}
                  videoFamily={videoFamily}
                  rendersVideo={stages.video}
                  onFeedbackBusyChange={setPromptToolsBusy}
                  promptExecution={latestExecution(record.executions, `${scene.id}.image_prompt`)}
                  promptNotes={promptNotes(record.executions, scene)}
                  previewWarnings={record.previews?.[scene.id]?.promptWarnings}
                  preview={record.previews?.[scene.id]}
                  activeRender={activeRender?.sceneId === scene.id ? activeRender : undefined}
                  onPromptsSaved={(next) => setRecord(next)}
                  isFirst={index === 0}
                  isLast={index === storyboard.scenes.length - 1}
                  queueActive={Boolean(queue?.active)}
                  onMoveScene={(direction) =>
                    void startMove(scene.id, scene.sceneNumber, direction)
                  }
                  onInsertScene={(side) =>
                    void startInsert(scene.id, scene.sceneNumber, side)
                  }
                  onDeleteScene={() =>
                    void startDelete(scene.id, scene.sceneNumber, scene.title)
                  }
                  canDelete={storyboard.scenes.length > 1}
                  orderNotice={orderNotices[scene.id]}
                  builderWritten={builderSceneIds.has(scene.id)}
                  attention={sceneAttention(record, scene, sceneChecks.data?.status)}
                  onRemoveRenderDetails={(file) => void removeRenderDetails(scene.id, file)}
                  cast={cast}
                  wardrobeChanges={record.project.wardrobeChanges?.[scene.id]}
                  tracksState={physicalChecksOn(record.project)}
                  physicalState={record.sceneStates?.[scene.id]}
                  continuousTake={continuity !== "cut"}
                  onGenerateKeyframe={
                    stages.keyframes
                      ? (purpose) => void generateSceneKeyframe(scene.id, purpose)
                      : undefined
                  }
                  onClearPreviews={() => void clearScenePreviews(scene.id)}
                  onAdoptPreview={
                    stages.keyframes
                      ? (purpose) => void adoptScenePreview(scene.id, purpose)
                      : undefined
                  }
                  seed={record.project.sceneSeeds?.[scene.id]}
                  onNewSeed={() => void newSceneSeed(scene.id)}
                  onFaceVisibleChange={(next) => void setFaceVisible(scene.id, next)}
                  endFrameReference={
                    continuity === "reuse_end_frame" &&
                    record.project.endFrameReferences !== false
                      ? record.project.sceneEndFrameRefs?.[scene.id] !== false
                      : undefined
                  }
                  onEndFrameReferenceChange={(next) =>
                    void setEndFrameReference(scene.id, next)
                  }
                  onSwapFace={
                    stages.keyframes ? (purpose) => void swapSceneFace(scene.id, purpose) : undefined
                  }
                  onRevertFace={
                    stages.keyframes
                      ? (purpose) => void revertSceneFace(scene.id, purpose)
                      : undefined
                  }
                  onImportFrame={
                    stages.keyframes
                      ? (purpose, file) => void importSceneFrame(scene.id, purpose, file)
                      : undefined
                  }
                  openingFrame={record.project.openingFrame}
                  openingFrameUrl={
                    record.project.openingFrame
                      ? // The asset id is fixed, so a replacement would otherwise show the
                        // browser's cached copy of the frame it replaced.
                        `/api/projects/${projectId}/media/opening-frame?v=${encodeURIComponent(record.project.openingFrame.path)}`
                      : undefined
                  }
                  openingFrameCropped={openingFrameCropped}
                  aspectRatio={record.project.aspectRatio}
                  openingFramePending={openingFramePending}
                  openingFrameError={openingFrameError}
                  onPinOpeningFrame={
                    stages.keyframes
                      ? (file, faceSwap) => void setOpeningFrame(file, faceSwap)
                      : undefined
                  }
                  onUnpinOpeningFrame={() => void setOpeningFrame(null)}
                  endFrameCarriedToScene={endFrameCarriedToScene}
                  physicsPanel={physicalChecksOn(record.project) ? (
                    <PhysicsPanel
                      projectId={projectId}
                      project={record.project}
                      scene={scene}
                      scenes={storyboard.scenes}
                      reviews={record.poseReviews}
                      fixes={record.poseFixes}
                      busy={busy || rewritingAll || promptToolsBusy || Boolean(remoteAgent) || Boolean(queue?.active) || queueBusy || Boolean(sceneBusy) || Boolean(sceneChecks.data?.progress.active)}
                      onSaved={setRecord}
                      onBusyChange={setPromptToolsBusy}
                    />
                  ) : undefined}
                  checkPanel={
                    <SceneCheckPanel
                      projectId={projectId}
                      sceneId={scene.id}
                      checks={sceneChecks.data?.checks[scene.id]}
                      status={sceneChecks.data?.status[scene.id]}
                      running={(() => {
                        const entry = sceneChecks.data?.progress.entries.find((candidate) =>
                          candidate.sceneId === scene.id &&
                          (candidate.state === "pending" || candidate.state === "running"));
                        return entry ? { depth: entry.depth, state: entry.state as "pending" | "running" } : undefined;
                      })()}
                      busy={sceneBusy === scene.id || working || sceneChecks.data?.fixRun?.state === "fixing"}
                      physical={record.project.physicalChecks !== "on" ? "off" : physicalChecksOn(record.project) ? "on" : "style"}
                      onRun={(depth) => void sceneChecks.run([scene.id], depth)}
                      onAccept={(depth, findingId, accepted) =>
                        void sceneChecks.accept(scene.id, depth, findingId, accepted)
                      }
                      onApplied={(next) => setRecord(next)}
                    />
                  }
                />
              );
            })}
          </section>
        </>
      ) : (
        <p className="text-sm text-slate-400">
          No storyboard yet. Generate one to plan {project.segmentCount} scenes.
        </p>
      )}
    </div>
  );
}
