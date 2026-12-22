import { QWEN21_STANDARD_GUIDANCE } from "@/lib/wangp/qwen21";
import { imagePromptFamilyOf } from "@/lib/wangp/image-capabilities";
import { profileName } from "@/lib/wangp/accelerator-profile";
import { legendStyleFor, legendSubject, referenceLegend, withReferenceLegend } from "@/lib/wangp/reference-legend";

/**
 * The named image A/B tests (SPEC-014 T1), as a pure registry: test name →
 * the runs it submits, each with hand-built WanGP settings.
 *
 * Hand-built on purpose. `buildImageManifest` would apply the very rules these
 * tests exist to judge — step resolution, negative routing and folding, prompt
 * ceilings, the FLUX 3 `#` guard — so every arm states its own settings and
 * only the variable under test changes between arms. Fields an arm leaves out
 * are filled by WanGP from the model's pristine factory settings (Wan2GP 21.33+),
 * which is what "at its recipe" means here.
 *
 * Every run reproduces a row of the 2026-12-21 test log (image-current-state.md
 * §10); the prompts are the exact ones those renders carried, recovered from
 * the settings WanGP embeds in each output.
 */

export const AB_TEST_NAMES = [
  "negative-pairs",
  "steps",
  "long-prompt",
  "bakeoff",
  "native",
  "reference",
  "handoff",
  "profiles",
  "token-boundary",
] as const;
export type AbTestName = (typeof AB_TEST_NAMES)[number];

export type AbPrompts = {
  /** Report Appendix A: the two-person bookshop scene, 359 words. */
  appendixA: string;
  /** Appendix A plus a paragraph of late shop details, with the duck sentence last (551 words). */
  longDuckLast: string;
  /** The same 551 words with the duck sentence right after the framing. */
  longDuckFirst: string;
  /**
   * 578 Qwen tokens (441 words) of the same sentences, the duck sentence ending
   * at token 484. Its twin moves only the duck sentence, to start at token 530.
   * Pinned by tests/prompt-tokens.test.ts with the real tokenizer (SPEC-017).
   */
  duckEnds495: string;
  duckStarts515: string;
};

/** Files the `reference` and `handoff` tests edit from, supplied on the command line. */
export type AbInputs = {
  carriedFrame?: string;
  characterPhoto?: string;
  /** The text of `--prompt-file`: replaces Appendix A in `reference`, required by `handoff`. */
  prompt?: string;
  /** `--legend`: each `reference`/`handoff` arm again with SPEC-015's reference legend. */
  legend?: boolean;
  /** `--subject`: who the photo shows, named in the legend when the prompt uses the name. */
  subject?: string;
};

export type AbRun = {
  /** Unique within an expansion; how a run names the run whose output it uses. */
  id: string;
  test: AbTestName;
  label: string;
  model: string;
  seed: number;
  /** What this arm varies, in words, for the console and the JSONL. */
  variable: string;
  /** Complete WanGP settings, prompt included. */
  settings: Record<string, unknown>;
  /** Runs whose first output is put in `image_refs` ahead of anything already there. */
  refsFrom?: string[];
  /**
   * A WanGP accelerator profile id (SPEC-016). The runner reads it from WanGP
   * and applies it over `settings` the way StoryForge's render does, so the
   * profile's steps, CFG, sampler and LoRAs replace the recipe's.
   */
  profile?: string;
};

/** Stands in for a `reference` input not given on the command line; never submitted. */
export const MISSING_CARRIED_FRAME = "<--carried>";
export const MISSING_CHARACTER_PHOTO = "<--photo>";
export const MISSING_PROMPT_FILE = "<--prompt-file>";

/** One dominant, unmistakable attribute for a negative to fight (`krea-negative-ab.ts`). */
export const TOMATO_PROMPT =
  "a studio photograph of a single ripe tomato on a plain white background, soft even light";
export const TOMATO_NEGATIVE = "red";

