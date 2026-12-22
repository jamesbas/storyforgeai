import { describe, expect, it } from "vitest";
import {
  guidanceActive,
  imageModelProfile,
  imagePromptFamilyLabel,
  imagePromptFamilyOf,
  imageRenderTarget,
  namedImageRenderTarget,
  negativeReach,
  negativeReaches,
  textEncoderFor,
  wordCeilingFor,
  writingFamily,
  type ImageModelProfile,
  type ImagePromptFamily,
  type NegativeFoldReason,
} from "@/lib/wangp/image-capabilities";
import { familyOf } from "@/lib/wangp/family";
import { LiveWangpClient } from "@/lib/wangp/live-client";
import {
  catalogueEntry,
  v1Schema,
  v2Schema,
  wangpModelResponse,
  type FixtureModelType,
} from "@/tests/fixtures/wangp-image-models";

/**
 * SPEC-014 M1: an image model's profile, built from WanGP's live v2 definition
 * and pristine defaults (`tests/fixtures/wangp-image-models.ts`).
 */

function profileOf(model: FixtureModelType, context?: { serverVersion?: string }): ImageModelProfile {
  return imageModelProfile(v2Schema(model, context), catalogueEntry(model));
}

type Row = {
  model: FixtureModelType;
  /** Steps / CFG. CFG is undefined where WanGP's defaults publish none. */
  recipe: [number, number | undefined];
  distilledBy: ImageModelProfile["distilledBy"];
  /** Exposed / activeAbove. */
  guidance: [boolean, 0 | 1];
  /** Declared / ignored. */
  negative: [boolean, boolean];
  nag?: { min: number; max: number; default: number };
  maxTokens?: number;
  promptFamily: ImagePromptFamily;
};

const KREA_NAG = { min: 1, max: 1.5, default: 1 };
/** WanGP's own NAG_scale bounds, for a definition that enables NAG without narrowing them. */
const WANGP_NAG = { min: 1, max: 20, default: 1 };

const TABLE: Row[] = [
  { model: "krea2_turbo_edit", recipe: [8, undefined], distilledBy: "accelerated", guidance: [false, 0], negative: [true, false], nag: KREA_NAG, maxTokens: 512, promptFamily: "krea" },
  { model: "krea2_raw", recipe: [52, 3.5], distilledBy: "none", guidance: [true, 0], negative: [true, false], nag: KREA_NAG, maxTokens: 512, promptFamily: "krea" },
  { model: "krea2_raw_edit", recipe: [20, 2], distilledBy: "none", guidance: [true, 0], negative: [true, false], nag: KREA_NAG, maxTokens: 512, promptFamily: "krea" },
  { model: "qwen_image_21_7B", recipe: [40, 4], distilledBy: "none", guidance: [true, 1], negative: [true, false], promptFamily: "qwen21" },
  { model: "qwen_image_21_turbo_7B", recipe: [8, 1], distilledBy: "accelerated", guidance: [true, 1], negative: [true, false], promptFamily: "qwen21" },
  { model: "flux3_klein_nvfp4", recipe: [16, undefined], distilledBy: "accelerated", guidance: [false, 1], negative: [false, true], maxTokens: 4096, promptFamily: "flux3" },
  { model: "flux2_klein_9b", recipe: [4, undefined], distilledBy: "accelerated", guidance: [false, 1], negative: [true, false], nag: WANGP_NAG, maxTokens: 512, promptFamily: "flux" },
  { model: "flux2_klein_base_9b", recipe: [30, 4], distilledBy: "none", guidance: [true, 1], negative: [true, false], nag: WANGP_NAG, maxTokens: 512, promptFamily: "flux" },
  { model: "z_image", recipe: [8, undefined], distilledBy: "accelerated", guidance: [false, 1], negative: [true, false], nag: WANGP_NAG, maxTokens: 512, promptFamily: "z_image" },
  { model: "minimax_h3_image", recipe: [6, undefined], distilledBy: "accelerated", guidance: [false, 1], negative: [false, true], promptFamily: "h3_image" },
  { model: "fibo2_dev", recipe: [50, 5], distilledBy: "none", guidance: [true, 1], negative: [true, false], maxTokens: 4096, promptFamily: "fibo" },
  { model: "hidream_o1_dev", recipe: [28, undefined], distilledBy: "guidance_phases", guidance: [false, 1], negative: [false, true], promptFamily: "hidream" },
  { model: "ming_image_0_2_design", recipe: [12, undefined], distilledBy: "none", guidance: [false, 1], negative: [true, false], maxTokens: 512, promptFamily: "unknown" },
];

