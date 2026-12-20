"use client";

import { useMemo, useState } from "react";
import { DEPTH_LABEL, FIELD_LABEL, SEVERITY_STYLE } from "@/components/storyboard/scene-check-panel";
import type { FixRunPick, SceneChecksApi } from "@/components/storyboard/use-scene-checks";
import { SCENE_CHECK_DEPTHS, findingsToFix, type SceneCheckDepth, type SceneFinding } from "@/lib/schemas/scene-check";
import type { FixRun, FixRunOutcome } from "@/lib/services/scene-check-fix-run";
import type { Scene } from "@/lib/schemas/storyboard";

type Row = { key: string; sceneId: string; sceneNumber: number; depth: SceneCheckDepth; finding: SceneFinding };

const keyOf = (sceneId: string, depth: SceneCheckDepth, findingId: string) => `${sceneId}:${depth}:${findingId}`;

const OUTCOME_LABEL: Record<FixRunOutcome, string> = {
  fixed: "fixed",
  new_seed: "re-rendered on a new seed",
  already_resolved: "already resolved",
  failed: "not fixed",
  cancelled: "not reached",
};

const list = (numbers: readonly number[]) => numbers.join(", ");

/**
 * Every open finding across the storyboard, fixed in one step.
 *
 * The per-scene "Fix selected" shows each diff for approval; this applies them
 * without stopping — starting it is the approval — then renders the changed
 * keyframes again and checks them.
 */
