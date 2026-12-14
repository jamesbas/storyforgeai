"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AsyncStatus } from "@/components/shared/async-status";
import { RunError } from "@/components/shared/run-error";
import {
  ADHERENCE_MODES,
  type AdherenceMode,
  type ConceptContract,
  type OpenList,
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

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What a collapsed panel still says, so closing it hides nothing that matters. */
function summaryOf(draft: Draft): string {
  const hard = draft.requirements.filter((requirement) => requirement.strength === "hard").length;
  return [
    `${plural(draft.requirements.length, "requirement")} (${hard} hard)`,
    draft.proposals.length ? `${draft.proposals.length} to keep or dismiss` : "",
    draft.flexible.length ? `${draft.flexible.length} free to decide` : "",
    draft.questions.length ? `${draft.questions.length} worth settling` : "",
  ].filter(Boolean).join(" · ");
}

// Whether the panel is open is remembered per project in this browser. Read
// through an external store, so the server render and the first client render
// agree, and every panel on the page hears a change.
const OPEN_CHANGED = "storyforge:concept-requirements-open";
const openKeyFor = (projectId: string) => `storyforge.conceptRequirements.open.${projectId}`;
/** Choices made where storage is refused, so the toggle still works until a reload. */
const openChoices = new Map<string, string>();
function subscribeOpen(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(OPEN_CHANGED, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(OPEN_CHANGED, onChange);
  };
}
function readOpen(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return openChoices.get(key) ?? null;
  }
}
function writeOpen(key: string, open: boolean | null): void {
  try {
    if (open === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, open ? "1" : "0");
  } catch {
    if (open === null) openChoices.delete(key);
    else openChoices.set(key, open ? "1" : "0");
  }
  window.dispatchEvent(new Event(OPEN_CHANGED));
}

