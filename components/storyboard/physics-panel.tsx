"use client";

import { useState } from "react";
import { needsSettling, playedTexts, poseConflicts, uncheckedScenes, usableSuggestions, type PoseProject } from "@/lib/agents/pose-review";
import type { PoseFix, PosePlace, PoseReviews } from "@/lib/schemas/pose-review";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";

type Change = PoseFix["changes"][number];
type Suggestion = { label: string; why?: string; story?: string; changes: Change[] };
type Asked = { where: PosePlace; problem: string; options: Suggestion[] };

const PLACE: Record<PosePlace, string> = { card: "Scene card", start: "Start frame", end: "End frame", edit: "End-frame edit", clip: "Clip" };
const FIELD: Record<string, string> = {
  storyBeat: "Card: beat", visualDescription: "Card: what we see", actionDescription: "Card: action",
  startFramePrompt: "Start frame", endFramePrompt: "End frame", endFrameEditPrompt: "End-frame edit", videoPromptSegment: "Clip",
};

/** The sentences that differ. A pose is a sentence or two in a prompt of forty. */
export function changedSentences(before: string, after: string): { removed: string[]; added: string[] } {
  const split = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const [was, is] = [split(before), split(after)];
  return { removed: was.filter((s) => !is.includes(s)), added: is.filter((s) => !was.includes(s)) };
}

function Changes({ changes, sceneNumbers, sceneId }: { changes: readonly Change[]; sceneNumbers: ReadonlyMap<string, number>; sceneId: string }) {
  return (
    <ul className="mt-1 space-y-1">
      {changes.map((change) => {
        const { removed, added } = changedSentences(change.before, change.after);
        const elsewhere = change.sceneId === sceneId ? "" : `Scene ${sceneNumbers.get(change.sceneId) ?? "?"} · `;
        return (
          <li key={`${change.sceneId}:${change.field}`} className="text-[11px] text-slate-400">
            <span className="text-slate-500">{elsewhere}{FIELD[change.field] ?? change.field}: </span>
            {removed.length ? <del className="bg-red-500/20 text-red-200">{removed.join(" ")}</del> : null}{" "}
            {added.length ? <ins className="bg-green-500/20 text-green-200 no-underline">{added.join(" ")}</ins> : null}
          </li>
        );
      })}
    </ul>
  );
}

const button = "rounded-md border border-white/15 px-2.5 py-1 text-[11px] text-slate-200 hover:border-accent disabled:opacity-50";

function Options({ options, sceneNumbers, sceneId, disabled, applying, onUse }: {
  options: readonly Suggestion[];
  sceneNumbers: ReadonlyMap<string, number>;
  sceneId: string;
  disabled: boolean;
  applying: boolean;
  onUse: (option: Suggestion) => void;
}) {
  return (
    <ul className="mt-2 space-y-2" data-testid="physics-options">
      {options.map((option) => (
        <li key={option.label} className="rounded border border-sky-400/30 bg-sky-400/5 p-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-[11px] text-sky-100">
              {option.label}{option.story ? <span className="text-amber-200"> ({option.story})</span> : null}
            </span>
            <button type="button" className={button} disabled={disabled} onClick={() => onUse(option)}>
              {applying ? "Changing…" : "Use this"}
            </button>
          </div>
          {option.why ? <p className="mt-1 text-[11px] text-slate-400">{option.why}</p> : null}
          <Changes changes={option.changes} sceneNumbers={sceneNumbers} sceneId={sceneId} />
        </li>
      ))}
    </ul>
  );
}

/**
 * One scene's physics: what a body could not do, ways to settle it, changing a
 * pose in your own words, and what has been corrected so far.
 */