type Recipe = {
  steps: number;
  /** Sent explicitly where the model has a CFG field; guidance-free models have none. */
  guidance?: number;
  /** What StoryForge sends besides, where it differs from the factory settings. */
  extra?: Record<string, unknown>;
};

/**
 * Each model's recipe as WanGP 21.33 reported it on 2026-12-21 (the live
 * capture in `tests/fixtures/wangp-image-models.ts`). The runner compares these
 * with what WanGP reports now and warns on drift; it never changes an arm.
 */
export const RECIPES = {
  krea2_turbo_edit: { steps: 8 },
  krea2_raw: { steps: 52, guidance: 3.5 },
  qwen_image_21_turbo_7B: { steps: 8, guidance: 1 },
  // StoryForge's standard Qwen 2.1 settings (lib/wangp/qwen21.ts): CFG 4,
  // the default sampler and the INT8 KV cache.
  qwen_image_21_7B: {
    steps: 40,
    guidance: QWEN21_STANDARD_GUIDANCE,
    extra: { sample_solver: "default", custom_settings: { qwen21_kv_cache: "INT8" } },
  },
  flux3_klein_nvfp4: { steps: 16 },
  flux3_klein_base: { steps: 50, guidance: 3.5 },
  flux2_klein_9b: { steps: 4 },
  flux2_klein_base_9b: { steps: 30, guidance: 4 },
  z_image: { steps: 8 },
  minimax_h3_image: { steps: 6 },
} satisfies Record<string, Recipe>;
export type AbModel = keyof typeof RECIPES;

/** The models of the 2026-12-21 bake-off (report §10, row 15), in its order. */
export const BAKEOFF_MODELS: readonly AbModel[] = [
  "krea2_turbo_edit",
  "krea2_raw",
  "qwen_image_21_turbo_7B",
  "qwen_image_21_7B",
  "flux3_klein_nvfp4",
  "flux2_klein_9b",
  "flux2_klein_base_9b",
  "z_image",
  "minimax_h3_image",
];

const SQUARE = "1024x1024";
const HD = "1280x720";
/** H3 Image's measured native 16:9 size (SPEC-014 §8.1). */
const H3_NATIVE = "5472x3072";
/** Qwen 2.1's and FLUX 3 Klein's Native 16:9 sizes (SPEC-014 M5). */
const QWEN21_NATIVE = "2752x1536";
const FLUX3_NATIVE = "2048x1152";

/**
 * WanGP's accelerator profiles for the image models StoryForge renders
 * keyframes on (SPEC-016 §2.1), as WanGP 21.33 listed them on 2026-12-21.
 * "(Reset)" profiles are left out: they restore the recipe, which the recipe
 * arm already is.
 */
export const IMAGE_PROFILES = {
  qwen_image_21_7B: [
    "accelerator_profile:qwen21/Pruna v0.1 5 Steps.json",
    "accelerator_profile:qwen21/Pruna v0.1 8 Steps.json",
    "accelerator_profile:qwen21/Viggle Turbo 4 Steps.json",
    "accelerator_profile:qwen21/Viggle Turbo v0.2 5 Steps.json",
    "accelerator_profile:qwen21/Viggle Turbo v0.2.1 6 Steps.json",
  ],
  minimax_h3_image: [
    "accelerator_profile:minimax_h3_image/pDMD 2 Steps.json",
    "accelerator_profile:minimax_h3_image/pDMD 4 Steps.json",
  ],
  flux3_klein_base: ["accelerator_profile:flux3_klein_base/AnyFlow 2.0 Klein Base 4 Steps.json"],
} as const;

