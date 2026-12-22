"use client";

import { useState } from "react";
import { currentState, unreadScenes } from "@/lib/agents/scene-state";
import type { SceneStates } from "@/lib/schemas/scene-state";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";

const cards = (n: number): string => `${n} ${n === 1 ? "card" : "cards"}`;
const sceneList = (numbers: readonly number[]): string => `scene${numbers.length === 1 ? "" : "s"} ${numbers.join(", ")}`;

/**
 * How many scene cards have been read for the physical checks, and the way to
 * read the rest at once.
 *
 * Cards are read when prompts are written, so a project that turned the checks
 * on afterwards has none read, and the only other ways to fix that were one
 * scene at a time or a rewrite that replaces every prompt.
 */
export function PhysicalStateTools({ projectId, scenes, states, disabled = false, onSaved, onBusyChange }: {
  projectId: string;
  scenes: readonly Scene[];
  states?: SceneStates;
  /** Something else is using the planning model or the GPU for this project. */
  disabled?: boolean;
  onSaved: (record: ProjectRecord) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [reading, setReading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const unread = unreadScenes(scenes, states);
  const outdated = scenes.filter((scene) => states?.[scene.id]?.source === "user" && !currentState(states, scene));

  const readAll = async () => {
    setReading(true);
    setMessage(null);
    setError(null);
    onBusyChange?.(true);
    try {
      const res = await fetch(`/api/projects/${projectId}/scene-states`, { method: "POST" });
      const body = (await res.json().catch(() => null)) as
        { record?: ProjectRecord; read?: number; missed?: number[]; error?: string } | null;
      if (!res.ok || !body?.record) throw new Error(body?.error ?? `Could not read the cards (HTTP ${res.status})`);
      onSaved(body.record);
      const missed = body.missed ?? [];
      setMessage(`Read ${cards(body.read ?? 0)}. Your prompts were not changed.` +
        (missed.length ? ` The model gave nothing usable for ${sceneList(missed)}; press again to retry.` : " Run a scene check to see what it finds."));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read the cards");
    } finally {
      setReading(false);
      onBusyChange?.(false);
    }
  };

  return (
    <div className="mt-3 rounded-md border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-400" data-testid="physical-state-tools">
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Physical checks:{" "}
          {unread.length
            ? <span className="text-amber-200">{unread.length} of {cards(scenes.length)} not read yet</span>
            : <span className="text-slate-300">every card is read</span>}
        </span>
        {unread.length ? (
          <button type="button" onClick={() => void readAll()} disabled={disabled || reading} data-testid="read-all-cards"
            className="rounded-md border border-white/10 px-3 py-1.5 text-slate-200 hover:border-accent disabled:opacity-50">
            {reading ? "Reading the cards…" : unread.length === scenes.length ? "Read all cards" : `Read the other ${unread.length}`}
          </button>
        ) : null}
        {disabled && !reading && unread.length ? <span className="text-slate-500">Available when the current run finishes.</span> : null}
      </div>
      {unread.length ? (
        <p className="mt-1 text-[11px] text-slate-500">
          Records who is held, who has what and where the hands are, so a scene check can look for
          mistakes in them. About one short planning call for every six cards; your prompts are left
          alone. A scene check also reads them first.
        </p>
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