describe("imageModelProfile from a v2 definition", () => {
  it.each(TABLE)("$model", (row) => {
    const profile = profileOf(row.model);

    expect(profile).toMatchObject({
      modelType: row.model,
      source: "definition",
      recipe: { steps: row.recipe[0], trusted: true },
      distilled: row.distilledBy !== "none",
      distilledBy: row.distilledBy,
      guidance: {
        exposed: row.guidance[0],
        convention: row.promptFamily === "krea" ? "krea" : "true_cfg",
        activeAbove: row.guidance[1],
      },
      negative: { declared: row.negative[0], ignored: row.negative[1] },
      promptFamily: row.promptFamily,
    });
    expect(profile.recipe.guidance).toBe(row.recipe[1]);
    expect(profile.nag).toEqual(row.nag);
    expect(profile.textEncoder.maxTokens).toBe(row.maxTokens);
  });

  it("takes CFG bounds from the schema's guidance_scale field", () => {
    const schema = v2Schema("krea2_raw");
    const fields = schema.fields.map((field) =>
      field.name === "guidance_scale" ? { ...field, min: 0, max: 10, step: 0.1, allowed: [2, 3.5] } : field,
    );

    expect(imageModelProfile({ ...schema, fields }).guidance).toMatchObject({
      exposed: true, min: 0, max: 10, step: 0.1, allowed: [2, 3.5],
    });
  });

  it("carries the measured native sizes for H3 Image, Qwen 2.1 and FLUX 3 Klein only", () => {
    expect(profileOf("minimax_h3_image").native).toEqual({
      sizes: { "16:9": "5472x3072", "9:16": "3072x5472", "1:1": "4096x4096" },
      minCanvasPixels: 2048 * 2048,
      measured: { seconds: 40, gpu: "RTX 5070 Ti" },
    });
    expect(profileOf("qwen_image_21_7B").native?.measured?.seconds).toBe(151);
    // Turbo shares the sizes; only the standard checkpoint has been timed.
    expect(profileOf("qwen_image_21_turbo_7B").native).toEqual({
      sizes: { "16:9": "2752x1536", "9:16": "1536x2752", "1:1": "2048x2048" },
    });
    // Step 6 (Q3): 16:9 and 9:16 only, so a square project stays at High;
    // timed on the NVFP4 checkpoint alone.
    expect(profileOf("flux3_klein_nvfp4").native).toEqual({
      sizes: { "16:9": "2048x1152", "9:16": "1152x2048" },
      measured: { seconds: 13.9, gpu: "RTX 5070 Ti" },
    });
    expect(profileOf("flux3_klein_base").native).toEqual({
      sizes: { "16:9": "2048x1152", "9:16": "1152x2048" },
    });
    // Krea 2's gain at 2048×1152 was within noise: it stays at High.
    expect(profileOf("krea2_turbo_edit").native).toBeUndefined();
  });
});

describe("imageModelProfile on MCP v1", () => {
  it("falls back to today's name and family rules, untrusted", () => {
    const profile = imageModelProfile(v1Schema("krea2_turbo_edit"), catalogueEntry("krea2_turbo_edit"));

    expect(profile).toMatchObject({
      source: "fallback",
      recipe: { steps: 8, trusted: false },
      distilled: true,
      distilledBy: "name",
      // Today's rule: Krea Turbo discards a negative, so it is folded.
      negative: { declared: true, ignored: true },
      promptFamily: "krea",
    });
    expect(profile.recipe.guidance).toBeUndefined();
    expect(profile.nag).toBeUndefined();
    expect(profile.guidance.maxPhases).toBeUndefined();
    expect(profile.textEncoder.maxTokens).toBe(512);
  });

  it("offers no native size, so Native stays High", () => {
    expect(imageModelProfile(v1Schema("minimax_h3_image")).native).toBeUndefined();
  });
});

