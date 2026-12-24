import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { imagePromptDirective } from "@/lib/agents/model-directives";
import { lookPromptSuffix, placeLook } from "@/lib/agents/look";
import { positiveConstraintClause, unfoldableTerms, withNegatedTraits } from "@/lib/agents/negative-prompt";
import { KREA_ENCODER_WORDS, countWords } from "@/lib/agents/media-prompt-spec";
import { imagePromptWarnings, storedPromptWarnings, storedSceneImageContext } from "@/lib/agents/prompt-validation";
import { registerPromptTokenizer, resetPromptTokenizers } from "@/lib/wangp/prompt-tokens";
import { bmwProject, driftedScene } from "@/tests/fixtures/concept-drift-bmw";
import { SIMPLIFY_PROMPT_SYSTEM } from "@/lib/agents/prompt-simplifier";
import { PROMPT_VERSIONS } from "@/lib/agents/prompt-version";
import { STORYBOARD_SYSTEM, storyboardSystem } from "@/lib/agents/storyboard-agent";
import { isKreaGuided, negativePromptReaches } from "@/lib/wangp/family";
import { buildImageManifest, resolveImageRenderTarget, withoutHashLines } from "@/lib/services/wangp-service";
import { setWangpClient } from "@/lib/wangp/factory";
import { LiveWangpClient } from "@/lib/wangp/live-client";
import { WangpMcpTransport } from "@/lib/wangp/mcp/transport";
import { config } from "@/lib/config";
import type { Project } from "@/lib/schemas/project";
import { FixtureWangpClient, type FixtureModelType } from "@/tests/fixtures/wangp-image-models";

/**
 * Krea 2 prompts judged against Krea's published prompting guide and the
 * WanGP Krea 2 pipeline: a natural-language description of a visible result,
 * the medium early, no quality boilerplate, quoted lettering, and negatives
 * that reach RAW's guided sampler but not Turbo's distilled one.
 */

const project = (over: Partial<Project> = {}): Project =>
  ({
    id: "p1",
    title: "T",
    concept: "c",
    requestedDurationSeconds: 40,
    segmentSeconds: 20,
    segmentCount: 2,
    generatedDurationSeconds: 40,
    finalTrimSeconds: 0,
    aspectRatio: "16:9",
    resolutionPreset: "standard",
    style: "film noir",
    tone: "gritty",
    audience: "general audiences",
    creativeMode: "film_short",
    narrationRequired: false,
    dialogueRequired: false,
    musicRequired: false,
    sfxRequired: false,
    generationMode: "video_segments",
    modelStrategy: "auto",
    useCharacterLibrary: false,
    characterIds: [],
    status: "draft",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...over,
  }) as Project;

describe("what the image agent is told about Krea 2", () => {
  const directive = imagePromptDirective("krea");

  it("asks for a natural-language description of the visible result", () => {
    expect(directive).toMatch(/natural-language paragraph/i);
    expect(directive).toMatch(/visible result/i);
  });

  it("binds attributes to their subject and keeps essentials early", () => {
    expect(directive).toMatch(/bind every attribute/i);
    expect(directive).toMatch(/essential early/i);
  });

  it("asks for light by source, direction and visible effect, and concrete materials", () => {
    expect(directive).toMatch(/source, direction and visible effect/i);
    expect(directive).toMatch(/brushed steel/i);
  });

  it("quotes lettering on a named surface and forbids invented text", () => {
    expect(directive).toMatch(/double quotes/i);
    expect(directive).toMatch(/never invent visible text/i);
  });

  it("rules out syntax borrowed from other tools", () => {
    for (const term of ["masterpiece", "(subject:1.3)", "--ar", "<lora:"]) {
      expect(directive).toContain(term);
    }
  });

  it("asks for contradictions to be removed and a short task-specific negative", () => {
    expect(directive).toMatch(/remove contradictions/i);
    expect(directive).toMatch(/not a generic quality or anatomy list/i);
  });
});

