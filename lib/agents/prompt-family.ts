import { familyOf, isMinimaxFamily, type ModelFamily } from "@/lib/wangp/family";
import { countWords } from "@/lib/agents/media-prompt-spec";
import type { ImageRenderTarget } from "@/lib/wangp/image-capabilities";

/**
 * Whether a storyboard's clip prompts were written for the model it now uses.
 *
 * A clip prompt is not portable between families and the mismatch is silent:
 * an LTX prompt renders perfectly well on MiniMax H3, it is simply a third of
 * the length H3 is built to consume and uses camera words H3 does not know. The
 * clip comes back worse and nothing says why, so the storyboard has to notice.
 *
 * Judged one scene at a time, because a storyboard is rarely all one thing.
 * Scenes get rewritten individually, a run can fail partway, and a model can be
 * changed between two sittings — so asking only whether *any* scene looks
 * current would let a mostly stale storyboard pass on the strength of its best
 * scene.
 */

export type PromptFamilyCheck = {
  /** What the stale prompts were written for, when that can be established. */
  writtenFor: string;
  /** Whether the answer came from a recorded stamp or was inferred. */
  certainty: "stamped" | "inferred";
  /** How many scenes disagree with the pinned model, out of how many. */
  staleScenes: number;
  totalScenes: number;
  /** The clip prompts were never written, because the project did not render video. */
  deferred: boolean;
};

/**
 * The stamp on a clip prompt the storyboard run chose not to write.
 *
 * A project that only renders keyframes has no use for the clip prompt, so the
 * run skips the model call and leaves the builder's template in its place. The
 * stamp is what keeps that template from being mistaken for a written prompt
 * once the project moves to a mode that renders clips.
 */
export const DEFERRED_VIDEO_PROMPT = "deferred";

/**
 * Whether the guidance that wrote these prompts is the guidance in force now.
 *
 * A separate question from which model they were written for, and one the
 * family check cannot answer: the wording the agents are given changes between
 * releases, and a prompt written under older wording is stale without anything
 * about the project having moved. Version tags are recorded per execution
 * exactly so this can be asked.
 */
export function promptsPredateGuidance(
  versions: readonly (string | undefined)[],
  current: string,
): boolean {
  return versions.some((version) => version !== undefined && version !== current);
}

type PromptLike = {
  videoSoundscape?: string;
  videoScore?: string;
  videoPromptFamily?: string;
};

/**
 * The prompt fields that identify their own author.
 *
 * Ambience and score are requested as separate fields by exactly one branch of
 * the video directive — MiniMax H3's, the only family asked to keep them out of
 * the prose. Either one will do: a scene can legitimately carry no score, so
 * requiring both would call a silent shot stale.
 */
function looksWrittenForH3(prompts: PromptLike): boolean {
  return Boolean(prompts.videoSoundscape?.trim() || prompts.videoScore?.trim());
}

/** A stamp is evidence; without one, the audio fields are the tell. */
function isStale(prompts: PromptLike, current: ModelFamily): boolean {
  if (prompts.videoPromptFamily) return prompts.videoPromptFamily !== current;
  return isMinimaxFamily(current) !== looksWrittenForH3(prompts);
}

export function checkPromptFamily(args: {
  /** The project's pinned video model. Unpinned falls through to the router. */
  videoModel: string | undefined;
  scenes: readonly { prompts: PromptLike }[];
}): PromptFamilyCheck | null {
  // A prompt that was never written is stale whatever the pin says, and needs
  // no pin to be reported: the template would otherwise render without a word.
  const deferred = args.scenes.filter(
    (scene) => scene.prompts.videoPromptFamily === DEFERRED_VIDEO_PROMPT,
  );
  if (deferred.length) {
    return {
      writtenFor: DEFERRED_VIDEO_PROMPT,
      certainty: "stamped",
      staleScenes: deferred.length,
      totalScenes: args.scenes.length,
      deferred: true,
    };
  }

  // No pin, no claim: an unpinned project resolves at render time, so there is
  // no family for the prompts to disagree with.
  if (!args.videoModel || !args.scenes.length) return null;
  const current = familyOf(args.videoModel);
  if (current === "unknown") return null;

  const stale = args.scenes.filter((scene) => isStale(scene.prompts, current));
  if (!stale.length) return null;

  const stamped = stale
    .map((scene) => scene.prompts.videoPromptFamily)
    .find((family): family is string => Boolean(family));

  return {
    writtenFor:
      stamped ?? (isMinimaxFamily(current) ? "another model" : ("minimax" satisfies ModelFamily)),
    certainty: stamped ? "stamped" : "inferred",
    staleScenes: stale.length,
    totalScenes: args.scenes.length,
    deferred: false,
  };
}