describe("guidanceActive", () => {
  it.each([
    ["krea2_raw", 3.5, true],
    ["krea2_raw", 0, false],
    ["krea2_turbo_edit", 1, false],
    ["qwen_image_21_7B", 4, true],
    ["qwen_image_21_turbo_7B", 1, false],
    ["flux2_klein_base_9b", 4, true],
    ["z_image", 5, false],
    ["minimax_h3_image", undefined, false],
  ] as const)("%s at %s → %s", (model, value, active) => {
    expect(guidanceActive(profileOf(model), value)).toBe(active);
  });
});

/**
 * SPEC-014 §15.3: whether an exclusion reaches the render, at the CFG each job
 * runs at (the value StoryForge sends, else WanGP's own; none for guidance-free
 * models). Measured: Qwen 2.1 Turbo and Z-Image Turbo render the same with and
 * without a negative; FLUX.2 Klein Base at CFG 4 acts on one strongly.
 */
describe("negativeReach", () => {
  it.each([
    ["krea2_turbo_edit", undefined, false, "guidance_off"],
    ["krea2_raw", 3.5, true, undefined],
    ["krea2_raw_edit", 2, true, undefined],
    ["qwen_image_21_7B", 4, true, undefined],
    ["qwen_image_21_turbo_7B", 1, false, "guidance_off"],
    // Its pristine recipe is CFG 4, not the 1 the render history showed.
    ["qwen_image_edit_plus_20B", 4, true, undefined],
    ["flux3_klein_nvfp4", undefined, false, "not_declared"],
    ["flux3_klein_base", 3.5, true, undefined],
    ["flux2_klein_base_9b", 4, true, undefined],
    ["flux2_klein_9b", undefined, false, "guidance_off"],
    ["fibo2_dev", 5, true, undefined],
    ["fibo2_edit_turbo", 1, false, "not_declared"],
    ["minimax_h3_image", undefined, false, "not_declared"],
    ["hidream_o1_dev", undefined, false, "not_declared"],
    ["z_image", undefined, false, "guidance_off"],
    // Ming's pipeline never encodes a negative (ming_pipeline.py:278, :381).
    ["ming_image_0_2_design", undefined, false, "guidance_off"],
  ] as const)("%s at CFG %s → %s", (model, guidance, reaches, reason) => {
    const result = negativeReach(profileOf(model), { guidance });
    expect(result).toEqual(reason ? { reaches, reason } : { reaches });
    expect(negativeReaches(profileOf(model), { guidance })).toBe(reaches);
  });

  it("lets NAG above its neutral 1 carry a negative with guidance off", () => {
    expect(negativeReaches(profileOf("krea2_turbo_edit"), { nagScale: 1.2 })).toBe(true);
    expect(negativeReaches(profileOf("qwen_image_21_turbo_7B"), { guidance: 1, nagScale: 1.2 })).toBe(false);
  });

  it("says when a model declares the field but discards it", () => {
    const schema = v2Schema("flux3_klein_nvfp4");
    const declared = { ...schema, fields: [...schema.fields, { name: "negative_prompt", type: "string" }] };
    const reason: NegativeFoldReason | undefined = negativeReach(imageModelProfile(declared), { guidance: 4 }).reason;
    expect(reason).toBe("model_ignores");
  });
});

