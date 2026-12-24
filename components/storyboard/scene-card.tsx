"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { DisclosureArrow } from "@/components/shared/collapsible-section";
import { SceneLoraPanel } from "@/components/storyboard/scene-lora-panel";
import { OpeningFramePanel } from "@/components/storyboard/opening-frame-panel";
import { ScenePromptsPanel } from "@/components/storyboard/scene-prompts-panel";
import type { PromptNote } from "@/lib/agents/prompt-notes";
import { SceneFeedbackPanel } from "@/components/storyboard/scene-feedback-panel";
import { SceneOrderControls } from "@/components/storyboard/scene-order-controls";
import { SceneCardEditor } from "@/components/storyboard/scene-card-editor";
import { SceneWardrobePanel } from "@/components/storyboard/scene-wardrobe-panel";
import { SceneStatePanel } from "@/components/storyboard/scene-state-panel";
import { ActiveRenderPanel, renderChipLabel, SavedRenderDetails } from "@/components/storyboard/render-details";
import { SceneAttention, type Attention } from "@/components/storyboard/scene-attention";
import type { LoraSelectionSet, SceneLoraOverride } from "@/lib/schemas/lora";
import type { Character } from "@/lib/schemas/character";
import type { WardrobeChange } from "@/lib/schemas/wardrobe";
import type { SceneState } from "@/lib/schemas/scene-state";
import type { Scene } from "@/lib/schemas/storyboard";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import type { ArtifactExecution } from "@/lib/schemas/provenance";
import type { SceneAttempt, ScenePreview } from "@/lib/schemas/generation";
import { renderDetailsFor } from "@/lib/schemas/render-details";
import type { ActiveRender } from "@/lib/services/active-render";
import type { MediaDescriptor } from "@/lib/media/refs";
import { previewVariantUrl } from "@/lib/media/ref-codec";
import type { AspectRatio } from "@/lib/types";
import { countSpokenWords, inferDialogueMode, lintDialogue, WORDS_PER_SECOND } from "@/lib/agents/media-prompt-spec";

/**
 * How much of the clip is spoken, at a glance. Words and seconds are spelled
 * out, so the warning never rests on the amber alone.
 */
export function DialogueCoverage({ scene }: { scene: Scene }) {
  const seconds = scene.trimAtEndSeconds ?? scene.targetDurationSeconds;
  const mode = inferDialogueMode(scene.dialogue, scene.dialogueMode);
  const words = countSpokenWords(scene.dialogue ?? []);
  const findings = lintDialogue(scene.dialogue ?? [], seconds, {
    mode: scene.dialogueMode,
    narrationText: scene.narrationText,
  });
  const speech = words / WORDS_PER_SECOND;
  const text = mode === "silent" && !words
    ? "Silent"
    : `${mode === "brief" ? "Brief" : mode === "silent" ? "Silent" : "Full"} · ${words}w (~${speech.toFixed(1)}s · ${Math.round((speech / Math.max(1, seconds)) * 100)}%)`;
  return (
    <div data-testid="dialogue-coverage">
      <dt className="inline text-slate-400">Dialogue: </dt>
      <dd className={`inline ${findings.length ? "text-amber-300" : ""}`}>
        {text}
        {findings.length ? ` — ${findings[0]!.code === "dialogue_under_budget" ? "short for its mode" : findings[0]!.code === "dialogue_over_budget" ? "too long for the clip" : "lines in a silent scene"}` : ""}
      </dd>
    </div>
  );
}

