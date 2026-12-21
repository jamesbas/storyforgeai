import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Sharp } from "sharp";
import { logEvent } from "@/lib/telemetry";

/**
 * Smaller copies of a large keyframe (SPEC-014 M5).
 *
 * A Native keyframe can be 16 MP (H3 Image at 5472×3072). The frame itself is
 * kept, but a storyboard thumbnail and a clip's start/end input do not need
 * every pixel, so each gets a copy written beside the original and named from
 * it. Built on first use and rebuilt when older than the source.
 *
 * Every existing preset stays below both thresholds (the largest, High, is
 * 1920×1088 = 2.1 MP), so those frames are served and sent as they always were.
 *
 * No deletion helper: StoryForge never deletes a keyframe file (they are
 * WanGP's outputs), so a copy lives exactly as long as its original. Anything
 * that starts deleting keyframes must remove `derivativePaths(path)` with them.
 *
 * Fail-soft throughout: a copy that cannot be made (undecodable source, a
 * read-only outputs folder) is logged and the original is used instead.
 */

/** Long side of a storyboard thumbnail. */
export const PREVIEW_LONG_SIDE = 1536;

/**
 * Images with a long side above this get a thumbnail copy, and vision calls
 * shrink them. Every non-Native preset is at or below it (Q5).
 */
export const LARGE_IMAGE_LONG_SIDE = 2048;

/** A clip's start/end input is held at or below 4 MP (2048²). */
export const VIDEO_INPUT_MAX_PIXELS = 4_194_304;

/** Formats a clip-input copy keeps its source's extension in; WanGP writes png and jpeg. */
const WRITABLE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export type DerivativePaths = { preview: string; videoInput: string };

/** Where an image's copies live: beside it, named from it. */
export function derivativePaths(source: string): DerivativePaths {
  const ext = path.extname(source);
  const stem = path.join(path.dirname(source), path.basename(source, ext));
  return {
    preview: `${stem}.preview-${PREVIEW_LONG_SIDE}.jpg`,
    videoInput: `${stem}.video-4mp${ext}`,
  };
}

/** The size a clip input is shrunk to: ≤ 4 MP, even sides, same shape. */
export function videoInputSize(width: number, height: number): { width: number; height: number } {
  if (width * height <= VIDEO_INPUT_MAX_PIXELS) return { width, height };
  const scale = Math.sqrt(VIDEO_INPUT_MAX_PIXELS / (width * height));
  const even = (value: number) => Math.max(2, Math.floor((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

async function mtimeOf(file: string): Promise<number | undefined> {
  return fs.stat(file).then((stats) => (stats.isFile() ? stats.mtimeMs : undefined), () => undefined);
}

/** One build per target at a time; a thumbnail is often requested twice at once. */
const building = new Map<string, Promise<string>>();

type Build = {
  kind: "preview" | "video_input";
  target: string;
  /** Whether this source needs a copy at all, from its dimensions. */
  needed: (width: number, height: number) => boolean;
  render: (image: Sharp, width: number, height: number) => Sharp;
};

async function ensure(source: string, build: Build): Promise<string> {
  const sourceTime = await mtimeOf(source);
  // A missing source is the caller's 404 or failed job, not a copy problem.
  if (sourceTime === undefined) return source;
  const targetTime = await mtimeOf(build.target);
  if (targetTime !== undefined && targetTime >= sourceTime) return build.target;

  const pending = building.get(build.target);
  if (pending) return pending;
  const work = (async () => {
    try {
      const { width, height } = await sharp(source).metadata();
      if (!width || !height || !build.needed(width, height)) return source;
      // Written to a temporary name and renamed, so a reader never sees half a file.
      const temporary = `${build.target}.${randomUUID()}.tmp`;
      try {
        await build.render(sharp(source), width, height).toFile(temporary);
        await fs.rename(temporary, build.target);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => undefined);
      }
      const written = await fs.stat(build.target);
      logEvent("media.derivative_written", {
        kind: build.kind,
        source,
        fromPx: `${width}x${height}`,
        bytes: written.size,
      });
      return build.target;
    } catch (err) {
      logEvent("media.derivative_failed", {
        kind: build.kind,
        source,
        message: err instanceof Error ? err.message : String(err),
      });
      return source;
    }
  })();
  building.set(build.target, work);
  try {
    return await work;
  } finally {
    building.delete(build.target);
  }
}

/**
 * The file a storyboard thumbnail should show: a 1536-px JPEG copy for an image
 * whose long side exceeds 2048 px, otherwise the image itself.
 */
export function ensurePreview(source: string): Promise<string> {
  return ensure(source, {
    kind: "preview",
    target: derivativePaths(source).preview,
    needed: (width, height) => Math.max(width, height) > LARGE_IMAGE_LONG_SIDE,
    render: (image) =>
      image
        .resize({ width: PREVIEW_LONG_SIDE, height: PREVIEW_LONG_SIDE, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 90 }),
  });
}

/**
 * The file a clip should receive as a start or end frame: a ≤ 4 MP copy of a
 * larger keyframe, otherwise the keyframe itself. Video models resize their
 * inputs to the clip size anyway; this only keeps a 16 MP frame from being
 * uploaded, decoded and compressed for a 720p clip.
 */
export function ensureVideoInput(source: string): Promise<string> {
  const ext = path.extname(source).toLowerCase();
  if (!WRITABLE_EXTENSIONS.has(ext)) return Promise.resolve(source);
  return ensure(source, {
    kind: "video_input",
    target: derivativePaths(source).videoInput,
    needed: (width, height) => width * height > VIDEO_INPUT_MAX_PIXELS,
    render: (image, width, height) => {
      const resized = image.resize({ ...videoInputSize(width, height), fit: "fill" });
      return ext === ".png" ? resized.png() : ext === ".webp" ? resized.webp({ quality: 95 }) : resized.jpeg({ quality: 95 });
    },
  });
}
