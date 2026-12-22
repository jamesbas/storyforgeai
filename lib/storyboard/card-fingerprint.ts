import type { SceneDraft } from "@/lib/schemas/storyboard";

/** What a card says happens, which is what anything read from it depends on. */
export type CardText = Pick<SceneDraft, "title" | "storyBeat" | "actionDescription" | "visualDescription">;

/** A short fingerprint of what a card says, so a card edited since is read again. */
export function cardFingerprint(scene: CardText): string {
  const text = [scene.title, scene.storyBeat, scene.actionDescription, scene.visualDescription].join("\n");
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) hash = (Math.imul(hash, 33) ^ text.charCodeAt(i)) >>> 0;
  return `${text.length.toString(36)}-${hash.toString(36)}`;
}