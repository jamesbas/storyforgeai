import {
  MAX_CLIP_TRIM_SECONDS,
  snapTrimSeconds,
  type ClipTrim,
  type SceneTrim,
} from "@/lib/schemas/assembly";

/**
 * Head/tail clip trims: which trim a scene uses, how much of it can actually
 * apply, and what a freeze scan suggests. Pure, so the assembly screen and the
 * server answer from the same rules.
 */

export const NO_TRIM: ClipTrim = { startSeconds: 0, endSeconds: 0 };

/** Never trim a clip below this, however short it is. */
export const MIN_KEPT_CLIP_SECONDS = 0.5;

export type TrimSource = "scene" | "project" | "none";

type TrimSettings = {
  clipTrim?: ClipTrim;
  sceneTrims?: Record<string, SceneTrim>;
};

/** Whether a scene's own trim was set on this take. */
export function sceneTrimApplies(trim: SceneTrim | undefined, attemptId: string | undefined): boolean {
  return Boolean(trim?.attemptId && attemptId && trim.attemptId === attemptId);
}

/**
 * The trim for one take of a scene.
 *
 * A scene's own trim replaces the project default — it does not add to it — but
 * only for the take it was set on. Any other take, such as a re-render, falls
 * back to the project trim.
 */
export function resolveSceneTrim(
  project: TrimSettings,
  sceneId: string,
  attemptId: string | undefined,
): ClipTrim & { source: TrimSource } {
  const own = project.sceneTrims?.[sceneId];
  if (own && sceneTrimApplies(own, attemptId)) {
    return { startSeconds: own.startSeconds, endSeconds: own.endSeconds, source: "scene" };
  }
  if (project.clipTrim && isTrimmed(project.clipTrim)) return { ...project.clipTrim, source: "project" };
  return { ...NO_TRIM, source: "none" };
}

export function isTrimmed(trim: ClipTrim): boolean {
  return trim.startSeconds > 0 || trim.endSeconds > 0;
}

function round(value: number, places = 3): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/**
 * The trim that can actually apply to a clip of `clipSeconds`.
 *
 * The tail gives way first, then the head, so at least `MIN_KEPT_CLIP_SECONDS`
 * survives — a project-wide trim must never empty a short final scene.
 */
export function effectiveTrim(clipSeconds: number, trim: ClipTrim): ClipTrim {
  const room = Math.max(0, clipSeconds - Math.min(MIN_KEPT_CLIP_SECONDS, clipSeconds));
  const endSeconds = Math.min(trim.endSeconds, room);
  const startSeconds = Math.min(trim.startSeconds, room - endSeconds);
  return { startSeconds: round(startSeconds), endSeconds: round(endSeconds) };
}

/** Seconds a clip occupies once trimmed. */
export function trimmedSeconds(clipSeconds: number, trim: ClipTrim): number {
  const applied = effectiveTrim(clipSeconds, trim);
  return round(clipSeconds - applied.startSeconds - applied.endSeconds);
}

/** A run of frozen (unchanging) video, in seconds from the clip's start. */
export type FreezeInterval = { startSeconds: number; endSeconds: number };

/**
 * `freezedetect` reports one held beat as several back-to-back chunks once
 * encoder noise nudges a frame past its threshold; a gap this short (about two
 * frames) is the same pause.
 */
const FREEZE_MERGE_GAP_SECONDS = 0.1;

function mergeFreezes(intervals: FreezeInterval[]): FreezeInterval[] {
  const merged: FreezeInterval[] = [];
  for (const interval of [...intervals].sort((a, b) => a.startSeconds - b.startSeconds)) {
    const last = merged.at(-1);
    if (last && interval.startSeconds - last.endSeconds <= FREEZE_MERGE_GAP_SECONDS) {
      last.endSeconds = Math.max(last.endSeconds, interval.endSeconds);
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

/**
 * Parse `freezedetect` metadata from ffmpeg's stderr, merging chunks of one
 * pause.
 *
 * A freeze still running when the clip ends never gets a `freeze_end`, which is
 * exactly the held last beat this exists to find — so an unclosed start runs to
 * `clipSeconds`.
 */
export function parseFreezeDetect(stderr: string, clipSeconds?: number | null): FreezeInterval[] {
  const intervals: FreezeInterval[] = [];
  let open: number | undefined;
  const pattern = /lavfi\.freezedetect\.freeze_(start|end):\s*(-?[\d.]+)/g;
  for (const match of stderr.matchAll(pattern)) {
    const value = Number(match[2]);
    if (!Number.isFinite(value)) continue;
    if (match[1] === "start") {
      open = value;
    } else if (open !== undefined) {
      intervals.push({ startSeconds: round(Math.max(0, open)), endSeconds: round(value) });
      open = undefined;
    }
  }
  if (open !== undefined && clipSeconds != null && clipSeconds > open) {
    intervals.push({ startSeconds: round(Math.max(0, open)), endSeconds: round(clipSeconds) });
  }
  return mergeFreezes(intervals);
}

/**
 * How close to an edge a freeze must sit to count as a held head or tail.
 *
 * Not zero: WanGP clips often end on a few frames of jitter after the pause, and
 * those frames are worth cutting along with it.
 */
export const EDGE_TOLERANCE_SECONDS = 0.35;

/** The freezes, if any, holding the head and tail of a clip's kept material. */
export function edgeFreezes(
  freezes: FreezeInterval[],
  usableSeconds: number,
): { head?: FreezeInterval; tail?: FreezeInterval } {
  const head = freezes.find(
    (f) => f.startSeconds <= EDGE_TOLERANCE_SECONDS && f.endSeconds > 0 && f.startSeconds < usableSeconds,
  );
  const tail = [...freezes]
    .reverse()
    .find(
      (f) =>
        f.startSeconds < usableSeconds && f.endSeconds >= usableSeconds - EDGE_TOLERANCE_SECONDS,
    );
  return { ...(head ? { head } : {}), ...(tail ? { tail } : {}) };
}

/** Round up to the slider grid, so a suggestion removes every frozen frame. */
function ceilToStep(value: number): number {
  const steps = Math.ceil(round(value / 0.05, 6));
  return snapTrimSeconds(Math.min(MAX_CLIP_TRIM_SECONDS, steps * 0.05));
}

/**
 * Turn the freezes in a clip into a head/tail trim.
 *
 * `usableSeconds` is where the clip's kept material ends — its planned length,
 * capped by the file — so a freeze in footage the plan already discards (the
 * last scene's runtime trim) suggests nothing. Freezes in the middle of a clip
 * are left alone: a trim cannot remove them.
 */
export function suggestTrimFromFreezes(
  freezes: FreezeInterval[],
  usableSeconds: number,
): ClipTrim {
  const { head, tail } = edgeFreezes(freezes, usableSeconds);
  const startSeconds = head ? ceilToStep(Math.min(head.endSeconds, usableSeconds)) : 0;
  const endSeconds = tail ? ceilToStep(usableSeconds - tail.startSeconds) : 0;
  return effectiveTrim(usableSeconds, { startSeconds, endSeconds });
}
