"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import {
  CLIP_TRIM_STEP_SECONDS,
  MAX_CLIP_TRIM_SECONDS,
  snapTrimSeconds,
  type ClipTrim,
  type SceneTrim,
} from "@/lib/schemas/assembly";
import {
  NO_TRIM,
  edgeFreezes,
  effectiveTrim,
  isTrimmed,
  resolveSceneTrim,
  sceneTrimApplies,
  trimmedSeconds,
} from "@/lib/media/clip-trim";
import { trimTargetAttempt } from "@/lib/media/assembly";
import { encodeMediaRef, mediaUrl } from "@/lib/media/ref-codec";
import type { SceneFreezeReport } from "@/lib/services/assembly-service";

type Sensitivity = "strict" | "normal" | "loose";

const SENSITIVITY_LABELS: Record<Sensitivity, string> = {
  strict: "Strict — only near-frozen frames",
  normal: "Normal",
  loose: "Loose — also very slow movement",
};

/** Seconds for display: at most two decimals, no trailing zeros. */
export function formatSeconds(value: number): string {
  return `${Number(value.toFixed(2))}s`;
}

function sameTrim(a: ClipTrim | undefined, b: ClipTrim | undefined): boolean {
  return (a?.startSeconds ?? 0) === (b?.startSeconds ?? 0) && (a?.endSeconds ?? 0) === (b?.endSeconds ?? 0);
}

function sameSceneTrims(
  a: Record<string, SceneTrim> | undefined,
  b: Record<string, SceneTrim> | undefined,
): boolean {
  const left = a ?? {};
  const right = b ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!(key in left) || !(key in right)) return false;
    if (!sameTrim(left[key], right[key])) return false;
    if (left[key]?.attemptId !== right[key]?.attemptId) return false;
  }
  return true;
}

/** A start/end pair of 0–1s sliders. */
function TrimSliders({
  value,
  onChange,
  disabled,
  labelPrefix,
}: {
  value: ClipTrim;
  onChange: (next: ClipTrim) => void;
  disabled?: boolean;
  labelPrefix: string;
}) {
  const id = useId();
  const slider = (key: keyof ClipTrim, label: string) => (
    <label className="flex items-center gap-2 text-xs text-slate-300" htmlFor={`${id}-${key}`}>
      <span className="w-20 shrink-0">{label}</span>
      <input
        id={`${id}-${key}`}
        type="range"
        min={0}
        max={MAX_CLIP_TRIM_SECONDS}
        step={CLIP_TRIM_STEP_SECONDS}
        value={value[key]}
        disabled={disabled}
        aria-label={`${labelPrefix} ${label.toLowerCase()}`}
        aria-valuetext={formatSeconds(value[key])}
        onChange={(e) => onChange({ ...value, [key]: snapTrimSeconds(Number(e.target.value)) })}
        className="w-40"
      />
      <span className="w-12 tabular-nums text-slate-400">{formatSeconds(value[key])}</span>
    </label>
  );
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1">
      {slider("startSeconds", "Trim start")}
      {slider("endSeconds", "Trim end")}
    </div>
  );
}

/**
 * A scene clip that plays only the window assembly will keep.
 *
 * Checked every animation frame rather than on `timeupdate`, which fires only
 * about four times a second — too coarse to judge a quarter-second trim.
 */
