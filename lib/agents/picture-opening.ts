import type { Project } from "@/lib/schemas/project";
import type { ImagePromptFamily } from "@/lib/wangp/image-capabilities";
import { opensWithFraming } from "@/lib/agents/media-prompt-normalise";
import { isRealisticStyle } from "@/lib/agents/physical-wording";
import { shotSizeOf } from "@/lib/media/seam";

/**
 * How three image models are written to by their makers, applied as the job is
 * built rather than when the prompt is written.
 *
 * Qwen Image 2.1, MiniMax H3 Image and FLUX 3 each say to name what kind of
 * picture it is before anything else. StoryForge's prompts open on the shot
 * size, and asking the prompt agent for more was not enough: of 36 saved
 * prompts written for Qwen 2.1, six named the kind of picture in their first
 * sentence. Doing it here also covers a prompt written for another model, one
 * typed by hand, and one from the template. It is never stored, so a scene that
 * takes over the previous closing prompt still matches it exactly.
 */

export type PictureLook = Pick<Project, "style" | "aspectRatio">;

/** The kind of picture each preset style makes. */
const KIND_BY_STYLE: Record<string, string> = {
  "photorealistic": "photograph",
  "animated 3d": "3D animated still",
  "2d animation": "2D animated still",
  "anime": "anime illustration",
  "hyperreal commercial": "commercial photograph",
  "graphic novel": "graphic novel illustration",
  "retro vhs": "retro VHS video still",
};

/** The same for a style someone typed, most specific first. */
const KIND_BY_WORD: readonly (readonly [RegExp, string])[] = [
  [/\banime\b|\bmanga\b|ghibli/i, "anime illustration"],
  [/clay|stop[- ]motion|puppet/i, "stop-motion still"],
  [/pixar|\b3d\b/i, "3D animated still"],
  [/animat|cartoon|disney|cel[- ]shad/i, "animated still"],
  [/comic|graphic novel/i, "comic-book illustration"],
  [/watercolou?r/i, "watercolor illustration"],
  [/paint(?:ed|ing)/i, "painting"],
  [/illustrat|storybook/i, "illustration"],
];

/** A style short enough to sit in front of "photograph" and still read as English. */
const PHOTO_STYLES = /^(?:cinematic|documentary|film noir|vintage film|minimalist)$/i;

/**
 * "horizontal", not "wide": in a sentence that also states the shot size, a
 * wide picture and a wide shot are easily taken for each other.
 */
const SHAPE: Partial<Record<Project["aspectRatio"], string>> = {
  "16:9": "horizontal", "9:16": "vertical", "1:1": "square",
};

/** What the finished picture is, or undefined for a look that could be any medium. */
export function pictureKind(look: PictureLook, prompt = ""): string | undefined {
  const style = look.style.trim().toLowerCase();
  let kind = KIND_BY_STYLE[style] ?? KIND_BY_WORD.find(([pattern]) => pattern.test(style))?.[1];
  if (!kind && isRealisticStyle(style)) {
    // Said once: the look usually trails the prompt already.
    kind = PHOTO_STYLES.test(style) && !prompt.toLowerCase().includes(style) ? `${style} photograph` : "photograph";
  }
  if (!kind) return undefined;
  return [SHAPE[look.aspectRatio], kind].filter(Boolean).join(" ");
}

const MEDIUM =
  "photo(?:graph)?|photography|portrait|illustration|painting|drawing|sketch|render(?:ing)?|artwork|" +
  "watercolou?r|(?:film|movie|cinematic|animated|animation|video|production|stop-motion|motion-picture)\\s+(?:still|frame)";

/**
 * Whether the opening already says what kind of picture this is. The word has
 * to come before the first "of": a close-up of a framed photograph is not
 * itself called one.
 */
const NAMES_MEDIUM = new RegExp(
  `^(?:(?:the|this) (?:image|picture) (?:is|shows)\\s+)?an?\\s(?:(?!\\bof\\b)[^.;:]){0,110}?\\b(?:${MEDIUM})\\b`, "i",
);

/** "Medium shot, eye level, a cinematic photograph of …": named, but not first. */
const NAMES_MEDIUM_LATER = new RegExp(`^[^.;:]{0,120}?,\\s+an?\\s(?:(?!\\bof\\b)[^.;:,]){0,60}?\\b(?:${MEDIUM})\\s+of\\b`, "i");

const IMAGE_IS = /^((?:the|this) (?:image|picture) (?:is|shows)\s+)(?=an?\s)/i;