function settingsFor(
  model: AbModel,
  options: {
    prompt: string;
    seed: number;
    resolution: string;
    steps?: number;
    guidance?: number;
    /** Sent only when given, so "" is an explicit control and absent is the recipe. */
    negative?: string;
    nag?: number;
    refs?: readonly string[];
    /**
     * A Control Image (`image_guide`): the frame to edit, with `refs` as the
     * people. StoryForge's encoding for a model that declares one ("IV").
     */
    guide?: string;
  },
): Record<string, unknown> {
  const recipe: Recipe = RECIPES[model];
  const guidance = options.guidance ?? recipe.guidance;
  return {
    model_type: model,
    prompt: options.prompt,
    ...(options.negative === undefined ? {} : { negative_prompt: options.negative }),
    resolution: options.resolution,
    seed: options.seed,
    num_inference_steps: options.steps ?? recipe.steps,
    ...(guidance === undefined ? {} : { guidance_scale: guidance }),
    ...(options.nag === undefined ? {} : { NAG_scale: options.nag }),
    ...recipe.extra,
    image_mode: 1,
    batch_size: 1,
    image_prompt_type: "",
    // Explicit either way: FLUX.2 Klein's own default ("MV") would demand a
    // mask and a control image this harness never sends.
    video_prompt_type: options.guide ? "IV" : options.refs ? "KI" : "",
    ...(options.guide ? { image_guide: options.guide } : {}),
    ...(options.refs ? { image_refs: [...options.refs] } : {}),
  };
}

type Arm = {
  model: AbModel;
  /** Short name of the arm, unique per model within a test. */
  arm: string;
  variable: string;
  settings: (seed: number) => Record<string, unknown>;
  refsFrom?: string[];
  profile?: string;
};

type TestDefinition = {
  description: string;
  seeds: readonly number[];
  arms: (prompts: AbPrompts, inputs: AbInputs) => Arm[];
};

function negativePairs(): Arm[] {
  const tomato = (model: AbModel, seed: number, extra: { negative: string; guidance?: number; nag?: number }) =>
    settingsFor(model, { prompt: TOMATO_PROMPT, seed, resolution: SQUARE, ...extra });
  return [
    // Krea 2 Turbo is guidance-free: NAG is the only way a negative could act.
    { model: "krea2_turbo_edit", arm: "control", variable: "no negative, NAG_scale 1",
      settings: (seed) => tomato("krea2_turbo_edit", seed, { negative: "", nag: 1 }) },
    ...[1, 1.25, 1.5].map((nag): Arm => ({
      model: "krea2_turbo_edit", arm: `neg-nag-${nag}`, variable: `negative "red", NAG_scale ${nag}`,
      settings: (seed) => tomato("krea2_turbo_edit", seed, { negative: TOMATO_NEGATIVE, nag }),
    })),
    { model: "qwen_image_21_turbo_7B", arm: "control-cfg-1", variable: "no negative, CFG 1",
      settings: (seed) => tomato("qwen_image_21_turbo_7B", seed, { negative: "", guidance: 1 }) },
    ...[1, 2].map((guidance): Arm => ({
      model: "qwen_image_21_turbo_7B", arm: `neg-cfg-${guidance}`, variable: `negative "red", CFG ${guidance}`,
      settings: (seed) => tomato("qwen_image_21_turbo_7B", seed, { negative: TOMATO_NEGATIVE, guidance }),
    })),
    // Z-Image has no CFG field at all: it runs guidance-free (CFG 0).
    { model: "z_image", arm: "control", variable: "no negative, CFG 0 (no CFG field)",
      settings: (seed) => tomato("z_image", seed, { negative: "" }) },
    { model: "z_image", arm: "neg", variable: 'negative "red", CFG 0 (no CFG field)',
      settings: (seed) => tomato("z_image", seed, { negative: TOMATO_NEGATIVE }) },
    { model: "flux2_klein_base_9b", arm: "control-cfg-4", variable: "no negative, CFG 4",
      settings: (seed) => tomato("flux2_klein_base_9b", seed, { negative: "", guidance: 4 }) },
    { model: "flux2_klein_base_9b", arm: "neg-cfg-4", variable: 'negative "red", CFG 4',
      settings: (seed) => tomato("flux2_klein_base_9b", seed, { negative: TOMATO_NEGATIVE, guidance: 4 }) },
  ];
}

