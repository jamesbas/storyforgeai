"use client";

import { useState } from "react";
import { ScenePicker } from "@/components/storyboard/scene-picker";
import { mayBePlain, needsSettling, poseConflicts, uncheckedScenes, usableSuggestions } from "@/lib/agents/pose-review";
import { currentState } from "@/lib/agents/scene-state";
import { framesOutOfDate } from "@/lib/media/frame-staleness";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { AgentRun, AgentRunResult } from "@/lib/services/agent-runs";

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const sceneList = (numbers: readonly number[]): string => `scene${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")}`;
const PLACE = { card: "Scene card", start: "Start frame prompt", end: "End frame prompt", edit: "End-frame edit", clip: "Clip prompt" } as const;
/** The jobs these buttons start, by the names they run under. */
export const PHYSICS_JOBS: readonly string[] = ["Physics check", "Fixing physics", "Using the suggested fixes"];

type Job = { sceneIds?: readonly string[]; fix?: boolean; accept?: boolean };

/**
 * Whether bodies could do what the board says, and putting it right.
 *
 * StoryForge checks what it writes by itself. This is for the rest: a board from
 * before the check existed, text edited by hand, and whatever needs somebody to
 * agree to it. Each job runs on the server and says where it is as it goes; the
 * page may be left or reloaded meanwhile.
 */