/** An edit describes a change to a picture it is given, and opens on the edit. */
const EDITS = /^\s*(?:\{|edit the supplied\b)/i;

const article = (phrase: string) => `${/^[aeiou]/i.test(phrase) ? "an" : "a"} ${phrase}`;

const OPENERS: Partial<Record<ImagePromptFamily, (kind: string) => string>> = {
  qwen21: (kind) => `The image is ${article(kind)}`,
  h3_image: (kind) => `The image is ${article(kind)}`,
  flux3: (kind) => `A${article(kind).slice(1)}`,
};

/** The prompt opened by naming the kind of picture, where the model asks for that. */
export function withPictureOpening(prompt: string, family: ImagePromptFamily, look: PictureLook): string {
  const opener = OPENERS[family];
  const text = prompt.trimStart();
  if (!opener || !text || EDITS.test(text) || NAMES_MEDIUM.test(text)) return prompt;
  const kind = pictureKind(look, text);
  if (!kind) return prompt;
  const stated = IMAGE_IS.exec(text);
  const framed = Boolean(shotSizeOf(text.slice(0, 40)));
  // The framing was put in front of an opening that already names it.
  if (framed && !stated && IMAGE_IS.test(text.replace(/^[^.]*\.\s+/, ""))) return prompt;
  const joined = framed && !stated && /^[A-Z][a-z]/.test(text) && NAMES_MEDIUM_LATER.test(text);
  const opened = joined
    ? opener(`${text[0]!.toLowerCase()}${text.slice(1)}`)
    : stated
    ? `${stated[1]}${article(kind)}, ${text.slice(stated[0].length)}`
    // Only a framing phrase carries on the sentence; anything else starts its own.
    : framed && /^[A-Z][a-z]/.test(text)
      ? `${opener(kind)}: ${text[0]!.toLowerCase()}${text.slice(1)}`
      : `${opener(kind)}${framed ? ": " : ". "}${text}`;
  // The shot size and height are read from the opening, by the checks and the model alike.
  return opensWithFraming(text) && !opensWithFraming(opened) ? prompt : opened;
}

/**
 * A sentence with the kind of picture and its framing taken off the front:
 * "The image is a horizontal photograph, a medium shot at eye level, of Mara at
 * a window." leaves "Mara at a window.", and one that names nothing else leaves
 * nothing. Undefined when the sentence does not open that way.
 */
export function withoutPictureOpening(sentence: string): string | undefined {
  const text = sentence.trim();
  if (!IMAGE_IS.test(text) && !NAMES_MEDIUM.test(text)) return undefined;
  const contents = /,\s+of\s+(.+)$/i.exec(text) ?? /\s(?:of|showing)\s+(.+)$/i.exec(text.split(":")[0]!) ??
    /:\s+(.+)$/.exec(text);
  return contents ? contents[1]! : "";
}

/**
 * Words that put readable marks in a picture, or say there are none. Matching
 * too much only leaves the sentence off; matching too little would tell the
 * model to blank a sign the scene is about.
 */
const LETTERING =
  /["“”]|\b(?:signs?|signage|signpost\w*|signboards?|labels?|labell?ed|letter(?:s|ed|ing)?|texts?|words?|captions?|titles?|logos?|brand(?:s|ed|ing)?|posters?|banners?|placards?|billboards?|screens?|monitors?|displays?|tattoo\w*|newspapers?|magazines?|books?|menus?|maps?|calendars?|numbers?|numbered|numerals?|digits?|clocks?|wristwatch\w*|dials?|gauges?|engrav\w*|inscri\w*|graffiti|handwrit\w*|writing|written|notes?|notebooks?|documents?|certificates?|receipts?|tickets?|envelopes?|jerseys?|plaques?|headstones?|gravestones?|chalkboards?|blackboards?|whiteboards?|keyboards?|scoreboards?|(?:number|licen[cs]e)[- ]plates?|packag\w*)\b/i;

export const mentionsLettering = (prompt: string): boolean => LETTERING.test(prompt);

/** The template's own sentence. Qwen 2.1's guide says not to mention that text is absent. */
const NO_LETTERING_SENTENCE = /\s*\bNo lettering or signage in frame\./g;

/**
 * What the model's guide says about lettering when the scene has none.
 *
 * MiniMax asks for it to be said outright on H3 Image; Qwen asks for it to be
 * left unsaid on 2.1. `scene` is the prompt as the scene states it, before
 * trigger words or folded exclusions, which mention text of their own accord.
 */
export function withLetteringRule(
  prompt: string,
  family: ImagePromptFamily,
  scene: string,
  edits: boolean,
): string {
  if (family === "qwen21") return prompt.replace(NO_LETTERING_SENTENCE, "");
  if (family !== "h3_image" || !prompt.trim() || mentionsLettering(scene)) return prompt;
  const sentence = edits
    ? "No lettering is added to the image."
    : "The image contains no text, letters or numbers.";
  return `${prompt.trimEnd()} ${sentence}`;
}