describe("the look on a Krea prompt", () => {
  it("leaves a non-visual audience off Krea", () => {
    const suffix = lookPromptSuffix(project(), "A wide shot of a bar.", "krea");
    expect(suffix).toContain("film noir style");
    expect(suffix).not.toContain("Intended audience");
  });

  /** The explicit audience wording changes what is drawn, so it stays. */
  it("keeps an explicit-content audience on Krea", () => {
    const suffix = lookPromptSuffix(project({ audience: "Adults only (explicit)" }), "A bar.", "krea");
    expect(suffix).toContain("Intended audience: Adults only (explicit).");
  });

  it("leaves every other family as it was", () => {
    expect(lookPromptSuffix(project(), "A bar.", "qwen")).toContain("Intended audience: general audiences.");
    expect(lookPromptSuffix(project(), "A bar.")).toContain("Intended audience: general audiences.");
  });

  it("puts the look straight after the framing on Krea", () => {
    const prompt = "Medium shot, eye level, front. Mara sits at the bar. Exactly one woman is in frame.";
    expect(placeLook(prompt, " film noir style, gritty mood.", "krea")).toBe(
      "Medium shot, eye level, front. film noir style, gritty mood. Mara sits at the bar. Exactly one woman is in frame.",
    );
  });

  it("keeps the rest of the prompt verbatim, line breaks included", () => {
    const prompt = "Close-up, eye level. Mara smiles.\nTrigger text.";
    expect(placeLook(prompt, " noir style.", "krea")).toBe("Close-up, eye level. noir style. Mara smiles.\nTrigger text.");
  });

  it("appends where there is nothing after the framing, or on other families", () => {
    expect(placeLook("Wide shot of a bar.", " noir style.", "krea")).toBe("Wide shot of a bar. noir style.");
    expect(placeLook("Wide shot. A bar.", " noir style.", "flux")).toBe("Wide shot. A bar. noir style.");
    expect(placeLook("Wide shot. A bar.", "", "krea")).toBe("Wide shot. A bar.");
  });
});

describe("folding exclusions for Krea 2 Turbo", () => {
  const krea = { family: "krea" as const, prompt: "Medium shot, eye level. Mara sits at the bar." };

  it("drops quality boilerplate that constrains nothing visible", () => {
    const clause = positiveConstraintClause("blurry, low quality, distorted anatomy", null, krea);
    expect(clause).not.toContain("crisp subject detail");
    expect(clause).not.toContain("cleanly resolved detail");
    expect(clause).toContain("correct natural anatomy");
  });

  it("reports the dropped quality terms as lost", () => {
    expect(unfoldableTerms("blurry, low quality, distorted anatomy", krea)).toEqual(["blurry", "low quality"]);
  });

  it("never spells lettering out as an absence", () => {
    const clause = positiveConstraintClause("text artifacts, watermark", null, krea);
    expect(clause).not.toMatch(/lettering/);
    expect(clause.match(/clean unmarked surfaces/g)).toHaveLength(1);
  });

  it("does not contradict lettering the prompt quotes", () => {
    const signed = { family: "krea" as const, prompt: 'A shopfront whose ivory sign reads "OPEN DAILY".' };
    const clause = positiveConstraintClause("text artifacts, watermark, distorted anatomy", null, signed);
    expect(clause).not.toContain("unmarked");
    expect(clause).toContain("correct natural anatomy");
  });

  it("leaves FLUX's fold as it was", () => {
    const clause = positiveConstraintClause("blurry, text artifacts", null, { family: "flux", prompt: 'A sign reads "OPEN".' });
    expect(clause).toContain("crisp subject detail");
    expect(clause).toContain("no signs, labels or lettering anywhere");
  });
});

