import { afterEach, describe, expect, it } from "vitest";
import { visibleFrameContent } from "@/lib/agents/h3-reference-prompt";
import { opensWithFraming } from "@/lib/agents/media-prompt-normalise";
import { mentionsLettering, pictureKind, withLetteringRule, withPictureOpening } from "@/lib/agents/picture-opening";
import { buildImageManifest } from "@/lib/services/wangp-service";
import { setWangpClient } from "@/lib/wangp/factory";
import { FixtureWangpClient, type FixtureModelType } from "@/tests/fixtures/wangp-image-models";

const FILM = { style: "cinematic", aspectRatio: "16:9" as const };
const MARA = "Medium shot, eye level, three-quarter view. Mara pots a seedling at the bench.";
const NO_TEXT = "The image contains no text, letters or numbers.";

describe("naming the kind of picture first", () => {
  it("carries the framing on after it, where the checks still read it", () => {
    const opened = withPictureOpening(MARA, "qwen21", FILM);
    expect(opened).toBe(
      "The image is a horizontal cinematic photograph: medium shot, eye level, three-quarter view. Mara pots a seedling at the bench.",
    );
    expect(opensWithFraming(opened)).toBe(true);
    expect(withPictureOpening(opened, "qwen21", FILM)).toBe(opened);
    expect(withPictureOpening(MARA, "flux3", FILM)).toMatch(/^A horizontal cinematic photograph: medium shot, eye level/);
  });

  it.each([
    ["The image is a medium shot at eye level of Mara at the bench.",
      "The image is a horizontal cinematic photograph, a medium shot at eye level of Mara at the bench."],
    ["Extreme close-up, eye level, a cinematic photograph of a hand on a latch.",
      "The image is an extreme close-up, eye level, a cinematic photograph of a hand on a latch."],
    ["Mara stands at the bench.", "The image is a horizontal cinematic photograph. Mara stands at the bench."],
    // A photograph in the scene is not the kind of picture it is.
    ["Close-up, eye level, of a framed photograph on a desk.",
      "The image is a horizontal cinematic photograph: close-up, eye level, of a framed photograph on a desk."],
  ])("reads %j", (written, opened) => {
    expect(withPictureOpening(written, "h3_image", FILM)).toBe(opened);
  });

  it("leaves edits, Fibo captions, other models and prompts that already say it alone", () => {
    const named = "The image is a horizontal cinematic photograph, a medium shot at eye level, of Mara.";
    for (const text of ["Edit the supplied reference frame: Mara turns.", '{"short_description":"Mara"}', named, ""]) {
      expect(withPictureOpening(text, "h3_image", FILM)).toBe(text);
    }
    for (const family of ["krea", "flux", "qwen", "fibo", "z_image", "unknown"] as const) {
      expect(withPictureOpening(MARA, family, FILM)).toBe(MARA);
    }
  });

  it("keeps the framing within reach when the opening would push it out", () => {
    const late = `Mara, in a long green raincoat with two deep pockets and a wide brown belt, medium shot, seen from the porch, eye level.`;
    expect(opensWithFraming(late)).toBe(true);
    expect(withPictureOpening(late, "h3_image", FILM)).toBe(late);
  });

  it.each([
    ["cinematic", "16:9", "horizontal cinematic photograph"],
    ["photorealistic", "9:16", "vertical photograph"],
    ["2d animation", "1:1", "square 2D animated still"],
    ["watercolor illustration", "16:9", "horizontal watercolor illustration"],
    ["a claymation look", "custom", "stop-motion still"],
    ["gritty street realism", "16:9", "horizontal photograph"],
    // It could be a photograph or a painting, so it is not guessed.
    ["surreal dreamlike", "16:9", undefined],
  ] as const)("calls %s at %s a %s", (style, aspectRatio, kind) => {
    expect(pictureKind({ style, aspectRatio })).toBe(kind);
  });

  it("does not repeat a style the prompt already states", () => {
    expect(withPictureOpening(`${MARA} cinematic style, warm mood.`, "h3_image", FILM)).toMatch(/^The image is a horizontal photograph: medium/);
  });
});

