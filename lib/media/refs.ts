import fs from "node:fs";
import path from "node:path";
import type { ProjectRecord } from "@/lib/schemas/storyboard";
import { safeResolveMediaPath } from "@/lib/media/path-policy";
import {
  encodeMediaRef,
  mediaUrl,
  PREVIEW_ROLES,
  type MediaRef,
  type MediaRole,
} from "@/lib/media/ref-codec";

export * from "@/lib/media/ref-codec";

/**
 * Opaque media references.
 *
 * Browsers never receive a filesystem path. They receive an asset id built from
 * app-level identifiers (scene id, attempt id, role), and the server resolves
 * that back to a path through the persisted `ProjectRecord`. This is the
 * opaque-id indirection easynediacreator uses, but backed by durable project
 * state instead of an in-memory registry, so handles survive a restart.
 */

function attemptPath(record: ProjectRecord, ref: Extract<MediaRef, { kind: "scene" }>) {
  const attempt = record.attempts?.[ref.sceneId]?.find((a) => a.id === ref.attemptId);
  if (!attempt) return undefined;
  if (ref.role === "start_frame") return attempt.startImagePath;
  if (ref.role === "end_frame") return attempt.endImagePath;
  return attempt.videoPath;
}

function previewPath(record: ProjectRecord, ref: Extract<MediaRef, { kind: "preview" }>) {
  const preview = record.previews?.[ref.sceneId];
  if (!preview) return undefined;
  return ref.role === "start_frame" ? preview.startFramePath : preview.endFramePath;
}

/** Resolve a reference to a policy-approved absolute path, or null. */
export function resolveMediaPath(record: ProjectRecord, ref: MediaRef): string | null {
  const raw =
    ref.kind === "scene"
      ? attemptPath(record, ref)
      : ref.kind === "preview"
        ? previewPath(record, ref)
        : ref.kind === "opening_frame"
          ? record.project.openingFrame?.path
          : ref.kind === "cue"
            ? record.audioPlan?.cues.find((c) => c.id === ref.cueId)?.generatedPath
            : ref.kind === "rough_cut"
              ? record.assembly?.roughCutPath
              : record.assembly?.finalPath;
  if (!raw) return null;
  return safeResolveMediaPath(raw);
}

const VIDEO_EXTENSIONS = new Set([".mp4", ".webm", ".mov", ".mkv"]);
const AUDIO_EXTENSIONS = new Set([".wav", ".mp3", ".m4a", ".flac", ".ogg", ".opus"]);

export function mediaKindFor(filePath: string): "image" | "video" | "audio" {
  const ext = path.extname(filePath).toLowerCase();
  if (VIDEO_EXTENSIONS.has(ext)) return "video";
  if (AUDIO_EXTENSIONS.has(ext)) return "audio";
  return "image";
}

export type MediaDescriptor = {
  assetId: string;
  label: string;
  kind: "image" | "video" | "audio";
  url: string;
  downloadUrl: string;
  available: boolean;
  sizeBytes?: number;
  sceneId?: string;
  attemptId?: string;
  cueId?: string;
  role: string;
  /** A keyframe preview rather than an attempt's media. */
  preview: boolean;
};

function describe(
  projectId: string,
  record: ProjectRecord,
  ref: MediaRef,
  label: string,
  role: string,
  extra: { sceneId?: string; attemptId?: string; cueId?: string } = {},
): MediaDescriptor | null {
  const resolved = resolveMediaPath(record, ref);
  if (!resolved) return null;

  let available = false;
  let sizeBytes: number | undefined;
  let version = "0";
  try {
    const stats = fs.statSync(/*turbopackIgnore: true*/ resolved);
    available = stats.isFile();
    sizeBytes = available ? stats.size : undefined;
    if (available) version = `${Math.trunc(stats.mtimeMs)}-${stats.size}`;
  } catch {
    available = false;
  }

  const assetId = encodeMediaRef(ref);
  /**
   * The asset id names a slot, not a picture.
   *
   * Replacing an attempt's frame in place — a face swap, an imported image, the
   * carried-over start frame of the next scene — leaves the id, and so the URL,
   * byte for byte what it was. Nothing then tells the browser its `<img>` is out
   * of date, and it goes on showing the picture it has already painted. Stamping
   * the file's identity into the URL is what makes the two distinguishable.
   */
  const url = `${mediaUrl(projectId, assetId)}?v=${version}`;
  return {
    assetId,
    label,
    kind: mediaKindFor(resolved),
    url,
    downloadUrl: `${url}&download=1`,
    available,
    ...(sizeBytes === undefined ? {} : { sizeBytes }),
    ...extra,
    role,
    preview: ref.kind === "preview",
  };
}

/**
 * Every servable asset for a project, with an `available` flag so the UI can
 * render players only for media that actually exists on disk (demo-mode mock
 * paths report unavailable).
 *
 * Scene media is the newest attempt, matching what the scene card names above
 * the players and what its Approve button acts on. Preferring an approved
 * attempt here left a scene that had just rendered a clip playing the older
 * approved take, which has no clip: the new one could not be reviewed before
 * being approved, which is the only reason to review it. Assembly keeps its own
 * stricter rule and is unaffected — see `selectApprovedAttempt`.
 */
export function listProjectMedia(record: ProjectRecord): MediaDescriptor[] {
  const projectId = record.project.id;
  const out: MediaDescriptor[] = [];

  for (const scene of record.storyboard?.scenes ?? []) {
    const attempts = record.attempts?.[scene.id] ?? [];
    const attempt = attempts[attempts.length - 1];
    if (!attempt) continue;

    const common = { sceneId: scene.id, attemptId: attempt.id };
    const entries: [MediaRole, string][] = [
      ["start_frame", `Scene ${scene.sceneNumber} start frame`],
      ["end_frame", `Scene ${scene.sceneNumber} end frame`],
      ["video", `Scene ${scene.sceneNumber} clip`],
    ];
    for (const [role, label] of entries) {
      const descriptor = describe(
        projectId,
        record,
        { kind: "scene", sceneId: scene.id, attemptId: attempt.id, role },
        label,
        role,
        common,
      );
      if (descriptor) out.push(descriptor);
    }
  }

  // Keyframe previews are listed alongside attempts so the scene card can show
  // the still it just rendered. They are additive: unlike an attempt, a preview
  // never displaces the media a finished scene already has.
  for (const scene of record.storyboard?.scenes ?? []) {
    if (!record.previews?.[scene.id]) continue;
    for (const role of PREVIEW_ROLES) {
      const descriptor = describe(
        projectId,
        record,
        { kind: "preview", sceneId: scene.id, role },
        `Scene ${scene.sceneNumber} ${role === "start_frame" ? "start" : "end"} frame preview`,
        `preview_${role}`,
        { sceneId: scene.id },
      );
      if (descriptor) out.push(descriptor);
    }
  }

  const roughCut = describe(projectId, record, { kind: "rough_cut" }, "Rough cut", "rough_cut");
  if (roughCut) out.push(roughCut);
  const finalCut = describe(projectId, record, { kind: "final_cut" }, "Final cut", "final_cut");
  if (finalCut) out.push(finalCut);

  for (const cue of record.audioPlan?.cues ?? []) {
    const descriptor = describe(
      projectId,
      record,
      { kind: "cue", cueId: cue.id },
      `${cue.kind === "music" ? "Music" : "SFX"} cue`,
      `cue_${cue.kind}`,
      { sceneId: cue.sceneId, cueId: cue.id },
    );
    if (descriptor) out.push(descriptor);
  }

  return out;
}
