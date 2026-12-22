import { afterEach, describe, expect, it, vi } from "vitest";
import { countWords } from "@/lib/agents/media-prompt-spec";
import { config } from "@/lib/config";
import { buildImageManifest } from "@/lib/services/wangp-service";
import { setWangpClient } from "@/lib/wangp/factory";
import {
  legendAllowed,
  legendStyleFor,
  legendSubject,
  referenceLegend,
  type LegendStyle,
} from "@/lib/wangp/reference-legend";
import { FixtureWangpClient, type FixtureModelType } from "@/tests/fixtures/wangp-image-models";
import type { WangpModelSchema } from "@/lib/schemas/wangp";

/**
 * SPEC-015 L1: a render-time legend naming each reference picture's role, in
 * the rendering model's own convention, behind IMAGE_REFERENCE_LEGEND (off).
 */

const maya = { name: "Maya" } as const;

describe("the reference legend", () => {
  it.each<[LegendStyle, string]>([
    ["qwen21", "<image1> is the scene to edit. <image2> is a photograph of Maya."],
    ["h3_image", "<Picture 1> is the scene to edit. <Picture 2> is a photograph of Maya."],
    ["flux3", "The first image is the scene to edit. The second image is a photograph of Maya."],
    ["plain", "Image 1 is the scene to edit. Image 2 is a photograph of Maya."],
  ])("names a frame and one photo in the %s style", (style, legend) => {
    expect(referenceLegend(style, { sceneFrame: true, photos: 1, subject: maya })).toBe(legend);
  });

  it.each<[LegendStyle, string]>([
    ["qwen21", "<image2> and <image3> are photographs"],
    ["h3_image", "<Picture 2> and <Picture 3> are photographs"],
    ["flux3", "The second and third images are photographs"],
    ["plain", "Images 2 and 3 are photographs"],
  ])("groups several photos of one person in the %s style", (style, opening) => {
    expect(referenceLegend(style, { sceneFrame: true, photos: 2, subject: maya })).toMatch(new RegExp(
      ` ${opening.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} of Maya from different angles; use them together for Maya's identity\\.$`,
    ));
  });

  it("numbers from 1 when there is no scene frame, and lists three photos", () => {
    expect(referenceLegend("qwen21", { sceneFrame: false, photos: 3, subject: maya })).toBe(
      "<image1>, <image2> and <image3> are photographs of Maya from different angles; use them together for Maya's identity.",
    );
    expect(referenceLegend("flux3", { sceneFrame: false, photos: 2, subject: maya }))
      .toMatch(/^The first and second images are photographs of Maya/);
  });

  it("says nothing about a single picture, or for a model without a style", () => {
    expect(referenceLegend("qwen21", { sceneFrame: true, photos: 0, subject: maya })).toBe("");
    expect(referenceLegend("qwen21", { sceneFrame: false, photos: 1, subject: maya })).toBe("");
    expect(referenceLegend(undefined, { sceneFrame: true, photos: 1, subject: maya })).toBe("");
  });

  it("never names someone the prompt does not", () => {
    expect(legendSubject("Maya", "Edit the supplied reference frame: maya turns.")).toEqual(maya);
    expect(legendSubject("Tracey", "Edit the supplied reference frame: Maya turns.")).toBe("unnamed");
    // A whole word only, as photographedSubject reads it.
    expect(legendSubject("Maya", "A Mayan temple.")).toBe("unnamed");
    expect(legendSubject(undefined, "Maya turns.")).toBe("unknown");
    expect(referenceLegend("plain", { sceneFrame: true, photos: 2, subject: "unnamed" })).toBe(
      "Image 1 is the scene to edit. Images 2 and 3 are photographs of the person the prompt names first " +
        "from different angles; use them together for that person's identity.",
    );
    // Not known to be one person: no claim that the photos agree.
    expect(referenceLegend("plain", { sceneFrame: true, photos: 2, subject: "unknown" }))
      .toBe("Image 1 is the scene to edit. Images 2 and 3 are character reference photographs.");
  });

  it("maps image prompt families to the styles WanGP documents", () => {
    expect(legendStyleFor("qwen21")).toBe("qwen21");
    expect(legendStyleFor("h3_image")).toBe("h3_image");
    expect(legendStyleFor("flux3")).toBe("flux3");
    expect(legendStyleFor("krea")).toBe("plain");
    expect(legendStyleFor("flux")).toBe("plain");
    for (const family of ["qwen", "fibo", "z_image", "ideogram", "hidream", "unknown"] as const) {
      expect(legendStyleFor(family)).toBeUndefined();
    }
    expect(legendAllowed("flux3", [])).toBe(true);
    expect(legendAllowed("flux3", ["qwen21", "h3_image"])).toBe(false);
  });
});