describe("saying a picture has no text", () => {
  it("says it on H3 Image only when nothing in the scene could carry any", () => {
    expect(withLetteringRule(MARA, "h3_image", MARA, false)).toBe(`${MARA} ${NO_TEXT}`);
    expect(withLetteringRule(MARA, "h3_image", MARA, true)).toBe(`${MARA} No lettering is added to the image.`);
    for (const scene of ['A shop front reads "OPEN".', "A street sign leans over the road.", "He has a tattoo.", "No lettering appears in frame."]) {
      expect(mentionsLettering(scene)).toBe(true);
      expect(withLetteringRule(scene, "h3_image", scene, false)).toBe(scene);
    }
  });

  it("leaves it unsaid on Qwen 2.1, whose guide asks for that", () => {
    const template = "Medium shot, eye level. Mara pots a seedling. No lettering or signage in frame. Warm light.";
    expect(withLetteringRule(template, "qwen21", template, false)).toBe("Medium shot, eye level. Mara pots a seedling. Warm light.");
  });
});

describe("the opening in a keyframe job", () => {
  afterEach(() => setWangpClient(undefined));

  const render = async (model: FixtureModelType, extra: Partial<Parameters<typeof buildImageManifest>[0]> = {}) => {
    setWangpClient(new FixtureWangpClient([model], undefined, (schema) => ({
      ...schema, fields: [...schema.fields, { name: "image_refs", type: "array" }, { name: "video_prompt_type", type: "string" }],
    })));
    const manifest = await buildImageManifest({
      sceneId: "s1", purpose: "start_frame", modelStrategy: "auto", modelType: model, prompt: MARA, look: FILM, ...extra,
    });
    return String(manifest.settings.prompt);
  };

  /** An excluded "text" is folded in or cut from the wording, and must not take the sentence with it. */
  it("opens an H3 Image prompt and ends on the no-text sentence, whatever is excluded", async () => {
    const prompt = await render("minimax_h3_image", { negativePrompt: "text, watermark" });
    expect(prompt).toMatch(/^The image is a horizontal cinematic photograph: medium shot, eye level/);
    expect(prompt.endsWith(NO_TEXT)).toBe(true);
  });

  it("opens Qwen 2.1 and FLUX 3, and leaves Krea as it was", async () => {
    expect(await render("qwen_image_21_7B")).toMatch(/^The image is a horizontal cinematic photograph: medium shot/);
    expect(await render("flux3_klein_nvfp4")).toMatch(/^A horizontal cinematic photograph: medium shot/);
    expect(await render("krea2_turbo_edit")).toBe(MARA);
  });

  it("opens an edit of a supplied frame on the edit", async () => {
    const edit = "Edit the supplied reference frame: Mara turns toward the window.";
    expect(await render("minimax_h3_image", { prompt: edit, sourceImage: "C:/frames/a.png" })).toBe(`${edit} No lettering is added to the image.`);
  });
});

/** H3 video has read text about the picture aloud, so a clip is told only what the picture shows. */
describe("the opening in a clip's picture description", () => {
  it.each([
    ["The image is a horizontal cinematic photograph, a medium shot at eye level, front-on, of Mara at a window. The lighting is soft. The overall composition is balanced.",
      "Mara at a window. The lighting is soft."],
    ["A horizontal cinematic photograph, wide shot at eye level, of a small repair shop. Mara stands on the left.",
      "A small repair shop. Mara stands on the left."],
    ["The image is a horizontal photograph, a medium shot at eye level. Mara laughs.", "Mara laughs."],
  ])("keeps only the contents of %j", (prompt, contents) => {
    expect(visibleFrameContent(prompt)).toBe(contents);
  });
});