function TrimmedClipPreview({
  src,
  plannedSeconds,
  trim,
}: {
  src: string;
  plannedSeconds: number;
  trim: ClipTrim;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const frame = useRef<number | null>(null);
  const [fileSeconds, setFileSeconds] = useState<number | null>(null);

  const usable = fileSeconds == null ? plannedSeconds : Math.min(plannedSeconds, fileSeconds);
  const applied = effectiveTrim(usable, trim);
  const windowStart = applied.startSeconds;
  const windowEnd = usable - applied.endSeconds;

  const stopWatching = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);

  useEffect(() => stopWatching, [stopWatching]);

  const startWatching = (video: HTMLVideoElement) => {
    stopWatching();
    const tick = () => {
      if (video.currentTime >= windowEnd) {
        video.pause();
        video.currentTime = windowEnd;
        frame.current = null;
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  const playWindow = () => {
    const video = ref.current;
    if (!video) return;
    video.currentTime = windowStart;
    void video.play().catch(() => undefined);
  };

  return (
    <div className="mt-2 space-y-1" data-testid="trim-preview">
      <video
        ref={ref}
        src={src}
        controls
        preload="metadata"
        className="w-full max-w-md rounded-md border border-white/10 bg-black"
        onLoadedMetadata={(e) => {
          const duration = e.currentTarget.duration;
          if (Number.isFinite(duration)) setFileSeconds(duration);
          e.currentTarget.currentTime = windowStart;
        }}
        onPlay={(e) => {
          const video = e.currentTarget;
          if (video.currentTime < windowStart || video.currentTime >= windowEnd) {
            video.currentTime = windowStart;
          }
          startWatching(video);
        }}
        onPause={stopWatching}
      />
      <div className="flex items-center gap-3 text-xs text-slate-500">
        <button
          type="button"
          onClick={playWindow}
          className="rounded-md border border-white/10 px-2 py-1 text-slate-200 hover:border-accent"
        >
          Play trimmed clip
        </button>
        <span>
          Plays {formatSeconds(windowStart)} to {formatSeconds(windowEnd)}
        </span>
      </div>
    </div>
  );
}

function freezeSummary(report: SceneFreezeReport): string {
  if (report.error) return report.error;
  const { head, tail } = edgeFreezes(report.freezes, report.usableSeconds);
  const parts: string[] = [];
  if (head) parts.push(`held ${formatSeconds(head.startSeconds)}–${formatSeconds(head.endSeconds)} at the start`);
  if (tail && tail !== head) {
    parts.push(`held ${formatSeconds(tail.startSeconds)}–${formatSeconds(Math.min(tail.endSeconds, report.usableSeconds))} at the end`);
  }
  if (!parts.length) return "No held frames at either end.";
  const s = report.suggestion;
  return `Detected: ${parts.join("; ")}. Suggested trim: start ${formatSeconds(s.startSeconds)}, end ${formatSeconds(s.endSeconds)}.`;
}

/**
 * Head/tail clip trims for the cut, project-wide or per scene, with a freeze
 * scan that suggests them and a preview of what each scene will keep.
 */
export function ClipTrimPanel({
  projectId,
  record,
  disabled = false,
  onSaved,
}: {
  projectId: string;
  record: ProjectRecord;
  disabled?: boolean;
  onSaved: (record: ProjectRecord) => void;
}) {
  const project = record.project;

  const scenes = useMemo(
    () =>
      (record.storyboard?.scenes ?? []).map((scene) => ({
        scene,
        target: trimTargetAttempt(record, scene.id),
        plannedSeconds: scene.trimAtEndSeconds ?? scene.targetDurationSeconds,
      })),
    [record],
  );
  const withClips = scenes.flatMap((s) => (s.target ? [{ ...s, target: s.target }] : []));

  /** Saved scene trims that still apply: those set on each scene's current take. */
  const savedSceneTrims = useMemo(() => {
    const kept: Record<string, SceneTrim> = {};
    for (const { scene, target } of scenes) {
      const trim = project.sceneTrims?.[scene.id];
      if (trim && sceneTrimApplies(trim, target?.attempt.id)) kept[scene.id] = trim;
    }
    return kept;
  }, [scenes, project.sceneTrims]);

  const [projectTrim, setProjectTrim] = useState<ClipTrim>(project.clipTrim ?? NO_TRIM);
  const [sceneTrims, setSceneTrims] = useState<Record<string, SceneTrim>>(savedSceneTrims);
  const [loudness, setLoudness] = useState(Boolean(project.loudnessNormalize));
  const [sensitivity, setSensitivity] = useState<Sensitivity>("normal");
  const [reports, setReports] = useState<Record<string, SceneFreezeReport>>({});
  const [previewing, setPreviewing] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<"save" | "detect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const dirty =
    !sameTrim(projectTrim, project.clipTrim) ||
    !sameSceneTrims(sceneTrims, savedSceneTrims) ||
    loudness !== Boolean(project.loudnessNormalize);

  const draftSettings = { clipTrim: projectTrim, sceneTrims };
  const locked = disabled || busy !== null;

  const save = async () => {
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/assembly-settings`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          clipTrim: isTrimmed(projectTrim) ? projectTrim : null,
          sceneTrims,
          loudnessNormalize: loudness,
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? "Failed to save trims");
      }
      onSaved((await res.json()) as ProjectRecord);
      setNotice("Saved. Trims apply the next time you assemble.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save trims");
    } finally {
      setBusy(null);
    }
  };

  const detect = async () => {
    setBusy("detect");
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/clip-freezes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ sensitivity }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        reports?: SceneFreezeReport[];
      };
      if (!res.ok) throw new Error(data.error ?? "Paused-frame detection failed");
      const list = data.reports ?? [];
      setReports(Object.fromEntries(list.map((r) => [r.sceneId, r])));
      const suggested = list.filter((r) => !r.error && isTrimmed(r.suggestion)).length;
      setNotice(
        suggested
          ? `Found held frames in ${suggested} of ${list.length} clips. Review the suggestions below.`
          : `No held frames found at the ends of ${list.length} clips.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Paused-frame detection failed");
    } finally {
      setBusy(null);
    }
  };

  const applySuggestion = (sceneId: string) => {
    const report = reports[sceneId];
    if (!report) return;
    setSceneTrims((current) => ({
      ...current,
      [sceneId]: { ...report.suggestion, attemptId: report.attemptId },
    }));
  };

  const suggestions = Object.values(reports).filter((r) => !r.error && isTrimmed(r.suggestion));
  const applyAll = () => {
    setSceneTrims((current) => {
      const next = { ...current };
      for (const report of suggestions) {
        next[report.sceneId] = { ...report.suggestion, attemptId: report.attemptId };
      }
      return next;
    });
  };

  const setMode = (sceneId: string, attemptId: string, custom: boolean) => {
    setSceneTrims((current) => {
      const next = { ...current };
      if (custom) {
        next[sceneId] = next[sceneId] ?? { ...(isTrimmed(projectTrim) ? projectTrim : NO_TRIM), attemptId };
      } else {
        delete next[sceneId];
      }
      return next;
    });
  };

  return (
    <section data-testid="clip-trim-panel" className="space-y-4 rounded-lg border border-white/10 bg-panel/40 p-4">
      <div>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Clip trims</h2>
        <p className="mt-1 text-xs text-slate-500">
          Cut up to {MAX_CLIP_TRIM_SECONDS}s from the start or end of each clip — where a generated
          clip holds still for a beat — so the scenes play as one continuous action. A scene&apos;s
          own trim replaces the project trim, for that take only: re-rendering the scene resets it.
          Trims apply the next time you assemble.
        </p>
      </div>

      <div className="space-y-1">
        <span className="text-xs font-semibold text-slate-300">Every scene</span>
        <TrimSliders
          value={projectTrim}
          onChange={setProjectTrim}
          disabled={locked}
          labelPrefix="Project"
        />
      </div>

      <label className="flex items-center gap-2 text-xs text-slate-300">
        <input
          type="checkbox"
          checked={loudness}
          disabled={locked}
          onChange={(e) => setLoudness(e.target.checked)}
        />
        Normalize loudness (−14 LUFS, the streaming-platform level). Applies when the cut has audio.
      </label>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs text-slate-300">
          Sensitivity
          <select
            value={sensitivity}
            disabled={locked}
            onChange={(e) => setSensitivity(e.target.value as Sensitivity)}
            className="rounded-md border border-white/10 bg-panel px-2 py-1 text-xs"
          >
            {(Object.keys(SENSITIVITY_LABELS) as Sensitivity[]).map((key) => (
              <option key={key} value={key}>
                {SENSITIVITY_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void detect()}
          disabled={locked || withClips.length === 0}
          data-testid="detect-freezes-button"
          className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50"
        >
          {busy === "detect" ? "Scanning clips…" : "Detect paused frames"}
        </button>
        {suggestions.length > 0 && (
          <button
            type="button"
            onClick={applyAll}
            disabled={locked}
            data-testid="apply-all-suggestions"
            className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50"
          >
            Apply all suggestions ({suggestions.length})
          </button>
        )}
      </div>

      {withClips.length === 0 ? (
        <p className="text-xs text-slate-500">No scene has a rendered clip yet.</p>
      ) : (
        <ul className="space-y-2">
          {withClips.map(({ scene, target, plannedSeconds }) => {
            const custom = scene.id in sceneTrims;
            const resolved = resolveSceneTrim(draftSettings, scene.id, target.attempt.id);
            const kept = trimmedSeconds(plannedSeconds, resolved);
            const report = reports[scene.id];
            const storedTrim = project.sceneTrims?.[scene.id];
            const reset = Boolean(storedTrim) && !sceneTrimApplies(storedTrim, target.attempt.id) && !custom;
            const src = mediaUrl(
              projectId,
              encodeMediaRef({ kind: "scene", sceneId: scene.id, attemptId: target.attempt.id, role: "video" }),
            );
            return (
              <li
                key={scene.id}
                data-testid="scene-trim-row"
                className="rounded-md border border-white/10 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="truncate">
                    Scene {scene.sceneNumber} — {scene.title}
                    {!target.approved && (
                      <span className="ml-2 text-xs text-slate-500">(latest take, not approved yet)</span>
                    )}
                  </span>
                  <span className="text-xs tabular-nums text-slate-400" data-testid="scene-trim-kept">
                    {formatSeconds(plannedSeconds)} → {formatSeconds(kept)}
                  </span>
                </div>

                <div className="mt-1 flex flex-wrap gap-4 text-xs text-slate-300">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name={`trim-mode-${scene.id}`}
                      checked={!custom}
                      disabled={locked}
                      onChange={() => setMode(scene.id, target.attempt.id, false)}
                    />
                    Use project trim
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="radio"
                      name={`trim-mode-${scene.id}`}
                      checked={custom}
                      disabled={locked}
                      onChange={() => setMode(scene.id, target.attempt.id, true)}
                    />
                    Trim this scene
                  </label>
                  <button
                    type="button"
                    onClick={() => setPreviewing((p) => ({ ...p, [scene.id]: !p[scene.id] }))}
                    className="text-slate-400 underline-offset-2 hover:text-accent hover:underline"
                  >
                    {previewing[scene.id] ? "Hide preview" : "Preview"}
                  </button>
                </div>

                {reset && (
                  <p className="mt-1 text-xs text-slate-500" data-testid="scene-trim-reset">
                    This scene&apos;s own trim was set on an earlier take, so it was reset when this
                    take rendered.
                  </p>
                )}

                {custom && (
                  <div className="mt-2">
                    <TrimSliders
                      value={sceneTrims[scene.id]!}
                      onChange={(next) =>
                        setSceneTrims((current) => ({
                          ...current,
                          [scene.id]: { ...next, attemptId: target.attempt.id },
                        }))
                      }
                      disabled={locked}
                      labelPrefix={`Scene ${scene.sceneNumber}`}
                    />
                  </div>
                )}

                {report && (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-400" data-testid="freeze-report">
                    <span>{freezeSummary(report)}</span>
                    {!report.error && isTrimmed(report.suggestion) && !sameTrim(sceneTrims[scene.id], report.suggestion) && (
                      <button
                        type="button"
                        onClick={() => applySuggestion(scene.id)}
                        disabled={locked}
                        className="rounded-md border border-white/10 px-2 py-0.5 text-slate-200 hover:border-accent disabled:opacity-50"
                      >
                        Apply suggestion
                      </button>
                    )}
                  </div>
                )}

                {previewing[scene.id] && (
                  <TrimmedClipPreview src={src} plannedSeconds={plannedSeconds} trim={resolved} />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {notice && (
        <p role="status" className="text-xs text-slate-400" data-testid="clip-trim-notice">
          {notice}
        </p>
      )}

      <button
        type="button"
        onClick={() => void save()}
        disabled={locked || !dirty}
        data-testid="save-trims-button"
        className="rounded-md border border-white/15 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-accent disabled:opacity-50"
      >
        {busy === "save" ? "Saving…" : "Save trims"}
      </button>
    </section>
  );
}