export function PhysicsPanel({ projectId, project, scene, scenes, reviews, fixes = [], busy = false, onSaved, onBusyChange }: {
  projectId: string;
  project: PoseProject;
  scene: Scene;
  scenes: readonly Scene[];
  reviews?: PoseReviews;
  fixes?: readonly PoseFix[];
  busy?: boolean;
  onSaved?: (record: ProjectRecord) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [working, setWorking] = useState<string | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [wish, setWish] = useState("");
  const [target, setTarget] = useState<PosePlace>("card");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const conflicts = poseConflicts(project, scenes, reviews, scene.id).sort((a, b) => Number(needsSettling(b)) - Number(needsSettling(a)));
  const open = conflicts.filter(needsSettling).length;
  const notes = conflicts.length - open;
  const checked = !uncheckedScenes(project, scenes, reviews).has(scenes.findIndex((candidate) => candidate.id === scene.id));
  const played = playedTexts(project, scene);
  const places = (Object.keys(PLACE) as PosePlace[]).filter((where) => (where !== "edit" && where !== "clip") || played[where]);
  const made = fixes.filter((fix) => fix.sceneId === scene.id && !fix.undone);
  const numbers = new Map(scenes.map((candidate) => [candidate.id, candidate.sceneNumber]));
  const off = busy || working !== null;

  const send = async <T,>(name: string, url: string, body: unknown, then: (answer: T) => void) => {
    setWorking(name);
    setError(null);
    setMessage(null);
    onBusyChange?.(true);
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const answer = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
      if (!res.ok || !answer) throw new Error(answer?.error ?? `Failed (HTTP ${res.status})`);
      then(answer);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work");
    } finally {
      setWorking(null);
      onBusyChange?.(false);
    }
  };
  const act = <T,>(name: string, body: unknown, then: (answer: T) => void) =>
    send(name, `/api/projects/${projectId}/physics/${scene.id}`, body, then);

  const suggest = (where: PosePlace, problem: string, own?: string) => {
    setAsked(null);
    void act<{ options: Suggestion[] }>(`suggest:${where}:${problem}`, { action: "suggest", where, problem, ...(own ? { wish: own } : {}) }, ({ options }) => {
      setAsked({ where, problem, options });
      if (!options.length) setMessage("No way was found that passes the check. Say how you want it settled below, or edit the text by hand.");
    });
  };
  const apply = (option: Suggestion, about?: { where: PosePlace; why: string }) => {
    const place = about ? { where: about.where, problem: about.why } : asked;
    if (!place) return;
    void act<{ record: ProjectRecord; promptsLeft?: boolean }>("apply", {
      action: "apply", where: place.where, problem: place.problem, label: option.label, changes: option.changes,
    }, ({ record, promptsLeft }) => {
      setAsked(null);
      setWish("");
      setMessage(promptsLeft
        ? "Changed. The scene's other prompts could not be brought into line, so rewrite them before rendering."
        : place.where === "clip" ? "Changed. Render the clip again to see it."
          : `Changed${place.where === "card" ? ", and the scene's prompts with it" : ""}. Re-render the keyframes to see it.`);
      onSaved?.(record);
    });
  };
  const keep = (where: PosePlace, problem: string) =>
    void act<{ record: ProjectRecord }>("keep", { action: "keep", where, problem, kept: true }, ({ record }) => onSaved?.(record));
  const undo = (fixId: string) =>
    void act<{ record: ProjectRecord }>("undo", { action: "undo", fixId }, ({ record }) => { setMessage("Put back as it was."); onSaved?.(record); });
  const check = () =>
    void send<{ record: ProjectRecord; open: number }>("check", `/api/projects/${projectId}/physics`, { sceneIds: [scene.id], wait: true }, ({ record, open: left }) => {
      setMessage(left ? null : "Nothing here needs settling.");
      onSaved?.(record);
    });

  const choice = { sceneNumbers: numbers, sceneId: scene.id, disabled: off, applying: working === "apply", onUse: apply };
  const summary = open
    ? <span className="text-amber-200">{open} to settle</span>
    : !checked ? <span className="text-slate-500">not checked</span> : <span className="text-green-300">nothing to settle</span>;
  return (
    <details className="mt-3 rounded-md border border-white/10 bg-black/20" data-testid="physics-panel" data-scene-part="physics" open={open ? true : undefined}>
      <summary className="cursor-pointer px-3 py-2 text-xs text-slate-400 hover:text-slate-200">
        Physics: {summary}{notes ? <span className="text-slate-500"> · {notes} {notes === 1 ? "note" : "notes"}</span> : null}{made.length ? <span className="text-slate-500"> · {made.length} corrected</span> : null}
      </summary>
      <div className="space-y-3 px-3 pb-3">
        <button type="button" onClick={check} disabled={off} className={button} data-testid="physics-check-scene">
          {working === "check" ? "Checking…" : "Check this scene"}
        </button>

        {conflicts.map((conflict) => {
          const mine = asked && asked.where === conflict.where && asked.problem === conflict.why ? asked : null;
          const ready = usableSuggestions(scenes, conflict);
          return (
            <div key={`${conflict.where}:${conflict.why}`} data-testid={needsSettling(conflict) ? "physics-conflict" : "physics-note"}
              className={`rounded border p-2 ${needsSettling(conflict) ? "border-amber-400/30 bg-amber-400/5" : "border-white/10"}`}>
              <p className={`text-[11px] ${needsSettling(conflict) ? "text-amber-100" : "text-slate-400"}`}>
                <strong>{PLACE[conflict.where]}{needsSettling(conflict) ? "" : ", may not be a problem"}:</strong> {conflict.why}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={button} disabled={off} onClick={() => suggest(conflict.where, conflict.why)}>
                  {working === `suggest:${conflict.where}:${conflict.why}` ? "Finding ways…" : ready.length ? "Suggest other ways" : "Suggest ways to fix it"}
                </button>
                <button type="button" className={button} disabled={off} onClick={() => keep(conflict.where, conflict.why)}>Leave it as it is</button>
              </div>
              {mine?.options.length ? <Options options={mine.options} {...choice} />
                : ready.length ? <Options options={ready} {...choice} onUse={(option) => apply(option, conflict)} /> : null}
            </div>
          );
        })}

        <form className="space-y-1" onSubmit={(e) => { e.preventDefault(); if (wish.trim()) suggest(target, conflicts.find((c) => c.where === target)?.why ?? "", wish.trim()); }}>
          <label className="block text-[11px] text-slate-500" htmlFor={`physics-wish-${scene.id}`}>
            Change a pose in your own words. It is checked before you see it.
          </label>
          <div className="flex flex-wrap gap-2">
            <select aria-label="What to change" value={target} disabled={off} onChange={(e) => setTarget(e.target.value as PosePlace)}
              className="rounded-md border border-white/10 bg-canvas px-2 py-1 text-[11px] text-slate-200">
              {places.map((where) => <option key={where} value={where}>{PLACE[where]}</option>)}
            </select>
            <input id={`physics-wish-${scene.id}`} value={wish} maxLength={600} disabled={off} onChange={(e) => setWish(e.target.value)}
              placeholder="Have him kneel instead" className="min-w-48 flex-1 rounded-md border border-white/10 bg-canvas px-2 py-1 text-[11px] text-slate-200" />
            <button type="submit" className={button} disabled={off || !wish.trim()}>
              {working?.startsWith("suggest:") ? "Working…" : "Suggest"}
            </button>
          </div>
          {asked?.options.length && !conflicts.some((c) => c.where === asked.where && c.why === asked.problem) ? <Options options={asked.options} {...choice} /> : null}
        </form>

        {made.length ? (
          <div>
            <p className="text-[11px] text-slate-500">Corrected on this scene</p>
            <ul className="mt-1 space-y-2">
              {made.map((fix) => (
                <li key={fix.id} className="rounded border border-white/10 p-2" data-testid="physics-fix">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-[11px] text-slate-200">{fix.label}{fix.by === "auto" ? <span className="text-slate-500"> · by StoryForge</span> : null}</span>
                    <button type="button" className={button} disabled={off} onClick={() => undo(fix.id)}>Undo</button>
                  </div>
                  {fix.problem ? <p className="mt-1 text-[11px] text-slate-500">{fix.problem}</p> : null}
                  <Changes changes={fix.changes} sceneNumbers={numbers} sceneId={scene.id} />
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {message ? <p className="text-[11px] text-emerald-300" role="status">{message}</p> : null}
        {error ? <p className="text-[11px] text-red-300" role="alert">{error}</p> : null}
      </div>
    </details>
  );
}
