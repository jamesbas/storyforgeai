// @vitest-environment node
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  helpText,
  loadPrompts,
  missingInputs,
  parseArgs,
  renderGuard,
  resultRow,
  withProfile,
  withResolvedRefs,
} from "@/scripts/image-ab/harness";
import { parseAcceleratorProfile } from "@/lib/wangp/accelerator-profile";
import {
  AB_TEST_NAMES,
  expandTest,
  TOMATO_NEGATIVE,
  TOMATO_PROMPT,
} from "@/scripts/image-ab/tests";
import { countWords } from "@/lib/agents/media-prompt-spec";

/**
 * SPEC-014 T1: the image A/B harness's pure parts. Nothing here talks to WanGP;
 * the renders themselves are run by hand (report Step 6).
 */

const prompts = loadPrompts();
const DUCK = "a large bright yellow rubber duck";

describe("the fixture prompts", () => {
  it("are the report's: Appendix A at 359 words, the long variants at 551", () => {
    expect(countWords(prompts.appendixA)).toBe(359);
    expect(countWords(prompts.longDuckLast)).toBe(551);
    expect(countWords(prompts.longDuckFirst)).toBe(551);
    expect(prompts.longDuckLast.startsWith(prompts.appendixA)).toBe(true);
    expect(prompts.longDuckLast.indexOf(DUCK)).toBeGreaterThan(prompts.longDuckLast.length - 120);
    expect(prompts.longDuckFirst.indexOf(DUCK)).toBeLessThan(200);
  });

  /** FLUX 3's encoder drops such lines, and the harness bypasses StoryForge's guard. */
  it("have no line starting with #", () => {
    for (const text of Object.values(prompts)) expect(text).not.toMatch(/^\s*#/m);
  });
});

describe("the test registry", () => {
  it("expands every named test to the §8.6 run count", () => {
    const counts = Object.fromEntries(AB_TEST_NAMES.map((test) => [test, expandTest(test, prompts).length]));
    expect(counts).toEqual({
      "negative-pairs": 11, steps: 9, "long-prompt": 10, bakeoff: 18, native: 4, reference: 5, handoff: 10, profiles: 52,
      "token-boundary": 12,
    });
  });

  it("builds negative-pairs from hand-set values, with nothing folded", () => {
    const runs = expandTest("negative-pairs", prompts);
    const arms = runs.map((run) => [
      run.model, run.settings.negative_prompt, run.settings.guidance_scale ?? null, run.settings.NAG_scale ?? null,
    ]);
    expect(arms).toEqual([
      ["krea2_turbo_edit", "", null, 1],
      ["krea2_turbo_edit", TOMATO_NEGATIVE, null, 1],
      ["krea2_turbo_edit", TOMATO_NEGATIVE, null, 1.25],
      ["krea2_turbo_edit", TOMATO_NEGATIVE, null, 1.5],
      ["qwen_image_21_turbo_7B", "", 1, null],
      ["qwen_image_21_turbo_7B", TOMATO_NEGATIVE, 1, null],
      ["qwen_image_21_turbo_7B", TOMATO_NEGATIVE, 2, null],
      ["z_image", "", null, null],
      ["z_image", TOMATO_NEGATIVE, null, null],
      ["flux2_klein_base_9b", "", 4, null],
      ["flux2_klein_base_9b", TOMATO_NEGATIVE, 4, null],
    ]);
    for (const run of runs) {
      // The prompt is never touched: no positive clause folded in for any model.
      expect(run.settings).toMatchObject({
        prompt: TOMATO_PROMPT, resolution: "1024x1024", seed: 12345, video_prompt_type: "",
      });
      expect(run.settings).toHaveProperty("negative_prompt");
      expect(run.settings.num_inference_steps).toBe(run.model === "flux2_klein_base_9b" ? 30 : 8);
    }
  });

  it("sends standard Qwen 2.1 StoryForge's CFG 4, sampler and KV cache", () => {
    const qwen = expandTest("bakeoff", prompts, { models: ["qwen_image_21_7B"] });
    expect(qwen.map((run) => run.seed)).toEqual([777, 2024]);
    expect(qwen[0]!.settings).toMatchObject({
      num_inference_steps: 40, guidance_scale: 4, sample_solver: "default",
      custom_settings: { qwen21_kv_cache: "INT8" }, resolution: "1280x720",
    });
  });

  it("varies only the step count in the steps test", () => {
    const flux3 = expandTest("steps", prompts, { models: ["flux3_klein_nvfp4"] });
    expect(flux3.map((run) => run.settings.num_inference_steps)).toEqual([16, 30, 45]);
    const { num_inference_steps: _a, ...first } = flux3[0]!.settings;
    for (const run of flux3) {
      const { num_inference_steps: _b, ...rest } = run.settings;
      expect(rest).toEqual(first);
    }
  });

  it("puts the Krea 2 and FLUX 3 arms in the native test (Q3)", () => {
    expect(expandTest("native", prompts).map((run) => [run.model, run.settings.resolution])).toEqual([
      ["minimax_h3_image", "5472x3072"],
      ["qwen_image_21_7B", "2752x1536"],
      ["krea2_turbo_edit", "2048x1152"],
      ["flux3_klein_nvfp4", "2048x1152"],
    ]);
  });

  it("references the text-only render in Krea's long-prompt KI arms, and keeps it under --model", () => {
    const krea = expandTest("long-prompt", prompts, { models: ["krea2_turbo_edit"] });
    const ids = krea.map((run) => run.id);
    expect(ids).toEqual([
      "long-prompt/krea2_turbo_edit/duck-first/s4242",
      "long-prompt/krea2_turbo_edit/duck-last/s4242",
      "long-prompt/krea2_turbo_edit/duck-last-ki/s4242",
      "long-prompt/krea2_turbo_edit/short-ki/s4242",
    ]);
    for (const run of krea.filter((r) => r.refsFrom)) {
      expect(run.refsFrom).toEqual(["long-prompt/krea2_turbo_edit/duck-last/s4242"]);
      expect(ids.indexOf(run.refsFrom![0]!)).toBeLessThan(ids.indexOf(run.id));
      expect(run.settings.video_prompt_type).toBe("KI");
    }
  });

  it("replaces a test's seeds", () => {
    const runs = expandTest("bakeoff", prompts, { seeds: [5] });
    expect(runs).toHaveLength(9);
    expect(new Set(runs.map((run) => run.settings.seed))).toEqual(new Set([5]));
  });

  it("asks for the reference test's two inputs, and uses them in KI order", () => {
    expect(missingInputs(expandTest("reference", prompts))).toEqual(["--carried", "--photo"]);
    const runs = expandTest("reference", prompts, {
      inputs: { carriedFrame: "C:/frames/carried.png", characterPhoto: "C:/library/maya.png" },
    });
    expect(missingInputs(runs)).toEqual([]);
    for (const run of runs) {
      expect(run.settings).toMatchObject({ video_prompt_type: "KI", image_refs: ["C:/frames/carried.png", "C:/library/maya.png"] });
    }
    expect(runs.find((run) => run.model === "minimax_h3_image")!.settings.resolution).toBe("5472x3072");
    expect(runs[0]!.settings.prompt).toBe(prompts.appendixA);
    const edited = expandTest("reference", prompts, { inputs: { prompt: "Edit the supplied reference frame: x." } });
    expect(edited.every((run) => run.settings.prompt === "Edit the supplied reference frame: x.")).toBe(true);
  });

  /** SPEC-014 Step 8: each model gets the carried frame the way StoryForge sends it. */
  it("sends the hand-off as StoryForge would: Control Image where declared, KI otherwise, Native sizes", () => {
    expect(missingInputs(expandTest("handoff", prompts))).toEqual(["--carried", "--photo", "--prompt-file"]);
    const runs = expandTest("handoff", prompts, {
      seeds: [777],
      inputs: { carriedFrame: "C:/frames/carried.png", characterPhoto: "C:/library/maya.png", prompt: "Edit the supplied reference frame: x." },
    });
    expect(missingInputs(runs)).toEqual([]);
    const by = (model: string) => runs.find((run) => run.model === model)!.settings;
    expect(by("qwen_image_21_7B")).toMatchObject({
      video_prompt_type: "IV", image_guide: "C:/frames/carried.png", image_refs: ["C:/library/maya.png"], resolution: "1280x720",
    });
    expect(by("flux2_klein_9b")).toMatchObject({ video_prompt_type: "IV", image_guide: "C:/frames/carried.png" });
    expect(by("minimax_h3_image")).toMatchObject({
      video_prompt_type: "KI", image_refs: ["C:/frames/carried.png", "C:/library/maya.png"], resolution: "5472x3072",
    });
    expect(by("flux3_klein_nvfp4")).toMatchObject({ video_prompt_type: "KI", resolution: "2048x1152" });
    expect(by("krea2_turbo_edit")).not.toHaveProperty("image_guide");
  });

  it("puts a dependency's output first in image_refs, and refuses when it did not render", () => {
    const [, , ki] = expandTest("long-prompt", prompts, { models: ["krea2_turbo_edit"] });
    const outputs = new Map([["long-prompt/krea2_turbo_edit/duck-last/s4242", "C:/out/duck-last.jpg"]]);
    expect(withResolvedRefs(ki!, outputs).image_refs).toEqual(["C:/out/duck-last.jpg"]);
    expect(() => withResolvedRefs(ki!, new Map())).toThrow(/did not render/);
  });

  /** SPEC-015: the legend arm differs from its pair by the legend the render would append. */
  it("adds each hand-off arm again with the reference legend under --legend", () => {
    const edit = "Edit the supplied reference frame: Maya turns toward the sea.";
    const runs = expandTest("handoff", prompts, {
      seeds: [777],
      inputs: {
        carriedFrame: "C:/frames/carried.png", characterPhoto: "C:/library/maya.png", prompt: edit,
        legend: true, subject: "Maya",
      },
    });
    expect(runs).toHaveLength(10);
    const pair = (model: string) => runs.filter((run) => run.model === model).map((run) => run.settings);
    const withLegend = (model: string) => String(pair(model)[1]!.prompt);
    expect(withLegend("minimax_h3_image")).toBe(`${edit} <Picture 1> is the scene to edit. <Picture 2> is a photograph of Maya.`);
    expect(withLegend("flux3_klein_nvfp4"))
      .toBe(`${edit} The first image is the scene to edit. The second image is a photograph of Maya.`);
    expect(withLegend("krea2_turbo_edit")).toBe(`${edit} Image 1 is the scene to edit. Image 2 is a photograph of Maya.`);
    // The Control Image (IV) is image 1, as a first KI reference is.
    expect(withLegend("flux2_klein_9b")).toBe(`${edit} Image 1 is the scene to edit. Image 2 is a photograph of Maya.`);
    expect(withLegend("qwen_image_21_7B")).toBe(`${edit} <image1> is the scene to edit. <image2> is a photograph of Maya.`);
    const [plain, legend] = pair("qwen_image_21_7B");
    expect(plain!.prompt).toBe(edit);
    expect({ ...legend, prompt: edit }).toEqual(plain);
    expect(runs.map((run) => run.id)).toContain("handoff/qwen_image_21_7B/handoff+legend/s777");
  });

  it("names --subject in the reference test only where the prompt does", () => {
    const inputs = { carriedFrame: "C:/frames/carried.png", characterPhoto: "C:/library/tracey.png", legend: true };
    const named = expandTest("reference", prompts, { inputs: { ...inputs, subject: "Maya" } });
    expect(named).toHaveLength(10);
    expect(named[1]!.settings.prompt).toBe(`${prompts.appendixA} <image1> is the scene to edit. <image2> is a photograph of Maya.`);
    const other = expandTest("reference", prompts, { inputs: { ...inputs, subject: "Tracey" } });
    expect(other[1]!.settings.prompt).toMatch(/<image2> is a photograph of the person the prompt names first\.$/);
    expect(expandTest("reference", prompts, { inputs })).toHaveLength(10);
  });

  /** SPEC-016 §15.2: every profile against its model's recipe, at 720p and Native. */
  it("pairs each accelerator profile with its model's recipe at 1280x720 and Native", () => {
    const runs = expandTest("profiles", prompts, { seeds: [777] });
    const arms = (model: string) => runs.filter((run) => run.model === model).map((run) => run.id.split("/")[2]);
    expect(arms("minimax_h3_image")).toEqual([
      "recipe@1280x720", "pdmd-2-steps@1280x720", "pdmd-4-steps@1280x720",
      "recipe@5472x3072", "pdmd-2-steps@5472x3072", "pdmd-4-steps@5472x3072",
    ]);
    expect(arms("qwen_image_21_turbo_7B")).toEqual(["recipe@1280x720", "recipe@2752x1536"]);
    expect(arms("flux3_klein_base")).toEqual([
      "recipe@1280x720", "anyflow-2.0-klein-base-4-steps@1280x720",
      "recipe@2048x1152", "anyflow-2.0-klein-base-4-steps@2048x1152",
    ]);
    expect(arms("qwen_image_21_7B")).toHaveLength(14);
    const pdmd = runs.find((run) => run.id === "profiles/minimax_h3_image/pdmd-4-steps@5472x3072/s777")!;
    expect(pdmd.profile).toBe("accelerator_profile:minimax_h3_image/pDMD 4 Steps.json");
    expect(pdmd.settings).toMatchObject({ prompt: prompts.appendixA, resolution: "5472x3072" });
    expect(runs.find((run) => run.id.includes("/recipe@"))).not.toHaveProperty("profile");
    // A negative sent at the profile's CFG 1, against what StoryForge sends.
    const tomato = runs.filter((run) => run.id.includes("tomato"));
    expect(tomato.map((run) => [run.settings.negative_prompt, run.profile])).toEqual([
      ["", "accelerator_profile:qwen21/Viggle Turbo v0.2.1 6 Steps.json"],
      [TOMATO_NEGATIVE, "accelerator_profile:qwen21/Viggle Turbo v0.2.1 6 Steps.json"],
    ]);
  });

  it("lays a profile over an arm's recipe as the render does: its steps, CFG, sampler and LoRAs", () => {
    const recipe = expandTest("profiles", prompts, { seeds: [777] })
      .find((run) => run.id === "profiles/qwen_image_21_7B/viggle-turbo-v0.2.1-6-steps@1280x720/s777")!;
    // The arm itself still carries the recipe; the runner applies the profile.
    expect(recipe.settings).toMatchObject({ num_inference_steps: 40, guidance_scale: 4, sample_solver: "default" });
    const profile = parseAcceleratorProfile(recipe.profile!, {
      activated_loras: ["viggle.safetensors"], loras_multipliers: "1", num_inference_steps: 6,
      sample_solver: "viggle_v02", guidance_scale: 1, negative_prompt: "",
      custom_settings: { qwen21_kv_cache: "Disabled", rgba: "Disabled" },
    });
    const submitted = withProfile(recipe.settings, profile);
    expect(submitted).toMatchObject({
      num_inference_steps: 6, guidance_scale: 1, sample_solver: "viggle_v02",
      custom_settings: { qwen21_kv_cache: "Disabled", rgba: "Disabled" },
      activated_loras: ["viggle.safetensors"], loras_multipliers: "1",
      prompt: recipe.settings.prompt, resolution: "1280x720", seed: 777,
    });
    // The profile never carries the job's own fields in.
    expect(submitted).not.toHaveProperty("negative_prompt");
  });
});

describe("the recent-render guard", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const outputAged = (seconds: number) => {
    dir = mkdtempSync(path.join(os.tmpdir(), "image-ab-guard-"));
    const file = path.join(dir, "2026-12-21-10h35m52s_seed4242.jpg");
    writeFileSync(file, "jpeg");
    const when = (Date.now() - seconds * 1000) / 1000;
    utimesSync(file, when, when);
    return dir;
  };

  it("refuses a minute after a render", () => {
    const result = renderGuard({ outputDir: outputAged(60), force: false });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toMatch(/last 3 minutes.*--force/s);
  });

  it("allows four minutes after one", () => {
    expect(renderGuard({ outputDir: outputAged(240), force: false })).toEqual({ ok: true });
  });

  it("is overridden by --force", () => {
    expect(renderGuard({ outputDir: outputAged(60), force: true }).ok).toBe(true);
  });

  it("refuses when it cannot look", () => {
    expect(renderGuard({ outputDir: undefined, force: false }).ok).toBe(false);
    expect(renderGuard({ outputDir: path.join(os.tmpdir(), "image-ab-no-such-dir"), force: false }).ok).toBe(false);
  });
});

