"use client";

import { useEffect, useState } from "react";
import type { AgentRun } from "@/lib/services/agent-runs";

const minutes = (seconds: number) => {
  if (seconds < 50) return "under a minute";
  const n = Math.max(1, Math.round(seconds / 60));
  return `about ${n} minute${n === 1 ? "" : "s"}`;
};
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
/** Fewer than this finished says too little about how long the rest will take. */
const ENOUGH_TO_JUDGE = 2;

/**
 * What a long job is doing: the job, the step, the scene, how far through and
 * about how long is left. It stays in view while the page is scrolled, because
 * the button that started it and the card it is working on are rarely together.
 */
export function JobProgress({ title, step, sceneNumber, done = 0, total = 0, startedAt, stepStartedAt, detail, note, onStop, stopping = false }: {
  title: string;
  step?: string;
  sceneNumber?: number;
  /** How many are finished, out of how many. Without a total there is only the time so far. */
  done?: number;
  total?: number;
  startedAt?: string;
  /** When the count began, where that was later than the job. */
  stepStartedAt?: string;
  detail?: string;
  /** What the job changes and what it leaves, where that is worth saying. */
  note?: string;
  onStop?: () => void;
  stopping?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const finished = Math.min(done, total);
  const since = (iso: string) => Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  const from = stepStartedAt ?? startedAt;
  const left = from && total > 1 && finished >= ENOUGH_TO_JUDGE ? (since(from) / finished) * (total - finished) : null;
  return (
    <section aria-label="Working now" data-testid="work-progress" className="sticky top-2 z-20 space-y-2 rounded-md border border-accent/50 bg-canvas/95 p-3 shadow-lg backdrop-blur">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-semibold text-slate-100">
          {title}
          {step ? <span className="font-normal text-slate-300"> · {step}</span> : null}
          {sceneNumber ? <span className="font-normal text-slate-300"> · scene {sceneNumber}</span> : null}
        </p>
        <p className="text-xs tabular-nums text-accent">
          {[
            total > 1 ? `${finished} of ${total} done` : null,
            startedAt ? clock(since(startedAt)) : null,
            left !== null ? `${minutes(left)} left` : null,
          ].filter(Boolean).join(" · ")}
        </p>
      </div>
      {total > 1 ? (
        <div role="progressbar" aria-label={`${title} progress`} aria-valuemin={0} aria-valuemax={total} aria-valuenow={finished}
          className="h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${Math.round((finished / total) * 100)}%` }} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-300">
          {stopping ? "Stopping after this step. What is done is kept." : detail ?? "Working…"}
          {note ? <span className="text-slate-500"> {note}</span> : null}
        </p>
        {onStop ? (
          <button type="button" onClick={onStop} disabled={stopping} data-testid="work-stop"
            className="rounded-md border border-white/15 px-2.5 py-1 text-[11px] text-slate-200 hover:border-accent disabled:opacity-50">
            {stopping ? "Stopping…" : "Stop"}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** The agent run the server has in progress for this project, whoever started it. */
export function WorkProgress({ projectId, run, note }: { projectId: string; run: AgentRun; note?: string }) {
  /** The run asked to stop, by when it began: the next one has not been. */
  const [asked, setAsked] = useState<string | null>(null);
  const { progress } = run;
  const stop = () => {
    setAsked(run.startedAt);
    void fetch(`/api/projects/${projectId}/agent-run`, { method: "DELETE" }).catch(() => setAsked(null));
  };
  return (
    <JobProgress
      title={run.agentName}
      step={progress?.phase}
      sceneNumber={progress?.sceneNumber}
      done={progress?.done}
      total={progress?.total}
      startedAt={run.startedAt}
      stepStartedAt={progress?.since}
      detail={progress?.detail}
      note={note}
      onStop={run.canStop ? stop : undefined}
      stopping={run.stopping || asked === run.startedAt}
    />
  );
}