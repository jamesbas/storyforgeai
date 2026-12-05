"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { MediaDescriptor } from "@/lib/media/refs";
import { generationStages } from "@/lib/types";
import {
  assemblyReadiness,
  bulkApprovableScenes,
  trimsChangedSinceAssembly,
  type MissingApproval,
  type MissingApprovalReason,
} from "@/lib/media/assembly";
import type { BulkApprovalResult } from "@/lib/services/media-service";
import { useLoadEffect } from "@/components/shared/use-load-effect";
import { AsyncStatus } from "@/components/shared/async-status";
import { AudioCuePanel } from "@/components/assembly/audio-cue-panel";
import { ClipTrimPanel, formatSeconds } from "@/components/assembly/clip-trim-panel";

type ExportDescriptor = { name: string; url: string; available: boolean };

const MISSING_REASON_LABEL: Record<MissingApprovalReason, string> = {
  no_attempt: "No media generated yet",
  no_approved_attempt: "Awaiting approval",
  approved_attempt_missing_video: "Approved attempt has no video",
};

export function AssemblyView({ projectId }: { projectId: string }) {
  const [record, setRecord] = useState<ProjectRecord | null>(null);
  const [exportsList, setExportsList] = useState<ExportDescriptor[]>([]);
  const [media, setMedia] = useState<MediaDescriptor[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<MissingApproval[] | null>(null);
  const [approved, setApproved] = useState<BulkApprovalResult | null>(null);
  const [deepy, setDeepy] = useState<string | null>(null);

  const load = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const [rec, exp, med] = await Promise.all([
        fetch(`/api/projects/${projectId}`).then((r) => (r.ok ? (r.json() as Promise<ProjectRecord>) : null)),
        fetch(`/api/projects/${projectId}/exports`).then((r) =>
          r.ok ? (r.json() as Promise<{ exports: ExportDescriptor[] }>) : { exports: [] },
        ),
        fetch(`/api/projects/${projectId}/media`).then((r) =>
          r.ok ? (r.json() as Promise<{ media: MediaDescriptor[] }>) : { media: [] },
        ),
      ]);
      if (!isCurrent()) return;
      if (rec) setRecord(rec);
      setExportsList(exp.exports);
      setMedia(med.media);
    },
    [projectId],
  );

  useLoadEffect(load);

  const assemble = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/assemble`, { method: "POST" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as {
          error?: string;
          details?: { missingApprovals?: MissingApproval[] };
        };
        // Keep the server's complete list; it outlives this failed request.
        if (res.status === 409 && data.details?.missingApprovals) {
          setConflict(data.details.missingApprovals);
        }
        throw new Error(data.error ?? "Failed to assemble");
      }
      setConflict(null);
      setRecord((await res.json()) as ProjectRecord);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }, [projectId, load]);

  const approveAll = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/approve-all`, { method: "POST" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? "Failed to approve scenes");
      }
      const data = (await res.json()) as { record: ProjectRecord; result: BulkApprovalResult };
      // The server's own count, not the button's optimism: a scene with no
      // rendered take cannot be approved and is reported rather than assumed.
      setApproved(data.result);
      setConflict(null);
      setRecord(data.record);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed");
    } finally {
      setBusy(false);
    }
  }, [projectId, load]);

  const askDeepy = useCallback(
    async (sceneId: string, target: string) => {
      const res = await fetch(`/api/projects/${projectId}/scenes/${sceneId}/deepy`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "inspect_video_frame", target }),
      });
      if (res.ok) {
        const data = (await res.json()) as { result: string };
        setDeepy(data.result);
      }
    },
    [projectId],
  );

  const assembly = record?.assembly;
  const canAssemble = record ? generationStages(record.project.generationMode).assembly : false;
  const readiness = record ? assemblyReadiness(record) : null;
  const missingApprovals = conflict ?? readiness?.missingApprovals ?? [];
  const approvable = record ? bulkApprovableScenes(record) : [];
  const approvalsMet = Boolean(readiness?.ready) && missingApprovals.length === 0;
  const cut = media.find((m) => m.role === "final_cut" && m.available)
    ?? media.find((m) => m.role === "rough_cut" && m.available);

  /** Clip counts and durations only — never the media paths beside them. */
  const assemblyStatus = busy
    ? "Assembling the rough cut…"
    : assembly
      ? `Rough cut ready. ${assembly.plan.clips.length} clips, ${formatSeconds(assembly.plan.totalDurationSeconds)}.`
      : null;
  const trimsStale = record ? trimsChangedSinceAssembly(record) : false;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Assembly</h1>
          <p className="mt-1 text-sm text-slate-400">
            {canAssemble
              ? "Combine approved clips into a rough cut and export the package."
              : "This project's generation mode does not include assembly. Switch it to Full auto on the Storyboard screen."}
          </p>
        </div>
        <div className="flex gap-2">
          {canAssemble && approvable.length > 0 && (
            <button
              onClick={approveAll}
              disabled={busy}
              data-testid="approve-all-button"
              className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent disabled:opacity-50"
            >
              {busy ? "Approving…" : `Approve all scenes (${approvable.length})`}
            </button>
          )}
          <button
            onClick={assemble}
            disabled={busy || !canAssemble || !approvalsMet}
            aria-describedby="assembly-readiness"
            data-testid="assemble-button"
            className="rounded-md bg-accent-solid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? "Assembling…" : "Assemble rough cut"}
          </button>
          <Link
            href={`/storyboard/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Storyboard
          </Link>
        </div>
      </div>

      {canAssemble && readiness && (
        <section
          id="assembly-readiness"
          data-testid="assembly-readiness"
          className="rounded-lg border border-white/10 bg-panel/40 p-4"
        >
          {/*
            Only the count is announced. The list below names scenes, and a
            scene title is model-authored creative content — on an explicit
            project a polite region would read it aloud on every change.
          */}
          <p className="text-sm" role="status" aria-live="polite" data-testid="approval-count">
            {readiness.approvedScenes} of {readiness.totalScenes} scenes approved
          </p>
          {approved && (
            <p className="mt-1 text-xs text-slate-400" data-testid="bulk-approval-result">
              {approved.approved > 0
                ? `Approved ${approved.approved} ${approved.approved === 1 ? "scene" : "scenes"}.`
                : "Nothing was approved."}
              {approved.skipped.length > 0 &&
                ` ${approved.skipped.length} still needs media before it can be approved.`}
            </p>
          )}
          {missingApprovals.length > 0 ? (
            <>
              <p className="mt-1 text-xs text-slate-400">
                Only approved takes can enter the final cut, so assembly stays disabled until every
                scene has an approved video.
              </p>
              <h2 className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">
                Needs approval
              </h2>
              <ul className="mt-2 space-y-2">
                {missingApprovals.map((m) => (
                  <li
                    key={m.sceneId}
                    data-testid="missing-approval"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-white/10 px-3 py-2 text-sm"
                  >
                    <span className="truncate">
                      Scene {m.sceneNumber} — {m.sceneTitle}{" "}
                      <span className="text-slate-500">({MISSING_REASON_LABEL[m.reason]})</span>
                    </span>
                    <Link
                      href={`/storyboard/${projectId}#scene-${m.sceneId}`}
                      className="rounded-md border border-white/10 px-2 py-1 text-xs hover:border-accent"
                    >
                      Review scene
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="mt-1 text-xs text-slate-400">
              Every scene has an approved video. Ready to assemble.
            </p>
          )}
        </section>
      )}

      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}

      {canAssemble && record?.storyboard && (
        <ClipTrimPanel projectId={projectId} record={record} disabled={busy} onSaved={setRecord} />
      )}

      <AsyncStatus testId="assembly-status" message={assemblyStatus} busy={busy} />

      {assembly ? (
        <section
          data-testid="assembly-result"
          className="rounded-lg border border-white/10 bg-panel/40 p-4"
        >
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Rough cut</h2>
          <p className="mt-1 text-sm" data-testid="rough-cut-path">
            {assembly.roughCutPath}
          </p>
          <p className="text-xs text-slate-500">
            {assembly.plan.clips.length} clips · {formatSeconds(assembly.plan.totalDurationSeconds)}
            {assembly.plan.loudnessNormalized ? " · loudness normalized" : ""}
          </p>
          {trimsStale && (
            <p className="mt-1 text-xs text-amber-300" data-testid="trims-stale">
              Trim or loudness settings have changed since this cut. Assemble again to apply them.
            </p>
          )}

          {cut ? (
            <div className="mt-3 space-y-1" data-testid="cut-player">
              <video
                src={cut.url}
                controls
                preload="metadata"
                className="w-full rounded-md border border-white/10 bg-black"
              />
              <div className="flex items-center justify-between text-xs text-slate-500">
                <span>{cut.label}</span>
                <a href={cut.downloadUrl} className="hover:text-accent">
                  Download
                </a>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-xs text-slate-500">
              No playable file on disk. Set FFMPEG_ENABLED=true to render a real cut.
            </p>
          )}

          <ol className="mt-3 space-y-2">
            {assembly.plan.clips.map((c) => (
              <li
                key={c.sceneId}
                className="flex items-center justify-between rounded-md border border-white/10 px-3 py-2 text-sm"
              >
                <span className="truncate">
                  Scene {c.sceneNumber} · {formatSeconds(c.durationSeconds)} ·{" "}
                  {c.trimStartSeconds || c.trimEndSeconds ? (
                    <span className="text-slate-500" data-testid="clip-trim">
                      trimmed {formatSeconds(c.trimStartSeconds ?? 0)} /{" "}
                      {formatSeconds(c.trimEndSeconds ?? 0)} ·{" "}
                    </span>
                  ) : null}
                  <span className="text-slate-500">{c.path}</span>
                  {c.attemptId ? (
                    <span className="text-slate-500" data-testid="clip-attempt-id">
                      {" "}· attempt {c.attemptId}
                    </span>
                  ) : null}
                </span>
                <button
                  onClick={() => askDeepy(c.sceneId, c.path)}
                  className="rounded-md border border-white/10 px-2 py-1 text-xs hover:border-accent"
                >
                  Ask Deepy
                </button>
              </li>
            ))}
          </ol>
        </section>
      ) : (
        <p className="text-sm text-slate-400">
          No rough cut yet. Approve scene media, then assemble.
        </p>
      )}

      {deepy && (
        <p data-testid="deepy-result" className="rounded-md bg-white/5 px-3 py-2 text-sm text-slate-300">
          {deepy}
        </p>
      )}

      <section>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          Music &amp; SFX cues
        </h2>
        <p className="mb-3 mt-1 text-xs text-slate-500">
          Dialogue is performed by the video model from each scene prompt. These cues are generated
          separately and mixed over the cut.
        </p>
        <AudioCuePanel
          projectId={projectId}
          cues={record?.audioPlan?.cues ?? []}
          scenes={(record?.storyboard?.scenes ?? []).map((s) => ({
            id: s.id,
            sceneNumber: s.sceneNumber,
            durationSeconds: s.trimAtEndSeconds ?? s.targetDurationSeconds,
          }))}
          media={media}
          onChanged={load}
        />
      </section>

      <section>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          Export package
        </h2>
        <ul className="mt-2 space-y-2">
          {exportsList.map((e) => (
            <li key={e.name}>
              {e.available ? (
                <a
                  href={e.url}
                  className="text-sm text-accent underline underline-offset-2"
                  data-testid="export-link"
                >
                  {e.name}
                </a>
              ) : (
                <span className="text-sm text-slate-600">{e.name} (not available yet)</span>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
