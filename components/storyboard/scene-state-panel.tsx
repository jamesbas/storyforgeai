"use client";

import { useState } from "react";
import { stateSummary } from "@/lib/agents/scene-state";
import {
  HAND_ACTIONS, HAND_HEIGHTS, POSTURES, RESTRAINT_STATES,
  type FrameState, type HandState, type ObjectState, type PersonState, type SceneState, type StateChange,
} from "@/lib/schemas/scene-state";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";
import { cardFingerprint } from "@/lib/storyboard/card-fingerprint";

type Draft = { start: FrameState; end: FrameState; changes: StateChange[] };
type Frame = "start" | "end";

const EMPTY: Draft = { start: { people: [], objects: [] }, end: { people: [], objects: [] }, changes: [] };
const NEW_HAND: HandState = { does: "unstated", target: "", height: "unstated" };
const NEW_PERSON: PersonState = {
  name: "", posture: "unstated", place: "", leftHand: NEW_HAND, rightHand: NEW_HAND,
  restraint: { state: "unstated", by: "", to: "" },
};
const NEW_OBJECT: ObjectState = { name: "", holder: "", where: "" };
const NEW_CHANGE: StateChange = { subject: "", change: "", cause: "" };

const draftOf = (state: SceneState | undefined): Draft =>
  state ? { start: state.start, end: state.end, changes: state.changes } : EMPTY;
const words = (value: string): string => value.replace(/_/g, " ");

const fieldClass = "rounded-md border border-white/10 bg-canvas px-2 py-1 text-xs text-slate-200";
const smallButton = "rounded-md border border-white/15 px-2 py-1 text-xs hover:border-accent disabled:opacity-50";

function Choice<T extends string>({ label, value, options, disabled, onChange }: {
  label: string; value: T; options: readonly T[]; disabled: boolean; onChange: (next: T) => void;
}) {
  return (
    <select aria-label={label} value={value} disabled={disabled} className={fieldClass}
      onChange={(event) => onChange(event.target.value as T)}>
      {options.map((option) => <option key={option} value={option}>{words(option)}</option>)}
    </select>
  );
}

function Text({ label, value, placeholder, disabled, onChange }: {
  label: string; value: string; placeholder: string; disabled: boolean; onChange: (next: string) => void;
}) {
  return (
    <input type="text" aria-label={label} value={value} placeholder={placeholder} disabled={disabled}
      maxLength={200} className={`${fieldClass} min-w-0 flex-1`} onChange={(event) => onChange(event.target.value)} />
  );
}

/**
 * Where each person and object is when the scene opens and ends.
 *
 * Read from the card by the Scene State Reader and correctable here, because
 * the prompts and the Scene Check rely on it: a wrong reading would otherwise
 * put a wrong sentence in a keyframe with no way to take it out.
 */
