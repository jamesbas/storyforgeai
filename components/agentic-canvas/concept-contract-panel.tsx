"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AsyncStatus } from "@/components/shared/async-status";
import { RunError } from "@/components/shared/run-error";
import {
  ADHERENCE_MODES,
  type AdherenceMode,
  type ConceptContract,
  type Requirement,
} from "@/lib/schemas/concept-contract";
import type { ProjectRecord } from "@/lib/schemas/storyboard";

/**
 * Review and approve the facts the concept must keep (SPEC-013 slice 4).
 *
 * Edits are held here until saved. A contract binds nothing until it is
 * approved, and the copy below says so at every step, because the point of the
 * panel is that the user — not the reader that proposed the lists — decides
 * what the agents are held to.
 */

type Draft = Pick<ConceptContract, "adherence" | "requirements" | "proposals" | "flexible" | "questions">;

const ADHERENCE: Record<AdherenceMode, { label: string; detail: string }> = {
  strict: { label: "Strict", detail: "Every requirement holds, hard and soft." },
  balanced: {
    label: "Balanced",
    detail: "Hard requirements hold; a soft one may give way where the story needs it.",
  },
  exploratory: { label: "Exploratory", detail: "Hard requirements hold; soft ones are preferences." },
};

function draftOf(contract: ConceptContract): Draft {
  // Plain data, so a JSON round trip is a deep copy wherever this renders.
  return JSON.parse(JSON.stringify({
    adherence: contract.adherence,
    requirements: contract.requirements,
    proposals: contract.proposals,
    flexible: contract.flexible,
    questions: contract.questions,
  })) as Draft;
}

function sourceLine(requirement: Requirement): string {
  const quote = requirement.source.quote ? `“${requirement.source.quote}”` : "";
  switch (requirement.source.kind) {
    case "original_concept":
      return `From your concept: ${quote}`;
    case "accepted_suggestion":
      return `From the suggestion you accepted: ${quote}`;
    default:
      return quote ? `Kept by you: ${quote}` : "Added by you";
  }
}

const blankRequirement = (): Requirement => ({
  id: "",
  kind: "state",
  statement: "",
  strength: "hard",
  source: { kind: "user_approved" },
  entityIds: [],
  observable: "when_in_shot",
});

const button =
  "rounded-md border border-white/15 px-3 py-1.5 text-xs text-slate-200 hover:border-accent disabled:opacity-50";
const field =
  "w-full rounded-md border border-white/10 bg-canvas px-2 py-1 text-sm outline-none focus:border-accent";