type ImagePromptLike = {
  startFramePrompt: string;
  endFramePrompt: string;
  endFrameEditPrompt?: string;
  imagePromptFamily?: string;
  imagePromptCeiling?: number;
};

export type ImagePromptFitCheck = {
  /** How many scenes hold a keyframe prompt longer than the rendering model reads. */
  staleScenes: number;
  staleSceneIds: string[];
  totalScenes: number;
  /** The family a stale scene was stamped as written for, or "unknown". */
  writtenFor: string;
  /** Whether a stale scene carried a stamp, or only its length gave it away. */
  certainty: "stamped" | "inferred";
};

/** Words of a prompt's prose; a structured (Fibo VGL) prompt counts its text values. */
function proseWords(text: string | undefined): number {
  if (!text?.trim()) return 0;
  if (text.trimStart().startsWith("{")) {
    try {
      const strings = (value: unknown): string[] =>
        typeof value === "string" ? [value]
          : Array.isArray(value) ? value.flatMap(strings)
            : value && typeof value === "object" ? Object.values(value).flatMap(strings)
              : [];
      return countWords(strings(JSON.parse(text)).join(" "));
    } catch {
      // Not JSON after all: counted as written.
    }
  }
  return countWords(text);
}

/**
 * Whether a storyboard's keyframe prompts fit the model that will render them
 * (SPEC-014 M4).
 *
 * The clip check above asks which family a prompt was written for; this one
 * asks only whether it is longer than the rendering model reads, because that
 * is the failure that loses text without a word: a storyboard written for
 * Qwen Image 2.1, which reads long prompts, and rendered on Krea 2, which stops
 * at about 370 words, drops the end of every long frame — the headcount and the
 * appended cast and wardrobe lines.
 *
 * A scene is flagged only when both hold: it was not sized under this ceiling
 * (no stamp, or a higher one), and a frame prompt really is longer than it. A
 * stamp alone is not enough — most prompts written for a long-context model are
 * short anyway — and length alone would flag a hand edit the scene check
 * already reports. Null when the target sets no ceiling.
 */
export function checkImagePromptFit(args: {
  target: Pick<ImageRenderTarget, "budgetWords">;
  scenes: readonly { id: string; prompts: ImagePromptLike }[];
}): ImagePromptFitCheck | null {
  const ceiling = args.target.budgetWords;
  if (ceiling === undefined || !args.scenes.length) return null;

  const stale = args.scenes.filter(({ prompts }) => {
    if (prompts.imagePromptCeiling !== undefined && prompts.imagePromptCeiling <= ceiling) return false;
    return [prompts.startFramePrompt, prompts.endFramePrompt, prompts.endFrameEditPrompt]
      .some((text) => proseWords(text) > ceiling);
  });
  if (!stale.length) return null;

  const stamped = stale.find(({ prompts }) =>
    prompts.imagePromptFamily !== undefined || prompts.imagePromptCeiling !== undefined);
  return {
    staleScenes: stale.length,
    staleSceneIds: stale.map((scene) => scene.id),
    totalScenes: args.scenes.length,
    writtenFor: stale.map(({ prompts }) => prompts.imagePromptFamily).find(Boolean) ?? "unknown",
    certainty: stamped ? "stamped" : "inferred",
  };
}