export function PhysicsTools({ projectId, record, disabled = false, run = null, last = null, onStarted, onRenderKeyframes }: {
  projectId: string;
  record: ProjectRecord;
  /** Something else is using the planning model or the GPU for this project. */
  disabled?: boolean;
  /** What the server is doing for this project, and how the last job ended. */
  run?: AgentRun | null;
  last?: AgentRunResult | null;
  /** A job has begun, so whoever follows the server should look now. */
  onStarted?: () => void;
  /** Absent where the project renders no keyframes. */
  onRenderKeyframes?: (sceneIds: string[]) => void;
}) {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [passedOver, setPassedOver] = useState<ReadonlySet<string>>(new Set());
  const { project } = record;
  const scenes = record.storyboard?.scenes ?? [];
  const due = uncheckedScenes(project, scenes, record.poseReviews);
  const unchecked = scenes.filter((_, i) => due.has(i));
  const found = scenes.flatMap((scene) => poseConflicts(project, scenes, record.poseReviews, scene.id).map((conflict) => ({ scene, conflict })));
  const open = found.filter(({ conflict }) => needsSettling(conflict));
  const openScenes = scenes.filter((scene) => open.some((entry) => entry.scene === scene));
  const untried = scenes.filter((scene) => open.some((entry) => entry.scene === scene && mayBePlain(entry.conflict)));
  const offered = open.flatMap(({ scene, conflict }) => {
    const [option] = usableSuggestions(scenes, conflict);
    return option ? [{ scene, conflict, option }] : [];
  });
  const accepted = offered.filter(({ scene }) => !passedOver.has(scene.id));
  const notes = found.length - open.length;
  const corrected = (record.poseFixes ?? []).filter((fix) => !fix.undone).length;
  const outdated = scenes.filter((scene) => record.sceneStates?.[scene.id]?.source === "user" && !currentState(record.sceneStates, scene));
  const old = scenes.filter((scene) => framesOutOfDate(record, scene).length);

  const start = async ({ sceneIds, fix = false, accept = false }: Job) => {
    setStarting(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/physics`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(sceneIds ? { sceneIds } : {}), ...(fix ? { fix } : {}), ...(accept ? { accept } : {}) }),
      });
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(body?.error ?? `The physics check failed (HTTP ${res.status})`);
      onStarted?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The physics check failed");
    } finally {
      setStarting(false);
    }
  };

  const running = PHYSICS_JOBS.includes(run?.agentName ?? "");
  const off = disabled || starting || running;
  const button = "rounded-md border border-white/10 px-3 py-1.5 text-slate-200 hover:border-accent disabled:opacity-50";
  const main = "rounded-md bg-accent-solid px-3 py-1.5 font-semibold text-white disabled:opacity-50";
  // A first look at part of a board is the common case; a second look at all of it is the other.
  const rest = unchecked.length && unchecked.length < scenes.length ? unchecked.map((scene) => scene.id) : undefined;
  const ended = last && PHYSICS_JOBS.includes(last.agentName) && !running ? last : null;
  return (
    <div className="mt-3 space-y-2 rounded-md border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-400" data-testid="physics-tools">
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Physics:{" "}
          {[
            open.length ? <span key="open" className="text-amber-200">{count(open.length, "problem")} to settle in {sceneList(openScenes.map((scene) => scene.sceneNumber))}</span> : null,
            unchecked.length ? <span key="unchecked" className="text-amber-200">{open.length ? " · " : ""}{unchecked.length} of {count(scenes.length, "scene")} not checked yet</span> : null,
          ]}
          {!open.length && !unchecked.length ? <span className="text-slate-300">nothing to settle</span> : null}
          {notes ? <span className="text-slate-500"> · {count(notes, "note")}</span> : null}
          {corrected ? <span className="text-slate-500"> · {count(corrected, "pose")} corrected</span> : null}
        </span>
        <button type="button" onClick={() => void start({ sceneIds: rest })} disabled={off} data-testid="physics-check" className={button}>
          {rest ? `Check the other ${rest.length}` : "Physics check"}
        </button>
      </div>
      <p className="text-[11px] text-slate-500">
        A check reads the scene cards, the keyframe prompts and how each scene plays from one picture to the other, for
        poses, contacts and holds a body could not manage, a step out of order, or a touch given to the wrong person. It
        changes nothing. Allow about five minutes for every six scenes.
      </p>
      {ended ? <p className={`text-[11px] ${ended.failed ? "text-red-300" : "text-emerald-300"}`} role={ended.failed ? "alert" : "status"}>{ended.message}</p> : null}
      {error ? <p className="text-[11px] text-red-300" role="alert">{error}</p> : null}

      {untried.length ? (
        <div className="rounded border border-white/10 p-2">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void start({ sceneIds: untried.map((scene) => scene.id), fix: true })} disabled={off} data-testid="physics-fix" className={offered.length ? button : main}>
              Fix {count(open.filter(({ conflict }) => mayBePlain(conflict)).length, "problem")} for me
            </button>
            <span className="text-[11px]">About two minutes each.</span>
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Looks for a fix to each one. {project.physicalFixes === "all" ? "A fix that keeps who does what" : "A fix that only changes a pose"} is made for you, in the
            scene card and its prompts; any other is kept here as a suggestion. It does not redo keyframes.
          </p>
        </div>
      ) : null}

      {offered.length ? (
        <div className="rounded border border-sky-400/30 bg-sky-400/5 p-2" data-testid="physics-offered">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={() => void start({ sceneIds: [...new Set(accepted.map(({ scene }) => scene.id))], accept: true })} disabled={off || !accepted.length} data-testid="physics-accept" className={main}>
              {accepted.length === 1 ? "Use the suggested fix" : `Use ${accepted.length === offered.length ? "all" : "these"} ${accepted.length} suggested fixes`}
            </button>
            <span className="text-[11px]">Each passed the physics check, but changes more than a pose, or how the clip plays. Untick a scene to leave it out.</span>
          </div>
          <ul className="mt-2 space-y-1.5">
            {offered.map(({ scene, conflict, option }) => (
              <li key={`${scene.id}:${conflict.where}:${conflict.why}`} className="flex items-start gap-2">
                <input type="checkbox" className="mt-0.5 accent-accent" checked={!passedOver.has(scene.id)} disabled={off}
                  aria-label={`Use the suggestions for scene ${scene.sceneNumber}`}
                  onChange={(e) => setPassedOver((now) => { const next = new Set(now); if (e.target.checked) next.delete(scene.id); else next.add(scene.id); return next; })} />
                <span>
                  <a href={`#scene-${scene.id}`} className="text-slate-200 underline hover:text-white">Scene {scene.sceneNumber}</a>, {PLACE[conflict.where].toLowerCase()}:{" "}
                  <span className="text-sky-100">{option.label}</span>
                  {option.story ? <span className="text-amber-200"> ({option.story})</span> : null}
                  <span className="block text-[11px] text-slate-500">{conflict.why}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {old.length && onRenderKeyframes ? (
        <div className="flex flex-wrap items-center gap-3 rounded border border-white/10 p-2" data-testid="physics-old-keyframes">
          <button type="button" onClick={() => onRenderKeyframes(old.map((scene) => scene.id))} disabled={off} className={open.length ? button : main}>
            Re-render keyframes for {count(old.length, "changed scene")}
          </button>
          <span className="text-[11px]">{sceneList(old.map((scene) => scene.sceneNumber))}: the prompts have changed since these pictures were made.</span>
        </div>
      ) : null}

      {disabled && !running ? <p className="text-[11px] text-slate-500">Available when the current run finishes.</p> : null}
      {scenes.length > 1 ? (
        <details>
          <summary className="cursor-pointer text-[11px] text-slate-500 hover:text-slate-300">Check only some scenes</summary>
          <div className="mt-2 space-y-2">
            <ScenePicker scenes={scenes} picked={picked} onChange={setPicked} testId="physics-scene-picker" />
            <button type="button" onClick={() => void start({ sceneIds: picked })} disabled={off || !picked.length} className={button}>
              Check {count(picked.length, "scene")}
            </button>
          </div>
        </details>
      ) : null}
      {outdated.length ? (
        <p className="text-[11px] text-amber-200/90">
          Your correction on {sceneList(outdated.map((scene) => scene.sceneNumber))} is not used, because the card has
          changed since. Open <strong>Physical state</strong> there to save it again or read the card.
        </p>
      ) : null}
    </div>
  );
}