export function SceneStatePanel({ scene, projectId, state, busy = false, onSaved }: {
  scene: Scene;
  projectId: string;
  state?: SceneState;
  busy?: boolean;
  onSaved?: (record: ProjectRecord) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => draftOf(state));
  const [working, setWorking] = useState<"save" | "read" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Compared as text: the record is replaced on every poll, and an edit under
  // way must survive that.
  const incoming = JSON.stringify(state ?? null);
  const [seen, setSeen] = useState(incoming);
  if (incoming !== seen) {
    setSeen(incoming);
    setDraft(draftOf(state));
  }

  const disabled = busy || working !== null;
  const outOfDate = state !== undefined && state.card !== cardFingerprint(scene);
  const edit = (next: (draft: Draft) => Draft) => {
    setSaved(false);
    setError(null);
    setDraft(next);
  };
  const editFrame = (frame: Frame, next: (state: FrameState) => FrameState) =>
    edit((current) => ({ ...current, [frame]: next(current[frame]) }));
  const editPerson = (frame: Frame, index: number, patch: Partial<PersonState>) =>
    editFrame(frame, (now) => ({ ...now, people: now.people.map((p, i) => (i === index ? { ...p, ...patch } : p)) }));
  const editObject = (frame: Frame, index: number, patch: Partial<ObjectState>) =>
    editFrame(frame, (now) => ({ ...now, objects: now.objects.map((o, i) => (i === index ? { ...o, ...patch } : o)) }));
  const editChange = (index: number, patch: Partial<StateChange>) =>
    edit((now) => ({ ...now, changes: now.changes.map((c, i) => (i === index ? { ...c, ...patch } : c)) }));

  const send = async (kind: "save" | "read") => {
    setWorking(kind);
    setError(null);
    setSaved(false);
    try {
      const named = (frame: FrameState): FrameState => ({
        people: frame.people.filter((person) => person.name.trim()),
        objects: frame.objects.filter((object) => object.name.trim())
          .map((object) => ({ ...object, holder: object.holder.trim() || "unstated" })),
      });
      const res = await fetch(`/api/projects/${projectId}/scenes/${scene.id}/state`, kind === "read"
        ? { method: "POST" }
        : {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              start: named(draft.start), end: named(draft.end),
              changes: draft.changes.filter((change) => change.subject.trim() && change.cause.trim()),
            }),
          });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error ?? `Failed (HTTP ${res.status})`);
      setSaved(kind === "save");
      onSaved?.(body as ProjectRecord);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setWorking(null);
    }
  };

  const hand = (frame: Frame, index: number, person: PersonState, key: "leftHand" | "rightHand") => {
    const side = key === "leftHand" ? "Left hand" : "Right hand";
    const set = (patch: Partial<HandState>) => editPerson(frame, index, { [key]: { ...person[key], ...patch } });
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="w-20 text-xs text-slate-500">{side}</span>
        <Choice label={`${side} does`} value={person[key].does} options={HAND_ACTIONS} disabled={disabled} onChange={(does) => set({ does })} />
        <Text label={`${side} target`} value={person[key].target} placeholder="what it holds or reaches for" disabled={disabled} onChange={(target) => set({ target })} />
        <Choice label={`${side} height`} value={person[key].height} options={HAND_HEIGHTS} disabled={disabled} onChange={(height) => set({ height })} />
      </div>
    );
  };

  const frameEditor = (frame: Frame) => (
    <fieldset className="mt-3 rounded-md border border-white/10 p-2" data-testid={`scene-state-${frame}`}>
      <legend className="px-1 text-xs font-semibold text-slate-300">
        {frame === "start" ? "When the scene opens" : "When the scene ends"}
      </legend>
      {draft[frame].people.map((person, index) => (
        <div key={index} className="mb-3 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Text label="Person" value={person.name} placeholder="name" disabled={disabled} onChange={(name) => editPerson(frame, index, { name })} />
            <Choice label="Posture" value={person.posture} options={POSTURES} disabled={disabled} onChange={(posture) => editPerson(frame, index, { posture })} />
            <Text label="Place" value={person.place} placeholder="where they are" disabled={disabled} onChange={(place) => editPerson(frame, index, { place })} />
            <button type="button" disabled={disabled} className={smallButton} aria-label={`Remove ${person.name || "person"}`}
              onClick={() => editFrame(frame, (now) => ({ ...now, people: now.people.filter((_, i) => i !== index) }))}>
              Remove
            </button>
          </div>
          {hand(frame, index, person, "leftHand")}
          {hand(frame, index, person, "rightHand")}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="w-20 text-xs text-slate-500">Held</span>
            <Choice label="Restraint" value={person.restraint.state} options={RESTRAINT_STATES} disabled={disabled}
              onChange={(next) => editPerson(frame, index, { restraint: { ...person.restraint, state: next } })} />
            <Text label="Held by" value={person.restraint.by} placeholder="by what" disabled={disabled}
              onChange={(by) => editPerson(frame, index, { restraint: { ...person.restraint, by } })} />
            <Text label="Fixed to" value={person.restraint.to} placeholder="fixed to what" disabled={disabled}
              onChange={(to) => editPerson(frame, index, { restraint: { ...person.restraint, to } })} />
          </div>
        </div>
      ))}
      {draft[frame].objects.map((object, index) => (
        <div key={index} className="mb-1.5 flex flex-wrap items-center gap-1.5">
          <Text label="Object" value={object.name} placeholder="object" disabled={disabled} onChange={(name) => editObject(frame, index, { name })} />
          <Text label="Who has it" value={object.holder} placeholder="who has it, or nobody" disabled={disabled} onChange={(holder) => editObject(frame, index, { holder })} />
          <Text label="Where it is" value={object.where} placeholder="where" disabled={disabled} onChange={(where) => editObject(frame, index, { where })} />
          <button type="button" disabled={disabled} className={smallButton} aria-label={`Remove ${object.name || "object"}`}
            onClick={() => editFrame(frame, (now) => ({ ...now, objects: now.objects.filter((_, i) => i !== index) }))}>
            Remove
          </button>
        </div>
      ))}
      <div className="flex gap-2">
        <button type="button" disabled={disabled} className={smallButton}
          onClick={() => editFrame(frame, (now) => ({ ...now, people: [...now.people, NEW_PERSON] }))}>
          Add person
        </button>
        <button type="button" disabled={disabled} className={smallButton}
          onClick={() => editFrame(frame, (now) => ({ ...now, objects: [...now.objects, NEW_OBJECT] }))}>
          Add object
        </button>
      </div>
    </fieldset>
  );

  return (
    <details className="mt-3 text-sm" data-testid="scene-state">
      <summary className="cursor-pointer text-slate-300">
        Physical state
        <span className="ml-2 text-xs text-slate-500">{state ? stateSummary(state) : "not read yet"}</span>
        {state?.source === "user" ? (
          <span className="ml-2 rounded bg-sky-500/20 px-1.5 py-0.5 text-[11px] text-sky-200">Edited by you</span>
        ) : null}
        {outOfDate ? (
          <span className="ml-2 rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] text-amber-200">Card changed since</span>
        ) : null}
      </summary>

      <p className="mt-2 text-xs text-slate-500">
        Who is held and by what, who has each object, and where the hands are. The keyframe and clip
        prompts and the Scene Check use it, so correct it here if the card was read wrongly. Leave
        anything the card does not say as <strong>unstated</strong>: it is never checked. Where this
        scene carries on from the last one, that scene&apos;s ending fills the gaps.
      </p>
      {outOfDate ? (
        <p className="mt-2 text-xs text-amber-300">
          {state.source === "user"
            ? "The card has changed since you edited this, so it is not being used. Save it again if it is still right, or read the card again."
            : "The card has changed since it was read, so this is not being used. It is read again when prompts are next written, or now with the button below."}
        </p>
      ) : null}

      {frameEditor("start")}
      {frameEditor("end")}

      <fieldset className="mt-3 rounded-md border border-white/10 p-2" data-testid="scene-state-changes">
        <legend className="px-1 text-xs font-semibold text-slate-300">What changes in between</legend>
        {draft.changes.map((change, index) => (
          <div key={index} className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <Text label="Who or what changes" value={change.subject} placeholder="who or what" disabled={disabled} onChange={(subject) => editChange(index, { subject })} />
            <Text label="Change" value={change.change} placeholder="what changes" disabled={disabled} onChange={(next) => editChange(index, { change: next })} />
            <Text label="Cause" value={change.cause} placeholder="what makes it happen" disabled={disabled} onChange={(cause) => editChange(index, { cause })} />
            <button type="button" disabled={disabled} className={smallButton} aria-label={`Remove change ${index + 1}`}
              onClick={() => edit((now) => ({ ...now, changes: now.changes.filter((_, i) => i !== index) }))}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" disabled={disabled} className={smallButton}
          onClick={() => edit((now) => ({ ...now, changes: [...now.changes, NEW_CHANGE] }))}>
          Add change
        </button>
      </fieldset>

      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={() => void send("save")} disabled={disabled}
          className="rounded-md border border-white/15 px-3 py-1.5 text-xs font-semibold hover:border-accent disabled:opacity-50">
          {working === "save" ? "Saving…" : "Save physical state"}
        </button>
        <button type="button" onClick={() => void send("read")} disabled={disabled}
          className="rounded-md border border-white/15 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50">
          {working === "read" ? "Reading…" : state ? "Read the card again" : "Read the card"}
        </button>
        {busy ? <span className="self-center text-xs text-slate-500">Available when the current run finishes.</span> : null}
      </div>
      {saved ? (
        <p className="mt-2 text-xs text-emerald-300">
          Saved. The Scene Check uses it now; the prompts use it when they are next written.
        </p>
      ) : null}
      {error ? <p className="mt-2 text-xs text-red-300">{error}</p> : null}
    </details>
  );
}