type SceneCardProps = {
  scene: Scene;
  attempt?: SceneAttempt;
  media?: MediaDescriptor[];
  busy?: boolean;
  onGenerate?: () => void;
  onApprove?: () => void;
  /**
   * LoRA and prompt-editing wiring. Optional so the card stays renderable on its
   * own — the panels only appear when a parent supplies the project context.
   */
  projectId?: string;
  loraOverride?: SceneLoraOverride;
  /** The preceding scene's override, so this one can copy it. */
  previousLoraOverride?: SceneLoraOverride;
  /** The storyboard-wide LoRAs, so an override can start from them. */
  storyboardLoras?: LoraSelectionSet;
  onLoraSave?: (next: SceneLoraOverride) => void;
  /** Trigger words appended automatically at generation, by prompt kind. */
  triggerWords?: { image: string[]; video: string[] };
  /**
   * Running-order controls. Absent leaves them off the card entirely, which is
   * what keeps the card renderable without a project behind it.
   */
  isFirst?: boolean;
  isLast?: boolean;
  queueActive?: boolean;
  onMoveScene?: (direction: "up" | "down") => void;
  onInsertScene?: (side: "before" | "after") => void;
  onDeleteScene?: () => void;
  /** False on the last remaining scene. */
  canDelete?: boolean;
  /** Consequences of a reorder this scene has not had dealt with yet. */
  orderNotice?: string;
  /** The builder wrote this card because the planning model's reply for it could not be used. */
  builderWritten?: boolean;
  /** What on this scene is worth a look, said at the top rather than only where it is dealt with. */
  attention?: readonly Attention[];
  /** Forget what a picture was rendered with, by its file. */
  onRemoveRenderDetails?: (file: string) => void;
  /** Pinned video family, so the prompts panel can say what generation adds. */
  videoFamily?: string;
  rendersVideo?: boolean;
  onFeedbackBusyChange?: (busy: boolean) => void;
  /**
   * The attempt everything downstream uses, when it is not the one shown.
   *
   * The card shows the newest attempt so a fresh render can be judged; the
   * pipeline uses the approved one. Regenerate without approving and the two
   * diverge, which is invisible until the next scene inherits a frame that is
   * not the one on screen.
   */
  supersededBy?: number;
  /** SPEC-004 record for this scene's image-prompt pass; owns source and version. */
  promptExecution?: ArtifactExecution;
  /** What was found as this scene's prompts were written and could not be put right. */
  promptNotes?: readonly PromptNote[];
  previewWarnings?: readonly string[];
  /** This scene's one-frame previews, for the settings they were rendered with. */
  preview?: ScenePreview;
  /** The image this scene is rendering right now. */
  activeRender?: ActiveRender;
  onPromptsSaved?: (record: ProjectRecord) => void;
  /** The project's pinned cast, for the wardrobe panel. Empty hides it. */
  cast?: readonly Character[];
  /** Costume changes already set at this scene. */
  wardrobeChanges?: readonly WardrobeChange[];
  /** Show the physical state row. Off for a project that does not track it. */
  tracksState?: boolean;
  physicalState?: SceneState;
  continuousTake?: boolean;
  /** Render a single keyframe without the other frame or the clip. */
  onGenerateKeyframe?: (purpose: "start_frame" | "end_frame") => void;
  /** Promote a preview to the attempt's keyframe, instead of re-importing it. */
  onAdoptPreview?: (purpose: "start_frame" | "end_frame") => void;
  /** Discard this scene's previews once they have been looked at. */
  onClearPreviews?: () => void;
  /** The scene's pinned image seed, once one has been minted. */
  seed?: number;
  /** Re-roll the pinned seed so the next render samples afresh. */
  onNewSeed?: () => void;
  /** Correct the planner when a shot's framing was called wrong. */
  onFaceVisibleChange?: (next: boolean) => void;
  /**
   * Whether this scene's end frame is rendered against the carried-over start
   * frame. Undefined hides the control — it only applies where a frame carries.
   */
  endFrameReference?: boolean;
  onEndFrameReferenceChange?: (next: boolean) => void;
  /** Apply the face swap to one already-rendered frame. */
  onSwapFace?: (purpose: "start_frame" | "end_frame") => void;
  /** Discard a swap, restoring the frame as it was rendered. */
  onRevertFace?: (purpose: "start_frame" | "end_frame") => void;
  /** Put a supplied image in place of one of this attempt's keyframes. */
  onImportFrame?: (purpose: "start_frame" | "end_frame", file: File) => void;
  /**
   * The image scene 1 opens on, supplied rather than rendered. Only ever shown
   * on scene 1, which is the one frame nothing upstream can provide.
   */
  openingFrame?: { path: string; faceSwap: boolean };
  /** Serves the pinned image, so the crop can be judged before generating. */
  openingFrameUrl?: string;
  openingFrameCropped?:
    | { from: { width: number; height: number }; to: { width: number; height: number } }
    | null;
  /** The project's shape, so the panel can say what will happen to a mismatch. */
  aspectRatio?: AspectRatio;
  openingFramePending?: boolean;
  openingFrameError?: string | null;
  onPinOpeningFrame?: (file: File, faceSwap: boolean) => void;
  onUnpinOpeningFrame?: () => void;
  /**
   * The scene now showing this attempt's end frame as its own start frame.
   * Derived from the record rather than from the continuity setting, so the
   * card never claims a scene changed that did not.
   */
  endFrameCarriedToScene?: number;
  /** The scene-check panel, supplied by a parent that owns the check state. */
  checkPanel?: ReactNode;
  /** Whether bodies could do what the scene says. Absent where the project does not check it. */
  physicsPanel?: ReactNode;
};