describe("whether a Krea negative reaches the render", () => {
  it("recognises the guided RAW checkpoints", () => {
    expect(isKreaGuided("krea2_raw")).toBe(true);
    expect(isKreaGuided("krea2_raw_edit")).toBe(true);
    expect(isKreaGuided("krea2_turbo_edit")).toBe(false);
    expect(isKreaGuided("krea2_turbo_general_edit_v2")).toBe(false);
    expect(isKreaGuided("flux_krea")).toBe(false);
  });

  it("passes it to RAW, folds it on Turbo", () => {
    expect(negativePromptReaches("krea", true, "krea2_raw_edit")).toBe(true);
    expect(negativePromptReaches("krea", undefined, "krea2_raw")).toBe(true);
    expect(negativePromptReaches("krea", true, "krea2_turbo_edit")).toBe(false);
    expect(negativePromptReaches("krea", true)).toBe(false);
  });

  it("still lets the schema withhold it", () => {
    expect(negativePromptReaches("krea", false, "krea2_raw_edit")).toBe(false);
  });

  it("does not let a model name grant one to another family", () => {
    expect(negativePromptReaches("flux", true, "flux_raw")).toBe(false);
  });
});

describe("Krea negatives in the final manifest", () => {
  afterEach(() => {
    setWangpClient(undefined);
    vi.restoreAllMocks();
  });

  function kreaClient(type: string) {
    const metadata = {
      model_type: type, name: type, main_output: "image", family: "krea2", base_model_type: type,
      media_inputs: { image: { reference: true, multiple_references: true } },
    };
    vi.spyOn(WangpMcpTransport.prototype, "findTool").mockResolvedValue("wangp_models");
    vi.spyOn(WangpMcpTransport.prototype, "getToolInputSchema").mockResolvedValue({
      properties: { settings: {}, wait: { type: "boolean" } },
    });
    vi.spyOn(WangpMcpTransport.prototype, "call").mockImplementation(async (name, args) => {
      if (name === "wangp_models") return { models: [metadata], has_more: false };
      if (name === "wangp_model") {
        if (args?.action === "capabilities") return { metadata };
        if (args?.action === "definition") return { definition: { image_outputs: true } };
        if (args?.action === "defaults") {
          return {
            defaults: {
              model_type: type, prompt: "", negative_prompt: "", resolution: "1024x1024",
              num_inference_steps: 8, video_prompt_type: "", image_prompt_type: "",
            },
          };
        }
      }
      throw new Error(`Unexpected tool ${name}`);
    });
    setWangpClient(new LiveWangpClient("http://127.0.0.1:1/mcp"));
  }

  const args = {
    sceneId: "s1", purpose: "start_frame" as const, modelStrategy: "auto" as const,
    prompt: "Medium shot, eye level. Mara sits at a bar.",
    negativePrompt: "blurry, distorted anatomy",
  };

  it("sends RAW its negative prompt untouched", async () => {
    kreaClient("krea2_raw_edit");
    const manifest = await buildImageManifest({ ...args, modelType: "krea2_raw_edit" });
    expect(manifest.settings.negative_prompt).toBe("blurry, distorted anatomy");
    expect(manifest.settings.prompt).toBe(args.prompt);
  });

  it("folds Turbo's into the prompt without quality boilerplate", async () => {
    kreaClient("krea2_turbo_edit");
    const manifest = await buildImageManifest({ ...args, modelType: "krea2_turbo_edit" });
    expect(manifest.settings.negative_prompt ?? "").toBe("");
    expect(manifest.settings.prompt).toBe(`${args.prompt} Render with correct natural anatomy.`);
  });

  /** Live: "with no eye holes" in the positive drew eye holes, whatever the negative said. */
  it("takes an absence out of a RAW keyframe's prompt once its negative carries it", async () => {
    kreaClient("krea2_raw");
    const prompt = "Medium shot, eye level. Coal wears a plain black leather mask cut smooth over the eyes " +
      "with no eye holes, no stitching and no ornament. No people are in frame behind him.";
    const negative = withNegatedTraits("blurry", prompt);
    const manifest = await buildImageManifest({ ...args, modelType: "krea2_raw", prompt, negativePrompt: negative });
    expect(manifest.settings.negative_prompt).toBe("blurry, eye holes, stitching, ornament");
    expect(manifest.settings.prompt).toBe(
      "Medium shot, eye level. Coal wears a plain black leather mask cut smooth over the eyes. " +
      "No people are in frame behind him.",
    );
  });

  it("warns when a keyframe is longer than Krea reads", () => {
    const context = { scene: {} as never, participants: [], explicit: false, encoderWords: KREA_ENCODER_WORDS };
    const long = `Medium shot. ${Array.from({ length: KREA_ENCODER_WORDS }, (_, i) => `word${i}`).join(" ")}.`;
    expect(imagePromptWarnings(long, "end", context)).toContain("end: prompt_too_long");
    expect(imagePromptWarnings("Medium shot. A short frame.", "end", context)).not.toContain("end: prompt_too_long");
  });
});