describe("the reference legend at render", () => {
  const flags = { ...config.flags };
  const media = { ...config.media };
  afterEach(() => {
    Object.assign(config.flags, flags);
    Object.assign(config.media, media);
    setWangpClient(undefined);
    vi.restoreAllMocks();
  });

  const legendOn = (styles: string[] = []) => {
    Object.assign(config.flags, { imageReferenceLegend: true });
    Object.assign(config.media, { imageReferenceLegendStyles: styles });
  };
  /** The reference fields a live image schema declares, which the fixtures leave out. */
  const withReferences = (schema: WangpModelSchema): WangpModelSchema => ({
    ...schema,
    fields: [...schema.fields, { name: "image_refs", type: "array" }, { name: "video_prompt_type", type: "string" }],
  });
  /** Qwen 2.1 and FLUX.2 Klein also declare a Control Image on the live server (report §10 row 21). */
  const withControlImage = (schema: WangpModelSchema): WangpModelSchema => {
    const declared = withReferences(schema);
    return { ...declared, fields: [...declared.fields, { name: "image_guide", type: "string" }] };
  };
  const EDIT = "Edit the supplied reference frame: Maya turns from the shelf toward the window.";
  const render = async (
    model: FixtureModelType,
    extra: Partial<Parameters<typeof buildImageManifest>[0]> = {},
    adjust: (schema: WangpModelSchema) => WangpModelSchema = withReferences,
  ) => {
    setWangpClient(new FixtureWangpClient([model], undefined, adjust));
    return buildImageManifest({
      sceneId: "s1", purpose: "end_frame", modelStrategy: "auto", modelType: model, prompt: EDIT,
      sourceImage: "C:/frames/carried.png", imageRefs: ["C:/library/maya-1.png"], referenceSubject: "Maya",
      ...extra,
    });
  };

  it("is off by default, leaving the several-photos directive as before", async () => {
    expect(config.flags.imageReferenceLegend).toBe(false);
    const manifest = await render("qwen_image_21_7B", { imageRefs: ["C:/library/maya-1.png", "C:/library/maya-2.png"] });
    expect(manifest.settings.prompt).toBe(
      `${EDIT} The 2 character reference photographs show the same person, Maya, from different angles.` +
        " Use them together for Maya's identity, not as separate people.",
    );
  });

  /** The photos' library name was written even into a prompt that calls her something else. */
  it("leaves a name the prompt does not use out of the several-photos directive", async () => {
    const manifest = await render("qwen_image_21_7B", {
      imageRefs: ["C:/library/tracey-1.png", "C:/library/tracey-2.png"], referenceSubject: "Tracey",
    });
    expect(manifest.settings.prompt).toBe(
      `${EDIT} The 2 character reference photographs show the same person from different angles.` +
        " Use them together for that person's identity, not as separate people.",
    );
  });

  it("changes nothing but the prompt", async () => {
    const off = await render("minimax_h3_image");
    legendOn();
    const on = await render("minimax_h3_image");
    expect(on.settings.prompt).toBe(`${EDIT} <Picture 1> is the scene to edit. <Picture 2> is a photograph of Maya.`);
    expect({ ...on.settings, prompt: off.settings.prompt }).toEqual(off.settings);
  });

  it("numbers a Control Image (IV) as a first reference (KI) is numbered", async () => {
    legendOn();
    const iv = await render("qwen_image_21_7B", {}, withControlImage);
    const ki = await render("qwen_image_21_7B");
    expect(iv.settings).toMatchObject({
      video_prompt_type: "IV", image_guide: "C:/frames/carried.png", image_refs: ["C:/library/maya-1.png"],
    });
    expect(ki.settings).toMatchObject({
      video_prompt_type: "KI", image_refs: ["C:/frames/carried.png", "C:/library/maya-1.png"],
    });
    const legend = " <image1> is the scene to edit. <image2> is a photograph of Maya.";
    expect(iv.settings.prompt).toBe(`${EDIT}${legend}`);
    expect(ki.settings.prompt).toBe(`${EDIT}${legend}`);
  });

  it("replaces the several-photos directive rather than adding to it", async () => {
    legendOn();
    const manifest = await render("qwen_image_21_7B", { imageRefs: ["C:/library/maya-1.png", "C:/library/maya-2.png"] });
    expect(manifest.settings.prompt).toBe(
      `${EDIT} <image1> is the scene to edit. <image2> and <image3> are photographs of Maya from different angles;` +
        " use them together for Maya's identity.",
    );
  });

  it("names only what is sent after capacity trimming", async () => {
    legendOn();
    // Krea 2 takes two images: the frame and the first photo.
    const manifest = await render("krea2_turbo_edit", { imageRefs: ["C:/library/maya-1.png", "C:/library/maya-2.png"] });
    expect(manifest.settings.image_refs).toEqual(["C:/frames/carried.png", "C:/library/maya-1.png"]);
    expect(manifest.settings.prompt).toBe(`${EDIT} Image 1 is the scene to edit. Image 2 is a photograph of Maya.`);
  });

  it("falls back to the person the prompt names first when it uses another name", async () => {
    legendOn();
    const manifest = await render("flux3_klein_nvfp4", { referenceSubject: "Tracey" });
    expect(manifest.settings.prompt).toBe(
      `${EDIT} The first image is the scene to edit. The second image is a photograph of the person the prompt names first.`,
    );
  });

  it("keeps the legend whole through FLUX 3's # guard", async () => {
    legendOn();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const manifest = await render("flux3_klein_nvfp4", { prompt: `# Bookshop\n${EDIT}` });
    expect(manifest.settings.prompt).toBe(
      `Bookshop\n${EDIT} The first image is the scene to edit. The second image is a photograph of Maya.`,
    );
  });

  it("honours the style allow-list, and leaves models without a style alone", async () => {
    legendOn(["h3_image"]);
    const twoPhotos = { imageRefs: ["C:/library/maya-1.png", "C:/library/maya-2.png"] };
    expect((await render("qwen_image_21_7B", twoPhotos)).settings.prompt).toMatch(/show the same person, Maya/);
    expect((await render("minimax_h3_image")).settings.prompt).toMatch(/<Picture 2> is a photograph of Maya\.$/);
    legendOn();
    expect((await render("z_image", twoPhotos)).settings.prompt).toMatch(/show the same person, Maya/);
  });

  it("keeps an edit an edit, and counts the legend toward the length check", async () => {
    const validation = { frame: "end" as const, context: { scene: {} as never, participants: [], explicit: false } };
    // 365 words fit Krea 2's 370; the legend's 14 more do not.
    const long = `${EDIT} ${Array.from({ length: 365 - countWords(EDIT) }, (_, index) => `shelf${index}`).join(" ")}.`;
    expect(countWords(long)).toBe(365);
    const off = await render("krea2_turbo_edit", { prompt: long, validation });
    expect(off.promptWarnings ?? []).not.toContain("end: prompt_long_with_references");
    legendOn();
    const on = await render("krea2_turbo_edit", { prompt: long, validation });
    expect(String(on.settings.prompt)).toMatch(/^Edit the supplied reference frame\b/);
    expect(on.promptWarnings).toContain("end: prompt_long_with_references");
    const flux2 = await render("flux2_klein_9b", { prompt: long, validation });
    expect(flux2.promptWarnings).toContain("end: prompt_too_long");
  });

  it("logs the style and its length, never the text", async () => {
    legendOn();
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await render("minimax_h3_image");
    await render("z_image");
    const resolved = log.mock.calls.map(([entry]) => String(entry))
      .filter((entry) => entry.includes("wangp.image_settings.resolved"))
      .map((entry) => JSON.parse(entry) as Record<string, unknown>);
    expect(resolved.map(({ modelType, legend, legendWords }) => ({ modelType, legend, legendWords }))).toEqual([
      { modelType: "minimax_h3_image", legend: "h3_image", legendWords: 14 },
      { modelType: "z_image", legend: "none", legendWords: 0 },
    ]);
  });
});