/** Render a player for media that exists on disk; fall back to the path. */
function MediaTile({ descriptor }: { descriptor: MediaDescriptor }) {
  return (
    <figure className="space-y-1">
      {descriptor.kind === "video" ? (
        <video
          src={descriptor.url}
          controls
          preload="metadata"
          className="w-full rounded-md border border-white/10 bg-black"
          data-testid="scene-video-player"
        />
      ) : (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={previewVariantUrl(descriptor.url)}
          alt={descriptor.label}
          loading="lazy"
          className="w-full rounded-md border border-white/10 bg-black object-cover"
          data-testid="scene-image-player"
        />
      )}
      <figcaption className="flex items-center justify-between text-[11px] text-slate-500">
        <span>{descriptor.label}</span>
        <a href={descriptor.downloadUrl} className="hover:text-accent">
          Download
        </a>
      </figcaption>
    </figure>
  );
}

export function SceneCard({
  scene,
  attempt,
  media = [],
  busy = false,
  onGenerate,
  onApprove,
  projectId,
  loraOverride,
  previousLoraOverride,
  storyboardLoras,
  onLoraSave,
  triggerWords,
  promptExecution,
  promptNotes,
  previewWarnings,
  preview,
  activeRender,
  onPromptsSaved,
  videoFamily,
  rendersVideo,
  onFeedbackBusyChange,
  supersededBy,
  cast = [],
  wardrobeChanges = [],
  tracksState = false,
  physicalState,
  continuousTake = false,
  onGenerateKeyframe,
  onAdoptPreview,
  onClearPreviews,
  seed,
  onNewSeed,
  onFaceVisibleChange,
  endFrameReference,
  onEndFrameReferenceChange,
  onSwapFace,
  onRevertFace,
  onImportFrame,
  openingFrame,
  openingFrameUrl,
  openingFrameCropped,
  aspectRatio,
  openingFramePending,
  openingFrameError,
  onPinOpeningFrame,
  onUnpinOpeningFrame,
  endFrameCarriedToScene,
  checkPanel,
  physicsPanel,
  isFirst = false,
  isLast = false,
  queueActive = false,
  onMoveScene,
  onInsertScene,
  onDeleteScene,
  canDelete = true,
  orderNotice,
  builderWritten = false,
  attention = [],
  onRemoveRenderDetails,
}: SceneCardProps) {
  // Closed to begin with, unless the address is this scene's: a link from another page.
  const [open, setOpen] = useState(() => typeof window !== "undefined" && window.location.hash === `#scene-${scene.id}`);
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    // The page had no scenes yet when the browser looked for the one in the address.
    if (window.location.hash === `#scene-${scene.id}`) article.current?.scrollIntoView?.();
  }, [scene.id]);

  const playable = media.filter((m) => m.available && m.sceneId === scene.id);
  const previewRoles = new Set(playable.filter((m) => m.preview).map((m) => m.role));
  const hasPreviews = previewRoles.size > 0;
  // A pinned start frame is exempt: regeneration skips it rather than discarding it,
  // so the warning below would be describing the opposite of what happens.
  const pinnedStart = Boolean(openingFrame) && scene.sceneNumber === 1;
  const hasImportedFrame = Boolean(
    (attempt?.startImageImported && !pinnedStart) || attempt?.endImageImported,
  );
  const hasAdoptedPreview = Boolean(
    attempt?.startImageFromPreview || attempt?.endImageFromPreview,
  );
  const renders = [
    {
      label: "Start frame",
      details: renderDetailsFor(attempt?.frameRenders, attempt?.startImagePath, attempt?.startImageSourcePath),
      swapped: Boolean(attempt?.startImageSourcePath),
    },
    {
      label: "End frame",
      details: renderDetailsFor(attempt?.frameRenders, attempt?.endImagePath, attempt?.endImageSourcePath),
      swapped: Boolean(attempt?.endImageSourcePath),
    },
    { label: "Start frame preview", details: renderDetailsFor(preview?.frameRenders, preview?.startFramePath) },
    { label: "End frame preview", details: renderDetailsFor(preview?.frameRenders, preview?.endFramePath) },
  ];

  // Said whether the card is open or closed, under the heading either way. Kept
  // out of the heading itself, whose own click opens and closes the card.
  const notices = attention.length || orderNotice ? (
    <div className="-mt-4">
      <SceneAttention sceneId={scene.id} items={attention} />
      {orderNotice ? (
        <p
          className="mt-2 rounded-md border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-200/90"
          data-testid="scene-order-notice"
        >
          {orderNotice}
        </p>
      ) : null}
    </div>
  ) : null;

  return (
    <article
      id={`scene-${scene.id}`}
      ref={article}
      className="scroll-mt-24 rounded-lg border border-white/10 bg-panel/40"
      data-testid="scene-card"
    >
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-scene-body className="group/scene">
        <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr_auto] items-start gap-x-3 rounded-lg p-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent [&::-webkit-details-marker]:hidden">
          <DisclosureArrow className="group-open/scene:rotate-90" />
          <h3 className="font-semibold">
            Scene {scene.sceneNumber} — {scene.title}
          </h3>
          <span className="text-xs text-slate-500">
            {activeRender ? <span className="text-accent">rendering {renderChipLabel(activeRender)} · </span> : null}
            {scene.startTimeSeconds}s–{scene.endTimeSeconds}s
            {scene.trimAtEndSeconds ? ` (trim ${scene.trimAtEndSeconds}s)` : ""} · {scene.status}
          </span>
        </summary>
        <div className="px-4 pb-4">
          {open ? notices : null}

          {projectId ? (
            <SceneOrderControls
              sceneNumber={scene.sceneNumber}
              isFirst={isFirst}
              isLast={isLast}
              busy={busy}
              queueActive={queueActive}
              onMove={onMoveScene}
              onInsert={onInsertScene}
              onDelete={onDeleteScene}
              canDelete={canDelete}
            />
          ) : null}

          {builderWritten ? (
            <p
              className="mt-2 rounded-md border border-amber-400/30 bg-amber-400/5 px-3 py-2 text-[11px] text-amber-200/90"
              data-testid="scene-builder-written"
            >
              Written by the built-in builder: the planning model&apos;s reply for this scene could not be
              used. Pick it under <em>Rewrite prompts for selected scenes</em> and choose{" "}
              <em>Rewrite cards</em> to have the Storyboard Agent write it.
            </p>
          ) : null}
          <dl className="mt-3 space-y-1 text-sm">
            <div>
              <dt className="inline text-slate-400">Objective: </dt>
              <dd className="inline">{scene.sceneObjective}</dd>
            </div>
            <div>
              <dt className="inline text-slate-400">Visual: </dt>
              <dd className="inline">{scene.visualDescription}</dd>
            </div>
            <div>
              <dt className="inline text-slate-400">Camera: </dt>
              <dd className="inline">{scene.cameraMovement}</dd>
            </div>
            <DialogueCoverage scene={scene} />
          </dl>
          {onFaceVisibleChange ? (
            <label className="mt-3 flex items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={scene.subjectFaceVisible !== false}
                disabled={busy}
                onChange={(e) => onFaceVisibleChange(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-white/20 bg-canvas accent-accent"
                data-testid="scene-face-visible"
              />
              <span>
                Face in frame
                <span className="ml-1 text-slate-500">
                  — off skips the face swap, which otherwise grafts a head onto shots that have none
                </span>
              </span>
            </label>
          ) : null}
          {endFrameReference !== undefined && onEndFrameReferenceChange ? (
            <label className="mt-2 flex items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={endFrameReference}
                disabled={busy}
                onChange={(e) => onEndFrameReferenceChange(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-white/20 bg-canvas accent-accent"
                data-testid="scene-end-frame-reference"
              />
              {scene.sceneNumber === 1 ? (
                <span>
                  Edit the end frame from the start frame
                  <span className="ml-1 text-slate-500">
                    — keeps the person, wardrobe and set of the opening, including one you import, in the
                    closing frame. Needs an image model that accepts a source image. Turn it off to draw
                    the end frame from its prompt alone.
                  </span>
                </span>
              ) : (
                <span>
                  Match the carried-over frame
                  <span className="ml-1 text-slate-500">
                    — holds wardrobe and location across the seam, but holds props too. Turn it off when
                    the action has to change something the start frame is still showing.
                  </span>
                </span>
              )}
            </label>
          ) : null}
          {projectId ? (
            <SceneCardEditor
              scene={scene}
              projectId={projectId}
              busy={busy}
              onSaved={onPromptsSaved}
            />
          ) : null}
          {projectId ? (
            <ScenePromptsPanel
              scene={scene}
              projectId={projectId}
              triggerWords={triggerWords}
              videoFamily={videoFamily}
              busy={busy}
              execution={promptExecution}
            notes={promptNotes}
              onSaved={onPromptsSaved}
            />
          ) : (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-slate-300">Prompts</summary>
              <div className="mt-2 space-y-2 text-slate-300">
                <p>
                  <span className="text-slate-500">Start frame:</span> {scene.prompts.startFramePrompt}
                </p>
                <p>
                  <span className="text-slate-500">End frame:</span> {scene.prompts.endFramePrompt}
                </p>
                <p>
                  <span className="text-slate-500">Video:</span> {scene.prompts.videoPromptSegment}
                </p>
              </div>
            </details>
          )}
          {projectId ? (
            <SceneFeedbackPanel
              scene={scene}
              projectId={projectId}
              rendersVideo={rendersVideo}
              busy={busy || queueActive}
              onSaved={onPromptsSaved}
              onBusyChange={onFeedbackBusyChange}
            />
          ) : null}
          {checkPanel}
          {physicsPanel}
          {projectId ? (
            <SceneWardrobePanel
              scene={scene}
              projectId={projectId}
              cast={cast}
              changes={wardrobeChanges}
              continuousTake={continuousTake}
              busy={busy}
              onSaved={onPromptsSaved}
            />
          ) : null}
          {projectId && tracksState ? (
            <SceneStatePanel
              scene={scene}
              projectId={projectId}
              state={physicalState}
              busy={busy || queueActive}
              onSaved={onPromptsSaved}
            />
          ) : null}

          {projectId && onLoraSave ? (
            <SceneLoraPanel
              projectId={projectId}
              value={loraOverride}
              previousLoras={previousLoraOverride}
              storyboardLoras={storyboardLoras}
              busy={busy}
              onSave={onLoraSave}
            />
          ) : null}

          {(onGenerate || attempt) && (
            <div className="mt-4 border-t border-white/10 pt-3" data-testid="scene-media">
              {activeRender ? (
                <div className="mb-3">
                  <ActiveRenderPanel render={activeRender} />
                </div>
              ) : null}
              {previewWarnings?.length ? (
                <div className="text-xs text-amber-200">
                  Preview prompt warnings:
                  <ul>{previewWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                </div>
              ) : null}
              {attempt ? (
                <div className="space-y-1 text-xs text-slate-400">
                  <div>
                    Attempt #{attempt.attemptNumber} ·{" "}
                    {attempt.approved ? (
                      <span className="text-green-300">approved</span>
                    ) : attempt.qcResult ? (
                      <span>
                        QC {attempt.qcResult.passed ? "passed" : "flagged"} ({attempt.qcResult.severity})
                      </span>
                    ) : (
                      <span className="text-slate-500">not graded</span>
                    )}
                  </div>
                  {attempt.promptWarnings?.length ? (
                    <div className="text-amber-200" data-testid="render-prompt-warnings">
                      Rendered with prompt warnings:
                      <ul>{attempt.promptWarnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                    </div>
                  ) : null}
                  {attempt.qcResult && !attempt.qcResult.passed ? (
                    <div
                      className="rounded-md border border-amber-400/25 bg-amber-400/5 p-2 text-amber-200/90"
                      data-testid="scene-qc-issues"
                    >
                      <ul className="list-disc space-y-0.5 pl-4">
                        {attempt.qcResult.issues.map((issue) => (
                          <li key={issue}>{issue}</li>
                        ))}
                      </ul>
                      {attempt.qcResult.regenerationInstructions ? (
                        <p className="mt-1.5 border-t border-amber-400/20 pt-1.5 text-amber-200/70">
                          {attempt.qcResult.regenerationInstructions}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <div className="truncate">
                    start: {attempt.startImagePath ?? "—"}
                    {attempt.startImageImported ? (
                      <span className="text-sky-300/80"> · imported</span>
                    ) : null}
                    {attempt.startImageFromPreview ? (
                      <span className="text-sky-300/80"> · kept preview</span>
                    ) : null}
                  </div>
                  {attempt.startImageInherited && (
                    <p
                      data-testid="scene-inherited-start"
                      className="rounded border border-amber-500/30 bg-amber-500/5 px-2 py-1 text-amber-200/80"
                    >
                      Start frame carried over from the previous scene, so this scene&apos;s start-frame
                      prompt was not rendered. Switch Scene continuity to &ldquo;Cut between
                      scenes&rdquo; if this scene is a separate shot.
                    </p>
                  )}
                  <div className="truncate">
                    end: {attempt.endImagePath ?? "—"}
                    {attempt.endImageImported ? (
                      <span className="text-sky-300/80"> · imported</span>
                    ) : null}
                    {attempt.endImageFromPreview ? (
                      <span className="text-sky-300/80"> · kept preview</span>
                    ) : null}
                  </div>
                  <div className="truncate" data-testid="scene-video-path">
                    video: {attempt.videoPath ?? "—"}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-slate-500">No media generated yet.</p>
              )}

              {playable.length > 0 && (
                <div
                  className="mt-3 grid gap-3 sm:grid-cols-3"
                  data-testid="scene-media-players"
                >
                  {playable.map((descriptor) => (
                    <MediaTile key={descriptor.url} descriptor={descriptor} />
                  ))}
                </div>
              )}

              {renders.some((entry) => entry.details) ? (
                <div className="mt-3 space-y-2">
                  {renders.map(({ label, details, swapped }) =>
                    details ? (
                      <SavedRenderDetails
                        key={label}
                        label={label}
                        details={details}
                        swapped={swapped}
                        onRemove={onRemoveRenderDetails && details.file ? () => onRemoveRenderDetails(details.file!) : undefined}
                      />
                    ) : null,
                  )}
                </div>
              ) : null}

              {supersededBy !== undefined ? (
                <p
                  data-testid="attempt-not-in-use"
                  className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
                >
                  These are the newest frames, but generation is still using{" "}
                  <strong>attempt {supersededBy}</strong>, the one you approved — so the next scene
                  inherits that end frame rather than the one shown here, and assembly uses its clip.
                  Approve this attempt to put it in use, or leave it if the approved take is the one you
                  want.
                </p>
              ) : null}

              <div className="mt-3 flex gap-2">
                {onGenerate && (
                  <button
                    onClick={onGenerate}
                    disabled={busy}
                    className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50"
                  >
                    {busy ? "Generating…" : attempt ? "Regenerate media" : "Generate media"}
                  </button>
                )}
                {onApprove && attempt && !attempt.approved && (
                  <button
                    onClick={onApprove}
                    disabled={busy}
                    className="rounded-md border border-white/10 px-3 py-1.5 text-xs hover:border-accent disabled:opacity-50"
                  >
                    Approve attempt
                  </button>
                )}
              </div>

              {onGenerateKeyframe && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-slate-500">Preview one frame:</span>
                  <button
                    onClick={() => onGenerateKeyframe("start_frame")}
                    disabled={busy}
                    className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent disabled:opacity-50"
                  >
                    Start frame only
                  </button>
                  <button
                    onClick={() => onGenerateKeyframe("end_frame")}
                    disabled={busy}
                    className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent disabled:opacity-50"
                  >
                    End frame only
                  </button>
                  {hasPreviews && onClearPreviews && (
                    <button
                      onClick={onClearPreviews}
                      disabled={busy}
                      className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent disabled:opacity-50"
                      data-testid="clear-previews"
                    >
                      Remove previews
                    </button>
                  )}
                  <span className="text-[10px] text-slate-600">
                    One image, no clip — for checking a prompt, model or LoRA change cheaply. Previews
                    are not part of an attempt and are never assembled.
                  </span>
                  {onAdoptPreview && hasPreviews && (
                    <div className="flex w-full flex-wrap items-center gap-2" data-testid="adopt-preview">
                      <span className="text-[11px] text-slate-500">Keep a preview as the frame:</span>
                      {(
                        [
                          ["start_frame", "Start", "preview_start_frame"],
                          ["end_frame", "End", "preview_end_frame"],
                        ] as const
                      ).map(([purpose, label, role]) =>
                        previewRoles.has(role) ? (
                          <button
                            key={purpose}
                            onClick={() => onAdoptPreview(purpose)}
                            disabled={busy || !attempt}
                            title={
                              attempt
                                ? undefined
                                : "Generate this scene's media first — a kept preview goes onto an attempt's keyframe."
                            }
                            className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent disabled:opacity-50"
                            data-testid={`adopt-preview-${purpose}`}
                          >
                            Keep {label.toLowerCase()} frame
                          </button>
                        ) : null,
                      )}
                      <span className="text-[10px] text-slate-600">
                        Puts the preview on this attempt in place of the rendered frame, without
                        downloading and re-importing it.
                      </span>
                    </div>
                  )}
                  {hasAdoptedPreview ? (
                    <div
                      className="w-full space-y-1 text-[10px] text-amber-300/80"
                      data-testid="adopted-preview-notes"
                    >
                      <p>
                        A kept preview is on this attempt. &ldquo;Regenerate media&rdquo; re-renders
                        both keyframes and will replace it — it will come back the same while the seed
                        and prompt are unchanged, and not once either has moved.
                      </p>
                      {attempt?.videoPath ? (
                        <p>
                          This attempt&apos;s clip was built from the frame the preview replaced, so the
                          video does not show it yet. Use &ldquo;Regenerate video for selected
                          scenes&rdquo; at the top of this page to rebuild the clip and keep the frame.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}

              {onPinOpeningFrame && scene.sceneNumber === 1 && (
                <OpeningFramePanel
                  pinned={openingFrame}
                  previewUrl={openingFrameUrl}
                  cropped={openingFrameCropped}
                  aspectRatio={aspectRatio}
                  busy={busy}
                  pending={openingFramePending}
                  error={openingFrameError}
                  onPin={onPinOpeningFrame}
                  onUnpin={onUnpinOpeningFrame}
                />
              )}

              {onImportFrame && attempt && (
                <div
                  className="mt-2 rounded-md border border-white/10 bg-black/20 p-2.5"
                  data-testid="import-frame"
                >
                  <p className="text-[11px] text-slate-500">
                    Import an image in place of a rendered frame — a picture you already have, or this
                    scene&apos;s own render taken away and edited.
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {(
                      [
                        ["start_frame", "Start", attempt.startImageImported],
                        ["end_frame", "End", attempt.endImageImported],
                      ] as const
                    ).map(([purpose, label, imported]) => (
                      <label
                        key={purpose}
                        className="flex flex-col gap-1 text-[11px] text-slate-400"
                      >
                        <span>
                          {label} frame
                          {imported ? <span className="text-sky-300/80"> · imported</span> : null}
                        </span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          disabled={busy}
                          data-testid={`import-${purpose}`}
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            // Cleared so re-picking the same file fires onChange again.
                            e.target.value = "";
                            if (file) onImportFrame(purpose, file);
                          }}
                          className="text-[11px] text-slate-400 file:mr-2 file:rounded-md file:border file:border-white/10 file:bg-panel/60 file:px-2.5 file:py-1 file:text-[11px] file:text-slate-200 disabled:opacity-50"
                        />
                      </label>
                    ))}
                  </div>

                  {hasImportedFrame ? (
                    <div
                      className="mt-2 space-y-1 border-t border-white/10 pt-2 text-[10px] text-amber-300/80"
                      data-testid="imported-frame-notes"
                    >
                      <p>
                        &ldquo;Regenerate media&rdquo; re-renders both keyframes and will discard the
                        imported image. To rebuild this scene&apos;s clip and keep the image, use
                        &ldquo;Regenerate video for selected scenes&rdquo; at the top of this page.
                      </p>
                      {attempt.videoPath ? (
                        <p>
                          This attempt&apos;s clip was built from the frame that has been replaced, so
                          the video does not show the imported image yet.
                        </p>
                      ) : null}
                      {attempt.endImageImported && endFrameCarriedToScene !== undefined ? (
                        <p data-testid="imported-frame-cascade">
                          Scene {endFrameCarriedToScene} carries this end frame as its own start frame,
                          so it shows the imported image too — and its clip is out of date for the same
                          reason.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}

              {onSwapFace && attempt && (attempt.startImagePath || attempt.endImagePath) && (
                <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="manual-face-swap">
                  <span className="text-[11px] text-slate-500">Swap face on:</span>
                  {(
                    [
                      ["start_frame", "Start", attempt.startImagePath, attempt.startImageSourcePath],
                      ["end_frame", "End", attempt.endImagePath, attempt.endImageSourcePath],
                    ] as const
                  ).map(([purpose, label, path, source]) => (
                    <span key={purpose} className="flex items-center gap-1">
                      <button
                        onClick={() => onSwapFace(purpose)}
                        disabled={busy || !path}
                        title={source ? "Re-runs the swap from the original render" : undefined}
                        className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent disabled:opacity-50"
                      >
                        {label} frame{source ? " ✓" : ""}
                      </button>
                      {source && onRevertFace ? (
                        <button
                          onClick={() => onRevertFace(purpose)}
                          disabled={busy}
                          title="Put back the frame as it was rendered"
                          className="rounded-md border border-white/10 px-2 py-1 text-[11px] text-slate-400 hover:border-accent disabled:opacity-50"
                        >
                          undo
                        </button>
                      ) : null}
                    </span>
                  ))}
                  <span className="text-[10px] text-slate-600">
                    For a shot the plan called faceless that came back with a face. A ✓ means the frame
                    is already swapped; re-running works from the original render, not the swap.
                  </span>
                  {attempt.videoPath ? (
                    <p className="w-full text-[10px] text-amber-300/80">
                      This attempt already has a clip, and it was built from the current frames —
                      regenerate the media to make the video match a swapped frame.
                    </p>
                  ) : null}
                </div>
              )}

              {onNewSeed && (
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-slate-500">
                    Seed: {seed === undefined ? "not set — minted on first render" : seed}
                  </span>
                  <button
                    onClick={onNewSeed}
                    disabled={busy || seed === undefined}
                    className="rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-accent disabled:opacity-50"
                    data-testid="new-seed"
                  >
                    New seed
                  </button>
                  <span className="text-[10px] text-slate-600">
                    Pinned so a preview predicts the keyframe. Regenerating with the same model, prompt,
                    steps and LoRAs reproduces the same image — take a new seed to get a different one.
                    Changing any of those already changes the image, so it needs no new seed.
                  </span>
                  {hasImportedFrame ? (
                    <span className="text-[10px] text-amber-300/80" data-testid="imported-seed-note">
                      An imported frame was not sampled from this seed, so the seed says nothing about
                      it. It describes what a regeneration would render in its place.
                    </span>
                  ) : null}
                </div>
              )}
            </div>
          )}
        </div>
      </details>
      {notices && !open ? <div className="px-4 pb-4">{notices}</div> : null}
    </article>
  );
}