describe("the simplifier's view of Krea 2", () => {
  it("no longer claims Krea 2 has no negative prompt at all", () => {
    expect(SIMPLIFY_PROMPT_SYSTEM).not.toMatch(/which has no negative prompts/);
    expect(SIMPLIFY_PROMPT_SYSTEM).toMatch(/Turbo checkpoints ignore negative prompts/);
  });

  it("strips borrowed syntax but keeps trigger words and quoted lettering", () => {
    expect(SIMPLIFY_PROMPT_SYSTEM).toMatch(/keep plain trigger words/);
    expect(SIMPLIFY_PROMPT_SYSTEM).toMatch(/quoted lettering exactly/);
  });
});

/**
 * SPEC-014 M4 at render: a keyframe's length is checked against the model that
 * actually renders it, read from that model's text encoder (report §4.3).
 */
describe("keyframe length at render, against the model that renders it", () => {
  afterEach(() => {
    setWangpClient(undefined);
    vi.restoreAllMocks();
  });

  const words = (count: number) =>
    `Medium shot, eye level. A white duck ${Array.from({ length: count - 10 }, (_, i) => `ripple${i}`).join(" ")} on still water.`;
  const validation = { frame: "start" as const, context: { scene: {} as never, participants: [], explicit: false } };
  const render = (modelType: string, prompt: string, extra: Record<string, unknown> = {}) =>
    buildImageManifest({
      sceneId: "s1", purpose: "start_frame", modelStrategy: "auto", modelType, prompt, validation, ...extra,
    });
  const warnings = async (models: FixtureModelType[], modelType: string, prompt: string, extra = {}) => {
    setWangpClient(new FixtureWangpClient(models));
    return (await render(modelType, prompt, extra)).promptWarnings ?? [];
  };

  it("flags the 551-word duck prompt on Krea 2 text-only", async () => {
    const found = await warnings(["krea2_turbo_edit"], "krea2_turbo_edit", words(551));
    expect(found).toContain("start: prompt_too_long");
  });

  it("only advises on the same prompt with a reference, which Krea reads past", async () => {
    const found = await warnings(["krea2_turbo_edit"], "krea2_turbo_edit", words(551), {
      imageRefs: ["C:/refs/duck.png"],
    });
    expect(found).toContain("start: prompt_long_with_references");
    expect(found).not.toContain("start: prompt_too_long");
  });

  it.each(["z_image", "flux2_klein_9b"] as const)("flags it on %s, which cuts it", async (model) => {
    expect(await warnings([model], model, words(551))).toContain("start: prompt_too_long");
  });

  it.each(["minimax_h3_image", "flux3_klein_nvfp4"] as const)("says nothing on %s, which reads it all", async (model) => {
    const found = await warnings([model], model, words(551));
    expect(found.filter((warning) => /prompt_(too_long|long_with_references)/.test(warning))).toEqual([]);
  });

  it("draws the line at 370 words on a 512-token model", async () => {
    expect(await warnings(["flux2_klein_9b"], "flux2_klein_9b", words(371))).toContain("start: prompt_too_long");
    expect(await warnings(["flux2_klein_9b"], "flux2_klein_9b", words(369))).not.toContain("start: prompt_too_long");
  });

  it("catches a 750-word hand edit on the 1,024-token Qwen-Image", async () => {
    const found = await warnings(["qwen_image_edit_plus_20B"], "qwen_image_edit_plus_20B", words(750));
    expect(found).toContain("start: prompt_too_long");
  });

  /** The 22-of-34 case: written under a Qwen 2.1 pin, rendered on Krea. */
  it("follows the model that renders, not the pin", async () => {
    // The pin is not installed, so the router renders on Krea instead.
    const found = await warnings(["krea2_turbo_edit"], "qwen_image_21_7B", words(416));
    expect(found).toContain("start: prompt_too_long");
    // On the pin itself the same prompt is fine.
    expect(await warnings(["qwen_image_21_7B"], "qwen_image_21_7B", words(416))).not.toContain("start: prompt_too_long");
  });
});