function stepArms(prompts: AbPrompts): Arm[] {
  const counts: [AbModel, number[]][] = [
    ["flux3_klein_nvfp4", [16, 30, 45]],
    ["flux2_klein_9b", [4, 30]],
    ["z_image", [8, 30]],
    ["minimax_h3_image", [6, 30]],
  ];
  return counts.flatMap(([model, steps]) => steps.map((count): Arm => ({
    model,
    arm: `steps-${count}`,
    variable: `${count} steps${count === RECIPES[model].steps ? " (recipe)" : ""}`,
    settings: (seed) => settingsFor(model, { prompt: prompts.appendixA, seed, resolution: HD, steps: count }),
  })));
}

function longPromptArms(prompts: AbPrompts): Arm[] {
  const textOnly = (model: AbModel): Arm[] => [
    { model, arm: "duck-first", variable: "551 words, duck sentence first (~token 25)",
      settings: (seed) => settingsFor(model, { prompt: prompts.longDuckFirst, seed, resolution: HD }) },
    { model, arm: "duck-last", variable: "551 words, duck sentence last (~token 678)",
      settings: (seed) => settingsFor(model, { prompt: prompts.longDuckLast, seed, resolution: HD }) },
  ];
  // With a reference, Krea 2 reads past its ~507-token text window but follows
  // the rest weakly: StoryForge's prompt_long_with_references (SPEC-014 M4).
  // The reference is the text-only duck-last render, so any late detail that
  // appears came from the text; the short prompt on the same reference is the
  // control for that.
  return [
    ...textOnly("krea2_turbo_edit"),
    { model: "krea2_turbo_edit", arm: "duck-last-ki", variable: "551 words, duck last, KI reference = the text-only duck-last render",
      settings: (seed) => settingsFor("krea2_turbo_edit", { prompt: prompts.longDuckLast, seed, resolution: HD, refs: [] }),
      refsFrom: ["krea2_turbo_edit/duck-last"] },
    { model: "krea2_turbo_edit", arm: "short-ki", variable: "Appendix A (359 words), same KI reference (control)",
      settings: (seed) => settingsFor("krea2_turbo_edit", { prompt: prompts.appendixA, seed, resolution: HD, refs: [] }),
      refsFrom: ["krea2_turbo_edit/duck-last"] },
    ...textOnly("z_image"),
    ...textOnly("flux2_klein_9b"),
    ...textOnly("minimax_h3_image"),
  ];
}

/**
 * Where the 512-token encoders stop reading, by exact Qwen token position
 * (SPEC-017 §15.2): the duck sentence ends before the window in one prompt and
 * starts after it in the other, so it should be drawn in the first and not the
 * second. Krea 2 keeps 507 prompt tokens, FLUX.2 Klein and Z-Image 509.
 */
function tokenBoundaryArms(prompts: AbPrompts): Arm[] {
  const models: AbModel[] = ["krea2_turbo_edit", "flux2_klein_9b", "z_image"];
  return models.flatMap((model): Arm[] => [
    { model, arm: "duck-ends-495", variable: "578 tokens, duck sentence ends at token 484 (inside the window)",
      settings: (seed) => settingsFor(model, { prompt: prompts.duckEnds495, seed, resolution: HD }) },
    { model, arm: "duck-starts-515", variable: "578 tokens, duck sentence starts at token 530 (past the window)",
      settings: (seed) => settingsFor(model, { prompt: prompts.duckStarts515, seed, resolution: HD }) },
  ]);
}

function bakeoffArms(prompts: AbPrompts): Arm[] {
  return BAKEOFF_MODELS.map((model): Arm => ({
    model, arm: "recipe", variable: "model, at its recipe",
    settings: (seed) => settingsFor(model, { prompt: prompts.appendixA, seed, resolution: HD }),
  }));
}

