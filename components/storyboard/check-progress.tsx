"use client";

import { JobProgress } from "@/components/shared/work-progress";
import type { SceneChecksApi } from "@/components/storyboard/use-scene-checks";

/**
 * How far a run of scene checks, or of fixes to what they found, has got.
 * Keyframes those fixes render again are followed by the render's own panel.
 */
export function CheckProgress({ checks }: { checks: SceneChecksApi }) {
  const run = checks.data?.fixRun;
  if (run?.state === "fixing") {
    return (
      <JobProgress
        title="Fixing issues across scenes"
        sceneNumber={run.items[run.processed]?.sceneNumber}
        done={run.processed}
        total={run.items.length}
        startedAt={run.startedAt}
        detail="Rewriting the part that is wrong, and checking the new words."
        note={run.rerender ? "The changed keyframes are rendered again afterwards." : "Keyframes are not redone."}
        onStop={() => void checks.stopFixAll()}
      />
    );
  }
  const progress = checks.data?.progress;
  if (!progress?.active) return null;
  const { cards, entries, remaining } = progress;
  const stop = () => void checks.cancel();
  if (cards?.state === "reading") {
    return (
      <JobProgress title="Checking scenes" step="getting ready" done={cards.done} total={cards.total} startedAt={cards.startedAt}
        detail="Reading the cards and prompts nobody has checked yet." note="Changes nothing." onStop={stop} />
    );
  }
  const current = entries.find((entry) => entry.state === "running");
  const began = entries.flatMap((entry) => entry.startedAt ?? []).sort()[0];
  return (
    <JobProgress
      title={current?.depth === "keyframes" ? "Checking keyframes" : "Checking scenes"}
      sceneNumber={current?.sceneNumber}
      done={entries.length - remaining}
      total={entries.length}
      startedAt={began}
      detail={current?.depth === "keyframes" ? "Looking at the pictures against the scene card." : "Reading the prompts against the scene card."}
      note="Changes nothing."
      onStop={stop}
    />
  );
}