describe("imagePromptFamilyOf and textEncoderFor", () => {
  it("keeps FLUX.1 Krea a FLUX.1 model", () => {
    expect(imagePromptFamilyOf("flux_krea", "flux")).toBe("flux");
    expect(textEncoderFor("flux_krea", "flux")).toEqual({
      maxTokens: 512, usableTokens: 507, truncatesWithImages: true, tokensPerWord: 1.35,
    });
  });

  it("reads Qwen 2.1 as unbounded and Qwen-Image 20B as 1,024 tokens", () => {
    expect(imagePromptFamilyOf("qwen_image_21_7B")).toBe("qwen21");
    expect(textEncoderFor("qwen_image_21_7B").maxTokens).toBeUndefined();
    expect(imagePromptFamilyOf("qwen_image_edit_plus_20B")).toBe("qwen");
    expect(textEncoderFor("qwen_image_edit_plus_20B")).toMatchObject({ maxTokens: 1024, usableTokens: 1019 });
  });

  it.each([
    ["z_image_twinflow_turbo", "z_image"],
    ["ideogram4_turbotime", "ideogram"],
    ["flux2_klein_4b", "flux"],
    ["flux3_klein_base", "flux3"],
    ["krea2_turbo", "krea"],
    ["fibo2_edit_turbo", "fibo"],
  ] as const)("%s → %s", (modelType, family) => {
    expect(imagePromptFamilyOf(modelType)).toBe(family);
  });

  it("matches a finetune through its base model or architecture", () => {
    expect(imagePromptFamilyOf("my_finetune", "qwen_image_21_7B")).toBe("qwen21");
    expect(textEncoderFor("my_finetune", "flux2_klein_9b").maxTokens).toBe(512);
    expect(textEncoderFor("my_finetune", undefined, "z_image").maxTokens).toBe(512);
    expect(textEncoderFor("my_finetune")).toEqual({ truncatesWithImages: false, tokensPerWord: 1.35 });
  });

  /** SPEC-017: only encoders verified to use the Qwen BPE are counted exactly. */
  it("names the Qwen tokenizer for Krea 2, FLUX.2 Klein and Z-Image only", () => {
    expect(textEncoderFor("krea2_turbo_edit")).toMatchObject({ usableTokens: 507, tokenizer: "qwen" });
    expect(textEncoderFor("flux2_klein_9b")).toMatchObject({ usableTokens: 509, tokenizer: "qwen" });
    expect(textEncoderFor("my_finetune", "flux2_klein_base_9b")).toMatchObject({ usableTokens: 509, tokenizer: "qwen" });
    expect(textEncoderFor("z_image_twinflow_turbo")).toMatchObject({ usableTokens: 509, tokenizer: "qwen" });
    // FLUX.2 Dev's Mistral encoder still matches the general FLUX.2 row, after the Klein one.
    expect(textEncoderFor("flux2_dev")).toEqual({
      maxTokens: 512, usableTokens: 507, truncatesWithImages: true, tokensPerWord: 1.35,
    });
    for (const model of ["flux_krea", "ming_image_0_2_design", "qwen_image_edit_plus_20B", "flux3_klein_nvfp4"]) {
      expect(textEncoderFor(model).tokenizer).toBeUndefined();
    }
  });

  it("leaves ModelFamily as it was", () => {
    expect(familyOf("minimax_h3_image")).toBe("minimax");
  });
});

describe("recipe trust follows the server version (Q1)", () => {
  it.each(["1.30.0", "1.31.2"])("trusts %s", (serverVersion) => {
    expect(profileOf("krea2_turbo_edit", { serverVersion }).recipe.trusted).toBe(true);
  });

  it.each([["1.29.9"], ["1.3"], ["dev"], [undefined]])("does not trust %s", (serverVersion) => {
    const profile = profileOf("krea2_turbo_edit", serverVersion === undefined ? {} : { serverVersion });

    expect(profile.recipe.trusted).toBe(false);
    // The definition's flags still stand; only the recipe is in question.
    expect(profile.distilledBy).toBe("accelerated");
  });

  it("is given the transport's version by the live client on contract v2", async () => {
    const client = new LiveWangpClient("http://127.0.0.1:1/mcp");
    const transport = {
      findTool: async (candidates: string[]) => candidates.find((name) => name === "wangp_models"),
      serverVersion: async () => "1.30.0",
      call: async (name: string, args: Record<string, unknown> = {}) => {
        if (name !== "wangp_model") throw new Error(`Unexpected tool ${name}`);
        return wangpModelResponse("krea2_turbo_edit", String(args.action));
      },
    };
    (client as unknown as { transport: typeof transport }).transport = transport;

    const schema = await client.getModelSchema("krea2_turbo_edit");

    expect(schema.capabilities?.serverVersion).toBe("1.30.0");
    expect(imageModelProfile(schema).recipe.trusted).toBe(true);
  });

  it("treats an unreadable version as untrusted without failing the schema read", async () => {
    const client = new LiveWangpClient("http://127.0.0.1:1/mcp");
    const transport = {
      findTool: async (candidates: string[]) => candidates.find((name) => name === "wangp_models"),
      serverVersion: async () => {
        throw new Error("fetch failed");
      },
      call: async (_name: string, args: Record<string, unknown> = {}) =>
        wangpModelResponse("krea2_turbo_edit", String(args.action)),
    };
    (client as unknown as { transport: typeof transport }).transport = transport;

    const schema = await client.getModelSchema("krea2_turbo_edit");

    expect(schema.capabilities?.accelerated).toBe("native");
    expect(imageModelProfile(schema).recipe.trusted).toBe(false);
  });
});

