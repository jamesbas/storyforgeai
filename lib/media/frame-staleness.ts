import { renderDetailsFor } from "@/lib/schemas/render-details";
import type { ProjectRecord, Scene } from "@/lib/schemas/storyboard";

/** Short and stable, for telling whether a prompt is still the one a picture was made from. */
export function textKey(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = (Math.imul(hash, 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}

/**
 * The scene's keyframes whose prompt has changed since they were rendered.
 *
 * A render remembers the prompt it was written from. One made before that was
 * recorded is judged by the physics corrections made since, which name what they
 * changed; any other edit to an older picture goes unnoticed rather than being
 * guessed at. An imported picture was never made from the prompt, and an opening
 * carried over from the scene before is that scene's to answer for.
 */
export function framesOutOfDate(record: Pick<ProjectRecord, "attempts" | "poseFixes">, scene: Scene): ("start" | "end")[] {
  const attempts = record.attempts?.[scene.id] ?? [];
  const attempt = attempts.find((candidate) => candidate.approved) ?? attempts.at(-1);
  if (!attempt) return [];
  const changedSince = (field: string) => (record.poseFixes ?? []).some((fix) =>
    !fix.undone && fix.at > attempt.createdAt && fix.changes.some((change) => change.sceneId === scene.id && change.field === field));
  const frames = [
    { frame: "start" as const, field: "startFramePrompt" as const, path: attempt.startImagePath, source: attempt.startImageSourcePath, other: attempt.startImageImported || attempt.startImageInherited },
    { frame: "end" as const, field: "endFramePrompt" as const, path: attempt.endImagePath, source: attempt.endImageSourcePath, other: attempt.endImageImported },
  ];
  return frames.flatMap(({ frame, field, path, source, other }) => {
    if (!path || other) return [];
    const made = renderDetailsFor(attempt.frameRenders, path, source)?.written;
    const stale = made ? made !== textKey(scene.prompts[field]) : changedSince(field);
    return stale ? [frame] : [];
  });
}