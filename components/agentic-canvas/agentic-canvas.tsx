"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { PlanPanel } from "@/components/agentic-canvas/plan-panel";
import { useAgentRun } from "@/components/shared/use-agent-run";
import { WorkProgress } from "@/components/shared/work-progress";
import { AsyncStatus } from "@/components/shared/async-status";
import { RunError } from "@/components/shared/run-error";
import { useLoadEffect } from "@/components/shared/use-load-effect";
import { ExecutionBadge, reviewNote } from "@/components/shared/execution-badge";
import { LlmThroughputMeter } from "@/components/shared/llm-throughput-meter";
import { latestExecution } from "@/lib/schemas/provenance";
import { planOn, planSpecFor } from "@/lib/agents/plan-fields";
import { isContinuousTake } from "@/lib/agents/continuity";
import { shotPlanIssues } from "@/lib/media/seam";
import { repeatedBeats, echoedEntries } from "@/lib/agents/arc-repetition";
import { aftermathOverrun, denouementBudget } from "@/lib/agents/beat-budget";
import { arcPredatesClimax } from "@/lib/agents/climax";
import { arcEditedByHand, arcInputChanges } from "@/lib/agents/arc-inputs";
import { ConceptContractPanel } from "@/components/agentic-canvas/concept-contract-panel";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { CanvasRunEntry } from "@/lib/services/canvas-queue";

type CanvasQueue = {
  entries: CanvasRunEntry[];
  active: boolean;
  done: number;
  total: number;
};

const ACTIVE_POLL_MS = 3000;
const IDLE_POLL_MS = 10000;

const TERMINAL_STATES = new Set(["completed", "failed", "cancelled"]);

/**
 * What has finished, as far as two snapshots can be told apart.
 *
 * `finishedAt` is what separates a repeated run's terminal set from the
 * previous run's, so reconciliation deduplicates without the server having to
 * keep a revision.
 */
function terminalSignature(queue: CanvasQueue): string {
  return queue.entries
    .filter((entry) => TERMINAL_STATES.has(entry.state))
    .map((entry) => `${entry.agentKey}:${entry.state}:${entry.finishedAt ?? ""}`)
    .join(",");
}

/** "Writing prompts, scene 2 of 3" — or just the phase, when it has no count. */
function progressLabel(entry: CanvasRunEntry | undefined): string | null {
  const progress = entry?.progress;
  if (!progress) return null;
  if (!progress.total) return progress.phase;
  return progress.sceneNumber
    ? `${progress.phase}, scene ${progress.sceneNumber} (${progress.done ?? 0} of ${progress.total} done)`
    : `${progress.phase}, ${progress.done ?? 0} of ${progress.total} done`;
}

/** Artifacts written against the arc, and so invalidated by replacing it. */
const ARC_DEPENDENTS = [
  { artifact: "directorial_plan", name: "Director" },
  { artifact: "cinematography_plan", name: "Cinematographer" },
  { artifact: "art_direction_plan", name: "Art Director" },
  { artifact: "storyboard", name: "Storyboard Artist" },
] as const;

/**
 * Plans that describe an arc the project no longer has.
 *
 * Rewriting the arc is the one canvas action that makes finished work wrong
 * rather than merely older — the Director's intent is keyed to beats that have
 * been replaced. Editing the beats by hand does the same, so the later of the
 * two counts. Timestamps are ISO, so they order lexicographically.
 */
function staleAgainstArc(record: ProjectRecord): string[] {
  const written = latestExecution(record.executions, "story_plan")?.finishedAt;
  const edited = (record.history ?? [])
    .filter((entry) => entry.action === "story_plan.edited")
    .map((entry) => entry.at)
    .sort()
    .pop();
  const arc = [written, edited].filter((at): at is string => Boolean(at)).sort().pop();
  if (!arc) return [];
  return ARC_DEPENDENTS.filter(({ artifact }) => {
    const dependent = latestExecution(record.executions, artifact)?.finishedAt;
    return dependent !== undefined && dependent < arc;
  }).map(({ name }) => name);
}

