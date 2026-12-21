import { z } from "zod";
import { getProjectRecord } from "@/lib/services/project-service";
import { mediaKindFor, parseMediaRef, resolveMediaPath } from "@/lib/media/refs";
import { safeResolveMediaPath } from "@/lib/media/path-policy";
import { streamFile } from "@/lib/media/streaming";
import { ensurePreview } from "@/lib/media/derivatives";
import { NotFoundError } from "@/lib/errors";

export const dynamic = "force-dynamic";

/** Validated, and never used to build a path: it only picks a derivative. */
const variantSchema = z.enum(["preview"]).optional();

/**
 * Stream a project's generated media by opaque asset id.
 *
 * The browser never sees a filesystem path: the id names a scene/attempt/role
 * (or the rough/final cut), the path comes from the persisted project record,
 * and `resolveMediaPath` enforces the approved-root policy before any read.
 *
 * `?variant=preview` asks for a storyboard thumbnail of an image: a 1536-px
 * copy of a Native keyframe, or the image itself when it is no larger than
 * every other preset (SPEC-014 M5).
 */
export async function GET(
  request: Request,
  props: { params: Promise<{ projectId: string; assetId: string }> }
) {
  const params = await props.params;
  const ref = parseMediaRef(decodeURIComponent(params.assetId));
  if (!ref) return new Response("Unknown media reference.", { status: 400 });
  const variant = variantSchema.safeParse(new URL(request.url).searchParams.get("variant") ?? undefined);
  if (!variant.success) return new Response("Unknown media variant.", { status: 400 });

  let filePath: string | null;
  try {
    filePath = resolveMediaPath(await getProjectRecord(params.projectId), ref);
  } catch (err) {
    if (err instanceof NotFoundError) return new Response("Project was not found.", { status: 404 });
    throw err;
  }
  if (!filePath) return new Response("Media was not found.", { status: 404 });

  if (variant.data === "preview") {
    if (mediaKindFor(filePath) !== "image") {
      return new Response("Only images have a preview variant.", { status: 400 });
    }
    // Named from an approved original and written beside it; checked again all
    // the same, so a link planted under that name cannot lead outside the roots.
    filePath = safeResolveMediaPath(await ensurePreview(filePath)) ?? filePath;
  }
  return streamFile(filePath, request);
}
