import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { LARGE_IMAGE_LONG_SIDE, PREVIEW_LONG_SIDE } from "@/lib/media/derivatives";
import { logEvent } from "@/lib/telemetry";

/**
 * Turn image files into the data URLs a vision model accepts.
 *
 * Shared rather than duplicated: QC reads keyframes and the Concept Reader reads
 * uploaded references, and two callers should not each own a base64 encoder with
 * its own idea of the size limit.
 *
 * Skip-on-error throughout. A file this host cannot read or decode is a missing
 * input, not a failure of whatever was going to look at it.
 */

/** Formats a vision model accepts. WanGP writes png and jpeg. */
const MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/**
 * Past this an image is shrunk rather than sent. A local vision model turns
 * pixels into tokens, and a full 1920x1088 frame can cost more prompt budget
 * than the whole scene card — for a judgement a smaller copy supports just as
 * well.
 */
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

/**
 * A loaded image and the file it came from.
 *
 * The path travels with the URL because skipping is silent by design: a caller
 * that labelled images by their position in the input would, after one skip,
 * name every remaining image as its neighbour.
 */
export type LoadedImage = { path: string; url: string };

/**
 * The data URL for one image, or null when it cannot be decoded.
 *
 * An image within every non-Native preset (long side ≤ 2048 px, ≤ 6 MB) is
 * sent byte for byte, exactly as before (SPEC-014 Q5). A larger one — a Native
 * keyframe, a big concept upload — is sent as an in-memory JPEG at 1536 px on
 * the long side instead of being skipped.
 */
async function encode(
  bytes: Buffer,
  mime: string,
  purpose: string,
  label: string,
): Promise<string | null> {
  let width: number | undefined;
  let height: number | undefined;
  try {
    ({ width, height } = await sharp(bytes).metadata());
  } catch {
    // Unset dimensions are treated the same way below.
  }
  if (!width || !height) {
    logEvent("image.skipped", { purpose, path: label, reason: "undecodable", bytes: bytes.byteLength });
    return null;
  }
  if (Math.max(width, height) <= LARGE_IMAGE_LONG_SIDE && bytes.byteLength <= MAX_IMAGE_BYTES) {
    return `data:${mime};base64,${bytes.toString("base64")}`;
  }
  try {
    const { data, info } = await sharp(bytes)
      .rotate()
      .resize({ width: PREVIEW_LONG_SIDE, height: PREVIEW_LONG_SIDE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 90 })
      .toBuffer({ resolveWithObject: true });
    logEvent("image.downscaled", {
      purpose,
      path: label,
      fromPx: `${width}x${height}`,
      toPx: `${info.width}x${info.height}`,
      bytes: data.byteLength,
    });
    return `data:image/jpeg;base64,${data.toString("base64")}`;
  } catch {
    logEvent("image.skipped", { purpose, path: label, reason: "undecodable", bytes: bytes.byteLength });
    return null;
  }
}

export async function loadImagesAsDataUrls(
  paths: readonly (string | undefined)[],
  purpose: string,
): Promise<LoadedImage[]> {
  const urls: LoadedImage[] = [];
  for (const file of paths) {
    if (!file) continue;
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime) {
      logEvent("image.skipped", { purpose, path: file, reason: "unsupported_format" });
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch {
      logEvent("image.skipped", { purpose, path: file, reason: "unreadable" });
      continue;
    }
    const url = await encode(bytes, mime, purpose, file);
    if (url) urls.push({ path: file, url });
  }
  return urls;
}

/** The formats above, as the content types an upload declares. */
const ACCEPTED_MIME = new Set(Object.values(MIME));

/**
 * The same encoding for an upload that never reaches disk.
 *
 * The concept helper runs before a project exists, so its images have nowhere
 * to be stored and no id to be stored under. They are read for one call and
 * dropped, which is also why nothing here needs cleaning up afterwards.
 *
 * Same skip-on-error discipline as the path version: a file this host cannot
 * decode is a missing input, not a failed request.
 */
export async function uploadsAsDataUrls(
  files: readonly File[],
  purpose: string,
): Promise<string[]> {
  const urls: string[] = [];
  for (const file of files) {
    const mime = file.type.toLowerCase();
    if (!ACCEPTED_MIME.has(mime)) {
      logEvent("image.skipped", { purpose, path: file.name, reason: "unsupported_format" });
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = Buffer.from(await file.arrayBuffer());
    } catch {
      logEvent("image.skipped", { purpose, path: file.name, reason: "unreadable" });
      continue;
    }
    const url = await encode(bytes, mime, purpose, file.name);
    if (url) urls.push(url);
  }
  return urls;
}
