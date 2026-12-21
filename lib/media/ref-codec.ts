/**
 * The pure half of opaque media references: encoding, parsing and URLs, with
 * no filesystem access, so client components can address a specific take.
 * Resolution to a path stays server-side in `refs.ts`.
 */

export const MEDIA_ROLES = ["start_frame", "end_frame", "video"] as const;
export type MediaRole = (typeof MEDIA_ROLES)[number];

/** Preview renders only ever produce keyframes, never a clip. */
export const PREVIEW_ROLES = ["start_frame", "end_frame"] as const;
export type PreviewRole = (typeof PREVIEW_ROLES)[number];

export type MediaRef =
  | { kind: "scene"; sceneId: string; attemptId: string; role: MediaRole }
  | { kind: "preview"; sceneId: string; role: PreviewRole }
  | { kind: "opening_frame" }
  | { kind: "cue"; cueId: string }
  | { kind: "rough_cut" }
  | { kind: "final_cut" };

const SEP = "~";
const ROUGH_CUT_ID = "rough-cut";
const FINAL_CUT_ID = "final-cut";
/** One per project, so it needs no identifier of its own. */
const OPENING_FRAME_ID = "opening-frame";
/** Ids are app-generated (UUIDs / slugs); reject anything that could be a path. */
const SAFE_ID = /^[A-Za-z0-9._-]+$/;

export function encodeMediaRef(ref: MediaRef): string {
  if (ref.kind === "rough_cut") return ROUGH_CUT_ID;
  if (ref.kind === "final_cut") return FINAL_CUT_ID;
  if (ref.kind === "opening_frame") return OPENING_FRAME_ID;
  if (ref.kind === "cue") return ["cue", ref.cueId].join(SEP);
  if (ref.kind === "preview") return ["preview", ref.sceneId, ref.role].join(SEP);
  return ["scene", ref.sceneId, ref.attemptId, ref.role].join(SEP);
}

export function parseMediaRef(assetId: string): MediaRef | null {
  if (assetId === ROUGH_CUT_ID) return { kind: "rough_cut" };
  if (assetId === FINAL_CUT_ID) return { kind: "final_cut" };
  if (assetId === OPENING_FRAME_ID) return { kind: "opening_frame" };

  const parts = assetId.split(SEP);
  if (parts[0] === "cue") {
    if (parts.length !== 2 || !SAFE_ID.test(parts[1]!)) return null;
    return { kind: "cue", cueId: parts[1]! };
  }
  if (parts[0] === "preview") {
    if (parts.length !== 3 || !SAFE_ID.test(parts[1]!)) return null;
    if (!(PREVIEW_ROLES as readonly string[]).includes(parts[2]!)) return null;
    return { kind: "preview", sceneId: parts[1]!, role: parts[2] as PreviewRole };
  }
  if (parts.length !== 4 || parts[0] !== "scene") return null;
  const [, sceneId, attemptId, role] = parts;
  if (!SAFE_ID.test(sceneId!) || !SAFE_ID.test(attemptId!)) return null;
  if (!(MEDIA_ROLES as readonly string[]).includes(role!)) return null;
  return { kind: "scene", sceneId: sceneId!, attemptId: attemptId!, role: role as MediaRole };
}

export function mediaUrl(projectId: string, assetId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(assetId)}`;
}

/**
 * The thumbnail form of an image's media URL. The server sends a 1536-px copy
 * of a Native keyframe and the image itself otherwise (SPEC-014 M5).
 */
export function previewVariantUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}variant=preview`;
}
