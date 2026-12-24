"use client";

import { useState, type ReactNode } from "react";
import type { ActiveRender } from "@/lib/services/active-render";
import type { ImageRenderDetails } from "@/lib/schemas/render-details";

const n = (value: number) => value.toLocaleString("en-US");
const sizeText = (size: string) => size.replace(/x/i, "×");

const STEPS_SOURCE: Record<string, string> = {
  project_override: "your setting",
  accelerator_profile: "speed-up profile",
  lora_step_hint: "set by the LoRA",
  accelerated: "model default",
  recipe: "model default",
  model_guidance: "model default",
  model_default: "model default",
  floor: "StoryForge minimum",
  face_swap: "face swap preset",
};

const GUIDANCE_SOURCE: Record<string, string> = {
  override: "your setting",
  storyforge: "StoryForge default",
  recipe: "model default",
  accelerator_profile: "speed-up profile",
  face_swap: "face swap preset",
};

const NEGATIVE: Record<NonNullable<ImageRenderDetails["negative"]>, string> = {
  sent: "sent separately",
  folded: "folded into the prompt, because this model ignores a separate one",
  dropped: "not used, because this model cannot act on it",
  none: "none",
};

const PHASES: Record<string, string> = {
  loading_model: "Loading the model",
  inference: "Rendering",
};

/** What the job is doing, in words. */
export function stageLabel(render: Pick<ActiveRender, "state" | "phase" | "step">): string {
  if (render.state === "waiting") return "Waiting for the GPU";
  if (!render.phase) return render.step === undefined ? "Starting" : "Rendering";
  const known = PHASES[render.phase];
  if (known) return known;
  const words = render.phase.replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The running scene's chip: which image, and how far through it. */
export function renderChipLabel(render: ActiveRender): string {
  const what = render.swap ? "swapping face" : `${render.frame} frame`;
  return render.step !== undefined && render.totalSteps ? `${what} ${render.step}/${render.totalSteps}` : what;
}

export function guidanceText(details: ImageRenderDetails): string {
  if (details.guidance === undefined) return "not used";
  return details.guidanceActive === false ? `${details.guidance} (off)` : String(details.guidance);
}

export function tokensText(details: ImageRenderDetails): string {
  const count = `${details.tokensExact ? "" : "~"}${n(details.tokens)}`;
  return details.tokenLimit === undefined ? `${count} tokens` : `${count} of ${n(details.tokenLimit)} tokens`;
}

function elapsed(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function Item({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="break-words text-xs text-slate-200">
        {children}
        {note ? <span className="text-slate-500"> · {note}</span> : null}
      </dd>
    </div>
  );
}

function SentPrompt({ details }: { details: ImageRenderDetails }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(details.prompt);
      setCopied("yes");
    } catch {
      // Browsers refuse the clipboard on a plain-http address other than localhost.
      setCopied("failed");
    }
    window.setTimeout(() => setCopied(null), 2500);
  };
  return (
    <details>
      <summary className="cursor-pointer text-xs text-slate-400 hover:text-slate-200">
        Prompt sent to the model
      </summary>
      <div className="mt-2 space-y-2">
        <pre
          data-testid="render-sent-prompt"
          className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-white/10 bg-black/30 p-2 font-sans text-xs text-slate-300"
        >
          {details.prompt}
        </pre>
        {details.negative === "sent" && details.negativePrompt ? (
          <p className="break-words text-xs text-slate-400">
            <span className="text-slate-500">Negative prompt: </span>
            {details.negativePrompt}
          </p>
        ) : null}
        <button
          type="button"
          onClick={() => void copy()}
          className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent"
        >
          {copied === "yes" ? "Copied" : copied === "failed" ? "Could not copy — select the text" : "Copy prompt"}
        </button>
      </div>
    </details>
  );
}