type CanvasAgent = {
  key: string;
  name: string;
  role: string;
  endpoint: string | null;
  status: (r: ProjectRecord) => "ready" | "empty" | "external";
  summary: (r: ProjectRecord) => string;
  /** Provenance key for this agent's artifact, when it records one. */
  artifactKey?: string;
};

const AGENTS: CanvasAgent[] = [
  {
    key: "variants",
    name: "Variant Explorer",
    role: "Creative directions",
    endpoint: "generate-variants",
    artifactKey: "variants",
    status: (r) => (r.variants && r.variants.length > 0 ? "ready" : "empty"),
    summary: (r) => (r.variants?.length ? `${r.variants.length} directions` : "Not generated"),
  },
  {
    key: "story",
    name: "Story Architect",
    role: "Narrative arc",
    endpoint: "generate-story-plan",
    artifactKey: "story_plan",
    status: (r) => (r.storyPlan ? "ready" : "empty"),
    summary: (r) =>
      r.storyPlan
        ? `${r.storyPlan.segmentBeats.length} beats — ${r.storyPlan.logline}`
        : "Written automatically when the Director first runs",
  },
  {
    key: "world",
    name: "World Builder",
    role: "World bible",
    endpoint: "generate-world-bible",
    artifactKey: "world_bible",
    status: (r) => (r.worldBible ? "ready" : "empty"),
    summary: (r) => r.worldBible?.premise ?? "Not generated",
  },
  {
    key: "director",
    name: "Director",
    role: "Directorial plan",
    endpoint: "generate-directorial-plan",
    artifactKey: "directorial_plan",
    status: (r) => (r.directorialPlan ? "ready" : "empty"),
    summary: (r) => r.directorialPlan?.creativeThesis ?? "Not generated",
  },
  {
    key: "cinematographer",
    name: "Cinematographer",
    role: "Camera plan",
    endpoint: "generate-cinematography-plan",
    artifactKey: "cinematography_plan",
    status: (r) => (r.cinematographyPlan ? "ready" : "empty"),
    summary: (r) => r.cinematographyPlan?.cameraLanguage ?? "Not generated",
  },
  {
    key: "art",
    name: "Art Director",
    role: "Art direction",
    endpoint: "generate-art-direction-plan",
    artifactKey: "art_direction_plan",
    status: (r) => (r.artDirectionPlan ? "ready" : "empty"),
    summary: (r) => r.artDirectionPlan?.productionDesign ?? "Not generated",
  },
  {
    key: "storyboard",
    name: "Storyboard Artist",
    role: "Scene cards",
    endpoint: "generate-storyboard",
    artifactKey: "storyboard",
    status: (r) => (r.storyboard ? "ready" : "empty"),
    summary: (r) => (r.storyboard ? `${r.storyboard.scenes.length} scenes` : "Not generated"),
  },
  {
    key: "audio",
    name: "Audio Director",
    role: "Audio plan",
    endpoint: "generate-audio-plan",
    artifactKey: "audio_plan",
    status: (r) => (r.audioPlan ? "ready" : "empty"),
    summary: (r) =>
      r.audioPlan
        ? `${r.audioPlan.sceneAudioCues.length} cues, ${r.audioPlan.voiceProfiles.length} voices`
        : "Not generated",
  },
  {
    key: "animatic",
    name: "Animatic",
    role: "Previsualization",
    endpoint: "generate-animatic",
    status: (r) => (r.animaticPlan ? "ready" : "empty"),
    summary: (r) =>
      r.animaticPlan ? `${r.animaticPlan.frames.length} frames` : "Needs a storyboard first",
  },
];