/**
 * SPEC-017: with the server's tokenizer registered, a 512-token Qwen encoder's
 * window is checked in exact tokens; everything else still counts words.
 */
describe("keyframe length counted in tokens", () => {
  let tokensPerWord = 1;
  beforeEach(() => {
    registerPromptTokenizer("qwen", (text) => Math.round(countWords(text) * tokensPerWord));
  });
  afterEach(() => {
    resetPromptTokenizers();
    setWangpClient(undefined);
    vi.restoreAllMocks();
  });

  const words = (count: number) =>
    `Medium shot, eye level. A white duck ${Array.from({ length: count - 10 }, (_, i) => `ripple${i}`).join(" ")} on still water.`;
  const render = async (models: FixtureModelType[], modelType: string, prompt: string, context = {}, extra = {}) => {
    setWangpClient(new FixtureWangpClient(models));
    const validation = {
      frame: "start" as const,
      context: { scene: {} as never, participants: [], explicit: false, ...context },
    };
    const manifest = await buildImageManifest({
      sceneId: "s1", purpose: "start_frame", modelStrategy: "auto", modelType, prompt, validation, ...extra,
    });
    return manifest.promptWarnings ?? [];
  };

  it("flags a dense 360-word prompt and passes a plain 380-word one on Krea 2", async () => {
    tokensPerWord = 520 / 360;
    expect(await render(["krea2_turbo_edit"], "krea2_turbo_edit", words(360))).toContain("start: prompt_too_long");
    tokensPerWord = 490 / 380;
    expect(await render(["krea2_turbo_edit"], "krea2_turbo_edit", words(380))).not.toContain("start: prompt_too_long");
  });

  it("logs that it counted tokens", async () => {
    tokensPerWord = 2;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await render(["z_image"], "z_image", words(300));
    const line = log.mock.calls.map(([entry]) => String(entry)).find((entry) => entry.includes('"prompt.validation"'));
    expect(line).toContain('"counted":"tokens"');
  });

  it("keeps Krea 2 with references advisory", async () => {
    tokensPerWord = 2;
    const found = await render(["krea2_turbo_edit"], "krea2_turbo_edit", words(300), {}, { imageRefs: ["C:/refs/duck.png"] });
    expect(found).toContain("start: prompt_long_with_references");
    expect(found).not.toContain("start: prompt_too_long");
  });

  it("counts words on FLUX.1, whose T5 encoder it cannot count", async () => {
    tokensPerWord = 2;
    expect(await render(["flux_krea"], "flux_krea", words(300))).not.toContain("start: prompt_too_long");
    expect(await render(["flux_krea"], "flux_krea", words(371))).toContain("start: prompt_too_long");
  });

  it("drops the pin's token window when another model renders", async () => {
    tokensPerWord = 2;
    // A stored context for a Krea pin carries Krea's window; FLUX 3 reads 4,096 tokens.
    const pinned = { encoderWords: 370, encoderTokens: 507, tokenizer: "qwen" as const };
    expect(await render(["flux3_klein_nvfp4"], "flux3_klein_nvfp4", words(300), pinned)).not.toContain("start: prompt_too_long");
  });

  it("checks stored scenes against the pin's window in tokens, and in words without a tokenizer", () => {
    const project = bmwProject({ imageModel: "krea2_turbo_edit" });
    const scene = driftedScene(project);
    tokensPerWord = 600;
    expect(storedPromptWarnings(scene, storedSceneImageContext(project, scene, []))).toContain("start: prompt_too_long");
    resetPromptTokenizers();
    expect(storedPromptWarnings(scene, storedSceneImageContext(project, scene, []))).not.toContain("start: prompt_too_long");
    registerPromptTokenizer("qwen", () => 10_000);
    const flux1 = bmwProject({ imageModel: "flux_krea" });
    expect(storedPromptWarnings(scene, storedSceneImageContext(flux1, scene, []))).not.toContain("start: prompt_too_long");
  });
});

