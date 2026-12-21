/**
 * Real image bytes for tests that feed the vision loader.
 *
 * Since SPEC-014 M5 the loader decodes every image (to decide whether to shrink
 * it) and skips one it cannot decode, so a handful of arbitrary bytes named
 * `.png` is no longer an image.
 */

/** A 1×1 PNG, small enough to sit inline. */
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** The same bytes as a fresh array, for `File`-like uploads. */
export function tinyPngBytes(): Uint8Array {
  return new Uint8Array(TINY_PNG);
}