function nativeArms(prompts: AbPrompts): Arm[] {
  // Krea 2 and FLUX 3 have no measured native size yet (Q3); WanGP recommends
  // at most 2048x2048 for Krea 2 and 4096x4096 for FLUX 3 Klein. Compare each
  // with the same model's seed-777 bake-off render at 1280x720.
  const sizes: [AbModel, string][] = [
    ["minimax_h3_image", H3_NATIVE],
    ["qwen_image_21_7B", "2752x1536"],
    ["krea2_turbo_edit", "2048x1152"],
    ["flux3_klein_nvfp4", "2048x1152"],
  ];
  return sizes.map(([model, resolution]): Arm => ({
    model, arm: `native-${resolution}`, variable: `resolution ${resolution}`,
    settings: (seed) => settingsFor(model, { prompt: prompts.appendixA, seed, resolution }),
  }));
}

function referenceArms(prompts: AbPrompts, inputs: AbInputs): Arm[] {
  const refs = [
    inputs.carriedFrame ?? MISSING_CARRIED_FRAME,
    inputs.characterPhoto ?? MISSING_CHARACTER_PHOTO,
  ];
  const sizes: [AbModel, string][] = [
    ["qwen_image_21_7B", HD],
    ["minimax_h3_image", H3_NATIVE],
    ["krea2_turbo_edit", HD],
    ["flux3_klein_nvfp4", HD],
    ["flux2_klein_9b", HD],
  ];
  // KI: the first reference is the main subject (the carried frame to edit),
  // the rest are people (the character photo) — StoryForge's own encoding.
  return withLegendArms(sizes.map(([model, resolution]): Arm => ({
    model, arm: "carried-plus-photo",
    variable: `KI edit of the carried frame plus one character photo, ${resolution}` +
      (inputs.prompt === undefined ? "" : ", prompt from --prompt-file"),
    settings: (seed) => settingsFor(model, { prompt: inputs.prompt ?? prompts.appendixA, seed, resolution, refs }),
  })), inputs);
}

/**
 * Each model's WanGP accelerator profiles against its recipe, at 1280x720 and
 * at the Native size StoryForge renders (SPEC-016 §15.2), with Qwen 2.1 Turbo
 * as the distilled checkpoint a Qwen 2.1 profile has to beat. Profile arms
 * carry the recipe's settings; the runner lays the profile over them.
 */
function profileArms(prompts: AbPrompts): Arm[] {
  const plan: [AbModel, string[], readonly string[]][] = [
    ["qwen_image_21_7B", [HD, QWEN21_NATIVE], IMAGE_PROFILES.qwen_image_21_7B],
    ["qwen_image_21_turbo_7B", [HD, QWEN21_NATIVE], []],
    ["minimax_h3_image", [HD, H3_NATIVE], IMAGE_PROFILES.minimax_h3_image],
    ["flux3_klein_base", [HD, FLUX3_NATIVE], IMAGE_PROFILES.flux3_klein_base],
  ];
  const appendixA = (model: AbModel, resolution: string) => (seed: number) =>
    settingsFor(model, { prompt: prompts.appendixA, seed, resolution });
  const arms = plan.flatMap(([model, sizes, profiles]) => sizes.flatMap((resolution): Arm[] => [
    { model, arm: `recipe@${resolution}`, variable: `recipe, ${resolution}`, settings: appendixA(model, resolution) },
    ...profiles.map((profile): Arm => ({
      model,
      arm: `${profileName(profile).toLowerCase().replace(/\s+/g, "-")}@${resolution}`,
      variable: `accelerator profile ${profileName(profile)}, ${resolution}`,
      settings: appendixA(model, resolution),
      profile,
    })),
  ]));
  // FR-4: at the profile's CFG 1 a sent negative should change nothing, which
  // is why StoryForge sends none (a lone "red" folds to nothing).
  const viggle = IMAGE_PROFILES.qwen_image_21_7B[4];
  const tomato = (arm: string, variable: string, negative: string): Arm => ({
    model: "qwen_image_21_7B", arm, variable, profile: viggle,
    settings: (seed) => settingsFor("qwen_image_21_7B", { prompt: TOMATO_PROMPT, seed, resolution: SQUARE, negative }),
  });
  return [
    ...arms,
    tomato("tomato-as-sent", "Viggle Turbo v0.2.1, tomato, no negative (what StoryForge sends at CFG 1)", ""),
    tomato("tomato-negative-red", `Viggle Turbo v0.2.1, tomato, negative "${TOMATO_NEGATIVE}" sent at CFG 1`, TOMATO_NEGATIVE),
  ];
}

