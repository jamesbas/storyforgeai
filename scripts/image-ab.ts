import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  defaultResultsPath,
  helpText,
  isTestName,
  loadPrompts,
  missingInputs,
  parseArgs,
  promptDigest,
  renderGuard,
  resultRow,
  withProfile,
  withResolvedRefs,
  type StoryforgeLabels,
} from "./image-ab/harness";
import type { AppliedProfile } from "@/lib/wangp/accelerator-profile";
import { expandTest, RECIPES, testModels, type AbRun } from "./image-ab/tests";

/**
 * Side-by-side image A/B tests on WanGP (SPEC-014 T1).
 *
 *   npm run image:ab -- --help
 *   npm run image:ab -- negative-pairs --dry-run
 *   npm run image:ab -- steps --model flux3_klein_nvfp4
 *   npm run image:ab -- reference --carried <frame.png> --photo <person.png>
 *   npm run image:ab -- handoff --carried <f> --photo <p> --prompt-file <edit.txt> --legend --subject Maya
 *   npm run image:ab -- profiles --model qwen_image_21_7B,minimax_h3_image
 *
 * Each named test (`scripts/image-ab/tests.ts`) submits hand-built settings
 * with `runToCompletion`, the pattern of `krea-negative-ab.ts`, so StoryForge's
 * step, negative-routing and prompt rules never touch an arm and only the
 * variable under test changes. Every run appends one JSONL row — the prompt as
 * its sha256 and word count, never its text — to
 * `<STORYFORGE_DATA_DIR>/image-ab/results.jsonl` unless `--out` says otherwise,
 * labelled with what StoryForge itself would send the same model.
 *
 * It renders on the shared GPU, so it refuses to start while WanGP's output
 * folder shows a render from the last three minutes (`--force` overrides).
 * Judge the images by eye: JPEG encoding is not deterministic, so bytes and
 * hashes decide nothing.
 */

function log(message: string) {
  console.log(message);
}

async function imageSize(file: string): Promise<string | undefined> {
  if (!existsSync(file)) return undefined;
  try {
    const { default: sharp } = await import("sharp");
    const { width, height } = await sharp(file).metadata();
    return width && height ? `${width}x${height}` : undefined;
  } catch {
    return undefined;
  }
}

