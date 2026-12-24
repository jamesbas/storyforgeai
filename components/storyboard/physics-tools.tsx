"use client";

import { useState } from "react";
import { ScenePicker } from "@/components/storyboard/scene-picker";
import { mayBePlain, needsSettling, poseConflicts, posesToReview } from "@/lib/agents/pose-review";
import { currentState } from "@/lib/agents/scene-state";
import type { ProjectRecord } from "@/lib/schemas/storyboard";

const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
export const sceneList = (numbers: readonly number[]): string => `scene${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")}`;

/**
 * Whether bodies could do what the board says, and one button to find out again.
 *
 * StoryForge checks what it writes by itself. This is for the rest: a board from
 * before the check existed, cards and prompts edited by hand, or another look.
 */
export function PhysicsTools({ projectId, record, disabled = false, onSaved, onBusyChange }: {
  projectId: string;
  record: ProjectRecord;
  /** Something else is using the planning model or the GPU for this project. */
  disabled?: boolean;
  onSaved: (record: ProjectRecord) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [running, setRunning] = useState<"check" | "fix" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const { project } = record;
  const scenes = record.storyboard?.scenes ?? [];
  const due = posesToReview(project, scenes, record.poseReviews);
  const unchecked = scenes.filter((_, i) => due.cards.includes(i) || due.prompts.includes(i));
  const found = new Map(scenes.map((scene) => [scene.id, poseConflicts(project, scenes, record.poseReviews, scene.id)]));
  const open = scenes.filter((scene) => found.get(scene.id)!.some(needsSettling));
  const plain = open.filter((scene) => found.get(scene.id)!.some(mayBePlain));
  const notes = [...found.values()].flat().filter((conflict) => !needsSettling(conflict)).length;
  const corrected = (record.poseFixes ?? []).filter((fix) => !fix.undone).length;
  const outdated = scenes.filter((scene) => record.sceneStates?.[scene.id]?.source === "user" && !currentState(record.sceneStates, scene));

  const run = async (sceneIds: readonly string[] | undefined, fix: boolean) => {
    setRunning(fix ? "fix" : "check");
    setMessage(null);
    setError(null);
    onBusyChange?.(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/physics`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...(sceneIds ? { sceneIds } : {}), fix }),
      });
      const body = (await res.json().catch(() => null)) as
        { record?: ProjectRecord; checked?: number; fixed?: number; open?: number; missed?: number[]; error?: string } | null;
      if (!res.ok || !body?.record) throw new Error(body?.error ?? `The physics check failed (HTTP ${res.status})`);
      onSaved(body.record);
      setMessage([
        fix ? `Corrected ${count(body.fixed ?? 0, "pose")}.` : `Checked ${count(body.checked ?? 0, "scene")}.`,
        body.open ? `${count(body.open, "pose")} left for you to settle, under Physics on the scene.` : "Nothing impossible is left.",
        body.missed?.length ? `The model gave nothing usable for ${sceneList(body.missed)}; check again to retry.` : "",
      ].filter(Boolean).join(" "));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The physics check failed");
    } finally {
      setRunning(null);
      onBusyChange?.(false);
    }
  };

  const off = disabled || running !== null;
  const button = "rounded-md border border-white/10 px-3 py-1.5 text-slate-200 hover:border-accent disabled:opacity-50";
  // A first look at part of a board is the common case; a second look at all of it is the other.
  const rest = unchecked.length && unchecked.length < scenes.length ? unchecked.map((scene) => scene.id) : undefined;
  return (
    <div className="mt-3 rounded-md border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-400" data-testid="physics-tools">
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Physics:{" "}
          {[
            open.length ? <span key="open" className="text-amber-200">to settle in {sceneList(open.map((scene) => scene.sceneNumber))}</span> : null,
            unchecked.length ? <span key="unchecked" className="text-amber-200">{open.length ? " · " : ""}{unchecked.length} of {count(scenes.length, "scene")} not checked yet</span> : null,
          ]}
          {!open.length && !unchecked.length ? <span className="text-slate-300">nothing to settle</span> : null}
          {notes ? <span className="text-slate-500"> · {count(notes, "note")}</span> : null}
          {corrected ? <span className="text-slate-500"> · {count(corrected, "pose")} corrected</span> : null}
        </span>
        <button type="button" onClick={() => void run(rest, false)} disabled={off} data-testid="physics-check" className={button}>
          {running === "check" ? "Checking…" : rest ? `Check the other ${rest.length}` : "Physics check"}
        </button>
        {plain.length ? (
          <button type="button" onClick={() => void run(plain.map((scene) => scene.id), true)} disabled={off} data-testid="physics-fix" className={button}>
            {running === "fix" ? "Correcting…" : "Correct the obvious ones"}
          </button>
        ) : null}
        {disabled && running === null ? <span className="text-slate-500">Available when the current run finishes.</span> : null}
      </div>
      <p className="mt-1 text-[11px] text-slate-500">
        A check looks for poses, contacts and holds a body could not manage, in the scene cards and the keyframe
        prompts, and changes nothing. Allow about three minutes for every six scenes.
        {plain.length ? " Correct the obvious ones changes only poses, and each change can be undone on its scene. Allow about a minute for each scene." : ""}
      </p>
      {scenes.length > 1 ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-slate-500 hover:text-slate-300">Choose scenes</summary>
          <div className="mt-2 space-y-2">
            <ScenePicker scenes={scenes} picked={picked} onChange={setPicked} testId="physics-scene-picker" />
            <button type="button" onClick={() => void run(picked, false)} disabled={off || !picked.length} className={button}>
              Check {count(picked.length, "scene")}
            </button>
          </div>
        </details>
      ) : null}
      {outdated.length ? (
        <p className="mt-1 text-[11px] text-amber-200/90">
          Your correction on {sceneList(outdated.map((scene) => scene.sceneNumber))} is not used, because the card has
          changed since. Open <strong>Physical state</strong> there to save it again or read the card.
        </p>
      ) : null}
      {message ? <p className="mt-1 text-[11px] text-emerald-300" role="status">{message}</p> : null}
      {error ? <p className="mt-1 text-[11px] text-red-300" role="alert">{error}</p> : null}
    </div>
  );
}