describe("the results row", () => {
  const [run] = expandTest("steps", prompts);
  const startedAt = new Date("2026-12-21T10:40:39.000Z");

  it("records the prompt as its hash and word count, never its text", () => {
    const row = resultRow(run!, run!.settings, {
      startedAt, seconds: 7.84, file: "C:/out/a.jpg", outputSize: "1280x720", firstOnModel: true,
    });
    expect(row).toMatchObject({
      id: "steps/flux3_klein_nvfp4/steps-16/s777", test: "steps", model: "flux3_klein_nvfp4", seed: 777,
      seconds: 7.8, file: "C:/out/a.jpg", outputSize: "1280x720", startedAt: "2026-12-21T10:40:39.000Z",
      firstOnModel: true, settings: { num_inference_steps: 16, prompt: { words: 359 } },
    });
    expect((row.settings.prompt as { sha256: string }).sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain("bookshop");
  });

  it("records a failure with no time and no file", () => {
    const row = resultRow(run!, run!.settings, { startedAt, error: "WanGP is already generating." });
    expect(row).toMatchObject({ seconds: null, file: null, error: "WanGP is already generating." });
    expect(JSON.stringify(row)).not.toContain("bookshop");
  });
});

describe("the command line", () => {
  it("lists every test in --help", () => {
    const help = helpText(prompts);
    for (const test of AB_TEST_NAMES) expect(help).toMatch(new RegExp(`^  ${test}\\s+\\d+ runs`, "m"));
    expect(parseArgs(["--help"]).help).toBe(true);
  });

  it("reads options in either form", () => {
    expect(parseArgs(["steps", "--model", "z_image,flux2_klein_9b", "--seed=7", "--force", "--out", "r.jsonl"]))
      .toEqual({
        test: "steps", models: ["z_image", "flux2_klein_9b"], seeds: [7], force: true, dryRun: false, help: false,
        legend: false, out: "r.jsonl",
      });
    expect(parseArgs(["handoff", "--prompt-file=scene2.txt"]).promptFile).toBe("scene2.txt");
    expect(() => parseArgs(["steps", "--seed", "x"])).toThrow(/whole numbers/);
    expect(() => parseArgs(["steps", "--bogus"])).toThrow(/Unknown option/);
  });

  it("takes --legend and --subject for the reference and hand-off tests only", () => {
    expect(parseArgs(["handoff", "--legend", "--subject", "Maya"])).toMatchObject({ legend: true, subject: "Maya" });
    expect(parseArgs(["reference", "--legend"])).toMatchObject({ legend: true });
    expect(() => parseArgs(["reference", "--subject=Maya"])).toThrow(/only applies with --legend/);
    expect(() => parseArgs(["steps", "--legend"])).toThrow(/reference and handoff tests only/);
  });
});
