import type { ImagePromptFamily } from "@/lib/wangp/image-capabilities";

/**
 * A render-time legend naming each reference picture's role (SPEC-015).
 *
 * A keyframe edit sends the carried frame first, then photographs of one
 * character, and nothing in the prompt says which is which. Each model that
 * reads several images has its own way of naming them, from WanGP's prompt
 * guidance:
 *
 * - Qwen Image 2.1: `<image1>`, `<image2>`, 1-based, in input order, and only
 *   from two images up (`models/qwen21/enhancer.py:18`).
 * - MiniMax H3 Image: `<Picture 1>`, `<Picture 2>` (`h3_image.py:101`).
 * - FLUX 3 Klein: ordinal prose, "the first image"; its `<ref_image_0>` tags
 *   belong to a structured JSON format StoryForge does not use
 *   (`models/flux3/prompts.py:25`).
 * - Krea 2 and FLUX.2 Klein: plain "image 1", "image 2"
 *   (`krea2_handler.py:91`, `flux_handler.py:166`).
 *
 * A Control Image is image 1 on every model that takes one, so a frame sent as
 * `image_guide` and one sent as the first `KI` reference number alike.
 *
 * Built at render from the order actually sent, after capacity trimming and
 * model substitution, and never stored: the prompt agents never write these
 * tokens. Pure.
 */

export type LegendStyle = "qwen21" | "h3_image" | "flux3" | "plain";

export const LEGEND_STYLES: readonly LegendStyle[] = ["qwen21", "h3_image", "flux3", "plain"];

const STYLE_BY_FAMILY: Partial<Record<ImagePromptFamily, LegendStyle>> = {
  qwen21: "qwen21",
  h3_image: "h3_image",
  flux3: "flux3",
  krea: "plain",
  flux: "plain",
};

/** The legend style for an image prompt family; undefined where none is verified. */
export function legendStyleFor(family: ImagePromptFamily): LegendStyle | undefined {
  return STYLE_BY_FAMILY[family];
}

/** Whether a style may be used, given `IMAGE_REFERENCE_LEGEND_STYLES` (empty allows all). */
export function legendAllowed(style: LegendStyle, allowed: readonly string[]): boolean {
  return allowed.length === 0 || allowed.includes(style);
}

/**
 * Who the photographs show:
 * - `{ name }`: one person, by the name the prompt uses;
 * - `"unnamed"`: one person whose name the prompt does not use (a library
 *   character cast under a story name);
 * - `"unknown"`: not known to be one person.
 */
export type LegendSubject = { name: string } | "unnamed" | "unknown";

export type LegendRoles = {
  /** A scene frame is sent first, as the Control Image or the first reference. */
  sceneFrame: boolean;
  /** Character photographs sent after it. */
  photos: number;
  subject: LegendSubject;
};

/**
 * The legend's subject for a keyframe: the reference subject's name only when
 * the prompt uses it as a whole word (`photographedSubject`'s test), so the
 * legend never names someone the prompt does not.
 */
export function legendSubject(referenceSubject: string | undefined, prompt: string): LegendSubject {
  const name = referenceSubject?.trim();
  if (!name) return "unknown";
  const pattern = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
  return pattern.test(prompt) ? { name } : "unnamed";
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];

const ordinal = (n: number) => ORDINALS[n - 1] ?? `${n}th`;

const joinList = (items: readonly string[]) =>
  items.length < 2 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** How the style names one picture, or several, at 1-based positions. */
function pictures(style: LegendStyle, positions: readonly number[]): string {
  switch (style) {
    case "qwen21":
      return joinList(positions.map((n) => `<image${n}>`));
    case "h3_image":
      return joinList(positions.map((n) => `<Picture ${n}>`));
    case "flux3":
      return positions.length === 1
        ? `the ${ordinal(positions[0]!)} image`
        : `the ${joinList(positions.map(ordinal))} images`;
    case "plain":
      return positions.length === 1 ? `image ${positions[0]}` : `images ${joinList(positions.map(String))}`;
  }
}

function photoSentence(subject: LegendSubject, named: string, several: boolean): string {
  if (subject === "unknown") {
    return several ? `${named} are character reference photographs.` : `${named} is a character reference photograph.`;
  }
  const who = subject === "unnamed" ? "the person the prompt names first" : subject.name;
  const whose = subject === "unnamed" ? "that person's" : `${subject.name}'s`;
  return several
    ? `${named} are photographs of ${who} from different angles; use them together for ${whose} identity.`
    : `${named} is a photograph of ${who}.`;
}

/**
 * The legend for the pictures sent, in the style's own convention, or "" when
 * there is no style or fewer than two images (one picture needs no name).
 */
export function referenceLegend(style: LegendStyle | undefined, roles: LegendRoles): string {
  const photos = Math.max(0, Math.floor(roles.photos));
  const first = roles.sceneFrame ? 2 : 1;
  if (!style || (roles.sceneFrame ? 1 : 0) + photos < 2) return "";
  const sentences: string[] = [];
  if (roles.sceneFrame) sentences.push(`${capitalised(pictures(style, [1]))} is the scene to edit.`);
  if (photos > 0) {
    const positions = Array.from({ length: photos }, (_, index) => first + index);
    sentences.push(photoSentence(roles.subject, capitalised(pictures(style, positions)), photos > 1));
  }
  return sentences.join(" ");
}

/** The prompt with the legend after it, as the render sends it. */
export function withReferenceLegend(prompt: string, legend: string): string {
  return legend ? `${prompt.trimEnd()} ${legend}` : prompt;
}