/**
 * StoryForge's real hand-off (SPEC-014 Step 8): a carried frame whose person
 * already matches the photo, edited by a stored "Edit the supplied reference
 * frame …" prompt that moves pose and camera. Each model gets the frame the way
 * StoryForge sends it — as the Control Image where the model declares one
 * (Qwen 2.1, FLUX.2 Klein: report §10 row 21), otherwise as the first KI
 * reference — at the size StoryForge renders it (Native where one exists).
 */
function handoffArms(inputs: AbInputs): Arm[] {
  const carried = inputs.carriedFrame ?? MISSING_CARRIED_FRAME;
  const photo = inputs.characterPhoto ?? MISSING_CHARACTER_PHOTO;
  const prompt = inputs.prompt ?? MISSING_PROMPT_FILE;
  const arms: [AbModel, string, "control" | "ki"][] = [
    ["minimax_h3_image", H3_NATIVE, "ki"],
    ["flux3_klein_nvfp4", "2048x1152", "ki"],
    ["krea2_turbo_edit", HD, "ki"],
    ["flux2_klein_9b", HD, "control"],
    ["qwen_image_21_7B", HD, "control"],
  ];
  return withLegendArms(arms.map(([model, resolution, path]): Arm => ({
    model,
    arm: "handoff",
    variable: path === "control"
      ? `carried frame as Control Image (IV) plus one photo, ${resolution}`
      : `KI edit of the carried frame plus one photo, ${resolution}`,
    settings: (seed) => settingsFor(model, path === "control"
      ? { prompt, seed, resolution, guide: carried, refs: [photo] }
      : { prompt, seed, resolution, refs: [carried, photo] }),
  })), inputs);
}

/**
 * Each arm, followed under `--legend` by the same arm with the reference
 * legend appended (SPEC-015). The legend comes from the arm's own settings,
 * through the functions the render uses: the frame counts as the scene whether
 * it goes as the Control Image (IV) or the first reference (KI), and
 * `--subject` is named only where the prompt uses that name.
 */
function withLegendArms(arms: Arm[], inputs: AbInputs): Arm[] {
  if (!inputs.legend) return arms;
  return arms.flatMap((arm): Arm[] => {
    const style = legendStyleFor(imagePromptFamilyOf(arm.model));
    if (!style) return [arm];
    return [arm, {
      ...arm,
      arm: `${arm.arm}+legend`,
      variable: `${arm.variable}, with the ${style} reference legend`,
      settings: (seed) => {
        const settings = arm.settings(seed);
        const prompt = String(settings.prompt);
        const refs = Array.isArray(settings.image_refs) ? settings.image_refs.length : 0;
        const ki = settings.video_prompt_type === "KI";
        const legend = referenceLegend(style, {
          sceneFrame: typeof settings.image_guide === "string" || ki,
          photos: refs - (ki ? 1 : 0),
          subject: legendSubject(inputs.subject, prompt),
        });
        return { ...settings, prompt: withReferenceLegend(prompt, legend) };
      },
    }];
  });
}