export function ConceptContractPanel({
  projectId,
  record,
  locked,
  onRecord,
  findOnLoad = false,
}: {
  projectId: string;
  record: ProjectRecord;
  /** Another run holds the project; nothing here may start or save. */
  locked: boolean;
  onRecord: (next: ProjectRecord) => void;
  /** Start finding requirements on arrival, as the New Project form asks. */
  findOnLoad?: boolean;
}) {
  const contract = record.conceptContract;
  const storedKey = contract ? JSON.stringify(contract) : "";
  const [seenKey, setSeenKey] = useState(storedKey);
  const [draft, setDraft] = useState<Draft | null>(contract ? draftOf(contract) : null);
  const [working, setWorking] = useState<"find" | "save" | null>(null);
  const [confirmingFind, setConfirmingFind] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  // Take the stored lists afresh only when they change, so a reload caused by
  // some other agent finishing does not throw away edits in progress.
  if (seenKey !== storedKey) {
    setSeenKey(storedKey);
    setDraft(contract ? draftOf(contract) : null);
  }

  const dirty = Boolean(contract && draft && JSON.stringify(draftOf(contract)) !== JSON.stringify(draft));
  const disabled = locked || working !== null;

  const request = useCallback(
    async (url: string, init: RequestInit, fallback: string): Promise<ProjectRecord | null> => {
      const res = await fetch(url, init);
      const body = (await res.json().catch(() => null)) as (ProjectRecord & { error?: string }) | null;
      if (!res.ok || !body) throw new Error(body?.error ?? fallback);
      return body;
    },
    [],
  );

  const find = useCallback(async () => {
    setConfirmingFind(false);
    setWorking("find");
    setError(null);
    setStatus("Reading your concept for the facts it must keep…");
    try {
      const next = await request(
        `/api/projects/${projectId}/concept-contract/extract`,
        { method: "POST" },
        "Could not find the concept's requirements.",
      );
      if (!next) return;
      onRecord(next);
      const found = next.conceptContract;
      setStatus(
        found && (found.requirements.length || found.proposals.length)
          ? `Found ${found.requirements.length} requirement${found.requirements.length === 1 ? "" : "s"}` +
              (found.proposals.length ? ` and ${found.proposals.length} from the suggestion you accepted` : "") +
              ". Review them, then approve."
          : "Nothing was found to keep. Add requirements by hand, or check that a planning model is configured.",
      );
    } catch (e) {
      setStatus(null);
      setError(e instanceof Error ? e.message : "Could not find the concept's requirements.");
    } finally {
      setWorking(null);
    }
  }, [onRecord, projectId, request]);

  const save = useCallback(
    async (content: Draft, approve: boolean, done: string) => {
      setWorking("save");
      setError(null);
      try {
        const next = await request(
          `/api/projects/${projectId}/concept-contract`,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...content, approve }),
          },
          "Could not save the requirements.",
        );
        if (next) onRecord(next);
        setStatus(done);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not save the requirements.");
      } finally {
        setWorking(null);
      }
    },
    [onRecord, projectId, request],
  );

  const started = useRef(false);
  useEffect(() => {
    if (!findOnLoad || started.current || contract || locked) return;
    started.current = true;
    // Once is enough: a refresh must not ask again.
    window.history.replaceState(null, "", window.location.pathname);
    void find();
  }, [contract, find, findOnLoad, locked]);

  const update = (change: (current: Draft) => Draft) => setDraft((current) => (current ? change(current) : current));
  const editRequirement = (index: number, patch: Partial<Requirement>) =>
    update((current) => ({
      ...current,
      requirements: current.requirements.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));

  const approved = contract?.approval === "approved";
  const state = !contract
    ? "Not found yet"
    : approved
      ? dirty ? `Approved, revision ${contract.revision} — unsaved changes` : `Approved, revision ${contract.revision} — followed by every planning agent`
      : dirty ? "Draft — unsaved changes" : "Draft — not applied yet";

  return (
    <section
      data-testid="concept-contract"
      aria-labelledby="concept-contract-heading"
      className="space-y-3 rounded-lg border border-white/10 bg-panel/40 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="concept-contract-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-400">
            Concept requirements
          </h2>
          <p className="mt-1 text-xs text-slate-500">
            The facts your film must keep, drawn from your concept as you typed it. Once you approve
            them, every planning agent treats them as more important than any other plan. Until
            then they change nothing.
          </p>
        </div>
        <span
          data-testid="concept-contract-state"
          className={`rounded-full px-2 py-0.5 text-[11px] ${approved && !dirty ? "bg-emerald-500/15 text-emerald-200" : "bg-white/5 text-slate-300"}`}
        >
          {state}
        </span>
      </div>

      {!record.conceptOrigin ? (
        <p className="text-[11px] text-slate-500">
          This project was created before StoryForge kept the concept as you typed it, so the saved
          concept counts as yours.
        </p>
      ) : null}

      <RunError message={error} />
      <AsyncStatus testId="concept-contract-status" message={status} busy={working !== null} />

      {!contract || !draft ? (
        <button type="button" onClick={() => void find()} disabled={disabled} className={button}>
          {working === "find" ? "Finding requirements…" : "Find requirements"}
        </button>
      ) : (
        <div className="space-y-4">
          <div>
            <label htmlFor="concept-adherence" className="block text-xs font-medium text-slate-300">
              How closely the agents follow them
            </label>
            <select
              id="concept-adherence"
              value={draft.adherence}
              disabled={disabled}
              onChange={(e) => update((current) => ({ ...current, adherence: e.target.value as AdherenceMode }))}
              className="mt-1 rounded-md border border-white/10 bg-canvas px-2 py-1 text-sm"
            >
              {ADHERENCE_MODES.map((mode) => (
                <option key={mode} value={mode}>{ADHERENCE[mode].label}</option>
              ))}
            </select>
            <p className="mt-1 text-[11px] text-slate-500">{ADHERENCE[draft.adherence].detail}</p>
          </div>

          <div>
            <h3 className="text-xs font-semibold text-slate-300">Must keep</h3>
            {draft.requirements.length === 0 ? (
              <p className="mt-1 text-[11px] text-slate-500">None yet. Add the facts the film must not lose.</p>
            ) : null}
            <ul className="mt-1 space-y-2" data-testid="concept-requirements">
              {draft.requirements.map((requirement, index) => {
                const name = requirement.id ? `Requirement ${requirement.id}` : `New requirement ${index + 1}`;
                return (
                  <li key={requirement.id || `new-${index}`} className="space-y-1 rounded-md border border-white/5 p-2">
                    <div className="flex items-start gap-2">
                      <textarea
                        aria-label={name}
                        value={requirement.statement}
                        disabled={disabled}
                        // Grows with its text where the browser can; elsewhere
                        // the row estimate keeps a long statement readable.
                        rows={Math.min(4, Math.max(1, Math.ceil(requirement.statement.length / 45)))}
                        onChange={(e) => editRequirement(index, { statement: e.target.value })}
                        className={`${field} resize-y [field-sizing:content]`}
                      />
                      <select
                        aria-label={`How firmly ${name} holds`}
                        value={requirement.strength}
                        disabled={disabled}
                        onChange={(e) => editRequirement(index, { strength: e.target.value as Requirement["strength"] })}
                        className="rounded-md border border-white/10 bg-canvas px-1 py-1 text-xs"
                      >
                        <option value="hard">Hard</option>
                        <option value="soft">Soft</option>
                      </select>
                      <button
                        type="button"
                        aria-label={`Remove ${name}`}
                        disabled={disabled}
                        onClick={() => update((current) => ({
                          ...current,
                          requirements: current.requirements.filter((_, i) => i !== index),
                        }))}
                        className={button}
                      >
                        Remove
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500">{sourceLine(requirement)}</p>
                  </li>
                );
              })}
            </ul>
            <button
              type="button"
              disabled={disabled}
              onClick={() => update((current) => ({ ...current, requirements: [...current.requirements, blankRequirement()] }))}
              className={`mt-2 ${button}`}
            >
              Add a requirement
            </button>
          </div>

          {draft.proposals.length ? (
            <div>
              <h3 className="text-xs font-semibold text-slate-300">From the suggestion you accepted</h3>
              <p className="mt-1 text-[11px] text-slate-500">
                These are in the concept as saved but not in what you typed. They apply only if you keep them.
              </p>
              <ul className="mt-1 space-y-2" data-testid="concept-proposals">
                {draft.proposals.map((proposal, index) => (
                  <li key={proposal.id} className="flex items-start justify-between gap-2 rounded-md border border-white/5 p-2">
                    <div className="min-w-0">
                      <p className="text-sm text-slate-200">{proposal.statement}</p>
                      <p className="text-[11px] text-slate-500">{sourceLine(proposal)}</p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        aria-label={`Keep ${proposal.id}`}
                        disabled={disabled}
                        onClick={() => update((current) => ({
                          ...current,
                          proposals: current.proposals.filter((_, i) => i !== index),
                          requirements: [
                            ...current.requirements,
                            { ...proposal, source: { kind: "user_approved", quote: proposal.source.quote } },
                          ],
                        }))}
                        className={button}
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        aria-label={`Dismiss ${proposal.id}`}
                        disabled={disabled}
                        onClick={() => update((current) => ({
                          ...current,
                          proposals: current.proposals.filter((_, i) => i !== index),
                        }))}
                        className={button}
                      >
                        Dismiss
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {(["flexible", "questions"] as const).map((list) =>
            draft[list].length ? (
              <div key={list}>
                <h3 className="text-xs font-semibold text-slate-300">
                  {list === "flexible" ? "Free to decide" : "Worth settling"}
                </h3>
                <p className="mt-1 text-[11px] text-slate-500">
                  {list === "flexible"
                    ? "The concept leaves these open, so the agents may choose them."
                    : "The concept leaves these unclear. Answer one by adding a requirement."}
                </p>
                <ul className="mt-1 space-y-1" data-testid={`concept-${list}`}>
                  {draft[list].map((item, index) => (
                    <li key={`${list}-${index}`} className="flex items-start justify-between gap-2 text-sm text-slate-300">
                      <span>{item}</span>
                      <button
                        type="button"
                        aria-label={`Remove “${item}”`}
                        disabled={disabled}
                        onClick={() => update((current) => ({
                          ...current,
                          [list]: current[list].filter((_, i) => i !== index),
                        }))}
                        className={button}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={disabled || draft.requirements.length === 0 || (approved && !dirty)}
              onClick={() => void save(draft, true, "Approved. Every planning agent now follows these requirements.")}
              className="rounded-md bg-accent-solid px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              {approved && dirty ? "Approve changes" : "Approve"}
            </button>
            <button
              type="button"
              disabled={disabled || !dirty}
              onClick={() => void save(draft, false, approved
                ? "Saved as a draft. The agents no longer follow these requirements until you approve them."
                : "Saved as a draft. Nothing applies until you approve it.")}
              className={button}
            >
              Save draft
            </button>
            {approved && !dirty ? (
              <button
                type="button"
                disabled={disabled}
                onClick={() => void save(draftOf(contract), false, "Approval withdrawn. The agents no longer follow these requirements.")}
                className={button}
              >
                Withdraw approval
              </button>
            ) : null}
            {confirmingFind ? (
              <span className="flex flex-wrap items-center gap-2 text-[11px] text-amber-200/90">
                This replaces the lists above with fresh ones, which apply only once you approve them.
                <button type="button" disabled={disabled} onClick={() => void find()} className={button}>
                  Replace them
                </button>
                <button type="button" onClick={() => setConfirmingFind(false)} className={button}>
                  Cancel
                </button>
              </span>
            ) : (
              <button type="button" disabled={disabled} onClick={() => setConfirmingFind(true)} className={button}>
                Find again
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