describe("the FLUX 3 # guard", () => {
  afterEach(() => {
    setWangpClient(undefined);
    vi.restoreAllMocks();
  });

  const render = (model: FixtureModelType) => {
    setWangpClient(new FixtureWangpClient([model]));
    return buildImageManifest({
      sceneId: "s1", purpose: "start_frame", modelStrategy: "auto", modelType: model, prompt: "# Title\nA scene",
    });
  };

  it("keeps a heading's words on FLUX 3, whose encoder drops the line", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    expect((await render("flux3_klein_nvfp4")).settings.prompt).toBe("Title\nA scene");
    const line = log.mock.calls.map(([entry]) => String(entry))
      .find((entry) => entry.includes("wangp.prompt.hash_lines_stripped"));
    expect(JSON.parse(line!)).toMatchObject({ modelType: "flux3_klein_nvfp4", lines: 1 });
  });

  it("leaves every other model's prompt alone", async () => {
    expect((await render("krea2_turbo_edit")).settings.prompt).toBe("# Title\nA scene");
  });

  it("strips only the leading marker run, keeping the line's indentation", () => {
    expect(withoutHashLines("  ## Two\nplain # inside\n#")).toEqual({ text: "  Two\nplain # inside\n", lines: 2 });
  });
});

describe("the model a project's keyframe prompts are written for", () => {
  afterEach(() => {
    setWangpClient(undefined);
    vi.restoreAllMocks();
  });

  /** Qwen 2.1 here takes no references, so a project that sends them is moved off it. */
  class NoQwenReferences extends FixtureWangpClient {
    async listModels(output?: "image" | "video" | "audio") {
      return (await super.listModels(output)).map((model) => model.modelType === "qwen_image_21_7B"
        ? { ...model, metadata: { ...model.metadata, mediaInputs: {} } }
        : model);
    }
  }

  it("asks WanGP, substituting the pin when the project sends references it cannot take", async () => {
    setWangpClient(new NoQwenReferences(["qwen_image_21_7B", "krea2_turbo_edit"]));
    const sending = project({ imageModel: "qwen_image_21_7B", useCharacterLibrary: true, characterIds: ["c1"] });
    expect(await resolveImageRenderTarget({ project: sending }, { settings: {} as never })).toMatchObject({
      modelType: "krea2_turbo_edit", source: "model_choice", pinned: true, promptFamily: "krea", budgetWords: 350,
    });
    const textOnly = project({ imageModel: "qwen_image_21_7B", sceneContinuity: "cut" });
    expect(await resolveImageRenderTarget({ project: textOnly }, { settings: {} as never })).toMatchObject({
      modelType: "qwen_image_21_7B", source: "model_choice", promptFamily: "qwen21",
    });
  });

  it("falls back to the pin by name, then the env pin, then nothing, when WanGP is down", async () => {
    class Down extends FixtureWangpClient {
      async listModels(): Promise<never> {
        throw new Error("connect ECONNREFUSED");
      }
    }
    setWangpClient(new Down([]));
    const settings = {} as never;
    expect(await resolveImageRenderTarget({ project: project({ imageModel: "z_image" }) }, { settings }))
      .toMatchObject({ modelType: "z_image", source: "pin", pinned: true, budgetWords: 350 });
    const before = config.wangp.imageModel;
    try {
      Object.assign(config.wangp, { imageModel: "flux3_klein_nvfp4" });
      const target = await resolveImageRenderTarget({ project: project() }, { settings });
      expect(target).toMatchObject({ modelType: "flux3_klein_nvfp4", source: "env", pinned: true });
      expect(target.budgetWords).toBeUndefined();
      Object.assign(config.wangp, { imageModel: "" });
      expect(await resolveImageRenderTarget({ project: project() }, { settings }))
        .toMatchObject({ source: "none", pinned: false, promptFamily: "unknown" });
    } finally {
      Object.assign(config.wangp, { imageModel: before });
    }
  });

  it("logs what it resolved", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    setWangpClient(new FixtureWangpClient(["z_image"]));
    await resolveImageRenderTarget({ project: project() }, { settings: {} as never });
    const line = log.mock.calls.map(([entry]) => String(entry))
      .find((entry) => entry.includes("prompt.image_target.resolved"));
    expect(JSON.parse(line!)).toMatchObject({
      projectId: "p1", modelType: "z_image", source: "model_choice", pinned: false, budgetWords: 350, warnWords: 370,
    });
  });
});