export const AB_TESTS: Record<AbTestName, TestDefinition> = {
  "negative-pairs": {
    description: "Tomato, negative \"red\": Krea 2 Turbo NAG 1/1.25/1.5, Qwen 2.1 Turbo CFG 1/2, Z-Image, FLUX.2 Klein Base CFG 4. Does the negative act?",
    seeds: [12345],
    arms: () => negativePairs(),
  },
  steps: {
    description: "Appendix A at recipe vs raised step counts: FLUX 3 Klein 16/30/45, FLUX.2 Klein 4/30, Z-Image 8/30, H3 Image 6/30.",
    seeds: [777],
    arms: (prompts) => stepArms(prompts),
  },
  "long-prompt": {
    description: "551-word prompt with the duck sentence first vs last: Krea 2 (text-only, and KI on its own render), Z-Image, FLUX.2 Klein, H3 Image.",
    seeds: [4242],
    arms: (prompts) => longPromptArms(prompts),
  },
  bakeoff: {
    description: "Appendix A on every bake-off model at its recipe, 1280x720.",
    seeds: [777, 2024],
    arms: (prompts) => bakeoffArms(prompts),
  },
  native: {
    description: "Appendix A at native size: H3 Image 5472x3072, Qwen 2.1 2752x1536, Krea 2 and FLUX 3 Klein 2048x1152 (Q3).",
    seeds: [777],
    arms: (prompts) => nativeArms(prompts),
  },
  reference: {
    description: "Appendix A (or --prompt-file) as a KI edit of a carried frame plus one character photo (--carried, --photo), on five models. --legend adds each arm with the reference legend.",
    seeds: [777],
    arms: (prompts, inputs) => referenceArms(prompts, inputs),
  },
  handoff: {
    description: "A stored end-frame edit prompt (--prompt-file) on its carried frame plus a matching photo, as StoryForge sends each model: H3 Image and FLUX 3 Klein at Native, Krea 2, FLUX.2 Klein, Qwen 2.1. --legend adds each arm with the reference legend.",
    seeds: [777, 2024],
    arms: (_prompts, inputs) => handoffArms(inputs),
  },
  profiles: {
    description: "Appendix A: each WanGP accelerator profile against its model's recipe at 1280x720 and Native (Qwen 2.1, Qwen 2.1 Turbo, H3 Image, FLUX 3 Klein Base), plus a negative sent at a profile's CFG 1.",
    seeds: [777, 2024],
    arms: (prompts) => profileArms(prompts),
  },
  "token-boundary": {
    description: "578-token prompt with the duck sentence ending at token 484 vs starting at 530: Krea 2, FLUX.2 Klein, Z-Image. Is the exact cut where StoryForge counts it?",
    seeds: [777, 2024],
    arms: (prompts) => tokenBoundaryArms(prompts),
  },
};

export function runId(test: AbTestName, model: string, arm: string, seed: number): string {
  return `${test}/${model}/${arm}/s${seed}`;
}

/**
 * Every run a test submits, in order.
 *
 * `seeds` replaces the test's own seeds; `models` keeps only those models'
 * runs, plus any earlier run one of them takes its reference from.
 */
export function expandTest(
  test: AbTestName,
  prompts: AbPrompts,
  options: { seeds?: readonly number[]; models?: readonly string[]; inputs?: AbInputs } = {},
): AbRun[] {
  const definition = AB_TESTS[test];
  const seeds = options.seeds?.length ? options.seeds : definition.seeds;
  const arms = definition.arms(prompts, options.inputs ?? {});
  const all = seeds.flatMap((seed) => arms.map((arm): AbRun => ({
    id: runId(test, arm.model, arm.arm, seed),
    test,
    label: `${arm.model} ${arm.arm} · seed ${seed}`,
    model: arm.model,
    seed,
    variable: arm.variable,
    settings: arm.settings(seed),
    ...(arm.refsFrom
      ? { refsFrom: arm.refsFrom.map((ref) => `${test}/${ref}/s${seed}`) }
      : {}),
    ...(arm.profile ? { profile: arm.profile } : {}),
  })));
  if (!options.models?.length) return all;

  const wanted = new Set(all.filter((run) => options.models!.includes(run.model)).map((run) => run.id));
  for (const run of all) {
    if (wanted.has(run.id)) for (const ref of run.refsFrom ?? []) wanted.add(ref);
  }
  return all.filter((run) => wanted.has(run.id));
}

/** Models a test uses, for `--help` and for a `--model` that matches none of them. */
export function testModels(test: AbTestName, prompts: AbPrompts): string[] {
  return [...new Set(AB_TESTS[test].arms(prompts, {}).map((arm) => arm.model))];
}