/** SPEC-014 M4: word ceilings from the encoder window, and the render target built on them. */
describe("word ceilings by text encoder", () => {
  it("gives a 512-token model the short-context ceiling, the 1,024 class 700/740, and long ones none", () => {
    expect(wordCeilingFor(textEncoderFor("krea2_turbo_edit"))).toEqual({ budgetWords: 350, warnWords: 370 });
    for (const model of ["flux2_klein_9b", "flux_krea", "z_image", "ming_image_0_2_design"]) {
      expect(wordCeilingFor(textEncoderFor(model))).toEqual({ budgetWords: 350, warnWords: 370 });
    }
    expect(wordCeilingFor(textEncoderFor("qwen_image_edit_plus_20B"))).toEqual({ budgetWords: 700, warnWords: 740 });
    for (const model of ["flux3_klein_nvfp4", "fibo2_dev", "ideogram4_turbotime", "qwen_image_21_7B", "minimax_h3_image", "hidream_o1_dev"]) {
      expect(wordCeilingFor(textEncoderFor(model))).toEqual({});
    }
  });

  it("moves only the agent's target with the short-context setting, then the older Krea one", () => {
    const encoder = textEncoderFor("flux2_klein_9b");
    expect(wordCeilingFor(encoder, { shortEncoderMaxWords: 500 })).toEqual({ budgetWords: 500, warnWords: 370 });
    expect(wordCeilingFor(encoder, { kreaMaxWords: 450 })).toEqual({ budgetWords: 450, warnWords: 370 });
    expect(wordCeilingFor(encoder, { shortEncoderMaxWords: 200, kreaMaxWords: 450 }).budgetWords).toBe(200);
    expect(wordCeilingFor(encoder, { shortEncoderMaxWords: null, kreaMaxWords: null }).budgetWords).toBe(350);
    expect(wordCeilingFor(textEncoderFor("qwen_image_edit_plus_20B"), { shortEncoderMaxWords: 200 }).budgetWords).toBe(700);
  });
});

describe("the image render target", () => {
  it("carries the rendering model's family, ceilings and encoder", () => {
    const target = imageRenderTarget({
      modelType: "krea2_turbo_general_edit_v2", source: "model_choice", pinned: true,
    });
    expect(target).toMatchObject({
      modelType: "krea2_turbo_general_edit_v2", source: "model_choice", pinned: true,
      promptFamily: "krea", budgetWords: 350, warnWords: 370, truncatesWithImages: false,
    });
    expect(writingFamily(target)).toBe("krea");
  });

  it("writes for no family when the project is unpinned, but keeps the ceiling", () => {
    const target = imageRenderTarget({ modelType: "z_image", source: "model_choice", pinned: false });
    expect(target.promptFamily).toBe("z_image");
    expect(target.budgetWords).toBe(350);
    expect(writingFamily(target)).toBe("unknown");
  });

  it("falls back from the pin to the env pin to nothing, by name", () => {
    expect(namedImageRenderTarget({ pin: "qwen_image_21_7B", envPin: "krea2_turbo" }))
      .toMatchObject({ modelType: "qwen_image_21_7B", source: "pin", pinned: true, promptFamily: "qwen21" });
    expect(namedImageRenderTarget({ envPin: "krea2_turbo" }))
      .toMatchObject({ modelType: "krea2_turbo", source: "env", pinned: true, budgetWords: 350 });
    const none = namedImageRenderTarget({});
    expect(none).toMatchObject({ source: "none", pinned: false, promptFamily: "unknown" });
    expect(none.budgetWords).toBeUndefined();
    expect(none.warnWords).toBeUndefined();
  });

  it("names a stamped family for the user", () => {
    expect(imagePromptFamilyLabel("qwen21")).toBe("Qwen Image 2.1");
    expect(imagePromptFamilyLabel("h3_image")).toBe("MiniMax H3 Image");
    expect(imagePromptFamilyLabel("not_a_family")).toBe("an unrecognised model");
  });
});