/**
 * The plans that feed the storyboard, in the order they build on one another.
 *
 * Variant Explorer is not here: choosing a direction is a human decision, and
 * running it would leave an unselected set of variants that changes nothing.
 * Story Architect is not here for the same kind of reason — a rewritten arc is
 * a different story, so every plan and scene card already written describes the
 * one it replaced. It is still produced automatically when a project has none,
 * inside the Director's run; what is deliberate is *replacing* a good one.
 * Storyboard Artist is not here either — it is what these plans feed, so it is
 * offered as a separate follow-on step.
 */
const CORE_AGENT_KEYS = ["world", "director", "cinematographer", "art"] as const;

export function AgenticCanvas({
  projectId,
  findRequirementsOnLoad = false,
}: {
  projectId: string;
  /** Arriving from the New Project form, which asked to find the concept's requirements. */
  findRequirementsOnLoad?: boolean;
}) {
  const [record, setRecord] = useState<ProjectRecord | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [queue, setQueue] = useState<CanvasQueue | null>(null);
  const [alsoStoryboard, setAlsoStoryboard] = useState(true);

  const load = useCallback(
    async (isCurrent: () => boolean = () => true) => {
      const res = await fetch(`/api/projects/${projectId}`);
      if (!isCurrent()) return;
      if (res.ok) setRecord((await res.json()) as ProjectRecord);
      else setError("Failed to load project");
    },
    [projectId],
  );

  useLoadEffect(load);

  // A run started here, or before a navigation, or in another tab.
  const { agentKey: remoteKey, agentName: remoteName, run: remoteRun } = useAgentRun(projectId, () => void load());

  const seenTerminalRef = useRef<string | null>(null);
  const wasActiveRef = useRef(false);

  /**
   * Fold a queue snapshot into the page, reloading the project when it says
   * work has finished.
   *
   * Watching for an `active → inactive` transition was not enough: a
   * deterministic run starts and finishes between two polls, so the transition
   * never happened and the cards sat stale until a manual refresh. The terminal
   * set is compared instead, which also covers failure and cancellation, and
   * `onEnqueue` covers a run that was already over when the POST returned.
   */
  const reconcileQueue = useCallback(
    (next: CanvasQueue, options: { onEnqueue?: boolean } = {}) => {
      setQueue(next.total > 0 ? next : null);

      const signature = terminalSignature(next);
      const firstSnapshot = seenTerminalRef.current === null;
      const finishedSomething = !firstSnapshot && signature !== seenTerminalRef.current;
      const runEnded = wasActiveRef.current && !next.active;
      const finishedBeforeFirstPoll = Boolean(options.onEnqueue) && !next.active;
      seenTerminalRef.current = signature;
      wasActiveRef.current = next.active;

      if (next.total > 0 && (finishedSomething || runEnded || finishedBeforeFirstPoll)) {
        void load();
      }
    },
    [load],
  );

  /**
   * The server's view of the crew run.
   *
   * Polled unconditionally rather than only while this page believes a run is
   * going: the run belongs to the server, and arriving mid-run is the case that
   * has to work. The cadence drops when nothing is active so an idle page is
   * not asking every three seconds forever.
   */
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    const poll = async () => {
      let interval = IDLE_POLL_MS;
      try {
        const res = await fetch(`/api/projects/${projectId}/canvas-run`, { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const next = (await res.json()) as CanvasQueue;
        if (cancelled) return;
        interval = next.active ? ACTIVE_POLL_MS : IDLE_POLL_MS;
        reconcileQueue(next);
      } catch {
        // Transient: the next tick tries again.
      } finally {
        if (!cancelled) timer = setTimeout(() => void poll(), interval);
      }
    };

    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [projectId, reconcileQueue]);

  /** Run one agent. Returns the updated record, or null when it failed. */
  const runAgent = useCallback(
    async (agent: CanvasAgent): Promise<ProjectRecord | null> => {
      if (!agent.endpoint) return null;
      setBusyKey(agent.key);
      try {
        const res = await fetch(`/api/projects/${projectId}/${agent.endpoint}`, { method: "POST" });
        if (!res.ok) {
          const detail = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(detail?.error ?? `Failed to run ${agent.name}`);
        }
        const next = (await res.json()) as ProjectRecord;
        setRecord(next);
        return next;
      } catch (e) {
        setError(e instanceof Error ? e.message : `Failed to run ${agent.name}`);
        return null;
      } finally {
        setBusyKey(null);
      }
    },
    [projectId],
  );

  const run = useCallback(
    async (agent: CanvasAgent) => {
      setError(null);
      await runAgent(agent);
    },
    [runAgent],
  );

  /**
   * Hand the crew to the server and let go.
   *
   * This used to be a loop in the page, which meant a refresh or a navigation
   * abandoned every agent that had not started yet — silently, while the one in
   * flight carried on and kept the screen looking busy.
   */
  const runCore = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/canvas-run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ includeStoryboard: alsoStoryboard }),
      });
      const body = (await res.json().catch(() => null)) as (CanvasQueue & { error?: string }) | null;
      if (!res.ok) throw new Error(body?.error ?? "Failed to start the crew");
      if (body) reconcileQueue(body, { onEnqueue: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to start the crew");
    }
  }, [alsoStoryboard, projectId, reconcileQueue]);

  const stopCore = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/canvas-run`, { method: "DELETE" });
      if (res.ok) reconcileQueue((await res.json()) as CanvasQueue);
    } catch {
      setError("Failed to stop the run");
    }
  }, [projectId, reconcileQueue]);

  const history = useMemo(() => record?.history ?? [], [record]);

  /**
   * Any in-flight agent locks every button.
   *
   * Previously only the clicked agent's button disabled, so four agents could be
   * started at once and collide inside a local model that serves one at a time.
   */
  const runningAll = queue?.active ?? false;
  const busy = runningAll || busyKey !== null || remoteKey !== null;
  /** Which card shows a spinner — this tab's run, or one recovered from the server. */
  const activeKey = busyKey ?? remoteKey;
  const runningEntry = queue?.entries.find((entry) => entry.state === "running");
  const failed = queue?.entries.find((entry) => entry.state === "failed");
  const cancelledCount = queue?.entries.filter((entry) => entry.state === "cancelled").length ?? 0;
  const lastCompleted = queue?.entries.filter((entry) => entry.state === "completed").at(-1);
  /** A finished run, including one that was over before the first poll saw it. */
  const finishedRun = queue && !queue.active && queue.total > 0 && !failed ? queue : null;

  /**
   * One sentence for the whole run, phrased so it only changes when the run
   * actually moves on.
   *
   * The visible progress lives in a disabled button's label, which is never
   * announced, and the running banner re-renders its counts every three-second
   * poll. Naming the agent and its current sub-step means the announcement
   * fires per transition, not per tick: the Storyboard Artist is most of a
   * run's wall clock, and without its sub-steps this sentence would sit
   * unchanged for twenty minutes.
   */
  const runStatus = (() => {
    if (failed) return `${failed.agentName} failed. The rest of the run was stopped.`;
    if (runningAll && queue) {
      const current = queue.entries.find((entry) => entry.state === "running");
      if (!current) return `Starting the crew, ${queue.total} agents queued.`;
      const detail = progressLabel(current);
      return detail
        ? `Running ${current.agentName} — ${detail}. ${queue.done} of ${queue.total} done.`
        : `Running ${current.agentName}, ${queue.done} of ${queue.total} done.`;
    }
    if (finishedRun) {
      return cancelledCount
        ? `Stopped. ${finishedRun.done} finished, ${cancelledCount} cancelled.`
        : `Run complete. ${finishedRun.done} of ${finishedRun.total} agents finished.`;
    }
    return null;
  })();

  /** Only meaningful on a continuous take: on a cut project, varied sizes are the point. */
  const shotIssues =
    record && isContinuousTake(record.project) && record.cinematographyPlan
      ? shotPlanIssues(record.cinematographyPlan.sceneShotPlans)
      : [];

  const staleAfterArc = record ? staleAgainstArc(record) : [];
  const arcContinuations = new Set(record?.storyPlan?.continuedSegments ?? []);
  // A beat that repeats the one before it is a segment of runtime spent
  // rendering a shot the audience has just watched, so it is worth a regenerate
  // even though the arc is otherwise the model's own work.
  const arcRepeats = repeatedBeats(record?.storyPlan?.segmentBeats ?? []);
  const arcRepeated = new Set(arcRepeats);
  // Everything after the climax is aftermath, so a climax landed early is the
  // whole "rushed middle, filler ending" complaint in one number.
  const arcClimax = record?.storyPlan?.climaxSegment;
  const arcSegments = record?.storyPlan?.segmentBeats.length ?? 0;
  const chosenAftermath = record?.project.aftermathScenes;
  const arcOverrun = aftermathOverrun(arcClimax, arcSegments || undefined, chosenAftermath);
  // The arc was planned towards a climax the user has since named or changed.
  const arcClimaxStale = record ? arcPredatesClimax(record.project, record.storyPlan) : false;
  // Or for a direction or requirements the user has since changed. Unlike the
  // climax, the storyboard rewrites such an arc itself unless it was edited.
  const arcInputsStale = record ? arcInputChanges(record) : [];
  const arcStaleBecause = [
    ...(arcInputsStale.includes("direction") ? ["for a different creative direction"] : []),
    ...(arcInputsStale.includes("requirements") ? ["before your concept requirements last changed"] : []),
  ].join(", and ");
  const arcEdited = record ? arcEditedByHand(record) : false;
  // An intent that is its beat in other words is worse than a missing one: the
  // prompts built from it spend attention on words the storyboard already had.
  const restatedIntents = echoedEntries(
    record?.directorialPlan?.sceneIntent,
    record?.storyPlan?.segmentBeats,
  );

  if (!record) {
    return <p className="text-sm text-slate-400">{error ?? "Loading…"}</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Agentic canvas</h1>
          <p className="mt-1 text-sm text-slate-400">
            Your creative team for <span className="text-slate-200">{record.project.title}</span>.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void runCore()}
            disabled={busy}
            className="rounded-md bg-accent-solid px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {runningAll && queue
              ? `Running step ${Math.min(queue.done + 1, queue.total)} of ${queue.total}…`
              : "Run core agents"}
          </button>
          {runningAll ? (
            <button
              type="button"
              onClick={() => void stopCore()}
              className="rounded-md border border-white/15 px-3 py-2 text-sm text-slate-300 hover:border-accent"
            >
              Stop after this one
            </button>
          ) : null}
          <Link
            href={`/variant-review/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Variant review
          </Link>
          <Link
            href={`/animatic/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Animatic
          </Link>
          <Link
            href={`/storyboard/${projectId}`}
            className="rounded-md border border-white/10 px-4 py-2 text-sm hover:border-accent"
          >
            Storyboard
          </Link>
        </div>
      </div>

      <RunError message={error} />

      <AsyncStatus
        testId="canvas-run-status"
        message={runStatus}
        busy={runningAll}
        failed={Boolean(failed)}
      />

      {runningAll && queue ? (
        <p
          data-testid="canvas-queue-running"
          className="rounded-lg border border-accent/30 bg-accent/10 px-4 py-2 text-xs text-slate-300"
        >
          The crew is running on the server, {queue.done} of {queue.total} done. This does not
          belong to this page any more — close the tab, refresh, or go elsewhere and it carries on.
          Come back whenever.
        </p>
      ) : null}

      {failed ? (
        // Visible only. The backend's own words routinely echo the submitted
        // prompt, and a live region would read that aloud; the status region
        // above announces the agent and the outcome instead.
        <p
          data-testid="canvas-queue-failed"
          className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2 text-xs text-red-200"
        >
          {failed.agentName} failed, so the rest of the run was stopped: {failed.error}. A later
          plan written against a missing earlier one is not what you asked for.
        </p>
      ) : null}

      {finishedRun ? (
        // Announced by the status region above, so this one stays silent.
        <p
          data-testid="canvas-queue-complete"
          className="rounded-lg border border-white/10 bg-white/5 px-4 py-2 text-xs text-slate-300"
        >
          {cancelledCount
            ? `Stopped after ${lastCompleted?.agentName ?? "the first agent"}; ${cancelledCount} remaining cancelled.`
            : `Run complete — ${finishedRun.done} of ${finishedRun.total} agents finished.`}
        </p>
      ) : null}

      {remoteRun ? <WorkProgress projectId={projectId} run={remoteRun} /> : null}

      {remoteKey && !busyKey && !runningAll ? (
        <p
          data-testid="canvas-remote-run"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200/90"
        >
          {remoteName ?? AGENTS.find((a) => a.key === remoteKey)?.name ?? "An agent"} is still running on the
          server. It was started elsewhere or before you last left this page — the buttons stay
          locked until it finishes, and the results appear here on their own.
        </p>
      ) : null}

      {record.conceptVisuals?.contradictions.length ? (
        <section
          data-testid="canvas-concept-contradictions"
          className="space-y-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3"
        >
          <h2 className="text-xs font-semibold uppercase tracking-wide text-amber-200">
            Your reference images disagree with your concept
          </h2>
          <p className="text-xs text-amber-100/80">
            The concept wins. These fields are withheld from every agent below, which write them
            from your concept alone. Change the concept or the images in{" "}
            <Link href={`/settings/${projectId}`} className="underline hover:text-amber-100">
              project settings
            </Link>{" "}
            if that is not what you want.
          </p>
          <ul className="space-y-0.5 text-xs text-amber-100/90">
            {record.conceptVisuals.contradictions.map((c, index) => (
              <li key={`${c.field}-${index}`}>
                <span className="font-semibold text-amber-200">{c.field}</span>
                {c.concept ? <> — concept: {c.concept}</> : null}
                {c.image ? <> / reference: {c.image}</> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <ConceptContractPanel
        projectId={projectId}
        record={record}
        locked={busy}
        onRecord={setRecord}
        findOnLoad={findRequirementsOnLoad}
      />

      <section className="rounded-lg border border-white/10 bg-panel/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
              Run the crew in order
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              World Builder → Director → Cinematographer → Art Director, one at a time. The
              storyboard folds in whichever plans exist when it runs, so it goes last — running it
              first is why a plan can appear &ldquo;ready&rdquo; yet change nothing in the render.
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={alsoStoryboard}
              disabled={busy}
              onChange={(e) => setAlsoStoryboard(e.target.checked)}
            />
            Generate the storyboard afterwards
          </label>
        </div>
        <p className="mt-2 text-[11px] text-slate-600">
          Agent calls are queued server-side too, so nothing collides inside the planning model even
          if you start something else while this runs.
        </p>
      </section>

      <div className="grid gap-4 md:grid-cols-2">
        {AGENTS.map((agent) => {
          const status = agent.status(record);
          const spec = planSpecFor(agent.key);
          const plan = spec ? planOn(record, spec) : undefined;
          return (
            <article
              key={agent.key}
              data-testid="agent-card"
              className="rounded-lg border border-white/10 bg-panel/40 p-4"
            >
              <header className="flex items-center justify-between">
                <div>
                  <h3 className="font-semibold">{agent.name}</h3>
                  <p className="text-xs text-slate-500">{agent.role}</p>
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs ${
                    status === "ready"
                      ? "bg-green-500/20 text-green-300"
                      : runningEntry?.agentKey === agent.key
                        ? "bg-accent/20 text-accent"
                        : "bg-white/10 text-slate-400"
                  }`}
                >
                  {status === "ready"
                    ? "ready"
                    : runningEntry?.agentKey === agent.key
                      ? "running"
                      : "pending"}
                </span>
              </header>
              <p className="mt-2 line-clamp-2 text-sm text-slate-300">{agent.summary(record)}</p>
              {/* An agent that takes twenty minutes has to show it is moving. */}
              {runningEntry?.agentKey === agent.key && progressLabel(runningEntry) ? (
                <p data-testid="agent-progress" className="mt-2 text-xs text-accent">
                  {progressLabel(runningEntry)}…
                </p>
              ) : null}
              {status === "ready" && agent.artifactKey ? (
                <div className="mt-2 space-y-1">
                  <ExecutionBadge execution={latestExecution(record.executions, agent.artifactKey)} />
                  {agent.key === "storyboard" && reviewNote(latestExecution(record.executions, agent.artifactKey)) ? (
                    <p className="text-xs text-amber-200" data-testid="agent-review-note">
                      {reviewNote(latestExecution(record.executions, agent.artifactKey))}
                    </p>
                  ) : null}
                </div>
              ) : null}
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  onClick={() => run(agent)}
                  disabled={busy}
                  className="rounded-md border border-white/10 px-3 py-1.5 text-sm hover:border-accent disabled:opacity-50"
                >
                  {activeKey === agent.key ? "Running…" : status === "ready" ? "Regenerate" : "Generate"}
                </button>
                <LlmThroughputMeter active={activeKey === agent.key} />
              </div>
              {/* Nothing to read until the agent has produced something. */}
              {spec && plan ? (
                <PlanPanel
                  spec={spec}
                  plan={plan}
                  projectId={projectId}
                  disabled={busy}
                  onSaved={setRecord}
                />
              ) : null}
              {agent.key === "story" && record.storyPlan ? (
                <>
                  <details className="mt-2" data-testid="arc-beats">
                    <summary className="cursor-pointer text-xs text-slate-400 hover:text-slate-200">
                      Read the {record.storyPlan.segmentBeats.length} beats
                    </summary>
                    <ol className="mt-1 list-decimal space-y-1 pl-5 text-[11px] text-slate-400">
                      {record.storyPlan.segmentBeats.map((beat, index) => {
                        const continues = arcContinuations.has(index + 1);
                        const repeats = arcRepeated.has(index + 1);
                        const isClimax = arcClimax === index + 1;
                        return (
                          <li key={index} className={continues ? "text-accent/90" : undefined}>
                            {beat}
                            {continues ? (
                              <span className="text-[10px] text-accent">
                                {" "}
                                · carries the previous beat on
                              </span>
                            ) : null}
                            {isClimax ? (
                              <span className="text-[10px] text-slate-200">{" "}· climax</span>
                            ) : null}
                            {repeats ? (
                              <span className="text-[10px] text-amber-200/90">
                                {" "}
                                · repeats the beat before it
                              </span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ol>
                  </details>
                  {arcRepeats.length ? (
                    <div
                      data-testid="arc-repeated-beats"
                      className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200/90"
                    >
                      Segment{arcRepeats.length === 1 ? "" : "s"} {arcRepeats.join(", ")}{" "}
                      {arcRepeats.length === 1 ? "repeats" : "repeat"} the beat before{" "}
                      {arcRepeats.length === 1 ? "it" : "them"}, so{" "}
                      {arcRepeats.length === 1 ? "that segment" : "those segments"} would render a
                      shot the audience has already watched. Regenerate the arc, or edit the beats
                      above.
                    </div>
                  ) : null}
                  {arcOverrun > 0 && arcClimax !== undefined ? (
                    <div
                      data-testid="arc-early-climax"
                      className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200/90"
                    >
                      The climax lands at segment {arcClimax} of {arcSegments}, leaving{" "}
                      {arcSegments - arcClimax} segments of aftermath where{" "}
                      {denouementBudget(arcSegments, chosenAftermath) === 0
                        ? "none are"
                        : `at most ${denouementBudget(arcSegments, chosenAftermath)} are`}{" "}
                      allowed. That time was
                      taken from the story, which is why the action reads rushed and the ending
                      reads like filler. Regenerate the arc.
                    </div>
                  ) : null}
                  {arcClimaxStale ? (
                    <div
                      data-testid="arc-climax-stale"
                      className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200/90"
                    >
                      The climax settings in Project Settings have changed since this arc was
                      written, so it builds towards a climax you no longer asked for. Regenerate
                      the arc to plan it towards the new one.
                    </div>
                  ) : null}
                  {arcStaleBecause ? (
                    <div
                      data-testid="arc-inputs-stale"
                      className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200/90"
                    >
                      This arc was written {arcStaleBecause}, so it plans a story you have since
                      changed.{" "}
                      {arcEdited
                        ? "You edited its beats, so it is kept as it is until you regenerate it."
                        : "Regenerate the arc, or generate the storyboard, which rewrites it first " +
                          "when a planning model is configured."}
                    </div>
                  ) : null}
                  {staleAfterArc.length ? (
                    <div
                      data-testid="arc-dependents-stale"
                      className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200/90"
                    >
                      {staleAfterArc.join(", ")}{" "}
                      {staleAfterArc.length === 1 ? "was" : "were"} written against an earlier arc,
                      so {staleAfterArc.length === 1 ? "it describes" : "they describe"} a story
                      this project no longer plans. Regenerate{" "}
                      {staleAfterArc.length === 1 ? "it" : "them"} in order.
                    </div>
                  ) : null}
                </>
              ) : null}
              {agent.key === "director" && restatedIntents.length ? (
                <div
                  data-testid="director-restated-beats"
                  className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200/90"
                >
                  {restatedIntents.length} scene intent
                  {restatedIntents.length === 1 ? "" : "s"} (segment{" "}
                  {restatedIntents.slice(0, 8).join(", ")}
                  {restatedIntents.length > 8 ? ", …" : ""}) restate the beat rather than direct
                  it, so they add nothing the storyboard did not already have. Regenerate, or
                  edit the plan above.
                </div>
              ) : null}
              {agent.key === "cinematographer" && shotIssues.length ? (
                <div
                  data-testid="shot-plan-breaks"
                  className="mt-2 rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-200/90"
                >
                  <p>
                    This project is one continuous take, but the plan breaks that in{" "}
                    {shotIssues.length} place{shotIssues.length === 1 ? "" : "s"}. Each one is a cut
                    the renderer will refuse to carry a frame across.
                  </p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4">
                    {shotIssues.slice(0, 4).map((issue, i) => (
                      <li key={`${issue.kind}-${issue.at}-${i}`}>
                        {issue.kind === "lens"
                          ? `Two lenses across one take (${issue.detail}) — you cannot change lens without stopping the camera.`
                          : issue.kind === "height"
                            ? `Camera height moves between ${issue.detail} without a crane or boom to carry it.`
                            : issue.kind === "move"
                              ? `Segment ${issue.at} ${issue.detail}.`
                              : `Segment ${issue.at} ${issue.detail}.`}
                      </li>
                    ))}
                    {shotIssues.length > 4 ? <li>and {shotIssues.length - 4} more.</li> : null}
                  </ul>
                  <p className="mt-1">Regenerate, or edit the plan above to match.</p>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      <section>
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">
          Decision history
        </h2>
        <ul className="mt-2 space-y-1 text-xs text-slate-400">
          {history.length === 0 && <li>No activity yet.</li>}
          {history.map((h, i) => (
            <li key={i}>
              <span className="text-slate-500">{h.at.slice(11, 19)}</span> · {h.action}
              {h.detail ? ` — ${h.detail}` : ""}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