type OpenItem = { list: OpenList; item: string };
const itemKey = (item: OpenItem) => `${item.list}\n${item.item}`;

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
  // Suggestions are stored on the contract but are not reviewed content, so
  // their arrival must not reset edits in progress.
  const storedKey = contract ? JSON.stringify({ ...contract, suggestions: undefined, binding: undefined }) : "";
  const [seenKey, setSeenKey] = useState(storedKey);
  const [draft, setDraft] = useState<Draft | null>(contract ? draftOf(contract) : null);
  const [working, setWorking] = useState<"find" | "save" | "suggest" | null>(null);
  const [suggesting, setSuggesting] = useState<string | null>(null);
  const [optionStrength, setOptionStrength] = useState<Record<string, Requirement["strength"]>>({});
  const [focusAt, setFocusAt] = useState<number | null>(null);
  const [confirmingFind, setConfirmingFind] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const openKey = openKeyFor(projectId);
  const openChoice = useSyncExternalStore(subscribeOpen, () => readOpen(openKey), () => null);
  const setOpen = useCallback((next: boolean | null) => writeOpen(openKey, next), [openKey]);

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
      // Fresh lists are a draft to review, which the default shows; approving
      // them then closes the panel to its summary.
      setOpen(null);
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
  }, [onRecord, projectId, request, setOpen]);

  const suggest = useCallback(
    async (items: OpenItem[], scope: string) => {
      if (!draft || items.length === 0) return;
      setWorking("suggest");
      setSuggesting(scope);
      setError(null);
      setStatus(items.length === 1 ? "Suggesting ways to settle it…" : `Suggesting ways to settle ${items.length} open items…`);
      try {
        const next = await request(
          `/api/projects/${projectId}/concept-contract/suggest`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              items,
              requirements: draft.requirements.map(({ id, statement, strength }) => ({ id, statement, strength })),
            }),
          },
          "Could not suggest requirements.",
        );
        if (!next) return;
        onRecord(next);
        const asked = new Set(items.map(itemKey));
        // Fresh options start from their own proposed strength.
        setOptionStrength((current) => Object.fromEntries(
          Object.entries(current).filter(([choice]) => !asked.has(choice.slice(0, choice.lastIndexOf("\n")))),
        ));
        const answered = (next.conceptContract?.suggestions ?? []).filter((s) => asked.has(itemKey(s)));
        const settled = answered.filter((s) => s.settledBy.length).length;
        setStatus(
          answered.length === 0
            ? "No suggestions came back. Try again, or make it a requirement and write your own."
            : items.length === 1
              ? settled ? "A requirement already settles it, so it can go." : "Suggestions are ready. Use one to add it to Must keep."
              : `Suggestions are ready for ${answered.length} of ${items.length} items` +
                (settled ? `; ${settled} ${settled === 1 ? "is" : "are"} already settled by a requirement` : "") +
                ". Use one to add it to Must keep.",
        );
      } catch (e) {
        setStatus(null);
        setError(e instanceof Error ? e.message : "Could not suggest requirements.");
      } finally {
        setWorking(null);
        setSuggesting(null);
      }
    },
    [draft, onRecord, projectId, request],
  );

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
  /** Settle an open item with a requirement: the item leaves its list and the requirement joins Must keep. */
  const settle = (list: OpenList, index: number, requirement: Requirement) =>
    update((current) => ({
      ...current,
      [list]: current[list].filter((_, i) => i !== index),
      requirements: [...current.requirements, requirement],
    }));
  const suggestionFor = (item: OpenItem) =>
    (contract?.suggestions ?? []).find((suggestion) => itemKey(suggestion) === itemKey(item));

  const approved = contract?.approval === "approved";
  const state = !contract
    ? "Not found yet"
    : approved
      ? dirty ? `Approved, revision ${contract.revision} — unsaved changes` : `Approved, revision ${contract.revision} — followed by every planning agent`
      : dirty ? "Draft — unsaved changes" : "Draft — not applied yet";
  // Open while there is something to do; an approved, unchanged list closes to
  // its summary. The user's own choice, once made, wins.
  const open = !contract || !draft || (openChoice === null ? !(approved && !dirty) : openChoice === "1");

  return (
    <section
      data-testid="concept-contract"
      aria-labelledby="concept-contract-heading"
      className="space-y-3 rounded-lg border border-white/10 bg-panel/40 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="concept-contract-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-400">
            {contract && draft ? (
              <button
                type="button"
                aria-expanded={open}
                aria-controls="concept-contract-body"
                onClick={() => setOpen(!open)}
                className="flex items-center gap-1.5 uppercase tracking-wide hover:text-slate-200"
              >
                <span aria-hidden="true" className="inline-block w-3 text-[10px]">{open ? "▼" : "▶\uFE0E"}</span>
                Concept requirements
              </button>
            ) : (
              "Concept requirements"
            )}
          </h2>
          {open ? (
            <p className="mt-1 text-xs text-slate-500">
              The facts your film must keep, drawn from your concept as you typed it. Once you approve
              them, every planning agent treats them as more important than any other plan. Until
              then they change nothing.
            </p>
          ) : (
            <p data-testid="concept-contract-summary" className="mt-1 text-xs text-slate-500">
              {draft ? summaryOf(draft) : ""}
            </p>
          )}
        </div>
        <span
          data-testid="concept-contract-state"
          className={`rounded-full px-2 py-0.5 text-[11px] ${approved && !dirty ? "bg-emerald-500/15 text-emerald-200" : "bg-white/5 text-slate-300"}`}
        >
          {state}
        </span>
      </div>

      {open && !record.conceptOrigin ? (
        <p className="text-[11px] text-slate-500">
          This project was created before StoryForge kept the concept as you typed it, so the saved
          concept counts as yours.
        </p>
      ) : null}

      {open ? (
        <details data-testid="concept-as-typed" className="rounded-md border border-white/5 px-3 py-2">
          <summary className="cursor-pointer text-xs font-medium text-slate-300">
            {record.conceptOrigin ? "Your concept as typed" : "Your concept"}
          </summary>
          <p className="mt-2 whitespace-pre-wrap text-sm text-slate-200">
            {(record.conceptOrigin ? record.conceptOrigin.typed : record.project.concept).trim() ||
              "Nothing was typed: the concept was written from your reference images."}
          </p>
          {record.conceptOrigin && record.project.concept.trim() !== record.conceptOrigin.typed.trim() ? (
            <>
              <p className="mt-3 text-xs font-medium text-slate-300">As saved, after the suggestion you accepted</p>
              <p className="mt-1 whitespace-pre-wrap text-sm text-slate-400">{record.project.concept}</p>
            </>
          ) : null}
        </details>
      ) : null}

      <RunError message={error} />
      <AsyncStatus testId="concept-contract-status" message={status} busy={working !== null} />

      {!contract || !draft ? (
        <button type="button" onClick={() => void find()} disabled={disabled} className={button}>
          {working === "find" ? "Finding requirements…" : "Find requirements"}
        </button>
      ) : !open ? null : (
        <div id="concept-contract-body" className="space-y-4">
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
                        // Only on mount: a requirement just added or made from an open item.
                        autoFocus={index === focusAt}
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
              onClick={() => {
                setFocusAt(draft.requirements.length);
                update((current) => ({ ...current, requirements: [...current.requirements, blankRequirement()] }));
              }}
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

          {draft.flexible.length + draft.questions.length ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-white/5 pt-3">
              <button
                type="button"
                disabled={disabled}
                onClick={() => void suggest(
                  (["flexible", "questions"] as const).flatMap((list) => draft[list].map((item) => ({ list, item }))),
                  "all",
                )}
                className={button}
              >
                {suggesting === "all" ? "Suggesting…" : "Suggest for all"}
              </button>
              <p className="text-[11px] text-slate-500">
                Ready-made requirements for everything left open below, in one request. Nothing
                applies until you use one and approve.
              </p>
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
                    ? "The concept leaves these open, so the agents may choose them — or settle one yourself."
                    : "The concept leaves these unclear. Settle one with a suggestion, or make it a requirement and write your answer."}
                </p>
                <ul className="mt-1 space-y-1" data-testid={`concept-${list}`}>
                  {draft[list].map((item, index) => {
                    const key = itemKey({ list, item });
                    const suggestion = suggestionFor({ list, item });
                    const settledBy = (suggestion?.settledBy ?? []).filter((id) =>
                      draft.requirements.some((requirement) => requirement.id === id));
                    return (
                      <li key={`${key}\n${index}`} className="space-y-1 rounded-md border border-white/5 p-2">
                        <div className="flex items-start justify-between gap-2 text-sm text-slate-300">
                          <span>{item}</span>
                          <div className="flex shrink-0 gap-1">
                            <button
                              type="button"
                              aria-label={`Suggest requirements for “${item}”`}
                              disabled={disabled}
                              onClick={() => void suggest([{ list, item }], key)}
                              className={button}
                            >
                              {suggesting === key ? "Suggesting…" : suggestion ? "Suggest again" : "Suggest"}
                            </button>
                            <button
                              type="button"
                              aria-label={`Make “${item}” a requirement`}
                              disabled={disabled}
                              onClick={() => {
                                setFocusAt(draft.requirements.length);
                                settle(list, index, { ...blankRequirement(), statement: item });
                              }}
                              className={button}
                            >
                              Make requirement
                            </button>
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
                          </div>
                        </div>
                        {settledBy.length ? (
                          <p className="text-[11px] text-emerald-200/80">
                            Already settled by {settledBy.join(", ")}. Remove it, or keep it open.
                          </p>
                        ) : null}
                        {settledBy.length ? null : suggestion?.options.map((option, o) => {
                          const choice = `${key}\n${o}`;
                          const strength = optionStrength[choice] ?? option.strength;
                          const label = `suggestion ${o + 1} for “${item}”`;
                          return (
                            <div key={choice} className="ml-3 flex items-start gap-2 rounded-md bg-white/[0.03] p-2">
                              <p className="min-w-0 flex-1 text-sm text-slate-200">{option.statement}</p>
                              <select
                                aria-label={`How firmly ${label} would hold`}
                                value={strength}
                                disabled={disabled}
                                onChange={(e) => setOptionStrength((current) => ({
                                  ...current,
                                  [choice]: e.target.value as Requirement["strength"],
                                }))}
                                className="rounded-md border border-white/10 bg-canvas px-1 py-1 text-xs"
                              >
                                <option value="hard">Hard</option>
                                <option value="soft">Soft</option>
                              </select>
                              <button
                                type="button"
                                aria-label={`Use ${label}`}
                                disabled={disabled}
                                onClick={() => settle(list, index, {
                                  ...blankRequirement(),
                                  kind: option.kind,
                                  statement: option.statement,
                                  strength,
                                })}
                                className={button}
                              >
                                Use
                              </button>
                            </div>
                          );
                        })}
                      </li>
                    );
                  })}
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
