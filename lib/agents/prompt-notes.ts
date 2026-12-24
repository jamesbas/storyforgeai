import { latestExecution, type ArtifactExecution } from "@/lib/schemas/provenance";
import { textKey } from "@/lib/media/frame-staleness";
import type { Scene } from "@/lib/schemas/storyboard";

/** What each prompt rule means, for a person to read. */
export const RULE_EXPLANATION: Record<string, string> = {
  identity_missing:
    "This frame names someone whose description states a skin tone or ethnicity, and the prompt does not say it. An image model fills an unstated skin tone with its own default.",
  action_dropped: "The card's physical action is not described in this prompt.",
  participant_missing: "Someone the card puts in this frame is not named in the prompt.",
  person_undescribed:
    "Someone this frame shows is named or counted, but nothing in the prompt says who they are, where they stand or what they are doing. The image model invents them, so a pose or a restraint the card gives them can disappear. Add a sentence about them.",
  participant_unexpected: "The prompt puts someone in this frame whom the card leaves out of it.",
  wardrobe_state_conflict: "The prompt's clothing contradicts this frame's wardrobe.",
  pose_conflict: "The prompt gives one person two incompatible body positions in the same instant.",
  limb_conflict: "The prompt gives one limb two incompatible states in the same instant.",
  headcount_mismatch: "The number of people stated does not match the people the card puts in this frame.",
  motion_in_still: "A still-frame prompt describes movement over time, which a single image cannot show.",
  framing_too_tight: "The shot size is too tight to hold everyone the prompt puts in it.",
  requirement_dropped:
    "This frame leaves out or contradicts an approved requirement it shows: the vehicle by its make or model, the place, or who sits where.",
  prompt_too_long:
    "This prompt is longer than the image model reads. Krea 2, FLUX.2, FLUX.1, Z-Image and Ming read about 370 words, Qwen-Image about 740, and drop the rest without a warning, and the end is where the headcount and the appended cast and wardrobe lines sit. Shorten the written part.",
  prompt_long_with_references:
    "This prompt is longer than Krea 2 reads on its own, about 370 words. With reference photographs attached Krea reads past that point, but follows the extra text only weakly, and the end is where the headcount and the appended cast and wardrobe lines sit. Shorten the written part to have all of it followed.",
  state_missing_in_prompt:
    "The cards hold someone in place, or give them an object, at this moment, and the prompt does not say so, so the image model decides for itself. If the cards were read wrongly, correct the scene's Physical state.",
  seat_named_by_side:
    "A seat is named by its side, such as 'the right-hand seat'. An image model reads that as the side of the picture, which turns with the camera; name it by role.",
  prompt_blank: "The prompt came back empty, or too short to draw from.",
  focal_point_hidden: "The camera is on the wrong side to see what this frame is about.",
  euphemism: "The prompt puts the action in vague words that an image model cannot draw.",
  anatomy_unnamed: "The prompt leaves out a body part the action depends on.",
  contact_unstated: "The prompt does not say what is touching what.",
  position_unstated: "The prompt does not say how the bodies are placed.",
  wardrobe_contradicts_act: "The prompt gives someone clothing that the scene card or its action leaves off.",
};

const WRITTEN = { image: "image_prompt", video: "video_prompt" } as const;
type Pass = keyof typeof WRITTEN;

/** Stands for the prompts one pass writes, to tell whether they are still the ones it wrote. */
export const promptsKey = (pass: Pass, prompts: Pick<Scene["prompts"], "startFramePrompt" | "endFramePrompt" | "videoPromptSegment">): string =>
  textKey(pass === "image" ? `${prompts.startFramePrompt}\n${prompts.endFramePrompt}` : prompts.videoPromptSegment);

/** Whether the prompts are still the ones this was said of. One from before that was recorded is taken at its word. */
export const stillWritten = (execution: ArtifactExecution, pass: Pass, prompts: Scene["prompts"]): boolean =>
  !execution.written || execution.written === promptsKey(pass, prompts);

export type PromptNote = { code: string; text: string };

/**
 * What was found while a scene's prompts were written and could not be put right.
 *
 * It was recorded as codes on the execution and shown as "Hybrid", which told
 * nobody what was wrong or on which scene. It is said only while the prompts are
 * the ones it was found in, and leaves out what the prompt warnings already say.
 */
export function promptNotes(executions: ArtifactExecution[] | undefined, scene: Pick<Scene, "id" | "prompts">): PromptNote[] {
  const codes = (["image", "video"] as const).flatMap((pass) => {
    const execution = latestExecution(executions, `${scene.id}.${WRITTEN[pass]}`);
    if (execution?.source !== "hybrid" || !stillWritten(execution, pass, scene.prompts)) return [];
    return /\bunresolved=([\w,]+)/.exec(execution.detail ?? "")?.[1]?.split(",") ?? [];
  });
  const warned = scene.prompts.promptWarnings ?? [];
  return [...new Set(codes)].flatMap((code) => {
    const text = RULE_EXPLANATION[code];
    return text && !warned.some((warning) => warning.includes(code)) ? [{ code, text }] : [];
  });
}

/** "End frame: the card's physical action is not described in this prompt." for a stored warning, where its rule is known. */
export function promptWarningText(warning: string): string {
  const [, edit, frame, code, about] = /^(edit: )?(start|end): (\w+)( \(.*\))?$/.exec(warning) ?? [];
  const text = code && RULE_EXPLANATION[code];
  return text ? `${edit ? "End frame edit" : frame === "start" ? "Start frame" : "End frame"}: ${text}${about ?? ""}` : warning;
}