export function SceneCheckFixAll({
  scenes,
  checks,
  rendersKeyframes,
  checksAutomatically,
  renderActive,
}: {
  scenes: readonly Scene[];
  checks: SceneChecksApi;
  /** The project renders keyframes, so a fixed frame can be rendered again. */
  rendersKeyframes: boolean;
  /** "Check keyframes after they render" is on, so the render queue checks them itself. */
  checksAutomatically: boolean;
  renderActive?: boolean;
}) {
  const data = checks.data;
  const run = data?.fixRun ?? null;
  const running = run?.state === "fixing" || run?.state === "rendering";

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const out: Row[] = [];
    for (const scene of [...scenes].sort((a, b) => a.sceneNumber - b.sceneNumber)) {
      for (const depth of SCENE_CHECK_DEPTHS) {
        const found = findingsToFix(data.checks[scene.id]?.[depth], data.status[scene.id]?.currentHash[depth]);
        for (const finding of found) {
          out.push({ key: keyOf(scene.id, depth, finding.id), sceneId: scene.id, sceneNumber: scene.sceneNumber, depth, finding });
        }
      }
    }
    return out;
  }, [data, scenes]);

  const [picked, setPicked] = useState<string[]>([]);
  const [rerender, setRerender] = useState(true);
  const [recheck, setRecheck] = useState(true);
  const selected = rows.filter((row) => picked.includes(row.key));
  const sceneCount = new Set(rows.map((row) => row.sceneId)).size;
  const checking = Boolean(data?.progress.active);

  if (!rows.length && !run) return null;

  const toggle = (keys: string[], on: boolean) =>
    setPicked((current) => on ? [...new Set([...current, ...keys])] : current.filter((key) => !keys.includes(key)));
  const bySceneNumber = new Map<number, Row[]>();
  for (const row of rows) bySceneNumber.set(row.sceneNumber, [...(bySceneNumber.get(row.sceneNumber) ?? []), row]);

  const start = () => {
    const items: FixRunPick[] = selected.map((row) => ({ sceneId: row.sceneId, depth: row.depth, findingId: row.finding.id }));
    setPicked([]);
    void checks.fixAll(items, { rerender: rendersKeyframes && rerender, recheck });
  };

  return (
    <details className="mt-3 rounded-md border border-white/10 bg-black/20" open={running || undefined} data-testid="scene-check-fix-all">
      <summary className="cursor-pointer px-3 py-2 text-xs text-slate-400 hover:text-slate-200">
        Fix issues across scenes
        {running ? (
          <span className="ml-2 text-sky-300">{runStatus(run!)}</span>
        ) : rows.length ? (
          <span className="ml-2 text-amber-200/80">
            {rows.length} open in {sceneCount} scene{sceneCount === 1 ? "" : "s"}
          </span>
        ) : null}
      </summary>
      <div className="space-y-2 px-3 pb-3 text-xs">
        <p className="text-slate-500">
          Fixes every finding you tick, across all scenes, without stopping to show each change: each
          is proposed against the scene as the fix before it left it and applied as you would apply it
          by hand, and one that would add a new problem is left out. A finding about a rendered frame
          whose prompt already asks for the right thing is rendered again on a new seed instead.
          {rendersKeyframes
            ? " Then the keyframes of every scene that changed are rendered again, with the scenes that open on a changed end frame."
            : ""}
        </p>

        {run ? <FixRunSummary run={run} onStop={() => void checks.stopFixAll()} /> : null}

        {!running && rows.length ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setPicked(rows.map((row) => row.key))}
                className="rounded-md border border-white/10 px-3 py-1.5 hover:border-accent"
                data-testid="fix-all-select-all"
              >
                Select all {rows.length}
              </button>
              {rows.some((row) => row.finding.severity === "error") ? (
                <button
                  type="button"
                  onClick={() => setPicked(rows.filter((row) => row.finding.severity === "error").map((row) => row.key))}
                  className="rounded-md border border-white/10 px-3 py-1.5 hover:border-accent"
                >
                  Errors only
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setPicked([])}
                disabled={!selected.length}
                className="rounded-md border border-white/10 px-3 py-1.5 hover:border-accent disabled:opacity-50"
              >
                Clear
              </button>
            </div>

            <div className="max-h-96 space-y-2 overflow-y-auto rounded border border-white/5 p-2" data-testid="fix-all-findings">
              {[...bySceneNumber.entries()].map(([sceneNumber, sceneRows]) => {
                const keys = sceneRows.map((row) => row.key);
                const all = keys.every((key) => picked.includes(key));
                return (
                  <div key={sceneNumber}>
                    <label className="flex items-center gap-2 font-medium text-slate-300">
                      <input type="checkbox" checked={all} onChange={() => toggle(keys, !all)} />
                      <a href={`#scene-${sceneRows[0]!.sceneId}`} className="underline decoration-dotted">
                        Scene {sceneNumber}
                      </a>
                      <span className="font-normal text-slate-500">
                        {sceneRows.length} finding{sceneRows.length === 1 ? "" : "s"}
                      </span>
                    </label>
                    <ul className="ml-6 mt-1 space-y-1">
                      {sceneRows.map((row) => (
                        <li key={row.key}>
                          <label className="flex items-start gap-2 text-slate-400">
                            <input
                              type="checkbox"
                              className="mt-0.5"
                              checked={picked.includes(row.key)}
                              onChange={() => toggle([row.key], !picked.includes(row.key))}
                            />
                            <span>
                              <span className={`mr-1.5 rounded border px-1 text-[10px] uppercase ${SEVERITY_STYLE[row.finding.severity]}`}>
                                {row.finding.severity}
                              </span>
                              <span className="text-slate-300">{FIELD_LABEL[row.finding.field]}</span>
                              <span className="ml-1.5 font-mono text-[10px] text-slate-500">{row.finding.code}</span>
                              <span className="ml-1.5 text-[10px] text-slate-600">{DEPTH_LABEL[row.depth]}</span>
                              <span className="block text-slate-500">{row.finding.explanation}</span>
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>

            {rendersKeyframes ? (
              <div className="space-y-1 text-slate-300">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={rerender} onChange={() => setRerender(!rerender)} data-testid="fix-all-rerender" />
                  Render the changed keyframes again once the fixes are in
                </label>
                {rerender ? (
                  checksAutomatically ? (
                    <p className="ml-6 text-slate-500">
                      The new keyframes are checked when they render, by this project&apos;s
                      <em> Check keyframes after they render</em> setting.
                    </p>
                  ) : (
                    <label className="ml-6 flex items-center gap-2">
                      <input type="checkbox" checked={recheck} onChange={() => setRecheck(!recheck)} data-testid="fix-all-recheck" />
                      Check the new keyframes once they render
                    </label>
                  )
                ) : null}
              </div>
            ) : null}

            {checking ? <p className="text-amber-200/80">Scene checks are running. Fixes can start once they finish.</p> : null}
            {renderActive ? (
              <p className="text-amber-200/80">A render is running; the fixes wait for it before their keyframes render.</p>
            ) : null}
            <button
              type="button"
              onClick={start}
              disabled={!selected.length || checking}
              data-testid="fix-all-start"
              className="rounded-md border border-accent/60 bg-accent/10 px-3 py-1.5 text-slate-100 hover:bg-accent/20 disabled:opacity-50"
            >
              Fix {selected.length} issue{selected.length === 1 ? "" : "s"}
              {rendersKeyframes && rerender ? " and re-render" : ""}
            </button>
          </>
        ) : null}
        {checks.error ? <p className="text-red-300">{checks.error}</p> : null}
      </div>
    </details>
  );
}

function runStatus(run: FixRun): string {
  if (run.state === "fixing") {
    const next = run.items[run.processed];
    return `fixing ${Math.min(run.processed + 1, run.items.length)} of ${run.items.length}` +
      (next ? ` · scene ${next.sceneNumber}` : "");
  }
  if (run.state === "rendering") {
    return `re-rendering keyframes for ${run.rendered?.length ?? 0} scene${run.rendered?.length === 1 ? "" : "s"}`;
  }
  return run.state;
}

function FixRunSummary({ run, onStop }: { run: FixRun; onStop: () => void }) {
  const running = run.state === "fixing" || run.state === "rendering";
  const count = (outcome: FixRunOutcome) => run.items.filter((item) => item.outcome === outcome).length;
  const notFixed = run.items.filter((item) => item.outcome === "failed");
  const counts = (["fixed", "new_seed", "already_resolved", "failed", "cancelled"] as const)
    .filter((outcome) => count(outcome) > 0)
    .map((outcome) => `${count(outcome)} ${OUTCOME_LABEL[outcome]}`);

  return (
    <div className="space-y-1 rounded-md border border-sky-500/25 bg-sky-500/5 px-3 py-2 text-sky-100/90" data-testid="fix-all-summary">
      <p>
        {running ? `Working: ${runStatus(run)}.` : run.state === "cancelled" ? "Cancelled." : run.state === "failed" ? "Stopped by an error." : "Done."}
        {counts.length ? ` ${counts.join(", ")}.` : ""}
      </p>
      {run.rendered?.length ? (
        <p>
          Keyframes {running ? "re-rendering" : "re-rendered"} for scene{run.rendered.length === 1 ? "" : "s"} {list(run.rendered)}
          {run.followOn?.length ? ` (${list(run.followOn)} because they open on a changed end frame)` : ""}.
          {run.checks === "queued" ? " The new keyframes are being checked." : ""}
          {run.checks === "automatic" ? " The project's keyframe check looks at them." : ""}
        </p>
      ) : null}
      {run.note ? <p className="text-amber-200/90">{run.note}</p> : null}
      {run.error ? <p className="text-red-300">{run.error}</p> : null}
      {notFixed.length ? (
        <details>
          <summary className="cursor-pointer text-amber-200/90">Why {notFixed.length} could not be fixed</summary>
          <ul className="mt-1 space-y-0.5 text-slate-400">
            {notFixed.map((item) => (
              <li key={keyOf(item.sceneId, item.depth, item.findingId)}>
                <a href={`#scene-${item.sceneId}`} className="underline decoration-dotted">Scene {item.sceneNumber}</a>
                {" "}<span className="font-mono text-[10px]">{item.code}</span>: {item.detail}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <button
        type="button"
        onClick={onStop}
        data-testid={running ? "fix-all-cancel" : "fix-all-dismiss"}
        className="rounded-md border border-white/15 px-3 py-1 text-slate-300 hover:border-white/30"
      >
        {running ? "Cancel" : "Dismiss"}
      </button>
    </div>
  );
}