/** SPEC-014 §9: one directive per finer image family, from WanGP's own guidance. */
describe("image prompt directives for the finer families", () => {
  const families = ["flux3", "qwen21", "h3_image", "z_image", "ideogram", "hidream"] as const;

  it.each(families)("gives %s a short directive of its own", (family) => {
    const directive = imagePromptDirective(family);
    expect(directive).toMatch(/^ This scene renders on /);
    // About 80 words (SPEC-014 §9); longer where the maker sets out an order to follow.
    const limit = { qwen21: 210, flux3: 150, h3_image: 110 }[family as string] ?? 85;
    expect(directive.trim().split(/\s+/).length).toBeLessThanOrEqual(limit);
  });

  it("words each from the model's guidance", () => {
    expect(imagePromptDirective("flux3")).toMatch(/complete scene caption/);
    expect(imagePromptDirective("flux3")).toMatch(/Never begin a line with #/);
    expect(imagePromptDirective("qwen21")).toMatch(/Keep quoted text short/);
    expect(imagePromptDirective("qwen21")).toMatch(/Then describe the background\. Then cross the frame.*'The lighting is'.*overall composition/);
    expect(imagePromptDirective("qwen21")).toMatch(/do not mention lettering at all/);
    for (const family of ["qwen21", "h3_image"] as const) {
      expect(imagePromptDirective(family)).toMatch(/'The image is a horizontal cinematic photograph, a medium shot at eye level, of'/);
    }
    expect(imagePromptDirective("flux3")).toMatch(/'A horizontal cinematic photograph, medium shot at eye level, of'/);
    expect(imagePromptDirective("h3_image")).toMatch(/reads a long prompt to its end/);
    expect(imagePromptDirective("z_image")).toMatch(/512 tokens/);
    expect(imagePromptDirective("ideogram")).toMatch(/never JSON/);
    expect(imagePromptDirective("hidream")).toMatch(/most important requirements first/);
  });

  it("keeps every directive free of reference tokens, which only the render can number (Q2)", () => {
    for (const family of [...families, "krea", "flux", "qwen", "fibo"] as const) {
      expect(imagePromptDirective(family)).not.toMatch(/<image\d|<ref_image|<Picture/);
    }
  });

  it("records the wording in use as image-prompt-v21", () => {
    expect(PROMPT_VERSIONS.imagePrompt).toBe("image-prompt-v21");
  });

  /** Storyboard batches share one system prompt for prefix caching; M4 must not touch it. */
  it("leaves the storyboard system prompt byte for byte as it was", () => {
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    expect(sha(STORYBOARD_SYSTEM)).toBe("9d27c4efd8dc32b8ebf01074b8732081932cba4adcda9973d25449ff2a7f424f");
    expect(sha(storyboardSystem(8, false))).toBe("86da82e4df3213dfe53d8a5d395d0c7a6eb1fbbdb5f2c697d285034330d7e38e");
  });
});