/** The settings one image job was sent. */
export function RenderDetailsBody({ details }: { details: ImageRenderDetails }) {
  const inputs = [
    ...(details.sourceFrame ? [details.job === "face_swap" ? "the frame being corrected" : "a frame to match"] : []),
    ...(details.photos ? [`${details.photos} character photo${details.photos === 1 ? "" : "s"}`] : []),
  ];
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
        <div className="col-span-2">
          <Item label="Image model">
            <span title={details.modelType}>{details.modelName}</span>
          </Item>
        </div>
        <Item label="Size">{details.size ? sizeText(details.size) : "set by the model"}</Item>
        <Item label="Steps">{details.steps ?? "set by the model"}</Item>
        <Item label="CFG">{guidanceText(details)}</Item>
        <Item label="Prompt words">{n(details.words)}</Item>
        <div className="col-span-2">
          <Item label="Prompt tokens" note={details.tokensExact ? undefined : "estimated"}>
            {tokensText(details)}
          </Item>
        </div>
      </dl>
      {details.overLimit ? (
        <p data-testid="render-over-limit" className="text-xs text-amber-200">
          {details.overLimit === "cut"
            ? "This prompt is longer than the model reads, so the end of it is ignored."
            : "This prompt is longer than recommended. The model reads on because reference images are sent, but may follow the end less closely."}
        </p>
      ) : null}
      <details>
        <summary className="cursor-pointer text-xs text-slate-400 hover:text-slate-200">More details</summary>
        <dl className="mt-2 grid gap-x-4 gap-y-2 sm:grid-cols-2">
          {details.stepsSource ? (
            <Item label="Steps chosen by">{STEPS_SOURCE[details.stepsSource] ?? details.stepsSource}</Item>
          ) : null}
          {details.guidanceSource ? (
            <Item label="CFG chosen by">{GUIDANCE_SOURCE[details.guidanceSource] ?? details.guidanceSource}</Item>
          ) : null}
          <Item label="Seed">{details.seed ?? "random"}</Item>
          <Item label="Images sent">{inputs.length ? inputs.join(", ") : "none"}</Item>
          <Item label="LoRAs">
            {details.loras.length
              ? details.loras.map((lora) => `${lora.name} × ${lora.multiplier}`).join(", ")
              : "none"}
          </Item>
          {details.profile ? <Item label="Speed-up profile">{details.profile}</Item> : null}
          {details.negative ? <Item label="Negative prompt">{NEGATIVE[details.negative]}</Item> : null}
          {details.seconds !== undefined ? (
            <Item label="Time" note="including any model loading">about {elapsed(details.seconds)}</Item>
          ) : null}
        </dl>
      </details>
      <SentPrompt details={details} />
    </div>
  );
}

/**
 * The image rendering now, with its settings and progress.
 *
 * Not a live region: it changes every second, and the batch already announces
 * each scene as it finishes.
 */
export function ActiveRenderPanel({ render }: { render: ActiveRender }) {
  const { swap } = render;
  const what = swap
    ? `Face swap on the ${render.frame} frame · ${swap.character}${swap.of > 1 ? ` (${swap.pass} of ${swap.of})` : ""}`
    : `${render.frame === "start" ? "Start" : "End"} frame`;
  const steps = render.step !== undefined && render.totalSteps !== undefined
    ? ` · step ${render.step} of ${render.totalSteps}`
    : "";
  const percent = Math.round(render.progress);
  return (
    <section
      aria-label="Image rendering now"
      data-testid="active-render"
      className="space-y-3 rounded-md border border-accent/40 bg-accent/5 p-3"
    >
      <div className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="text-sm font-semibold text-slate-100">
            Scene {render.sceneNumber} · {what}
          </p>
          <p className="text-xs tabular-nums text-accent">
            {stageLabel(render)}{steps} · {elapsed(render.elapsedSeconds)}
          </p>
        </div>
        <div
          role="progressbar"
          aria-label={`Scene ${render.sceneNumber} image progress`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-1.5 overflow-hidden rounded-full bg-white/10"
        >
          <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${percent}%` }} />
        </div>
      </div>
      <RenderDetailsBody details={render.details} />
    </section>
  );
}

/** A finished frame's settings, folded to one line. */
export function SavedRenderDetails({
  label,
  details,
  swapped = false,
  onRemove,
}: {
  label: string;
  details: ImageRenderDetails;
  /** The frame shown is a face swap of this render. */
  swapped?: boolean;
  onRemove?: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const button = "rounded-md border border-white/15 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent";
  return (
    <details data-testid="saved-render-details" className="rounded-md border border-white/10 bg-black/20">
      <summary className="cursor-pointer break-words px-3 py-2 text-xs text-slate-400 hover:text-slate-200">
        <span className="text-slate-300">{label} render details</span>
        {" · "}
        {[
          details.modelName,
          details.size && sizeText(details.size),
          details.steps !== undefined && `${details.steps} steps`,
          `CFG ${guidanceText(details)}`,
          tokensText(details),
        ].filter(Boolean).join(" · ")}
      </summary>
      <div className="space-y-2 px-3 pb-3 pt-1">
        {swapped ? (
          <p className="text-xs text-slate-500">These describe the frame as rendered, before its face swap.</p>
        ) : null}
        <RenderDetailsBody details={details} />
        {onRemove ? (
          confirming ? (
            <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-2 text-xs text-amber-200" role="group" aria-label={`Remove ${label.toLowerCase()} render details`}>
              <span>Remove these details for good? The picture stays.</span>
              <button type="button" onClick={onRemove} className="rounded-md border border-red-500/40 px-2.5 py-1 text-[11px] text-red-300 hover:bg-red-500/10">Remove</button>
              <button type="button" onClick={() => setConfirming(false)} className={button}>Keep</button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirming(true)} className={button}>Remove these details</button>
          )
        ) : null}
      </div>
    </details>
  );
}