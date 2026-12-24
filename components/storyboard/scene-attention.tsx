"use client";

import { openSceneCard } from "@/components/storyboard/scene-card-open";
import { promptNotes, stillWritten } from "@/lib/agents/prompt-notes";
import { needsSettling, poseConflicts } from "@/lib/agents/pose-review";
import { framesOutOfDate } from "@/lib/media/frame-staleness";
import { openFindings, type SceneCheckStatus } from "@/lib/schemas/scene-check";
import { latestExecution } from "@/lib/schemas/provenance";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";

export type AttentionKind = "card_built" | "prompts_built" | "prompt_warnings" | "physics" | "keyframes_checked" | "keyframes_old";
export type Attention = { kind: AttentionKind; text: string; /** Where on the scene it is dealt with. */ opens?: "prompts" | "physics" | "check" };

/** Which checks still describe their scene, where that has been worked out. */
type CheckStatus = Record<string, { keyframes: SceneCheckStatus }>;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** The same thing said of the whole board, before a list of scenes. */
const ACROSS: Record<AttentionKind, string> = {
  card_built: "Card by the built-in builder",
  prompts_built: "Prompts by the built-in builder",
  prompt_warnings: "Prompt warnings",
  physics: "Physics to settle",
  keyframes_checked: "Keyframe problems",
  keyframes_old: "Keyframes older than their prompts",
};

/**
 * What on a scene is worth a look, as it stands now.
 *
 * Each of these is also shown where it is dealt with, folded away inside the
 * card. Eighteen scenes of folded sections is a lot to open to find the three
 * that need something, so the card says so at the top.
 */
export function sceneAttention(record: ProjectRecord, scene: Scene, checks?: CheckStatus): Attention[] {
  const scenes = record.storyboard?.scenes ?? [];
  const found: Attention[] = [];
  if (record.storyboard?.fallbacks?.some((fallback) => fallback.scenes?.includes(scene.id))) {
    found.push({ kind: "card_built", text: "Card written by the built-in builder" });
  }
  const built = (["image", "video"] as const).filter((pass) => {
    const execution = latestExecution(record.executions, `${scene.id}.${pass}_prompt`);
    return execution?.source === "deterministic" && execution.fallbackReason !== "provider_disabled" && stillWritten(execution, pass, scene.prompts);
  });
  if (built.length) {
    const which = built.length === 2 ? "Prompts" : built[0] === "image" ? "Keyframe prompts" : "Clip prompt";
    found.push({ kind: "prompts_built", text: `${which} written by the built-in builder`, opens: "prompts" });
  }
  const warnings = (scene.prompts.promptWarnings?.length ?? 0) + promptNotes(record.executions, scene).length;
  if (warnings) found.push({ kind: "prompt_warnings", text: count(warnings, "prompt warning"), opens: "prompts" });
  const physics = poseConflicts(record.project, scenes, record.poseReviews, scene.id).filter(needsSettling).length;
  if (physics) found.push({ kind: "physics", text: `Physics: ${physics} to settle`, opens: "physics" });
  // A check of pictures since replaced has nothing to say about the ones there now.
  const checked = !checks || checks[scene.id]?.keyframes === "issues" ? record.sceneChecks?.[scene.id]?.keyframes : undefined;
  const wrong = checked ? openFindings(checked).filter((finding) => finding.severity === "error" && !finding.fixed).length : 0;
  if (wrong) found.push({ kind: "keyframes_checked", text: count(wrong, "keyframe problem"), opens: "check" });
  const old = framesOutOfDate(record, scene);
  if (old.length) {
    found.push({ kind: "keyframes_old", text: old.length === 2 ? "Keyframes older than their prompts" : `${old[0] === "start" ? "Start" : "End"} frame older than its prompt` });
  }
  return found;
}

/** Open the part of the card a label is about, and bring it into view. */
function reveal(sceneId: string, part: NonNullable<Attention["opens"]>) {
  openSceneCard(sceneId);
  const target = document.querySelector<HTMLElement>(`#scene-${CSS.escape(sceneId)} [data-scene-part="${part}"]`);
  if (!target) return;
  const details = target instanceof HTMLDetailsElement ? target : target.querySelector("details");
  if (details) details.open = true;
  // To its top, where the finding is, clear of the progress panel that stays in view.
  target.style.scrollMarginTop = "8rem";
  target.scrollIntoView({ behavior: "smooth", block: "start" });
}

const LABEL = "rounded border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-[11px] text-amber-100";

export function SceneAttention({ sceneId, items }: { sceneId: string; items: readonly Attention[] }) {
  if (!items.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5" data-testid="scene-attention" aria-label="Worth a look on this scene">
      {items.map(({ kind, text, opens }) => (
        <li key={kind}>
          {opens ? (
            <button type="button" onClick={() => reveal(sceneId, opens)} className={`${LABEL} hover:border-amber-300`}>{text} ↓</button>
          ) : <span className={LABEL}>{text}</span>}
        </li>
      ))}
    </ul>
  );
}

/** Every scene worth a look, by what for, each number a link to its card. */
export function BoardAttention({ record, checks }: { record: ProjectRecord; checks?: CheckStatus }) {
  const by = new Map<AttentionKind, Scene[]>();
  for (const scene of record.storyboard?.scenes ?? []) {
    for (const { kind } of sceneAttention(record, scene, checks)) by.set(kind, [...(by.get(kind) ?? []), scene]);
  }
  if (!by.size) return null;
  return (
    <div className="mt-3 rounded-md border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-xs" data-testid="board-attention">
      <p className="font-semibold text-amber-100">Scenes worth a look</p>
      <ul className="mt-1 space-y-0.5 text-slate-300">
        {[...by].map(([kind, scenes]) => (
          <li key={kind}>
            {ACROSS[kind]}: {scenes.map((scene, i) => (
              <span key={scene.id}>{i ? ", " : ""}<a href={`#scene-${scene.id}`} className="underline hover:text-white">{scene.sceneNumber}</a></span>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}