const numeric = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const prompts = loadPrompts();
  if (args.help || !args.test) {
    log(helpText(prompts));
    return args.help ? 0 : 1;
  }
  if (!isTestName(args.test)) {
    console.error(`Unknown test "${args.test}".\n\n${helpText(prompts)}`);
    return 1;
  }

  if (args.promptFile && !existsSync(args.promptFile)) {
    console.error(`Not found: ${args.promptFile}`);
    return 1;
  }
  const prompt = args.promptFile ? readFileSync(args.promptFile, "utf8").trim() : undefined;
  const runs = expandTest(args.test, prompts, {
    seeds: args.seeds,
    models: args.models,
    inputs: {
      carriedFrame: args.carried,
      characterPhoto: args.photo,
      prompt,
      legend: args.legend,
      subject: args.subject,
    },
  });
  if (!runs.length) {
    console.error(`--model matched none of this test's models: ${testModels(args.test, prompts).join(", ")}.`);
    return 1;
  }

  if (args.dryRun) {
    for (const run of runs) {
      const shown = { ...run.settings, prompt: promptDigest(String(run.settings.prompt)) };
      log(`${run.label}\n  ${run.variable}\n  ${JSON.stringify(shown)}` +
        (run.refsFrom?.length ? `\n  image_refs first: output of ${run.refsFrom.join(", ")}` : "") +
        (run.profile ? `\n  accelerator profile, laid over these settings at run time: ${run.profile}` : ""));
    }
    log(`\n${runs.length} run(s); nothing submitted.`);
    return 0;
  }

  const missing = missingInputs(runs);
  if (missing.length) {
    console.error(`The ${args.test} test needs ${missing.join(" and ")}.`);
    return 1;
  }
  for (const file of [args.carried, args.photo]) {
    if (file && !existsSync(file)) {
      console.error(`Not found: ${file}`);
      return 1;
    }
  }

  // Finer timing than the app's 3 s poll; read when lib/config first loads.
  process.env.WANGP_POLL_INTERVAL_MS ??= "1000";
  const { config } = await import("@/lib/config");
  const { wangpEnabled, getWangpClient } = await import("@/lib/wangp/factory");
  if (!wangpEnabled()) {
    console.error("WANGP_MCP_ENABLED is not true: the harness renders on a live WanGP only.");
    return 1;
  }
  const guard = renderGuard({ outputDir: config.wangp.outputDir || undefined, force: args.force });
  if (!guard.ok) {
    console.error(guard.reason);
    return 1;
  }
  if (guard.warning) console.warn(guard.warning);

  const out = args.out ? path.resolve(args.out) : defaultResultsPath(config.dataDir);
  mkdirSync(path.dirname(out), { recursive: true });

  const { previewImageSteps, runToCompletion } = await import("@/lib/services/wangp-service");
  const { imageModelProfile, negativeReach, wordCeilingFor } = await import("@/lib/wangp/image-capabilities");
  const { parseAcceleratorProfile } = await import("@/lib/wangp/accelerator-profile");
  const client = getWangpClient();
  const catalogue = await client.listModels("image");
  const drifted = new Set<string>();

  // Profile arms (SPEC-016): skipped, with a note, where WanGP does not list
  // the model, reports its weights missing, or does not offer the profile.
  // WanGP's v2 catalogue does not report availability, so a listed model whose
  // weights are absent still renders, after WanGP downloads them.
  const profiles = new Map<string, AppliedProfile>();
  const skipped = new Map<string, string>();
  for (const run of runs.filter((entry) => entry.profile)) {
    const key = `${run.model} ${run.profile}`;
    if (profiles.has(key) || skipped.has(key)) continue;
    const listed = catalogue.find((entry) => entry.modelType === run.model);
    const offered = listed && listed.metadata.availability !== "missing"
      ? await client.getAcceleratorProfile?.(run.model, run.profile!)
      : undefined;
    if (offered) profiles.set(key, parseAcceleratorProfile(run.profile!, offered));
    else skipped.set(key, !listed
      ? `${run.model} is not in WanGP's catalogue`
      : listed.metadata.availability === "missing"
        ? `${run.model}'s weights are missing`
        : `WanGP does not offer ${run.profile} for ${run.model}`);
  }
  for (const [, reason] of skipped) console.warn(`Skipping profile arms: ${reason}.`);

  /** What StoryForge would do with this model; a label only, never applied. */
  async function labelsFor(run: AbRun, submitted: Record<string, unknown>): Promise<StoryforgeLabels | undefined> {
    const model = catalogue.find((entry) => entry.modelType === run.model);
    if (!model) {
      console.warn(`  ${run.model} is not in WanGP's catalogue; WanGP may download it first.`);
      return undefined;
    }
    const schema = await client.getModelSchema(run.model);
    const profile = imageModelProfile(schema, model);
    const registered = (RECIPES as Record<string, { steps: number }>)[run.model]?.steps;
    if (profile.recipe.steps !== undefined && registered !== profile.recipe.steps && !drifted.has(run.model)) {
      drifted.add(run.model);
      console.warn(`  recipe drift: the registry says ${registered} steps for ${run.model}, WanGP now ${profile.recipe.steps}.`);
    }
    const accelerator = run.profile ? profiles.get(`${run.model} ${run.profile}`) : undefined;
    const steps = previewImageSteps(model, schema, [], {}, "standard", undefined, profile, accelerator);
    const negative = String(submitted.negative_prompt ?? "").trim()
      ? negativeReach(profile, {
          guidance: numeric(submitted.guidance_scale) ?? profile.recipe.guidance,
          nagScale: numeric(submitted.NAG_scale),
        })
      : undefined;
    return {
      profileSource: profile.source,
      recipe: profile.recipe,
      ...(steps ? { steps: { steps: steps.steps, reason: steps.reason } } : {}),
      ...(negative ? { negative } : {}),
      ceiling: wordCeilingFor(profile.textEncoder),
    };
  }

  log(`${args.test}: ${runs.length} run(s), results -> ${out}`);
  // Once, up front, so no run's time includes stopping the planning model;
  // runToCompletion would otherwise do it inside the first run.
  const { unloadPlanningModelForGeneration } = await import("@/lib/services/llm-runtime-service");
  const unloaded = await unloadPlanningModelForGeneration();
  if (unloaded.length) log(`Unloaded the planning model first: ${unloaded.join(", ")}.`);

  const outputs = new Map<string, string>();
  const seenModels = new Set<string>();
  let failures = 0;
  let skips = 0;
  for (const [index, run] of runs.entries()) {
    const startedAt = new Date();
    let submitted = run.settings;
    const profileKey = run.profile ? `${run.model} ${run.profile}` : undefined;
    if (profileKey && skipped.has(profileKey)) {
      skips += 1;
      log(`\n[${index + 1}/${runs.length}] ${run.label}\n  skipped: ${skipped.get(profileKey)}`);
      continue;
    }
    // WanGP loads a model on its first job, so that run's time includes the load.
    const firstOnModel = !seenModels.has(run.model);
    seenModels.add(run.model);
    log(`\n[${index + 1}/${runs.length}] ${run.label}${firstOnModel ? " (first on this model: includes loading it)" : ""}\n  ${run.variable}`);
    try {
      submitted = withResolvedRefs(run, outputs);
      if (profileKey) submitted = withProfile(submitted, profiles.get(profileKey)!);
      const storyforge = await labelsFor(run, submitted).catch((error: unknown) => {
        console.warn(`  (no StoryForge labels: ${error instanceof Error ? error.message : error})`);
        return undefined;
      });
      const begun = performance.now();
      const job = await runToCompletion(submitted);
      const seconds = (performance.now() - begun) / 1000;
      const file = job.generatedFiles[0];
      if (file) outputs.set(run.id, file);
      const outputSize = file ? await imageSize(file) : undefined;
      appendFileSync(out, `${JSON.stringify(resultRow(run, submitted, {
        startedAt, seconds, file, outputSize, firstOnModel, storyforge,
      }))}\n`);
      log(`  ${seconds.toFixed(1)} s -> ${file ?? "(no file)"}${outputSize ? ` (${outputSize})` : ""}`);
    } catch (error) {
      failures += 1;
      const message = error instanceof Error ? error.message : String(error);
      appendFileSync(out, `${JSON.stringify(resultRow(run, submitted, { startedAt, firstOnModel, error: message }))}\n`);
      console.error(`  FAILED: ${message}`);
    }
  }

  log(`\n${runs.length - failures - skips} of ${runs.length} rendered` +
    `${skips ? `, ${skips} skipped` : ""}; results appended to ${out}.`);
  log("Open the images side by side: JPEG encoding is not deterministic, so bytes decide nothing.");
  return failures ? 1 : 0;
}

// The MCP client holds its connection open, so the process has to be ended.
void main().then(
  (code) => process.exit(code),
  (error) => {
    console.error("FAILED:", error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
